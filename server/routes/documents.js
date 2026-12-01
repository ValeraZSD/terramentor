// /api/documents: the vault (upload, text, original, recovery, delete, search).
import db from '../database.js';
import { contentDisposition } from '../httpHeaders.js';
import { chunkText, searchDocuments } from '../ai.js';
import { indexDocument } from '../embeddings.js';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import vaultStorage from '../vaultStorage.js';
import { dataPaths } from '../paths.js';
import { makePrivateDir } from '../privateFiles.js';
import { extractText, isTruncated, MAX_TEXT_ONLY_BYTES } from '../extract.js';
import { queueRecovery } from '../pdfRecovery.js';
import { rejectOversizedBody } from '../uploadGuard.js';
import { documentChunkIds, freeDocumentAssets } from '../documentAssets.js';
import { claimStaged, discardStaged, keepsOriginal, persistDocument, stageFile, textOnlyRefusal } from '../stagedDocuments.js';
import { getUiLanguage } from '../language.js';
import { languageFromAcceptHeader } from '../creationLanguage.js';
import { wrap } from './request.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, errorFields, keptBody, keyed, KeyedError } from '../clientError.js';
import { citedDocumentReadings, inertTitle } from '../citations.js';

const app = routeTable('documents');

// Uploads wait on disk, in the library's own folder, and are read one at a
// time: a batch of large files held in memory together is what the old 25 MB
// limit was guarding against. Each is removed once it is read, and its
// request's leftovers when the request ends; what a crash left is swept at
// start and by later uploads once it is an hour old (never a file a live
// request still holds, nor one another server on the same library is still
// receiving).
const INCOMING = path.join(dataPaths().vaultRoot, 'incoming');
const INCOMING_STALE_MS = 60 * 60 * 1000;
/** Uploads a live request holds, waiting their turn to be read. */
const held = new Set();
const vaultUpload = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => {
            try { makePrivateDir(INCOMING); cb(null, INCOMING); } catch (err) { cb(err); }
        },
        filename: (req, file, cb) => cb(null, randomUUID()),
    }),
    limits: { fileSize: MAX_TEXT_ONLY_BYTES, files: 100 },
});

function sweepIncoming() {
    let names = [];
    try { names = fs.readdirSync(INCOMING); } catch { return; }
    const now = Date.now();
    for (const name of names) {
        const p = path.join(INCOMING, name);
        if (held.has(p)) continue;
        try { if (now - fs.statSync(p).mtimeMs > INCOMING_STALE_MS) fs.unlinkSync(p); } catch { /* gone already */ }
    }
}
sweepIncoming();

// One file read at a time across every upload request: reading a PDF takes
// about three times its size in memory, and the New course window sends its
// batches together, so ten 300 MB files read side by side would need ~9 GB.
// The reading is CPU work on this one thread anyway, so nothing is slower.
let reading = Promise.resolve();
function oneAtATime(work) {
    const run = reading.then(work, work);
    reading = run.catch(() => {});
    return run;
}

function release(file) {
    held.delete(file.path);
    try { fs.rmSync(file.path, { force: true }); } catch { /* the sweep gets it */ }
}

/** One upload's bytes; the waiting file goes as soon as it is read. */
async function readUploaded(file) {
    try { return await fs.promises.readFile(file.path); }
    finally { release(file); }
}

/**
 * Run an upload request's handler over its files, then remove whatever it did
 * not read: an early refusal, a throw, or a client that went away. A client
 * gone stops the reading at the next file, so the files waiting their turn
 * are not read for nobody (nor recorded as failed when they are found gone).
 */
async function withUploads(req, res, handle) {
    let gone = false;
    res.on('close', () => { if (!res.writableFinished) gone = true; });
    try { return await handle(() => gone); }
    finally { for (const file of req.files || []) release(file); }
}


// MIME type for inline viewing of an original by its logical kind/extension.
const MIME_BY_KIND = {
    pdf: 'application/pdf',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    text: 'text/plain; charset=utf-8',
    jpg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
};
const IMAGE_KINDS = ['jpg', 'png', 'webp'];

// DOCUMENTS

