import db, { NOT_REPORTED } from './database.js';
import { generateResponse, AI_PROMPTS, questionSource, aiProvenanceFields, withAnswerScope, aiConfigured, aiMayWork, getAISettings } from './ai.js';
import { modelRefusal } from './modelPermission.js';
import { parseObjectResponse, parseQuestionReply } from './agentic.js';
import { getFocusNodes, normalizeModelQuestion, getFeedSettings } from './feed.js';
import { codeLanguageIn, countsProcedure, showsAssembly } from './answerFormats.js';
import { compileWidget, getCachedBuild, specHashOf, extractWidgetSpecs } from './widgets.js';
import { generatePaperExercise, paperAuditQuestion } from './paper.js';
import {
    lessonDefects, questionDefects, citationFaults, questionWeaknesses, stripSelfCertifyingCloser,
    vetLessonVisuals, vetLessonDrills, verifyQuestion, samePoint, auditLesson, MAX_ELIMINABLE_OPTIONS, DRILL_CHECK_GENERATION,
} from './feedQuality.js';
import { getNodeLanguage } from './language.js';
import { generateMaterial, writeLessonCards, checkLessons, checkWantsLessons, bankLessons, retireOutlineBanks } from './studyMaterial.js';
import { MIN_GATE_QUESTIONS } from './mastery.js';
import { nodeIsTeachable } from './nodeRole.js';
import { isUnavailable } from './embeddings.js';
import { autoBuildVerdict, buildFailure, claimUnaskedBuild, nextUnaskedBuildAt, rateLimited, recordBuildFailure, refusedTheAccount } from './visualBuilds.js';
import { briefsIn, getCachedVisual, visualBriefHash } from './visualAuthor.js';
import { drawAhead, drawingAhead } from './drawAhead.js';
import { courseContextForNode, courseLeaves } from './courseContext.js';
import { headStartFor, reviewParts, teachingStarted } from './headStart.js';
import { groundingAsSent, lessonSourcesFor, resolveLessonCitations, teachingText, passagesForReading } from './lessonSources.js';
import { liftQuotes, returnQuotes } from './citations.js';
import { citationsFor } from './passageLinks.js';
import { awaitTopicPhotos, photoPartsTodo, photosForPart, placePhotoMarkers, spreadPhotos } from './topicPhotos.js';
import { lessonCardsDue, lessonCardsWritten, lessonCardsFailed, lessonCardsWait, lessonPartsWritten, LESSON_CARD_TRIES, withdrawUnseenLessonCards } from './lessonCards.js';
import { contextBudget, contextFor, coursePiece, languagePiece, nodeContext, nodeRecipe, passagesPiece, sourceFor } from './promptContext.js';
import { markUnverified, pendingVerifications, applyVerdict, adoptLegacyFeedFlags, reverifyWait, settleFormFlag } from './questionTrust.js';
import { findDrills, parseDrillBody } from './drillCheck.js';
import { learnerFaultForSlot, rewriteAskedFor, setRewrite, settleSlotRewrites } from './itemReports.js';
import { askNewVersion, lessonReading, newVersionPending, replaceLessonPart } from './savedLessons.js';
import { topicSourceHash } from './topicSource.js';
import { onRetake, onUnverifiedHeldBack, bankOf, bankPartLookup, neverAsked, ownShare } from './questionLog.js';
import { getGateConfig } from './settingsStore.js';
import { holdReask, pendingReask, sameWords, storeReask } from './reask.js';
import * as tasks from './tasks.js';
import { keyOf } from './clientError.js';
import { withAccountMark } from './spendLimit.js';
import { httpStatusOf, rejected } from './failureFacts.js';
import { parseJsonText } from './jsonRepair.js';

/**
 * Background generator for the learning feed's teaching cache (feed_items).
 * It runs on its own serial promise chain, not the tasks.js queue, so a long
 * burst never blocks an interactive chat turn. It shows in the TaskDock via
 * tasks.registerExternal. Before every model call it yields to any non-feed
 * task running or queued: it ends the burst and re-kicks after a pause.
 * Nothing throws out of the chain. Repeated failures back off exponentially
 * (capped at MAX_BACKOFF_MS).
 * Seq layout per node: plan=0, lesson part i = i*2-1, its question = i*2. The
 * paper exercise sits at PRACTICE_SEQ, after every pair.
 */

// Ready lessons to keep ahead of the reader, counted in lessons (each drags its
// question along). Sized to the whole focus window: feed_focus_total nodes ×
// MAX_PARTS.
const LESSON_BUFFER_TARGET = 30;
// Lessons assumed for a focus node with no outline yet, so the progress
// denominator is stable.
const ASSUMED_PARTS = 3;
const MIN_PARTS = 1;             // a tight topic is a single part; don't pad
const MAX_PARTS = 5;             // a deep topic may earn up to five
// Above MAX_PARTS*2 so it orders after every lesson/question pair; headroom
// avoids a migration.
const PRACTICE_SEQ = 100;
// Questions the look-ahead writes per topic: what the gate asks for itself
// (MasteryGateModal), so a prepared and a waited-for check are the same
// assessment.
const MATERIAL_QUESTIONS = 10;
// A topic holding this many questions gets no more written for a retake.
const MAX_CHECK_BANK = 50;
const LESSON_MAX_CHARS = 12000;  // DB growth cap per lesson card
const LESSON_CONTEXT_CHARS = 4000; // lesson text fed back into question gen
// Char budget for earlier parts' text fed into the next part (visuals stripped),
// split evenly so every part stays represented. Keeps a local model from being
// buried.
const PRIOR_PARTS_TOTAL = 4000;
const YIELD_RETRY_MS = 8000;
// Pause before the single retry of a step that failed in transport.
const RETRY_DELAY_MS = 3000;
const BASE_BACKOFF_MS = 15000;
const MAX_BACKOFF_MS = 10 * 60 * 1000;

// Rewrites allowed when a gate rejects a lesson. The rejection's reason goes
// into the rewrite; a blind retry mostly reproduces the draft.
const LESSON_ATTEMPTS = 3;
// How many times a question may be re-authored when it fails normalisation or
// the independent answer-key check.
const QUESTION_ATTEMPTS = 3;

/**
 * Pick the question type from what the segment contains, not its position: a
 * positional rotation would give the same part of every topic a 50% guess floor
 * feeding BKT.
 * - code shown: the learner writes it.
 * - last part: the open question.
 * - something to build: assemble, once per topic.
 * - real quantities: a calculation.
 * - numbered procedure: sequence, once per topic.
 * - true/false at most once per topic, for a stated condition or distinction.
 * - everything else: multiple choice.
 */
function pickQuestionType(nodeId, partIndex, partCount, lessonText) {
    const text = String(lessonText || '');
    // Code the learner would write is the strongest check (no guess floor), so
    // it outranks the synthesis question on a last part.
    const language = codeLanguageIn(text);
    if (language) return { type: 'code', language };
    if (partIndex === partCount && partCount > 1) return { type: 'short_answer' };

    // A format the model could not author for an earlier part (recorded as
    // triedType on the stored fallback) is not asked for again, so a topic pays
    // its attempts once. If the fallback fails too, nothing is stored and the
    // next part tries again.
    const usedFormat = (type) => db.prepare(`
        SELECT 1 FROM feed_items
        WHERE node_id = ? AND kind = 'question'
          AND (json_extract(meta, '$.questionType') = ? OR json_extract(meta, '$.triedType') = ?) LIMIT 1
    `).get(nodeId, type, type);

    // Something to build earns building it: choosing the right equation proves
    // only recognition. Ahead of the calculation because a reaction in $$…$$
    // also reads as quantitative; once per topic.
    if (showsAssembly(text) && !usedFormat('assemble')) return { type: 'assemble' };

    // Real quantities earn a typed calculation: four options can be substituted
    // back one at a time. A model that cannot author one falls back to multiple
    // choice (the plan in `generateOne`).
    const quantitative = /\$\$[\s\S]*?\$\$/.test(text) || /\d\s*(?:m\/s|Hz|kHz|MHz|nm|cm|km|kg|°|%|\bs\b|\bm\b|\bJ\b|\bN\b|\bW\b)/.test(text);
    if (quantitative) return { type: 'numeric' };

    // A one-part topic gets one question, so no true/false or sequence: it is
    // that topic's whole assessment.
    if (partCount === 1) return { type: 'multiple_choice' };

    // A numbered-step segment teaches a procedure; reassembling it is the
    // honest check. Once per topic, as a second ordering mostly re-asks the
    // first.
    if (countsProcedure(text) && !usedFormat('sequence')) return { type: 'sequence' };

    const hasDistinction = /\b(only|unless|must|never|always|whereas|whether|cannot|not inherited|difference between)\b/i.test(text);
    if (!usedFormat('true_false') && hasDistinction) return { type: 'true_false' };

    return { type: 'multiple_choice' };
}

/**
 * Titles of the other leaves in this project, so the outline planner knows where
 * its topic ends; otherwise a plan annexes the next topic's material.
 */
export function siblingTitles(nodeId, limit = 40) {
    // The nearest topics in course order, both sides. Not sorted by
    // ABS(position - mine): position is per parent, so that could cut the very
    // next topic behind unrelated sections' topics.
    try {
        const node = db.prepare('SELECT project_id FROM live_nodes nodes WHERE id = ?').get(nodeId);
        if (!node) return [];
        const leaves = courseLeaves(node.project_id);
        const idx = leaves.findIndex(l => l.id === nodeId);
        if (idx === -1) return leaves.filter(l => l.id !== nodeId).slice(0, limit).map(l => l.title);
        const half = Math.floor(limit / 2);
        let from = Math.max(0, idx - half);
        let to = Math.min(leaves.length, idx + 1 + (limit - (idx - from)));
        from = Math.max(0, to - 1 - limit);
        return leaves.slice(from, to).filter(l => l.id !== nodeId).slice(0, limit).map(l => l.title);
    } catch {
        return [];
    }
}

/**
 * Is this topic a thing to do rather than an idea to understand ("Install the
 * toolchain", "Watch lecture 4")? Asked to teach a tool it has never seen, a
 * model invents its documentation. Detection is conservative, a leading
 * imperative verb: a false positive costs less than a false negative.
 */
const ACTION_VERBS = /^(?:test|try|practi[sc]e|complete|do|watch|read|review|install|set ?up|sign ?up|register|download|create an account|explore|browse|visit|use|play|take)\b/i;

function isActionNode(title) {
    return ACTION_VERBS.test(String(title || '').trim());
}

/**
 * The concrete example already in play in this topic, taken from code
 * identifiers, so a later part continues it. Subjects without code get an empty
 * string.
 */
function runningExampleFrom(priorParts) {
    const names = new Map();
    for (const p of priorParts) {
        for (const m of String(p.content).matchAll(/\b(?:class|interface|struct|record)\s+([A-Z][A-Za-z0-9_]*)/g)) {
            names.set(m[1], (names.get(m[1]) || 0) + 1);
        }
    }
    return [...names.keys()].slice(0, 4).join(', ');
}

let chain = Promise.resolve();
let kickPending = false;

// Topics the learner opened on purpose, with an expiry. The burst serves them
// before the focus window and past the buffer target.
const REQUEST_TTL_MS = 30 * 60 * 1000;
const REQUEST_AFTER_WAIT_MS = 5 * 60 * 1000;
const requested = new Map();

/** Ask the generator to write this topic's lessons next. Never throws, never blocks. */
export function requestNode(nodeId) {
    if (!Number.isInteger(nodeId) || nodeId <= 0) return;
    askFor(nodeId);
    ensureBuffer();
}
function askFor(nodeId) {
    requested.set(nodeId, keptThroughTheWait(nodeId, Date.now() + REQUEST_TTL_MS));
}
// A drawing-ahead wait can outlast a request's half hour, and no burst runs
// until it ends. A request whose topic's drawing waits is kept until a while
// after the wait (or the lesson backoff it ends in). Set when asked and
// whenever the wait begins or grows.
function keptThroughTheWait(nodeId, expires) {
    if (Date.now() >= drawAheadPausedUntil) return expires;
    const after = Math.max(drawAheadPausedUntil, backoffUntil) + REQUEST_AFTER_WAIT_MS;
    try { return expires < after && drawingWaitsFor(nodeId) ? after : expires; }
    catch { return expires; }
}

// Finished topics with nothing saved whose learner pressed "Write the lesson"
// (`writeClosedLesson`). A finished topic is written for only when asked.
const closedAsked = new Set();

/**
 * Has the learner asked for a part of this topic's lesson to be written again:
 * a new version (`askNewVersion`), or a part they reported with a rewrite
 * asked (server/itemReports.js)?
 */
let reportedPartsStmt = null;
function lessonAskedAgain(nodeId) {
    if (newVersionPending(nodeId)) return true;
    reportedPartsStmt ??= db.prepare(`SELECT * FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND NOT (${NOT_REPORTED()})`);
    return reportedPartsStmt.all(nodeId).some(row => rewriteAskedFor(row) != null);
}

let requestedRowStmt = null;

/** The requested topics still worth generating for, in request order, as focus-shaped targets. */
function requestedTargets() {
    const now = Date.now();
    const out = [];
    for (const [nodeId, until] of requested) {
        if (until < now) { requested.delete(nodeId); closedAsked.delete(nodeId); continue; }
        requestedRowStmt ??= db.prepare(`
            SELECT n.id, n.title, n.description, n.notes, n.is_note, n.project_id, n.status,
                   p.name AS project_name, p.color AS project_color
            FROM live_nodes n LEFT JOIN live_projects p ON p.id = n.project_id WHERE n.id = ?
        `);
        const row = requestedRowStmt.get(nodeId);
        // Not a note, not a slice of card order, and in a project whose topics
        // may be taught at all — `nodeIsTeachable` is both halves (nodeRole.js).
        if (!row || row.is_note || !nodeIsTeachable(row.id)) { requested.delete(nodeId); closedAsked.delete(nodeId); continue; }
        // A finished topic is written for only when its lesson was asked for,
        // and then only the lesson (`nextMissing` lessonsOnly).
        const closed = row.status === 'completed' || row.status === 'skipped';
        if (closed && !closedAsked.has(nodeId) && !lessonAskedAgain(nodeId)) { requested.delete(nodeId); continue; }
        // The project travels with the target, or the dock chip loses its
        // course colour.
        out.push({
            nodeId: row.id, title: row.title, description: row.description, notes: row.notes,
            projectId: row.project_id, projectName: row.project_name, projectColor: row.project_color,
            teachable: true, requested: true, closed,
        });
    }
    return out;
}

/**
 * The learner pressed "Write a new version" on a finished topic, or "Write the
 * lesson" on one with nothing saved. Only the lesson is written. Returns what
 * the page shows next: `{ newVersion: true, lessonWrite: null }` while saved
 * parts are rewritten, `{ newVersion: false, lessonWrite }` for a lesson
 * written new.
 */
export function writeClosedLesson(nodeId) {
    if (!Number.isInteger(nodeId) || nodeId <= 0) return { newVersion: false, lessonWrite: null };
    // Pressed again after a failed try: its backoff ends now.
    if (lastFailure?.nodeId === nodeId) backoffUntil = 0;
    // A version already asked for resumes where it stopped. Reported parts are
    // marked and rewritten in their slots even when nothing is saved to show;
    // parts kept only as records are written as the lesson is written new, the
    // old one kept as the earlier version.
    if (newVersionPending(nodeId) || askNewVersion(nodeId) > 0) {
        requestNode(nodeId);
        return { newVersion: true, lessonWrite: null };
    }
    closedAsked.add(nodeId);
    requestNode(nodeId);
    return { newVersion: false, lessonWrite: lessonWriteState(nodeId) };
}
let consecutiveFailures = 0;
let backoffUntil = 0;
// Why the last burst stopped and on which topic, for the page waiting on a
// lesson it was writing: the facts `plainCause` reads on the client.
let lastFailure = null;
// The message as the page reads it.
const failureLine = (err) => withAccountMark(err?.message || err, err?.responseBody, 200);
// One pending kick for when the backoff ends, while a topic page waits on its
// lesson. Armed from every burst that finds the backoff running, not only the
// failing one: otherwise a topic opened inside the backoff waits with no writer
// coming.
let backoffKick = null;
function kickWhenBackoffEnds() {
    const now = Date.now();
    if (backoffKick || !(backoffUntil > now)) return;
    if (![...requested.values(), ...retakes.values()].some(until => until > now)) return;
    backoffKick = setTimeout(() => { backoffKick = null; ensureBuffer(); }, backoffUntil - now + 50);
    backoffKick.unref?.();
}

