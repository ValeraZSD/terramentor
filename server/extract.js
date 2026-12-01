// Turn an uploaded file's bytes into the plain text/tables that feed RAG.
//
// Philosophy: we don't keep a narrow allowlist of "blessed" file types. A
// self-directed learner's reference material is anything — a .sql schema, a
// PowerShell/.bat script for a cybersecurity course, a .py source file, a
// config, a log. So the policy is permissive-but-verified:
//
//   - Known STRUCTURED formats (PDF / DOCX / XLSX / PPTX) get a dedicated
//     parser, gated on magic-byte sniffing so the bytes must match the name.
//   - EVERYTHING ELSE is attempted as plain text: if it decodes cleanly and
//     doesn't look binary, we accept it as text (so .ps1/.bat/.sql/.py/.json/
//     .yaml/.html/.c/… all "just work"). If it looks binary, we decline it
//     with a clear reason the user sees in the UI.
//
// Security posture (this runs on user-supplied bytes, and will eventually run
// on a public server):
//   - Structured parsers are gated on magic bytes — never trust the extension.
//   - multer enforces a hard per-file byte cap upstream; we additionally cap
//     the amount of extracted text so a degenerate file can't blow up RAM/DB.
//   - Every parser runs inside the caller's try/catch; a failure is recorded
//     as a per-document status, never a server crash.
//
// Returns { text, kind, meta }. Throws on undecodable/binary input or parse
// failure — the caller turns the thrown message into a per-file "declined".

import { PDF_LOAD_OPTIONS } from './pdfOptions.js';
import JSZip from 'jszip';
import { inflateRaw } from 'node:zlib';
import { promisify } from 'node:util';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPdfStructure } from './sourceMap.js';
import { runIsolated } from './isolatedProcess.js';
import { KeyedError } from './clientError.js';

const inflateRawAsync = promisify(inflateRaw);

// The parsers load on first use. mammoth and ExcelJS run only in the office
// child process, and the server reads a PDF only when one is added, yet loading
// all three at every start cost about 0.5 s of CPU and 50 MB of memory.
const loadParser = {
    mammoth: async () => (await import('mammoth')).default,
    ExcelJS: async () => (await import('exceljs')).default,
    PDFParse: async () => (await import('pdf-parse')).PDFParse,
};
const parsers = {};
function parser(name) {
    return (parsers[name] ??= loadParser[name]().catch((err) => { delete parsers[name]; throw err; }));
}

// A course or library file up to MAX_FILE_BYTES is kept whole: its text is
// read and its original stored ("Open original", the maths re-read, export).
// One over it, up to MAX_TEXT_ONLY_BYTES, is read for its text only and the
// original is not stored: a manual is large for its pictures, and what the
// course is built from is the text. Reading a PDF takes about three times its
// size in memory (a 503 MB PDF peaked at 1.33 GB), so the second limit stays.
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_TEXT_ONLY_BYTES = 500 * 1024 * 1024;
/** The characters of a file's text that are read; the rest is cut (clamp). */
export const MAX_TEXT_CHARS = 4_000_000;

// Cheap pre-filter for any ZIP-based input (Office files here; the bundle and
// .apkg doors reuse it). Office docs are XML and compress well, so the cap is
// generous; an Office file of real text never needs hundreds of MB out.
const OFFICE_ZIP_LIMITS = { maxEntries: 4096, maxTotalBytes: 300 * 1024 * 1024 };
// One slide's or one notes page's XML; a real one is kilobytes.
const PPTX_PART_CAP = 32 * 1024 * 1024;

/**
 * Refuse an archive that DECLARES more entries, or more total expansion, than
 * allowed.
 *
 * Read what this is, not what it sounds like. The entry COUNT is real — it is
 * how many records the central directory holds, and an archive cannot lie its
 * way to fewer files than it ships. The total uncompressed size is NOT: that
 * number is written by whoever built the archive, so a hostile file declares
 * 100 bytes for an entry carrying a gigabyte and this loop happily adds 100.
 * JSZip's `async()` does not reliably catch that lie either (measured: a pptx
 * slide declaring 100 bytes inflated to 157 MB with no error).
 *
 * So this stays because it is free and it does stop the naive bomb (the one
 * built by an honest zipper, which is most of them), and the real bound lives
 * in `readZipEntry` below, on the one number the archive's author cannot
 * write: how much output the runtime will accept. Nothing should read an entry
 * of an untrusted archive on the strength of this function alone.
 */