// Who a new document belongs to: a project, a topic, or a topic AND the
// project it is in (what the vault sends). Both ids were stored as
// sent, so a topic of one course could be filed under another course too:
// both courses' exports then shipped it, and deleting the wrong course
// cascaded it away from the topic it hung on. A missing owner was a 500 from
// the foreign key. Returns `{ status, error }` or null.
function documentOwnerError(projectId, nodeId) {
    if (!projectId && !nodeId) return { status: 400, ...apiError('projectId or nodeId is required') };
    // An object here reached better-sqlite3 as named bindings and threw, and a
    // boolean (`Number(true)` is 1) failed the bind the same way.
    const notAnId = (v) => !!v && !((typeof v === 'number' || typeof v === 'string') && Number.isSafeInteger(Number(v)) && Number(v) > 0);
    if (notAnId(projectId) || notAnId(nodeId)) return { status: 400, ...apiError('projectId and nodeId must be whole numbers') };
    if (projectId && !db.prepare('SELECT 1 FROM live_projects projects WHERE id = ?').get(projectId)) {
        return { status: 404, ...keyed('Project not found') };
    }
    if (nodeId) {
        const node = db.prepare('SELECT project_id FROM live_nodes nodes WHERE id = ?').get(nodeId);
        if (!node) return { status: 404, ...keyed('Topic not found') };
        if (projectId && node.project_id !== Number(projectId)) {
            return { status: 400, ...keyed('The topic belongs to another project') };
        }
    }
    return null;
}

app.post('/api/documents', (req, res) => {
    const { nodeId, projectId, title, content, fileType = 'text' } = req.body;
    if (typeof title !== 'string' || !title.trim()) return res.status(400).json(keyed('A document needs a title'));
    if (typeof content !== 'string') return res.status(400).json(keyed('A document needs its text as content'));
    if (typeof fileType !== 'string') return res.status(400).json(apiError('fileType must be text'));
    const owner = documentOwnerError(projectId, nodeId);
    if (owner) return res.status(owner.status).json(errorFields(owner));
    const chunks = chunkText(content);
    const insertChunk = db.prepare('INSERT INTO document_chunks (document_id, chunk_index, content) VALUES (?, ?, ?)');
    // The row and its chunks together: a document whose chunks failed to
    // write was a title with nothing to search.
    const docId = db.transaction(() => {
        const id = db.prepare('INSERT INTO documents (node_id, project_id, title, content, file_type) VALUES (?, ?, ?, ?, ?)')
            .run(nodeId || null, projectId || null, title, content, fileType).lastInsertRowid;
        chunks.forEach((chunk, index) => insertChunk.run(id, index, chunk));
        return id;
    })();
    indexDocument(docId); // background semantic indexing (no-op if embeddings off)
    res.json({ id: docId, chunks: chunks.length });
});

// Upload one or more original files into a project/node vault. Each file is
// type-validated (magic bytes), text-extracted, its original stored in the
// content-addressed blob store, and indexed for RAG. A file that fails to parse
// is recorded with status='failed' + error so the user sees why — it never
// aborts the batch or crashes the server.
const handleVaultUpload = (req, res, next) =>
    // One request carries at most one largest file (the margin is the form
    // around it): the window sends files in batches, and the disk the uploads
    // wait on is the learner's.
    rejectOversizedBody(MAX_TEXT_ONLY_BYTES + 64 * 1024)(req, res, () => {
        sweepIncoming();
        vaultUpload.array('files')(req, res, (err) => {
            // multer removes what it wrote when it fails; on success the
            // request holds its files until withUploads lets them go.
            if (err) {
                const body = err.code === 'LIMIT_FILE_SIZE'
                    ? keyed('File exceeds the {{mb}} MB limit', { mb: Math.round(MAX_TEXT_ONLY_BYTES / 1024 / 1024) })
                    : err.code === 'LIMIT_FILE_COUNT'
                        ? keyed('Too many files in one upload (max 100) — please upload in smaller batches')
                        : err.message ? errorBody(err, 400) : keyed('Upload failed');
                return res.status(400).json(body);
            }
            for (const file of req.files || []) held.add(file.path);
            next();
        });
    });

