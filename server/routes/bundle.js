// The .studyvault bundle: one project or the whole library, out and in.
import db from '../database.js';
import { contentDisposition } from '../httpHeaders.js';
import { chunkText } from '../ai.js';
import { logActivity } from '../activityLog.js';
import { indexDocument } from '../embeddings.js';
import { scheduleNodeSync } from '../nodeEmbeddings.js';
import { learnersSearchWords, scheduleSearchWords, setSearchWords } from '../searchWords.js';
import { projectTeaches, setProjectTeaches } from '../nodeRole.js';
import multer from 'multer';
import fs from 'node:fs';
import JSZip from 'jszip';
import vaultStorage, { mediaStorage } from '../vaultStorage.js';
import { NoRoomError, RoomHookError, answerRoomError, importsInTurn, isRoomError, keepFile, keepWhole, noRoomBody } from '../storageRoom.js';
import { freeMediaFiles, rowsSettled } from '../vaultBlobs.js';
import { assertZipSafe, extractText, MAX_FILE_BYTES, readZipEntry } from '../extract.js';
import { LIBRARY_MANIFEST, parseLibraryManifest } from '../libraryArchive.js';
import { queueRecovery } from '../pdfRecovery.js';
import { lookThroughLibrary } from '../scannedPages.js';
import { adoptReadings, sparsePages, withReadings } from '../pageReadings.js';
import { rejectOversizedBody } from '../uploadGuard.js';
import {
    applyImportedCardDial, childrenLookup, claimUuid, exportedFlashcards, exportedQuestions, exportedResourceRows,
    insertImportedTree, newPerDaySetting, projectMediaNames, provenanceModel,
} from '../courseFiles.js';
import { dropBlankCards } from '../curriculumSchema.js';
import { BUNDLE_ZIP_LIMITS, BundleRefusal, readBundleCourse, restoreCardMedia, underlying } from '../bundleCourse.js';
import { wrap } from './request.js';
import { nextProjectPosition } from './projectRows.js';
import { routeTable } from './routeTable.js';
import { errorBody, keyed, publicBody, publicMessage } from '../clientError.js';
import { recordInstalledBase } from '../courseUpdate.js';
import { exportedPhotos } from '../topicPhotos.js';

const app = routeTable('bundle');

// A bundle is a zip: manifest.json (project, node tree, document metadata,
// extracted text) plus blobs/<sha256> originals. The plain JSON export/import
// (routes/importExport.js) is the files-free path.
const bundleUpload = multer({
    storage: multer.memoryStorage(),
    // A library archive is its bundles side by side, so the upload may be
    // MAX_LIBRARY_UPLOAD_BYTES; a lone bundle's cap is enforced once the archive
    // says which it is.
    limits: { fileSize: 1024 * 1024 * 1024 },
});

/**
 * One vault original inside a bundle. Twice `MAX_FILE_BYTES`, so a bundle from
 * another build is not refused over a file this importer would keep.
 */
const MAX_BUNDLE_BLOB_BYTES = 2 * MAX_FILE_BYTES;

/** The kinds a document row can name: what `extractText` reports, plus
 *  `unknown`, which the upload route writes for a file it could not read. */
const DOCUMENT_KINDS = new Set(['pdf', 'docx', 'xlsx', 'pptx', 'text', 'jpg', 'png', 'webp', 'unknown']);

/**
 * The `file_type` an imported document is stored under.
 *
 * It decides how the original is served, which documents show as pictures, and
 * which open as PDF for math recovery. So it comes from the BYTES whenever the
 * bundle carried them. A stored original that did not re-extract is `unknown`
 * (served as a download). A document with no original keeps the bundle's label
 * only if it is a known kind.
 */
function importedFileType(label, realHash, kindByHash) {
    if (realHash) return kindByHash.get(realHash) || 'unknown';
    return DOCUMENT_KINDS.has(label) ? label : 'text';
}

/**
 * One project as a `.studyvault`, built but not yet generated. The ONE builder, behind
 * the single-project export route.
 *
 * Private `notes` are opt-in, resources default ON, the curriculum always ships. A
 * project still being written exports the rows it has now: the reads are synchronous, so
 * the snapshot is consistent.
 *
 * @returns {{ zip: JSZip, project: object } | null}  null when there is no such project
 */