export function assertZipSafe(zip, limits = OFFICE_ZIP_LIMITS) {
    const names = Object.keys(zip.files);
    if (names.length > limits.maxEntries) {
        throw new KeyedError('Archive has too many entries ({{entries}} > {{max}}); refusing as a possible zip bomb.', { entries: names.length, max: limits.maxEntries });
    }
    let total = 0;
    for (const name of names) {
        total += zip.files[name]?._data?.uncompressedSize || 0;
        if (total > limits.maxTotalBytes) {
            throw new KeyedError('Archive expands too large (> {{mb}} MB uncompressed); refusing as a possible zip bomb.', { mb: Math.round(limits.maxTotalBytes / 1024 / 1024) });
        }
    }
}

/** How a size reads in a refusal a learner sees. */
const readableBytes = (n) => (n >= 1024 * 1024 ? `${Math.round(n / 1024 / 1024)} MB` : `${n} bytes`);

/** An archive entry whose size is not the one its archive declares. */
const damaged = (name, held, declared) => new KeyedError(
    '"{{name}}" is damaged: it holds {{held}} bytes where the archive says {{declared}}.', { name, held, declared });

/** A refusal the caller can tell apart from a corrupt file. Same flag as the
 *  one `zstd.js` raises, so one predicate covers both compressors. */
function bombError(message) {
    const err = new Error(message);
    err.tooLarge = true;
    return err;
}

/**
 * Read ONE entry out of an already-loaded zip, with a hard ceiling on what it
 * may inflate to. Returns a Buffer, or null when the archive has no such entry.
 *
 * `cap` is enforced DURING inflation (`maxOutputLength` on Node's own
 * inflate), not after it: a length check on the returned buffer runs once the
 * memory is already committed, which for a 40 GB entry is a dead process
 * rather than a rejected file. That is the difference between this and
 * `entry.async('nodebuffer')`, which inflates whatever is there and hands it
 * over.
 *
 * Reaching into `_data` is deliberate. It is the compressed bytes JSZip
 * already holds after `loadAsync`, and going through them is the only way to
 * inflate under OUR ceiling instead of JSZip's absent one. Two entry shapes
 * exist after a load and both are handled: a `CompressedObject` (STORE or
 * DEFLATE — the only two methods JSZip supports), and an entry JSZip has
 * already emptied, which is what it does to anything declaring zero
 * uncompressed bytes (`object.js`, `isCompressedEmpty`) and to a directory.
 * That second shape carries no compressed stream at all, so there is nothing
 * there to bomb with and the ordinary reader is safe for it.
 */
export async function readZipEntry(zip, name, { cap, what = 'This file' } = {}) {
    if (!Number.isFinite(cap) || cap <= 0) {
        throw new Error('readZipEntry needs a byte ceiling — pass { cap }.');
    }
    const entry = zip.file(name);
    if (!entry) return null;

    const refuse = () => bombError(
        `${what} contains "${name}", which expands to more than ${readableBytes(cap)}. ` +
            'It is being refused as a compression bomb rather than read into memory — ' +
            'nothing a deck or a course legitimately carries is that big.',
    );

    const data = entry._data;
    if (data && data.compressedContent && data.compression) {
        const raw = Buffer.isBuffer(data.compressedContent)
            ? data.compressedContent
            : Buffer.from(data.compressedContent);
        // STORE: the entry's bytes are already in hand, so its own length is
        // the bound and there is nothing to inflate.
        if (data.compression.magic === '\x00\x00') {
            if (raw.length > cap) throw refuse();
            if (Number.isFinite(data.uncompressedSize) && raw.length !== data.uncompressedSize) {
                throw damaged(name, raw.length, data.uncompressedSize);
            }
            return Buffer.from(raw);
        }
        if (data.compression.magic !== '\x08\x00') {
            throw new KeyedError('"{{name}}" uses a compression method this app cannot read.', { name });
        }
        let out;
        try {
            out = await inflateRawAsync(raw, { maxOutputLength: cap });
        } catch (err) {
            if (err?.code === 'ERR_BUFFER_TOO_LARGE') throw refuse();
            throw new Error(`"${name}" could not be decompressed (${err.message}).`);
        }
        // JSZip's `.async()` compares what arrived against what was declared
        // and throws on a mismatch. That check is integrity, not a bound (it
        // runs after the whole stream is in memory, which is why it cannot be
        // the ceiling), but it is the behaviour every file that imports today
        // already satisfies, so it is kept.
        if (Number.isFinite(data.uncompressedSize) && out.length !== data.uncompressedSize) {
            throw damaged(name, out.length, data.uncompressedSize);
        }
        return out;
    }

    const buf = Buffer.from(await entry.async('nodebuffer'));
    if (buf.length > cap) throw refuse();
    return buf;
}

