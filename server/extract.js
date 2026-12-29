// Turn an uploaded file's bytes into plain text/tables for RAG.
// No allowlist of file types: PDF/DOCX/XLSX/PPTX get a dedicated parser, gated
// on magic bytes so the bytes must match the name. Everything else is accepted
// as plain text if it decodes cleanly and does not look binary; otherwise it is
// declined with a reason shown in the UI.
// This runs on user-supplied bytes: multer caps bytes upstream, extracted text
// is capped here, and a parser failure is recorded as a per-document status,
// never a crash.
// Returns { text, kind, meta }. Throws on undecodable/binary input or parse
// failure; the caller turns the message into a per-file "declined".

import { PDF_LOAD_OPTIONS } from './pdfOptions.js';
import JSZip from 'jszip';
import { inflateRaw } from 'node:zlib';
import { promisify } from 'node:util';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPdfStructure } from './sourceMap.js';
import { runIsolated } from './isolatedProcess.js';
import { KeyedError } from './clientError.js';
import { looksBinary } from './fileKinds.js';

const inflateRawAsync = promisify(inflateRaw);

// Parsers load on first use: mammoth and ExcelJS run only in the office child
// process and a PDF is read only when added, so loading all three at start
// wastes CPU and memory.
const loadParser = {
    mammoth: async () => (await import('mammoth')).default,
    ExcelJS: async () => (await import('exceljs')).default,
    PDFParse: async () => (await import('pdf-parse')).PDFParse,
};
const parsers = {};
function parser(name) {
    return (parsers[name] ??= loadParser[name]().catch((err) => { delete parsers[name]; throw err; }));
}

// Up to MAX_FILE_BYTES a file is kept whole: text read, original stored ("Open
// original", the maths re-read, export). Up to MAX_TEXT_ONLY_BYTES it is read
// for text only and the original is not stored: a manual is large for its
// pictures. Reading a PDF takes about three times its size in memory, so the
// second limit stays.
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
 * The entry COUNT is real. The total uncompressed size is NOT: its author
 * writes it, and JSZip's `async()` does not reliably catch a lie. So this only
 * stops the naive bomb; the real bound is the output ceiling in `readZipEntry`.
 * Never read an entry of an untrusted archive on this function's word alone.
 */
export function assertZipSafe(zip, limits = OFFICE_ZIP_LIMITS) {
    const names = Object.keys(zip.files);
    if (names.length > limits.maxEntries) {
        throw new KeyedError('This file is too large to open safely. Split it, or add only the part you need.');
    }
    let total = 0;
    for (const name of names) {
        total += zip.files[name]?._data?.uncompressedSize || 0;
        if (total > limits.maxTotalBytes) {
            throw new KeyedError('This file is too large to open safely. Split it, or add only the part you need.');
        }
    }
}

const readableBytes = (n) => (n >= 1024 * 1024 ? `${Math.round(n / 1024 / 1024)} MB` : `${n} bytes`);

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
 * `cap` is enforced DURING inflation (`maxOutputLength`), not after: a length
 * check on the result runs once the memory is committed. That is the difference
 * from `entry.async('nodebuffer')`, which inflates whatever is there.
 *
 * Reaching into `_data` is deliberate: the compressed bytes JSZip holds are the
 * only way to inflate under OUR ceiling. Two entry shapes exist: a
 * `CompressedObject` (STORE or DEFLATE), and an entry JSZip emptied (zero
 * declared bytes, or a directory), which has no compressed stream, so the
 * ordinary reader is safe for it.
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
        // JSZip's `.async()` throws when what arrived differs from what was
        // declared. That is integrity, not a bound (it runs after the stream is
        // in memory), but it is kept.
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
 * Inflate every entry under the bounded reader, keep nothing, and refuse the
 * file if any entry, or all together, grows past the ceiling.
 *
 * This gives a .docx or .xlsx the same bound as a pptx even though mammoth and
 * ExcelJS unzip the buffer themselves. Inflation is deterministic, so an entry
 * that fits here fits when the parser inflates it. The cost is inflating twice.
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

function isPdf(buf) {
    return buf.length >= 5 && buf.toString('latin1', 0, 5) === '%PDF-';
}

// Image magic bytes: a photo is kept as its original and shown as a picture, not extracted as text.
// These never collide with isPdf/isZip.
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

// Plain text or binary: fileKinds.js `looksBinary`.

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

// Cells can be rich text, formula results, hyperlinks or dates.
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

/** A bar inside a cell, told from the bars between cells by its no-break spaces. */
const ownBar = (s) => s.replace(/\s\|(?=\s|$)/g, '\u00A0|').replace(/\|\s/g, '|\u00A0');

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
            // A line break inside a cell would cut the row in two, its other values under the wrong headings.
            const cells = values.map(cellToString)
                .map(s => (/[\r\n]/.test(s) ? s.split(/[\r\n]+/).map(x => x.trim()).filter(Boolean).join(' ') : s))
                .map(ownBar);
            if (cells.some((c) => c.trim() !== '')) parts.push(cells.join(' | '));
        });
        parts.push('');
    });
    return { text: parts.join('\n'), meta: { sheetNames } };
}

