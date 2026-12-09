// tools/upload-size-gates.mjs — how big a course or library file may be, and
// what is kept of one that is big.
//
// Run:  node tools/upload-size-gates.mjs
//
// The real server on a loopback port, against a scratch library (DB_PATH and
// VAULT_ROOT set in-process, a guard that the server is serving the fixture
// before anything is written). What it holds:
//
//   - a file up to 100 MB is kept whole: its text is read and its original
//     stored, so "Open original", the maths re-read and export still have it;
//   - a file over 100 MB, up to 500 MB, is read for its text and the original
//     is not stored, through both doors (the library upload and the New course
//     window's staging, then its claim);
//   - a request over 500 MB is refused by its declared size, before any of it
//     is read;
//   - uploads wait on disk, not in memory, and each one is removed once read;
//     one left behind by a crash is swept by a later upload, one still waiting
//     its turn never is;
//   - a file over 100 MB with no text in it is refused (nothing would be kept);
//   - chat attachments and links keep their own 25 MB limit.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MB = 1024 * 1024;
const scratch = mkdtempSync(join(tmpdir(), 'upload-size-gates-'));
const vault = join(scratch, 'vault');
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = vault;
process.env.PORT = String(await new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
}));
process.env.HOST = '127.0.0.1';

const B = new URL('../server/', import.meta.url).href;
const { default: db } = await import(B + 'database.js');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

const pid = Number(db.prepare(`INSERT INTO projects (name) VALUES ('Fixture: upload sizes')`).run().lastInsertRowid);

const { serverReady } = await import(B + 'index.js');
const ready = await serverReady;
const { request } = await import(ready.proto === 'https' ? 'node:https' : 'node:http');

/** One request; `body` is a Buffer. `declare` sends a Content-Length and no body. */
const api = (path, { method = 'GET', headers = {}, body = null, declare = null } = {}) => new Promise((resolve, reject) => {
    const t0 = Date.now();
    const req = request({
        host: '127.0.0.1', port: ready.port, path, method,
        headers: { ...headers, ...(body ? { 'Content-Length': body.length } : {}), ...(declare ? { 'Content-Length': declare } : {}) },
        rejectUnauthorized: false, timeout: 120_000,
    }, (res) => {
        const parts = [];
        res.on('data', (c) => parts.push(c));
        res.on('end', () => {
            const text = Buffer.concat(parts).toString('utf8');
            let json = null;
            try { json = JSON.parse(text); } catch { /* not JSON */ }
            resolve({ status: res.statusCode, body: json, ms: Date.now() - t0 });
            if (declare) req.destroy();
        });
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 'timeout', body: null, ms: Date.now() - t0 }); });
    // A declared body never sent: the server answers and the socket is dropped.
    req.on('error', (err) => (declare ? null : reject(err)));
    if (body) req.write(body);
    if (!declare) req.end();
    else req.flushHeaders();
});

