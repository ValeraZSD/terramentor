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
import { NoRoomError, RoomHookError, keepFile, noRoomBody } from '../storageRoom.js';
import { kindAgrees, originalKind } from '../fileKinds.js';
import { dataPaths } from '../paths.js';
import { makePrivateDir } from '../privateFiles.js';
import { extractText, isTruncated, MAX_TEXT_ONLY_BYTES } from '../extract.js';
import { queueRecovery } from '../pdfRecovery.js';
import { rejectOversizedBody } from '../uploadGuard.js';
import { documentChunkIds, freeDocumentAssets } from '../documentAssets.js';
import { applyReadings, lookForScans, pageReader, readScan, scanStatus, scanSummary, stopReading } from '../scannedPages.js';
import { claimStaged, discardStaged, keepsOriginal, persistDocument, stageFile, stagedSummary, textOnlyRefusal } from '../stagedDocuments.js';
import { answerRefused, modelRefusal } from '../modelPermission.js';
import { getUiLanguage } from '../language.js';
import { languageFromAcceptHeader } from '../creationLanguage.js';
import { wrap } from './request.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, errorFields, keptBody, keyed, KeyedError } from '../clientError.js';
import { citedDocumentReadings, inertTitle } from '../citations.js';
import { SUPPORT_MAX } from '../citedPassages.js';
import { openPassage } from '../passageLinks.js';

const app = routeTable('documents');

// Uploads wait on disk and are read one at a time, never held in memory
// together. Each is removed once read, and a request's leftovers when it ends.
// Leftovers of a crash are swept once an hour old, never a file a live request
// holds or another server on the same library is receiving.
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

// One file read at a time across all upload requests: reading a PDF takes a
// multiple of its size in memory, and parallel batches would multiply that. The
// work is CPU-bound on this thread anyway.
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
 * Run an upload handler over its files, then remove whatever it did not read
 * (early refusal, throw, client gone). A gone client stops reading at the next
 * file, so waiting files are not read for nobody nor recorded as failed.
 */
async function withUploads(req, res, handle) {
    let gone = false;
    res.on('close', () => { if (!res.writableFinished) gone = true; });
    try { return await handle(() => gone); }
    finally { for (const file of req.files || []) release(file); }
}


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

