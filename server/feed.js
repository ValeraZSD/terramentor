import db, { NOT_REPORTED, NOW_ISO } from './database.js';
import { answerIsKept, answerIso } from './answerTime.js';
import { calculatePace, daysUntil } from './scheduling.js';
import { libraryCapacity, paceStatusOf, severityOf } from './capacity.js';
import { parseJsonText } from './jsonRepair.js';
import { heldReading } from './paperReading.js';
import { statementCache } from './statements.js';

/** Capacity statuses that get no new work this week (server/capacity.js). */
const HELD = new Set(['paused', 'waiting']);
/**
 * Photo cards ask which topic the photo shows, which the feed's topic heading
 * would answer, so they are reviewed in the review session instead. They also do
 * not make a course one 'with cards': a slot kept for cards the feed never
 * serves would stay empty.
 */
const NOT_PHOTO_CARD = 'f.photo_uuid IS NULL';
/** Where files stay behind, no card that asks with one (cardFiles.js). */
const inTheStream = () => `${NOT_PHOTO_CARD} AND ${askableSql('f')}`;
import { getGhostQuestions } from './dailyPlan.js';
import { getNodeMasteryDetail, checkMasteryEligibility, updateMasteryFromAttempt, recordOnce } from './mastery.js';
import { OPEN_LEAF, OPEN_WORK_LEAF, PLANNED_WORK, WORK_LEAF, LEAF_NODE, ACTIVE_PROJECT_JOIN, WAITING_CONTAINER, dueReviewCounts } from './today.js';
import { getOrderedLeaves } from './promptContext.js';
import { hasPhaseSql } from './creationState.js';
import { sanitizeQuestionMedia } from './agentic.js';
import { GUESS_BY_FORMAT, normalizeQuestionFormat } from './answerFormats.js';
import { getAISettings } from './ai.js';
import { getTransferInfoMap } from './masteryTransfer.js';
import { getPlacementInfoMap, reviewPlanned } from './headStart.js';
import { getNewPerDay, reviewDue } from './decks.js';
import { askableSql } from './cardFiles.js';
import { newCardsWait, reviewGate } from './catchUp.js';
import { projectTeaches } from './nodeRole.js';
import { IN_DAY, studyDay, studyToday } from './studyDay.js';
import { refreshTopicDates } from './topicDates.js';
import { drawFromNode, parseSavedKey, logAsked, bankPartLookup } from './questionLog.js';
import { weakestRound } from './weakest.js';
import { feedAnswerIsProof, feedBankQuestion, bankRefOfFeedKey } from './questionTrust.js';
import { HELP, logAnswers, readTiming, verdictOfResult } from './answerLog.js';
import { measureAnswer } from './answerMeasures.js';
import { getGateConfig } from './settingsStore.js';
import { preQuestionsFor } from './lessonPrompts.js';
import { lookBackOffer } from './lookBack.js';
import { dueReasks, gapAfter, missSettled, reaskCard, REASK_GAP, REASK_GUESS, REASK_PER_PAGE } from './reask.js';
import { lessonPhotoFields } from './topicPhotos.js';
import { lessonChanged, newVersionPending, savedLessonParts } from './savedLessons.js';
import { ratingFields, ratingOf } from './lessonRatings.js';
import { courseLeaves } from './courseContext.js';
import { readCitations } from './passageLinks.js';
import { RECENTLY_FINISHED_DAYS } from './lessonCards.js';
import { PARKED_UNTIL } from './itemReports.js';

/** At most this many unseen cards of recently finished topics are read per course on a page of the feed. */
const RECENT_CARDS_READ = 200;

/**
 * Learning-feed composition: the home page's algorithm.
 *
 * Serves an ordered stream of lesson cards, questions, flashcards, recall questions and a
 * checkpoint per topic. Being behind schedule is handled by ordering (overdue first), not by
 * prompting the user.
 *
 * - Deterministic given DB state + excludeKeys (the client sends the keys it holds; a re-fetch
 *   never reorders or re-serves). Recall questions vary only because the question log moves.
 * - Works with AI off (docs/ARCHITECTURE.md): teaching falls back to the node's
 *   description/notes and saved questions.
 * - AI content comes from the feed_items cache (server/feedGen.js); composition never calls
 *   the model.
 */

// The feed's dials: settings read at compose time and clamped so a hand-edited row
// cannot ask for a thousand new cards.
//
// NODE_QUESTIONS_PER_DAY is BKT hygiene: no more practice questions for a node once it
// has that many feed evidence rows today. It guards the saved-question path across
// repeat sessions.
export const FEED_DEFAULTS = Object.freeze({
    focusPerProject: 3,
    focusTotal: 6,
    dueReviewsPerDay: 60,
    newCardsPerProjectPerDay: 10,
    recallPerBatch: 4,
    maxParts: 5,
    practice: true,
    widgets: true,
    // Write a topic's end-of-stream material while the learner is still reading.
    // Two dials: a question bank is inert until the gate opens it, while
    // flashcards are permanent FSRS rows that start being served. See
    // `pendingMaterial` in feedGen.js.
    prepareCheck: true,
    prepareCards: true,
    // Draw a lesson's animations and simulations ahead of the learner
    // (`pendingVisual` in feedGen.js). One model call each.
    drawAhead: true,
});
const FEED_BOUNDS = {
    focusPerProject: [1, 10],
    focusTotal: [1, 20],
    dueReviewsPerDay: [0, 500],
    newCardsPerProjectPerDay: [0, 100],
    recallPerBatch: [0, 10],
    maxParts: [1, 5],
};
const FEED_SETTING_KEYS = {
    focusPerProject: 'feed_focus_per_project',
    focusTotal: 'feed_focus_total',
    dueReviewsPerDay: 'feed_due_per_day',
    newCardsPerProjectPerDay: 'feed_new_per_project',
    recallPerBatch: 'feed_recall_per_batch',
    maxParts: 'feed_max_parts',
    practice: 'feed_practice',
    widgets: 'feed_widgets',
    prepareCheck: 'feed_prepare_check',
    prepareCards: 'feed_prepare_cards',
    drawAhead: 'feed_draw_ahead',
};

/**
 * The feed's dials as set, defaults filled in, numbers clamped. Read on every
 * call; the statement is prepared once.
 */
let feedSettingsStmt = null;
export function getFeedSettings() {
    const out = { ...FEED_DEFAULTS };
    let rows = [];
    try {
        feedSettingsStmt ??= db.prepare(`SELECT key, value FROM settings WHERE key IN (${Object.values(FEED_SETTING_KEYS).map(() => '?').join(',')})`);
        rows = feedSettingsStmt.all(...Object.values(FEED_SETTING_KEYS));
    } catch { return out; }
    const byKey = new Map(rows.map(r => [r.key, r.value]));
    for (const [name, key] of Object.entries(FEED_SETTING_KEYS)) {
        if (!byKey.has(key)) continue;
        const raw = byKey.get(key);
        if (typeof FEED_DEFAULTS[name] === 'boolean') {
            out[name] = !(raw === 'false' || raw === '0' || raw === '');
        } else {
            const n = parseInt(raw, 10);
            if (Number.isFinite(n)) {
                const [lo, hi] = FEED_BOUNDS[name];
                out[name] = Math.max(lo, Math.min(hi, n));
            }
        }
    }
    return out;
}

const NODE_QUESTIONS_PER_DAY = 4;

// A topic with its own question bank (imported, or prepared by the look-ahead)
// is practised from it: after each lesson part, never-asked questions first,
// then least recently asked (server/questionLog.js). Two after a part with no
// generated question, one beside a part that has one.
//
// After part i only questions about parts 1..i are asked: a bank carries
// nothing saying which part teaches what. feedGen's `bank-map` step places each
// question (plan meta `bankParts`); an unplaced one waits for the last part.
const BANK_PER_PART = 2;
const BANK_BESIDE_GENERATED = 1;
// Ordered over the whole bank, so a part filter still finds the never-asked
// questions of part 1.
const BANK_DRAW_MAX = 1000;

/**
 * Is this parsed row a question the app can GRADE?
 *
 * `feed_items.content` is free TEXT and outlives the code that wrote it. A row
 * with no `correct_answer` makes both graders (`gradeLocally` and
 * src/utils/grading.ts) answer an unparseable key with `false`: the learner is
 * marked wrong and the miss is written to BKT. Such a row is skipped.
 */
function gradableQuestion(q) {
    return !!q && typeof q === 'object'
        && typeof q.question === 'string' && q.question.trim() !== ''
        && q.correct_answer !== undefined && q.correct_answer !== null
        && String(q.correct_answer).trim() !== '';
}


/**
 * Write a repaired visual spec back into a cached feed item.
 *
 * `feed_items.content` has two shapes: a lesson is raw markdown, while a
 * question or practice card is a JSON payload whose text fields are
 * JSON-escaped, so a plain substring replace does nothing. Parses object/array
 * content, replaces inside the values, re-serialises. Returns `null` when the
 * spec is not found.
 */
export function replaceSpecInContent(content, original, repaired) {
    const text = String(content ?? '');
    const trimmed = text.trimStart();
    // Only an object/array is a payload; markdown that starts with a digit or
    // quote must not round-trip through JSON.
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
            const next = JSON.stringify(replaceInStrings(JSON.parse(text), original, repaired));
            return next === JSON.stringify(JSON.parse(text)) ? null : next;
        } catch { /* not JSON after all: the plain path below */ }
    }
    if (!text.includes(original)) return null;
    return text.split(original).join(repaired);
}

function replaceInStrings(value, from, to) {
    if (typeof value === 'string') return value.split(from).join(to);
    if (Array.isArray(value)) return value.map(v => replaceInStrings(v, from, to));
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replaceInStrings(v, from, to)]));
    }
    return value;
}

/**
 * Normalize one AI-generated feed question. Unlike finalizeQuiz
 * (studyMaterial.js) it accepts every format, because the feed grades open
 * answers and code through the checker.
 * Returns the normalized question or null (never guesses a key).
 */
export function normalizeFeedQuestion(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const q = {
        question: typeof raw.question === 'string' ? raw.question.trim() : '',
        type: raw.type,
    };
    if (!q.question) return null;
    // This reducer rebuilds the question key by key, so unnamed fields are
    // dropped. A model never attaches media, but imported material does, and a
    // question whose photo vanished is unanswerable, so media is carried,
    // validated.
    const media = sanitizeQuestionMedia(raw.media);
    if (media) q.media = media;
    // The format's own fields (options, key, explanation, code language and
    // starter, sequence items), or null when no honest key exists. Multiple
    // choice shuffles here, after the explanation is resolved.
    const shaped = normalizeQuestionFormat(raw);
    if (!shaped) return null;
    return Object.assign(q, shaped);
}

/**
 * The same, for a question a model just wrote. A model cannot attach a picture,
 * so any `media` in its reply is invented: a broken image, and a false pass at
 * the quality gate. Dropped before the reducer runs.
 */
export function normalizeModelQuestion(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const { media: _invented, ...rest } = raw;
    return normalizeFeedQuestion(rest);
}

/**
 * The nodes the feed is teaching right now, most urgent first.
 * Per project (worst-pace project first): overdue open leaves oldest-first,
 * then today's scheduled leaves. Only when NOTHING is overdue or due today
 * anywhere does the feed "get ahead" with upcoming/unscheduled leaves.
 */