function buildBundleZip(projectId, { includeNotes = false, includeProgress = false, includeResources = true } = {}) {
    const project = db.prepare('SELECT * FROM live_projects projects WHERE id = ?').get(projectId);
    if (!project) return null;

    const allNodes = db.prepare('SELECT * FROM live_nodes nodes WHERE project_id = ? ORDER BY position').all(projectId);
    const nodeById = new Map(allNodes.map(n => [n.id, n]));
    const media = projectMediaNames(projectId);
    const pathOf = (nodeId) => {
        const titles = [];
        let cur = nodeById.get(nodeId);
        while (cur) { titles.unshift(cur.title); cur = cur.parent_id ? nodeById.get(cur.parent_id) : null; }
        return titles;
    };

    const childrenOf = childrenLookup(allNodes);
    const buildTree = (parentId) => childrenOf(parentId).map(n => {
        const node = {
            title: n.title,
            uuid: n.uuid || undefined,
            description: n.description || undefined,
            notes: includeNotes && n.notes ? n.notes : undefined,
            status: includeProgress ? n.status : undefined,
            completed_at: includeProgress && n.status === 'completed' && n.completed_at ? n.completed_at : undefined,
            is_note: n.is_note ? true : undefined,
            role: n.role && n.role !== 'topic' ? n.role : undefined,
            // As the JSON export: the model that wrote the topic, by id alone.
            generated_by: provenanceModel(n.generated_by) || undefined,
            questions: exportedQuestions(n.id),
            flashcards: exportedFlashcards(n.id, media.names),
            // The topic's photos with their credit, each file under media/ (topicPhotos.js).
            photos: exportedPhotos(n.id, media.names),
        };
        const resources = includeResources
            ? exportedResourceRows(n.id)
            : [];
        if (resources.length) {
            node.resources = resources.map(r => {
                const out = { title: r.title };
                if (r.uuid) out.uuid = r.uuid;
                if (r.url) out.url = r.url;
                if (r.type && r.type !== 'link') out.type = r.type;
                if (includeProgress && r.completed) out.completed = true;
                return out;
            });
        }
        const children = buildTree(n.id);
        if (children.length) node.children = children;
        Object.keys(node).forEach(k => { if (node[k] === undefined) delete node[k]; });
        return node;
    });

    // A document whose upload failed has no text and no original: in a shared
    // course it would arrive as a broken row on someone else's machine.
    const docs = db.prepare(`SELECT * FROM live_documents documents
        WHERE (project_id = ? OR node_id IN (SELECT id FROM live_nodes nodes WHERE project_id = ?))
          AND COALESCE(status, 'ready') != 'failed'`).all(projectId, projectId);

    try {
        const zip = new JSZip();
        const manifestDocs = [];
        for (const d of docs) {
            manifestDocs.push({
                title: d.title,
                file_type: d.file_type,
                original_filename: d.original_filename || undefined,
                file_hash: d.file_hash || undefined,
                file_size: d.file_size || undefined,
                page_count: d.page_count || undefined,
                status: d.status,
                content: d.content || '',
                // The topic's uuid is its identity; the title path stays for older
                // readers and is only a fallback, because two sibling topics may
                // share a title.
                node_uuid: d.node_id ? (nodeById.get(d.node_id)?.uuid || undefined) : undefined,
                node_path: d.node_id ? pathOf(d.node_id) : undefined,
            });
            if (d.file_hash && vaultStorage.exists(d.file_hash)) {
                // A read stream, not the bytes: buffering originals would hold
                // every original AND JSZip's copy.
                zip.file(`blobs/${d.file_hash}`, fs.createReadStream(vaultStorage.pathFor(d.file_hash)));
            }
        }
        // Card clips and pictures go under media/<name>, streamed like the
        // originals: audio can be tens of megabytes.
        for (const m of media.rows) {
            zip.file(`media/${media.names.get(m.hash)}`, fs.createReadStream(mediaStorage.pathFor(m.hash)));
        }
        const manifest = {
            exported_at: new Date().toISOString(),
            project: {
                name: project.name,
                uuid: project.uuid || undefined,
                version: project.version || undefined,
                description: project.description || undefined,
                color: project.color,
                icon: project.icon,
                content_language: project.content_language || undefined,
                learning_language: project.learning_language || undefined,
                search_words: learnersSearchWords(project),
                new_per_day: newPerDaySetting(projectId),
                teaches: projectTeaches(projectId),
            },
            nodes: buildTree(null),
            documents: manifestDocs,
        };
        zip.file('manifest.json', JSON.stringify(manifest, null, 2));
        return { zip, project };
    } catch (err) {
        console.error('[Bundle export] Error:', err);
        throw new Error(`Failed to build bundle: ${err.message}`);
    }
}

