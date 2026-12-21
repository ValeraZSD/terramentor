// /api/media and /api/media-descriptions: card media and their descriptions.
import { contentDisposition } from '../httpHeaders.js';
import { decidePaperVision } from '../paper.js';
import { findStagedMedia } from '../ankiImport.js';
import { mediaStorage } from '../vaultStorage.js';
import { sniffMediaType } from '../fileKinds.js';
import { shownMediaRow } from '../liveMedia.js';
import {
    cancelDescribeSweep, describeMedia, describeProgress, describeStats, listDescriptions,
    setLearnerDescription, startDescribeSweep,
} from '../mediaDescribe.js';
import { wrap } from './request.js';
import { routeTable } from './routeTable.js';
import { apiError, k, keyed } from '../clientError.js';

const app = routeTable('media');

// Card media is served from the local blob store by the SHA-256 of its bytes.
//
//   * The hash is looked up in `media_files` first, so a URL cannot address
//     anything the database does not know.
//   * The content type is sniffed from the stored bytes (`sniffMediaType`),
//     never the filename or the row: an `.mp3` that is really HTML must not be
//     served as runnable, and a row can arrive from another copy (syncFiles.js)
//     naming any type. Bytes that are no picture or sound are not served.
//   * Bytes at a hash never change, so responses are immutable.
//
// `nosniff` stops the browser second-guessing the type of a file from an
// untrusted zip.
const MEDIA_HASH_RE = /^[a-f0-9]{64}$/;

app.get('/api/media/:hash', (req, res) => {
    const hash = String(req.params.hash || '').replace(/\.[a-z0-9]+$/i, '');
    if (!MEDIA_HASH_RE.test(hash)) return res.status(400).json(keyed('Bad media id'));

    // The registry first, then any live staging record: an inspected but
    // uncommitted import has bytes and no row. A file shown only by deleted cards
    // or banks is not served unless a kept sitting of a live course asked it
    // (liveMedia.js).
    const row = shownMediaRow(hash) || findStagedMedia(hash);
    if (!row) return res.status(404).json(keyed('No such media'));

    let filePath, head;
    try {
        filePath = mediaStorage.pathFor(hash);
        head = mediaStorage.readRange(hash, 0, 64);
    } catch {
        // Row without bytes: answer 404 rather than 500.
        return res.status(404).json(keyed('That file is missing from the media store.'));
    }
    const type = sniffMediaType(head);
    if (!type) return res.status(404).json(keyed('That file could not be read.'));
    res.setHeader('Content-Type', type.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // `private`: this is the learner's own files behind the password gate, so a
    // shared cache (reverse proxy, hosted) must not keep a copy for requests that
    // never passed it.
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('Content-Disposition', contentDisposition(row.filename || hash));
    // `sendFile` answers byte-range requests (206), which Safari needs to play or
    // seek a clip, and closes the file when the client goes or the read fails.
    res.sendFile(filePath, { dotfiles: 'allow' }, (err) => {
        if (!err || res.headersSent) return;
        // Drop the caching and type headers: an error must not be cached or typed as
        // the file.
        res.removeHeader('Cache-Control');
        res.removeHeader('Content-Type');
        res.removeHeader('Content-Disposition');
        // A 416 carries `Content-Range` (the player's cue to retry); 412 is a failed
        // precondition.
        const status = Number.isInteger(err.status) && err.status >= 400 ? err.status : 500;
        if (err.headers) res.set(err.headers);
        if (status === 416 || status === 412) return res.status(status).end();
        res.status(status).json(keyed(status === 404 ? k('That file is missing from the media store.') : k('That file could not be read.')));
    });
});

/** What is known ABOUT a file — the description the tutor and a screen reader read. */
app.get('/api/media/:hash/info', (req, res) => {
    const hash = String(req.params.hash || '');
    if (!MEDIA_HASH_RE.test(hash)) return res.status(400).json(keyed('Bad media id'));
    // Only a row a live course shows (or a kept sitting asked): not a deleted
    // course's copy.
    const row = shownMediaRow(hash);
    if (!row) return res.status(404).json(keyed('No such media'));
    const { filename, mime, kind, size, description, described_by, project_id } = row;
    res.json({ hash: row.hash, filename, mime, kind, size, description, described_by, project_id });
});

// A picture's description is stored on the file, not per prompt: otherwise the
// tutor sees an empty card and a screen reader a filename. See
// server/mediaDescribe.js.

app.get('/api/media-descriptions/status', (req, res) => {
    const projectId = req.query.projectId ? Number(req.query.projectId) : null;
    res.json({ ...describeStats(projectId), ...describeProgress() });
});

/** Pictures and their descriptions, model-written first: the list a learner checks. */
app.get('/api/media-descriptions', (req, res) => {
    const projectId = req.query.projectId ? Number(req.query.projectId) : null;
    res.json({
        items: listDescriptions({
            projectId, offset: Number(req.query.offset) || 0, limit: Number(req.query.limit) || 50,
            after: typeof req.query.after === 'string' ? req.query.after : null,
        }),
    });
});

/** The learner's correction. Theirs from then on; an empty text clears it. */
app.put('/api/media/:hash/description', (req, res) => {
    const hash = String(req.params.hash || '');
    if (!MEDIA_HASH_RE.test(hash)) return res.status(400).json(keyed('Bad media id'));
    const value = req.body?.description;
    if (value !== null && typeof value !== 'string') return res.status(400).json(apiError('description must be text'));
    const result = setLearnerDescription(hash, value ?? '');
    if (!result.ok) return res.status(404).json(keyed(result.reason));
    res.json({ description: result.description, described_by: result.described_by });
});

app.post('/api/media/:hash/describe', wrap(async (req, res) => {
    const hash = String(req.params.hash || '');
    if (!MEDIA_HASH_RE.test(hash)) return res.status(400).json(keyed('Bad media id'));
    const { use, model } = await decidePaperVision();
    if (use !== 'yes') {
        return res.status(503).json(keyed('No verified vision model is available — set one in Settings → AI & Models.'));
    }
    const result = await describeMedia(hash, { force: !!req.body?.force, model });
    if (!result.ok) return res.status(422).json(keyed(result.messageKey ?? result.reason));
    res.json(result);
}));

app.post('/api/media-descriptions/run', wrap(async (req, res) => {
    const projectId = req.body?.projectId ? Number(req.body.projectId) : null;
    res.json(await startDescribeSweep(projectId));
}));

app.post('/api/media-descriptions/cancel', (req, res) => {
    cancelDescribeSweep();
    res.json({ ok: true });
});

export const routes = app.takeRoutes();