/**
 * A finished topic's new version as its page shows it: 'writing', 'failed'
 * while the burst that failed on it backs off, or null when none is asked or no
 * writer is on it (request expired, restart, AI off); pressing again picks it
 * up.
 */
export function newVersionState(nodeId) {
    if (!aiMayWork() || !newVersionPending(nodeId)) return null;
    if (!(requested.get(nodeId) >= Date.now())) return null;
    if (Date.now() < backoffUntil && lastFailure?.nodeId === nodeId) return 'failed';
    return 'writing';
}

/**
 * The page's state while the learner's yes to the model is missing
 * (modelPermission.js): the writer does not start, and the page offers one
 * press, which asks for it. Null when nothing is missing.
 */
function heldForPermission(nodeId) {
    const sentence = modelRefusal(getAISettings);
    return sentence ? { nodeId, state: 'failed', reason: sentence, final: true, modelPermission: true, messageKey: sentence } : null;
}

/**
 * Is the writer on this topic's first lesson? What the topic's page shows in
 * the lesson's slot (`composeFeed`'s `lessonWrite`): `{ nodeId, state:
 * 'writing' }` while asked for and not stopped, `{ nodeId, state: 'failed',
 * reason, httpStatus, model }` while the burst that failed on THIS topic backs
 * off, null when there is nothing to wait for: a lesson exists, the topic is
 * not taught, AI is off or has no model, or it was not asked for.
 */
export function lessonWriteState(nodeId) {
    if (!(requested.get(nodeId) >= Date.now()) || !firstLessonMissing(nodeId)) return null;
    const held = heldForPermission(nodeId);
    if (held) return held;
    if (Date.now() < backoffUntil && lastFailure?.nodeId === nodeId) {
        return failedWrite(nodeId);
    }
    return { nodeId, state: 'writing' };
}

/** The last burst's failure on this topic, as a page is told it; null when it was another's. */
export function failedWrite(nodeId) {
    if (lastFailure?.nodeId !== nodeId) return null;
    const { nodeId: _, message, ...facts } = lastFailure;
    return { nodeId, state: 'failed', reason: message, ...facts };
}

/**
 * Would the writer's next step on this topic be its first lesson (its outline
 * or a part), with AI on? Not for a note, a topic not taught, or one with a
 * lesson already written.
 */
let firstLessonStmts = null;
function firstLessonMissing(nodeId) {
    if (!Number.isInteger(nodeId) || nodeId <= 0 || !aiConfigured()) return false;
    firstLessonStmts ??= {
        lesson: db.prepare(`SELECT 1 FROM feed_items WHERE node_id = ? AND kind = 'lesson' LIMIT 1`),
        node: db.prepare('SELECT is_note FROM live_nodes nodes WHERE id = ?'),
    };
    if (firstLessonStmts.lesson.get(nodeId)) return false;
    const row = firstLessonStmts.node.get(nodeId);
    if (!row || row.is_note || !nodeIsTeachable(nodeId)) return false;
    const missing = nextMissing(nodeId);
    return missing?.type === 'plan' || missing?.type === 'lesson';
}

// How many topics one page of the home or course stream asks the writer for.
const STREAM_LESSON_ASKS = 3;

/**
 * `composeFeed`'s `lessonWriteOf` for one page of the home or course stream.
 * Each topic stands in through its Overview; the first `asks` still waiting for
 * a first lesson are asked for, and every one answers `lessonWriteState`.
 */
export function streamLessonWriter(asks = STREAM_LESSON_ASKS) {
    let left = asks;
    return (nodeId) => {
        if (left > 0 && firstLessonMissing(nodeId)) {
            left--;
            requestNode(nodeId);
        }
        return lessonWriteState(nodeId);
    };
}

/**
 * Is the writer on this topic's next lesson part (outline or any unwritten
 * part), with AI on? What a course's marker shows where its written lessons run
 * out (`composeFeed`'s `courseNext`): `{ nodeId, state: 'writing', part }`, or
 * 'failed' with reason and facts while the failed burst backs off, or null when
 * nothing more is to be written. A part rewritten over a reported one is not a
 * next part.
 */
let nextLessonStmts = null;
export function nextLessonState(nodeId) {
    if (!Number.isInteger(nodeId) || nodeId <= 0 || !aiConfigured()) return null;
    nextLessonStmts ??= {
        node: db.prepare('SELECT is_note, status FROM live_nodes nodes WHERE id = ?'),
        written: db.prepare(`SELECT COUNT(*) AS c FROM feed_items WHERE node_id = ? AND kind = 'lesson'`),
        plan: db.prepare(`SELECT content FROM feed_items WHERE node_id = ? AND kind = 'plan' LIMIT 1`),
    };
    const row = nextLessonStmts.node.get(nodeId);
    if (!row || row.is_note || row.status === 'completed' || row.status === 'skipped' || !nodeIsTeachable(nodeId)) return null;
    // The writer's next step may be the question on the part before (it writes
    // part i's question ahead of part i + 1); what counts is an unwritten part.
    const missing = nextMissing(nodeId);
    if (!missing) return null;
    const written = nextLessonStmts.written.get(nodeId).c;
    if (missing.type !== 'plan') {
        const plan = nextLessonStmts.plan.get(nodeId);
        const parts = parseJsonText(plan?.content)?.parts;
        const planned = Array.isArray(parts) ? parts.map(normalizePart).filter(Boolean).length : 0;
        if (written >= planned) return null;
    }
    // Which part comes next, so the page can name it. A plan written now starts
    // the topic over (`writePlan`): part 1.
    const part = missing.type === 'plan' ? 1 : written + 1;
    const held = heldForPermission(nodeId);
    if (held) return { ...held, part };
    if (Date.now() < backoffUntil && lastFailure?.nodeId === nodeId) {
        const { nodeId: _, message, ...facts } = lastFailure;
        return { nodeId, state: 'failed', reason: message, ...facts, part };
    }
    return { nodeId, state: 'writing', part };
}

/**
 * `composeFeed`'s `nextLessonOf` for one page of the home or course stream: the
 * topic a course's lessons stopped at is asked for, and answers
 * `nextLessonState`.
 */
export function nextLessonWriter() {
    return (nodeId) => {
        const state = nextLessonState(nodeId);
        if (state?.state === 'writing') requestNode(nodeId);
        return state;
    };
}

/**
 * Try again on a failed lesson: ends its backoff now and asks for the topic
 * again. The failure count stays, so a repeat failure backs off longer. Returns
 * the topic's state for the page.
 */
export function retryLessonWrite(nodeId) {
    if (!Number.isInteger(nodeId) || nodeId <= 0) return null;
    // The failure is shown only while its backoff runs (`lessonWriteState`).
    if (lastFailure?.nodeId === nodeId) backoffUntil = 0;
    requestNode(nodeId);
    return lessonWriteState(nodeId);
}

// Topics whose questions a draw held back as unverified (reported by
// questionLog.js after the draw). The burst's last tier asks the verifier
// again; a topic with nothing due drops off.
const heldBack = new Set();
onUnverifiedHeldBack((nodeId) => {
    if (!Number.isInteger(nodeId) || nodeId <= 0) return;
    heldBack.add(nodeId);
    ensureBuffer();
});

// Topics whose mastery check was failed or is being taken again (questionLog.js
// `noteRetake`), with an expiry: the burst writes them questions not asked yet.
const retakes = new Map();
// A topic whose write failed, or added too little, is left alone this long:
// opening its check again must not pay for the same failure again.
const RETAKE_REST_MS = 3 * 60 * 60 * 1000;
const RETAKE_TRIES = 4; // passing faults in a row, a step's own retry included
const retakeRests = new Map(); // nodeId -> until
const retakeFaults = new Map(); // nodeId -> passing faults in a row
function restRetake(nodeId) {
    retakes.delete(nodeId);
    retakeFaults.delete(nodeId);
    retakeRests.set(nodeId, Date.now() + RETAKE_REST_MS);
}
onRetake((nodeId) => {
    if (!needsFreshCheck(nodeId)) return;
    retakes.set(nodeId, Date.now() + REQUEST_TTL_MS);
    ensureBuffer();
});

/**
 * Would this topic's next mastery check mostly repeat an earlier one? True when
 * fewer than half of the questions it draws from the topic's own bank were
 * never asked. A bank of MAX_CHECK_BANK gets no more: its least recently asked
 * ones are long ago by then. Not for a topic with too few questions for a check
 * (opening it writes more), nor with the look-ahead's check switched off, nor
 * while an attempt that failed is left to rest (`restRetake`).
 */
export function needsFreshCheck(nodeId) {
    if (!Number.isInteger(nodeId) || nodeId <= 0 || !aiConfigured()) return false;
    if (!getFeedSettings().prepareCheck || !nodeIsTeachable(nodeId)) return false;
    if (retakeRests.get(nodeId) > Date.now()) return false;
    const owned = ownedQuestions(nodeId);
    if (owned < MIN_GATE_QUESTIONS || owned >= MAX_CHECK_BANK) return false;
    return neverAsked(nodeId) * 2 < ownShare(nodeId, getGateConfig().checkSize);
}

/**
 * The next question on this topic waiting for a second verdict, as a step:
 * `{ type: 'verify', entry }`, or null. Due only after its wait
 * (questionTrust.js `reverifyWait`), so a verifier that is still down costs
 * one call per question per wait, never a loop.
 *
 * Exported for `tools/question-trust-gates.mjs`.
 */
export function pendingVerification(nodeId) {
    const [entry] = pendingVerifications(nodeId, { limit: 1 });
    return entry ? { type: 'verify', entry } : null;
}

/** The retaken topics as burst targets, an expired one dropped. */
function retakeTargets() {
    for (const [nodeId, until] of retakes) if (until < Date.now()) retakes.delete(nodeId);
    return topicTargets(retakes);
}

/** The held-back topics as burst targets. */
const heldBackTargets = () => topicTargets(heldBack);

/** The topics a Set or Map is keyed by, in the focus window's shape; one that is gone leaves it. */
function topicTargets(from) {
    const out = [];
    for (const nodeId of from.keys()) {
        const row = db.prepare(`
            SELECT n.id, n.title, n.project_id, p.name AS project_name, p.color AS project_color
            FROM live_nodes n LEFT JOIN live_projects p ON p.id = n.project_id WHERE n.id = ?
        `).get(nodeId);
        if (!row) { from.delete(nodeId); continue; }
        out.push({ nodeId: row.id, title: row.title, projectId: row.project_id, projectName: row.project_name, projectColor: row.project_color });
    }
    return out;
}

/**
 * What the answer check reads for a feed question: its lesson part first, then
 * the topic's material with the parts before `partIndex` (numbered from 1),
 * without the learner profile. With no part number no other part is read. The
 * part goes first so the length cap cuts the material before the part.
 *
 * Exported for `tools/verifier-source-gates.mjs`.
 */
export function feedVerifySource(nodeId, partTitle, lessonContent, partIndex) {
    const lessonText = teachingText(lessonContent || '').slice(0, LESSON_CONTEXT_CHARS);
    const material = questionSource(nodeId, { lessons: Number.isInteger(partIndex) ? { before: partIndex } : false });
    if (!lessonText) return material;
    return `${partTitle ? `Lesson part "${partTitle}"` : 'Lesson part'}:\n${lessonText}\n\n${material}`;
}

/**
 * The same text for a stored feed question, rebuilt from its row: part i's
 * question sits at seq 2i, its lesson at 2i - 1. A lesson deleted or reported
 * by the learner leaves the topic's material, so a re-check does not read a
 * part reported after the question was written. The lesson row's title serves
 * only a row whose meta names no part.
 *
 * Exported for `tools/verifier-source-gates.mjs`.
 */
export function feedQuestionSource(feedItemId) {
    const row = db.prepare(`SELECT node_id, seq, meta FROM feed_items WHERE id = ?`).get(feedItemId);
    if (!row) return '';
    let partTitle = '';
    try { partTitle = JSON.parse(row.meta || '{}')?.partTitle || ''; } catch { /* a meta that does not parse names no part */ }
    const lesson = db.prepare(
        `SELECT content, meta FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND seq = ? AND ${NOT_REPORTED()}`,
    ).get(row.node_id, row.seq - 1);
    if (!partTitle && lesson) {
        try { partTitle = JSON.parse(lesson.meta || '{}')?.partTitle || ''; } catch { /* no part title then */ }
    }
    // The part the row names, when it names a whole number; else its slot.
    let partIndex = Math.ceil(row.seq / 2);
    try {
        const named = Number(JSON.parse(row.meta || '{}')?.partIndex);
        if (Number.isInteger(named) && named > 0) partIndex = named;
    } catch { /* the slot names the part then */ }
    return feedVerifySource(row.node_id, partTitle, lesson?.content, partIndex);
}

/**
 * Ask the verifier about one question again and write the verdict back
 * (questionTrust.js `applyVerdict`): confirmed counts from now on, disputed is
 * deleted, no verdict grows the wait.
 */
async function reverifyOne(f, entry, signal) {
    const { unverified: _stamp, ...stored } = entry.question || {};
    // A paper exercise is audited as it was when written: its reference
    // solution as the model answer to its brief.
    const practice = entry.kind === 'practice';
    // What the first check read: a paper exercise was written from the
    // topic's material and its written lesson parts (`questionSource`), a
    // feed question from its own part and the parts before it
    // (`feedQuestionSource`).
    // A bank written from the lessons is re-checked against them as well, and
    // is then not sent the lesson a second time inside the material (vetQuiz).
    const taught = entry.where === 'bank' ? bankLessons(entry.quizId) : '';
    const source = entry.where === 'feed' && !practice ? feedQuestionSource(entry.feedItemId) : questionSource(entry.nodeId ?? f.nodeId, { lessons: !taught });
    const verdict = await verifyQuestion(f.title, practice ? paperAuditQuestion(stored) : stored, { signal, source, taught, locale: getNodeLanguage(entry.nodeId ?? f.nodeId)?.code });
    const outcome = applyVerdict(entry, verdict);
    console.log(`[FeedGen] Re-verified a ${practice ? 'paper exercise' : `${entry.where} question`} on "${f.title}": ${outcome}${verdict.available ? '' : ` (${verdict.reason})`}`);
    // A bank from the lessons written while the verifier was away takes over
    // from the older banks once enough of it is confirmed.
    if (taught && outcome === 'confirmed') retireOutlineBanks(entry.nodeId ?? f.nodeId);
    return outcome;
}

/**
 * A stored lesson on this topic not yet through today's checks, as `{ type:
 * 'recheck', row, meta, drills, facts }`, or null.
 *
 * `feed_items` is a cache, so a new gate reaches nothing already written. Two
 * checks apply: the cold check of a drill's keys (`drills`: any row with a
 * drill) and the fact audit (`facts`: unread rows only, since a read part
 * cannot be un-read). A row whose last try got no verdict waits (`recheckNext`)
 * rather than asking every burst.
 *
 * Exported for `tools/drill-gates.mjs`.
 */
export function pendingLessonCheck(nodeId, { now = Date.now() } = {}) {
    const rows = db.prepare(`
        SELECT id, seq, status, content, meta FROM feed_items
        WHERE node_id = ? AND kind = 'lesson' AND status IN ('ready', 'consumed') AND ${NOT_REPORTED()}
        ORDER BY seq
    `).all(nodeId);
    for (const row of rows) {
        const meta = parseJsonText(row.meta) || {};
        const due = Date.parse(meta.recheckNext || '');
        if (Number.isFinite(due) && due > now) continue;
        // A row the key check alone cleared (`true`) is read again only if a
        // drill has a question that check never held its prompts against.
        const fenced = findDrills(row.content);
        const drills = fenced.length > 0 && (!meta.drillsChecked
            || (meta.drillsChecked !== DRILL_CHECK_GENERATION && fenced.some(d => parseDrillBody(d.body)?.promptLabel)));
        const facts = row.status === 'ready' && !meta.factChecked;
        if (drills || facts) return { type: 'recheck', row, meta, drills, facts };
    }
    return null;
}

