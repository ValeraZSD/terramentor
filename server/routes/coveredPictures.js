// Pictures with covered parts, one card per part (server/coverCards.js): make
// them, find a picture for them, find a picture's labels, read them for the editor, save an edit, delete them.
//
// A picture is named by any one of its cards: the page always has a card, and
// a set's own id is no concern of its own.
import multer from 'multer';
import { COVER_PICTURE_BYTES, createCoverSet, deleteCoverSet, keepCoverPicture, picturesUsedIn, readCoverSet, updateCoverSet } from '../coverCards.js';
import { findLabels } from '../labelFinder.js';
import { rejectOversizedBody } from '../uploadGuard.js';
import { checkedCredit, findPictures, foundFile, foundLabels } from '../pictureSources.js';
import { getProjectLanguage } from '../language.js';
import db from '../database.js';
import { routeTable } from './routeTable.js';
import { errorBody, keyed, sendError } from '../clientError.js';
import { mediaStorage } from '../vaultStorage.js';

const app = routeTable('coveredPictures');

let topic = null;
const topicStmt = () => (topic ??= db.prepare(`SELECT nodes.project_id, p.name AS course, up.title AS section FROM live_nodes nodes
    JOIN live_projects p ON p.id = nodes.project_id LEFT JOIN live_nodes up ON up.id = nodes.parent_id WHERE nodes.id = ?`));

const upload = multer({
    storage: multer.memoryStorage(),
    defParamCharset: 'utf8',
    limits: { fileSize: COVER_PICTURE_BYTES, files: 1, fields: 1, fieldSize: 512 * 1024 },
});

/** Why no labels came, with the finder's `reason` for a program to read. */
const noLabels = (res, err) => {
    const status = err.status ?? 500;
    res.status(status).json({ ...errorBody(err, status), ...(err.reason ? { reason: err.reason } : {}) });
};

/** The picture and what is drawn on it, in one request: a picture is kept only with its cards. */
const handleUpload = (req, res, next) =>
    rejectOversizedBody(COVER_PICTURE_BYTES + 1024 * 1024)(req, res, () =>
        upload.single('picture')(req, res, (err) => {
            if (!err) return next();
            if (err.code === 'LIMIT_FILE_SIZE') {
                return res.status(413).json(keyed('A file is larger than {{mb}} MB.', { mb: Math.round(COVER_PICTURE_BYTES / 1024 / 1024) }));
            }
            return res.status(400).json(errorBody(err, 400));
        }));

app.post('/api/nodes/:id/covered-pictures', handleUpload, (req, res) => {
    let body = null;
    try { body = JSON.parse(req.body?.data ?? ''); } catch { /* answered below */ }
    if (!body || typeof body !== 'object') return res.status(400).json(keyed('Cover at least one part of the picture.'));
    if (!req.file) return res.status(400).json(keyed('That file is not a picture the app can show.'));
    try {
        const credit = checkedCredit(body.credit);
        res.json(createCoverSet({
            nodeId: Number(req.params.id), body,
            keep: (projectId) => ({ ...keepCoverPicture(projectId, req.file.buffer, { filename: req.file.originalname }), credit }),
        }));
    } catch (err) { sendError(res, err); }
});

/**
 * Where the labels of a picture stand and what they say, for the editor to
 * offer (server/labelFinder.js). Nothing is stored. A page that leaves stops it.
 */
app.post('/api/covered-pictures/labels', handleUpload, async (req, res) => {
    if (!req.file) return res.status(400).json(keyed('That file is not a picture the app can show.'));
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    try {
        res.json(await findLabels(req.file.buffer, { signal: gone.signal }));
    } catch (err) { if (!gone.signal.aborted) noLabels(res, err); }
});

/** Pictures for the learner's own words, from the archives in server/pictureSources.js. */
app.post('/api/covered-pictures/find', async (req, res) => {
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    try {
        const node = Number(req.body?.nodeId);
        const at = Number.isSafeInteger(node) ? topicStmt().get(node) : null;
        const { pictures, ...how } = await findPictures(req.body?.words, { language: getProjectLanguage(at?.project_id)?.code ?? 'en', nodeId: at ? node : null, about: [at?.course, at?.section], signal: gone.signal });
        const used = at ? picturesUsedIn(node) : new Set();
        res.json({ pictures: pictures.map(p => ({ ...p, used: used.has(p.credit.sourceUrl) })), ...how });
    } catch (err) { if (!gone.signal.aborted) sendError(res, err); }
});

/** A found picture's bytes, through this server: the page asks no other site for anything. */
app.get('/api/covered-pictures/found/:id', async (req, res) => {
    try {
        const file = await foundFile(req.params.id);
        if (!file) return res.status(404).json(keyed('Search for this picture again.'));
        res.set({ 'Content-Type': file.type.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600' });
        res.end(file.buf);
    } catch (err) { sendError(res, err); }
});

/** The labels of a found picture, for the list to count and the editor to offer. */
app.get('/api/covered-pictures/found/:id/labels', async (req, res) => {
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    try {
        const labels = await foundLabels(req.params.id, { signal: gone.signal });
        if (labels) res.json({ labels });
        else if (!gone.signal.aborted) res.status(404).json(keyed('Search for this picture again.'));
    } catch (err) { if (!gone.signal.aborted) noLabels(res, err); }
});

/** The labels of a picture that has its cards already, read where it is kept: a phone need not send it back. */
app.get('/api/covered-pictures/:cardId/labels', async (req, res) => {
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    try {
        const hash = readCoverSet(req.params.cardId)?.picture.hash;
        if (!hash) return res.status(404).json(keyed('Flashcard not found'));
        if (!mediaStorage.exists(hash)) return res.status(404).json(keyed('That file is missing from the media store.'));
        res.json(await findLabels(mediaStorage.readBuffer(hash), { signal: gone.signal }));
    } catch (err) { if (!gone.signal.aborted) noLabels(res, err); }
});

app.get('/api/covered-pictures/:cardId', (req, res) => {
    const found = readCoverSet(req.params.cardId);
    if (!found) return res.status(404).json(keyed('Flashcard not found'));
    res.json(found);
});

app.put('/api/covered-pictures/:cardId', (req, res) => {
    try { res.json(updateCoverSet(req.params.cardId, req.body)); } catch (err) { sendError(res, err); }
});

app.delete('/api/covered-pictures/:cardId', (req, res) => {
    try { res.json(deleteCoverSet(req.params.cardId)); } catch (err) { sendError(res, err); }
});

export const routes = app.takeRoutes();
