// /api/feed: the card stream, answers, and edits to a stored card.
//
// Mounted in 2 blocks (see createApp in server/app.js), because the server
// registers other areas' routes between them and Express matches in registration
// order. A new route goes in the block it belongs with.
import db from '../database.js';
import { ATTEMPT_ID_ERROR, AttemptReusedError, readAttemptId } from '../mastery.js';
import { buildFeedHeader, checkpointFacts, composeFeed, consumeFeedItem, readLessonParts, replaceSpecInContent } from '../feed.js';
import * as feedGen from '../feedGen.js';
import { scheduleTransferSweep } from '../masteryTransfer.js';
import { getGateConfig } from '../settingsStore.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, errorFields, keyed } from '../clientError.js';
import { getAISettings } from '../ai.js';
import { EXPLANATION_MAX, markExplanation, markingAlreadyGiven, recordPreQuestions } from '../lessonPrompts.js';
import { answerIs } from '../answerTime.js';
import { lessonSummary } from '../savedLessons.js';
import { LESSON_RATINGS, rateLesson } from '../lessonRatings.js';

const app = routeTable('feed');

// server/feed.js composes the stream; server/feedGen.js pre-generates AI
// teaching content in the background.

const FEED_LIMIT_MAX = 30;
// 'practice' is consumed by the paper grading endpoints; it stays listed so a
// client calling /consume with it is not rejected.
const FEED_CARD_KINDS = new Set(['lesson', 'question', 'recall', 'reask', 'practice']);

/** Is this topic finished or skipped? */
function topicClosed(nodeId) {
    const status = db.prepare('SELECT status FROM live_nodes nodes WHERE id = ?').get(nodeId)?.status;
    return status === 'completed' || status === 'skipped';
}

// The header alone, for a plan changed from Today: the stream and the place in it stay.
app.get('/api/feed/header', (_req, res) => {
    try {
        res.json(buildFeedHeader());
    } catch (error) {
        res.status(500).json(errorBody(error));
    }
});