/** A cell longer than this holds paragraphs: its table lays out a page. */
const DOCX_CELL_MAX = 200;

/** Columns a Word table can have: a file claiming more is not followed. */
const DOCX_COLUMNS_MAX = 63;

/** A table, a row to a line. A merged cell is said in every place it covers, so a value keeps its headings. */
function docxTable(table) {
    const held = [];    // by column: what a cell above still says here, and for how many rows
    const rows = (table.children || []).map(row => {
        if (row.type !== 'tableRow') return { text: docxText(row) };
        const cells = (row.children || []).filter(c => c.type === 'tableCell').map(c => {
            const text = docxText(c), said = ownBar(text.trim().replace(/\s+/g, ' '));
            return { c, text, said, long: said.length > DOCX_CELL_MAX || (c.children || []).some(x => x.type === 'table') };
        });
        const line = [];
        let carried = 0;
        const above = () => {
            for (let h = held[line.length]; h?.rows > 0; h = held[line.length]) { h.rows--; if (h.said) carried++; line.push(h.said); }
        };
        for (const { c, said, long } of cells) {
            above();
            const wide = Math.min(Math.max(1, c.colSpan || 1), Math.max(1, DOCX_COLUMNS_MAX - line.length));
            for (let i = 0; i < wide; i++) {
                held[line.length] = { said: long ? '' : said, rows: (c.rowSpan || 1) - 1 };
                line.push(said);
            }
        }
        above();
        const own = cells.filter(x => x.said).length;
        const alone = own + carried < 2 && line[0];
        if (!own || alone || cells.some(x => x.long)) return { text: cells.map(x => x.text).join(''), names: alone && cells.length === 1 && line.length > 1 && !cells[0].long && !cells[0].text.trim().includes('\n') ? line[0] : '' };
        return { text: `${line.join(' | ')}\n\n`, width: line.length };
    });
    // A row across the whole table names the rows under it: on the line over them, it is told from a paragraph between two tables.
    return rows.map((r, i) => (r.names && r.names.length <= 60 && rows[i - 1]?.width && rows[i - 1].width === rows[i + 1]?.width ? `${r.names}\n` : r.text)).join('');
}

/** A Word document's text: a paragraph to a block, and a table row on one line, `a | b | c`, as a spreadsheet's. */
function docxText(el) {
    if (el.type === 'text') return el.value;
    if (el.type === 'tab') return '\t';
    if (el.type === 'table') return docxTable(el);
    return (el.children || []).map(docxText).join('') + (el.type === 'paragraph' ? '\n\n' : '');
}

/** mammoth / ExcelJS, in whichever process calls it. `officeProcess.js` is the
 *  only caller; everything else goes through `parseOfficeIsolated`. */
export async function parseOffice(kind, buffer) {
    if (kind === 'docx') {
        const mammoth = await parser('mammoth');
        // mammoth's own raw text puts every table cell on a line of its own, so the
        // document it read is taken here, and nothing is left for it to convert.
        let doc = null;
        await mammoth.convertToHtml({ buffer }, { transformDocument: (d) => { doc = d; return { ...d, children: [] }; } });
        return { text: doc ? docxText(doc) : '', meta: {} };
    }
    return extractXlsx(buffer);
}

// mammoth and ExcelJS build a tree of the whole document that can cost many
// times the XML. The inflate pass bounds the BYTES, not the tree, so the parsers
// run in a child process with their own heap ceiling: a document that needs more
// is refused and the server keeps running. A process, not a worker thread: a
// worker's heap limit let V8 abort the whole server
// (`server/isolatedProcess.js`).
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

/** A stored PDF's outline and title alone, for building its source map again; null when it cannot be opened. */
export async function pdfStructure(buffer) {
    try {
        const PDFParse = await parser('PDFParse');
        const pdf = new PDFParse({ ...PDF_LOAD_OPTIONS, data: buffer });
        try { return await readPdfStructure(pdf); } finally { await pdf.destroy(); }
    } catch { return null; }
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
            return code <= 0x10ffff ? String.fromCodePoint(code) : _;
        }
        return XML_ENTITIES[e.toLowerCase()] ?? _;
    });
}

// A .pptx is a zip of XML; slide text lives in <a:t> runs. Pull them slide by
// slide, plus speaker notes, which often hold the real explanation.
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

// The extension of `filename` picks a structured parser. `kind` says how the
// file was read.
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
            throw new KeyedError("The app can't read this kind of file. Add a PDF, Word, PowerPoint, Excel or text file instead.");
        }
        const utf16 = decodeUtf16Bom(buffer);
        if (utf16 === null ? looksBinary(buffer) : garbledUtf16(utf16)) {
            throw new KeyedError('The app reads text, and this file has none it can read. Add a PDF, Word, PowerPoint, Excel or text file instead.');
        }
        kind = 'text';
        text = utf16 ?? buffer.toString('utf8');
    }

    text = clamp(text.trim());
    // `noText` is what the callers go by, so the sentence can be reworded.
    if (!text) throw Object.assign(new KeyedError('This file has no text the app can read. If it is a scan, add its pages as pictures.'), { noText: true });
    return { text, kind, meta };
}