/**
 * The switches both bundle doors read: only the literal `true` (for resources, the
 * literal `false`) moves one.
 */
function bundleOptionsFrom(query) {
    return {
        includeNotes: query.includeNotes === 'true',
        includeProgress: query.includeProgress === 'true',
        includeResources: query.includeResources !== 'false',
    };
}

/**
 * Pipe a generated archive to the response as a streamed download with no
 * Content-Length, so the server never holds several copies of the originals.
 */
function sendArchive(res, stream, { filename } = {}) {
    // The same RFC 5987 pair as the Anki export: collapsing non-ASCII runs would
    // download a Russian course as `_.studyvault`. The real name rides in
    // `filename*`.
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition(filename, { inline: false }));
    stream.on('error', (err) => {
        // Headers are out, so there is no status left to send: log and cut
        // the connection, which tells the client the download is incomplete
        // rather than handing over a truncated file that looks whole.
        console.error('[Bundle export] stream', err);
        res.destroy(err);
    });
    res.on('close', () => {
        if (!res.writableEnded) stream.destroy();
    });
    return stream.pipe(res);
}

app.get('/api/export/:projectId/bundle', async (req, res) => {
    let built;
    try { built = buildBundleZip(req.params.projectId, bundleOptionsFrom(req.query)); }
    catch (err) { return res.status(500).json(errorBody(err)); }
    if (!built) return res.status(404).json(keyed('Course not found'));
    return sendArchive(res, built.zip.generateNodeStream({ type: 'nodebuffer', compression: 'DEFLATE' }),
        { filename: `${built.project.name || 'project'}.studyvault` });
});

/**
 * Import ONE already-opened bundle as a new project. The only bundle parser: the
 * single-file door and every library entry come through here.
 *
 * @param {JSZip} zip  opened and passed `assertZipSafe` by the caller
 * @param {{ spent?: { bytes: number }, limit?: number }} [budget]  inflated bytes
 *   charged so far and the ceiling they may reach. A library shares ONE `spent`
 *   across its projects, so the ceiling bounds the whole archive and not just
 *   each entry; alone, a bundle gets its own.
 */
async function importBundleZip(zip, budget) {
    // A course is imported whole or not at all: the files it wrote before it
    // failed are taken back.
    const written = { vault: [], media: [], held: [] };
    return keepWhole(async () => {
        try {
            const imported = await writeBundle(zip, written, budget);
            rowsSettled(written.held);
            return imported;
        } catch (e) {
            rowsSettled(written.held, written.vault);
            freeMediaFiles(written.media);
            throw e;
        }
    });
}