app.get('/api/feed', (req, res) => {
    try {
        const limit = Math.min(FEED_LIMIT_MAX, Math.max(1, parseInt(req.query.limit, 10) || 15));
        const excludeKeys = new Set(
            String(req.query.exclude || '').split(',').map(s => s.trim()).filter(Boolean)
        );
        const gate = getGateConfig();
        // ?nodeId= scopes to one topic (or a section's leaves), ?projectId= to
        // one course, neither to the whole library.
        const nodeId = parseInt(req.query.nodeId, 10);
        const scopedNode = Number.isInteger(nodeId) && nodeId > 0 ? nodeId : null;
        const pid = parseInt(req.query.projectId, 10);
        const scopedProject = !scopedNode && Number.isInteger(pid) && pid > 0 ? pid : null;
        // A topic opened on purpose is requested before composing, so the first
        // page knows its lesson is on the way. Not a closed one: it writes only
        // on `/lesson/write`.
        if (scopedNode && !topicClosed(scopedNode)) feedGen.requestNode(scopedNode);
        // ?practice=<nodeId>&rounds=<n>: Practice pressed n times on that
        // finished topic's page.
        const practiceNode = parseInt(req.query.practice, 10);
        const rounds = parseInt(req.query.rounds, 10);
        const practice = scopedNode && Number.isInteger(practiceNode) && practiceNode > 0 && Number.isInteger(rounds) && rounds > 0
            ? { nodeId: practiceNode, rounds: Math.min(rounds, 1000) } : null;
        // ?projectId=<course>&weakest=<section, 0: the whole course>&rounds=<n>:
        // practice from the course's weakest topics.
        const section = parseInt(req.query.weakest, 10);
        const weakest = scopedProject && Number.isInteger(section) && section >= 0
            ? { section: section || null, rounds: Math.min(Math.max(rounds || 1, 1), 1000) } : null;
        // ?courses= is the course blocks the client holds, in order: the LAST is
        // the current one, so the cap keeps the list's end.
        const courses = String(req.query.courses || '').split(',').filter(s => /^\d{1,9}$/.test(s))
            .map(Number).filter(n => n > 0).slice(-200);
        // A topic standing in through its Overview is reported as
        // `lessonWrites`; the next part of a course whose lessons ran out as
        // `courseNext`. ?updates=1 asks for new teaching only (composeFeed's
        // `updates`).
        const { items, exhausted, topics, transfers, placements, lessonWrite, lessonWrites, courseNext, capacity, topicCards, weakest: practised } = composeFeed({
            limit, excludeKeys, gate, nodeId: scopedNode, projectId: scopedProject,
            lessonWrite: scopedNode ? feedGen.lessonWriteState(scopedNode) : null,
            lessonWriteOf: scopedNode ? null : feedGen.streamLessonWriter(),
            nextLessonOf: scopedNode ? null : feedGen.nextLessonWriter(),
            updates: req.query.updates === '1',
            courses,
            practice,
            weakest,
            newVersionOf: feedGen.newVersionState,
        });
        const header = buildFeedHeader({ capacity });
        // A new version that could not be written: why, for the card that asked for it.
        for (const item of items) if (item.kind === 'revisit' && item.failed) item.write = feedGen.failedWrite(item.nodeId);
        res.json({
            date: header.date, header, items, exhausted, topics, transfers, placements, lessonWrite, lessonWrites, courseNext, topicCards,
            ...(practised ? { weakest: practised } : {}),
            nodeId: scopedNode, projectId: scopedProject,
        });
        // Tops up the teaching buffer without blocking the response; a course
        // asks for what its stream teaches next.
        if (scopedProject && !weakest) {
            for (const id of items.map(i => i.nodeId).filter(Boolean).slice(0, 3)) feedGen.requestNode(id);
            feedGen.ensureBuffer();
        }
        else if (!scopedNode && !weakest) feedGen.ensureBuffer();
        // Refresh head starts here: the feed displays them. Debounced and
        // model-free, so cheap on rapid scroll.
        scheduleTransferSweep({ threshold: gate.threshold, decayDays: gate.decayDays });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// Retry a topic whose first lesson could not be written: the writer starts now
// instead of waiting out its backoff. Answers `writing`, or null when there is
// nothing to wait for (lesson exists, AI off, topic not taught or missing).
app.post('/api/feed/nodes/:id/lesson/retry', (req, res) => {
    try {
        const nodeId = parseInt(req.params.id, 10);
        if (!Number.isInteger(nodeId) || nodeId <= 0) return res.status(400).json(apiError('id must be a positive integer'));
        res.json({ lessonWrite: feedGen.retryLessonWrite(nodeId) });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// A saved lesson in brief, `{ parts, read, changed }` (server/savedLessons.js
// `lessonSummary`), without text.
app.get('/api/feed/nodes/:id/lesson', (req, res) => {
    try {
        const nodeId = parseInt(req.params.id, 10);
        if (!Number.isInteger(nodeId) || nodeId <= 0) return res.status(400).json(apiError('id must be a positive integer'));
        if (!db.prepare('SELECT 1 FROM live_nodes nodes WHERE id = ?').get(nodeId)) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
        res.json(lessonSummary(nodeId));
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// The only way a finished topic's lesson is written again. Saved parts are
// rewritten in their slots and the old text stays until the new exists
// (server/savedLessons.js); with nothing saved, the outline and parts are
// written. Lesson only. Answers `newVersion: true` while rewriting, else the
// `lessonWrite` state.
app.post('/api/feed/nodes/:id/lesson/write', (req, res) => {
    try {
        const nodeId = parseInt(req.params.id, 10);
        if (!Number.isInteger(nodeId) || nodeId <= 0) return res.status(400).json(apiError('id must be a positive integer'));
        if (!db.prepare('SELECT 1 FROM live_nodes nodes WHERE id = ?').get(nodeId)) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
        if (!topicClosed(nodeId)) return res.status(409).json(apiError('only a finished or skipped topic is written again from here'));
        const ai = getAISettings();
        if (!ai.enabled || !ai.model) return res.status(409).json(keyed('AI is off, so a new one cannot be written now.'));
        const out = feedGen.writeClosedLesson(nodeId);
        res.json(out);
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

app.post('/api/feed/consume', (req, res) => {
    try {
        const { key, kind, feedItemId, nodeId, result, uuid } = req.body || {};
        if (!FEED_CARD_KINDS.has(kind)) {
            return res.status(400).json(apiError(`kind must be one of: ${[...FEED_CARD_KINDS].join(', ')}`));
        }
        if ((kind === 'question' || kind === 'recall') && !Number.isInteger(nodeId)) {
            return res.status(400).json(apiError('nodeId is required for question/recall cards'));
        }
        if (kind === 'reask' && !Number.isInteger(feedItemId)) {
            return res.status(400).json(apiError('feedItemId is required for reask cards'));
        }
        const attemptId = readAttemptId(req.body?.attemptId);
        if (attemptId === undefined) return res.status(400).json(apiError(ATTEMPT_ID_ERROR));
        // One transaction in consumeFeedItem; a replayed attemptId writes nothing.
        const outcome = consumeFeedItem({
            key: typeof key === 'string' ? key : null,
            kind,
            feedItemId: Number.isInteger(feedItemId) ? feedItemId : null,
            nodeId: Number.isInteger(nodeId) ? nodeId : null,
            result: result && typeof result === 'object' ? result : null,
            attemptId,
            // A bank question's uuid, so its answer is not stamped on the
            // question that moved into its place (`feedBankQuestion`).
            uuid: typeof uuid === 'string' && uuid.length <= 100 ? uuid : null,
            // How long the answer took, read by the answer log (server/answerLog.js).
            timing: req.body?.timing ?? null,
        });
        // Fresh counters so the client header ticks without a full refetch.
        res.json({ ok: true, ...(outcome?.duplicate ? { duplicate: true } : {}), stats: buildFeedHeader({ plan: false }).stats });
        feedGen.ensureBuffer();
    } catch (err) {
        if (err instanceof AttemptReusedError) return res.status(err.status).json(errorBody(err, err.status));
        res.status(500).json(errorBody(err));
    }
});

// A topic's pre-question round, answered or skipped: recorded once, in its
// own table. No evidence, no log, no feed row consumed (server/lessonPrompts.js).
app.post('/api/feed/nodes/:nodeId/pre-questions', (req, res) => {
    try {
        const nodeId = Number(req.params.nodeId);
        if (!Number.isInteger(nodeId) || nodeId <= 0) return res.status(400).json(apiError('nodeId required'));
        const out = recordPreQuestions(nodeId, { outcome: req.body?.outcome, items: req.body?.items });
        if (out.error) return res.status(400).json(errorFields(out));
        if (out.missing) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
        res.json({ ok: true, ...(out.duplicate ? { duplicate: true } : {}) });
    } catch (err) {
        if (err instanceof AttemptReusedError) return res.status(err.status).json(errorBody(err, err.status));
        res.status(500).json(errorBody(err));
    }
});

// Was this lesson text explained well: `good`, `not_good`, or null to take it
// back (server/lessonRatings.js). By the text's own record, so a tap on a text
// written again meanwhile still rates the one that was read. No model, no
// evidence, nothing the lesson waits on.
app.put('/api/feed/lessons/:lessonId/rating', (req, res) => {
    try {
        const lessonId = Number(req.params.lessonId);
        const rating = req.body?.rating;
        if (!Number.isInteger(lessonId) || lessonId <= 0) return res.status(400).json(apiError('lessonId required'));
        if (rating !== null && !LESSON_RATINGS.includes(rating)) {
            return res.status(400).json(apiError(`rating must be null or one of: ${LESSON_RATINGS.join(', ')}`));
        }
        const out = rateLesson(lessonId, rating);
        if (!out) return res.status(404).json(keyed('Lesson not found'));
        res.json(out);
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// The learner's own account of a lesson part, marked against its stored text;
// not evidence. `replyTo` answers a marking's follow-up question (`text`, or
// `dontKnow: true`).
app.post('/api/feed/lessons/:id/explain', async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) return res.status(400).json(apiError('id required'));
        const replyTo = req.body?.replyTo;
        if (replyTo !== undefined && (!Number.isInteger(replyTo) || replyTo <= 0)) return res.status(400).json(apiError('replyTo must be a marking id'));
        const dontKnow = replyTo !== undefined && req.body?.dontKnow === true;
        const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
        if (!dontKnow && (!text || text.length > EXPLANATION_MAX)) {
            return res.status(400).json(apiError(`text must be 1 to ${EXPLANATION_MAX} characters`));
        }
        const given = markingAlreadyGiven(id);
        if (given) return given.missing ? res.status(404).json(keyed('Lesson not found')) : res.json(given);
        const ai = getAISettings();
        if (!ai.enabled || !ai.model) {
            answerIs('open');
            return res.status(409).json(keyed('No model is set up to mark this.'));
        }
        const out = await markExplanation(id, text, replyTo === undefined ? null : { replyTo, text, dontKnow });
        if (out.missing) return res.status(404).json(keyed('Lesson not found'));
        if (out.noMarking) return res.status(404).json(apiError('no such marking for this part'));
        if (out.closed) return res.status(400).json(apiError('that marking has no open question'));
        if (out.busy) {
            answerIs('open');
            return res.status(400).json(apiError('an answer to that question is already being marked'));
        }
        res.json(out);
    } catch (err) {
        if (err instanceof AttemptReusedError) return res.status(err.status).json(errorBody(err, err.status));
        res.status(500).json(errorBody(err));
    }
});

// The parts of a topic already read, before part `before` ("Show parts 1–2
// again"). Read-only.
app.get('/api/feed/nodes/:nodeId/read-parts', (req, res) => {
    try {
        const nodeId = Number(req.params.nodeId);
        const before = Number(req.query.before);
        if (!Number.isInteger(nodeId) || nodeId <= 0 || !Number.isInteger(before) || before < 2) {
            return res.status(400).json(apiError('nodeId and before (an integer of at least 2) required'));
        }
        res.json({ parts: readLessonParts(nodeId, before) });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// A checkpoint card's numbers as they are NOW (`checkpointFacts`); asked again
// as the learner answers. Read-only.
app.get('/api/feed/nodes/:nodeId/checkpoint', (req, res) => {
    try {
        const nodeId = Number(req.params.nodeId);
        if (!Number.isInteger(nodeId) || nodeId <= 0) return res.status(400).json(apiError('nodeId required'));
        if (!db.prepare('SELECT 1 FROM live_nodes nodes WHERE id = ?').get(nodeId)) return res.status(404).json(keyed("This topic isn't here any more. Reload the page."));
        res.json(checkpointFacts(nodeId, getGateConfig()));
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// Which topic the course's Study opens on and whether its lesson is written
// (`feedGen.firstLessonState`), polled by the creation screen. Picking the
// topic refreshes derived topic dates, as GET /api/feed does; nothing else is
// written.
app.get('/api/feed/projects/:id/first-lesson', (req, res) => {
    try {
        const projectId = Number(req.params.id);
        if (!Number.isInteger(projectId) || projectId <= 0) return res.status(400).json(apiError('project id required'));
        if (!db.prepare('SELECT 1 FROM live_projects WHERE id = ?').get(projectId)) return res.status(404).json(keyed('Course not found'));
        res.json(feedGen.firstLessonState(projectId));
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

export const feedRoutes = app.takeRoutes();

// Persist a repaired visual spec into the cached card it was read in (lesson,
// question or practice card). Without it every page load re-runs the AI repair.
// The client sends the two specs, never the whole card: the row is the source of
// truth.
app.put('/api/feed/items/:id', (req, res) => {
    try {
        const id = Number(req.params.id);
        const { original, repaired } = req.body || {};
        if (typeof original !== 'string' || !original.trim() || typeof repaired !== 'string' || !repaired.trim()) {
            return res.status(400).json(apiError('original and repaired (non-empty strings) required'));
        }
        const row = db.prepare('SELECT content FROM feed_items WHERE id = ?').get(id);
        if (!row) return res.status(404).json(keyed('Feed item not found'));
        const content = replaceSpecInContent(row.content, original, repaired);
        // Not an error: the card may have been regenerated since it was read.
        // The on-screen render is already fixed either way.
        if (content == null) return res.json({ success: true, replaced: false });
        db.prepare('UPDATE feed_items SET content = ? WHERE id = ?').run(content, id);
        res.json({ success: true, replaced: true });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

export const feedItemRoutes = app.takeRoutes();