// Who a new document belongs to: a project, a topic, or a topic AND the project
// it is in (what the vault sends). The topic must be in that project, or
// exports and course deletes would hit the wrong course. Returns `{ status,
// error }` or null.
function documentOwnerError(projectId, nodeId) {
    if (!projectId && !nodeId) return { status: 400, ...apiError('projectId or nodeId is required') };
    // Objects and booleans (`Number(true)` is 1) must not reach better-sqlite3:
    // the bind throws.
    const notAnId = (v) => !!v && !((typeof v === 'number' || typeof v === 'string') && Number.isSafeInteger(Number(v)) && Number(v) > 0);
    if (notAnId(projectId) || notAnId(nodeId)) return { status: 400, ...apiError('projectId and nodeId must be whole numbers') };
    if (projectId && !db.prepare('SELECT 1 FROM live_projects projects WHERE id = ?').get(projectId)) {
        return { status: 404, ...keyed('Course not found') };
    }
    if (nodeId) {
        const node = db.prepare('SELECT project_id FROM live_nodes nodes WHERE id = ?').get(nodeId);
        if (!node) return { status: 404, ...keyed('Topic not found') };
        if (projectId && node.project_id !== Number(projectId)) {
            return { status: 400, ...keyed('The topic belongs to another course') };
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
    // Row and chunks in one transaction: a document without chunks has nothing
    // to search.
    const docId = db.transaction(() => {
        const id = db.prepare('INSERT INTO documents (node_id, project_id, title, content, file_type) VALUES (?, ?, ?, ?, ?)')
            .run(nodeId || null, projectId || null, title, content, fileType).lastInsertRowid;
        chunks.forEach((chunk, index) => insertChunk.run(id, index, chunk));
        return id;
    })();
    indexDocument(docId); // background semantic indexing (no-op if embeddings off)
    res.json({ id: docId, chunks: chunks.length });
});

// Each file is type-validated (magic bytes), text-extracted, stored in the
// content-addressed blob store and indexed. A file that fails to parse is
// recorded with status='failed' and its error; it never aborts the batch.
const handleVaultUpload = (req, res, next) =>
    // A request carries at most one largest file plus a margin for the form;
    // larger bodies are refused before touching disk.
    rejectOversizedBody(MAX_TEXT_ONLY_BYTES + 64 * 1024)(req, res, () => {
        sweepIncoming();
        vaultUpload.array('files')(req, res, (err) => {
            // multer removes its files on failure; on success withUploads
            // releases them.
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
    // Checked before any file is read: a missing owner fails the foreign key,
    // and the per-file catch would then fail recording it with the same key,
    // leaving the request unanswered.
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
                const { hash, size } = keep ? keepFile('vault', buffer, { text }) : { hash: null, size: buffer.length };
                // Row, chunks, background index and PDF math recovery; shared
                // with the staged claim.
                const { docId, chunkCount } = persistDocument({
                    nodeId, projectId, title, text, kind, filename: file.originalname, hash, size, pageCount: meta.pageCount ?? null,
                });
                if (kind === 'pdf' && hash) {
                    await lookForScans(buffer, hash, text);
                    applyReadings(hash);
                }
                return {
                    ok: true, id: docId, title, file_type: kind, file_hash: hash, file_size: size, page_count: meta.pageCount ?? null, status: 'ready', chunks: chunkCount,
                    text_only: !keep, truncated: isTruncated(text),
                };
            });
            if (!result) break; // the client went away
            results.push(result);
        } catch (err) {
            // No row for a file with no room: nothing is wrong with it, and a
            // row would sit in the list for the learner to clear.
            if (err instanceof NoRoomError) {
                results.push({ ok: false, title, status: 'failed', ...noRoomBody(err) });
                continue;
            }
            // Nor for a broken hook: the file is as good as it was.
            if (err instanceof RoomHookError) {
                console.error(`[storage] ${err.message}`, err.cause ?? '');
                results.push({ ok: false, title, status: 'failed', ...keyed('Extraction failed') });
                continue;
            }
            // Stored and shown beside the file on every visit, with its key so
            // it can be said in the learner's language (storedReason).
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

// Files from the New project dialog, read before the project exists
// (server/stagedDocuments.js) because an AI creation builds its outline from
// them. Each returns what the dialog shows, or why it cannot be used.
app.post('/api/documents/staged', handleVaultUpload, wrap((req, res) => withUploads(req, res, async (isGone) => {
    const files = req.files || [];
    if (files.length === 0) return res.status(400).json(keyed('No files uploaded'));
    const documents = [];
    // Language hint matches the creation's own reading (stagedDocuments.js
    // filesLanguage).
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
        return res.status(404).json(keyed('Course not found'));
    }
    const claimed = claimStaged(ids, projectId);
    res.json({ documents: [...claimed].map(([stagedId, id]) => ({ stagedId, id })) });
});

// One staged file again, once its scanned pages are read.
app.get('/api/documents/staged/:id', (req, res) => {
    const row = db.prepare('SELECT * FROM staged_documents WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json(keyed('Document not found'));
    res.json(stagedSummary(row, { hint: getUiLanguage() || languageFromAcceptHeader(req.headers['accept-language']) }));
});

// The scanned pages of one stored PDF (server/scannedPages.js), by the file's
// hash: the same pages whether it waits in the New course window or is in a
// course. Reading starts only here, on the learner's press.
app.get('/api/scans/:hash', wrap(async (req, res) => {
    const scan = await scanStatus(req.params.hash);
    if (!scan) return res.status(404).json(keyed('Document not found'));
    res.json(scan);
}));

app.post('/api/scans/:hash/read', wrap(async (req, res) => {
    const { hash } = req.params;
    const row = db.prepare('SELECT title, project_id FROM live_documents documents WHERE file_hash = ? ORDER BY id DESC').get(hash)
        ?? db.prepare('SELECT title, NULL AS project_id FROM staged_documents WHERE file_hash = ?').get(hash);
    if (!row || !scanSummary(hash)) return res.status(404).json(keyed('Document not found'));
    // Read by the app itself, a page goes nowhere; read by a model, it needs the learner's yes.
    const { settings } = await pageReader();
    const refusal = settings ? modelRefusal(settings) : null;
    if (refusal) return answerRefused(res, refusal);
    await readScan(hash, { again: req.body?.again === true, title: row.title, projectId: row.project_id });
    res.json(await scanStatus(hash));
}));

app.post('/api/scans/:hash/stop', wrap(async (req, res) => {
    stopReading(req.params.hash);
    res.json(await scanStatus(req.params.hash));
}));

app.delete('/api/documents/staged/:id', (req, res) => {
    res.json({ removed: discardStaged(req.params.id) });
});

/**
 * A row with its could-not-read reason as `serverText` reads it: English
 * `error`, plus `messageKey` and `params` when stored.
 */
function storedReason({ error_key: key, error_params: values, ...row }) {
    if (!key) return row;
    let params = null;
    try { params = values ? JSON.parse(values) : null; } catch { params = null; }
    return { ...row, messageKey: key, ...(params && typeof params === 'object' && !Array.isArray(params) ? { params } : {}) };
}

app.get('/api/documents', (req, res) => {
    const { nodeId, projectId } = req.query;
    // char_count: characters extracted per file; LENGTH() counts characters on
    // TEXT.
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
    res.json(documents.map(d => ({ ...storedReason(d), scan: d.file_type === 'pdf' ? scanSummary(d.file_hash) : null })));
});

// Which documents an answer's Sources entries name, so the line can open them. A
// title is matched exactly, never loosely: opening the wrong file is worse than
// none. The file's NAME stands in only for a document with no title (as
// read_document, libraryReads.js `readDocument`). A title shared by two
// different files opens neither (`shared: true`); the same file filed twice (one
// `file_hash`) is one file. Failed imports are skipped: they have no text, so no
// answer read them. One request per answer.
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
                // Kinds /original serves inline rather than as a download.
                inline: original && (d.file_type === 'pdf' || d.file_type === 'text' || IMAGE_KINDS.includes(d.file_type)),
            };
        }
        return { entry, id: null };
    }));
});