/**
 * Put one stored lesson through the checks it predates.
 *
 * Disputed drill items come out in place, as they would have at write time.
 * A part the fact audit calls broken is DELETED, with its question if that is
 * unread too, and `nextMissing` writes it again through the whole pipeline on
 * a later step — the same thing `tools/feed-regen.mjs` does by hand, and the
 * only fix that does not serve a statement the auditor believes is false. A
 * card already on screen when its row goes is harmless: answering it consumes
 * nothing (`consumeFeedItem` reads a missing row as a duplicate).
 *
 * Every write is compare-and-set on the content read, because a visual repair
 * (`PUT /api/feed/items/:id`) may have rewritten the row in between; a lost
 * race writes nothing and the row is simply checked again next time.
 */
async function recheckLesson(f, { row, meta, drills, facts }, signal) {
    let content = row.content;
    const patch = {};
    let noVerdict = false;
    const partIndex = Number.isInteger(meta.partIndex) ? meta.partIndex : Math.ceil(row.seq / 2);
    const planRow = db.prepare(`SELECT content FROM feed_items WHERE node_id = ? AND kind = 'plan' LIMIT 1`).get(f.nodeId);
    const parts = (parseJsonText(planRow?.content)?.parts || []).map(normalizePart).filter(Boolean);
    const priorParts = collectPriorParts(f.nodeId, parts, partIndex);
    const part = parts[partIndex - 1];
    // The checks read what the part was written from, built again now: passages
    // are found again, an edited Overview is read as it is. Linked pages are
    // not reopened.
    const checks = drills || facts
        ? lessonChecksSource(f.nodeId, await lessonSourcesFor(f.nodeId, { topicTitle: f.title, partTitle: meta.partTitle || part?.title, partFocus: part?.focus, links: false }), priorParts)
        : null;
    if (drills) {
        const v = await vetLessonDrills(content, f.title, { signal, ...checks.drills });
        content = v.markdown;
        for (const r of v.removed) {
            console.warn(`[FeedGen] Re-check of "${f.title}": removed ${r.prompt ? `"${r.prompt}" → "${r.key}"` : r.label ? `the question "${r.label}"` : 'a drill'} (${r.reason})`);
        }
        if (v.removed.length) patch.drillItemsRemoved = [...(meta.drillItemsRemoved || []), ...v.removed];
        if (v.unchecked.length) noVerdict = true;
        else patch.drillsChecked = DRILL_CHECK_GENERATION;
    }
    if (facts) {
        const audit = await auditLesson(f.title, meta.partTitle || part?.title || f.title, teachingText(content), { priorParts, signal, ...checks.audit });
        if (audit.available === false) {
            noVerdict = true;
        } else if (audit.ok) {
            patch.factChecked = true;
        } else {
            const gone = db.transaction(() => {
                const n = db.prepare(`DELETE FROM feed_items WHERE id = ? AND status = 'ready' AND content = ?`).run(row.id, row.content).changes;
                if (n) db.prepare(`DELETE FROM feed_items WHERE node_id = ? AND kind = 'question' AND seq = ? AND status = 'ready'`).run(f.nodeId, row.seq + 1);
                return n;
            })();
            if (gone) {
                console.warn(`[FeedGen] Re-check of "${f.title}" part ${partIndex}: the audit found "${audit.quote || audit.reason}" (${audit.reason}) — the part will be written again`);
            }
            return;
        }
    }
    if (noVerdict) {
        const tries = (Number(meta.recheckTries) || 0) + 1;
        patch.recheckTries = tries;
        patch.recheckNext = new Date(Date.now() + reverifyWait(tries)).toISOString();
    }
    const next = { ...meta, ...patch };
    if (!noVerdict) { delete next.recheckTries; delete next.recheckNext; }
    db.prepare(`UPDATE feed_items SET content = ?, meta = ? WHERE id = ? AND content = ?`)
        .run(content, JSON.stringify(next), row.id, row.content);
}

/**
 * Put every stored lesson of one topic through the re-check now (maintenance and
 * `tools/content-check-gates.mjs`). Bounded; a row with no verdict is left
 * waiting.
 */
export async function recheckStoredLessons(nodeId, { signal } = {}) {
    const node = db.prepare('SELECT id, title FROM live_nodes nodes WHERE id = ?').get(nodeId);
    if (!node) throw new Error(`No such node: ${nodeId}`);
    let steps = 0;
    for (let m = pendingLessonCheck(nodeId); m && steps < 50; m = pendingLessonCheck(nodeId), steps++) {
        await recheckLesson({ nodeId: node.id, title: node.title }, m, signal);
    }
    return steps;
}

const TRANSIENT_STATUSES = new Set([502, 503, 504]);
const TRANSIENT_WORDS = /timeout|timed out|fetch failed|econnreset|econnrefused|epipe|socket|network|overloaded|rate.?limit/;
// A best-effort read: a status word just before the number, or its reason
// phrase just after. A bare 502 is as often a token count or a version.
const STATUS_IN_TEXT = new RegExp(
    String.raw`\b(?:status|code|error|http(?:\/\d(?:\.\d)?)?|returned|answered|responded)\b\W{0,3}50[234](?!\d|\.\d)`
    + String.raw`|(?<![\d.:])50[234]\W{0,3}(?:bad gateway|service (?:temporarily )?unavailable|gateway time-?out)`);

/**
 * Is this failure worth trying again? A transport timeout or dropped socket says
 * nothing about the request, whereas a bad prompt, missing model or disabled AI
 * fails identically forever. A cancel is never retried: `signal.aborted` is the
 * only reliable test.
 *
 * A status is read from the status, never the text: the message names the
 * endpoint, and a port holding "503" would look busy, so addresses are cut
 * first. Only an error with no status (raised mid-stream) is read for a
 * 502/503/504 in its text (`STATUS_IN_TEXT`).
 */
export function isTransient(err, signal) {
    if (signal?.aborted || err?.final === true) return false;
    const msg = String(err?.message || '').toLowerCase().replace(/[a-z][a-z0-9+.-]*:\/\/\S*/g, ' ');
    const status = httpStatusOf(err);
    if (TRANSIENT_STATUSES.has(status)) return true;
    if (Number.isNaN(status) && STATUS_IN_TEXT.test(msg)) return true;
    return TRANSIENT_WORDS.test(msg);
}

/**
 * Run one generation step, retrying once on a transient failure. A step is
 * all-or-nothing (nothing is written to feed_items until it succeeds), so a
 * retry is safe and a dropped request does not discard the calls the topic
 * already paid for.
 */
async function generateStep(target, missing, signal) {
    // Read once for both tries: the retry reuses what was read for the first
    // (its parts, its lesson), so a scope changed in between drops it too.
    const scope = scopeOf(target.nodeId);
    try {
        await generateOne(target, missing, signal, scope);
    } catch (err) {
        // A drawing has retried already, inside drawAhead: there a card that
        // looks during the wait joins the second try instead of missing it.
        if (missing.type === 'visual' || !isTransient(err, signal)) throw err;
        console.warn(`[FeedGen] Transient failure on "${target.title}" (${missing.type}), retrying once: ${err.message}`);
        await new Promise(r => setTimeout(r, RETRY_DELAY_MS));
        if (signal?.aborted) throw err;
        await generateOne(target, missing, signal, scope);
    }
}

// The app's own background work nobody waits on: the writer itself, and the
// photo search (topicPhotos.js), whose lessons wait for its photos
// (awaitTopicPhotos).
const BACKGROUND_KINDS = ['feed', 'find_photos'];
/** Any task running or queued that is not background work? Then the model belongs to the user. */
const interactiveWorkActive = () => tasks.interactiveActive(BACKGROUND_KINDS);

// The task kinds that write a course (server/routes/createProject.js,
// server/shortCourses.js). A creation is minutes to an hour of calls with
// nobody waiting on any one of them, so it does not hold back a lesson a
// learner IS waiting on: the topic they opened, or the first topics of the
// course being written (`askFirstLessons`). Everything else the writer would
// do (the look-ahead, checks, cards) still waits for it.
const CREATION_KINDS = ['create_project', 'short_course'];
/** Any task running or queued that is neither background work nor a course creation? */
const nonCreationWorkActive = () => tasks.interactiveActive([...BACKGROUND_KINDS, ...CREATION_KINDS]);
// The `nextMissing` steps that teach the topic, in the order its page shows
// them: written beside a creation for a topic a learner waits on.
const TEACHING_STEPS = new Set(['plan', 'lesson', 'question', 'bank-map']);

// How many of a new course's topics are taught while it is still being
// written: the first, and the one after it, so a learner who finishes the
// first is not left waiting at the second.
export const FIRST_LESSON_TOPICS = 2;

/**
 * Ask for the lessons of the topics this course's Study opens on
 * (`getFocusNodes` for the project) while the rest is being written. Returns
 * the ids asked for, none if there is no topic or none is taught.
 */
export function askFirstLessons(projectId, count = FIRST_LESSON_TOPICS) {
    try {
        if (!Number.isInteger(projectId) || projectId <= 0 || !aiConfigured()) return [];
        const { focus } = getFocusNodes({ projectId, maxTotal: count });
        const ids = focus.filter(f => f.teachable).map(f => f.nodeId);
        for (const id of ids) requestNode(id);
        return ids;
    } catch (err) {
        console.warn('[FeedGen] could not ask for a new course\'s first lessons:', err?.message);
        return [];
    }
}

/**
 * The topic this course's Study opens on, and whether a lesson of it is written
 * (any lesson row, as in `lessonWriteState`): the creation screen offers Start
 * Studying once it is. `{ nodeId: null, written: false }` while the course has
 * no topic.
 */
export function firstLessonState(projectId) {
    const first = getFocusNodes({ projectId, maxTotal: 1 }).focus[0];
    if (!first) return { nodeId: null, written: false };
    const written = !!first.teachable
        && !!db.prepare(`SELECT 1 FROM feed_items WHERE node_id = ? AND kind = 'lesson' LIMIT 1`).get(first.nodeId);
    return { nodeId: first.nodeId, written };
}

function readyLessonCount(focusIds) {
    if (!focusIds.length) return 0;
    return db.prepare(`
        SELECT COUNT(*) AS c FROM feed_items
        WHERE status = 'ready' AND kind = 'lesson'
          AND node_id IN (${focusIds.map(() => '?').join(',')})
    `).get(...focusIds).c;
}

/** How many lesson parts this node's outline calls for, or null if unplanned. */
function plannedPartCount(nodeId) {
    const plan = db.prepare(
        `SELECT content FROM feed_items WHERE node_id = ? AND kind = 'plan' LIMIT 1`,
    ).get(nodeId);
    if (!plan) return null;
    const parts = parseJsonText(plan.content)?.parts;
    return Array.isArray(parts) ? parts.map(normalizePart).filter(Boolean).length : null;
}

/**
 * Where the burst stands: lessons written vs. lessons this focus set needs. The
 * denominator is the sum of the focus nodes' planned parts, capped at the
 * buffer target, so a progress percentage means something.
 */
function bufferStatus(focusIds) {
    if (!focusIds.length) return { ready: 0, total: 0, full: true };
    const ready = readyLessonCount(focusIds);
    let planned = 0;
    for (const id of focusIds) planned += plannedPartCount(id) ?? ASSUMED_PARTS;
    const total = Math.max(1, Math.min(LESSON_BUFFER_TARGET, planned));
    return { ready, total, full: ready >= total };
}

/**
 * Normalise one outline entry to { title, focus }. Accepts {title, focus} and a
 * bare string (legacy plans).
 */
function normalizePart(p) {
    if (typeof p === 'string') {
        const title = p.trim();
        return title ? { title, focus: '' } : null;
    }
    if (p && typeof p === 'object' && typeof p.title === 'string' && p.title.trim()) {
        return { title: p.title.trim(), focus: typeof p.focus === 'string' ? p.focus.trim() : '' };
    }
    return null;
}

/**
 * Text of the parts written before `curIndex`, so the next part continues instead
 * of re-teaching. Visual specs are stripped and a drill reads as its pairs
 * (specFences.js); real code blocks stay, since in a programming topic the code
 * is the taught thing. Each part gets an equal share of PRIOR_PARTS_TOTAL.
 * Returned in reading order [{ title, content }]. Exported for
 * tools/drill-reading-gates.mjs.
 */
export function collectPriorParts(nodeId, parts, curIndex) {
    // Every earlier part with taught text, from the one lesson reader
    // (`lessonReading`): a reported part is excluded, and a later part shown a
    // finished source list writes its own.
    const collected = lessonReading(nodeId, { before: curIndex })
        .map(part => ({ title: parts[part.partIndex - 1]?.title || part.title, content: part.text }));
    if (collected.length === 0) return [];
    const perPart = Math.max(1, Math.floor(PRIOR_PARTS_TOTAL / collected.length));
    return collected.map(({ title, content }) => ({
        title,
        content: content.length > perPart ? content.slice(0, perPart).trim() + ' …' : content,
    }));
}

/**
 * What the checks of one lesson part read beside it, as `{ audit, drills }`
 * options for `auditLesson` and `vetLessonDrills`: the topic's material, the
 * passages from the learner's files, and the course's language line. The drill
 * check also reads the earlier parts; the audit already reads them. The part
 * itself is not in it: its drills' keys are written there.
 */
export function lessonChecksSource(nodeId, grounding, priorParts = []) {
    const passages = passagesForReading(grounding?.passages || []);
    const language = languagePiece(nodeId).text;
    const lessons = priorParts.map(p => `PART: ${p.title}\n${p.content}`).join('\n\n');
    return {
        audit: { source: sourceFor(nodeId, { passages }).text, language },
        drills: { source: sourceFor(nodeId, { lessons, passages }).text, language, locale: getNodeLanguage(nodeId)?.code },
    };
}

/**
 * A lesson of this node holding a ```widget spec that has never been compiled:
 * the pre-build the feed exists to do.
 *
 * A widget render costs an LLM call, so it is compiled here in the background
 * before the card is served, and the client's cacheOnly probe renders it with no
 * call.
 *
 * A failed build is recorded on the lesson row (meta.widget.failed) so a
 * hopeless spec is tried once, but only when the model failed it: an endpoint
 * that was down or busy records nothing (see generateOne).
 */
function pendingWidget(nodeId) {
    const lessons = db.prepare(`
        SELECT id, content, meta FROM feed_items
        WHERE node_id = ? AND kind = 'lesson' AND status = 'ready'
        ORDER BY seq
    `).all(nodeId);

    for (const lesson of lessons) {
        const meta = parseJsonText(lesson.meta) || {};
        if (meta.widget?.failed) continue;
        const spec = extractWidgetSpecs(lesson.content)[0]; // one widget per topic
        if (!spec) continue;
        const specHash = specHashOf(spec);
        if (getCachedBuild(specHash)) continue; // already built (possibly by chat)
        return { lessonId: lesson.id, spec, specHash, meta };
    }
    return null;
}

// How many of a topic's next unread lessons count as "about to be read": their
// pictures are drawn before the next lesson is written (runBurst), the rest of
// the topic's later on.
const NEAR_VISUAL_LESSONS = 2;

/**
 * One `visual` step of the burst: draw a lesson's brief ahead (drawAhead.js).
 *
 * An unasked build, so it spends one of the hour's (`claimUnaskedBuild`); with
 * the hour spent, drawing ahead waits and every other step goes on. A drawing
 * the model got wrong is recorded and ends the step quietly. A failure for the
 * endpoint's sake (its retry included), a refused account, a rate limit or
 * anything else drawAhead throws records nothing and holds back no lesson:
 * drawing ahead waits, longer each time in a row. Only a transient failure
 * counts against the brief; after DRAW_AHEAD_TRIES_PER_BRIEF of them it is
 * passed over (`pendingVisual`). A stopped feed's error is thrown on.
 */
