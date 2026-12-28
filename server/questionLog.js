// Which of a topic's saved questions have been asked, and which to ask next.
// The feed, the mastery check and the practice quiz all draw through one rule
// here and write to one log.
// The rule: NEVER-ASKED first, then LEAST-RECENTLY asked, random within a tier.
// A wrong answer does not move a question up: BKT decides whether a topic is
// proven, and a bank that re-asked misses would be a second scheduler.
// `recallOrder` picks the question that best tests whether a fading topic
// stuck; `shakyQuestions` lists recent misses as a pointer, not a draw.
// Ghost (review) questions in a saved practice quiz belong to other topics and
// are never drawn here.

import db from './database.js';
import { answerIso } from './answerTime.js';
import { hasUsableKey, GUESS_BY_FORMAT } from './answerFormats.js';
import { isUnverified, locateAsked } from './questionTrust.js';
import { slipParams } from './fading.js';
import { checkNodeIds, interleave } from './comparisonTopics.js';
import { parseJsonOrNull } from './jsonRepair.js';

/** How many questions one practice sitting or one mastery check draws by default. */
export const DEFAULT_CHECK_SIZE = 10;
export const MIN_CHECK_SIZE = 4;
export const MAX_CHECK_SIZE = 30;
export const PRACTICE_SESSION_SIZE = 15;

/**
 * The size a mastery check draws, from the setting. Bounded: too few is not a
 * worthwhile observation, too many is a marathon.
 */
export function masteryCheckSize(readSetting) {
    const n = Number.parseInt(readSetting('mastery_check_size', String(DEFAULT_CHECK_SIZE)), 10);
    if (!Number.isFinite(n)) return DEFAULT_CHECK_SIZE;
    return Math.max(MIN_CHECK_SIZE, Math.min(MAX_CHECK_SIZE, n));
}

/**
 * The topic's own (never a ghost), gradeable questions. One with a key the
 * grader cannot read is skipped, so it is never marked wrong or counted in a
 * total. `index` stays the storage position.
 */
const servable = (q) => !!q && typeof q === 'object' && !q.isGhost && hasUsableKey(q);

/**
 * Every non-ghost question a node owns, tagged with where it lives. Order is
 * the storage order; the draw reorders.
 */
export function bankOf(nodeId) {
    const rows = db.prepare('SELECT id, questions FROM live_quizzes quizzes WHERE node_id = ? ORDER BY id').all(nodeId);
    const out = [];
    for (const row of rows) {
        const qs = parseJsonOrNull(row.questions);
        if (!Array.isArray(qs)) continue;
        qs.forEach((q, index) => {
            if (servable(q)) out.push({ quizId: row.id, index, question: q });
        });
    }
    return out;
}

let projectBanks = null;

/**
 * `bankOf` for every topic of a course in one read: node id -> its bank, same
 * tagging and order. For a caller that would otherwise read topic by topic.
 */
export function banksOfProject(projectId) {
    projectBanks ??= db.prepare(`
        SELECT q.id, q.node_id, q.questions FROM live_quizzes q JOIN live_nodes n ON n.id = q.node_id
        WHERE n.project_id = ? ORDER BY q.node_id, q.id
    `);
    const out = new Map();
    for (const row of projectBanks.all(projectId)) {
        const qs = parseJsonOrNull(row.questions);
        if (!Array.isArray(qs)) continue;
        const bank = out.get(row.node_id) ?? [];
        qs.forEach((q, index) => {
            if (servable(q)) bank.push({ quizId: row.id, index, question: q });
        });
        out.set(row.node_id, bank);
    }
    return out;
}

/** One quiz row's own questions, same tagging. */
export function bankOfQuiz(quizId) {
    const row = db.prepare('SELECT id, node_id, questions FROM live_quizzes quizzes WHERE id = ?').get(quizId);
    if (!row) return { nodeId: null, bank: [] };
    const qs = parseJsonOrNull(row.questions);
    const bank = [];
    if (Array.isArray(qs)) qs.forEach((q, index) => {
        if (servable(q)) bank.push({ quizId: row.id, index, question: q });
    });
    return { nodeId: row.node_id, bank };
}

/**
 * Who a bank entry is, for the ask-record: its uuid, falling back to position
 * only for a row without one. A position is not an identity: the answer check
 * deletes vetoed questions, shifting positions.
 */
const askKey = (b) => b.question?.uuid || `${b.quizId}:${b.index}`;
const LOG_KEY = `COALESCE(question_uuid, quiz_id || ':' || question_index)`;

