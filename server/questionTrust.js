// Whether a question may count as PROOF.
//
// A model-written question is served even when no verifier could judge it (endpoint down,
// unparseable answer): re-authoring would hit the same verifier, and a topic with no questions
// measures nothing. Served is not trusted: such a question is PRACTICE, NEVER PROOF.
// - It is stamped on the stored question (`unverified`), in the quiz row's JSON or the feed row's
//   content, so it survives restarts and travels to every surface.
// - Its answer writes no mastery evidence (a practice sitting leaves it out of score and total,
//   `provenSitting`).
// - The mastery check and practice draw never hand it out; the feed does not ask it from a bank
//   (questionLog.js).
// - The feed's background chain (feedGen.js) re-verifies it one question per step, never on a
//   request path, with a wait that doubles up to a day.
// - A later verdict decides: confirmed, the stamp comes off and later answers count; disputed, it
//   is deleted.
//
// A question is stamped from the moment it is stored: `finalizeQuiz` writes it pending
// (`markPending`, `tries: 0`), as the importer does for a question marked `unchecked`, and
// `vetQuiz` removes the stamp on each it confirms. So a bank is never proof while vetting runs, and
// a cancelled vetting leaves the rest stamped for the chain.
//
// No stamp means only that no verifier confirmed a model-written question: a person-written
// imported question carries none, and an absent stamp is never read as "unchecked". A course file
// carries the stamp as `unchecked: true` (`portableQuestion` / `importedQuestion`), so export then
// import cannot turn it into proof.
//
// Only the database here: no model client, so feed.js and questionLog.js can import it without
// pulling in ai.js.

import db from './database.js';
import { BY_APP, softDelete } from './softDelete.js';
import { parseJsonOrNull } from './jsonRepair.js';

/** First wait after a failed verification; doubles with each failure. */
export const REVERIFY_BASE_WAIT_MS = 15 * 60 * 1000;
/**
 * No wait exceeds a day, and there is no last try, so a question never becomes
 * practice-only for good because a verifier was down. Cost is bounded: only
 * focus-window or just-drawn topics are asked about, once a day at worst.
 */
export const REVERIFY_MAX_WAIT_MS = 24 * 60 * 60 * 1000;

const iso = (ms) => new Date(ms).toISOString();

/** How long to wait before the next attempt, after `tries` attempts that gave no verdict. */
export function reverifyWait(tries) {
    const n = Math.max(1, Math.trunc(Number(tries) || 1));
    return Math.min(REVERIFY_MAX_WAIT_MS, REVERIFY_BASE_WAIT_MS * 2 ** (n - 1));
}

/** True when a verifier was asked about this question and has not confirmed it. */
export function isUnverified(question) {
    return !!(question && typeof question === 'object' && question.unverified);
}

/**
 * The question with the stamp on: `unverified: { reason, tries, at, next }`.
 * `next` is when the background chain may ask again; null only on a feed
 * question already answered and later disputed, which nothing asks again.
 */
export function markUnverified(question, reason, { tries = 1, now = Date.now() } = {}) {
    return {
        ...question,
        unverified: {
            reason: String(reason || 'the verifier gave no verdict').slice(0, 200),
            tries,
            at: iso(now),
            next: iso(now + reverifyWait(tries)),
        },
    };
}

/** The reason a question written moments ago carries until its first verdict. */
export const PENDING_REASON = 'not checked yet';

/**
 * The stamp a model-written question is stored with before any verifier is
 * asked; `tries: 0` makes it pending, not failed. `delayMs` is how long the
 * background chain leaves it alone, since `vetQuiz`'s own pass is normally
 * running; 0 (import) is due at once.
 */
export function markPending(question, { now = Date.now(), delayMs = 0, reason = PENDING_REASON } = {}) {
    return {
        ...question,
        unverified: { reason: String(reason).slice(0, 200), tries: 0, at: iso(now), next: iso(now + Math.max(0, delayMs)) },
    };
}

/** Stamped at write time and not yet put to any verifier. */
export function isPending(question) {
    return isUnverified(question) && question.unverified.tries === 0;
}

/**
 * A question as a course file carries it. The retry schedule and `verifiedAt`
 * do not travel, but whether it was confirmed does: `unchecked: true`, or
 * nothing. Otherwise export then import would turn an unconfirmed question into
 * proof.
 */
export function portableQuestion(question) {
    const { unverified: _stamp, verifiedAt: _checkedAt, unchecked: _claim, ...content } = question || {};
    return isUnverified(question) ? { ...content, unchecked: true } : content;
}