/**
 * Inflate every entry of an archive under the bounded reader, keep nothing,
 * and refuse the file if any entry, or all of them together, grows past the
 * ceiling.
 *
 * This is how a .docx or .xlsx gets the same bound as a pptx even though
 * mammoth and ExcelJS unzip the buffer themselves, where no ceiling of ours
 * reaches. Inflation is deterministic: an entry that came out under the cap
 * here is the same bytes when the parser inflates it, so passing this pass
 * bounds what the parser can be made to allocate. The cost is inflating the
 * document twice, one entry at a time.
 */
export async function assertInflatesWithin(zip, budget, what) {
    let left = budget;
    for (const name of Object.keys(zip.files)) {
        if (zip.files[name].dir) continue;
        const buf = await readZipEntry(zip, name, { cap: Math.max(1, left), what });
        left -= buf ? buf.length : 0;
    }
}

// Extensions that map to a dedicated structured parser. Anything NOT here is
// still accepted as long as it decodes as text (see extractText).
const STRUCTURED = {
    pdf: 'pdf',
    docx: 'docx',
    xlsx: 'xlsx',
    pptx: 'pptx',
};
/** The program a person opens an Office file in, for a refusal they can act on. */
const OFFICE_PROGRAM = { docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint' };

function extOf(filename) {
    const m = /\.([a-z0-9]+)$/i.exec(filename || '');
    return m ? m[1].toLowerCase() : '';
}

// Looks like a ZIP container (docx/xlsx/pptx are zip archives): "PK\x03\x04".
// (Also matches empty/spanned-archive markers PK\x05\x06 / PK\x07\x08.)
function isZip(buf) {
    return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b
        && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07);
}

// "%PDF" magic.
function isPdf(buf) {
    return buf.length >= 5 && buf.toString('latin1', 0, 5) === '%PDF-';
}

// Image magic bytes — a photo added to the vault is kept as its original and
// shown as a picture, not "extracted" as text. These never collide with isPdf/isZip, so the check can sit anywhere
// before the binary-rejection branch.
function isJpeg(buf) {
    return buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
}
function isPng(buf) {
    return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47
        && buf[4] === 0x0D && buf[5] === 0x0A && buf[6] === 0x1A && buf[7] === 0x0A;
}
function isWebp(buf) {
    return buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP';
}

// Decide whether a buffer is plain text or binary. We sample the head and:
//   - reject on a NUL byte (the classic git/grep heuristic), and
//   - reject if too many bytes are non-text control chars (catches binaries
//     that happen to have no NUL early on, e.g. some images/executables).
// UTF-8 BOM and ordinary whitespace/printable ranges are fine.
function looksBinary(buf) {
    const n = Math.min(buf.length, 8000);
    if (n === 0) return false;
    let suspicious = 0;
    for (let i = 0; i < n; i++) {
        const b = buf[i];
        if (b === 0) return true;
        // Control chars other than tab(9) line-feed(10) carriage-return(13)
        // form-feed(12) and escape(27, common in ANSI-colored logs).
        if (b < 9 || (b > 13 && b < 27) || (b > 27 && b < 32)) suspicious++;
    }
    return suspicious / n > 0.1;
}