async function writeBundle(zip, written, { spent = { bytes: 0 }, limit = BUNDLE_ZIP_LIMITS.maxTotalBytes } = {}) {
    const { manifest, project, nodes, warnings, cardCount: cardsNamed, questionCount } = await readBundleCourse(zip);
    const { documents } = manifest;

    const twin = project.uuid ? db.prepare('SELECT id, name, version FROM live_projects projects WHERE uuid = ?').get(project.uuid) : null;
    if (twin) {
        const editions = project.version && twin.version && project.version !== twin.version
            ? ` (you have ${twin.version}, this bundle is ${project.version})`
            : '';
        warnings.push(`You already have this course as "${twin.name}"${editions} — it was imported as a separate copy.`);
    }

    // Restore originals into the deduped blob store BEFORE the DB transaction.
    // Each blob is re-hashed, so a tampered manifest hash cannot poison the
    // store.
    const restoredHash = new Map();  // manifestHash -> actualHash
    const reExtracted = new Map();    // actualHash -> freshly re-extracted text
    const reKind = new Map();         // actualHash -> the kind the bytes read as
    const sizes = new Map();          // actualHash -> its bytes
    const pages = new Map();          // actualHash -> the pages it has
    // Charges the bytes that really arrived against the inflated-size budget:
    // the declared-size check alone can be lied about. An honest bundle passes
    // by construction.
    const charge = (n) => {
        spent.bytes += n;
        if (spent.bytes > limit) {
            throw new Error(`this bundle expands to more than ${Math.round(limit / 1024 / 1024)} MB and is being refused as a compression bomb`);
        }
    };
    try {
        for (const d of (documents || [])) {
            if (!d.file_hash || restoredHash.has(d.file_hash)) continue;
            const buf = await readZipEntry(zip, `blobs/${d.file_hash}`, { cap: MAX_BUNDLE_BLOB_BYTES, what: 'This bundle' });
            if (!buf) continue; // text-only / original not included
            charge(buf.length);
            // Don't trust the publisher's extracted text — re-extract from the
            // actual bytes (also re-runs type + zip-bomb validation). On failure
            // we fall back to the manifest's content below.
            let read = null;
            if (buf.length <= MAX_FILE_BYTES) {
                try { read = await extractText(buf, d.original_filename || d.title || ''); }
                catch { /* keep manifest content as fallback */ }
            }
            // The text kept beside the file takes room too, as at every other door.
            const { hash, fresh } = keepFile('vault', buf, { rowLater: true, text: read ? read.text : String(d.content ?? '') });
            written.held.push(hash);
            if (fresh) written.vault.push(hash);
            restoredHash.set(d.file_hash, hash);
            sizes.set(hash, buf.length);
            if (read?.meta?.pageCount) pages.set(hash, read.meta.pageCount);
            if (read) {
                // A scanned page has no text to extract, so the bundle's reading of it
                // stands, unless this library has the file and can say for itself.
                if (read.kind === 'pdf' && fresh) adoptReadings(hash, d.content, sparsePages(read.text).map(p => p.page));
                reExtracted.set(hash, read.kind === 'pdf' ? withReadings(read.text, hash) : read.text);
                reKind.set(hash, read.kind);
            }
        }
    } catch (e) {
        if (isRoomError(e)) throw e;
        throw new BundleRefusal(`Failed to restore vault files: ${underlying(e)}`);
    }

    // The cards' media: blobs go to disk before the transaction (bundleCourse.js).
    const mediaByName = await restoreCardMedia(zip, nodes, charge, warnings);
    let cardCount = cardsNamed - dropBlankCards(nodes, mediaByName, warnings).length;
    for (const m of mediaByName.values()) if (m.fresh) written.media.push(m.hash);

    try {
        const pathKey = (titles) => (titles || []).join('\u0000');
        const newNodeIdByPath = new Map();
        // A title path is not an identity: two sibling topics may share a title.
        // So a document finds its topic by the uuid the bundle recorded, and a
        // path is used only when it names exactly one topic.
        const newNodeIdByFileUuid = new Map();
        const ambiguousPaths = new Set();
        let docsAtProjectLevel = 0;
        const importedDocIds = [];
        const importedPdfIds = [];

        const result = db.transaction(() => {
            // `creation_finished` 1: no run of this library writes an imported
            // course (creationState.js).
            const projectResult = db.prepare(`
                INSERT INTO projects (name, description, color, icon, position, content_language, learning_language, version, uuid, creation_finished)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
            `).run(project.name, project.description, project.color, project.icon, nextProjectPosition(),
                project.content_language, project.learning_language, project.version, claimUuid('projects', project.uuid));
            const newProjectId = projectResult.lastInsertRowid;
            if (project.search_words !== undefined) setSearchWords(newProjectId, project.search_words);

            const insertMedia = db.prepare(`
                INSERT OR IGNORE INTO media_files (project_id, hash, filename, mime, kind, size, description, described_by)
                VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)
            `);
            for (const m of mediaByName.values()) insertMedia.run(newProjectId, m.hash, m.filename, m.mime, m.kind, m.size);

            const { withoutPicture } = insertImportedTree(newProjectId, nodes, (node, newNodeId, path) => {
                const key = pathKey(path);
                if (newNodeIdByPath.has(key)) ambiguousPaths.add(key);
                newNodeIdByPath.set(key, newNodeId);
                if (typeof node?.uuid === 'string' && node.uuid) newNodeIdByFileUuid.set(node.uuid, newNodeId);
            }, { mediaByName });
            if (withoutPicture) {
                cardCount -= withoutPicture;
                warnings.push(`${withoutPicture} card(s) that ask for a covered part of a picture were left out: their picture is not in the file.`);
            }
            applyImportedCardDial(newProjectId, project, cardCount);
            if (typeof project.teaches === 'boolean') setProjectTeaches(newProjectId, project.teaches);
            // What the file installed, so a newer edition can update this copy.
            recordInstalledBase(newProjectId, { exportedAt: manifest.exported_at });

            const insertChunk = db.prepare('INSERT INTO document_chunks (document_id, chunk_index, content) VALUES (?, ?, ?)');
            for (const d of (documents || [])) {
                // Re-link to its topic by uuid; else by a title path that names one
                // topic only; else keep it at project level and say so.
                let nodeId = null;
                if (typeof d.node_uuid === 'string' && newNodeIdByFileUuid.has(d.node_uuid)) {
                    nodeId = newNodeIdByFileUuid.get(d.node_uuid);
                } else if (Array.isArray(d.node_path) && d.node_path.length) {
                    const key = pathKey(d.node_path);
                    if (ambiguousPaths.has(key)) docsAtProjectLevel++;
                    else nodeId = newNodeIdByPath.get(key) || null;
                }
                const realHash = d.file_hash ? (restoredHash.get(d.file_hash) || null) : null;
                const content = (realHash && reExtracted.has(realHash))
                    ? reExtracted.get(realHash)
                    : (typeof d.content === 'string' ? d.content : '');
                // What the file says about itself is checked like a topic's fields: a
                // state only the import knows, sizes counted from the bytes.
                const whole = (n) => (Number.isSafeInteger(n) && n > 0 ? n : null);
                const named = (v) => (typeof v === 'string' ? v.slice(0, 500) : '');
                const status = d.status === 'failed' && !content ? 'failed' : 'ready';
                const fileType = importedFileType(d.file_type, realHash, reKind);
                const docRes = db.prepare(`INSERT INTO documents
                    (node_id, project_id, title, content, file_type, original_filename, file_hash, file_size, status, page_count)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
                    .run(nodeId, nodeId ? null : newProjectId, named(d.title) || 'document', content, fileType, named(d.original_filename) || null, realHash, sizes.get(realHash) ?? whole(d.file_size), status, pages.get(realHash) ?? whole(d.page_count));
                const docId = docRes.lastInsertRowid;
                if (content) { chunkText(content).forEach((c, i) => insertChunk.run(docId, i, c)); importedDocIds.push(docId); }
                if (fileType === 'pdf' && realHash) importedPdfIds.push(docId);
            }
            return newProjectId;
        })();
        if (docsAtProjectLevel) {
            warnings.push(`${docsAtProjectLevel} document(s) belonged to a topic whose title path is shared by another topic, so they were kept at project level rather than guessed onto one of them.`);
        }

        // Semantic-index the restored documents in the background (after commit).
        importedDocIds.forEach(id => indexDocument(id));
        // ...and the restored curriculum, so a shared course joins the atlas.
        scheduleNodeSync();
        scheduleSearchWords();
        // Re-read any math dropped by a restored PDF's text layer (no-op if clean
        // or if recovery is off) — the blob was restored above, so it's available.
        importedPdfIds.forEach(id => queueRecovery(id));
        // Any scanned pages among them are only counted, not read.
        if (importedPdfIds.length) void lookThroughLibrary().catch(() => {});

        const newProject = db.prepare('SELECT * FROM live_projects projects WHERE id = ?').get(result);
        console.log(`Imported bundle "${newProject.name}" (id ${result}) with ${(documents || []).length} document(s)${cardCount ? `, ${cardCount} card(s), ${mediaByName.size} media file(s)` : ''}${warnings.length ? ` (${warnings.length} warning(s))` : ''}`);
        logActivity({
            area: 'project',
            event: 'project.imported',
            projectId: result,
            level: warnings.length ? 'warn' : 'info',
            detail: `bundle · ${(documents || []).length} document(s) · ${cardCount} card(s) · ${mediaByName.size} media file(s) · ${warnings.length} warning(s)`,
        });
        return { ...newProject, questionCount, cardCount, mediaCount: mediaByName.size, warnings };
    } catch (err) {
        console.error('Bundle import error:', err);
        throw new BundleRefusal(`Could not save the project: ${publicMessage(err)}`);
    }
}

/**
 * A single bundle's compressed size, enforced here because the upload limit is
 * larger (a library).
 */
const MAX_BUNDLE_UPLOAD_BYTES = 200 * 1024 * 1024;
const MAX_LIBRARY_UPLOAD_BYTES = 1024 * 1024 * 1024;
/**
 * What every bundle in one library may inflate to, together: the same guarantee as
 * a lone bundle's, for the whole archive.
 */
const LIBRARY_INFLATE_LIMIT = 4 * 1024 * 1024 * 1024;

/**
 * Import a library archive (`server/libraryArchive.js`): each project it lists
 * goes through `importBundleZip`, one at a time, and one that fails is reported
 * beside the ones that did not. Only what the manifest names is ever opened.
 */
async function importLibraryZip(zip) {
    let listed;
    try {
        const raw = await readZipEntry(zip, LIBRARY_MANIFEST, { cap: 4 * 1024 * 1024, what: 'This library' });
        listed = parseLibraryManifest(raw);
    } catch (e) {
        throw new BundleRefusal(`Invalid library: ${underlying(e)}`);
    }
    if (!listed.length) throw new BundleRefusal('Invalid library: it lists no courses');

    const spent = { bytes: 0 };
    const imported = [];
    const failed = [];
    let noRoom = null;
    for (const entry of listed) {
        try {
            const inner = await readZipEntry(zip, entry.file, { cap: MAX_BUNDLE_UPLOAD_BYTES, what: 'This library' });
            if (!inner) throw new BundleRefusal('it is listed in the library but not in the archive');
            const innerZip = await JSZip.loadAsync(inner);
            assertZipSafe(innerZip, BUNDLE_ZIP_LIMITS);
            imported.push(await importBundleZip(innerZip, { spent, limit: LIBRARY_INFLATE_LIMIT }));
        } catch (e) {
            if (e instanceof NoRoomError) noRoom ??= e;
            failed.push({ name: entry.name, ...(e instanceof NoRoomError ? noRoomBody(e) : e instanceof RoomHookError ? errorBody(e) : publicBody(e)) });
        }
    }
    if (!imported.length) {
        if (noRoom) throw noRoom;
        throw new BundleRefusal(`Nothing in this library could be imported: ${failed.map(f => `${f.name}: ${f.error}`).join('; ')}`);
    }

    // The same `warnings` field a lone bundle answers with, so a screen that only
    // knows about one project still says everything there is to say.
    const warnings = [];
    if (failed.length) {
        warnings.push(`${imported.length} of ${listed.length} projects were imported.`);
        // One with no room is said by the screen, in the learner's language.
        for (const f of failed) if (f.reason !== 'no_room') warnings.push(`"${f.name}" was not imported: ${f.error}`);
    }
    for (const p of imported) for (const w of p.warnings || []) warnings.push(`"${p.name}": ${w}`);
    console.log(`Imported library: ${imported.length} of ${listed.length} project(s)${failed.length ? `, ${failed.length} failed` : ''}`);
    return {
        ...imported[0],
        library: true,
        imported: imported.map(p => ({ id: p.id, name: p.name, questionCount: p.questionCount, cardCount: p.cardCount, mediaCount: p.mediaCount, warnings: p.warnings })),
        failed,
        warnings,
    };
}

// Through `wrap`: a throw nothing below expected reaches the JSON 500 instead
// of leaving the upload unanswered.
//
// ONE door for a course (manifest.json) and a library (library.json + one
// course per project). A library is told apart by what the archive holds, never
// by its name.
app.post('/api/import/bundle', rejectOversizedBody(MAX_LIBRARY_UPLOAD_BYTES + 8 * 1024 * 1024), bundleUpload.single('bundle'), wrap(async (req, res) => {
    if (!req.file) return res.status(400).json(keyed('No bundle uploaded'));
    try {
        let zip;
        try {
            zip = await JSZip.loadAsync(req.file.buffer);
            assertZipSafe(zip, BUNDLE_ZIP_LIMITS);
        } catch (e) {
            throw new BundleRefusal(`Invalid bundle: ${underlying(e)}`);
        }
        if (!zip.file('manifest.json') && zip.file(LIBRARY_MANIFEST)) return res.json(await importsInTurn(() => importLibraryZip(zip)));
        if (req.file.size > MAX_BUNDLE_UPLOAD_BYTES) {
            throw new BundleRefusal(`Invalid bundle: a bundle may be at most ${MAX_BUNDLE_UPLOAD_BYTES / 1024 / 1024} MB`);
        }
        return res.json(await importsInTurn(() => importBundleZip(zip)));
    } catch (err) {
        if (answerRoomError(res, err)) return;
        if (err instanceof BundleRefusal) return res.status(400).json(errorBody(err, 400));
        throw err;
    }
}));

export const routes = app.takeRoutes();