export async function drawAheadStep(f, missing, signal) {
    if (claimUnaskedBuild({ hash: missing.hash })) {
        pauseDrawingAhead(nextUnaskedBuildAt() - Date.now());
        console.warn(`[FeedGen] Drawing ahead waits: this hour's unasked builds are spent`);
        return;
    }
    let out;
    try {
        // Its one retry after a transient failure is drawAhead's own, so the
        // drawing stays joinable through the wait. Not after a rate limit or a
        // refused account, whatever its words: those are the account's, never
        // the brief's.
        out = await drawAhead({
            kind: missing.kind, brief: missing.brief, hash: missing.hash, signal,
            retry: { when: (err) => isTransient(err, signal) && !rateLimited(err) && !refusedTheAccount(err), delayMs: RETRY_DELAY_MS },
        });
    } catch (err) {
        if (signal?.aborted) throw err;
        const refused = refusedTheAccount(err);
        const limited = !refused && rateLimited(err);
        const transient = !refused && !limited && isTransient(err, signal);
        if (transient) countEndpointFailure(missing.hash);
        const wait = drawAheadPauseAfter(++drawAheadFailuresInARow);
        pauseDrawingAhead(wait);
        const why = refused ? 'the endpoint refused the account' : limited ? 'rate-limited, recorded against nothing' : transient ? 'failed twice for the endpoint' : 'failed, recorded against nothing';
        console.warn(`[FeedGen] Drawing ahead for "${f.title}" (${missing.kind}): ${why}, waits ${Math.round(wait / 60000)} min: ${err?.message}`);
        return;
    }
    if (out.failed) console.warn(`[FeedGen] Drawing ahead failed for "${f.title}" (${missing.kind}): ${out.error?.message}`);
    else if (!out.cancelled) drawAheadFailuresInARow = 0;
    if (!out.cancelled) endpointFailuresByBrief.delete(missing.hash);
}

// Drawing ahead stands aside (pendingVisual offers nothing) until this time:
// after a failure the endpoint caused, or while the hour's builds are spent.
const DRAW_AHEAD_PAUSE_MS = 5 * 60 * 1000;
const DRAW_AHEAD_PAUSE_MAX_MS = 60 * 60 * 1000;
let drawAheadPausedUntil = 0;
let drawAheadFailuresInARow = 0;
let drawAheadKick = null;
let resumeDrawingAhead = () => ensureBuffer();
/** How long drawing ahead waits after this many endpoint failures in a row: 5 minutes, doubling, at most an hour. */
export function drawAheadPauseAfter(failuresInARow) {
    return Math.min(DRAW_AHEAD_PAUSE_MAX_MS, DRAW_AHEAD_PAUSE_MS * 2 ** (Math.max(1, failuresInARow) - 1));
}
function pauseDrawingAhead(ms) {
    drawAheadPausedUntil = Math.max(drawAheadPausedUntil, Date.now() + Math.max(0, ms));
    keepAskedThroughTheWait();
    kickWhenDrawingResumes();
}
// The wait began or grew, or a lesson backoff moved its burst later: every
// request still running is kept through it (`keptThroughTheWait`). One that
// ran out before is not brought back.
function keepAskedThroughTheWait() {
    const now = Date.now();
    for (const [nodeId, expires] of requested) if (expires >= now) requested.set(nodeId, keptThroughTheWait(nodeId, expires));
}
/** A failed burst backs the lessons off `ms`: a drawing wait that ends inside it starts its burst after it, so the requests it holds last as long. */
function backOffLessons(ms) {
    backoffUntil = Date.now() + ms;
    keepAskedThroughTheWait();
}
// A burst with nothing else to do has ended by then: start one when the wait
// is over, so the drawings it held back are made without waiting for a reader.
// A wait that ends inside a lesson's backoff wakes again when that ends: a
// burst started in it returns at once, and the backoff's own wake comes only
// for a topic a reader asked for (kickWhenBackoffEnds).
function kickWhenDrawingResumes(at = drawAheadPausedUntil) {
    const wait = at - Date.now();
    if (drawAheadKick || wait <= 0) return;
    drawAheadKick = setTimeout(() => {
        drawAheadKick = null;
        const now = Date.now();
        if (now < drawAheadPausedUntil) kickWhenDrawingResumes();
        else if (now < backoffUntil) kickWhenDrawingResumes(backoffUntil);
        else resumeDrawingAhead();
    }, wait + 50);
    drawAheadKick.unref?.();
}

// A brief the endpoint failed this many times running is passed over until
// restart (a press still draws it): the briefs behind it would otherwise never
// be drawn. Nothing is recorded: the brief is fine.
const DRAW_AHEAD_TRIES_PER_BRIEF = 3;
const BRIEFS_REMEMBERED = 500;
const endpointFailuresByBrief = new Map(); // brief hash -> failures in a row, oldest first
function countEndpointFailure(hash) {
    const n = (endpointFailuresByBrief.get(hash) ?? 0) + 1;
    endpointFailuresByBrief.delete(hash);
    endpointFailuresByBrief.set(hash, n);
    while (endpointFailuresByBrief.size > BRIEFS_REMEMBERED) endpointFailuresByBrief.delete(endpointFailuresByBrief.keys().next().value);
}
const passedOver = (hash) => (endpointFailuresByBrief.get(hash) ?? 0) >= DRAW_AHEAD_TRIES_PER_BRIEF;

/** For the gates: drawing ahead as at start, no wait and no failures counted;
 *  `onResume` stands in for the burst the end of a wait starts. */
export function resetDrawAheadPauseForTest({ onResume = null } = {}) {
    drawAheadPausedUntil = 0;
    drawAheadFailuresInARow = 0;
    endpointFailuresByBrief.clear();
    if (drawAheadKick) clearTimeout(drawAheadKick);
    drawAheadKick = null;
    resumeDrawingAhead = onResume ?? (() => ensureBuffer());
}
/** For the gates: make drawing ahead wait `ms` more, as a failure does; returns when the wait ends. */
export function pauseDrawingAheadForTest(ms) {
    pauseDrawingAhead(ms);
    return drawAheadPausedUntil;
}
/**
 * Is a drawing of this topic's next lessons held back only by drawing ahead's
 * wait? Then the burst keeps the requested topic listed, or one outside the
 * focus window would never be looked at again.
 */
export function drawingWaitsFor(nodeId) {
    return Date.now() < drawAheadPausedUntil && pendingVisual(nodeId, { near: true, evenWhileWaiting: true }) !== null;
}

/** For the gates: end the wait now, keeping the failures counted. */
export function endDrawAheadWaitForTest() {
    drawAheadPausedUntil = 0;
    if (drawAheadKick) clearTimeout(drawAheadKick);
    drawAheadKick = null;
}
/** For the gates: back the lessons off `ms` from now, as a failed burst does (0 ends it); returns when it ends. */
export function backOffLessonsForTest(ms) {
    if (ms > 0) backOffLessons(ms);
    else backoffUntil = 0;
    return backoffUntil;
}
/** For the gates: a topic asked for as a reader asks (no `ms`), or expiring `ms` from now (negative: already expired), with no burst started. */
export function askForTopicForTest(nodeId, ms) {
    if (ms === undefined) askFor(nodeId);
    else requested.set(nodeId, Date.now() + ms);
}
/** For the gates: the burst's read of the asked topics; returns when this one's request now expires (null: dropped). */
export function topicAskedUntilForTest(nodeId) {
    requestedTargets();
    return requested.get(nodeId) ?? null;
}
/** For the gates: forget a topic asked for. */
export function forgetTopicForTest(nodeId) {
    requested.delete(nodeId);
    closedAsked.delete(nodeId);
}

/**
 * The next scene brief (```animation / ```p5) of an unread lesson that has not
 * been drawn, as a `visual` step (drawAhead.js). `near` looks only at the next
 * unread lessons.
 *
 * Only a lesson the fact audit has read: one it has not may be deleted and
 * rewritten, and its picture with it. Never a brief that is drawn, being drawn,
 * or one an unasked build may not start (`autoBuildVerdict`). Stricter on one
 * point: a brief that failed at all, under any model, is left to the reader's
 * press, since a backup's failure is recorded under its own name and the burst
 * would pick it again at once. Nothing while drawing ahead waits, and never a
 * brief the endpoint keeps failing (`drawAheadStep`). `evenWhileWaiting` answers
 * as if it were not waiting (`drawingWaitsFor`).
 */
export function pendingVisual(nodeId, { near = false, evenWhileWaiting = false } = {}) {
    if (!getFeedSettings().drawAhead) return null;
    if (!evenWhileWaiting && Date.now() < drawAheadPausedUntil) return null;
    for (const lesson of unreadLessons(nodeId, near)) {
        if (!parseJsonText(lesson.meta)?.factChecked) continue;
        for (const { kind, brief } of briefsIn(lesson.content)) {
            const hash = visualBriefHash(kind, brief);
            if (getCachedVisual(hash) || drawingAhead(hash) || tasks.findByDedupeKey(`visual:${hash}`)) continue;
            if (passedOver(hash) || buildFailure(hash) || !autoBuildVerdict({ kind, hash }).build) continue;
            return { type: 'visual', lessonId: lesson.id, kind, brief, hash };
        }
    }
    return null;
}

// Compiled once: the burst asks pendingVisual about every topic every pass.
const unreadLessonStmts = new Map();
function unreadLessons(nodeId, near) {
    const key = near ? 'near' : 'all';
    let stmt = unreadLessonStmts.get(key);
    if (!stmt) {
        stmt = db.prepare(`
            SELECT id, content, meta FROM feed_items
            WHERE node_id = ? AND kind = 'lesson' AND status = 'ready' AND ${NOT_REPORTED()}
            ORDER BY seq
            ${near ? `LIMIT ${NEAR_VISUAL_LESSONS}` : ''}
        `);
        unreadLessonStmts.set(key, stmt);
    }
    return stmt.all(nodeId);
}

function nodeHasWidget(nodeId) {
    const rows = db.prepare(`
        SELECT content FROM feed_items WHERE node_id = ? AND kind = 'lesson'
    `).all(nodeId);
    return rows.some(r => extractWidgetSpecs(r.content).length > 0);
}

/**
 * The most parts this topic's plan may have right now, and whether it is a
 * review: `{ cap, review }`. A head start (placement or transfer) makes it a
 * review of `reviewParts` parts (headStart.js); otherwise it is the learner's
 * `feed_max_parts`.
 */
function planShape(nodeId) {
    const maxParts = Math.min(MAX_PARTS, getFeedSettings().maxParts);
    const hs = headStartFor(nodeId);
    return hs
        ? { cap: reviewParts(hs.prior, maxParts), review: true, headStart: hs }
        : { cap: maxParts, review: false, headStart: null };
}

/**
 * Was this plan written for a head start the topic no longer has (or without
 * one it now has), and can it still be replaced?
 *
 * A head start can arrive after the plan, leave, or be contradicted by the
 * learner's answers. A plan whose review cap disagrees with the current one is
 * replaced, but only while nothing of the topic has been consumed: swapping
 * remaining parts for a different length would renumber what the learner read.
 * A check failed after part 1 is read leaves the review at its length; growing
 * it would need a planner pass that keeps read parts.
 */
export function planIsStale(nodeId, plan) {
    const have = parseJsonText(plan?.meta)?.headStart?.parts ?? null;
    const shape = planShape(nodeId);
    const want = shape.review ? shape.cap : null;
    if (have === want) return false;
    return !teachingStarted(nodeId);
}

/**
 * The next item missing from a node's teaching sequence, or null when complete.
 *
 * Exported for `tools/head-start-gates.mjs`: it decides what a head start does
 * to the order of a topic's writing.
 *
 * A part asked to be written again (new version, or a report with a rewrite
 * asked) is a lesson step with `replaces: { id, reportId? }`: the new text
 * takes the old one's slot once written (`replaceLessonPart`). `lessonsOnly` (a
 * finished topic) asks for the outline and parts only.
 */
export function nextMissing(nodeId, { lessonsOnly = false } = {}) {
    const plan = db.prepare(`SELECT * FROM feed_items WHERE node_id = ? AND kind = 'plan' LIMIT 1`).get(nodeId);
    if (!plan) return { type: 'plan' };
    // A finished topic's outline is never planned over: its parts are the
    // lesson the learner was taught, and a new version follows the same outline.
    if (!lessonsOnly && planIsStale(nodeId, plan)) return { type: 'plan', replace: true };
    const rawParts = parseJsonText(plan.content)?.parts;
    const parts = Array.isArray(rawParts) ? rawParts.map(normalizePart).filter(Boolean) : [];
    if (parts.length === 0) return null; // corrupt plan — leave to degraded serving
    const planMeta = parseJsonText(plan.meta) || {};
    const skippedQ = planMeta.skippedQ || [];
    const rows = db.prepare(`
        SELECT seq, id, node_id, kind, content, status, result, meta FROM feed_items WHERE node_id = ? AND kind IN ('lesson', 'question')
    `).all(nodeId);
    const bySeq = new Map(rows.map(r => [r.seq, r]));
    // A topic that already owns a bank (an imported course's questions or an
    // earlier practice set) is asked from that bank (feed.js), so a part it can
    // ask about gets no authored question.
    //
    // A bank says nothing about which part teaches what, so once part 1 exists
    // one `bank-map` call places every question at the earliest part that makes
    // it answerable (plan meta `bankParts`). After part i the feed asks only
    // what parts 1..i taught; the last part can ask the whole bank. An earlier
    // part no question belongs to gets its own, as does every earlier part when
    // the map failed. A part already read gets none.
    //
    // Two counts, on purpose: "is there a bank" counts every owned question (a
    // bank the verifier could not judge is still a bank; another would meet the
    // same verifier); "can the stream ask from it" counts only what a draw
    // hands out, never an unconfirmed question, so until then parts get their
    // own questions.
    const bankWritten = ownedQuestions(nodeId) >= MIN_GATE_QUESTIONS;
    const banked = ownedQuestions(nodeId, { provable: true }) >= MIN_GATE_QUESTIONS;
    // A review offers its mastery check first (the banner says "Prove it now"
    // above part 1), so its bank is written straight after part 1, not before:
    // until a lesson exists there is no chapter to press the button in. Then
    // the review is practised from the bank like any banked topic. Same switch
    // and one-failure record as the look-ahead.
    const checkFirst = !!planMeta.headStart && getFeedSettings().prepareCheck && !planMeta.skippedCheck;
    const perPart = new Array(parts.length + 1).fill(0);
    if (banked) {
        const partOf = bankPartLookup(planMeta, parts.length);
        for (const b of bankOf(nodeId)) if (b.question.unverified == null) perPart[partOf(b)]++;
    }
    for (let i = 1; i <= parts.length; i++) {
        const lesson = bySeq.get(i * 2 - 1);
        if (!lesson) return { type: 'lesson', i, parts, plan };
        // A part the learner reported as wrong is not taught text: no
        // question is written from it. A rewrite asked writes it again, and
        // so does a new version asked on a finished topic (`askNewVersion`
        // marks a reported part too).
        const reported = !!parseJsonText(lesson.result)?.reported;
        const reportId = reported ? rewriteAskedFor(lesson) : null;
        if (reportId != null) return { type: 'lesson', i, parts, plan, replaces: { id: lesson.id, reportId } };
        if (parseJsonText(lesson.meta)?.newVersionAsked) return { type: 'lesson', i, parts, plan, replaces: { id: lesson.id } };
        if (lessonsOnly) continue;
        if (checkFirst && !bankWritten) return { type: 'material', kind: 'mastery_check', plan };
        if (reported) continue;
        const read = lesson.status === 'consumed';
        const unasked = !bySeq.has(i * 2) && !skippedQ.includes(i);
        // The map is made only when it decides something: whether an unread
        // earlier part with no question needs one. A bank arriving after every
        // part has its question waits for the last part, unplaced.
        if (banked && i < parts.length && !read && unasked && !planMeta.bankParts) return { type: 'bank-map', parts, plan };
        const askedFromBank = banked && (i === parts.length || read || perPart[i] > 0);
        if (!askedFromBank && unasked) return { type: 'question', i, parts, plan, lesson };
    }
    if (lessonsOnly) return null;

    // Once taught, author one paper exercise: the "now do it by hand" step. Last
    // on purpose: an exercise needs the material behind it, and authoring early
    // may spend a call the learner never reaches. seq PRACTICE_SEQ sits past
    // every lesson/question pair.
    //
    // Action nodes are skipped: a thing to do is not a topic to prove on paper,
    // and the model would write an exercise about a website it has never seen.
    if (getFeedSettings().practice && !skippedPractice(plan) && !isActionNode(nodeTitle(nodeId)) && !db.prepare(
        `SELECT 1 FROM feed_items WHERE node_id = ? AND kind = 'practice' LIMIT 1`
    ).get(nodeId)) {
        return { type: 'practice', parts, plan };
    }
    return null;
}