app.post('/api/documents/upload', handleVaultUpload, wrap((req, res) => withUploads(req, res, async (isGone) => {
    const projectId = req.body.projectId ? Number(req.body.projectId) : null;
    const nodeId = req.body.nodeId ? Number(req.body.nodeId) : null;
    // Checked before any file is read: a missing owner fails the documents
    // row's foreign key, and the per-file catch below then tried to record the
    // failure with the SAME foreign key — the second throw left the async
    // handler and the request was never answered.
    const owner = documentOwnerError(projectId, nodeId);
    if (owner) return res.status(owner.status).json(errorFields(owner));

    const files = req.files || [];
    if (files.length === 0) return res.status(400).json(keyed('No files uploaded'));

    const results = [];
    for (const file of files) {
        const title = (file.originalname || 'file').slice(0, 500);
        try {
            const result = await oneAtATime(async () => {
                if (isGone()) return null;
                const buffer = await readUploaded(file);
                // Extraction also validates the type (throws on disallowed/mismatched).
                const { text, kind, meta } = await extractText(buffer, file.originalname);
                // Over MAX_FILE_BYTES only the text is kept (stagedDocuments.js).
                const keep = keepsOriginal(buffer.length);
                const refusal = keep ? null : textOnlyRefusal(text);
                if (refusal) throw new KeyedError(refusal.messageKey, refusal.params);
                const { hash, size } = keep ? vaultStorage.put(buffer) : { hash: null, size: buffer.length };
                // The row, its chunks, the background index and (for a PDF) math
                // recovery — shared with a claim from the New project dialog.
                const { docId, chunkCount } = persistDocument({
                    nodeId, projectId, title, text, kind, filename: file.originalname, hash, size, pageCount: meta.pageCount ?? null,
                });
                return {
                    ok: true, id: docId, title, file_type: kind, file_hash: hash, file_size: size, page_count: meta.pageCount ?? null, status: 'ready', chunks: chunkCount,
                    text_only: !keep, truncated: isTruncated(text),
                };
            });
            if (!result) break; // the client went away
            results.push(result);
        } catch (err) {
            // Shown in the vault beside the file, now and on every later visit,
            // so the stored reason is the learner's version of it too, kept
            // with its key to be said in their language (storedReason).
            const why = keptBody(err, keyed('Extraction failed'));
            const r = db.prepare(`INSERT INTO documents
                (node_id, project_id, title, content, file_type, original_filename, status, error, error_key, error_params)
                VALUES (?, ?, ?, '', 'unknown', ?, 'failed', ?, ?, ?)`)
                .run(nodeId, projectId, title, file.originalname, why.error, why.messageKey ?? null, why.params ? JSON.stringify(why.params) : null);
            results.push({ ok: false, id: r.lastInsertRowid, title, status: 'failed', ...why });
        }
    }
    res.json({ documents: results });
})));

// Files dropped into the New project dialog, read before the project exists
// (server/stagedDocuments.js): an AI creation builds its outline from them, so
// they have to be extracted and mapped before its first model call. Each comes
// back with what the dialog shows — pages, characters, the contents found — or
// with why it cannot be used.
app.post('/api/documents/staged', handleVaultUpload, wrap((req, res) => withUploads(req, res, async (isGone) => {
    const files = req.files || [];
    if (files.length === 0) return res.status(400).json(keyed('No files uploaded'));
    const documents = [];
    // Each file's language is read with the interface language as its hint,
    // exactly as the creation reads the files (stagedDocuments.js filesLanguage).
    const hint = getUiLanguage() || languageFromAcceptHeader(req.headers['accept-language']);
    for (const file of files) {
        const staged = await oneAtATime(async () => (isGone() ? null : stageFile(await readUploaded(file), file.originalname, Date.now(), { hint })));
        if (!staged) break; // the client went away
        documents.push(staged);
    }
    res.json({ documents });
})));

// "Create empty" with staged files: they go to the new project as they are.
app.post('/api/documents/staged/claim', (req, res) => {
    const projectId = Number(req.body?.projectId);
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).slice(0, 100) : [];
    if (!projectId || !db.prepare('SELECT 1 FROM live_projects projects WHERE id = ?').get(projectId)) {
        return res.status(404).json(keyed('Project not found'));
    }
    const claimed = claimStaged(ids, projectId);
    res.json({ documents: [...claimed].map(([stagedId, id]) => ({ stagedId, id })) });
});

app.delete('/api/documents/staged/:id', (req, res) => {
    res.json({ removed: discardStaged(req.params.id) });
});