// A UTF-16 text file (PowerShell's `>` redirect, Windows "Unicode" .txt/.csv/
// .reg) carries a byte-order mark and a NUL in every other byte, so it would
// be refused as binary and could not be read as UTF-8 anyway. The BOM is what
// tells it apart from a real binary; returns the decoded text, or null when the
// buffer has no UTF-16 BOM. (FF FE 00 00 is UTF-32LE, which we do not read.)
function decodeUtf16Bom(buf) {
    if (buf.length < 2) return null;
    if (buf[0] === 0xFF && buf[1] === 0xFE) {
        if (buf.length >= 4 && buf[2] === 0 && buf[3] === 0) return null;
        return buf.toString('utf16le', 2);
    }
    if (buf[0] === 0xFE && buf[1] === 0xFF) {
        // Big-endian: swap each pair into a copy (swap16 works in place and
        // needs an even length).
        const body = Buffer.from(buf.subarray(2, 2 + ((buf.length - 2) & ~1)));
        return body.swap16().toString('utf16le');
    }
    return null;
}

// Two bytes are all a byte-order mark proves, so what they decode to is checked
// too: a binary that merely starts FF FE decodes to lone surrogates and
// replacement characters, and the control-character share the byte check uses.
function garbledUtf16(text) {
    return /[\p{Cs}�]/u.test(text) || looksBinary(Buffer.from(text.slice(0, 8000), 'utf8'));
}

const TRUNCATED_MARK = '\n\n[...truncated: file exceeded extraction limit]';

function clamp(text) {
    if (text.length > MAX_TEXT_CHARS) {
        return text.slice(0, MAX_TEXT_CHARS) + TRUNCATED_MARK;
    }
    return text;
}

/** Whether this extracted text was cut at `MAX_TEXT_CHARS` (said beside the file). */
export const isTruncated = (text) => typeof text === 'string' && text.endsWith(TRUNCATED_MARK);

// Render a single ExcelJS cell value to a string (cells can be rich text,
// formula results, hyperlinks, dates, etc.).
function cellToString(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') {
        if (v.text !== undefined) return String(v.text);                 // hyperlink / rich
        if (v.result !== undefined) return String(v.result);             // formula result
        if (Array.isArray(v.richText)) return v.richText.map(r => r.text).join('');
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        return '';
    }
    return String(v);
}

async function extractXlsx(buffer) {
    const ExcelJS = await parser('ExcelJS');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const parts = [];
    const sheetNames = [];
    wb.eachSheet((sheet) => {
        sheetNames.push(sheet.name);
        parts.push(`## Sheet: ${sheet.name}`);
        sheet.eachRow((row) => {
            const values = Array.isArray(row.values) ? row.values.slice(1) : [];
            const cells = values.map(cellToString);
            if (cells.some((c) => c.trim() !== '')) parts.push(cells.join(' | '));
        });
        parts.push('');
    });
    return { text: parts.join('\n'), meta: { sheetNames } };
}

/** mammoth / ExcelJS, in whichever process calls it. `officeProcess.js` is the
 *  only caller; everything else goes through `parseOfficeIsolated`. */
export async function parseOffice(kind, buffer) {
    if (kind === 'docx') {
        const mammoth = await parser('mammoth');
        const res = await mammoth.extractRawText({ buffer });
        return { text: res.value || '', meta: {} };
    }
    return extractXlsx(buffer);
}

// mammoth and ExcelJS build a tree of the whole document, and the tree costs up
// to a hundred times the XML it came from: a docx whose document.xml is 4 MB of
// one-letter runs peaked at 405 MB of heap, 16 MB at 1.6 GB, and 120 MB (a
// 367 kB file) killed the server. The inflate pass bounds the BYTES, not the
// tree, so the parsers run in a child process with a heap ceiling of their own:
// a document that needs more is refused, and the server keeps running. A
// process, not a worker thread: a worker's heap limit let V8 abort the whole
// server on some inputs (`server/isolatedProcess.js`).
const OFFICE_PARSE_HEAP_MB = 1024;
const OFFICE_PARSE_TIMEOUT_MS = 120_000;
const OFFICE_PROCESS = fileURLToPath(new URL('./officeProcess.js', import.meta.url));