// The document an answer's or a lesson's citation points at, open at the words
// that support it (server/passageLinks.js). A document that is gone or no longer
// holds the words is an answer, not an error. POST: the words are the learner's
// own document, which does not belong in an address.
app.post('/api/documents/passage', (req, res) => {
    const { doc, from = 0, to = null, text = '', begins = '' } = req.body ?? {};
    if (typeof doc !== 'string' || !doc || doc.length > 64) return res.status(400).json(apiError('doc must be a document uuid'));
    if (!Number.isSafeInteger(from) || from < 0) return res.status(400).json(apiError('from must be a whole number'));
    if (to !== null && (!Number.isSafeInteger(to) || to < 0)) return res.status(400).json(apiError('to must be a whole number'));
    if (typeof text !== 'string' || text.length > SUPPORT_MAX) return res.status(400).json(apiError(`text must be a string of at most ${SUPPORT_MAX} characters`));
    if (typeof begins !== 'string' || begins.length > SUPPORT_MAX) return res.status(400).json(apiError(`begins must be a string of at most ${SUPPORT_MAX} characters`));
    res.json(openPassage({ doc, from, to, text, begins }));
});

// Full extracted text of one document, for the vault's "view extracted text"
// preview.
app.get('/api/documents/:id/text', (req, res) => {
    const doc = db.prepare('SELECT title, content, status, file_hash, error, error_key, error_params FROM live_documents documents WHERE id = ?').get(req.params.id);
    if (!doc) return res.status(404).json(keyed('Document not found'));
    const { error, messageKey, params } = storedReason(doc);
    res.json({
        title: doc.title,
        status: doc.status,
        error,
        ...(messageKey ? { messageKey } : {}),
        ...(params ? { params } : {}),
        original: !!doc.file_hash && doc.status !== 'failed',
        char_count: doc.content ? doc.content.length : 0,
        content: doc.content || '',
    });
});

// Re-run math recovery for one PDF; recovery does not retry on its own after a
// vision model is connected. `force` bypasses the settings gate and the "already
// recovered" guard.
app.post('/api/documents/:id/recover', (req, res) => {
    const doc = db.prepare('SELECT id, file_type, file_hash, status FROM live_documents documents WHERE id = ?').get(req.params.id);
    if (!doc) return res.status(404).json(keyed('Document not found'));
    if (doc.file_type !== 'pdf') return res.status(400).json(keyed('Math recovery only applies to PDFs'));
    if (!doc.file_hash) return res.status(400).json(keyed('No original stored for this document'));
    // A failed extraction has no text layer to improve: re-upload instead.
    if (doc.status === 'failed') return res.status(400).json(keyed('Document extraction failed — re-upload it instead'));
    db.prepare('UPDATE documents SET recovery_status = ? WHERE id = ?').run('pending', doc.id);
    queueRecovery(doc.id, { force: true });
    res.json({ ok: true, recovery_status: 'pending' });
});

// Streams the stored original: inline for PDFs, text and images, download
// otherwise.
app.get('/api/documents/:id/original', (req, res) => {
    const doc = db.prepare('SELECT title, file_type, file_hash, original_filename FROM live_documents documents WHERE id = ?').get(req.params.id);
    if (!doc) return res.status(404).json(keyed('Document not found'));
    if (!doc.file_hash) return res.status(404).json(keyed('No original stored for this document (text-only)'));
    let filePath, head;
    try {
        filePath = vaultStorage.pathFor(doc.file_hash);
        head = vaultStorage.readRange(doc.file_hash, 0, 8000);
    } catch {
        return res.status(404).json(keyed('Original file is missing from the vault'));
    }
    // contentDisposition handles non-Latin-1 filenames, which a raw header
    // would throw on.
    // The row's kind is believed only when the bytes agree (fileKinds.js): a
    // row can arrive from another copy (syncFiles.js). Anything else is a
    // download, never a page.
    const agrees = kindAgrees(doc.file_type, originalKind(head));
    const inline = agrees && (doc.file_type === 'pdf' || doc.file_type === 'text' || IMAGE_KINDS.includes(doc.file_type));
    res.setHeader('Content-Type', (agrees && MIME_BY_KIND[doc.file_type]) || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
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