function nodeTitle(nodeId) {
    try {
        return db.prepare('SELECT title FROM live_nodes nodes WHERE id = ?').get(nodeId)?.title || '';
    } catch {
        return '';
    }
}

/** A paper exercise this node's model could not author — attempted once, not forever. */
function skippedPractice(plan) {
    return parseJsonText(plan.meta)?.skippedPractice === true;
}

/**
 * `pendingMaterial`: study material the end of the topic needs, written while
 * the learner is still reading the beginning.
 *
 * The last card is the mastery check, and the gate would otherwise generate its
 * questions on open: a model call's wait, the common case. It is the last tier
 * of the burst: everything above is on screen, this is for a card not reached.
 * It runs only once `nextMissing` is null: the topic must be taught first.
 *
 * A failure is recorded on the plan (like `skippedPractice`), not retried
 * forever: the on-demand paths still work.
 *
 * Exported for `tools/material-lookahead-gates.mjs` alone.
 */
/**
 * Every non-ghost question the node owns, across every quiz row — the gate
 * reads them all, so "has a bank" is a question count, never a row count. A
 * node holding one 2-question quiz has a gate that can never fire.
 *
 * `provable` counts only what a draw may hand out: not a question a verifier
 * was asked about and could not confirm (server/questionTrust.js).
 */
function ownedQuestions(nodeId, { provable = false } = {}) {
    return db.prepare(`
        SELECT COALESCE(SUM((
            SELECT COUNT(*) FROM json_each(q.questions) je
            WHERE COALESCE(json_extract(je.value, '$.isGhost'), 0) = 0
            ${provable ? `AND json_extract(je.value, '$.unverified') IS NULL` : ''}
        )), 0) AS n
        FROM live_quizzes q WHERE q.node_id = ? AND json_valid(q.questions)
    `).get(nodeId).n;
}

export function pendingMaterial(nodeId) {
    const fs = getFeedSettings();
    if (!fs.prepareCheck && !fs.prepareCards) return null;
    const cards = pendingLessonCards(nodeId);
    if (cards) return cards;
    if (nextMissing(nodeId)) return null; // still being taught
    const plan = db.prepare(`SELECT id, meta FROM feed_items WHERE node_id = ? AND kind = 'plan' LIMIT 1`).get(nodeId);
    if (!plan) return null;
    const meta = parseJsonText(plan.meta) || {};

    if (fs.prepareCheck && !meta.skippedCheck && ownedQuestions(nodeId) < MIN_GATE_QUESTIONS) return { type: 'material', kind: 'mastery_check', plan };
    // A taught topic holding an unanswered bank written before its lessons gets
    // one from them (`checkWantsLessons`), once (`lessonCheck` records it).
    // Separate from `skippedCheck`.
    if (fs.prepareCheck && !meta.lessonCheck && checkWantsLessons(nodeId)) return { type: 'material', kind: 'mastery_check', plan };
    return null;
}

/**
 * The cards a topic's lesson makes (lessonCards.js), due once every planned
 * part is written: before the topic's questions, paper and bank, because they
 * are served before its checkpoint. Once per topic. A failure waits and is
 * asked again (`lessonCardsFailed`); only a run of them stops it.
 */
export function pendingLessonCards(nodeId) {
    if (!getFeedSettings().prepareCards) return null;
    const plan = db.prepare(`SELECT id, content, meta FROM feed_items WHERE node_id = ? AND kind = 'plan' LIMIT 1`).get(nodeId);
    if (!plan || planIsStale(nodeId, plan)) return null;
    if (!lessonCardsDue(parseJsonText(plan.meta))) return null;
    if (!lessonPartsWritten(nodeId, plan.content)) return null;
    return { type: 'material', kind: 'flashcards', plan };
}

/**
 * Clamp a lesson to the DB cap without cutting a fenced block in half: a sliced
 * ```animation renders half-drawn with no error, and nothing but the learner
 * catches it. If the cut lands inside an open fence, drop that whole block.
 */
function clampLesson(md) {
    const text = String(md || '');
    if (text.length <= LESSON_MAX_CHARS) return text;

    const cut = text.slice(0, LESSON_MAX_CHARS);
    const fenceLines = cut.match(/^```/gm) || [];
    if (fenceLines.length % 2 === 0) return cut.trimEnd(); // every fence closed

    let lastFence = -1;
    for (const m of cut.matchAll(/^```/gm)) lastFence = m.index;
    return cut.slice(0, lastFence).trimEnd();
}

/**
 * Store a topic's lesson plan. With `replace`, the superseded plan goes first,
 * with every lesson and question written from it and the lesson cards no review
 * has met, in one transaction and only if the topic is still unstarted: a
 * learner who began the old sequence keeps it. Practice and the bank are left
 * alone. Returns whether the plan was written.
 *
 * Exported for `tools/head-start-gates.mjs`.
 */
export function writePlan(nodeId, parts, meta, { replace = false } = {}) {
    return db.transaction(() => {
        if (replace) {
            if (teachingStarted(nodeId)) return false;
            db.prepare(`DELETE FROM feed_items WHERE node_id = ? AND kind IN ('plan', 'lesson', 'question')`).run(nodeId);
            withdrawUnseenLessonCards(nodeId);
        }
        db.prepare(`
            INSERT INTO feed_items (node_id, kind, seq, content, meta, status)
            VALUES (?, 'plan', 0, ?, ?, 'internal')
        `).run(nodeId, JSON.stringify({ parts }), JSON.stringify(meta));
        return true;
    })();
}

/** What a topic's lessons are written from: its title and what it covers. */
function scopeOf(nodeId) {
    const row = db.prepare('SELECT title, description FROM live_nodes nodes WHERE id = ?').get(nodeId);
    return row ? `${row.title}
${row.description ?? ''}` : null;
}

/**
 * Before a part of a topic learned by sight is written, give each of its
 * photos the part that shows it (plan meta `photoParts.map`, photo uuid →
 * part), so the writer of each part is offered its own (topicPhotos.js
 * `photosForPart`). Offered every photo, part 1 placed them all and the
 * parts after it had none.
 *
 * One call reads the parts' focus and what each photo shows, made when the
 * first part is written; a photo found after that is placed when the next
 * part is, among the parts still to be written (`photoPartsTodo`). With one
 * part left, or a lesson of one part, no call is needed. No usable answer in
 * two tries (a failed call or one that places no photo) spreads them over
 * those parts in their order (`spread`), never all on one. Kept on the plan:
 * a part written again keeps its photos, and a new plan places them anew.
 */
async function givePhotosParts(f, missing, photos, signal) {
    const n = missing.parts.length;
    if (!Array.isArray(photos) || !photos.length || n < 2 || !missing.plan?.id) return;
    const { pinned, todo, open, shownIn } = photoPartsTodo(f.nodeId, photos, missing.i, n);
    if (!todo.length && !Object.keys(pinned).length) return;
    let placed = null;
    let spread = false;
    const answered = {};
    if (todo.length && open.length === 1) placed = Object.fromEntries(todo.map(p => [p.uuid, open[0]]));
    else if (todo.length) {
        const { system, user } = AI_PROMPTS.feed_photo_parts(f.title, missing.parts, todo, { open, shownIn });
        for (let attempt = 0; attempt < 2 && !placed; attempt++) {
            let resp;
            try {
                resp = await generateResponse(user, system, [], { temperature: 0.2, signal, operation: 'authoring', answered, callId: 'feed.photo_parts' });
            } catch (err) {
                // A final refusal is no answer about the photos: it ends the burst, unrecorded.
                if (signal?.aborted || err?.final === true || isTransient(err, signal)) throw err; // retried by generateStep
                continue; // any other failure: the second attempt is still asked
            }
            const got = parseObjectResponse(resp)?.parts;
            const nums = Array.isArray(got) ? got.map(Number) : [];
            if (nums.length === todo.length && nums.every(p => open.includes(p))) placed = Object.fromEntries(todo.map((p, k) => [p.uuid, nums[k]]));
        }
        if (!placed) {
            placed = spreadPhotos(todo, open);
            spread = true;
            console.warn(`[FeedGen] Photos of "${f.title}" not placed by part (no usable answer); spread over parts ${open.join(', ')} in order`);
        }
    }
    // Merged into the plan as it is now: a photo placed meanwhile keeps its
    // part, and a plan replaced meanwhile is not written to.
    db.transaction(() => {
        const row = db.prepare(`SELECT meta FROM feed_items WHERE id = ? AND kind = 'plan'`).get(missing.plan.id);
        if (!row) return;
        const meta = parseJsonText(row.meta) || {};
        const was = meta.photoParts && typeof meta.photoParts === 'object' ? { ...meta.photoParts } : {};
        // `spread` says how the last photos placed were placed: placed by part, it goes.
        if (placed && !spread) delete was.spread;
        meta.photoParts = {
            ...was,
            map: { ...pinned, ...placed, ...(was.map || {}) },
            ...(placed && !spread && answered.model ? aiProvenanceFields({ job: 'courses', answered }) : {}),
            ...(spread ? { spread: true } : {}),
        };
        db.prepare('UPDATE feed_items SET meta = ? WHERE id = ?').run(JSON.stringify(meta), missing.plan.id);
    })();
}

/**
 * Author one question and take it through the gates every generated question
 * passes: its shape, the citations, the cold solve, how much it measures.
 * `plan` lists `[format, attempts]` in order; `prompt(format, fault)` builds
 * each ask. Returns `{ question, check, weaknesses, veto }`, `question` null
 * when nothing sound was written (`veto` says why).
 *
 * `refuse(candidate)` is one more plain check before the verifier is paid for
 * and `confirm(candidate)` one more model check after it. `strict` is for a
 * question nobody waits on: a weak one is dropped, and with no verdict to be
 * had the return is `{ question: null, undecided: reason, away }` at once, `away`
 * when the model could not be reached.
 */
async function authorQuestion({ nodeId, title, label, plan, prompt, callId, manifest, source, signal, refuse = null, confirm = null, strict = false }) {
    let question = null;
    let veto = null;
    let fault = null;
    // Best candidate that is CORRECT but measures less than it should. A weak
    // question is retried, but never discarded in favour of nothing: a skipped
    // question gives BKT no signal at all, which is worse than a signal that is
    // easier than advertised. Only a question that would MISLEAD is dropped.
    let fallback = null;
    let questionCheck = null; // the verifier's verdict on whichever question is served
    for (const [type, attempts] of plan) {
        if (question || fallback) break;
        if (type !== plan[0][0]) {
            // A fault about an ordering or a program says nothing to a
            // multiple-choice rewrite.
            fault = null;
            console.warn(`[FeedGen] ${label}: no sound ${plan[0][0]} question in ${plan[0][1]} attempts, falling back to multiple choice`);
        }
    for (let attempt = 0; attempt < attempts && !question; attempt++) {
        const { system, user } = prompt(type, fault);
        const resp = await generateResponse(user, system, [], { temperature: 0.4, signal, operation: 'questions', callId, manifest });
        const candidate = normalizeModelQuestion(parseQuestionReply(resp));
        if (!candidate) {
            fault = 'the previous attempt did not produce a valid JSON object in the required shape';
            continue;
        }

        // Cheap deterministic checks first: a malformed candidate must not cost
        // a verifier call, and the verifier cannot see these (it is asked the
        // answer, not whether options are distinct).
        const defects = [...questionDefects(candidate, nodeId), ...citationFaults(candidate)];
        if (defects.length) {
            veto = defects[0];
            fault = defects.join('; ');
            console.warn(`[FeedGen] Malformed question for ${label}: ${fault}`);
            continue;
        }
        const refused = refuse?.(candidate);
        if (refused) {
            veto = refused;
            fault = refused;
            continue;
        }

        // An independent pass answers it cold: the only gate that catches a
        // confidently wrong answer key, which no prompting reliably prevents. It
        // also reports how many options could be discarded without knowing the
        // subject.
        const locale = getNodeLanguage(nodeId)?.code;
        let check = await verifyQuestion(title, candidate, { signal, source, locale });
        // No verdict is not a pass. One more ask; after that the question is
        // served stamped unverified on its content (questionTrust.js):
        // practice, never proof, until the re-verification tier confirms it.
        // Re-authoring would only give another question the same verifier
        // cannot answer.
        if (check.available === false) check = await verifyQuestion(title, candidate, { signal, source, locale });
        if (strict && check.available === false) return { question: null, undecided: check.reason, away: check.away === true };
        if (!check.ok) {
            veto = check.reason;
            fault = check.reason;
            console.warn(`[FeedGen] Rejected question for ${label}: ${check.reason}`);
            continue;
        }

        // Correct, but is it discriminating? A key that just repeats a number
        // from the stem, or a set with two free eliminations, is scored by BKT
        // at a 0.25 guess floor it does not actually have.
        const weaknesses = questionWeaknesses(candidate);
        if (check.eliminable != null && check.eliminable > MAX_ELIMINABLE_OPTIONS) {
            weaknesses.push(`${check.eliminable} of the options can be ruled out without knowing the subject, so the real guess rate is far above what a four-option question should have`);
        }
        if (!weaknesses.length) {
            const agreed = confirm ? await confirm(candidate) : { ok: true };
            if (agreed.available === false) return { question: null, undecided: agreed.reason, away: agreed.away === true };
            if (agreed.ok) { question = candidate; questionCheck = check; break; }
            veto = agreed.reason;
            fault = agreed.reason;
            console.warn(`[FeedGen] Rejected question for ${label}: ${agreed.reason}`);
            continue;
        }

        if (strict) veto = weaknesses[0];
        else if (!fallback) fallback = { candidate, weaknesses, check };
        fault = weaknesses.join('; ');
        console.warn(`[FeedGen] Weak question for ${label}, retrying: ${fault}`);
    }
    }

    // Nothing sound was authored, but something correct-if-weak was: serve it
    // with the weakness recorded rather than leaving the part unchecked.
    let servedWeaknesses = null;
    if (!question && fallback) {
        question = fallback.candidate;
        questionCheck = fallback.check;
        servedWeaknesses = fallback.weaknesses;
        console.warn(`[FeedGen] Serving a weak question for ${label}: ${fallback.weaknesses.join('; ')}`);
    }
    return { question, check: questionCheck, weaknesses: servedWeaknesses, veto };
}

/** Formats another question on the same point cannot be asked in: a coin flip, or the same pieces to order again. */
const REASKED_AS_CHOICE = new Set(['true_false', 'sequence', 'assemble']);
/** Tries with no verdict from the checker or the judge before a miss is left alone. */
const REASK_TRIES = 3;

/**
 * Write a missed question again in other words (server/reask.js), once per
 * miss. Every gate of a first question, and two more: not the old words, nor
 * another question the topic already asks, and the same point (`samePoint`,
 * asked of the model). Nobody waits on it, so a weak or unchecked one is not
 * kept: the slot records that nothing good was written.
 *
 * Exported for `tools/missed-question-gates.mjs`.
 */