export function parseOfficeIsolated(kind, buffer, { heapMb = OFFICE_PARSE_HEAP_MB, timeoutMs = OFFICE_PARSE_TIMEOUT_MS } = {}) {
    const what = kind === 'docx' ? 'This document' : 'This spreadsheet';
    return runIsolated(OFFICE_PROCESS, { kind, buffer }, {
        heapMb,
        timeoutMs,
        messages: {
            timeout: `${what} took too long to read (over ${Math.round(timeoutMs / 1000)} s); refusing it.`,
            outOfMemory: `${what} is too complex to read: it would need more than ${heapMb} MB of memory. Saved as a PDF it usually reads.`,
            reply: `${what} holds more text than can be read at once; refusing it.`,
            stopped: (how) => `${what} could not be read (the reader stopped: ${how}).`,
        },
    });
}

async function extractPdf(buffer) {
    const PDFParse = await parser('PDFParse');
    const pdf = new PDFParse({ ...PDF_LOAD_OPTIONS, data: buffer });
    try {
        const result = await pdf.getText();
        // The outline, title and page labels, read from the document getText
        // already loaded — what a source map is built from (sourceMap.js).
        const structure = await readPdfStructure(pdf);
        return { text: result.text || '', meta: { pageCount: result.total ?? null, structure } };
    } finally {
        await pdf.destroy();
    }
}

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeXml(s) {
    return s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (_, e) => {
        if (e[0] === '#') {
            const code = e[1] === 'x' || e[1] === 'X'
                ? parseInt(e.slice(2), 16)
                : parseInt(e.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : _;
        }
        return XML_ENTITIES[e.toLowerCase()] ?? _;
    });
}