const boundary = '----upload-size-gates';
function multipart(files, fields = {}) {
    const parts = [];
    for (const [name, value] of Object.entries(fields)) {
        parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
    }
    for (const { name, bytes } of files) {
        parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\n`));
        parts.push(bytes, Buffer.from('\r\n'));
    }
    parts.push(Buffer.from(`--${boundary}--\r\n`));
    return Buffer.concat(parts);
}
const send = (path, files, fields) => api(path, {
    method: 'POST', body: multipart(files, fields),
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
});
/** An upload whose client goes away once `leaveWhen()` holds. */
const sendAndLeave = (path, files, fields, leaveWhen) => new Promise((resolve) => {
    const body = multipart(files, fields);
    const req = request({
        host: '127.0.0.1', port: ready.port, path, method: 'POST', rejectUnauthorized: false,
        headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': body.length },
    }, (res) => { res.resume(); res.on('end', () => resolve('answered')); });
    req.on('error', () => resolve('left'));
    req.end(body);
    const timer = setInterval(() => {
        if (!leaveWhen()) return;
        clearInterval(timer);
        req.destroy();
        resolve('left');
    }, 5);
    req.on('close', () => clearInterval(timer));
});

// A text file the size of a large manual, readable as text.
const LINE = 'Chapter 4 of the operating manual: safety notes, servicing and daily use of the machine.\n';
const bigText = (bytes) => Buffer.alloc(bytes, LINE);
const BIG = 100 * MB + 64 * 1024; // just over the keep-the-original limit
const small = Buffer.from('A short note about the machine.\nIt has two buttons.\n');

/** A PDF of two pages with no text on them, `bytes` long: an unused stream
 *  carries the size, as a scan's images would. */
function blankPdf(bytes) {
    const objs = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>',
    ];
    const parts = [Buffer.from('%PDF-1.4\n', 'latin1')];
    const offsets = [];
    const add = (buf) => parts.push(buf);
    const at = () => parts.reduce((n, b) => n + b.length, 0);
    objs.forEach((body, i) => { offsets.push(at()); add(Buffer.from(`${i + 1} 0 obj\n${body}\nendobj\n`, 'latin1')); });
    const n = objs.length + 1;
    const pad = Math.max(0, bytes - 1024);
    offsets.push(at());
    add(Buffer.from(`${n} 0 obj\n<< /Length ${pad} >>\nstream\n`, 'latin1'));
    add(Buffer.alloc(pad, 0x41));
    add(Buffer.from('\nendstream\nendobj\n', 'latin1'));
    const xref = at();
    add(Buffer.from(`xref\n0 ${n + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
        + `trailer\n<< /Size ${n + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1'));
    return Buffer.concat(parts);
}

const blobsDir = join(vault, 'blobs');
const blobCount = () => {
    if (!existsSync(blobsDir)) return 0;
    return readdirSync(blobsDir).filter(d => /^[a-f0-9]{2}$/.test(d)).reduce((n, d) => n + readdirSync(join(blobsDir, d)).length, 0);
};
const incoming = join(vault, 'incoming');
const leftovers = () => (existsSync(incoming) ? readdirSync(incoming) : []);

const listed = await api('/api/projects');
const names = Array.isArray(listed.body) ? listed.body.map(p => p.name) : [];
if (JSON.stringify(names) !== '["Fixture: upload sizes"]') {
    console.log(`  FAIL  guard: the server is not serving the scratch library (${JSON.stringify(names)})`);
    console.log('\nRefusing to write: the server is not serving the fixture.');
    process.exit(1);
}
check('guard: the server is serving the scratch library and nothing else', true);

console.log('\n--- the limits ---');
const extract = await import(B + 'extract.js');
check('a file is kept whole up to 100 MB', extract.MAX_FILE_BYTES === 100 * MB, String(extract.MAX_FILE_BYTES));
check('a file is read for its text up to 500 MB', extract.MAX_TEXT_ONLY_BYTES === 500 * MB, String(extract.MAX_TEXT_ONLY_BYTES));
const chat = await import(B + 'chatAttachments.js');
check('a chat attachment keeps its 25 MB limit (it goes to the model)', chat.ATTACH_MAX_BYTES === 25 * MB, String(chat.ATTACH_MAX_BYTES));
const links = await import(B + 'linkReader.js');
check('a link keeps its 25 MB download limit', links.LINK_MAX_BYTES === 25 * MB, String(links.LINK_MAX_BYTES));
// The screens refuse and explain by the same numbers (src/utils/uploadLimits.ts).
const clientSource = readFileSync(new URL('../src/utils/uploadLimits.ts', import.meta.url), 'utf8');
const clientMb = (name) => Number(new RegExp(`export const ${name} = (\\d+) \\* MB;`).exec(clientSource)?.[1]) * MB;
check('the screens use the same three limits as the server',
    clientMb('MAX_FILE_BYTES') === extract.MAX_TEXT_ONLY_BYTES && clientMb('KEEP_ORIGINAL_BYTES') === extract.MAX_FILE_BYTES
        && clientMb('LINK_MAX_BYTES') === links.LINK_MAX_BYTES,
    `${clientMb('MAX_FILE_BYTES')} ${clientMb('KEEP_ORIGINAL_BYTES')} ${clientMb('LINK_MAX_BYTES')}`);
// The screens send files in requests of at most 20 files and 200 MB, and a
// bigger file alone, so the server reads one largest file per request.
const { uploadBatches } = await import(new URL('../src/utils/uploadLimits.ts', import.meta.url).href);
const sizes = (batches) => JSON.stringify(batches.map(b => b.map(s => s / MB)));
let batches = uploadBatches([10 * MB, 300 * MB, 50 * MB, 150 * MB, 20 * MB], s => s);
check('a file over 200 MB goes alone, and a request stays under 200 MB', sizes(batches) === '[[10],[300],[50,150],[20]]', sizes(batches));
batches = uploadBatches(Array.from({ length: 45 }, () => MB), s => s);
check('...and under 20 files', JSON.stringify(batches.map(b => b.length)) === '[20,20,5]', JSON.stringify(batches.map(b => b.length)));

console.log('\n--- the library upload ---');
let before = blobCount();
let r = await send('/api/documents/upload', [{ name: 'note.txt', bytes: small }], { projectId: pid });
let doc = r.body?.documents?.[0];
check('a small file is read', r.status === 200 && doc?.ok === true, `${r.status} ${JSON.stringify(r.body)}`);
check('...its original is stored', !!doc?.file_hash && blobCount() === before + 1 && doc?.text_only !== true, JSON.stringify(doc));
r = doc?.id ? await api(`/api/documents/${doc.id}/original`) : { status: 'none' };
check('...and opens', r.status === 200, String(r.status));
check('...and is read in full', doc?.truncated === false, JSON.stringify(doc));

// Exactly at the limit: kept whole, though it is four times the old 25 MB.
before = blobCount();
r = await send('/api/documents/upload', [{ name: 'at-limit.txt', bytes: bigText(100 * MB) }], { projectId: pid });
doc = r.body?.documents?.[0];
check('a file of exactly 100 MB is kept whole', r.status === 200 && doc?.ok === true && !!doc.file_hash && doc.text_only === false && blobCount() === before + 1,
    `${r.status} ${JSON.stringify(doc)?.slice(0, 300)} blobs ${before} -> ${blobCount()}`);

before = blobCount();
r = await send('/api/documents/upload', [{ name: 'manual.txt', bytes: bigText(BIG) }], { projectId: pid });
doc = r.body?.documents?.[0];
check('a file over 100 MB is read (it was refused at 25 MB)', r.status === 200 && doc?.ok === true, `${r.status} ${JSON.stringify(r.body)?.slice(0, 300)}`);
check('...its original is not stored', doc?.ok === true && doc.file_hash == null && blobCount() === before, `${JSON.stringify(doc)} blobs ${before} -> ${blobCount()}`);
check('...and the reply says only its text is kept', doc?.text_only === true, JSON.stringify(doc));
check('...and that only the first part of its text is used', doc?.truncated === true, JSON.stringify(doc));
const row = doc?.id ? db.prepare('SELECT file_hash, file_size, content FROM documents WHERE id = ?').get(doc.id) : null;
check('...the row holds its text and its size, and no original', !!row && row.file_hash == null && row.file_size === BIG && row.content.startsWith('Chapter 4 of the operating manual'),
    row ? `${row.file_hash} ${row.file_size} ${row.content.slice(0, 40)}` : 'no row');
check('...the material search finds it', !!doc?.id && db.prepare('SELECT COUNT(*) n FROM document_chunks WHERE document_id = ?').get(doc.id).n > 0);
r = doc?.id ? await api(`/api/documents/${doc.id}/original`) : { status: 'none' };
check('..."Open original" says there is none', r.status === 404, String(r.status));
check('nothing is left waiting on disk after the upload', leftovers().length === 0, JSON.stringify(leftovers()));
r = await send('/api/documents/upload', [{ name: 'note.txt', bytes: small }], { projectId: 999999 });
// Removed once the refusal is sent, so it is given a moment.
for (let i = 0; i < 50 && leftovers().length; i++) await new Promise(done => setTimeout(done, 20));
check('an upload refused before it is read leaves nothing waiting either', r.status === 404 && leftovers().length === 0, `${r.status} ${JSON.stringify(leftovers())}`);

// A client that goes away once the reading has begun (its first file is in):
// the files still waiting their turn are not read for nobody, and nothing of
// them is left behind.
const firstIn = db.prepare(`SELECT 1 FROM documents WHERE title = 'part-1.txt'`);
const leaving = await sendAndLeave('/api/documents/upload', [
    ...[1, 2, 3, 4].map(n => ({ name: `part-${n}.txt`, bytes: bigText(40 * MB) })),
    { name: 'never-read.txt', bytes: small },
], { projectId: pid }, () => !!firstIn.get());
// The server finishes the file it was reading; give it the time to.
for (let i = 0; i < 300 && leftovers().length; i++) await new Promise(done => setTimeout(done, 50));
await new Promise(done => setTimeout(done, 500));
const neverRead = db.prepare(`SELECT status FROM documents WHERE title = 'never-read.txt'`).all();
check('a client gone mid-upload: the files still waiting are not read', leaving === 'left' && neverRead.length === 0,
    `${leaving} ${JSON.stringify(neverRead)}`);
check('...nor left waiting on disk', leftovers().length === 0, JSON.stringify(leftovers()));

// Files waiting their turn may wait over an hour behind a long backlog: another
// upload's sweep must not take them. Once the first is in, the rest are made to
// look hours old, and a second upload arrives while they wait.
const waitFirst = db.prepare(`SELECT 1 FROM documents WHERE title = 'queued-1.txt'`);
const waiting = send('/api/documents/upload', [1, 2, 3, 4].map(n => ({ name: `queued-${n}.txt`, bytes: bigText(40 * MB) })), { projectId: pid });
for (let i = 0; i < 2000 && !waitFirst.get(); i++) await new Promise(done => setTimeout(done, 5));
const stillWaiting = leftovers().length;
const longAgo = (Date.now() - 2 * 3600 * 1000) / 1000;
for (const name of leftovers()) { try { utimesSync(join(incoming, name), longAgo, longAgo); } catch { /* read meanwhile */ } }
const swept = await send('/api/documents/staged', [{ name: 'note.txt', bytes: small }]);
const queued = (await waiting).body?.documents ?? [];
check('files waiting their turn are not swept by another upload, however old they look',
    stillWaiting > 0 && swept.status === 200 && queued.length === 4 && queued.every(d => d.ok === true),
    `${stillWaiting} waiting; ${JSON.stringify(queued.map(d => d.ok ? 'ok' : d.error))}`);

// Over 100 MB only the text is kept, so a scan with no text in it (its pages
// read as page marks alone) would keep nothing.
const blank = blankPdf(BIG);
before = blobCount();
r = await send('/api/documents/upload', [{ name: 'blank.pdf', bytes: blank }], { projectId: pid });
doc = r.body?.documents?.[0];
check('a file over 100 MB with no text is refused', r.status === 200 && doc?.ok === false && blobCount() === before,
    `${r.status} ${JSON.stringify(doc)?.slice(0, 300)}`);
r = await send('/api/documents/staged', [{ name: 'blank.pdf', bytes: blank }]);
const blankStaged = r.body?.documents?.[0];
check('...by the New course window too', r.status === 200 && blankStaged?.ok === false && blankStaged.reason === 'no_text',
    `${r.status} ${JSON.stringify(blankStaged)?.slice(0, 300)}`);

console.log('\n--- the New course window ---');
r = await send('/api/documents/staged', [{ name: 'note.txt', bytes: small }]);
let staged = r.body?.documents?.[0];
check('a small file is staged with its original', r.status === 200 && staged?.ok === true && staged.textOnly === false && staged.truncated === false, `${r.status} ${JSON.stringify(staged)}`);
before = blobCount();
r = await send('/api/documents/staged', [{ name: 'manual.txt', bytes: bigText(BIG) }]);
staged = r.body?.documents?.[0];
check('a file over 100 MB is staged', r.status === 200 && staged?.ok === true, `${r.status} ${JSON.stringify(r.body)?.slice(0, 300)}`);
check('...as text only, and the window is told', staged?.textOnly === true && staged.truncated === true && blobCount() === before, `${JSON.stringify(staged)?.slice(0, 300)} blobs ${before} -> ${blobCount()}`);
const stagedRow = staged?.id ? db.prepare('SELECT file_hash, file_size FROM staged_documents WHERE id = ?').get(staged.id) : null;
check('...its staged row has no original', !!stagedRow && stagedRow.file_hash == null && stagedRow.file_size === BIG, JSON.stringify(stagedRow));
r = staged?.id ? await api('/api/documents/staged/claim', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: Buffer.from(JSON.stringify({ projectId: pid, ids: [staged.id] })),
}) : { status: 'none' };
const claimedId = r.body?.documents?.[0]?.id;
const claimed = claimedId ? db.prepare('SELECT file_hash, content FROM documents WHERE id = ?').get(claimedId) : null;
check('...and goes into the course as text', !!claimed && claimed.file_hash == null && claimed.content.length > 0, `${r.status} ${JSON.stringify(r.body)}`);
check('nothing is left waiting on disk after staging', leftovers().length === 0, JSON.stringify(leftovers()));

console.log('\n--- over 500 MB ---');
r = await api('/api/documents/staged', {
    method: 'POST', declare: 500 * MB + 1024 * 1024,
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
});
check('a request over 500 MB is refused by its size, before it is read', r.status === 413, String(r.status));
check('...and the refusal names the 500 MB limit', r.body?.params?.mb === 500, JSON.stringify(r.body));
r = await api('/api/documents/upload', {
    method: 'POST', declare: 500 * MB + 1024 * 1024,
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
});
check('the library upload refuses it too', r.status === 413 && r.body?.params?.mb === 500, `${r.status} ${JSON.stringify(r.body)}`);
// The cap is 500 MB of file plus 64 KB for the form around it, and no more.
r = await api('/api/documents/upload', {
    method: 'POST', declare: 500 * MB + 65 * 1024,
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
});
check('...even just over the 64 KB the form around a file may take', r.status === 413, String(r.status));

console.log('\n--- a leftover from a crash ---');
mkdirSync(incoming, { recursive: true });
const old = join(incoming, 'left-by-a-crash');
const fresh = join(incoming, 'still-arriving');
writeFileSync(old, 'x');
writeFileSync(fresh, 'y');
const hoursAgo = (Date.now() - 2 * 3600 * 1000) / 1000;
utimesSync(old, hoursAgo, hoursAgo);
r = await send('/api/documents/staged', [{ name: 'note.txt', bytes: small }]);
check('an upload sweeps a file left waiting for hours', r.status === 200 && !existsSync(old), JSON.stringify(leftovers()));
check('...and leaves one that may still be arriving', existsSync(fresh));

console.log(`\n${pass} passed, ${fail} failed`);
try { db.close(); rmSync(scratch, { recursive: true, force: true }); } catch { /* swept by the OS */ }
process.exit(fail ? 1 : 0);