export async function writeReask(f, miss, signal, scopeMoved = () => false) {
    const missed = miss.question;
    const i = miss.partIndex;
    const part = i ? db.prepare(
        `SELECT content, meta FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND seq = ? AND ${NOT_REPORTED()}`,
    ).get(f.nodeId, i * 2 - 1) : null;
    const partTitle = parseJsonText(part?.meta)?.partTitle || '';
    const lessonText = part ? teachingText(part.content).slice(0, LESSON_CONTEXT_CHARS) : '';
    const { text: context, manifest } = nodeContext(f.nodeId, { call: 'feed.reask', lessons: part ? { before: i } : true });
    const lang = getNodeLanguage(f.nodeId);
    const type = REASKED_AS_CHOICE.has(missed.type) ? 'multiple_choice' : missed.type;
    const asked = [missed, ...bankOf(f.nodeId).map(b => b.question), ...db.prepare(
        "SELECT content FROM feed_items WHERE node_id = ? AND kind IN ('question', 'reask')",
    ).all(f.nodeId).map(r => parseJsonText(r.content)).filter(Boolean)];
    let written;
    try {
        written = await authorQuestion({
            nodeId: f.nodeId, title: f.title, label: `"${f.title}", a missed question again`,
            plan: type === 'multiple_choice' ? [[type, QUESTION_ATTEMPTS]] : [[type, QUESTION_ATTEMPTS], ['multiple_choice', 2]],
            prompt: (format, fault) => AI_PROMPTS.feed_question(f.title, partTitle, lessonText, format, {
                context,
                partIndex: i,
                lang,
                language: format === 'code' ? missed.language ?? codeLanguageIn(lessonText) : null,
                priorFault: fault,
                missed: { question: missed, answer: miss.response },
            }),
            callId: 'feed.reask', manifest, signal, strict: true,
            source: part ? feedVerifySource(f.nodeId, partTitle, part.content, i) : questionSource(f.nodeId),
            refuse: (candidate) => (REASKED_AS_CHOICE.has(candidate.type)
                ? `it is ${candidate.type}, which is not the type asked for`
                : asked.some(q => sameWords(q, candidate))
                ? 'it repeats, almost word for word, a question the learner has already been asked' : null),
            confirm: (candidate) => samePoint(missed, candidate, { signal }),
        });
    } catch (err) {
        // The burst backs off; the next one starts with other work. Not after a
        // yes taken back (modelPermission.js): it goes on when that is given again.
        if (err?.name !== 'AbortError' && err?.modelPermission !== true) holdReask(miss, reverifyWait);
        throw err;
    }
    if (scopeMoved()) return;
    const { question, check, veto, undecided, away } = written;
    if (undecided && holdReask(miss, reverifyWait, { undecided: !away }) < REASK_TRIES) {
        console.warn(`[FeedGen] "${f.title}": a missed question waits to be asked again (${undecided})`);
        return;
    }
    if (!question) console.warn(`[FeedGen] "${f.title}": a missed question is not asked again (${undecided || veto || 'unparseable'})`);
    storeReask(miss, question ? settleFormFlag(question, check) : null, question ? {
        ...(partTitle ? { partTitle } : {}),
        questionType: question.type,
        verified: true,
        ...aiProvenanceFields({ job: 'questions' }),
    } : { reason: undecided || veto || 'unparseable' });
}