/**
 * A row with its could-not-read reason as a body `serverText` reads: the
 * English `error`, and `messageKey` + `params` from the columns that keep them
 * (a row from before them has the English only).
 */
function storedReason({ error_key: key, error_params: values, ...row }) {
    if (!key) return row;
    let params = null;
    try { params = values ? JSON.parse(values) : null; } catch { params = null; }
    return { ...row, messageKey: key, ...(params && typeof params === 'object' && !Array.isArray(params) ? { params } : {}) };
}

app.get('/api/documents', (req, res) => {
    const { nodeId, projectId } = req.query;
    // char_count exposes how much text was extracted per file (shown in the vault
    // list, e.g. "12,340 chars"). LENGTH() counts characters on a TEXT column.
    let sql = `SELECT id, node_id, project_id, title, file_type, original_filename,
                      file_hash, file_size, status, error, error_key, error_params, page_count, embedding_status,
                      recovery_status, recovery_meta, created_at,
                      LENGTH(content) as char_count
               FROM live_documents documents`;
    const params = [];
    // Passing both scopes returns node-or-project docs (matches RAG retrieval, so
    // the tutor's "Use docs (N)" count includes the project vault); a single scope
    // filters to just that level.
    if (nodeId && projectId) { sql += ' WHERE (node_id = ? OR project_id = ?)'; params.push(nodeId, projectId); }
    else if (nodeId) { sql += ' WHERE node_id = ?'; params.push(nodeId); }
    else if (projectId) { sql += ' WHERE project_id = ?'; params.push(projectId); }
    sql += ' ORDER BY created_at DESC';
    const documents = db.prepare(sql).all(...params);
    res.json(documents.map(storedReason));
});

// Which documents the entries of an answer's Sources line name, so the line can
// open them. The line names a document by its title (server/citations.js), as
// every stored answer since the first one did, so the title is matched exactly,
// as written there, never loosely: opening a different file than the one the
// answer read would be worse than opening none. The file's NAME stands in only
// for a document with no title, as read_document names one (libraryReads.js
// `readDocument`). A title two different files share opens neither
// (`shared: true`); the same file filed twice (one `file_hash`) is one file.
// A failed import is not a file here at all: it has no text, so no answer
// read it, and its row must not make the retry that worked look shared.
// One request per answer, for every entry on its line.
const CITED_MAX_ENTRIES = 20;
const CITED_MAX_CHARS = 500;
let citedDocs;
const citedDocsStmt = () => (citedDocs ??= db.prepare("SELECT id, title, original_filename, file_type, file_hash, page_count FROM live_documents documents WHERE status IS NOT 'failed' ORDER BY id DESC"));
app.get('/api/documents/cited', (req, res) => {
    const raw = req.query.entry;
    const entries = (Array.isArray(raw) ? raw : raw == null ? [] : [raw]);
    if (entries.length > CITED_MAX_ENTRIES || entries.some(e => typeof e !== 'string' || e.length > CITED_MAX_CHARS)) {
        return res.status(400).json(apiError(`entry must be up to ${CITED_MAX_ENTRIES} strings of at most ${CITED_MAX_CHARS} characters`));
    }
    if (!entries.length) return res.json([]);
    // name → the newest document of that name, or SHARED when two different files carry it.
    const SHARED = Symbol('shared');
    const byTitle = new Map();
    for (const d of citedDocsStmt().all()) {
        const name = String(d.title ?? '').trim() ? d.title : d.original_filename;
        const key = name ? inertTitle(name) : '';
        if (!key) continue;
        const seen = byTitle.get(key);
        if (seen === undefined) byTitle.set(key, { ...d, name });
        else if (seen !== SHARED && !(seen.file_hash && seen.file_hash === d.file_hash)) byTitle.set(key, SHARED);
    }
    res.json(entries.map((entry) => {
        for (const { title, page } of citedDocumentReadings(entry)) {
            const d = byTitle.get(title);
            if (!d) continue;
            if (d === SHARED) return { entry, id: null, shared: true };
            const original = !!d.file_hash;
            return {
                entry,
                id: d.id,
                title: d.name,
                page: page && (!d.page_count || page <= d.page_count) ? page : null,
                original,
                // Opened in the browser (a PDF at its page, a picture, plain
                // text) rather than downloaded: the kinds /original serves inline.
                inline: original && (d.file_type === 'pdf' || d.file_type === 'text' || IMAGE_KINDS.includes(d.file_type)),
            };
        }
        return { entry, id: null };
    }));
});