function lastAskedMap(quizIds) {
    if (!quizIds.length) return new Map();
    const rows = db.prepare(`
        SELECT ${LOG_KEY} AS k, MAX(asked_at) AS last
        FROM question_log WHERE quiz_id IN (${quizIds.map(() => '?').join(',')})
        GROUP BY k
    `).all(...quizIds);
    return new Map(rows.map(r => [r.k, r.last]));
}

export function shuffle(list) {
    for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
}

const stemKey = (q) => String(q?.question ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

let checkEvidenceStmt = null;
/**
 * What this topic's earlier mastery checks asked, stem -> when, from their
 * evidence rows: a check taken before `question_log` existed is recorded only
 * there. Empty for a topic never checked.
 */
export function checkedStems(nodeId) {
    checkEvidenceStmt ??= db.prepare(`
        SELECT metadata, created_at FROM mastery_evidence
        WHERE node_id = ? AND evidence_type = 'mastery_check' ORDER BY julianday(created_at), id
    `);
    const out = new Map();
    for (const row of checkEvidenceStmt.all(nodeId)) {
        const asked = parseJsonOrNull(row.metadata)?.questions;
        if (!Array.isArray(asked)) continue;
        // The log's shape of an instant, so the two sort together.
        const at = String(row.created_at).replace(' ', 'T');
        for (const q of asked) if (stemKey(q)) out.set(stemKey(q), at);
    }
    return out;
}

/** How many of a topic's own questions nobody has been asked yet, those waiting for a verdict too. */
export function neverAsked(nodeId) {
    const bank = bankOf(nodeId);
    const last = lastAskedMap([...new Set(bank.map(b => b.quizId))]);
    const checked = checkedStems(nodeId);
    return bank.filter(b => !last.has(askKey(b)) && !checked.has(stemKey(b.question))).length;
}

/**
 * Order a bank for asking: never asked (shuffled) first, then by when they
 * were last asked, oldest first (shuffled within one timestamp). `exclude`
 * drops entries by `quizId:index` — the keys a feed client already holds.
 * `checkedBefore` (`checkedStems`) fills in for questions the log never saw.
 */
export function orderForAsking(bank, { exclude = null, checkedBefore = null } = {}) {
    const last = lastAskedMap([...new Set(bank.map(b => b.quizId))]);
    if (checkedBefore?.size) {
        for (const b of bank) {
            const at = last.has(askKey(b)) ? null : checkedBefore.get(stemKey(b.question));
            if (at) last.set(askKey(b), at);
        }
    }
    // `exclude` stays positional: it holds the feed keys a client is showing
    // right now, and a bank is not rewritten under an open page.
    const kept = bank.filter(b => !exclude || !exclude.has(`${b.quizId}:${b.index}`));
    const fresh = shuffle(kept.filter(b => !last.has(askKey(b))));
    const seen = shuffle(kept.filter(b => last.has(askKey(b))))
        .sort((a, b) => String(last.get(askKey(a))).localeCompare(String(last.get(askKey(b)))));
    return [...fresh, ...seen];
}

/**
 * A draw asks for proof, so it never hands out a question a verifier could not
 * confirm (questionTrust.js). Such a question stays in the bank and in
 * `bankOf`; it is held back until the background chain confirms it, and a draw
 * that skipped one tells the listeners (feedGen subscribes), never on the
 * request path. `bankSize` is what a draw could ask; `unverified` is what it
 * held back.
 * A practice sitting (`practice: true`) is the exception: stamped questions
 * stay in, marked on screen and left out of the evidence (`provenSitting`),
 * since holding them back could leave an empty sitting. `unverified` then
 * counts the stamped questions the sitting may ask.
 */
const unverifiedListeners = new Set();

/** Be told, after a draw, that a node holds questions waiting for a verdict. Returns the unsubscribe. */
export function onUnverifiedHeldBack(fn) {
    unverifiedListeners.add(fn);
    return () => unverifiedListeners.delete(fn);
}

const retakeListeners = new Set();

/** Be told that a topic's mastery check was failed or is being taken again. Returns the unsubscribe. */
export function onRetake(fn) {
    retakeListeners.add(fn);
    return () => retakeListeners.delete(fn);
}

/** Tell them (feedGen subscribes, and writes questions the next check has not asked yet). Never throws. */
export function noteRetake(nodeId) {
    for (const fn of retakeListeners) {
        try { fn(Number(nodeId)); } catch (err) { console.warn('[questionLog] retake listener failed:', err?.message); }
    }
}

function proofDraw(nodeId, bank, size, { practice = false, only = null, ...opts } = {}) {
    const provable = bank.filter(b => !isUnverified(b.question));
    const held = bank.length - provable.length;
    if (held > 0 && nodeId != null) {
        for (const fn of unverifiedListeners) {
            try { fn(nodeId); } catch (err) { console.warn('[questionLog] unverified listener failed:', err?.message); }
        }
    }
    const pool = practice ? bank : provable;
    const asked = only ? pool.filter(b => only(b.question)) : pool;
    return { bankSize: pool.length, unverified: held, needsComputer: pool.length - asked.length, questions: orderForAsking(asked, opts).slice(0, Math.max(0, size)) };
}

/**
 * The lesson part a bank question waits for: after part i the feed asks only
 * questions with part ≤ i. Looked up in the plan's `bankParts.map` (uuid →
 * part); an unnamed question waits for the last part.
 */
export function bankPartLookup(planMeta, partCount) {
    const map = planMeta?.bankParts?.map;
    return (entry) => {
        const p = map && entry?.question?.uuid ? map[entry.question.uuid] : undefined;
        return Number.isInteger(p) && p >= 1 && p <= partCount ? p : partCount;
    };
}

let markable = null;
/** This library is on a device without a model (src/offline/engine): a check there asks only the questions `test` says it can mark. */
export function askOnly(test) { markable = test; }

/** Draw `size` questions from a node's whole bank. */
export function drawFromNode(nodeId, size, opts = {}) {
    return proofDraw(nodeId, bankOf(nodeId), size, opts);
}

/**
 * How many of a check's `size` questions come from the topic's own bank: all of
 * them, or for a comparison topic its share beside what the compared topics
 * have to ask (`drawForCheck` mixes them the same way). Its own questions still
 * waiting for a verdict count, as they do in `neverAsked`: the next check has them.
 */
export function ownShare(nodeId, size) {
    const lists = checkNodeIds(nodeId).map((id, i) => bankOf(id).filter(b => i === 0 || !isUnverified(b.question)).map(() => i === 0));
    return interleave(lists, size).filter(Boolean).length;
}

const CHECK_OPEN_MS = 60 * 60 * 1000;
const checksOpen = new Map(); // quizId -> until
/** How long yet a drawn check may still be open on a screen with this bank's questions, in ms; 0 for a bank no check drew. */
export function checkOpenFor(quizId) {
    const left = (checksOpen.get(quizId) ?? 0) - Date.now();
    if (left <= 0) checksOpen.delete(quizId);
    return Math.max(0, left);
}
function openCheck(draw) {
    for (const b of draw.questions) checksOpen.set(b.quizId, Date.now() + CHECK_OPEN_MS);
    return draw;
}

/**
 * Draw a topic's mastery check: its own bank, or for a comparison topic
 * (comparisonTopics.js) its own bank plus each compared topic's, interleaved.
 * Counts cover every bank drawn from. A comparison topic with no bank of its
 * own draws nothing, so its check writes comparison questions first.
 * `needsComputer`: how many of them were left out by `askOnly`.
 * A topic checked before is reported as a retake (`noteRetake`).
 */
export function drawForCheck(nodeId, size, opts = {}) {
    const ids = checkNodeIds(nodeId);
    if (markable) opts = { ...opts, only: markable };
    const checkedBefore = checkedStems(nodeId);
    const own = drawFromNode(nodeId, size, { ...opts, checkedBefore });
    if (checkedBefore.size) noteRetake(nodeId);
    if (ids.length === 1 || (own.bankSize === 0 && own.unverified === 0)) return openCheck(own);
    const draws = [own, ...ids.slice(1).map(id => drawFromNode(id, size, opts))];
    return openCheck({
        bankSize: draws.reduce((n, d) => n + d.bankSize, 0),
        unverified: draws.reduce((n, d) => n + d.unverified, 0),
        needsComputer: draws.reduce((n, d) => n + d.needsComputer, 0),
        questions: interleave(draws.map(d => d.questions), size),
    });
}

/** Draw `size` questions from one quiz row (`practice: true` for a practice sitting). */
export function drawFromQuiz(quizId, size, opts = {}) {
    const { nodeId, bank } = bankOfQuiz(quizId);
    return { nodeId, ...proofDraw(nodeId, bank, size, opts) };
}

/**
 * A fading topic's questions in the order a recall asks them, from this log's record of every
 * answer on every surface:
 * 1. questions answered right before, hardest first (larger share of misses);
 * 2. questions with no graded answer yet, the format a guess cannot pass first (`GUESS_BY_FORMAT`);
 * 3. questions only ever missed.
 * A question missed on a look back or mock while its topic slips (fading.js SLIPPED_TOPIC) goes
 * before all three. Ties break by the harder format, then least recently asked, then storage order,
 * so the pick is stable. The previous recall's question goes last.
 * Only confirmed, usable questions from `bankOf`. Returns `{ quizId, index, question }` entries.
 */
export function recallOrder(nodeId, now = new Date()) {
    const bank = bankOf(nodeId).filter(b => !isUnverified(b.question));
    if (!bank.length) return [];
    const quizIds = [...new Set(bank.map(b => b.quizId))];
    const marks = quizIds.map(() => '?').join(',');
    // A copy answered in another topic's practice quiz is logged under that
    // quiz with the same uuid, so it counts here too.
    const uuids = [...new Set(bank.map(b => b.question.uuid).filter(u => typeof u === 'string' && u))];
    const byUuid = uuids.length ? ` OR question_uuid IN (${uuids.map(() => '?').join(',')})` : '';
    // A slip is the slip rule's (fading.js SLIPPED_TOPIC): a mock miss on an
    // earlier learner day, at most SLIP_MAX_DAYS old.
    const [dayStart, oldest] = slipParams(now);
    const record = new Map(db.prepare(`
        SELECT ${LOG_KEY} AS k, SUM(correct = 1) AS hits, SUM(correct = 0) AS misses, MAX(asked_at) AS last,
            strftime('%Y-%m-%dT%H:%M:%fZ',
                MAX(CASE WHEN surface = 'mock' AND correct = 0 AND asked_at < ? AND asked_at >= ? THEN asked_at END),
                '+1 minute') AS mockMissPlus
        FROM question_log WHERE quiz_id IN (${marks})${byUuid}
        GROUP BY k
    `).all(dayStart, oldest, ...quizIds, ...uuids).map(r => [r.k, r]));
    // The slip clears on a right answer to ANY of the topic's questions, as the
    // rule reads it, not only to the one missed.
    const topicHit = db.prepare('SELECT MAX(asked_at) AS t FROM question_log WHERE node_id = ? AND correct = 1').get(nodeId)?.t ?? null;
    const previous = db.prepare(`
        SELECT ${LOG_KEY} AS k FROM question_log
        WHERE quiz_id IN (${marks}) AND surface = 'recall'
        ORDER BY asked_at DESC, id DESC LIMIT 1
    `).get(...quizIds)?.k ?? null;

    const ranked = bank.map((b, position) => {
        const r = record.get(askKey(b));
        const hits = r?.hits || 0;
        const misses = r?.misses || 0;
        // Missed on a look back or mock, no right answer on the topic since (a
        // minute after, as SLIPPED_TOPIC counts): asked first.
        const slipped = !!r?.mockMissPlus && !(topicHit > r.mockMissPlus);
        return {
            b, position, slipped,
            tier: hits > 0 ? 0 : misses > 0 ? 2 : 1,
            missShare: hits + misses > 0 ? misses / (hits + misses) : 0,
            guess: GUESS_BY_FORMAT[b.question.type] ?? GUESS_BY_FORMAT.multiple_choice,
            last: r?.last ?? '',
            previous: askKey(b) === previous,
        };
    });
    ranked.sort((x, y) =>
        (x.previous - y.previous)
        || (y.slipped - x.slipped)
        || (x.tier - y.tier)
        || (y.missShare - x.missShare)
        || (x.guess - y.guess)
        || (x.last < y.last ? -1 : x.last > y.last ? 1 : 0)
        || (x.position - y.position));
    return ranked.map(r => r.b);
}

/** Two misses in a row: one could be a slip, two with no right answer since is a pattern. */
export const SHAKY_MISSES = 2;

/**
 * A topic's still-shaky questions: its own confirmed questions whose newest
 * graded answers, on any surface, are SHAKY_MISSES or more misses in a row. A
 * right answer ends the run; an ungraded ask is skipped.
 * A pointer for the learner, never evidence: it changes nothing BKT reads. Only
 * questions the bank still holds and no verifier holds back; after a
 * confirmation only answers from `verifiedAt` on count.
 * A copy answered in another topic's practice quiz counts by uuid as in
 * `recallOrder`, but only from this course: a second import carries the same
 * uuids.
 * Returns `{ uuid, stem, misses, last }`, most misses first, then newest.
 */
export function shakyQuestions(nodeId) {
    const bank = bankOf(nodeId).filter(b => !isUnverified(b.question));
    if (!bank.length) return [];
    const quizIds = [...new Set(bank.map(b => b.quizId))];
    const uuids = [...new Set(bank.map(b => b.question.uuid).filter(u => typeof u === 'string' && u))];
    const byUuid = uuids.length ? ` OR question_uuid IN (${uuids.map(() => '?').join(',')})` : '';
    // Newest first. Rows from another course's quiz are excluded; rows of a
    // deleted quiz still count.
    const graded = db.prepare(`
        SELECT ${LOG_KEY} AS k, correct, asked_at AS at
        FROM question_log
        WHERE (quiz_id IN (${quizIds.map(() => '?').join(',')})${byUuid}) AND correct IS NOT NULL
          AND NOT EXISTS (
              SELECT 1 FROM live_quizzes q JOIN live_nodes n ON n.id = q.node_id
              WHERE q.id = question_log.quiz_id
                AND n.project_id IS NOT (SELECT project_id FROM live_nodes nodes WHERE id = ?))
        ORDER BY asked_at DESC, id DESC
    `).all(...quizIds, ...uuids, nodeId);
    // Confirmed after it was asked: the answers before that stay uncounted.
    const since = new Map(bank.filter(b => typeof b.question.verifiedAt === 'string').map(b => [askKey(b), b.question.verifiedAt]));
    const runs = new Map();
    for (const r of graded) {
        const from = since.get(r.k);
        if (from && r.at < from) continue;
        let run = runs.get(r.k);
        if (!run) runs.set(r.k, run = { misses: 0, last: r.at, ended: false });
        if (run.ended) continue;
        if (r.correct === 1) run.ended = true;
        else run.misses++;
    }
    const out = [];
    const listed = new Set();
    for (const b of bank) {
        const key = askKey(b);
        const run = runs.get(key);
        if (run && run.misses >= SHAKY_MISSES && typeof b.question.question === 'string' && !listed.has(key)) {
            listed.add(key);
            out.push({ uuid: b.question.uuid ?? null, stem: b.question.question, misses: run.misses, last: run.last });
        }
    }
    return out.sort((a, b) => (b.misses - a.misses) || (a.last < b.last ? 1 : a.last > b.last ? -1 : 0));
}

/** How much of a node's bank has ever been asked. */
export function askedCount(nodeId) {
    return db.prepare(`
        SELECT COUNT(DISTINCT COALESCE(l.question_uuid, l.quiz_id || ':' || l.question_index)) AS n
        FROM question_log l JOIN live_quizzes q ON q.id = l.quiz_id WHERE q.node_id = ?
    `).get(nodeId).n;
}

const insertStmt = () => db.prepare(`
    INSERT INTO question_log (quiz_id, question_index, question_uuid, node_id, surface, correct, asked_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
`);

/**
 * Record that questions were asked, when they were answered (server/answerTime.js). `entries` carry `{quizId, index, uuid?,
 * stem?, correct?}`; one that does not name a question a real quiz row holds is
 * ignored. `surface` is `feed` | `recall` | `mastery_check` | `quiz`; only the
 * recall pick reads it.
 * Found by uuid when sent, else by position (`locateAsked`): a background veto
 * splices the bank and moves positions.
 */
export function logAsked(entries, surface) {
    if (!Array.isArray(entries) || !entries.length) return 0;
    const rowStmt = db.prepare('SELECT node_id, questions FROM live_quizzes quizzes WHERE id = ?');
    const rows = new Map();
    const rowOf = (quizId) => {
        if (!rows.has(quizId)) {
            const row = rowStmt.get(quizId);
            rows.set(quizId, row ? { nodeId: row.node_id, qs: parseJsonOrNull(row.questions) } : null);
        }
        return rows.get(quizId);
    };
    const insert = insertStmt();
    const askedAt = answerIso();
    let n = 0;
    const tx = db.transaction(() => {
        for (const e of entries) {
            const quizId = Number(e?.quizId);
            if (!Number.isInteger(quizId)) continue;
            const row = rowOf(quizId);
            if (!row) continue;
            const at = locateAsked(row.qs, e);
            if (at < 0) continue;
            const correct = e.correct == null ? null : (e.correct ? 1 : 0);
            insert.run(quizId, at, row.qs[at]?.uuid ?? null, row.nodeId, String(surface || 'unknown').slice(0, 32), correct, askedAt);
            n++;
        }
    });
    tx();
    return n;
}

/** Parse a feed card key of the shape `savedq-<quizId>-<index>`. */
export function parseSavedKey(key) {
    const m = /^savedq-(\d+)-(\d+)$/.exec(String(key || ''));
    return m ? { quizId: Number(m[1]), index: Number(m[2]) } : null;
}