async function generateOne(f, missing, signal, scope = scopeOf(f.nodeId)) {
    // A scope change while the step writes (outlineEdits.js) makes its output
    // stale: store nothing, the next step writes anew.
    const scopeMoved = () => {
        // A topic deleted meanwhile has no scope: nothing is written for it.
        if (scope != null && scopeOf(f.nodeId) === scope) return false;
        console.warn(`[FeedGen] Dropped a ${missing.type} for "${f.title}": its topic changed while it was written`);
        return true;
    };
    // A second verdict on a question already written: no teaching context.
    if (missing.type === 'verify') {
        await reverifyOne(f, missing.entry, signal);
        return;
    }
    if (missing.type === 'reask') {
        await writeReask(f, missing.miss, signal, scopeMoved);
        return;
    }
    // Other questions for a check about to be taken again.
    if (missing.type === 'retake') {
        try {
            const { count } = await generateMaterial(f.nodeId, 'mastery_check', { questionCount: MATERIAL_QUESTIONS, retake: true, signal });
            retakes.delete(f.nodeId);
            retakeFaults.delete(f.nodeId);
            if (needsFreshCheck(f.nodeId)) restRetake(f.nodeId);
            console.log(`[FeedGen] Wrote ${count} new questions for the next check of "${f.title}"`);
        } catch (err) {
            // Kept only for a passing fault: the burst backs off and asks again.
            if (!signal?.aborted) {
                const faults = (retakeFaults.get(f.nodeId) ?? 0) + 1;
                retakeFaults.set(f.nodeId, faults);
                if (!isTransient(err, signal) || faults >= RETAKE_TRIES) restRetake(f.nodeId);
            }
            if (signal?.aborted || err?.final === true || isTransient(err, signal)) throw err;
            console.warn(`[FeedGen] No new questions for the next check of "${f.title}": ${err.message}`);
        }
        return;
    }
    // A stored lesson due the current checks.
    if (missing.type === 'recheck') {
        await recheckLesson(f, missing, signal);
        return;
    }
    // Drawing a written lesson's scene brief: no teaching context either.
    if (missing.type === 'visual') return drawAheadStep(f, missing, signal);
    if (missing.type === 'widget') {
        const { lessonId, spec, specHash, meta } = missing;
        try {
            await compileWidget({ spec, specHash, signal });
        } catch (err) {
            // An unreachable, crashed, busy or aborted endpoint says nothing
            // about the spec: write nothing, the next burst retries. A final
            // refusal (aiJobs.js fallsOver) stays unrecorded but ends the burst
            // so it backs off; otherwise the next burst would pick this widget
            // again at once.
            if (err?.final === true) throw err;
            if (isUnavailable(err)) {
                console.warn(`[FeedGen] Widget pre-build deferred for "${f.title}" (model unavailable): ${err.message}`);
                return;
            }
            // A spec the builder can't compile is recorded and never retried;
            // the card offers a Build widget button. Never fatal to the burst.
            meta.widget = { failed: true, error: String(err.message || err).slice(0, 200) };
            db.prepare('UPDATE feed_items SET meta = ? WHERE id = ?').run(JSON.stringify(meta), lessonId);
            // …and in the shared record the card's offer reads, so it can say
            // the last build failed and why.
            recordBuildFailure({ hash: specHash, kind: 'widget', error: err });
            console.warn(`[FeedGen] Widget pre-build failed for "${f.title}": ${err.message}`);
        }
        return;
    }

    // The project's declared study language, resolved once; null = unset (the
    // prompt follows the material).
    const lang = getNodeLanguage(f.nodeId);

    if (missing.type === 'plan') {
        // Outline stays pinned to this node (no completedTopics) but gets the
        // neighbouring topic titles: scope, not prior knowledge.
        const { text: context, manifest } = nodeContext(f.nodeId, { call: 'feed.outline' });
        const actionNode = isActionNode(f.title);
        // A head-start topic is planned as a review (headStart.js): lower
        // ceiling, planner told why; the cap is enforced as well as requested.
        const shape = planShape(f.nodeId);
        const { system, user } = AI_PROMPTS.feed_outline(f.title, context, {
            siblings: siblingTitles(f.nodeId),
            actionNode,
            lang,
            reviewParts: shape.review ? shape.cap : null,
        });
        let parts = null;
        for (let attempt = 0; attempt < 2 && !parts; attempt++) {
            const resp = await generateResponse(user, system, [], { temperature: 0.4, signal, job: 'courses', callId: 'feed.outline', manifest });
            const parsed = parseObjectResponse(resp);
            const candidate = Array.isArray(parsed?.parts)
                ? parsed.parts.map(normalizePart).filter(Boolean).slice(0, shape.cap)
                : [];
            if (candidate.length >= MIN_PARTS) parts = candidate;
        }
        // No title in the message: it becomes the task's error, and the
        // activity log promises no topic titles.
        if (!parts) throw rejected(new Error('Outline generation failed: two attempts returned no usable lesson plan'), 'unusableReply');
        // A task node is one part, enforced rather than requested: left alone
        // the model writes four segments of invented documentation. Truncating
        // is safe: part 1 is always "what to do".
        if (actionNode && parts.length > 1) {
            console.warn(`[FeedGen] "${f.title}" is a task node — trimming ${parts.length} planned parts to 1`);
            parts = parts.slice(0, 1);
        }
        // What the plan was sized for rides on it, so `planIsStale` can tell
        // when the head start it assumed has come, gone or changed strength.
        const meta = {
            ...aiProvenanceFields({ job: 'courses' }),
            ...(shape.review ? {
                headStart: {
                    parts: shape.cap,
                    prior: Math.round(shape.headStart.prior * 1000) / 1000,
                    source: shape.headStart.source,
                },
            } : {}),
        };
        if (scopeMoved()) return;
        if (writePlan(f.nodeId, parts, meta, { replace: !!missing.replace }) && missing.replace) {
            console.log(`[FeedGen] Re-planned "${f.title}" as ${shape.review ? `a review of ≤${shape.cap} parts` : 'a full sequence'} (its head start changed before it was started)`);
        }
        return;
    }

    if (missing.type === 'bank-map') {
        // Which part each bank question waits for (see nextMissing). Stems
        // and options only: what a question DEPENDS on is in its wording.
        const bank = bankOf(f.nodeId).filter(b => b.question.uuid);
        const stems = bank.map(({ question: q }) => {
            const opts = Array.isArray(q.options) && q.options.length ? ` [${q.options.join(' / ')}]` : '';
            return `${q.question || ''}${opts}`.replace(/\s+/g, ' ').slice(0, 400);
        });
        const n = missing.parts.length;
        let assigned = null;
        let failure = 'no questions with an identity';
        if (stems.length) {
            const { system, user } = AI_PROMPTS.feed_bank_parts(f.title, missing.parts, stems);
            for (let attempt = 0; attempt < 2 && !assigned; attempt++) {
                let resp;
                try {
                    resp = await generateResponse(user, system, [], { temperature: 0.2, signal, operation: 'authoring', callId: 'feed.bank_map' });
                } catch (err) {
                    // A final refusal is no verdict on the map: it ends the burst, unrecorded.
                    if (signal?.aborted || err?.final === true || isTransient(err, signal)) throw err; // retried by generateStep
                    failure = err.message;
                    break;
                }
                const got = parseObjectResponse(resp)?.parts;
                const nums = Array.isArray(got) ? got.map(Number) : [];
                if (nums.length === stems.length && nums.every(p => Number.isInteger(p) && p >= 1 && p <= n)) assigned = nums;
                else failure = `answer did not place ${stems.length} questions in parts 1–${n}`;
            }
        }
        // Re-read the plan's meta: the burst may have written to it since
        // nextMissing looked. A failed map is recorded and not retried — the
        // whole bank then waits for the last part, which is safe.
        const plan = db.prepare(`SELECT id, meta FROM feed_items WHERE id = ?`).get(missing.plan.id);
        if (!plan) return;
        // A bank withdrawn while the map was made (`retireOutlineBanks`) means
        // this map places questions no longer asked; the next burst maps the
        // bank that is.
        const live = db.prepare('SELECT 1 FROM live_quizzes quizzes WHERE id = ?');
        if ([...new Set(bank.map(b => b.quizId))].some(id => !live.get(id))) return;
        const meta = parseJsonText(plan.meta) || {};
        meta.bankParts = assigned
            ? { map: Object.fromEntries(bank.map((b, k) => [b.question.uuid, assigned[k]])), ...aiProvenanceFields({ job: 'courses' }) }
            : { failed: true };
        db.prepare(`UPDATE feed_items SET meta = ? WHERE id = ?`).run(JSON.stringify(meta), plan.id);
        if (assigned) {
            const counts = Array.from({ length: n }, (_, k) => assigned.filter(p => p === k + 1).length);
            console.log(`[FeedGen] Placed ${assigned.length} bank questions across ${n} parts: ${counts.join(' / ')}`);
        } else {
            console.warn(`[FeedGen] Bank questions not placed by part (${failure}); the bank waits for the last part`);
        }
        return;
    }

    if (missing.type === 'material' && missing.kind === 'flashcards') {
        // The lesson's cards: written once; a failure is asked again after a
        // wait (`lessonCardsFailed`) until a run of failures says it cannot be
        // carded.
        const record = (next) => {
            const row = db.prepare(`SELECT meta FROM feed_items WHERE id = ?`).get(missing.plan.id);
            if (row) db.prepare(`UPDATE feed_items SET meta = ? WHERE id = ?`).run(JSON.stringify(next(parseJsonText(row.meta) || {})), missing.plan.id);
        };
        try {
            const { count, noLesson } = await writeLessonCards(f.nodeId, { signal });
            if (noLesson) {
                // The lesson is being rewritten: its cards wait for it, no try used.
                record(meta => lessonCardsWait(meta));
                console.log(`[FeedGen] Cards from the lesson of "${f.title}" wait: no lesson text to write them from`);
                return;
            }
            record(meta => lessonCardsWritten(meta, count));
            console.log(`[FeedGen] Wrote ${count} cards from the lesson of "${f.title}"`);
        } catch (err) {
            if (signal?.aborted || err?.final === true) throw err;
            if (isTransient(err, signal)) {
                // Retried once by generateStep; a second failure leaves this
                // wait in place (a success overwrites it).
                record(meta => lessonCardsWait(meta));
                throw err;
            }
            let gaveUp = false;
            record(meta => {
                const next = lessonCardsFailed(meta);
                gaveUp = !!next.lessonCards.gaveUp;
                return next;
            });
            console.warn(gaveUp
                ? `[FeedGen] Cards from the lesson of "${f.title}" failed ${LESSON_CARD_TRIES} times in a row and are not asked for again (the topic's card panel still writes them): ${err.message}`
                : `[FeedGen] Cards from the lesson of "${f.title}" failed, asked again later: ${err.message}`);
        }
        return;
    }

    if (missing.type === 'material') {
        // A check written from the lessons is tried once per topic
        // (`pendingMaterial`): recorded however it ends, unless the burst ends
        // before the bank is saved.
        const fromLessons = missing.kind === 'mastery_check' && !!checkLessons(f.nodeId);
        const lastLessonBank = () => db.prepare("SELECT MAX(id) FROM live_quizzes quizzes WHERE node_id = ? AND origin = 'lesson'").pluck().get(f.nodeId) || 0;
        const banksBefore = fromLessons ? lastLessonBank() : 0;
        // Merged into the plan's meta as it is NOW: the model call may have
        // changed it meanwhile (`retireOutlineBanks` drops `bankParts`).
        const markPlan = (patch) => {
            const row = db.prepare(`SELECT meta FROM feed_items WHERE id = ?`).get(missing.plan.id);
            db.prepare(`UPDATE feed_items SET meta = ? WHERE id = ?`)
                .run(JSON.stringify({ ...(parseJsonText(row?.meta) || {}), ...patch }), missing.plan.id);
        };
        try {
            const { count } = await generateMaterial(f.nodeId, missing.kind, {
                questionCount: MATERIAL_QUESTIONS, signal,
            });
            console.log(`[FeedGen] Prepared ${count} questions ahead of "${f.title}"`);
            // A write that left the bank short (the vetting kept too few) would
            // be asked for again on every burst: count it as a skip too.
            const short = ownedQuestions(f.nodeId) < MIN_GATE_QUESTIONS;
            if (short || fromLessons) {
                markPlan({
                    ...(short ? { skippedCheck: true } : {}),
                    ...(fromLessons ? { lessonCheck: true } : {}),
                });
                if (short) console.warn(`[FeedGen] The check for "${f.title}" came out short; not asked for again`);
            }
        } catch (err) {
            // A final refusal is no verdict on the topic either: it ends the burst, unrecorded.
            if (signal?.aborted || err?.final === true || isTransient(err, signal)) {
                // Stopped while its questions were being checked: the bank is
                // saved, its unchecked questions wait for the background
                // re-check, and it is the topic's one try.
                if (fromLessons && lastLessonBank() > banksBefore) markPlan({ lessonCheck: true });
                throw err; // retried by generateStep
            }
            // The model could not write usable material. Record it and move on:
            // the mastery check and card panel still generate on demand, and a
            // topic failing every burst would spend the whole background budget.
            // A failed check from the lessons on a topic still holding a bank
            // closes only that ask: `skippedCheck` is for a topic left with none.
            const holdsBank = ownedQuestions(f.nodeId) >= MIN_GATE_QUESTIONS;
            markPlan({
                ...(holdsBank ? {} : { skippedCheck: true }),
                ...(fromLessons ? { lessonCheck: true } : {}),
            });
            console.warn(`[FeedGen] Skipped the check for "${f.title}": ${err.message}`);
        }
        return;
    }

    if (missing.type === 'practice') {
        // An exercise written again because the learner reported the last one
        // starts from what they said, as a reported lesson does.
        const priorFault = learnerFaultForSlot(f.nodeId, 'paper', PRACTICE_SEQ);
        const exercise = await generatePaperExercise(f.nodeId, f.title, { signal, priorFault });
        if (!exercise) {
            // Same contract as an ungradeable question: record the failure on the
            // plan and move on. No paper card is strictly better than one whose
            // rubric can't be marked.
            const meta = parseJsonText(missing.plan.meta) || {};
            meta.skippedPractice = true;
            db.prepare(`UPDATE feed_items SET meta = ? WHERE id = ?`).run(JSON.stringify(meta), missing.plan.id);
            console.warn(`[FeedGen] Skipped paper exercise for "${f.title}" (no valid exercise authored)`);
            if (priorFault) settleSlotRewrites(f.nodeId, 'paper', PRACTICE_SEQ, 'failed');
            return;
        }
        if (scopeMoved()) return;
        db.prepare(`
            INSERT INTO feed_items (node_id, kind, seq, content, meta, status)
            VALUES (?, 'practice', ?, ?, ?, 'ready')
        `).run(f.nodeId, PRACTICE_SEQ, JSON.stringify(exercise), JSON.stringify({ mode: exercise.mode, ...aiProvenanceFields({ job: 'questions' }) }));
        if (priorFault) settleSlotRewrites(f.nodeId, 'paper', PRACTICE_SEQ, 'done');
        return;
    }

    const partTitle = missing.parts[missing.i - 1].title;
    // Provenance rides in the meta blob rather than a column, because this table
    // already has one. Read back by tools/feed-audit.mjs and feed-regen. It is
    // added when the row is written: the model that wrote the draft served.
    const partMeta = JSON.stringify({
        partIndex: missing.i,
        partCount: missing.parts.length,
        partTitle,
    });

    if (missing.type === 'lesson') {
        // Give the part what it needs to continue the book: the full plan (to stay
        // in its lane), earlier parts' text (to build on them) and completedTopics.
        // Question gen keeps the pinned `context`: assessment must not see
        // completed topics.
        // One widget per topic: once a part spends it, later parts get a guide that
        // never mentions widgets.
        // The course context (courseContext.js) is orientation for the lesson
        // writer alone: a list of neighbouring titles with dates is what a question
        // writer would turn into a question about the app.
        // With documents, matching passages (lessonSources.js) are cited as
        // [[src:N]] and resolved into a Sources line before the row is stored;
        // readable links add an excerpt. Without either the prompt is unchanged.
        // Retrieved once per part, not per attempt: a rewrite fixes the draft, not
        // the passages.
        const partInfo = missing.parts[missing.i - 1] || {};
        // The topic as the writer is handed it, stamped on the part: an edit
        // made while it writes is an edit after it was written.
        const sourceHash = topicSourceHash(db, f.nodeId);
        const grounding = await lessonSourcesFor(f.nodeId, {
            topicTitle: f.title, partTitle: partInfo.title, partFocus: partInfo.focus,
        });
        const { text: lessonContext, manifest } = contextFor(f.nodeId, [...nodeRecipe({ completedTopics: true }), 'course', 'passages'], {
            given: { course: coursePiece(courseContextForNode(f.nodeId)), passages: passagesPiece(grounding) },
            budget: contextBudget('feed.lesson'),
        });
        // What a sentence of it may rest on: the passages that fitted.
        const read = groundingAsSent(grounding, { text: lessonContext, manifest });
        const priorParts = collectPriorParts(f.nodeId, missing.parts, missing.i);
        // What this part's checks read: the material it was written from, with
        // passages among it. Built here so writer and checkers read one topic.
        const checks = lessonChecksSource(f.nodeId, grounding, priorParts);
        // A plan sized as a review is written as one, part by part. Read off
        // the PLAN, not the live head start: the parts must agree with the
        // outline they belong to, and a changed head start re-plans instead.
        const review = !!parseJsonText(missing.plan?.meta)?.headStart;
        // Photos for a topic learned by sight, numbered for the writer to place
        // (topicPhotos.js); waits a little while they are found. null
        // otherwise. The part is offered the ones its plan gives it
        // (`givePhotosParts`), never one another part already shows.
        const found = await awaitTopicPhotos(f.nodeId, { signal });
        await givePhotosParts(f, missing, found, signal);
        const { offer: photos, shown: photosShown } = photosForPart(f.nodeId, found, missing.i);

        // Write, check, rewrite, carrying the reason into each rewrite: an
        // identical prompt at temperature 0.6 mostly reproduces the draft and
        // its fault; a rewrite told which sentence failed usually fixes it.
        //
        // Three gates per draft, cheapest first: mechanical defects, the visual
        // check (self-gating), then the audit of facts and arithmetic (every
        // draft: prose states facts as confidently as a worked example states
        // numbers). Once, on the draft served: the answer keys of its drills.
        let md = null;
        let vetted = null;
        // What sent the last draft back, fed to the next. A slot written again
        // because the learner reported its lesson starts from what they said
        // (server/itemReports.js).
        let fault = learnerFaultForSlot(f.nodeId, 'lesson', missing.i * 2 - 1);
        let unresolved = null; // the fault still standing when attempts ran out
        let unaudited = null;  // the audit that could not run on the draft served
        let auditRead = false; // whether an auditor actually READ the draft served
        let writer = null;     // which model wrote the draft served (each attempt may fall over)
        let quotes = new Map(); // the source words its markers copied, kept out of what the checks read
        for (let attempt = 0; attempt < LESSON_ATTEMPTS; attempt++) {
            auditRead = false;
            const { system, user } = AI_PROMPTS.feed_lesson(
                f.title, missing.parts, missing.i, lessonContext, priorParts,
                {
                    allowWidget: getFeedSettings().widgets && !nodeHasWidget(f.nodeId),
                    actionNode: isActionNode(f.title),
                    runningExample: runningExampleFrom(priorParts),
                    lang,
                    priorFault: fault,
                    review,
                    photos,
                    photosShown,
                },
            );
            const answered = {};
            const draft = liftQuotes(
                await generateResponse(user, system, [], { temperature: 0.6, signal, operation: 'authoring', answered, callId: 'feed.lesson', manifest }),
                read.sources, read.passages.map(p => p.content),
            );
            quotes = draft.quotes;
            const candidate = stripSelfCertifyingCloser(clampLesson(draft.text), lang);
            writer = answered;

            const defects = lessonDefects(candidate, f.nodeId);
            if (defects.length) {
                md = candidate;
                vetted = null;
                fault = defects.join('; ');
                unresolved = { stage: 'mechanical', reason: fault };
                console.warn(`[FeedGen] Rewriting "${f.title}" part ${missing.i}: ${fault}`);
                continue;
            }

            // A spec that renders perfectly while depicting something else is
            // invisible to a sanitizer, so the visual is read against its
            // prose. `wrong` drops the visual; `text-wrong` means the picture
            // was right, so the visual stays and the prose is rewritten.
            const check = await vetLessonVisuals(candidate, partTitle, { signal });
            md = candidate;
            vetted = check;
            for (const r of check.removed) {
                console.warn(`[FeedGen] Removed ${r.kind} from "${f.title}" part ${missing.i}: ${r.reason}`);
            }
            if (check.disputes.length) {
                fault = `The text contradicts its own ${check.disputes[0].kind} diagram, and the diagram is the correct one: ${check.disputes[0].reason}`;
                unresolved = { stage: 'visual-dispute', reason: check.disputes[0].reason };
                console.warn(`[FeedGen] Rewriting "${f.title}" part ${missing.i} (prose disputed by its own visual): ${check.disputes[0].reason}`);
                continue;
            }

            // Nothing else in this pipeline reads the teaching's own facts and
            // arithmetic, which is where a model states things from memory and
            // hand-computes, and therefore where it is most likely to be wrong.
            const audit = await auditLesson(f.title, partTitle, check.markdown, { priorParts, signal, ...checks.audit });
            auditRead = audit.available !== false;
            if (audit.ok) {
                unresolved = null;
                unaudited = audit.available === false ? audit.reason : null;
                break;
            }
            fault = audit.quote ? `${audit.reason}\nThe faulty step was: "${audit.quote}"` : audit.reason;
            unresolved = { stage: audit.computes ? 'math' : 'fact', reason: audit.reason, quote: audit.quote || undefined };
            console.warn(`[FeedGen] Rewriting "${f.title}" part ${missing.i} (audit): ${audit.reason}`);
        }

        // A drill's items are prompt → answer pairs the player grades against,
        // and a model-written key. Disputed items
        // come out; the lesson is not rewritten for them (feedQuality.js).
        const drills = await vetLessonDrills(vetted ? vetted.markdown : md, f.title, { signal, ...checks.drills });
        for (const r of drills.removed) {
            console.warn(`[FeedGen] Drill on "${f.title}" part ${missing.i}: removed ${r.prompt ? `"${r.prompt}" → "${r.key}"` : r.label ? `the question "${r.label}"` : 'the drill'} (${r.reason})`);
        }
        if (vetted) vetted = { ...vetted, markdown: drills.markdown };
        else md = drills.markdown;

        if (unresolved) {
            // Every attempt failed a gate. The last draft is served rather than
            // stalling the topic, with the fault recorded on the row for
            // tools/feed-audit.mjs.
            console.warn(`[FeedGen] Serving "${f.title}" part ${missing.i} with an unresolved ${unresolved.stage} fault: ${unresolved.reason}`);
        }

        // The markers become a Sources line of document titles, exactly as a
        // chat answer's do; one naming a passage that was not offered is
        // dropped. A lesson written without passages is stored as written.
        if (scopeMoved()) return;
        const { text: cited_, cited, marks } = resolveLessonCitations(vetted ? vetted.markdown : md, read.sources);
        // `[[photo:N]]` becomes the photo's id on a line of its own; on a
        // topic learned by sight, an image the writer wrote itself goes.
        const { text: stored, placed } = placePhotoMarkers(cited_, photos);
        // Each marked sentence with the words that support it, for the number
        // after it to open.
        const citations = citationsFor(returnQuotes(marks, quotes), read.passages);
        const rowMeta = {
            ...JSON.parse(partMeta),
            ...aiProvenanceFields({ job: 'courses', answered: writer }),
            // The topic it was written from (server/topicSource.js): the saved
            // lesson says when the topic has changed since.
            ...(sourceHash ? { sourceHash } : {}),
            // What was offered and cited, by document id and passage or page
            // address, for tools/feed-audit.mjs. Absent without documents or
            // links.
            ...(read.passages.length ? {
                sources: read.passages.map((p, i) => (p.url
                    ? { n: i + 1, url: p.url }
                    : { n: i + 1, documentId: p.documentId, chunkIndex: p.chunkIndex })),
                cited: cited.length,
                ...(citations.length ? { citations } : {}),
            } : {}),
            ...(photos ? { photosOffered: photos.length, photosPlaced: placed.size } : {}),
            ...(vetted?.removed.length ? { visualsRemoved: vetted.removed } : {}),
            ...(vetted?.unchecked?.length ? { visualsUnchecked: vetted.unchecked } : {}),
            ...(drills.removed.length ? { drillItemsRemoved: drills.removed } : {}),
            ...(drills.unchecked.length ? { drillsUnchecked: drills.unchecked } : {}),
            ...(unresolved ? { unresolvedFault: unresolved } : {}),
            ...(unaudited ? { unaudited } : {}),
            // Cleared every gate, so tools/feed-audit.mjs can count the
            // unstamped backlog. A gate that could not run did not clear: the
            // stamp stays off. `factChecked` and `drillsChecked` say which audit
            // generation passed; the background tier re-reads rows without them.
            ...(unresolved || unaudited || vetted?.unchecked?.length || drills.unchecked.length ? {} : { audited: true }),
            ...(auditRead ? { factChecked: true } : {}),
            ...(drills.unchecked.length ? {} : { drillsChecked: DRILL_CHECK_GENERATION }),
        };
        // `previous`: the part this one replaces (`replaceLessonPart`), kept as
        // the part's one earlier version, never shown. On a finished topic the
        // new part takes the old one's place as read when the old one was read,
        // so the stream never serves it as new; not when the old one was
        // reported wrong, whose text was never taught: then it shows unread.
        const insert = (previous) => {
            const read = !!(f.closed && previous?.status === 'consumed' && previous.readAt && !previous.result?.reported);
            db.prepare(`
                INSERT INTO feed_items (node_id, kind, seq, content, meta, status, consumed_at)
                VALUES (?, 'lesson', ?, ?, ?, ?, ?)
            `).run(f.nodeId, missing.i * 2 - 1, stored, JSON.stringify(rowMeta),
                read ? 'consumed' : 'ready', read ? previous.readAt : null);
        };
        if (!missing.replaces) {
            insert(null);
            return;
        }
        // Written again on request: the new part takes the old one's slot
        // unless the request went meanwhile (report undone, or new version
        // already written).
        const { id: oldId, reportId = null } = missing.replaces;
        const swapped = replaceLessonPart(oldId,
            (row) => (reportId != null ? rewriteAskedFor(row) === reportId : !!parseJsonText(row.meta)?.newVersionAsked),
            insert);
        if (swapped && reportId != null) setRewrite(reportId, { state: 'done', at: new Date().toISOString() });
        if (!swapped) console.log(`[FeedGen] "${f.title}" part ${missing.i}: written again, but no longer asked for; the part stays as it was`);
        return;
    }

    // Question for part i. A broken question is skipped, never served — a
    // lesson without a question beats a card with a wrong answer key.
    // The lesson as TAUGHT, without a Sources line: a question about which
    // document said what tests the filing, not the subject (citationFaults is
    // the gate behind this, for a writer that echoes one anyway).
    const lessonText = teachingText(missing.lesson.content).slice(0, LESSON_CONTEXT_CHARS);
    const { type: qType, language: qLanguage = null } = pickQuestionType(f.nodeId, missing.i, missing.parts.length, lessonText);
    // Assessment context stays pinned: the node's curriculum (Overview
    // included) and the outline, never completed topics. Earlier parts ride in
    // as the `lessons` piece; this part's text is the prompt's lesson.
    const { text: qContext, manifest } = nodeContext(f.nodeId, { call: 'feed.question', lessons: { before: missing.i } });
    const verifySource = feedVerifySource(f.nodeId, partTitle, missing.lesson.content, missing.i);

    // A specialised format the model cannot author soundly falls back to
    // multiple choice rather than no question: no check gives BKT nothing.
    // Small models asked for an ordering tend to write outcomes to choose
    // between.
    const plan = qType === 'multiple_choice'
        ? [[qType, QUESTION_ATTEMPTS]]
        : [[qType, QUESTION_ATTEMPTS], ['multiple_choice', 2]];
    const { question, check: questionCheck, weaknesses: servedWeaknesses, veto } = await authorQuestion({
        nodeId: f.nodeId, title: f.title, label: `"${f.title}" part ${missing.i}`, plan,
        prompt: (type, fault) => AI_PROMPTS.feed_question(f.title, partTitle, lessonText, type, {
            context: qContext,
            outline: missing.parts,
            partIndex: missing.i,
            lang,
            language: type === 'code' ? qLanguage : null,
            priorFault: fault,
        }),
        callId: 'feed.question', manifest, source: verifySource, signal,
    });
    if (!question) {
        const meta = parseJsonText(missing.plan.meta) || {};
        meta.skippedQ = [...(meta.skippedQ || []), missing.i];
        // Record WHY, so a topic quietly losing its checks is diagnosable
        // instead of just having a hole in its sequence.
        meta.skippedQReason = { ...(meta.skippedQReason || {}), [missing.i]: veto || 'unparseable' };
        db.prepare(`UPDATE feed_items SET meta = ? WHERE id = ?`).run(JSON.stringify(meta), missing.plan.id);
        console.warn(`[FeedGen] Skipped ungradeable question for "${f.title}" part ${missing.i}`);
        return;
    }
    // The stamp rides on the CONTENT, which is what the card, the answer's
    // evidence check and the re-verification tier all read; the meta keeps the
    // record tools/feed-audit.mjs counts.
    const unchecked = questionCheck?.available === false;
    // The writer's "this task tests form" stands only where the verifier
    // said so too; unchecked, it waits for the re-check with the rest.
    const settled = settleFormFlag(question, questionCheck);
    const storedQuestion = unchecked ? markUnverified(settled, questionCheck.reason) : settled;
    if (scopeMoved()) return;
    db.prepare(`
        INSERT INTO feed_items (node_id, kind, seq, content, meta, status)
        VALUES (?, 'question', ?, ?, ?, 'ready')
    `).run(f.nodeId, missing.i * 2, JSON.stringify(storedQuestion), JSON.stringify({
        partIndex: missing.i,
        partCount: missing.parts.length,
        partTitle,
        questionType: question.type,
        ...(question.type !== qType ? { triedType: qType } : {}),
        // What the cold solve SAID, not that it was asked: false when the
        // verifier could not answer, with its reason beside it.
        verified: questionCheck?.available !== false,
        ...(questionCheck?.available === false ? { unverified: questionCheck.reason } : {}),
        ...aiProvenanceFields({ job: 'questions' }),
        ...(servedWeaknesses ? { weaknesses: servedWeaknesses } : {}),
    }));
}

