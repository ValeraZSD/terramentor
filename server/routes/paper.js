// /api/paper: paper practice, graded from a photo or by the learner.
import db from '../database.js';
import { answerId, answerIs, answerIsOn } from '../answerTime.js';
import { consumeFeedItem } from '../feed.js';
import { AttemptReusedError, recordedOnce } from '../mastery.js';
import { decidePaperVision, gradePaperAttempt, paperSubject, recordSelfGrade } from '../paper.js';
import multer from 'multer';
import vaultStorage from '../vaultStorage.js';
import { sniffMediaType } from '../fileKinds.js';
import { rejectOversizedBody } from '../uploadGuard.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, k, keyed } from '../clientError.js';

const app = routeTable('paper');

// The client perspective-corrects and downscales the photo (src/utils/scan/) before
// upload, so the server does no image processing and the upload stays small over a
// phone connection.
const PAPER_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const paperUpload = multer({
    storage: multer.memoryStorage(),
    defParamCharset: 'utf8',
    limits: { fileSize: PAPER_IMAGE_MAX_BYTES, files: 1 },
});
// An oversized photo gets a 413 with a sentence the learner can act on, not the default
// 500.
const handlePaperImage = (req, res, next) =>
    paperUpload.single('image')(req, res, (err) => {
        if (!err) return next();
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(413).json(keyed('That photo is larger than {{mb}} MB. Take it again, a little further back.', { mb: PAPER_IMAGE_MAX_BYTES / 1024 / 1024 }));
        }
        return res.status(400).json(errorBody(err, 400));
    });

let liveTopicStmt = null;
const isLiveTopic = (nodeId) => !!(liveTopicStmt ??= db.prepare('SELECT 1 FROM live_nodes WHERE id = ?')).get(nodeId);

/** The answer clock sent as a form field beside the photo (JSON text), or null. */
function readTimingField(raw) {
    if (typeof raw !== 'string' || raw.length > 200) return null;
    try { return JSON.parse(raw); } catch { return null; }
}

/**
 * Load a practice feed_item and its authored exercise, or null. Only one of a
 * live topic, and for a kept answer only one of the topic it was given on.
 */
function loadPracticeItem(feedItemId) {
    const row = db.prepare(`SELECT f.* FROM feed_items f JOIN live_nodes n ON n.id = f.node_id
        WHERE f.id = ? AND f.kind = 'practice'`).get(feedItemId);
    if (!row || !answerIsOn(row.node_id)) return null;
    let exercise = null;
    try { exercise = JSON.parse(row.content); } catch { return null; }
    if (!exercise || !Array.isArray(exercise.rubric)) return null;
    return { row, exercise };
}

let paperEvidence = null;
const paperEvidenceStmt = () => (paperEvidence ??= db.prepare(`
    SELECT 1 FROM mastery_evidence
    WHERE node_id = ? AND evidence_type = 'paper' AND json_extract(metadata, '$.attemptId') = ?
    LIMIT 1
`));

/**
 * A second submit on an already-marked card returns its last attempt flagged
 * duplicate, so a retry or double press adds no second evidence. `uuid` names
 * the attempt when it is known.
 */
function storedPaperResult(feedItemId, uuid = null) {
    const a = db.prepare(`
        SELECT id, node_id, image_hash, transcription, grade, score, total, graded_by
        FROM paper_attempts WHERE ${uuid ? 'uuid = ?' : 'feed_item_id = ?'} ORDER BY id DESC LIMIT 1
    `).get(uuid ?? feedItemId);
    if (!a) {
        // No attempt and no row: the exercise went while this mark was in
        // flight. The cause is unknown, so the text names none.
        const exists = db.prepare('SELECT 1 FROM feed_items WHERE id = ?').get(feedItemId);
        return {
            status: 'error',
            ...keyed(exists ? k('This exercise was already marked.') : k('This exercise is no longer available, so nothing was recorded.')),
        };
    }
    let grade = null;
    try { grade = a.grade ? JSON.parse(a.grade) : null; } catch { /* a self-mark has no rubric verdicts */ }
    // `unproven` is read from what was written: attempt and evidence commit
    // together (server/paper.js), so no `paper` evidence row means the exercise
    // was unchecked. Looked up per topic (idx_evidence_node).
    const counted = paperEvidenceStmt().get(a.node_id, a.id);
    return {
        status: 'graded', duplicate: true, attemptId: a.id, imageHash: a.image_hash, transcription: a.transcription,
        grade, score: a.score, total: a.total, selfGraded: a.graded_by === 'self', mastery: null,
        ...(counted ? {} : { unproven: true }),
    };
}

/** The mark a kept answer already has when it is sent again (server/answerTime.js), or null. */
function markAlreadyGiven(feedItemId) {
    const prior = recordedOnce('paper', answerId(), paperSubject(feedItemId));
    return prior ? storedPaperResult(feedItemId, prior.outcome?.attempt ?? null) : null;
}