/**
 * The inverse, as the importer stores it: `unchecked: true` becomes a pending
 * stamp due at once, for this library's own chain to verify. Anything else is
 * stored unstamped.
 */
export function importedQuestion(question, { now = Date.now() } = {}) {
    if (!question || typeof question !== 'object') return question;
    const { unchecked, ...content } = question;
    return unchecked === true ? markPending(content, { now, reason: 'imported as not checked yet' }) : content;
}

/**
 * The question after a verifier's verdict, for its form flag (`tests_form`,
 * answerFormats.js `formTested`): kept only when the blind verifier also said
 * the task tests form; dropped otherwise. With no verdict the flag stays, and
 * `formTested` ignores it while the question is stamped. The question is never
 * dropped for this: the flag is a grading rule, not a defect. An imported
 * course's flag is its author's (`importedQuestion`).
 */
export function settleFormFlag(question, verdict) {
    if (!question || typeof question !== 'object' || !('tests_form' in question)) return question;
    if (!verdict?.available) return question;
    if (verdict.form === true && question.tests_form === true) return question;
    const { tests_form: _dropped, ...rest } = question;
    return rest;
}

/** The question with the stamp off, and when the confirmation came. */
export function markConfirmed(question, { now = Date.now() } = {}) {
    const { unverified: _gone, ...rest } = question || {};
    return { ...rest, verifiedAt: iso(now) };
}

/** May the background chain ask about this question again now? */
export function dueForReverify(question, now = Date.now()) {
    if (!isUnverified(question)) return false;
    const next = question.unverified.next;
    if (!next) return false;
    const t = Date.parse(next);
    return Number.isFinite(t) ? t <= now : true;
}

/**
 * Proof unless stamped: in the row's content, or in its meta as `verified:
 * false` (older rows).
 */
export function feedRowIsProof(row) {
    if (!row) return true;
    const meta = parseJsonOrNull(row.meta) || {};
    if (meta.verified === false) return false;
    return !isUnverified(parseJsonOrNull(row.content));
}

/** The stored question at a quiz row's position, or null. */
export function storedQuestion(quizId, index) {
    const row = db.prepare('SELECT questions FROM live_quizzes quizzes WHERE id = ?').get(quizId);
    const qs = row ? parseJsonOrNull(row.questions) : null;
    return Array.isArray(qs) ? (qs[index] ?? null) : null;
}

/**
 * The bank question a feed card asked, from its key and the uuid its question
 * carried. By uuid when given: the key's position shifts when a report or veto
 * removes a question while sibling cards are on screen. A uuid no longer in the
 * quiz gives null. Without a uuid, by position.
 */
export function feedBankQuestion(key, uuid = null) {
    const ref = bankRefOfFeedKey(key);
    if (!ref) return null;
    if (typeof uuid !== 'string' || !uuid) return storedQuestion(ref.quizId, ref.index);
    const row = db.prepare('SELECT questions FROM live_quizzes quizzes WHERE id = ?').get(ref.quizId);
    const qs = row ? parseJsonOrNull(row.questions) : null;
    return Array.isArray(qs) ? (qs.find(q => q && typeof q === 'object' && q.uuid === uuid) ?? null) : null;
}

/**
 * Where a feed card's question lives, from its key: a bank question
 * (`savedq-<quizId>-<index>`) or a recall question
 * (`recall-<nodeId>-<quizId>-<index>`). null for anything else.
 */
export function bankRefOfFeedKey(key) {
    const s = String(key || '');
    let m = /^savedq-(\d+)-(\d+)$/.exec(s);
    if (m) return { quizId: Number(m[1]), index: Number(m[2]) };
    m = /^recall-\d+-(\d+)-(\d+)$/.exec(s);
    if (m) return { quizId: Number(m[1]), index: Number(m[2]) };
    return null;
}

/**
 * May this feed answer be written as mastery evidence? False only for a
 * question that is stamped unverified, read from the SERVER's copy — the row
 * or the bank — never from anything the client sent.
 */
export function feedAnswerIsProof({ key = null, feedItemId = null, uuid = null } = {}) {
    if (feedItemId != null) {
        const row = db.prepare('SELECT content, meta FROM feed_items WHERE id = ?').get(feedItemId);
        if (row) return feedRowIsProof(row);
    }
    if (bankRefOfFeedKey(key)) {
        const q = feedBankQuestion(key, uuid);
        // Asked by uuid and gone from its bank: reported or vetoed, never proof.
        if (!q && typeof uuid === 'string' && uuid) return false;
        return !isUnverified(q);
    }
    return true;
}

