// /api/page-photo: the learner's own photo behind the page (server/pagePhoto.js):
// upload one, draw it in a look, remove it.
import multer from 'multer';
import { rejectOversizedBody } from '../uploadGuard.js';
import { getSetting } from '../settingsStore.js';
import {
    PHOTO_BODY_CAP, PHOTO_ID_RE, PHOTO_UPLOAD_BYTES, PhotoError, removePhoto, renderFile, renderRequest, storePhoto,
} from '../pagePhoto.js';
import { wrap } from './request.js';
import { routeTable } from './routeTable.js';
import { errorBody, k, keyed } from '../clientError.js';

const app = routeTable('pagePhoto');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PHOTO_UPLOAD_BYTES, files: 1 } });

/** The photo the setting names now: no prune deletes it. */
const namedPhoto = () => {
    try {
        const id = JSON.parse(getSetting('page_pattern_photo', '{}'))?.id;
        return typeof id === 'string' ? id : '';
    } catch {
        return '';
    }
};

/** What the learner is told for each refusal (the client words it from the key). */
const REFUSALS = {
    unsupported: k('Use a JPEG, PNG or WebP photo.'),
    animated: k('This picture moves. Use a still photo.'),
    unreadable: k('The app could not open this photo.'),
    too_big: k('This photo is too large to open.'),
};

const handleUpload = (req, res, next) =>
    rejectOversizedBody(PHOTO_BODY_CAP)(req, res, () =>
        upload.single('photo')(req, res, (err) => {
            if (!err) return next();
            if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ ...keyed(REFUSALS.too_big), reason: 'too_big' });
            return res.status(400).json(errorBody(err, 400));
        }));

app.post('/api/page-photo', handleUpload, wrap(async (req, res) => {
    if (!req.file) return res.status(400).json(keyed('No photo uploaded'));
    try {
        res.json(await storePhoto(req.file.buffer, { keep: [namedPhoto()] }));
    } catch (err) {
        if (!(err instanceof PhotoError)) throw err;
        res.status(err.status).json({ ...keyed(REFUSALS[err.reason] ?? REFUSALS.unreadable), reason: err.reason });
    }
}));

// A look drawn for a width, a mode and an ink. The URL names all of it, and
// `v` the drawing's version (pagePhoto.js LOOKS_VERSION), which the server
// does not read: a tab still asking for an older `v` is given the drawing of
// now, and asks for the new address once it reloads. So the answer for an
// address does not change: a year in the browser's cache, `private` because
// it is the learner's own photo behind the password gate.
app.get('/api/page-photo/:id/:look', wrap(async (req, res) => {
    const { w, dark, ink, page } = req.query;
    const request = renderRequest({ id: req.params.id, look: req.params.look, w, dark, ink, page });
    if (!request) return res.status(400).json(keyed('Not a photo look the app draws'));
    // A request the browser dropped while it waited in the queue is not drawn.
    let gone = false;
    res.on('close', () => { if (!res.writableFinished) gone = true; });
    const file = await renderFile(request, { wanted: () => !gone });
    if (gone) return undefined;
    if (!file) return res.status(404).json(keyed('No such photo'));
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.sendFile(file, { dotfiles: 'allow' }, (err) => {
        if (!err || res.headersSent) return;
        res.removeHeader('Cache-Control');
        res.removeHeader('Content-Type');
        res.status(404).json(keyed('No such photo'));
    });
}));

// Remove: the photo and its renders leave the disk. The setting that named it
// is the client's to write first (it goes back to no pattern, or to another
// one); a photo the setting still names stays, and `removed` is false.
app.delete('/api/page-photo/:id', wrap(async (req, res) => {
    if (!PHOTO_ID_RE.test(req.params.id)) return res.status(400).json(keyed('No such photo'));
    // Anything else not in use goes with it (an upload the setting never named).
    const named = namedPhoto();
    await removePhoto(req.params.id, [named]);
    res.json({ removed: named !== req.params.id });
}));

export const routes = app.takeRoutes();