export function getFocusNodes({ maxPerProject, maxTotal, projectId = null, now } = {}) {
    const fs = getFeedSettings();
    // One project's own stream is not rationed: the per-project cap exists so
    // several courses share a window.
    const onlyProject = Number.isInteger(projectId) && projectId > 0 ? projectId : null;
    maxTotal = maxTotal ?? fs.focusTotal;
    maxPerProject = maxPerProject ?? (onlyProject ? maxTotal : fs.focusPerProject);
    // `now`: a gate's pinned instant; everyone else asks for the learner's real today.
    const today = studyToday({ now });
    refreshTopicDates({ today });
    const projects = db.prepare(`
        SELECT p.id, p.name, p.color, p.icon, p.start_date, p.deadline, p.ai_generating,
               EXISTS(
                   SELECT 1 FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
                   WHERE n.project_id = p.id AND ${inTheStream()}
               ) AS has_cards,
               ${hasPhaseSql('p.id')} AS has_phase
        FROM live_projects p
        WHERE COALESCE(p.status, 'active') = 'active'
          ${onlyProject ? 'AND p.id = ?' : ''}
        ORDER BY p.position ASC, p.created_at ASC
    `).all(...(onlyProject ? [onlyProject] : []));

    // A course still being written in phases has childless phases and sections
    // that OPEN_LEAF would take for topics. WAITING_CONTAINER (server/today.js)
    // leaves them out whatever the run's progress. A topic added by hand under
    // a phase is served once creation finishes.
    const overdueStmt = db.prepare(`
        SELECT n.id, n.title, n.description, n.notes, n.scheduled_end, n.role
        FROM plan_nodes n
        WHERE n.project_id = ? AND ${OPEN_LEAF} AND NOT ${WAITING_CONTAINER} AND n.scheduled_end < ?
        ORDER BY n.scheduled_end ASC, n.id ASC
    `);
    const todayStmt = db.prepare(`
        SELECT n.id, n.title, n.description, n.notes, n.scheduled_end, n.role
        FROM plan_nodes n
        WHERE n.project_id = ? AND ${OPEN_LEAF} AND NOT ${WAITING_CONTAINER}
          AND n.scheduled_start <= ? AND n.scheduled_end >= ?
        ORDER BY n.position ASC, n.id ASC
    `);
    // Get-ahead: future-scheduled leaves first (soonest), then unscheduled in
    // creation order (the AI pipeline creates nodes in curriculum order).
    const aheadStmt = db.prepare(`
        SELECT n.id, n.title, n.description, n.notes, n.scheduled_end, n.role
        FROM plan_nodes n
        WHERE n.project_id = ? AND ${OPEN_LEAF} AND NOT ${WAITING_CONTAINER}
          AND (n.scheduled_start IS NULL OR n.scheduled_start > ?)
        ORDER BY CASE WHEN n.scheduled_start IS NULL THEN 1 ELSE 0 END,
                 n.scheduled_start ASC, n.id ASC
        LIMIT ?
    `);
    const aheadOf = (info, limit) => aheadStmt.all(info.project.id, today, limit);

    const infos = projects.map(p => {
        let pace = null;
        if (p.start_date && p.deadline) {
            // On the same day as the queries below: a default refresh would
            // lay the shared plan for the real today under them.
            try { pace = calculatePace(p.id, { today }); } catch { pace = null; }
        }
        return {
            project: p,
            pace,
            overdue: overdueStmt.all(p.id, today),
            todays: todayStmt.all(p.id, today, today),
        };
    });

    // One capacity for the library (server/capacity.js): courses are served
    // nearest date first, and a course a nearer one crowds out, or a paused
    // one, gets no new work. One course's own stream is not rationed.
    const capacity = onlyProject ? null : libraryCapacity({ now: now == null ? undefined : Number(now) });
    const rankOf = (i) => capacity?.courses.get(i.project.id)?.rank ?? Number.MAX_SAFE_INTEGER;
    if (capacity) infos.sort((a, b) => rankOf(a) - rankOf(b));
    // Held back this week: waiting behind a nearer date, or paused.
    const held = (i) => HELD.has(capacity?.courses.get(i.project.id)?.status);

    const anyScheduledWork = infos.some(i => !held(i) && (i.overdue.length || i.todays.length));
    // A STANDING SLOT is always eligible, even on a day full of scheduled work.
    // Two kinds hold it, both undated:
    // - A card collection: cards to serve, no dates it could be late against. It
    //   is never scheduled (it would be overdue within a week).
    // - A course with no phases: its top rows are its topics, a few to study now.
    //   A course being written in phases has nothing to serve while its phases
    //   are empty (WAITING_CONTAINER). If its topics carry dates that are due, it
    //   is served with the other courses instead.
    // What the course has decides, not where it came from. Standing courses sort
    // last by urgency; the slots they can take are capped below.
    const undated = (p) => !(p.start_date && p.deadline);
    const hasDueTopics = (info) => info.overdue.length > 0 || info.todays.length > 0;
    const isStanding = (info) => undated(info.project)
        && (!!info.project.has_cards || (!info.project.has_phase && !hasDueTopics(info)));

    // A standing slot has to be RESERVED, not merely last in line, or scheduled work
    // fills maxTotal and they get no turn. Only a course with a topic to serve holds
    // one. An undated standing course keeps its slot while a dated one crowds the week,
    // unless paused; one with a deadline still to come is ranked by that date, so when
    // it waits behind a nearer one it waits here too.
    const holdsSlot = (i) => {
        const status = capacity?.courses.get(i.project.id)?.status;
        if (status === 'paused') return false;
        return !(status === 'waiting' && i.project.deadline && i.project.deadline >= today);
    };
    const standingInfos = infos.filter(i => isStanding(i) && holdsSlot(i)
        && aheadOf(i, 1).length > 0);
    const reserved = standingInfos.length
        ? Math.min(standingInfos.length, Math.max(1, Math.floor(maxTotal / 3)))
        : 0;

    const focus = [];
    const taken = new Set();
    // Whether a project's topics may be taught at all, asked once per project
    // (nodeRole.js: off by default for an import).
    const teaches = new Map();
    const projectTeachesCached = (id) => {
        if (!teaches.has(id)) teaches.set(id, projectTeaches(id));
        return teaches.get(id);
    };
    const take = (info, cap) => {
        const nodes = isStanding(info)
            ? aheadOf(info, maxPerProject)
            : anyScheduledWork
                ? [...info.overdue, ...info.todays]
                : aheadOf(info, maxPerProject);
        for (const n of nodes.slice(0, maxPerProject)) {
            if (focus.length >= cap) break;
            // The standing loop below calls this once per PASS, so a node the
            // previous pass already took must be skipped, not pushed again.
            if (taken.has(n.id)) continue;
            taken.add(n.id);
            focus.push({
                nodeId: n.id,
                title: n.title,
                description: n.description,
                notes: n.notes,
                scheduledEnd: n.scheduled_end,
                isOverdue: !!(n.scheduled_end && n.scheduled_end < today),
                projectId: info.project.id,
                projectName: info.project.name,
                projectColor: info.project.color,
                // Is there anything here to teach? Per NODE (a cut stage never
                // is) and per project (an import teaches nothing until asked).
                teachable: n.role !== 'pagination' && projectTeachesCached(info.project.id),
                pace: info.pace,
            });
        }
    };

    for (const info of infos) {
        if (isStanding(info) || held(info)) continue;
        if (focus.length >= maxTotal - reserved) break;
        take(info, maxTotal - reserved);
    }
    // One node each, round-robin, so two decks and a short course share the tail
    // instead of the first of them taking all of it.
    for (let pass = 0; pass < maxPerProject && focus.length < maxTotal; pass++) {
        for (const info of standingInfos) {
            if (focus.length >= maxTotal) break;
            take(info, Math.min(maxTotal, focus.length + 1));
        }
    }

    return {
        focus,
        projectInfos: infos,
        catchUpActive: infos.some(i => !held(i) && i.overdue.length > 0),
        capacity,
    };
}

/**
 * The focus set for ONE topic the learner opened on purpose ('Study this'), or
 * for a section, whose open leaves are taken in curriculum order.
 *
 * Same shape as `getFocusNodes`, so composeFeed serves it through the same
 * machinery. The schedule is ignored: a future or finished topic can still be
 * studied.
 */
export function getFocusForNode(nodeId, { maxTotal } = {}) {
    maxTotal = maxTotal ?? getFeedSettings().focusTotal;
    const today = studyToday();
    refreshTopicDates({ today });
    const node = db.prepare(`
        SELECT n.id, n.project_id, n.is_note,
               p.id AS pid, p.name, p.color, p.icon, p.start_date, p.deadline
        FROM live_nodes n JOIN live_projects p ON p.id = n.project_id
        WHERE n.id = ?
    `).get(nodeId);
    if (!node || node.is_note) return { focus: [], projectInfos: [], catchUpActive: false };

    let pace = null;
    if (node.start_date && node.deadline) {
        try { pace = calculatePace(node.pid); } catch { pace = null; }
    }
    // The node itself when it is a leaf; otherwise its leaves, open first, in
    // curriculum order. Closed leaves come last so a finished section can
    // still be revisited without the study page reading as empty.
    // `path` is the walk order of the tree (position is per parent, so sorting
    // by it alone interleaves the leaves of sibling sub-topics).
    const leaves = db.prepare(`
        WITH RECURSIVE sub(id, path) AS (
            SELECT ?, ''
            UNION ALL
            SELECT n.id, sub.path || printf('%06d.', n.position) || printf('%09d/', n.id)
            FROM live_nodes n JOIN sub ON n.parent_id = sub.id WHERE n.is_note = 0
        )
        SELECT n.id, n.title, n.description, n.notes, n.scheduled_end, n.status, n.role
        FROM plan_nodes n JOIN sub ON sub.id = n.id
        WHERE ${LEAF_NODE}
        ORDER BY CASE WHEN COALESCE(n.status, 'not_started') IN ('completed', 'skipped') THEN 1 ELSE 0 END,
                 sub.path ASC
        LIMIT ?
    `).all(nodeId, maxTotal);

    const focus = leaves.map(n => ({
        nodeId: n.id,
        title: n.title,
        description: n.description,
        notes: n.notes,
        scheduledEnd: n.scheduled_end,
        isOverdue: !!(n.scheduled_end && n.scheduled_end < today),
        projectId: node.pid,
        projectName: node.name,
        projectColor: node.color,
        // Same rule as the ambient feed: opening a topic on purpose does not
        // make a slice of card order into something a model can teach.
        teachable: n.role !== 'pagination' && projectTeaches(node.pid),
        pace,
        // Finished or skipped: its page shows the lesson it was taught, and
        // writes nothing unless asked (`composeFeed`).
        closed: isClosed(n.status),
    }));
    return { focus, projectInfos: [], catchUpActive: false };
}

/**
 * What a topic's checkpoint card says about it right now: the feed's own
 * answers, the estimate, and whether the gate would let it close. One reader
 * for the composed card and for `GET /api/feed/nodes/:id/checkpoint`, which the
 * card asks again as the learner answers — the card now stands at the end of
 * the topic BEFORE its parts are read, so the composed numbers go stale.
 */
export function checkpointFacts(nodeId, gate) {
    // A second go (server/reask.js) counts beside the topic's own questions,
    // never alone: a finished topic's are swept, and "1/1" would be all it says.
    const answered = db.prepare(`
        SELECT kind, result FROM feed_items WHERE node_id = ? AND kind IN ('question', 'reask') AND status = 'consumed'
    `).all(nodeId)
        .map(r => ({ kind: r.kind, res: parseJsonText(r.result) }))
        // A question the learner reported counts neither way (server/itemReports.js).
        .filter(({ res }) => res && typeof res.correct === 'boolean' && !res.reported);
    const counted = answered.some(r => r.kind === 'question') ? answered : [];
    const feedTotal = counted.length;
    const feedCorrect = counted.filter(r => r.res.correct).length;
    let masteryScore = 0;
    let eligible = false;
    let borrowedEstimate = false;
    let borrowedFrom = null;
    let practiceLifted = false;
    let gateScore = 0;
    let shownScore = 0;
    let practiceCeiling = 0;
    let practiceRight = 0;
    let practiceTotal = 0;
    let evidenceCount = 0;
    let checkFailed = false;
    try {
        const detail = getNodeMasteryDetail(nodeId);
        masteryScore = detail?.mastery_score || 0;
        const el = checkMasteryEligibility(nodeId, gate.threshold, gate.checkPass);
        eligible = !!el.eligible;
        // Part of the estimate was borrowed (a twin elsewhere, or a placement
        // answer), so the BKT clause is suspended and the card must say so.
        // `borrowedFrom` names the seed that set the estimate (they combine by
        // MAX).
        borrowedEstimate = !!el.borrowed_estimate;
        // Over the line on card reviews and drills alone, which the gate does
        // not count (server/mastery.js): the card says why.
        practiceLifted = !!el.practice_lifted;
        // The number shown is the one the gate counts, so '99%' never sits
        // beside 'not finished'.
        gateScore = el.gate_score ?? masteryScore;
        // What a learner is shown (the refusal quotes it): the gate's number, raised by right practice
        // answers up to a ceiling under the line.
        shownScore = el.shown_score ?? gateScore;
        practiceCeiling = el.practice_ceiling ?? 0;
        practiceRight = el.practice_right ?? 0;
        practiceTotal = el.practice_total ?? 0;
        // How many rows the evidence view would list: the card opens it only
        // when there is something in it.
        evidenceCount = el.evidence_count ?? 0;
        checkFailed = !!el.check_failed;
        if (borrowedEstimate) {
            borrowedFrom = (detail?.placement_prior ?? 0) > (detail?.transferred_prior ?? 0) ? 'placement' : 'transfer';
        }
    } catch { /* the mastery tables always exist; belt and braces */ }
    // A topic's own page serves its closed leaves too (last), so a completed
    // topic's card must not offer to complete it, and a skipped one must not
    // offer to skip it again.
    const nodeStatus = db.prepare('SELECT status FROM live_nodes nodes WHERE id = ?').get(nodeId)?.status || 'not_started';
    // The mode as it is NOW: a card composed before the setting changed would
    // otherwise keep offering the old mode's ways out.
    return { feedCorrect, feedTotal, masteryScore, gateScore, shownScore, practiceCeiling, practiceRight, practiceTotal, eligible, borrowedEstimate, borrowedFrom, practiceLifted, evidenceCount, checkFailed, nodeStatus, gateMode: gate.mode };
}