/**
 * Where an asked question is now in a freshly read bank, or -1. By uuid
 * whenever the entry names one: a position is not an identity, since a
 * background veto (`applyVerdict`) splices the bank and moves it. Without a
 * uuid, by position, and if the entry carries its `stem`, only when that
 * position holds the same text. A uuid no longer in the bank is -1 (vetoed).
 */
export function locateAsked(qs, entry) {
    if (!Array.isArray(qs)) return -1;
    const uuid = typeof entry?.uuid === 'string' && entry.uuid ? entry.uuid : null;
    if (uuid) return qs.findIndex(q => q && typeof q === 'object' && q.uuid === uuid);
    const index = Number(entry?.index);
    if (!Number.isInteger(index) || index < 0 || index >= qs.length) return -1;
    const q = qs[index];
    if (!q || typeof q !== 'object') return -1;
    if (typeof entry?.stem === 'string' && q.question !== entry.stem) return -1;
    return index;
}

/** Does a quiz row (or any row a node owns) hold an own question no verifier confirmed? */
export function bankHoldsUnverified({ quizId = null, nodeId = null } = {}) {
    const rows = quizId != null
        ? db.prepare('SELECT questions FROM live_quizzes quizzes WHERE id = ?').all(quizId)
        : nodeId != null ? db.prepare('SELECT questions FROM live_quizzes quizzes WHERE node_id = ?').all(nodeId) : [];
    return rows.some(r => {
        const qs = parseJsonOrNull(r.questions);
        return Array.isArray(qs) && qs.some(q => q && typeof q === 'object' && !q.isGhost && isUnverified(q));
    });
}

/**
 * A sitting's score with everything that is not proof taken out.
 *
 * `asked` is `[{ quizId?, index, uuid?, stem?, ghost?, ghostNodeId?, correct }]`. A practice
 * sitting's entries name no quiz (all from `quizId`); a mastery check passes `nodeId`, and an
 * entry naming another topic's row is not its proof; a comparison topic also passes `nodeIds`
 * (comparisonTopics.js `checkNodeIds`). Each entry is found by `locateAsked`.
 * The proven score and total are counted from the entries: an own question that is stamped, gone
 * or unidentifiable leaves both, and one named twice counts once. The client's score and total
 * only cap the result. `ghostResults` (review questions from other topics, aggregated per topic
 * by the client) lose a stamped or vanished question the same way.
 * With no `asked`, the client's numbers stand for a bank with no stamped question, and count for
 * nothing in one that holds any.
 * `total` may reach 0: the caller writes no evidence then.
 *
 * @returns {{score: number, total: number, removed: number, ghostResults: Array, items?: Array, counted?: number[]}}
 */