// Return the full extracted text of one document, for the "view extracted text"
// preview in the vault. Capped so a huge file can't blow up the response.
app.get('/api/documents/:id/text', (req, res) => {
    const doc = db.prepare('SELECT title, content, status, error, error_key, error_params FROM live_documents documents WHERE id = ?').get(req.params.id);
    if (!doc) return res.status(404).json(keyed('Document not found'));
    const { error, messageKey, params } = storedReason(doc);
    res.json({
        title: doc.title,
        status: doc.status,
        error,
        ...(messageKey ? { messageKey } : {}),
        ...(params ? { params } : {}),
        char_count: doc.content ? doc.content.length : 0,
        content: doc.content || '',
    });
});

// Re-run math recovery for one PDF. Used after the user connects a vision model
// (recovery doesn't self-heal — a doc that fell back to OCR, or ran with no
// vision model, won't retry on its own). `force` bypasses the settings gate and
// the "already recovered" guard so this always re-reads the original.
app.post('/api/documents/:id/recover', (req, res) => {
    const doc = db.prepare('SELECT id, file_type, file_hash, status FROM live_documents documents WHERE id = ?').get(req.params.id);
    if (!doc) return res.status(404).json(keyed('Document not found'));
    if (doc.file_type !== 'pdf') return res.status(400).json(keyed('Math recovery only applies to PDFs'));
    if (!doc.file_hash) return res.status(400).json(keyed('No original stored for this document'));
    // Same eligibility the vault UI applies: a doc whose extraction failed has no
    // text layer to improve on — re-upload is the fix, not recovery.
    if (doc.status === 'failed') return res.status(400).json(keyed('Document extraction failed — re-upload it instead'));
    db.prepare('UPDATE documents SET recovery_status = ? WHERE id = ?').run('pending', doc.id);
    queueRecovery(doc.id, { force: true });
    res.json({ ok: true, recovery_status: 'pending' });
});

// Stream the stored original for "open original". Served inline so PDFs/images
// open in the browser; falls back to download for office formats.
app.get('/api/documents/:id/original', (req, res) => {
    const doc = db.prepare('SELECT title, file_type, file_hash, original_filename FROM live_documents documents WHERE id = ?').get(req.params.id);
    if (!doc) return res.status(404).json(keyed('Document not found'));
    if (!doc.file_hash) return res.status(404).json(keyed('No original stored for this document (text-only)'));
    let filePath;
    try {
        filePath = vaultStorage.pathFor(doc.file_hash);
    } catch {
        return res.status(404).json(keyed('Original file is missing from the vault'));
    }
    // The same header trap as /api/media: a vault original stored under a
    // non-Latin-1 filename would have thrown here too.
    const inline = doc.file_type === 'pdf' || doc.file_type === 'text' || IMAGE_KINDS.includes(doc.file_type);
    res.setHeader('Content-Type', MIME_BY_KIND[doc.file_type] || 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(doc.original_filename || doc.title, { inline }));
    fs.createReadStream(filePath).on('error', () => { if (!res.headersSent) res.status(500).end(); }).pipe(res);
});

app.delete('/api/documents/:id', (req, res) => {
    // A file of a deleted course or topic waits for its Restore; it is removed
    // for good only with them (softDelete.js purge).
    const doc = db.prepare('SELECT id, file_hash FROM live_documents documents WHERE id = ?').get(req.params.id);
    if (!doc) return res.status(404).json(keyed('Document not found'));
    const docs = [doc];
    const chunkIds = documentChunkIds(docs);

    db.prepare('DELETE FROM documents WHERE id = ?').run(doc.id);

    freeDocumentAssets(docs, chunkIds);
    res.json({ success: true });
});

app.post('/api/documents/search', wrap(async (req, res) => {
    const { query, nodeId, projectId, limit = 5 } = req.body;
    const results = await searchDocuments(query, nodeId, projectId, limit);
    res.json(results);
}));

export const routes = app.takeRoutes();