/**
 * First node in `list` that has work to do, in list order. The walk is written
 * once so runBurst's order of preference is all its calls express.
 *
 * @returns {{target: object, missing: object} | null}
 */
function pickTarget(list, find, onEmpty) {
    for (const f of list) {
        const missing = find(f);
        if (missing) return { target: f, missing };
        if (onEmpty) onEmpty(f);
    }
    return null;
}

/** The next missed question to write again, on any course (server/reask.js), as a burst's target. */
function missedAgain() {
    const missing = pendingReask({ teachable: nodeIsTeachable });
    if (!missing) return null;
    const { nodeId, title, projectId, projectName, projectColor } = missing.miss;
    return { target: { nodeId, title, projectId, projectName, projectColor }, missing };
}

async function runBurst() {
    if (!aiMayWork()) return;
    if (Date.now() < backoffUntil) { kickWhenBackoffEnds(); return; }

    let handle = null;
    let cancelled = false;
    const controller = new AbortController();
    let onTopic = null;
    let reaskedLast = false;

    try {
        while (!cancelled) {
            if (nonCreationWorkActive()) {
                // The model belongs to the user right now — come back shortly.
                setTimeout(ensureBuffer, YIELD_RETRY_MS).unref();
                break;
            }
            // A topic the learner waits on comes first, whatever the buffer
            // says. Taught, it stays listed for its end-of-topic material; with
            // nothing left it drops off.
            // While only a course creation runs (CREATION_KINDS), a requested
            // topic gets just its outline, parts and questions; practice and
            // end-of-topic material wait.
            const wanted = requestedTargets();
            const creating = interactiveWorkActive();
            // A finished topic is listed only for the lesson asked for and
            // drops off once written: no questions, material, cards or
            // re-checks. Once taught, an open topic's lesson cards come next,
            // served before its checkpoint. The pictures of the part the reader
            // is on come before the next part: they are on the page now.
            let hit = pickTarget(wanted, f => {
                const step = nextMissing(f.nodeId, { lessonsOnly: f.closed });
                if (creating) return step && !TEACHING_STEPS.has(step.type) ? null : step;
                const near = f.closed ? null : pendingVisual(f.nodeId, { near: true });
                return near ?? step ?? (f.closed ? null : pendingLessonCards(f.nodeId));
            }, f => {
                if (f.closed) { requested.delete(f.nodeId); closedAsked.delete(f.nodeId); }
                // Not while a lesson of it is due a check this burst makes
                // below: one that passes may hold a brief to draw.
                else if (!creating && !pendingMaterial(f.nodeId) && !drawingWaitsFor(f.nodeId) && !pendingLessonCheck(f.nodeId)) requested.delete(f.nodeId);
            });
            const wantedOpen = wanted.filter(f => !f.closed);
            if (!hit && creating) {
                setTimeout(ensureBuffer, YIELD_RETRY_MS).unref();
                break;
            }
            // A check just failed or opened again: the learner is likely to
            // take it within minutes, and its bank has little left to ask.
            if (!hit) hit = pickTarget(retakeTargets(), f => (needsFreshCheck(f.nodeId) ? { type: 'retake' } : null), f => retakes.delete(f.nodeId));
            // Re-derive focus every iteration: nodes may complete mid-burst. A
            // cut stage has no material to teach from, so a lesson about it
            // would be invented documentation; it is excluded here so it also
            // takes no slot in the buffer accounting. `teachable` is decided per
            // node (nodeRole.js): a deck's named subdecks are real topics.
            const { focus } = getFocusNodes();
            const teachable = focus.filter(f => f.teachable);

            // Teaching text first: a missing lesson stalls the feed, a missing
            // widget only costs interactivity. Widget pre-builds run even when
            // the buffer is full, since they enrich cards already in it.
            const buffer = bufferStatus(teachable.map(x => x.nodeId));
            // The animations of the next unread lessons, before another lesson
            // is written: a reader who scrolls to one finds it drawn instead of
            // a model call starting there. Only the next few lessons per topic,
            // so an old library's backlog of undrawn briefs (the far tier
            // below) cannot hold back the lessons themselves.
            if (!hit) hit = pickTarget(teachable, f => pendingVisual(f.nodeId, { near: true }));
            // A question just missed, in other words: the reader is a few cards
            // from it, so it goes before the buffer is filled, though never
            // before a stream with nothing to read, and with a step of teaching
            // between two of them: several misses do not hold the next lesson up.
            if (!hit && (buffer.full || (buffer.ready > 0 && !reaskedLast))) hit = missedAgain();
            if (!hit && !buffer.full) {
                hit = pickTarget(teachable, f => nextMissing(f.nodeId));
            }
            if (!hit) hit = missedAgain();
            // Then the lessons already WRITTEN for these topics that predate a
            // check (pendingLessonCheck): they are the cards on screen now, so
            // they go before anything that only adds to the stream, and they
            // run whatever the buffer says.
            if (!hit) {
                hit = pickTarget([...wantedOpen, ...teachable], f => pendingLessonCheck(f.nodeId));
            }
            // A written lesson's cards: served in the topic's stream before its
            // checkpoint, so they go before anything only that checkpoint
            // needs, and never wait behind other topics' widgets and paper.
            if (!hit) {
                hit = pickTarget([...wantedOpen, ...teachable], f => pendingLessonCards(f.nodeId));
            }
            // The check and cards of a topic the learner opened on purpose: this
            // reader is on the topic and its check ends the page, unlike the focus
            // window's topics (last tier).
            if (!hit) {
                hit = pickTarget(wantedOpen, f => pendingMaterial(f.nodeId), f => { if (!drawingWaitsFor(f.nodeId)) requested.delete(f.nodeId); });
            }
            // Paper exercises run even when the lesson buffer is full: a node is
            // eligible only once all its planned lessons and questions exist,
            // which with focusTotal × MAX_PARTS = LESSON_BUFFER_TARGET is exactly
            // when the buffer reports full. Gating on `!buffer.full` would starve
            // them.
            if (!hit) {
                hit = pickTarget(teachable, f => {
                    const m = nextMissing(f.nodeId);
                    return m?.type === 'practice' ? m : null;
                });
            }
            // The rest of these topics' animations, further down their lessons.
            if (!hit) hit = pickTarget(teachable, f => pendingVisual(f.nodeId));
            if (!hit) {
                hit = pickTarget(teachable, f => {
                    const w = pendingWidget(f.nodeId);
                    return w ? { type: 'widget', ...w } : null;
                });
            }
            // Last, for the focus window: the mastery check bank and
            // flashcards. Everything above is on screen or opened by the
            // learner; this is for a card not reached, so it never delays one
            // that is.
            if (!hit) {
                hit = pickTarget(teachable, f => pendingMaterial(f.nodeId));
            }
            // After even that: a second verdict on a question the verifier
            // could not judge when it was written, for topics a draw had to
            // hold one back from and the focus window's. Nothing on screen
            // waits on it; until it lands the question is practice only.
            if (!hit) {
                hit = pickTarget([...heldBackTargets(), ...teachable], f => pendingVerification(f.nodeId), f => heldBack.delete(f.nodeId));
            }
            if (!hit) break; // every focus sequence is complete
            const { target, missing } = hit;
            onTopic = target.nodeId;
            reaskedLast = missing.type === 'reask';

            if (!handle) {
                handle = tasks.registerExternal({
                    kind: 'feed',
                    label: 'Your next lessons',
                    labelKey: 'Your next lessons',
                    // Nobody pressed anything: the app is writing ahead of the
                    // reader. The topic it is on is added at each step below.
                    origin: { surface: 'app', job: 'feed' },
                    cancel: () => { cancelled = true; controller.abort(); },
                });
            }
            // …and WHICH topic, so the record can say "prepared for your feed:
            // <topic>" and take the reader to that topic's stream.
            handle.setOrigin({ surface: 'app', job: 'feed', nodeId: target.nodeId, projectId: target.projectId });
            // Which course this chip works on right now: the sweep walks the
            // whole library, but each step has one project, and the chip's dot
            // is the only thing saying which.
            handle.setProject(target.projectId, target.projectName, target.projectColor);
            const detail = missing.type === 'plan' ? 'outline'
                : missing.type === 'widget' ? 'building widget'
                : missing.type === 'visual' ? (missing.kind === 'p5' ? 'drawing simulation' : missing.kind === 'scene3d' ? 'drawing 3D model' : 'drawing animation')
                : missing.type === 'material' ? (missing.kind === 'flashcards' ? 'flashcards' : 'mastery check')
                : missing.type === 'retake' ? 'mastery check'
                : missing.type === 'verify' ? 'checking a question'
                : missing.type === 'recheck' ? 'checking a lesson'
                : missing.type === 'reask' ? 'a missed question again'
                : missing.type === 'bank-map' ? 'placing questions by part'
                : `${missing.type} ${missing.i}`;
            // A card already on screen for this brief watches for a task with
            // its build key and looks again when one starts: its lookup then
            // joins this drawing (routes/visuals.js) instead of waiting idle.
            handle.building(missing.type === 'visual' ? `visual:${missing.hash}` : null);
            handle.update({
                // Capped at 99 while work remains: settle() writes the real 100
                // when the burst finishes, and a chip reading 100% next to a
                // breathing "running" dot is worse than one reading 97%.
                // With every topic finished there is no buffer to count. The
                // step stays in the line: the feed looks for new cards when it changes.
                ...(buffer.total ? {
                    percent: Math.min(99, Math.round((buffer.ready / buffer.total) * 100)),
                    message: `${buffer.ready}/${buffer.total} lessons ready · ${target.title} — ${detail}`,
                    messageKey: '{{ready}} of {{total}} lessons ready. Now: “{{title}}”',
                    params: { ready: buffer.ready, total: buffer.total, title: target.title },
                } : { percent: 0, message: `${target.title} — ${detail}` }),
            });

            try {
                await generateStep(target, missing, controller.signal);
            } finally {
                if (missing.type === 'visual') handle.building(null);
            }
            consecutiveFailures = 0;
        }
        if (handle) {
            if (cancelled) handle.cancelled();
            else handle.finish();
        }
    } catch (err) {
        if (cancelled) {
            if (handle) handle.cancelled();
            return;
        }
        // The learner took their yes back during the step (modelPermission.js):
        // not a failure, so no backoff waits for them when they give it again.
        if (err?.modelPermission === true) {
            if (handle) handle.cancelled();
            return;
        }
        // The topic's course was deleted while its step ran (deleting a course
        // still being created cancels it): the write failed on the missing
        // node. The writer is fine: no backoff, other courses carry on.
        if (onTopic != null && !db.prepare('SELECT 1 FROM live_nodes WHERE id = ?').get(onTopic)) {
            // Logged, so a real failure that met a deletion still shows.
            console.warn(`[FeedGen] Topic ${onTopic} was deleted during its step: ${err?.message}`);
            requested.delete(onTopic);
            if (handle) handle.cancelled();
            ensureBuffer();
            return;
        }
        consecutiveFailures++;
        backOffLessons(Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (consecutiveFailures - 1)));
        lastFailure = {
            nodeId: onTopic,
            message: failureLine(err),
            // The Ollama client says it as `status_code` (as server/ai.js reads it).
            httpStatus: err?.httpStatus ?? err?.status_code ?? null,
            model: err?.model ?? null,
            // Who refused, or which address did not answer at all: the page
            // names the provider and links its credits page.
            endpoint: err?.endpoint ?? null,
            // The rest of what `plainCause` and `failureFix` read, as a
            // task's failure record carries it (server/tasks.js).
            attempts: err?.attempts ?? null,
            looped: err?.looped === true ? true : null,
            emptyReply: err?.emptyReply === true ? true : null,
            finishReason: err?.finishReason || null,
            reasoningTokens: err?.reasoningTokens ?? null,
            thinkingChars: err?.thinkingChars ?? null,
            // The app's own sentence (a sign-in that ended, a connection removed).
            ...keyOf(err),
            ...tasks.finalSentence(err),
        };
        // A topic page still waits on its lesson: retry when the backoff ends,
        // or the page keeps saying "couldn't be written" or spinning.
        kickWhenBackoffEnds();
        console.error(`[FeedGen] Generation failed (attempt ${consecutiveFailures}, backing off):`, err.message);
        if (handle) handle.fail(err.message, err);
    }
}

/**
 * Build one node's teaching sequence to completion, ignoring focus selection and
 * the buffer target. For maintenance (re-authoring a topic whose cached lessons
 * predate a prompt or validator change, tools/feed-regen.mjs) and the only way
 * to reach a topic outside the focus window. Unlike runBurst it does not swallow
 * failures.
 *
 * @param {number} nodeId
 * @param {{signal?: AbortSignal, onStep?: (label: string) => void}} [opts]
 * @returns {Promise<number>} items generated
 */
export async function generateForNode(nodeId, { signal, onStep } = {}) {
    const row = db.prepare('SELECT id, title FROM live_nodes nodes WHERE id = ?').get(nodeId);
    if (!row) throw new Error(`No such node: ${nodeId}`);
    const target = { nodeId: row.id, title: row.title };

    let made = 0;
    // Bounded so a generator that keeps failing to satisfy nextMissing (a plan
    // that never parses, say) cannot spin forever.
    const MAX_STEPS = MAX_PARTS * 2 + 5; // + plan, bank-map, practice, slack
    for (let step = 0; step < MAX_STEPS; step++) {
        const missing = nextMissing(nodeId) || (() => {
            const w = pendingWidget(nodeId);
            return w ? { type: 'widget', ...w } : null;
        })();
        if (!missing) break;
        onStep?.(missing.type === 'plan' ? 'outline'
            : missing.type === 'widget' ? 'widget'
                : missing.type === 'practice' ? 'paper exercise'
                    : missing.type === 'bank-map' ? 'question placement'
                        : `${missing.type} ${missing.i}`);
        await generateStep(target, missing, signal);
        made++;
    }
    return made;
}

/**
 * Kick the generator: appends one burst to the serial chain unless one is
 * already pending. Safe to call from anywhere, any number of times — it never
 * throws and never blocks the caller.
 */
export function ensureBuffer() {
    if (kickPending) return;
    kickPending = true;
    chain = chain
        .then(() => { kickPending = false; return withAnswerScope(runBurst); })
        .catch((err) => {
            kickPending = false;
            console.error('[FeedGen] Unexpected chain error:', err?.message);
        });
}

/** Delayed startup kick — lets the server finish booting first. */
export function startupKick(delayMs = 5000) {
    // Questions written before the unverified stamp lived on the content
    // carry it only in their row's meta (`verified: false`); move it onto the
    // question so the card shows it and the re-verification tier can reach
    // it. Idempotent, one query when there is nothing to move.
    try {
        const moved = adoptLegacyFeedFlags();
        if (moved) console.log(`[FeedGen] Marked ${moved} earlier unchecked feed question(s) as practice until they are verified`);
    } catch (err) {
        console.warn('[FeedGen] could not carry the old unverified flags onto their questions:', err.message);
    }
    setTimeout(ensureBuffer, delayMs).unref();
}