function cardBase(f) {
    return {
        nodeId: f.nodeId,
        projectId: f.projectId,
        projectName: f.projectName,
        projectColor: f.projectColor,
        nodeTitle: f.title,
    };
}

/** Asked once for each topic of a course until one has cards left. */
const cardsLeftStmt = statementCache();

/** Cards there that are new or due now. */
const cardsOwed = (where, ids, those = inTheStream()) => db.prepare(`
    SELECT COUNT(*) AS c FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
    WHERE ${where} AND (f.next_review IS NULL OR f.next_review <= ${NOW_ISO}) AND ${those}
`).get(...ids).c;

/**
 * The cards of the topics being studied, for what their page says once its
 * stream is empty or at its end: `total` that can be practised, and `waiting`,
 * the ones new or due that the day's limits kept off the page. A topic whose
 * cards wait is neither finished nor without cards. `missed`: the cards answered
 * Again today, to go through once more.
 */
function topicCardsLeft(nodeIds, onPage) {
    const day = studyDay();
    const rows = cardsLeftStmt(`
        SELECT f.id, (f.next_review IS NULL OR f.next_review <= ${NOW_ISO}) AS owed,
               EXISTS(SELECT 1 FROM review_log r WHERE r.card_id = f.id AND r.rating = 1 AND r.source = 'app' AND ${IN_DAY('r.reviewed_at')}) AS missed
        FROM live_flashcards f
        WHERE f.node_id IN (${nodeIds.map(() => '?').join(',')}) AND ${inTheStream()} AND (f.next_review IS NULL OR f.next_review < ?)
    `).all(day.start, day.end, ...nodeIds, PARKED_UNTIL);
    // Those new or due; with nothing else to practise, any of them.
    const behind = db.prepare(`SELECT COUNT(*) FROM live_flashcards f WHERE f.node_id IN (${nodeIds.map(() => '?').join(',')}) AND ${NOT_PHOTO_CARD} AND NOT (${askableSql('f')}) AND (f.next_review IS NULL OR f.next_review ${rows.length ? `<= ${NOW_ISO}` : `< '${PARKED_UNTIL}'`})`).pluck().get(...nodeIds);
    return {
        nodeIds, total: rows.length,
        waiting: rows.filter(r => r.owed && !onPage(`fc-${r.id}`) && !onPage(`fcnew-${r.id}`)).length,
        missed: rows.filter(r => r.missed).map(r => r.id),
        ...(behind && { behind }),
    };
}

/**
 * The same for a course whose stream has nothing more today: its first topic
 * with cards waiting, by name. One topic at a time, so the run stays as long as
 * one topic and the next is offered after it. Null when none wait.
 */
function courseCardsLeft(projectId, focusIds, onPage) {
    const owed = db.prepare(`
        SELECT DISTINCT n.id, n.title FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
        WHERE n.project_id = ? AND COALESCE(n.status, '') <> 'skipped' AND (f.next_review IS NULL OR f.next_review <= ${NOW_ISO}) AND ${inTheStream()}
        ORDER BY n.id
    `).all(projectId);
    const place = id => { const i = focusIds.indexOf(id); return i < 0 ? focusIds.length : i; };
    for (const topic of owed.sort((a, b) => place(a.id) - place(b.id) || a.id - b.id)) {
        const left = topicCardsLeft([topic.id], onPage);
        if (left.waiting) return { ...left, title: topic.title };
    }
    return null;
}

/**
 * What the given projects hold, for saying why a stream came back empty.
 * `topics` are work leaves, `cards` every card, `open` the topics still to do,
 * `openTaught` those in a course that teaches (the only kind a model writes
 * lessons for), `cardsLeft` the cards owed that today's limits held back,
 * `cardsBehind` those owed whose picture or sound is not here.
 */
function explainEmpty(projectIds) {
    const marks = projectIds.map(() => '?').join(',');
    const count = (sql, ids = projectIds) => (ids.length
        ? db.prepare(sql.replace('%IDS%', ids.map(() => '?').join(','))).get(...ids).c
        : 0);
    // Empty phases of a course being written are not topics
    // (WAITING_CONTAINER).
    const topics = count(`SELECT COUNT(*) AS c FROM live_nodes n WHERE n.project_id IN (%IDS%) AND ${WORK_LEAF} AND NOT ${WAITING_CONTAINER}`);
    const openSql = `SELECT COUNT(*) AS c FROM live_nodes n WHERE n.project_id IN (%IDS%) AND ${OPEN_WORK_LEAF} AND NOT ${WAITING_CONTAINER}`;
    // A course the app is writing right now: its topics are on their way.
    const building = db.prepare(
        `SELECT EXISTS (SELECT 1 FROM live_projects p WHERE p.id IN (${marks}) AND p.ai_generating = 1)`,
    ).pluck().get(...projectIds) === 1;
    const open = count(openSql);
    const openTaught = count(openSql, projectIds.filter((id) => projectTeaches(id)));
    const cards = db.prepare(
        `SELECT COUNT(*) AS c FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id IN (${marks}) AND ${NOT_PHOTO_CARD}`,
    ).get(...projectIds).c;
    const owed = (those) => (cards ? cardsOwed(`n.project_id IN (${marks})`, projectIds, those) : 0);
    const cardsLeft = owed();
    return { topics, cards, open, openTaught, cardsLeft, cardsBehind: owed(NOT_PHOTO_CARD) - cardsLeft, building };
}

/**
 * The lesson parts of a topic already READ before part `beforePart`, in order:
 * what 'Show parts 1–2 again' opens. Read-only; a part swept before read parts
 * were kept is not listed.
 */
export function readLessonParts(nodeId, beforePart, { withText = true } = {}) {
    return savedLessonParts(nodeId, { read: true, before: beforePart, withText })
        .map(({ partIndex, partCount, partTitle, readAt, markdown, citations }) => ({
            partIndex, partCount, partTitle, readAt, ...(withText ? { markdown } : {}), ...(citations?.length ? { citations } : {}),
        }));
}

const isClosed = (status) => status === 'completed' || status === 'skipped';

/**
 * The topic before this one in course order, for the link at the start of its
 * first part: `{ nodeId, title }` when it has a lesson to open (read parts, or
 * any saved part once finished), else null. `leavesOf(projectId)` is the course
 * order, asked once per page.
 */
function previousTopicOf(nodeId, projectId, leavesOf) {
    const leaves = leavesOf(projectId);
    const at = leaves.findIndex(l => l.id === nodeId);
    const prev = at > 0 ? leaves[at - 1] : null;
    if (!prev) return null;
    const parts = savedLessonParts(prev.id, { read: !isClosed(prev.status), withText: false });
    return parts.length ? { nodeId: prev.id, title: prev.title } : null;
}

// How many of a finished topic's bank questions one press of Practice asks.
const PRACTICE_ROUND = 5;

// A course's next open topic outside today's focus (`composeFeed`'s courseNext).
let nextTopicStmt = null;

/**
 * Compose the next batch of feed cards.
 * excludeKeys: keys the client already holds — never re-served.
 * gate: getGateConfig() from settingsStore.js ({mode, threshold, checkPass, decayDays}).
 * lessonWrite: on a topic's own page, `feedGen.lessonWriteState(nodeId)` —
 *   whether the writer is on that topic's first lesson (`writing`) or failed
 *   at it (`failed` + `reason`). Returned as applied: null when it is not this
 *   page's topic.
 * lessonWriteOf: on the home and course streams, `(nodeId) => LessonWrite |
 *   null` for a topic whose Overview stands in for its lesson (on screen, its
 *   `read-N` held, or served on this page); the route's `streamLessonWriter`.
 *   What it answers is returned as `lessonWrites`, by topic: the page draws
 *   "Writing the lesson" in that stand-in's place.
 * nextLessonOf: on the home and course streams, `(nodeId) => LessonWrite |
 *   null` for a course's open topic whose next lesson part is still to be
 *   written (`feedGen.nextLessonWriter`). Asked only for a course whose
 *   lessons ran out on the page (its `reviews-<course>` marker, served here
 *   or held), and answered as `courseNext`: the page says there what comes
 *   next instead of a run of cards with no word on why.
 * updates: a background pull, not a page asked for by scrolling. Only new
 *   teaching of the courses already on screen: no flashcard, no course block
 *   opened, no recall round or look back. Each pull used to bring the next
 *   page of cards, so a minute of the writer's ticks loaded a day's cards
 *   nobody had scrolled to, and a lesson written next went under all of them.
 *   On an empty stream it is an ordinary first page.
 * now: the instant the recall round reads (which topics are fading, how many
 *   days ago); gates pin it, everyone else gets the real one.
 * practice: on a finished topic's page, `{ nodeId, rounds }` after the learner
 *   pressed Practice `rounds` times: that many rounds of the topic's own bank,
 *   less what the page already holds of it.
 * weakest: with `projectId`, practice from that course's weakest topics
 *   (server/weakest.js): `{ section, rounds }`, the section they are under
 *   (null: the whole course) and how many rounds the learner asked for.
 * newVersionOf: `(nodeId) => 'writing' | 'failed' | null` for a finished
 *   topic's new version (`feedGen.newVersionState`); without it, a version
 *   asked for counts as being written.
 */