// PowerPoint has no maintained pure-JS text extractor we want to depend on, but
// a .pptx is just a zip of XML — slide text lives in <a:t> runs. We unzip with
// JSZip (already a dependency) and pull the runs slide-by-slide, plus speaker
// notes, which are often where the real explanation lives.
async function extractPptx(zip) {
    const slideNo = (name) => {
        const m = /(\d+)\.xml$/.exec(name);
        return m ? Number(m[1]) : 0;
    };
    const runsFrom = (xml) =>
        [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
            .map((m) => decodeXml(m[1]))
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();

    const slideFiles = Object.keys(zip.files)
        .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
        .sort((a, b) => slideNo(a) - slideNo(b));

    // Our own reads, so they go through the bounded reader: a part is capped,
    // and so is the sum, against the declared size an author can fake.
    let budget = OFFICE_ZIP_LIMITS.maxTotalBytes;
    const readPart = async (name) => {
        const buf = await readZipEntry(zip, name, { cap: Math.max(1, Math.min(PPTX_PART_CAP, budget)), what: 'This presentation' });
        if (!buf) return '';
        budget -= buf.length;
        return buf.toString('utf8');
    };

    // File numbers are creation order, not slide order, and a notes page is tied
    // to its slide by the slide's .rels, not by sharing a number. So the order
    // is the deck's own slide list and the notes come through the relationship.
    const relsOf = async (relsName, baseDir) => {
        if (!zip.files[relsName]) return [];
        return [...(await readPart(relsName)).matchAll(/<Relationship\b[^>]*>/g)].map((m) => {
            const attr = (k) => new RegExp(`\\b${k}=(["'])(.*?)\\1`).exec(m[0])?.[2] ?? '';
            const target = decodeXml(attr('Target'));
            return {
                id: attr('Id'),
                type: attr('Type'),
                external: /^external$/i.test(attr('TargetMode')),
                path: target.startsWith('/') ? target.slice(1) : posix.normalize(`${baseDir}/${target}`),
            };
        });
    };
    const deckOrder = async () => {
        if (!zip.files['ppt/presentation.xml']) return [];
        const rels = new Map((await relsOf('ppt/_rels/presentation.xml.rels', 'ppt')).map((r) => [r.id, r]));
        const xml = await readPart('ppt/presentation.xml');
        const listed = [...xml.matchAll(/<(?:\w+:)?sldId\b[^>]*>/g)]
            .map((m) => rels.get(/\b\w+:id=(["'])(.*?)\1/.exec(m[0])?.[2] ?? '')?.path);
        // All or nothing: a list with one slide that cannot be found would read as
        // a shorter deck with no error, so it falls back to the file numbers.
        return listed.every((p) => p && zip.files[p]) ? listed : [];
    };
    const inDeckOrder = await deckOrder();
    const slides = inDeckOrder.length ? inDeckOrder : slideFiles;

    const parts = [];
    for (const [i, name] of slides.entries()) {
        const body = runsFrom(await readPart(name));

        const slideRels = await relsOf(name.replace(/([^/]+)$/, '_rels/$1.rels'), posix.dirname(name));
        const notesRel = slideRels.find((r) => !r.external && /\/notesSlide$/.test(r.type) && zip.files[r.path]);
        const notes = notesRel ? runsFrom(await readPart(notesRel.path)) : '';

        parts.push(`## Slide ${i + 1}`);
        if (body) parts.push(body);
        if (notes) parts.push(`Notes: ${notes}`);
        parts.push('');
    }
    // Reuse page_count to surface the slide count in the UI.
    return { text: parts.join('\n'), meta: { pageCount: slides.length } };
}

// Main entry. `buffer` is the raw file; `filename` carries the extension used
// to pick a structured parser. `kind` describes how we read it: one of
// 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'text'.
export async function extractText(buffer, filename) {
    const ext = extOf(filename);
    const structured = STRUCTURED[ext];

    let text = '';
    let kind = 'text';
    let meta = {};

    if (structured === 'pdf' || (!structured && isPdf(buffer))) {
        // A learner reads these where the file is listed: what is wrong, in
        // plain words, then what to do (no format names a person does not know).
        if (!isPdf(buffer)) throw new KeyedError('This PDF could not be opened: it may be damaged. Open it on your computer, save it again as a PDF and add that copy.');
        kind = 'pdf';
        ({ text, meta } = await extractPdf(buffer));
    } else if (!structured && (isJpeg(buffer) || isPng(buffer) || isWebp(buffer))) {
        // A photo has no "text" to extract — it's stored as an original and
        // served back as a picture. Return
        // early: the `!text` check below would otherwise reject every image.
        return { text: '', kind: isJpeg(buffer) ? 'jpg' : isPng(buffer) ? 'png' : 'webp', meta: {} };
    } else if (structured) {
        // docx / xlsx / pptx — must actually be a ZIP-based Office document.
        if (!isZip(buffer)) {
            throw new KeyedError('This {{type}} file could not be opened: it may be damaged. Open it in {{type}}, save it again and add that copy.', { type: OFFICE_PROGRAM[ext] ?? ext.toUpperCase() });
        }
        // Inspect the central directory and reject zip bombs before any parser
        // inflates the bytes. extractPptx reuses this same loaded zip.
        const zip = await JSZip.loadAsync(buffer);
        assertZipSafe(zip);
        kind = structured;
        if (structured === 'docx' || structured === 'xlsx') {
            await assertInflatesWithin(zip, OFFICE_ZIP_LIMITS.maxTotalBytes,
                structured === 'docx' ? 'This document' : 'This spreadsheet');
            ({ text, meta } = await parseOfficeIsolated(structured, buffer));
        } else if (structured === 'pptx') {
            ({ text, meta } = await extractPptx(zip));
        }
    } else {
        // Unknown extension: accept it iff it reads as text. A ZIP/archive or
        // any other binary is declined with a reason the user can see.
        if (isZip(buffer)) {
            throw new KeyedError('Looks like a binary archive (ZIP/Office/jar). Only text-based files and PDF/DOCX/XLSX/PPTX are supported.');
        }
        const utf16 = decodeUtf16Bom(buffer);
        if (utf16 === null ? looksBinary(buffer) : garbledUtf16(utf16)) {
            throw new KeyedError('The app reads text, and this file has none it can read. Add a PDF, Word, PowerPoint, Excel or text file, or for a video, paste its YouTube link.');
        }
        kind = 'text';
        text = utf16 ?? buffer.toString('utf8');
    }

    text = clamp(text.trim());
    if (!text) throw new KeyedError('No extractable text found in file.');
    return { text, kind, meta };
}
