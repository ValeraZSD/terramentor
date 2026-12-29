// /api/import/anki and /api/export/:projectId/anki: the Anki doors.
import db from '../database.js';
import { contentDisposition, headerJson } from '../httpHeaders.js';
import { logActivity } from '../activityLog.js';
import { scheduleNodeSync } from '../nodeEmbeddings.js';
import { scheduleSearchWords } from '../searchWords.js';
import {
    buildPreview, commitImport, dropStaged, getStaged, parseApkg, releaseStaged, stageImport, sweepOrphanMedia,
} from '../ankiImport.js';
import multer from 'multer';
import { mediaStorage } from '../vaultStorage.js';
import { answerRoomError, importsInTurn } from '../storageRoom.js';
import { buildProjectApkg } from '../ankiExport.js';
import { arrivedFinished } from '../completion.js';
import { studyDay } from '../studyDay.js';
import { rejectOversizedBody } from '../uploadGuard.js';
import { wrap } from './request.js';
import { routeTable } from './routeTable.js';
import { errorBody, keyed } from '../clientError.js';
import { projectFieldError } from './projectRows.js';

const app = routeTable('anki');

/** Media no card names goes, but never between a course file's pictures and its rows. */
const sweepInTurn = () => importsInTurn(async () => sweepOrphanMedia({ allowEmpty: true }));

// Two phases on purpose: `inspect` parses and reports, `commit` writes. Nothing
// touches the library until the learner has SEEN what the import produces, which
// is how a reversed front/back gets caught. Only the extracted TEXT is staged,
// never the zip, so a large deck full of audio does not sit in memory during the
// preview.
const ankiUpload = multer({
    storage: multer.memoryStorage(),
    // Big enough for a real collection with media: the pictures and clips are
    // extracted from the same file that holds the collection.
    limits: { fileSize: 500 * 1024 * 1024 },
});

app.post('/api/import/anki/inspect', rejectOversizedBody(512 * 1024 * 1024), ankiUpload.single('deck'), async (req, res) => {
    if (!req.file) return res.status(400).json(keyed('No file was uploaded.'));
    try {
        const parsed = await parseApkg(req.file.buffer, {
            importMedia: req.body?.importMedia !== 'false',
        });
        if (parsed.stats.cards === 0) {
            // An honest dead end rather than an empty project: say what was found
            // and why none of it could become a card.
            releaseStaged(parsed.stagingId);
            return res.status(400).json({
                ...(parsed.stats.notes === 0
                    ? keyed('This deck is empty — it contains no notes.')
                    : keyed('None of the {{count}} notes in this deck could become a flashcard.', { count: parsed.stats.notes })),
                stats: parsed.stats,
                warnings: parsed.warnings,
            });
        }
        const stagingId = stageImport(parsed);
        res.json({ stagingId, ...buildPreview(parsed) });
    } catch (err) {
        if (answerRoomError(res, err)) return;
        console.error('[Anki] inspect failed:', err);
        res.status(400).json(errorBody(err, 400));
    }
});

app.post('/api/import/anki/commit', wrap(async (req, res) => {
    const { stagingId, projectName, swapFrontBack, keepSchedule, color, icon, includeMedia } = req.body || {};
    const parsed = getStaged(stagingId);
    if (!parsed) {
        return res.status(410).json(keyed('That import expired — upload the deck again.'));
    }
    // Unset means the deck's own name and the default look; anything else is
    // checked like every create.
    const unset = (v) => v === undefined || v === null || v === '';
    const pickedName = unset(projectName) ? undefined : projectName;
    const pickedColor = unset(color) ? undefined : color;
    const pickedIcon = unset(icon) ? undefined : icon;
    const fieldError = projectFieldError({ name: pickedName, color: pickedColor, icon: pickedIcon });
    if (fieldError) return res.status(400).json(fieldError);
    try {
        const result = commitImport(parsed, {
            projectName: pickedName?.trim(),
            swapFrontBack: !!swapFrontBack,
            keepSchedule: keepSchedule !== false,
            includeMedia: includeMedia !== false,
            color: pickedColor,
            icon: pickedIcon,
        });
        dropStaged(stagingId);
        arrivedFinished(result.projectId);
        // Declining media leaves the extracted blobs unreferenced; reclaim now
        // rather than at the next restart, without waiting for an import under way.
        if (includeMedia === false) void sweepInTurn();
        scheduleNodeSync();   // map the imported deck into the topic space
        scheduleSearchWords();
        logActivity({
            area: 'deck',
            event: 'deck.imported',
            projectId: result?.projectId ?? result?.id ?? undefined,
            detail: `${result?.cards ?? '?'} card(s), ${result?.dropped ?? 0} dropped`,
        });
        res.json(result);
    } catch (err) {
        console.error('[Anki] commit failed:', err);
        res.status(500).json(errorBody(err));
    }
}));

// Cancelling is explicit so a staged parse is released rather than waiting out
// its TTL.
app.delete('/api/import/anki/:stagingId', wrap(async (req, res) => {
    dropStaged(req.params.stagingId);
    // Media is written to the blob store during inspect, so a cancelled import
    // leaves bytes nothing points at. Reclaim them now rather than at restart.
    const { removed, bytes } = await sweepInTurn();
    res.json({ success: true, mediaRemoved: removed, bytesFreed: bytes });
}));

// The exit door: cards, their media and earned intervals leave in the format
// other tools read. Mastery, placement and the curriculum's prose do not (Anki
// has nowhere to put them); the JSON / .studyvault exporters carry those.
app.get('/api/export/:projectId/anki', async (req, res) => {
    const projectId = Number(req.params.projectId);
    if (!Number.isInteger(projectId)) return res.status(400).json(keyed('Invalid course id'));
    try {
        const { zip, stats } = await buildProjectApkg({ db, mediaStorage, day: studyDay() }, projectId, { progress: req.query.progress !== '0' });
        if (!stats.notes) {
            // An empty .apkg is a valid archive and a useless download; say why
            // rather than handing over a file that imports as nothing.
            return res.status(404).json(keyed('This course has no flashcards to export.'));
        }
        // Both headers go through `httpHeaders.js`: a header value is Latin-1,
        // so a non-Latin project name 500s in either of them without encoding.
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition',
            contentDisposition(`${stats.project || 'deck'}.apkg`, { inline: false }));
        res.setHeader('X-Export-Stats', headerJson(stats));

        // Streamed, not buffered: building a large archive in memory can kill the
        // process. There is no Content-Length; the response is chunked.
        const stream = zip.generateNodeStream({ type: 'nodebuffer', compression: 'DEFLATE' });
        stream.on('error', (err) => {
            // Headers are already out, so there is no status left to send: log
            // it and cut the connection, which is what tells the client the
            // download is incomplete rather than handing over a truncated file
            // that looks whole.
            console.error('[ANKI EXPORT] stream', err);
            res.destroy(err);
        });
        res.on('close', () => { if (!res.writableEnded) stream.destroy(); });
        return stream.pipe(res);
    } catch (err) {
        // ankiExport.js throws `No such project: <id>` (a program message, not a key).
        const missing = String(err?.message || '').startsWith('No such project');
        if (missing) return res.status(404).json(keyed('No such course'));
        return res.status(500).json(errorBody(err));
    }
});

export const routes = app.takeRoutes();