export function composeFeed({ limit = 15, excludeKeys = new Set(), gate = getGateConfig(), nodeId = null, projectId = null, lessonWrite = null, lessonWriteOf = null, nextLessonOf = null, updates = false, now = new Date(), courses = [], practice = null, weakest = null, newVersionOf = null } = {}) {
    if (weakest) return weakestPage(projectId, weakest, excludeKeys, gate);
    // The learner's day as the instants it spans: every "today" counter below
    // counts what was stamped inside it (server/studyDay.js).
    const day = studyDay();
    const excluded = (key) => excludeKeys.has(key);
    const fs = getFeedSettings();
    // Three scopes, one stream: everything (no argument) by urgency; a PROJECT
    // the same way for one course; a TOPIC reads what the learner pointed at,
    // schedule ignored. (A fourth, practice of the weakest topics, holds only
    // saved questions: `weakestPage`.) A new way to start learning is a new scope here, never
    // a second composer.
    const scoped = Number.isInteger(nodeId) && nodeId > 0;
    const projectScope = !scoped && Number.isInteger(projectId) && projectId > 0 ? projectId : null;
    const { focus, projectInfos, capacity } = scoped
        ? getFocusForNode(nodeId)
        : getFocusNodes(projectScope ? { projectId: projectScope, now } : { now });
    // The topic's first lesson, while the writer is on it or after it failed.
    // Only on that topic's own page, where the page draws the lesson slot under
    // the Overview (`lessonSlot`, feedPlacement.ts). No checkpoint is served
    // meanwhile: the lesson would push it down.
    const write = scoped && lessonWrite?.nodeId === nodeId
        && focus.some(f => f.nodeId === nodeId && f.teachable) ? lessonWrite : null;
    // The same state on the home and course streams for every topic whose
    // Overview stands in for its lesson: those on screen (`read-N` held) first,
    // then those served below. Asked once per topic, never for one whose
    // checkpoint the page holds: that chapter is closed, so its lesson would
    // never be served.
    const streamWrites = {};
    const askedWrite = new Set();
    const streamWriteOf = (id) => {
        if (scoped || typeof lessonWriteOf !== 'function' || askedWrite.has(id)) return;
        if (excludeKeys.has(`checkpoint-${id}`)) return;
        askedWrite.add(id);
        const w = lessonWriteOf(id);
        if (w) streamWrites[id] = w;
    };
    for (const k of excludeKeys) {
        const m = /^read-(\d+)$/.exec(k);
        if (m) streamWriteOf(Number(m[1]));
    }

    const readyStmt = db.prepare(`
        SELECT * FROM feed_items
        WHERE node_id = ? AND status = 'ready' AND kind IN ('lesson', 'question')
        ORDER BY seq ASC
    `);
    const planStmt = db.prepare(`SELECT * FROM feed_items WHERE node_id = ? AND kind = 'plan' LIMIT 1`);
    // Kept out of readyStmt: `planDone` requires ready.length === 0, and an
    // unconsumed practice row would pin the node open and hide the checkpoint.
    const practiceStmt = db.prepare(`
        SELECT * FROM feed_items WHERE node_id = ? AND kind = 'practice' AND status = 'ready' LIMIT 1
    `);
    // Every part the learner is past, a reported one included; leaving it out
    // would hold the topic open.
    const consumedLessonsStmt = db.prepare(`
        SELECT COUNT(*) AS c FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND status = 'consumed'
    `);
    const latestQuizStmt = db.prepare(`
        SELECT id, questions FROM live_quizzes quizzes WHERE node_id = ? ORDER BY created_at DESC, id DESC LIMIT 1
    `);
    const nodeFeedEvidenceTodayStmt = db.prepare(`
        SELECT COUNT(*) AS c FROM mastery_evidence
        WHERE node_id = ? AND ${IN_DAY('created_at')} AND metadata LIKE '%"source":"feed"%'
    `);
    const notesStmt = db.prepare(`
        SELECT title, description, notes, generated_by FROM live_nodes nodes WHERE parent_id = ? AND is_note = 1 ORDER BY position ASC
    `);
    const nodeStampStmt = db.prepare('SELECT generated_by FROM live_nodes nodes WHERE id = ?');

    let anyDegradedServed = false;
    let aiEnabled = false;
    let aiModelChosen = false;
    try {
        const ai = getAISettings();
        aiEnabled = !!ai.enabled;
        aiModelChosen = !!ai.model;
    } catch { aiEnabled = false; }

    const leavesBy = new Map();
    const leavesOf = (pid) => {
        if (!leavesBy.has(pid)) leavesBy.set(pid, courseLeaves(pid));
        return leavesBy.get(pid);
    };
    const quizIdsStmt = db.prepare('SELECT id FROM live_quizzes quizzes WHERE node_id = ?');

    // The topic's own material as one reading: Overview, the learner's notes
    // and note children. Composed live, never stored; notes are read once per
    // topic.
    const notesBy = new Map();
    const notesOf = (nodeId) => {
        if (!notesBy.has(nodeId)) notesBy.set(nodeId, notesStmt.all(nodeId));
        return notesBy.get(nodeId);
    };
    const overviewOf = (f) => {
        const sections = [];
        if (f.description?.trim()) sections.push(f.description.trim());
        if (f.notes?.trim()) sections.push(`### Your notes\n\n${f.notes.trim()}`);
        for (const note of notesOf(f.nodeId)) {
            const body = [note.description, note.notes]
                .map(s => s?.trim())
                .filter(Boolean)
                .join('\n\n');
            if (body) sections.push(`### ${note.title}\n\n${body}`);
        }
        return sections.join('\n\n');
    };
    // Who wrote that reading, for its 'Written by AI' mark: `{ model }` when a
    // model wrote the Overview or a Material note (`generated_by` covers a row's
    // description; the `notes` column is the learner's), else null. A blank
    // stamp is none.
    const overviewWriterOf = (f) => {
        const stamps = [];
        if (f.description?.trim()) stamps.push(nodeStampStmt.get(f.nodeId)?.generated_by);
        for (const note of notesOf(f.nodeId)) if (note.description?.trim()) stamps.push(note.generated_by);
        const written = stamps.filter(s => typeof s === 'string' && s.trim());
        if (!written.length) return null;
        return { model: written.map(stampedModel).find(Boolean) ?? null };
    };
    const overviewCard = (f) => {
        const writtenBy = overviewWriterOf(f);
        return writtenBy ? { writtenBy } : {};
    };

    // A FINISHED (or skipped) topic opened again shows the lesson it was taught,
    // read-only: the saved parts (server/savedLessons.js), or its Overview when
    // nothing was saved. Every written part is shown; only a read one says 'Read
    // on' (LessonCard.tsx). Then a card offering Practice from the topic's bank
    // and a new version, then the checkpoint. Nothing is counted except answers
    // to Practice questions. A new version is written only on POST
    // /api/feed/nodes/:id/lesson/write; until a part's new text exists the old
    // one stays.
    const revisitQueue = (f) => {
        const cards = [];
        const parts = savedLessonParts(f.nodeId);
        const previousTopic = previousTopicOf(f.nodeId, f.projectId, leavesOf);
        parts.forEach((p, i) => {
            // Named by the stream row when it has one.
            const key = `saved-${p.feedItemId ?? `l${p.lessonId}`}`;
            if (excluded(key)) return;
            cards.push({
                key, kind: 'lesson', feedItemId: p.feedItemId, ...cardBase(f),
                lessonId: p.lessonId, rating: ratingOf(p.lessonId),
                partIndex: p.partIndex,
                partCount: p.partCount ?? parts.length,
                partTitle: p.partTitle,
                markdown: p.markdown,
                ...(p.citations ? { citations: p.citations } : {}),
                degraded: false,
                source: 'generated',
                saved: true,
                readAt: p.readAt,
                // The photos the part placed when first shown (topicPhotos.js);
                // the strip goes on the last part saved, not the last planned.
                ...lessonPhotoFields(f.nodeId, p.markdown, { partIndex: p.partIndex, partCount: parts.at(-1).partIndex }),
                ...(p.checkFault ? { checkFault: p.checkFault } : {}),
                ...(i === 0 && previousTopic ? { previousTopic } : {}),
            });
        });
        if (!parts.length) {
            const readingMd = overviewOf(f);
            const readKey = `read-${f.nodeId}`;
            if (readingMd && !excluded(readKey)) {
                cards.push({
                    key: readKey, kind: 'lesson', feedItemId: null, ...cardBase(f),
                    partIndex: 1, partCount: 1, partTitle: null,
                    markdown: readingMd,
                    degraded: true,
                    source: 'authored',
                    ...overviewCard(f),
                    saved: true,
                    readAt: null,
                    ...(previousTopic ? { previousTopic } : {}),
                });
            }
        }

        const heldSaved = new Set();
        const quizIds = new Set(quizIdsStmt.all(f.nodeId).map(r => r.id));
        let heldHere = 0;
        for (const k of excludeKeys) {
            const s = parseSavedKey(k);
            if (!s) continue;
            heldSaved.add(`${s.quizId}:${s.index}`);
            if (quizIds.has(s.quizId)) heldHere++;
        }
        // Only what a draw may hand out (questionLog.js): never a question no
        // verifier confirmed, and never one written for this page.
        const bank = drawFromNode(f.nodeId, BANK_DRAW_MAX, { exclude: heldSaved }).questions;
        const version = typeof newVersionOf === 'function' ? newVersionOf(f.nodeId)
            : newVersionPending(f.nodeId) ? 'writing' : null;
        const ownWrite = write?.nodeId === f.nodeId ? write.state : null;
        const writing = version === 'writing' || ownWrite === 'writing';
        const failed = !writing && (version === 'failed' || ownWrite === 'failed');
        // The topic edited since its lesson was written: said beside the press
        // that writes a new version.
        const changed = !writing && !failed && parts.length > 0 && lessonChanged(f.nodeId);
        const revisitKey = `revisit-${f.nodeId}${writing ? '-new' : failed ? '-failed' : changed ? '-changed' : ''}`;
        if (!excluded(revisitKey)) {
            cards.push({
                key: revisitKey, kind: 'revisit', ...cardBase(f),
                saved: parts.length,
                practice: bank.length + heldHere,
                canWrite: aiEnabled && aiModelChosen,
                writing,
                ...(failed ? { failed: true } : {}),
                ...(changed ? { changed: true } : {}),
            });
        }
        const rounds = practice?.nodeId === f.nodeId ? Math.max(0, Math.min(1000, Math.floor(practice.rounds) || 0)) : 0;
        const asked = Math.max(0, Math.min(bank.length, rounds * PRACTICE_ROUND - heldHere));
        for (const pick of bank.slice(0, asked)) {
            cards.push({
                key: `savedq-${pick.quizId}-${pick.index}`, kind: 'question', feedItemId: null, ...cardBase(f),
                question: pick.question,
                source: 'saved',
                practice: true,
            });
        }
        return { f, cards, taughtOut: true };
    };

    const nodeQueues = focus.map(f => {
        // A node with nothing to teach (an importer slice, or a project with
        // teaching off) has no material, so every path below would invent a
        // lesson. Its contribution is its flashcards, pooled below from these
        // focus nodes. No checkpoint either: a stage is proven by its cards
        // maturing.
        if (!f.teachable) return { f, cards: [], taughtOut: false, untaught: true };
        if (scoped && f.closed) return revisitQueue(f);
        const plan = planStmt.get(f.nodeId);
        const ready = readyStmt.all(f.nodeId);

        // The client already holds this topic's checkpoint: its chapter is closed,
        // and a later top-up would put 'Check yourself' under 'End of topic'.
        // Exception on the topic's own page: the closed chapter held only the
        // Overview stand-in (`read-N`), so a lesson or question written since is
        // served, only while something unheld exists. The client places these
        // before the held checkpoint (`feedPlacement.ts`). On home and course
        // streams they wait for the next load.
        const closedOverStandIn = scoped && excluded(`read-${f.nodeId}`)
            && ready.some(r => !excluded(`fi-${r.id}`));
        if (excluded(`checkpoint-${f.nodeId}`) && !closedOverStandIn) return { f, cards: [], taughtOut: false };
        const cards = [];
        let taughtOut = false;

        // The node's bank, ordered for asking, minus what the client already
        // holds. Drawn once per node and consumed as the parts go by.
        const heldSaved = new Set();
        for (const k of excludeKeys) {
            const p = parseSavedKey(k);
            if (p) heldSaved.add(`${p.quizId}:${p.index}`);
        }
        // `upToPart`: only a question whose part (bankPartLookup) is at most
        // this — the parts the learner has read by this point in the stream.
        let bankDraw = null;
        const bankCard = (upToPart = Infinity) => {
            if (!bankDraw) bankDraw = drawFromNode(f.nodeId, BANK_DRAW_MAX, { exclude: heldSaved }).questions;
            const at = bankDraw.findIndex(p => bankPartOf(p) <= upToPart);
            if (at < 0) return null;
            const [pick] = bankDraw.splice(at, 1);
            return {
                key: `savedq-${pick.quizId}-${pick.index}`, kind: 'question', feedItemId: null, ...cardBase(f),
                question: pick.question,
                source: 'saved',
            };
        };

        // Fully taught out = every planned lesson was generated AND consumed.
        const planParts = plan ? (parseJsonText(plan.content)?.parts?.length || 0) : 0;
        const consumedLessons = plan ? consumedLessonsStmt.get(f.nodeId).c : 0;
        const planDone = plan && planParts > 0
            && ready.length === 0
            && consumedLessons >= planParts;
        // Every part WRITTEN (read or waiting in this queue): the queue then ends
        // the topic so its checkpoint stands right after it. Waiting for every
        // part to be READ would put it on a later page or none.
        const planWritten = plan && planParts > 0
            && consumedLessons + ready.filter(r => r.kind === 'lesson').length >= planParts;
        const bankPartOf = bankPartLookup(parseJsonText(plan?.meta), planParts);

        // A started generation that stalled with AI off would serve nothing
        // forever; treat it as degraded.
        const stalledSequence = plan && ready.length === 0 && !planDone && !aiEnabled;
        // The writer stored the outline but not yet the lesson: the Overview
        // stands in, so a reload mid-write is not empty. Also on home/course
        // streams with AI on, which would otherwise serve nothing between
        // outline and first part and place the part after the course's cards.
        const outlineOnly = plan && ready.length === 0 && consumedLessons === 0
            && (write?.nodeId === f.nodeId || (!scoped && aiEnabled));

        if ((plan || ready.length) && !stalledSequence && !outlineOnly) {
            // AI path: serve cached cards in sequence order, with the topic's
            // bank asked after each part. After part i only what parts 1..i
            // taught (plan `bankParts`), the whole bank after the LAST part, and
            // after the part's generated question when it has one.
            const bySeq = new Map(ready.map(r => [r.seq, r]));
            const lastLessonSeq = planParts > 0
                ? planParts * 2 - 1
                : Math.max(-1, ...ready.filter(r => r.kind === 'lesson').map(r => r.seq));
            const pushBank = (n, upTo) => { for (let i = 0; i < n; i++) { const c = bankCard(upTo); if (!c) break; cards.push(c); } };
            // Only the topic's FIRST unread part can open mid-topic; any later
            // one follows a part that is in the stream already.
            let openingPart = true;
            for (const row of ready) {
                const key = `fi-${row.id}`;
                const meta = parseJsonText(row.meta) || {};
                const opensTopic = row.kind === 'lesson' && openingPart;
                if (row.kind === 'lesson') openingPart = false;
                if (!excluded(key)) {
                    if (row.kind === 'lesson') {
                        const partIndex = meta.partIndex ?? 1;
                        // The parts before this one read on an earlier visit:
                        // the stream serves only unread parts, so a resumed
                        // topic would open on 'Part 3 of 3' with no way back.
                        // Titles and dates only; the text is fetched on request
                        // (`readLessonParts`).
                        const readBefore = opensTopic && partIndex > 1
                            ? readLessonParts(f.nodeId, partIndex, { withText: false })
                            : [];
                        // A topic met for the first time, with an unspent head
                        // start, opens on ONE of its own tap questions, asked
                        // before the part is shown and never counted
                        // (server/lessonPrompts.js).
                        const preQuestions = opensTopic && partIndex === 1 && consumedLessons === 0
                            ? preQuestionsFor(f.nodeId, ready, { exclude: heldSaved })
                            : null;
                        const previousTopic = partIndex === 1 ? previousTopicOf(f.nodeId, f.projectId, leavesOf) : null;
                        const citations = readCitations(meta.citations);
                        cards.push({
                            key, kind: 'lesson', feedItemId: row.id, ...cardBase(f),
                            partIndex,
                            partCount: meta.partCount ?? 1,
                            partTitle: meta.partTitle || null,
                            markdown: row.content,
                            ...ratingFields(f.nodeId, (row.seq + 1) / 2, row.content),
                            // Each marked sentence and the words that support it (passageLinks.js).
                            ...(citations ? { citations } : {}),
                            degraded: false,
                            source: 'generated',
                            // A topic learned by sight: the photos this part
                            // places, and the ones no part does (topicPhotos.js).
                            ...lessonPhotoFields(f.nodeId, row.content, { partIndex, partCount: meta.partCount ?? 1 }),
                            ...(readBefore.length ? { readBefore } : {}),
                            ...(preQuestions ? { preQuestions } : {}),
                            ...(previousTopic ? { previousTopic } : {}),
                            // The learner may put the part in their own words
                            // and have it marked: only with a model to mark it.
                            ...(aiEnabled && aiModelChosen ? { explainBack: true } : {}),
                            // Served after every rewrite still failed a truth
                            // check (feedGen): the card says so rather than
                            // passing for checked. Formatting faults are not
                            // the learner's concern and are not surfaced.
                            ...(meta.unresolvedFault?.stage === 'math' ? { checkFault: 'math' }
                                : meta.unresolvedFault?.stage === 'fact' ? { checkFault: 'fact' }
                                : meta.unresolvedFault?.stage === 'visual-dispute' ? { checkFault: 'visual' } : {}),
                        });
                    } else {
                        const q = parseJsonText(row.content);
                        if (gradableQuestion(q)) {
                            cards.push({
                                key, kind: 'question', feedItemId: row.id, ...cardBase(f),
                                question: q,
                                source: 'generated',
                            });
                        }
                    }
                }
                // After a lesson part whose generated question is not in the
                // ready set, the bank asks; after a generated question, one
                // more. Only from the parts read so far.
                const part = Math.ceil(row.seq / 2);
                const upTo = row.seq >= lastLessonSeq ? Infinity : part;
                if (row.kind === 'lesson' && row.seq % 2 === 1 && !bySeq.has(row.seq + 1)) pushBank(BANK_PER_PART, upTo);
                else if (row.kind === 'question') pushBank(BANK_BESIDE_GENERATED, upTo);
            }
            taughtOut = !!planWritten;
        } else {
            // Degraded path (AI off, or content not generated yet): the node's
            // own material plus saved quiz questions, composed live, never
            // stored.
            const readingMd = overviewOf(f);
            const readKey = `read-${f.nodeId}`;
            if (readingMd && !excluded(readKey)) {
                const previousTopic = previousTopicOf(f.nodeId, f.projectId, leavesOf);
                cards.push({
                    key: readKey, kind: 'lesson', feedItemId: null, ...cardBase(f),
                    partIndex: 1, partCount: 1, partTitle: null,
                    markdown: readingMd,
                    degraded: true,
                    source: 'authored',
                    ...overviewCard(f),
                    ...(previousTopic ? { previousTopic } : {}),
                });
                anyDegradedServed = true;
                if (aiEnabled) streamWriteOf(f.nodeId);
            }
            // Saved questions are drawn by the log, not from the head of the
            // newest row.
            const quiz = latestQuizStmt.get(f.nodeId);
            if (quiz && nodeFeedEvidenceTodayStmt.get(f.nodeId, day.start, day.end).c < NODE_QUESTIONS_PER_DAY) {
                for (let i = 0; i < 2; i++) {
                    const c = bankCard();
                    if (!c) break;
                    cards.push(c);
                    anyDegradedServed = true;
                }
            }
            // Degraded taught-out: with AI off this is the whole topic, so its
            // checkpoint follows; with AI on, lessons are still coming.
            taughtOut = (cards.length === 0 || !aiEnabled) && (!!readingMd || !!quiz);
            // The lesson is on its way, or failed and is offered again (Try
            // again on the page): either way the topic is not over.
            if (write && write.nodeId === f.nodeId) taughtOut = false;
            // So on a stream drawing it as "Writing the lesson": a checkpoint
            // there would close the chapter over a lesson not written yet, and
            // the stream serves nothing more of a closed chapter.
            if (streamWrites[f.nodeId]) taughtOut = false;
        }

        // Paper practice goes LAST in the node's queue, before the checkpoint.
        // Served on both paths: the exercise and its solution are already written,
        // and self-marking needs no model.
        //
        // `reference_solution` is deliberately NOT on the card: it is the answer
        // key. It is fetched only once the learner submits or asks to self-mark.
        const practiceRow = fs.practice ? practiceStmt.get(f.nodeId) : null;
        if (practiceRow) {
            const key = `fi-${practiceRow.id}`;
            const exercise = parseJsonText(practiceRow.content);
            const reading = heldReading(practiceRow.meta);
            if (exercise && Array.isArray(exercise.rubric) && !excluded(key)) {
                cards.push({
                    key, kind: 'practice', feedItemId: practiceRow.id, ...cardBase(f),
                    mode: exercise.mode === 'photo' ? 'photo' : 'document',
                    // Both fall back to '' (`types.ts` declares strings).
                    brief: exercise.brief || '',
                    materials: exercise.materials || '',
                    rubric: exercise.rubric.map(r => ({ id: r.id, point: r.point, weight: r.weight })),
                    // Its worked solution was never confirmed (server/questionTrust.js),
                    // so a mark on it writes no evidence, and the card tells the learner
                    // before they start. A flag only: the stamp's reason is ours.
                    ...(exercise.unverified ? { unchecked: true } : {}),
                    // What a photo of the work could not show (server/paperReading.js).
                    ...(reading ? { unread: reading.open } : {}),
                });
            }
        }

        return { f, cards, taughtOut };
    });

    const checkpointCard = (f) => {
        const key = `checkpoint-${f.nodeId}`;
        if (excluded(key)) return null;
        const daysLeft = f.pace?.deadline ? daysUntil(f.pace.deadline) : null;
        return {
            key, kind: 'checkpoint', ...cardBase(f),
            ...checkpointFacts(f.nodeId, gate),
            scheduledEnd: f.scheduledEnd,
            isOverdue: f.isOverdue,
            deadline: daysLeft != null ? { daysLeft, paceStatus: f.pace?.paceStatus || null } : null,
        };
    };

    // `stability IS NOT NULL` on every 'today' counter: a review done in this
    // app goes through FSRS and writes it, while the Anki importer stamps
    // `last_reviewed` without it (decks.js `introducedToday`). Without it
    // imported cards eat the day's review budget.
    const reviewsToday = db.prepare(`
        SELECT COUNT(*) AS c FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
        ${ACTIVE_PROJECT_JOIN}
        WHERE ${IN_DAY('f.last_reviewed')} AND f.stability IS NOT NULL
    `).get(day.start, day.end).c;
    const dueBudget = Math.max(0, fs.dueReviewsPerDay - reviewsToday);
    const focusIds = focus.map(f => f.nodeId);
    const inFocus = `f.node_id IN (${focusIds.map(() => '?').join(',')})`;
    // Scoped: only the studied topics' own cards, never an empty IN (). A
    // PROJECT's stream takes that project's due cards wherever they sit: the
    // course owes the review, not the focus window.
    const dueWhere = scoped ? `AND ${inFocus}` : projectScope ? 'AND n.project_id = ?' : '';
    const dueArgs = scoped ? focusIds : projectScope ? [projectScope] : [];
    const dueRows = dueBudget > 0 && (!scoped || focusIds.length) ? db.prepare(`
        SELECT f.*, n.title AS node_title, n.project_id,
               p.name AS project_name, p.color AS project_color
        FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
        ${ACTIVE_PROJECT_JOIN}
        WHERE ${reviewDue('f')} AND ${inTheStream()}
        ${dueWhere}
        ORDER BY f.next_review ASC, f.difficulty DESC
        LIMIT ?
    `).all(...dueArgs, dueBudget) : [];

    // Cards introduced today per project, from the review log as the deck
    // screen counts it (`introducedToday` in decks.js). Not `review_count = 1`:
    // the learning ladder answers a new card twice before it graduates.
    // `state_before = 0` is FSRS New; `source = 'app'` keeps imported Anki
    // revlog out.
    const introducedByProject = new Map(db.prepare(`
        SELECT n.project_id AS pid, COUNT(DISTINCT r.card_id) AS c
        FROM review_log r
        JOIN live_flashcards f ON f.id = r.card_id
        JOIN live_nodes n ON n.id = f.node_id
        WHERE r.source = 'app' AND r.state_before = 0 AND ${IN_DAY('r.reviewed_at')}
        GROUP BY n.project_id
    `).all(day.start, day.end).map(r => [r.pid, r.c]));

    // Every project's new-card rate comes from `getNewPerDay` (decks.js), so the
    // home feed and the project screen ration alike: the project's own setting,
    // else a default by origin (Anki's 20 for an import, the
    // `feed_new_per_project` dial for cards written here).
    // None on a day off or while catching up (server/catchUp.js).
    const newWait = newCardsWait({ now });
    const newBudgetFor = new Map();
    const newBudget = (pid) => {
        if (!newBudgetFor.has(pid)) newBudgetFor.set(pid, newWait ? 0 : getNewPerDay(pid));
        return newBudgetFor.get(pid);
    };
    const candidates = focusIds.length ? db.prepare(`
        SELECT f.*, n.title AS node_title, n.project_id,
               p.name AS project_name, p.color AS project_color
        FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
        ${ACTIVE_PROJECT_JOIN}
        WHERE f.next_review IS NULL AND ${inTheStream()} AND f.node_id IN (${focusIds.map(() => '?').join(',')})
        ORDER BY n.project_id ASC, f.id ASC
    `).all(...focusIds) : [];
    // After the focus topics' own: unseen cards of a topic finished RECENTLY
    // (RECENTLY_FINISHED_DAYS) or given cards recently, which would otherwise
    // never start once the topic leaves focus. Same course budget. Not on a
    // topic's own page. At most RECENT_CARDS_READ per course are read per page.
    if (!scoped) {
        const since = new Date(now.getTime() - RECENTLY_FINISHED_DAYS * 86400000).toISOString();
        candidates.push(...db.prepare(`
            SELECT * FROM (
                SELECT f.*, n.title AS node_title, n.project_id,
                       p.name AS project_name, p.color AS project_color,
                       n.completed_at AS recent_completed_at,
                       ROW_NUMBER() OVER (PARTITION BY n.project_id ORDER BY n.completed_at DESC, f.id ASC) AS recent_rank
                FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
                ${ACTIVE_PROJECT_JOIN}
                WHERE f.next_review IS NULL AND ${inTheStream()} AND n.status = 'completed'
                  AND (julianday(n.completed_at) >= julianday(?) OR julianday(f.created_at) >= julianday(?))
                  ${projectScope ? 'AND n.project_id = ?' : ''}
                  ${focusIds.length ? `AND f.node_id NOT IN (${focusIds.map(() => '?').join(',')})` : ''}
            ) WHERE recent_rank <= ?
            ORDER BY project_id ASC, recent_completed_at DESC, id ASC
        `).all(since, since, ...(projectScope ? [projectScope] : []), ...focusIds, RECENT_CARDS_READ)
            .map(row => { delete row.recent_rank; delete row.recent_completed_at; return row; }));
    }
    const newRows = [];
    const used = new Map();
    for (const row of candidates) {
        const count = used.get(row.project_id) ?? (introducedByProject.get(row.project_id) || 0);
        if (count >= newBudget(row.project_id)) continue;
        used.set(row.project_id, count + 1);
        newRows.push(row);
    }

    const due = dueRows
        .map(r => ({ key: `fc-${r.id}`, kind: 'flashcard', card: r, isNew: false }))
        .filter(c => !excluded(c.key));
    const news = newRows
        .map(r => ({ key: `fcnew-${r.id}`, kind: 'flashcard', card: r, isNew: true }))
        .filter(c => !excluded(c.key));

    // The stream is one course at a time: a course's whole share of the day, then
    // the next course's. A share is what that course's own page serves, in order:
    // look back, recall round, its topics each to their checkpoint with its cards
    // between, then the rest of its cards. Mixing courses buys no discrimination;
    // the interleave within a course stays. A course's or topic's page is one
    // block.
    //
    // Course order: the focus order, then any other course with cards owed or
    // topics fading.
    const homeStream = !scoped && !projectScope;
    // The blocks the client holds, in its order (`courses`). The current one
    // goes first even if finishing a topic lowered its urgency; a course the
    // client moved on from comes last, only with work that arrived since.
    const held = homeStream ? courses.filter(id => Number.isInteger(id) && id > 0) : [];
    const opened = new Set(held);
    const current = held.length ? held[held.length - 1] : null;
    const urgencyOrder = [...new Set([
        ...nodeQueues.map(q => q.f.projectId),
        ...projectInfos.map(i => i.project.id),
        ...[...due, ...news].map(c => c.card.project_id),
    ])];
    // Ahead of it: a course whose page holds a stand-in (`read-N`) whose lesson
    // has landed. The page waits there on 'Writing the lesson'; behind another
    // block the slot would turn back into the Overview.
    const landed = new Set(nodeQueues
        .filter(q => excluded(`read-${q.f.nodeId}`) && q.cards.some(c => c.kind === 'lesson' && !c.degraded))
        .map(q => q.f.projectId));
    const blockOrder = [...new Set([
        ...urgencyOrder.filter(id => landed.has(id)),
        ...urgencyOrder.filter(id => id === current),
        ...urgencyOrder.filter(id => !opened.has(id)),
        ...urgencyOrder.filter(id => opened.has(id) && id !== current),
    ])];
    // A background pull (`updates`) serves only the courses on screen, and
    // only their teaching. On an empty stream it is an ordinary first page.
    const teachingOnly = updates && !scoped && (homeStream ? held.length > 0 : excludeKeys.size > 0);
    const courseOnScreen = (pid) => !homeStream || opened.has(pid);
    const poolsBy = (cards) => {
        const by = new Map();
        for (const c of cards) {
            if (!by.has(c.card.project_id)) by.set(c.card.project_id, []);
            by.get(c.card.project_id).push(c);
        }
        return by;
    };
    const dueBy = poolsBy(due);
    const newsBy = poolsBy(news);

    // Review round: a course's block OPENS with one recall question from each
    // fading topic, at most `recallPerBatch`, each the topic's first pick by
    // difficulty (`recallOrder`). Cards carry `review`. One round per course per
    // visit, when its block opens; a topic that fades later waits for the next
    // visit. Never longer than the page. A topic's own page has no `projectInfos`,
    // so it carries none.
    const openingPage = excludeKeys.size === 0;
    const roundHeld = [...excludeKeys].some(k => String(k).startsWith('recall-'));
    const roundSize = Math.min(fs.recallPerBatch, limit);
    const opensHere = (pid) => (homeStream
        ? (openingPage || held.length > 0) && !opened.has(pid)
        : openingPage);
    // Asked once per course per page: `exhausted` asks again for the blocks the
    // page stopped before, and a failing course is warned about once.
    const perCourse = (fn) => {
        const seen = new Map();
        return (pid) => {
            if (!seen.has(pid)) seen.set(pid, fn(pid));
            return seen.get(pid);
        };
    };
    const roundFor = perCourse((pid) => {
        const info = projectInfos.find(i => i.project.id === pid);
        if (!info || roundSize <= 0) return [];
        let ghosts = [];
        try {
            ghosts = getGhostQuestions(pid, roundSize, gate.decayDays, now, { perTopic: 1 });
        } catch (err) {
            // The other courses' reviews still go out; this one's failure is said.
            console.warn(`[feed] recall round left out project ${pid}: ${err?.message ?? err}`);
            return [];
        }
        // Byte order, as the SQL that listed the course's topics sorted them.
        // A topic that slipped on a look back first (fading.js SLIPPED_TOPIC).
        const stamp = (g) => String(g.lastUpdated ?? '');
        ghosts.sort((a, b) => (b.slipped - a.slipped)
            || (stamp(a) < stamp(b) ? -1 : stamp(a) > stamp(b) ? 1 : 0) || a.nodeId - b.nodeId);
        return ghosts.slice(0, roundSize).map(ghost => {
            const pick = ghost.picks[0];
            let daysSince = null;
            const ts = ghost.lastUpdated ? Date.parse(`${String(ghost.lastUpdated).replace(' ', 'T')}Z`) : NaN;
            if (Number.isFinite(ts)) daysSince = Math.max(0, Math.floor((now.getTime() - ts) / 86400000));
            return {
                // The question's position in its own row: what an answer is
                // recorded against (`bankRefOfFeedKey`).
                key: `recall-${ghost.nodeId}-${pick.quizId}-${pick.index}`,
                kind: 'recall',
                review: true,
                nodeId: ghost.nodeId,
                projectId: pid,
                projectName: info.project.name,
                projectColor: info.project.color,
                nodeTitle: ghost.title,
                daysSince,
                slipped: ghost.slipped,
                quizId: pick.quizId,
                question: { ...pick.question, quizIndex: pick.index },
            };
        });
    });

    // Look back (server/lookBack.js): every couple of weeks or when a phase
    // closes, a block opens with an offer (ten questions from what the course
    // taught, or the full mock before a real exam). Ahead of the recall round,
    // same slot and rules, one card per visit. One tap clears it; nothing waits
    // on it.
    let offerOpen = !scoped && ![...excludeKeys].some(k => String(k).startsWith('lookback-'));
    const offerFor = perCourse((pid) => {
        const info = projectInfos.find(i => i.project.id === pid);
        if (!info) return null;
        let offer = null;
        try {
            offer = lookBackOffer(pid, { now });
        } catch (err) {
            console.warn(`[feed] look back left out project ${pid}: ${err?.message ?? err}`);
        }
        return offer && {
            key: `lookback-${pid}`,
            kind: 'lookback',
            projectId: pid,
            projectName: info.project.name,
            projectColor: info.project.color,
            offer,
        };
    });

    // --- What comes after a course's lessons ---------------------------------
    // The course's next open topic outside today's focus: planned for a later
    // day, or past the focus window's share. Its date only when it is ahead.
    const today = studyToday({ now });
    nextTopicStmt ??= db.prepare(`
        SELECT n.id, n.title, n.role, n.scheduled_start
        FROM plan_nodes n
        WHERE n.project_id = ? AND ${OPEN_LEAF} AND NOT ${WAITING_CONTAINER}
        ORDER BY CASE WHEN n.scheduled_start IS NULL THEN 1 ELSE 0 END, n.scheduled_start ASC, n.id ASC
    `);
    const focusIdSet = new Set(focus.map(f => f.nodeId));
    const nextTopicOf = perCourse((pid) => {
        if (!projectTeaches(pid)) return null;
        const row = nextTopicStmt.all(pid).find(r => r.role !== 'pagination' && !focusIdSet.has(r.id));
        return row ? { nodeId: row.id, title: row.title, date: row.scheduled_start > today ? row.scheduled_start : null } : null;
    });
    // A course with a topic still to teach: today's, or a later one.
    const teachesCourse = (pid) => focus.some(f => f.projectId === pid && f.teachable && !f.closed) || nextTopicOf(pid) != null;
    // What the page says at a course's marker: the next lesson part being
    // written (or why not), else the next topic and its day. Not for a topic
    // drawn as 'Writing the lesson': its slot says that.
    const nextFor = (pid) => {
        for (const f of focus) {
            if (f.projectId !== pid || !f.teachable || f.closed || streamWrites[f.nodeId]) continue;
            if (excluded(`checkpoint-${f.nodeId}`)) continue;
            const w = typeof nextLessonOf === 'function' ? nextLessonOf(f.nodeId) : null;
            if (w) return { ...w, nodeId: f.nodeId, title: f.title };
        }
        const later = nextTopicOf(pid);
        return later ? { state: 'later', ...later } : null;
    };

    const items = [];
    // Second goes at questions missed in the feed (server/reask.js), each in its
    // course's block among the other cards: never close under its miss, at most
    // REASK_PER_PAGE a page, REASK_GAP cards apart. A finished topic's own page
    // shows its lesson only.
    const reasksBy = new Map();
    try {
        const nodeIds = scoped ? focus.filter(f => !f.closed).map(f => f.nodeId) : null;
        for (const miss of dueReasks({ nodeIds, projectId: projectScope, now })) {
            if (excluded(`reask-${miss.row.id}`)) continue;
            if (!reasksBy.has(miss.projectId)) reasksBy.set(miss.projectId, []);
            reasksBy.get(miss.projectId).push(miss);
        }
    } catch (err) {
        console.warn(`[feed] missed questions left out: ${err?.message ?? err}`);
    }
    // A lesson part waits for its own question first, one still being written
    // too. The last part of another course is that course's to finish.
    let heldLesson = null;
    const afterLesson = (pid) => {
        if (items.length) return items.at(-1).kind === 'lesson' && items.at(-1).projectId === pid;
        const [, held] = /^fi-(\d+)$/.exec([...excludeKeys].at(-1) ?? '') ?? [];
        return !!held && !!(heldLesson ??= db.prepare(`
            SELECT 1 FROM feed_items f JOIN live_nodes n ON n.id = f.node_id
            WHERE f.id = ? AND f.kind = 'lesson' AND n.project_id = ?
        `)).get(Number(held), pid);
    };
    /** The first of a course's second goes that may stand after the cards so far, or -1. */
    const reaskFor = (pid) => {
        const list = reasksBy.get(pid);
        if (!list?.length || afterLesson(pid)) return -1;
        const above = [...excludeKeys, ...items.map(i => i.key)];
        if (above.slice(-REASK_GAP).some(k => String(k).startsWith('reask-'))) return -1;
        return list.findIndex(miss => gapAfter(miss, above, now));
    };
    // The blocks this page reached; one it stopped before is still to come.
    const visited = new Set();
    for (const pid of blockOrder) {
        if (items.length >= limit) break;
        if (teachingOnly && !courseOnScreen(pid)) continue;
        const head = [];
        const opens = !teachingOnly && opensHere(pid);
        const offer = opens && offerOpen ? offerFor(pid) : null;
        if (offer) head.push(offer);
        if (opens) head.push(...roundFor(pid));
        // A round is asked as one, under one header: never cut across pages.
        // The page ends before the block instead, and the next one opens it.
        if (head.length && items.length && items.length + head.length > limit) break;
        if (offer) offerOpen = false;
        items.push(...head);
        visited.add(pid);

        const queues = nodeQueues.filter(q => q.f.projectId === pid);
        const dueHere = dueBy.get(pid) ?? [];
        const newsHere = newsBy.get(pid) ?? [];
        let queueIdx = 0;
        let sinceFlash = 0;
        let flashInterval = 3;
        let flashSlot = 0;

        const pushFlash = () => {
            if (teachingOnly) return false;
            flashSlot++;
            const pick = (flashSlot % 3 === 0 && newsHere.length) ? newsHere.shift() : (dueHere.shift() || newsHere.shift());
            if (!pick) return false;
            items.push(pick);
            sinceFlash = 0;
            flashInterval = flashInterval === 3 ? 4 : 3;
            return true;
        };

        const pushReask = (room = limit) => {
            if (teachingOnly || items.length >= room) return false;
            if (items.filter(i => i.kind === 'reask').length >= REASK_PER_PAGE) return false;
            const at = reaskFor(pid);
            if (at < 0) return false;
            items.push(reaskCard(reasksBy.get(pid).splice(at, 1)[0]));
            sinceFlash = 0;
            return true;
        };

        while (items.length < limit && queueIdx < queues.length) {
            const queue = queues[queueIdx];
            if (queue.cards.length === 0) {
                if (queue.taughtOut) {
                    // Inside the chapter, with room left for its checkpoint.
                    pushReask(limit - 1);
                    // The topic's own new cards come BEFORE its checkpoint, the
                    // chapter's end. Not on a teaching-only pull: they come as the
                    // reader scrolls.
                    for (let i = 0; !teachingOnly && i < newsHere.length && items.length < limit - 1;) {
                        if (newsHere[i].card.node_id === queue.f.nodeId) items.push(...newsHere.splice(i, 1));
                        else i++;
                    }
                    const cp = checkpointCard(queue.f);
                    if (cp) items.push(cp);
                }
                queue.reached = true;
                queueIdx++;
                continue;
            }
            items.push(queue.cards.shift());
            sinceFlash++;
            // A part may have more than one question; a second go follows the last.
            const partOpen = queue.cards[0]?.kind === 'question';
            if (sinceFlash >= flashInterval && (partOpen || !pushReask()) && (dueHere.length || newsHere.length)) pushFlash();
        }
        pushReask();

        // Teaching exhausted: the rest of this course's cards close its block. A
        // course that teaches opens that run with a marker, once per stream,
        // saying what comes next (`courseNext`). It never ends a page alone:
        // with no room for a card after it, the page ends before it.
        if (teachingOnly) continue;
        const markerKey = `reviews-${pid}`;
        if (!scoped && (dueHere.length || newsHere.length) && !excluded(markerKey) && teachesCourse(pid)) {
            // (A page of one is never empty for it: that page would be served forever.)
            if (items.length && items.length > limit - 2) break;
            const info = projectInfos.find(i => i.project.id === pid)?.project;
            const pooled = (dueHere[0] ?? newsHere[0]).card;
            items.push({
                key: markerKey, kind: 'reviews', projectId: pid,
                projectName: info?.name ?? pooled.project_name ?? '',
                projectColor: info?.color ?? pooled.project_color ?? null,
            });
        }
        while (items.length < limit && (dueHere.length || newsHere.length)) {
            if (!pushFlash()) break;
            pushReask();
        }
    }

    // With AI on and no model chosen, nothing is being prepared. The home feed
    // draws its own setup card; a topic's or course's feed gets this one line.
    if (write || Object.keys(streamWrites).length) {
        // The page already says the lesson is being written, or why not.
    } else if (anyDegradedServed && !excluded('notice-ai') && aiEnabled && !aiModelChosen) {
        if (scoped || projectScope) items.unshift({ key: 'notice-ai', kind: 'notice', message: 'New lessons need an AI model. Everything already here keeps working.' });
    } else if (anyDegradedServed && !excluded('notice-ai') && (openingPage || !homeStream)) {
        // On Today only at the top: a later page's head lands inside the
        // course block the reader is in and would cut it in two.
        items.unshift({
            key: 'notice-ai', kind: 'notice',
            message: aiEnabled
                ? "Personalized lessons are being prepared in the background — meanwhile the feed serves each topic's overview and saved questions."
                : 'AI is off: the feed shows lessons already written, your notes, saved questions and reviews. Turn it on in Settings → AI & Models for new lessons.',
        });
    }
    // An empty stream is explained only when there ARE projects (zero projects
    // lets the client show 'create a project'). A scoped feed draws its own end
    // state. 'All caught up' is claimed only when there is work and all of it is
    // closed. A look back offer alone is no stream. A teaching-only pull that
    // found none is not an empty stream.
    const offers = items.filter(i => i.kind === 'lookback');
    if (!scoped && !teachingOnly && items.length === offers.length && projectInfos.length > 0) {
        const { topics, cards, open, openTaught, cardsLeft, cardsBehind, building } = explainEmpty(projectInfos.map(i => i.project.id));
        // First page: the learner holds nothing yet. Later, an empty draw means
        // they hold everything.
        const firstPage = excludeKeys.size === 0;
        if (topics === 0 && cards === 0) {
            // A course being written has no topics only until its first land.
            // Today draws its 'Start here' card and a course's stream its own
            // empty state.
            if (!building && !excluded('notice-empty')) {
                items.push({
                    key: 'notice-empty', kind: 'notice',
                    message: projectScope
                        ? 'This course has no topics yet — add some from its Outline tab.'
                        : 'None of your courses has any topics yet — open one and add some from its Outline tab.',
                });
            }
        } else if (openTaught > 0) {
            // Topics a model would teach and nothing to show for them yet: what
            // is missing is the model, or time.
            if (excluded('notice-ai')) {
                // said already
            } else if (!aiEnabled) {
                items.push({
                    key: 'notice-ai', kind: 'notice',
                    message: 'AI is off: the feed shows lessons already written, your notes, saved questions and reviews. Turn it on in Settings → AI & Models for new lessons.',
                });
            } else if (!aiModelChosen) {
                items.push({ key: 'notice-ai', kind: 'notice', message: 'New lessons need an AI model. Everything already here keeps working.' });
            } else if (firstPage && !building) {
                // While a course is written, Today's 'Start here' card already
                // says the first lesson is coming; this would say it twice.
                items.push({
                    key: 'notice-ai', kind: 'notice',
                    message: "Personalized lessons are being prepared in the background — meanwhile the feed serves each topic's overview and saved questions.",
                });
            }
        } else if (cardsLeft > 0) {
            // Cards still owed that today's limits held back: a deck past its
            // new cards for the day is not a finished deck.
            if (!excluded('notice-today')) {
                items.push({ key: 'notice-today', kind: 'notice', message: reviewGate({ now }).off ? 'Nothing is planned and your reviews wait.' : "That's today's cards done — more come back tomorrow." });
            }
        } else if (open > 0 || cardsBehind > 0) {
            // Cards that wait for their files, or open topics nobody will write lessons for (the course does not
            // teach) and nothing of theirs to serve. Not finished either.
            if (firstPage && !excluded('notice-clear') && !offers.length) {
                items.push({
                    key: 'notice-clear', kind: 'notice',
                    message: cardsBehind > 0 ? 'Cards that ask with a picture or a sound wait for your computer.' : projectScope
                        ? "That's everything this course has ready right now."
                        : "That's everything for now — come back later or open a course to go deeper.",
                });
            }
        } else if (!excluded('notice-clear') && !roundHeld && !offers.length) {
            // Not under a review round the learner still holds, nor a look back
            // offered: "no review is due" would sit below the questions it says
            // are not there.
            items.push({
                key: 'notice-clear', kind: 'notice',
                message: projectScope
                    ? "You're all caught up in this course — every topic is finished and no review is due."
                    : "You're all caught up — nothing scheduled, no reviews due. Open a course to get ahead.",
            });
        }
    }

    // A block the page stopped before still opens a round when the next page
    // asks, and a taught-out topic the page never reached still owes its
    // checkpoint: the stream is not over while either would come.
    const poolsEmpty = (by) => [...by.values()].every(list => list.length === 0);
    const exhausted = nodeQueues.every(q => q.cards.length === 0)
        && !nodeQueues.some(q => q.taughtOut && !q.reached && !excluded(`checkpoint-${q.f.nodeId}`))
        && poolsEmpty(dueBy) && poolsEmpty(newsBy)
        && !blockOrder.some(pid => reaskFor(pid) >= 0)
        && !blockOrder.some(pid => !visited.has(pid) && opensHere(pid)
            && ((offerOpen && offerFor(pid)) || roundFor(pid).length > 0));

    // Head starts for topics on screen, keyed by node id rather than copied onto
    // every card. Two sources, one banner (HeadStartBanner): a proven twin
    // elsewhere, and a placement answer. `review` says the topic's lessons were
    // planned as a short review (headStart.js).
    const onScreen = items.map(i => i.nodeId).filter(Boolean);
    const transfers = getTransferInfoMap(onScreen);
    const placements = getPlacementInfoMap(onScreen);
    const reviews = reviewPlanned(onScreen);
    for (const map of [transfers, placements]) {
        for (const id of Object.keys(map)) map[id].review = reviews.has(Number(id));
    }

    // `capacity`: the library's week this stream was ranked by, for the
    // header built in the same request (null on one course or one topic).
    // What comes next at each course's marker: on this page or held. Asked
    // again on every page and pull, so the marker follows the writer.
    const courseNext = {};
    if (!scoped) {
        const marked = new Set(items.filter(c => c.kind === 'reviews').map(c => c.projectId));
        for (const k of excludeKeys) {
            const m = /^reviews-(\d+)$/.exec(k);
            if (m) marked.add(Number(m[1]));
        }
        for (const pid of marked) {
            const next = nextFor(pid);
            if (next) courseNext[pid] = next;
        }
    }

    const onPage = key => excludeKeys.has(key) || items.some(c => c.key === key);
    const topicCards = scoped ? (focusIds.length ? topicCardsLeft(focusIds, onPage) : null)
        : projectScope && exhausted ? courseCardsLeft(projectScope, focusIds, onPage) : null;

    return { items, exhausted, topics: topicUuids(items), transfers, placements, lessonWrite: write, lessonWrites: streamWrites, courseNext, capacity: capacity ?? null, topicCards };
}