export function provenSitting({ quizId = null, nodeId = null, nodeIds = null, asked = null, score, total, ghostResults = null }) {
    const named = [...(nodeId == null ? [] : [nodeId]), ...(Array.isArray(nodeIds) ? nodeIds : [])].map(Number);
    const owners = named.length ? new Set(named) : null;
    const ghosts = Array.isArray(ghostResults) ? ghostResults.map(g => ({ ...g })) : ghostResults;
    if (!Array.isArray(asked) || asked.length === 0) {
        const stamped = quizId != null || owners == null
            ? bankHoldsUnverified({ quizId, nodeId })
            : [...owners].some(id => bankHoldsUnverified({ nodeId: id }));
        if (!stamped) return { score, total, removed: 0, ghostResults: ghosts };
        return { score: 0, total: 0, removed: total, ghostResults: ghosts };
    }
    const cache = new Map();
    const rowOf = (id) => {
        if (!cache.has(id)) {
            const row = db.prepare('SELECT node_id, questions FROM live_quizzes quizzes WHERE id = ?').get(id);
            const qs = row ? parseJsonOrNull(row.questions) : null;
            cache.set(id, row ? { nodeId: row.node_id, qs: Array.isArray(qs) ? qs : [] } : null);
        }
        return cache.get(id);
    };
    const seen = new Set();
    let s = 0;
    let t = 0;
    let removed = 0;
    // Each proven question by uuid with its answer (`{ u, c }`): stored on the
    // evidence row, so a question the learner reports later can be taken out
    // of the sitting it was part of (server/itemReports.js).
    const items = [];
    // Where in `asked` the counted ones stand, for the screen that shows them.
    const counted = [];
    for (const [k, a] of asked.entries()) {
        const qid = Number(a?.quizId ?? quizId);
        const row = Number.isInteger(qid) ? rowOf(qid) : null;
        const own = row && (owners == null || owners.has(Number(row.nodeId)));
        const at = own ? locateAsked(row.qs, a) : -1;
        const q = at >= 0 ? row.qs[at] : null;
        const correct = a?.correct ? 1 : 0;
        if (q ? q.isGhost : a?.ghost) {
            const gNode = Number(q?.ghostNodeId ?? a?.ghostNodeId);
            const g = Array.isArray(ghosts) ? ghosts.find(x => Number(x?.nodeId) === gNode) : null;
            // A checked review question: its topic's aggregate stands as sent,
            // and names the question, so a report on it can take it out again.
            if (q && !isUnverified(q)) {
                if (g && typeof q.uuid === 'string') (g.items ||= []).push({ u: q.uuid, c: correct });
                continue;
            }
            if (g && g.total > 0) { g.total -= 1; g.score = Math.max(0, Math.min(g.total, g.score - correct)); }
            continue;
        }
        // An entry with neither uuid nor stem, in a bank that holds a stamped
        // question, cannot be told from its neighbour after a veto: not proof.
        const blind = q && !(typeof a?.uuid === 'string' && a.uuid) && typeof a?.stem !== 'string'
            && row.qs.some(x => x && !x.isGhost && isUnverified(x));
        if (!q || blind || isUnverified(q)) { removed++; continue; }
        const id = q.uuid ? `u:${q.uuid}` : `${qid}:${at}`;
        if (seen.has(id)) continue;
        seen.add(id);
        t++;
        s += correct;
        counted.push(k);
        if (q.uuid) items.push({ u: q.uuid, c: correct });
    }
    const cappedTotal = Math.max(0, Math.min(t, Number(total) || 0));
    const cappedScore = Math.max(0, Math.min(s, Number(score) || 0, cappedTotal));
    return { score: cappedScore, total: cappedTotal, removed, ghostResults: ghosts, items, counted };
}

/**
 * Every question on this node that is waiting for a verdict and may be asked
 * about now: bank questions (never a ghost — it belongs to another topic's
 * bank and is checked there), and feed questions and paper exercises
 * (`kind: 'practice'`, whose reference solution is what was not confirmed)
 * still on the shelf. A feed row the learner already answered is left alone:
 * its answer was never counted, and nothing will ask it again.
 */
export function pendingVerifications(nodeId, { now = Date.now(), limit = 1 } = {}) {
    const out = [];
    for (const row of db.prepare(`
        SELECT id, questions FROM live_quizzes quizzes
        WHERE node_id = ? AND json_valid(questions) AND questions LIKE '%"unverified"%'
        ORDER BY id
    `).all(nodeId)) {
        const qs = parseJsonOrNull(row.questions);
        if (!Array.isArray(qs)) continue;
        qs.forEach((q, index) => {
            if (out.length >= limit || q?.isGhost || !dueForReverify(q, now)) return;
            out.push({ where: 'bank', nodeId, quizId: row.id, index, uuid: q.uuid ?? null, question: q });
        });
        if (out.length >= limit) return out;
    }
    for (const row of db.prepare(`
        SELECT id, kind, content FROM feed_items
        WHERE node_id = ? AND kind IN ('question', 'practice') AND status = 'ready' AND content LIKE '%"unverified"%'
        ORDER BY seq
    `).all(nodeId)) {
        if (out.length >= limit) break;
        const q = parseJsonOrNull(row.content);
        if (dueForReverify(q, now)) out.push({ where: 'feed', kind: row.kind, nodeId, feedItemId: row.id, question: q });
    }
    return out;
}

/**
 * Find a pending bank question in a freshly read list: by uuid when it has
 * one (a position is not an identity — a veto elsewhere in the row moves it),
 * else at its old position if that is still the same question.
 */
function locate(qs, entry) {
    if (entry.uuid) return qs.findIndex(q => q && q.uuid === entry.uuid);
    const q = qs[entry.index];
    return q && q.question === entry.question?.question ? entry.index : -1;
}

/**
 * Write a later verdict back where the question lives.
 *
 * `verdict` is verifyQuestion's `{ ok, available, reason }`:
 *   - available && ok: confirmed, the stamp comes off.
 *   - available && !ok: disputed, deleted (a bank left with no own questions goes
 *     too, unless someone has sat it; a feed row goes and the generator writes it
 *     again).
 *   - !available: one more try spent, the wait grows.
 *
 * @returns {'confirmed'|'vetoed'|'retry'|'gone'}
 */