// Whether a trustworthy vision model is available. The card asks before offering
// the camera; otherwise the learner self-marks.
app.get('/api/paper/capability', async (_req, res) => {
    try {
        const { use, model } = await decidePaperVision();
        res.json({ vision: use === 'yes', model: use === 'yes' ? model : null });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// Served only on demand, never bundled with the exercise card, so the answer
// key is not in the page payload.
app.get('/api/paper/:feedItemId/solution', (req, res) => {
    try {
        const item = loadPracticeItem(parseInt(req.params.feedItemId, 10));
        if (!item) return res.status(404).json(keyed('Practice item not found'));
        res.json({
            referenceSolution: item.exercise.reference_solution || '',
            rubric: item.exercise.rubric,
        });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

app.post('/api/paper/:feedItemId/grade', rejectOversizedBody(12 * 1024 * 1024), handlePaperImage, async (req, res) => {
    try {
        const feedItemId = parseInt(req.params.feedItemId, 10);
        const given = markAlreadyGiven(feedItemId);
        if (given) return res.json(given);
        const item = loadPracticeItem(feedItemId);
        if (!item) return res.status(404).json(keyed('Practice item not found'));
        // Already marked: no second model call and no second piece of evidence.
        if (item.row.status !== 'ready') {
            answerIs('refused');
            return res.json(storedPaperResult(feedItemId));
        }
        if (!req.file?.buffer?.length) return res.status(400).json(keyed('No image uploaded'));

        // Only a real grade consumes the card: an unreadable photo or model
        // failure leaves the exercise standing for a retake. The consume is the
        // grade's claim, written in one transaction with the attempt and evidence.
        const result = await gradePaperAttempt({
            nodeId: item.row.node_id,
            feedItemId,
            exercise: item.exercise,
            imageBuffer: req.file.buffer,
            timing: readTimingField(req.body?.timing),
            // Its topic deleted while the model had the photo: no mark is written.
            claim: (grade) => isLiveTopic(item.row.node_id) && !consumeFeedItem({
                key: `fi-${feedItemId}`, kind: 'practice', feedItemId,
                nodeId: item.row.node_id,
                result: { score: grade.score, total: grade.total },
            }).duplicate,
        });
        // The same answer, sent twice, was marked by its other send meanwhile,
        // whatever this look at the photo came to.
        const twin = result.status === 'graded' ? null : markAlreadyGiven(feedItemId);
        if (twin) return res.json(twin);
        if (result.status === 'graded') answerIs('recorded');
        // Its topic deleted during marking: nothing was written, whatever the model said.
        if (!isLiveTopic(item.row.node_id)) {
            return res.status(404).json(keyed('Practice item not found'));
        }
        // An unmarkable photo asks for a retake, unless the exercise went or was
        // marked meanwhile; then the learner is told so.
        const retake = result.status === 'unreadable' || result.status === 'error';
        const gone = retake && !db.prepare('SELECT 1 FROM feed_items f WHERE id = ? AND NOT EXISTS (SELECT 1 FROM paper_attempts WHERE feed_item_id = f.id)').get(feedItemId);
        const taken = result.status === 'duplicate' || gone;
        // Marked already by another answer, gone, or nothing on the photo to
        // read: sending the same photo again changes none of these. No model,
        // or one that failed or gave no reading (`again`), may.
        if (taken || (result.status === 'unreadable' && !result.again)) answerIs('refused');
        res.json(taken ? storedPaperResult(feedItemId) : result);
    } catch (err) {
        if (err instanceof AttemptReusedError) return res.status(err.status).json(errorBody(err, err.status));
        res.status(500).json(errorBody(err));
    }
});

// Self-marked attempt (no vision model, or the learner chose to mark their own).
app.post('/api/paper/:feedItemId/self-grade', (req, res) => {
    try {
        const feedItemId = parseInt(req.params.feedItemId, 10);
        const given = markAlreadyGiven(feedItemId);
        if (given) return res.json(given);
        const item = loadPracticeItem(feedItemId);
        if (!item) return res.status(404).json(keyed('Practice item not found'));

        const { metCount } = req.body || {};
        if (!Number.isInteger(metCount) || metCount < 0 || metCount > item.exercise.rubric.length) {
            return res.status(400).json(apiError(`metCount must be an integer between 0 and ${item.exercise.rubric.length}`));
        }

        // One mark per exercise: the card's status is read inside the
        // transaction, so a double press or retry gets the first mark back.
        const result = db.transaction(() => {
            const status = db.prepare('SELECT status FROM feed_items WHERE id = ?').get(feedItemId)?.status;
            if (status !== 'ready') return storedPaperResult(feedItemId);
            const graded = recordSelfGrade({
                nodeId: item.row.node_id,
                feedItemId,
                exercise: item.exercise,
                metCount,
                timing: req.body?.timing ?? null,
            });
            consumeFeedItem({
                key: `fi-${feedItemId}`, kind: 'practice', feedItemId,
                nodeId: item.row.node_id,
                result: { score: graded.score, total: graded.total, selfGraded: true },
            });
            return graded;
        })();
        // Marked already, by another answer: this one is not kept.
        answerIs(result.status === 'graded' && !result.duplicate ? 'recorded' : 'refused');
        res.json(result);
    } catch (err) {
        if (err instanceof AttemptReusedError) return res.status(err.status).json(errorBody(err, err.status));
        res.status(500).json(errorBody(err));
    }
});

app.get('/api/paper/attempts/:id/image', (req, res) => {
    try {
        const row = db.prepare(`SELECT a.image_hash FROM paper_attempts a JOIN live_nodes n ON n.id = a.node_id
            WHERE a.id = ?`).get(parseInt(req.params.id, 10));
        if (!row?.image_hash) return res.status(404).json(keyed('No image stored for this attempt'));
        // The photo's type from its bytes (fileKinds.js): an attempt can arrive
        // from another copy (syncFiles.js). Bytes that are no photo are not served.
        const type = sniffMediaType(vaultStorage.readRange(row.image_hash, 0, 64));
        if (type?.kind !== 'image') return res.status(404).json(keyed('No image stored for this attempt'));
        res.setHeader('X-Content-Type-Options', 'nosniff');
        // A vault under a dot folder is still ours to serve (Express 5 checks every segment).
        res.type(type.mime).sendFile(vaultStorage.pathFor(row.image_hash), { dotfiles: 'allow' });
    } catch (err) {
        res.status(404).json(errorBody(err, 404));
    }
});

export const routes = app.takeRoutes();