/** The model named by a row's `generated_by`: `aiProvenance()` JSON or a bare id. */
function stampedModel(s) {
    let v = s.trim();
    if (v.startsWith('{')) { try { v = JSON.parse(v)?.model; } catch { v = null; } }
    return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/**
 * A page of practice from a course's weakest topics: saved questions only, in
 * one mixed set. A whole round fits any page, so the page is always the last
 * one until the learner asks for another round. Each question brings its topic's
 * Overview, offered under a miss: no model is needed to read it.
 */
function weakestPage(projectId, { section = null, rounds = 1 }, excludeKeys, gate) {
    const held = new Set();
    for (const key of excludeKeys) {
        const s = parseSavedKey(key);
        if (s) held.add(`${s.quizId}:${s.index}`);
    }
    const course = db.prepare('SELECT id, name, color FROM live_projects WHERE id = ?').get(projectId);
    const { questions, left, title, topics } = weakestRound(projectId, { section, rounds, held, gate });
    const topicRow = db.prepare('SELECT description, generated_by FROM live_nodes nodes WHERE id = ?');
    const overviewOf = (nodeId) => {
        const { description, generated_by: stamp } = topicRow.get(nodeId) ?? {};
        if (!description?.trim()) return {};
        return { overview: { markdown: description.trim(), ...(stamp?.trim() ? { writtenBy: { model: stampedModel(stamp) } } : {}) } };
    };
    const items = questions.map(({ quizId, index, question, nodeId, nodeTitle }) => ({
        key: `savedq-${quizId}-${index}`, kind: 'question', feedItemId: null,
        nodeId, projectId, projectName: course?.name, projectColor: course?.color, nodeTitle,
        question,
        source: 'saved',
        practice: true,
        mixed: true,
        ...overviewOf(nodeId),
    }));
    return {
        items, exhausted: true, topics: topicUuids(items), transfers: {}, placements: {},
        lessonWrite: null, lessonWrites: {}, courseNext: {}, capacity: null, topicCards: null,
        weakest: { section, title, topics, left },
    };
}

/** The uuid of every topic on the page, by number: an answer kept by a page with no connection names its topic by both (server/answerTime.js). */
function topicUuids(items) {
    const uuidOf = db.prepare('SELECT uuid FROM live_nodes nodes WHERE id = ?').pluck();
    const ids = new Set(items.map(i => i.nodeId ?? i.card?.node_id).filter(Boolean));
    return Object.fromEntries([...ids].map(id => [id, uuidOf.get(id)]));
}

/**
 * The topics the plan has for today, course by course, each course in the order
 * it is taught. As many as `/api/today` counts and as a phone's reminder and
 * widget say (`topicsPlanned`, dueTimes.js), so the page they open names them.
 */
function topicsToday(today) {
    const rows = db.prepare(`
        SELECT n.id AS nodeId, n.title, n.project_id AS projectId, p.name AS project
        FROM plan_nodes n
        ${ACTIVE_PROJECT_JOIN}
        WHERE ${PLANNED_WORK} AND n.scheduled_start <= ? AND n.scheduled_end >= ?
        ORDER BY p.position ASC, p.created_at ASC, p.id ASC
    `).all(today, today);
    const courses = Map.groupBy(rows, r => r.projectId);
    return [...courses].flatMap(([projectId, topics]) => {
        const place = new Map(getOrderedLeaves(projectId).map((leaf, i) => [leaf.id, i]));
        return topics.sort((a, b) => place.get(a.nodeId) - place.get(b.nodeId));
    });
}

/** Slim header for the feed shell: today's activity, today's topics, catch-up state, deadline chip. */
/**
 * @param {{ capacity?: ReturnType<typeof libraryCapacity>|null, plan?: boolean }} [opts]
 *   `capacity`: the library's week when the caller has it. `plan: false` returns the
 *   day's numbers only.
 */
export function buildFeedHeader({ capacity = null, plan = true } = {}) {
    const day = studyDay();
    const today = day.date;

    // Every number is scoped to ACTIVE projects, like the modal the chips open
    // (`buildTodayActivity` in today.js). Otherwise archiving a course leaves a chip
    // counting work the list no longer shows.
    const lessonsDone = db.prepare(`
        SELECT COUNT(*) AS c FROM feed_items fi
        JOIN live_nodes n ON n.id = fi.node_id
        ${ACTIVE_PROJECT_JOIN}
        WHERE fi.kind = 'lesson' AND fi.status = 'consumed' AND ${NOT_REPORTED('fi.result')} AND ${IN_DAY('fi.consumed_at')}
    `).get(day.start, day.end).c;

    // Every feed answer (generated question, saved question, recall) writes
    // mastery_evidence tagged {"source":"feed"} — one query covers them all.
    const ev = db.prepare(`
        SELECT COALESCE(SUM(me.score), 0) AS s, COALESCE(SUM(me.total), 0) AS t, COUNT(*) AS c
        FROM mastery_evidence me
        JOIN live_nodes n ON n.id = me.node_id
        ${ACTIVE_PROJECT_JOIN}
        WHERE ${IN_DAY('me.created_at')} AND me.metadata LIKE '%"source":"feed"%'
    `).get(day.start, day.end);

    // Same `stability IS NOT NULL` discriminator as composeFeed: reviews done
    // here, never the importer's stamp.
    const cardsReviewed = db.prepare(`
        SELECT COUNT(*) AS c FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
        ${ACTIVE_PROJECT_JOIN}
        WHERE ${IN_DAY('f.last_reviewed')} AND f.stability IS NOT NULL
    `).get(day.start, day.end).c;

    // Cards MET today, from the review log like `introducedToday` in decks.js, not
    // the card row: a new card rated Good ends the day at `review_count = 2`.
    // `state_before = 0` is FSRS New; `source = 'app'` keeps imported Anki revlog
    // out.
    const newIntroduced = db.prepare(`
        SELECT COUNT(DISTINCT r.card_id) AS c
        FROM review_log r
        JOIN live_flashcards f ON f.id = r.card_id
        JOIN live_nodes n ON n.id = f.node_id
        ${ACTIVE_PROJECT_JOIN}
        WHERE r.source = 'app' AND r.state_before = 0 AND ${IN_DAY('r.reviewed_at')}
    `).get(day.start, day.end).c;

    const stats = {
        itemsDoneToday: lessonsDone + ev.c + cardsReviewed,
        lessonsReadToday: lessonsDone,
        questionsAnsweredToday: ev.c,
        accuracyToday: ev.t > 0 ? ev.s / ev.t : null,
        cardsReviewedToday: cardsReviewed,
        newCardsIntroducedToday: newIntroduced,
    };
    if (!plan) return { date: today, stats };

    refreshTopicDates({ today });
    let week = capacity;
    const weekOf = () => (week ??= libraryCapacity());
    // A course held this week (paused, or waiting behind a nearer date) is
    // served no new work, so its overdue topics are not work to catch up on.
    const overdueRows = db.prepare(`
        SELECT n.project_id AS pid, p.name AS name, COUNT(*) AS c
        FROM plan_nodes n
        ${ACTIVE_PROJECT_JOIN}
        WHERE ${OPEN_WORK_LEAF} AND NOT ${WAITING_CONTAINER} AND n.scheduled_end < ?
        GROUP BY n.project_id
    `).all(today).filter(r => !HELD.has(weekOf().courses.get(r.pid)?.status));
    const catchUp = {
        active: overdueRows.length > 0,
        overdueLeaves: overdueRows.reduce((a, r) => a + r.c, 0),
        projects: overdueRows.map(r => ({ projectId: r.pid, name: r.name, overdue: r.c })),
    };

    // Deadline chip: the most-pressed dated project by its learned-pace verdict
    // (out of reach, tight, under pace), then the soonest date. Dated means a
    // deadline. A paused or waiting course is left out: the chip names a course
    // the stream serves. Ties go to the learner's own order.
    const scheduled = db.prepare(`
        SELECT id, name, color, deadline FROM live_projects projects
        WHERE COALESCE(status, 'active') = 'active' AND COALESCE(paused, 0) = 0
          AND deadline IS NOT NULL AND deadline >= ?
        ORDER BY position ASC, created_at ASC, id ASC
    `).all(today);
    let deadline = null;
    if (scheduled.length) {
        let best = -1;
        for (const p of scheduled) {
            const placed = weekOf().courses.get(p.id);
            if (HELD.has(placed?.status)) continue;
            const verdict = placed?.verdict;
            if (!verdict || verdict.band === 'done') continue;
            const severity = severityOf(verdict);
            const daysLeft = daysUntil(p.deadline, today);
            if (deadline && (severity < best || (severity === best && daysLeft >= deadline.daysLeft))) continue;
            best = severity;
            deadline = {
                projectId: p.id, name: p.name, color: p.color,
                deadline: p.deadline,
                daysLeft,
                band: verdict.band,
                paceStatus: paceStatusOf(verdict),
            };
        }
    }

    const reviews = dueReviewCounts().reduce((n, course) => n + course.count, 0);
    // `away`: Today has a card about a day off or a catch-up (`GET /api/breaks`).
    return { date: today, stats, topics: topicsToday(today), reviews, catchUp, deadline, away: newCardsWait() };
}

/**
 * Record a card interaction. Lessons mark their cache row consumed and keep the
 * first read as `first_lesson_read_at`; questions/recall also write mastery evidence
 * (single-question BKT update). Flashcards and checkpoints do not come through here
 * (PUT /api/ai/flashcards/:id, PUT /api/nodes/:id).
 *
 * ONE transaction for the whole answer: consumed transition, evidence, counters, a
 * bank question's log row. `attemptId` (see `recordOnce`) makes a replayed bank
 * question, which has no row to guard it, count once.
 *
 * An answer with an id is not dropped because its card is no longer there to be
 * answered (cleared away since, or answered on another device first): it is
 * logged, and is not evidence.
 */
export function consumeFeedItem({ key, kind, feedItemId = null, nodeId = null, result = null, attemptId = null, uuid = null, timing = null }) {
    // The card the id answered: a retry names the same one, a reused id another.
    // Only what a card keeps for its life: a refreshed stream can give the
    // same card a cache row id or a uuid it did not have at the first press.
    const subject = [kind, key, nodeId].map(v => v ?? '').join('|');
    const { duplicate, outcome } = recordOnce('feed', attemptId, () => applyConsume({ key, kind, feedItemId, nodeId, result, uuid, attemptId, timing }), subject);
    return duplicate ? { ...(outcome || { ok: true }), duplicate: true } : outcome;
}

let nodeExists = null;
/** Any row evidence can point at: a topic in the bin keeps its answers for a restore. */
const nodeExistsStmt = () => (nodeExists ??= db.prepare('SELECT 1 FROM nodes WHERE id = ? /* with deleted */'));

function applyConsume({ key, kind, feedItemId, nodeId, result, uuid, attemptId = null, timing = null }) {
    // A saved question served by the feed is logged as asked, by its uuid when
    // its card carried one (`feedBankQuestion`), so the stream moves through
    // the bank. A recall is logged as `recall`, which `recallOrder` reads.
    const saved = kind === 'question' ? parseSavedKey(key) : kind === 'recall' ? bankRefOfFeedKey(key) : null;
    const bankUuid = typeof uuid === 'string' && uuid ? uuid : null;
    // `verdict` null = asked, not judged: `recallOrder` reads a logged 0 as a
    // miss, so an answer the grader never judged must not leave one.
    const logSaved = (verdict = result ? !!result.correct : null) => {
        if (saved) logAsked([{ quizId: saved.quizId, ...(bankUuid ? { uuid: bankUuid } : { index: saved.index }), correct: verdict }], kind === 'recall' ? 'recall' : 'feed');
    };
    let row = null;
    let consumed = false;
    let reaskOf = null;
    let settled = false;
    if (feedItemId != null) {
        row = db.prepare(`SELECT node_id, kind, meta, content FROM feed_items WHERE id = ?`).get(feedItemId) || null;
        // An older copy of the library put back hands its row numbers out a
        // second time: an answer from before then is not this card's.
        if (row && answerIsKept() && (row.kind !== kind || (nodeId != null && row.node_id !== nodeId))) row = null;
        // ISO, not `datetime('now')`: two readers sort the raw `consumed_at`, and a
        // column mixing ' ' and 'T' shapes misorders (see NOW_ISO in database.js).
        consumed = !!row && db.prepare(`
            UPDATE feed_items SET status = 'consumed', consumed_at = ?, result = ?
            WHERE id = ? AND status = 'ready'
        `).run(answerIso(), result ? JSON.stringify(result) : null, feedItemId).changes > 0;
        // A second go at a missed question (server/reask.js): the row says so,
        // never the client. From here on it is a question like any other,
        // under the key a report finds its evidence by.
        if (row?.kind === 'reask') {
            reaskOf = parseJsonText(row.meta)?.missed ?? null;
            key = `fi-${feedItemId}`;
            settled = consumed && !!reaskOf && missSettled(reaskOf, answerIso());
            // Neither in the evidence nor in the count at the end of the topic.
            if (settled) db.prepare('UPDATE feed_items SET result = NULL WHERE id = ?').run(feedItemId);
        }
    }
    if (kind === 'reask') kind = 'question';
    // Kept apart from the row, which is a cache: a closed topic's rows are
    // deleted at startup, and an Overview reading card has no row. The
    // first-run checklist reads this.
    const readLesson = row
        ? row.kind === 'lesson'
        : kind === 'lesson' && Number.isInteger(nodeId)
            && !!db.prepare(`SELECT 1 FROM live_nodes nodes WHERE id = ?`).get(nodeId);
    if (readLesson) {
        db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('first_lesson_read_at', ?)`).run(answerIso());
    }
    const isAnswer = kind === 'question' || kind === 'recall';
    // A row consumed before has had its evidence written; a replay must not
    // credit or debit it twice. Without an id of its own an answer cannot be
    // told from a replay.
    if (feedItemId != null && !consumed && !(isAnswer && attemptId)) return { ok: true, duplicate: true };
    if (isAnswer && (nodeId != null || row)) {
        const metadata = { source: 'feed', key: key || null };
        if (kind === 'recall') metadata.ghost = true;
        // A bank question is named by its uuid as well as its key: a position
        // is not an identity, and a report on the question later finds its
        // answers by this (server/itemReports.js).
        const asked = feedBankQuestion(key, bankUuid)?.uuid;
        if (typeof asked === 'string') metadata.uuid = asked;
        if (result?.gradedBy) metadata.gradedBy = result.gradedBy;
        // The item's format sets its guess floor, so BKT can discount a correct
        // true/false against a correct calculation. Read from the stored row,
        // not the client: this decides mastery.
        if (row) {
            try {
                const qType = JSON.parse(row.meta || '{}').questionType;
                if (qType) metadata.questionType = qType;
            } catch { /* meta is advisory; a missing type just uses the default */ }
        }
        if (reaskOf) metadata.guess = Math.max(REASK_GUESS, GUESS_BY_FORMAT[metadata.questionType] ?? 0);
        const correct = !!(result && result.correct);
        // The answer as given, on its own row (server/answerLog.js), in this
        // transaction, whether or not it is evidence. The question is the
        // stored one (the row's, or the bank's), never the client's copy.
        const unmarked = result?.gradedBy === 'fallback' && !correct;
        const answer = (evidenceId = null, repeat = false) => {
            let question = null;
            if (row) { try { question = JSON.parse(row.content || 'null'); } catch { /* measured as no format */ } }
            else question = feedBankQuestion(key, bankUuid);
            const response = typeof result?.answer === 'string' ? result.answer : null;
            logAnswers('feed', attemptId, [{
                nodeId: row?.node_id ?? nodeId,
                // The ref this card's flag sends (QuestionCard): its row, else its
                // bank question. Not a row that is gone: the number may be another's.
                itemRef: row ? `fi:${feedItemId}` : typeof asked === 'string' ? `q:${asked}` : null,
                format: typeof question?.type === 'string' ? question.type : metadata.questionType ?? null,
                response,
                verdict: verdictOfResult(result, { correct, notMarked: unmarked }),
                measures: response == null ? null : measureAnswer(question, response),
                ...readTiming(timing),
                help: result?.helped === true ? HELP.explain : HELP.none,
                facets: reaskOf || repeat ? { ...(reaskOf && { reaskOf }), ...(repeat && { repeat }) } : null,
                evidenceId,
            }]);
        };
        // Nothing is left to count it on: its card is gone, so whether it was
        // ever proof cannot be read, or its topic is deleted for good; or the
        // card was answered before, by another answer; or it is a second go at
        // a miss settled meanwhile.
        const gone = feedItemId != null ? !row : !nodeExistsStmt().get(nodeId);
        if (gone || (row && !consumed) || settled) {
            logSaved(unmarked || result?.helped === true ? null : undefined);
            // Said on its row: a repeat is no miss of its own (server/reask.js).
            answer(null, !gone);
            return gone ? { ok: true, unproven: true } : { ok: true, duplicate: true };
        }
        // An open answer the grader never judged (checkAnswerWithAI's fallback
        // says "trust yourself") is not evidence of a wrong answer. A correct
        // fallback verdict is an exact string match and is fine to credit.
        if (unmarked) { logSaved(null); answer(); return { ok: true, ungraded: true }; }
        // A question no verifier confirmed is practice, never proof (server/
        // questionTrust.js): like the grader's "unsure", its answer writes no
        // evidence. Read from the stored row or bank, never from the client.
        if (!feedAnswerIsProof({ key, feedItemId, uuid: bankUuid })) { logSaved(); answer(); return { ok: true, unproven: true }; }
        // Explain was pressed before this answer (src/hooks/useExplainHelp.ts):
        // it is marked as usual, writes no evidence, and is logged asked, not
        // judged. The client's word is enough: it can only take evidence away.
        if (result?.helped === true) { logSaved(null); answer(); return { ok: true, helped: true }; }
        const written = updateMasteryFromAttempt(row?.node_id ?? nodeId, correct ? 1 : 0, 1, 'quiz', metadata);
        answer(written.evidence_id);
    }
    logSaved();
    return { ok: true };
}