export function applyVerdict(entry, verdict, { now = Date.now() } = {}) {
    const outcome = !verdict?.available ? 'retry' : verdict.ok ? 'confirmed' : 'vetoed';
    return db.transaction(() => {
        if (entry.where === 'bank') {
            const row = db.prepare('SELECT questions FROM live_quizzes quizzes WHERE id = ?').get(entry.quizId);
            const qs = row ? parseJsonOrNull(row.questions) : null;
            if (!Array.isArray(qs)) return 'gone';
            const at = locate(qs, entry);
            if (at < 0 || !isUnverified(qs[at])) return 'gone';
            if (outcome === 'confirmed') qs[at] = markConfirmed(settleFormFlag(qs[at], verdict), { now });
            else if (outcome === 'vetoed') qs.splice(at, 1);
            else qs[at] = markUnverified(qs[at], verdict?.reason || qs[at].unverified.reason, { tries: (qs[at].unverified.tries ?? 1) + 1, now });
            const emptied = outcome === 'vetoed' && !qs.some(q => q && !q.isGhost);
            const sat = emptied && !!db.prepare('SELECT 1 FROM quiz_attempts WHERE quiz_id = ? LIMIT 1').get(entry.quizId);
            if (emptied && !sat) {
                softDelete('quizzes', entry.quizId, { by: BY_APP });
            } else {
                db.prepare('UPDATE quizzes SET questions = ? WHERE id = ?').run(JSON.stringify(qs), entry.quizId);
            }
            return outcome;
        }
        if (entry.where === 'feed') {
            const row = db.prepare('SELECT content, meta, status FROM feed_items WHERE id = ?').get(entry.feedItemId);
            const q = row ? parseJsonOrNull(row.content) : null;
            if (!q || !isUnverified(q)) return 'gone';
            const meta = parseJsonOrNull(row.meta) || {};
            if (outcome === 'vetoed') {
                // Still on the shelf: take it off, and the part's question is
                // written again. Already answered: its answer never counted;
                // keep the row (the day's activity reads it) and stop asking.
                if (row.status === 'ready') {
                    db.prepare('DELETE FROM feed_items WHERE id = ?').run(entry.feedItemId);
                } else {
                    const stopped = { ...q, unverified: { ...q.unverified, next: null } };
                    db.prepare('UPDATE feed_items SET content = ?, meta = ? WHERE id = ?')
                        .run(JSON.stringify(stopped), JSON.stringify({ ...meta, vetoedLater: String(verdict?.reason || '').slice(0, 200) }), entry.feedItemId);
                }
                return 'vetoed';
            }
            if (outcome === 'confirmed') {
                const { unverified: _gone, ...restMeta } = meta;
                db.prepare('UPDATE feed_items SET content = ?, meta = ? WHERE id = ?').run(
                    JSON.stringify(markConfirmed(settleFormFlag(q, verdict), { now })),
                    JSON.stringify({ ...restMeta, verified: true, verifiedLater: iso(now) }),
                    entry.feedItemId,
                );
                return 'confirmed';
            }
            const again = markUnverified(q, verdict?.reason || q.unverified.reason, { tries: (q.unverified.tries ?? 1) + 1, now });
            db.prepare('UPDATE feed_items SET content = ? WHERE id = ?').run(JSON.stringify(again), entry.feedItemId);
            return 'retry';
        }
        return 'gone';
    })();
}

/**
 * Copy the legacy meta-only `verified: false` flag onto the question itself, so
 * the card shows it and the chain can re-check it. Idempotent; run at startup.
 */
export function adoptLegacyFeedFlags({ now = Date.now() } = {}) {
    const rows = db.prepare(`
        SELECT id, content, meta FROM feed_items
        WHERE kind = 'question' AND json_valid(meta) AND json_extract(meta, '$.verified') = 0
          AND json_valid(content) AND json_extract(content, '$.unverified') IS NULL
    `).all();
    const update = db.prepare('UPDATE feed_items SET content = ? WHERE id = ?');
    db.transaction(() => {
        for (const r of rows) {
            const meta = parseJsonOrNull(r.meta) || {};
            const q = parseJsonOrNull(r.content);
            if (!q || typeof q !== 'object') continue;
            update.run(JSON.stringify(markUnverified(q, meta.unverified || 'the verifier gave no verdict', { now })), r.id);
        }
    })();
    return rows.length;
}
