// A question missed in the feed is asked again ONCE, in other words.
//
// The learner reads why they were wrong and moves on; some cards later, or in
// the next sitting, one other question on the same point asks whether it held.
// It is written ahead by the model (feedGen.js `writeReask`) and stored as a
// `feed_items` row: kind 'reask', `seq` = the answer_log id of the miss, so a
// miss has one slot for good. Content null and status 'skipped' = nothing good
// could be written, and the miss is left alone. With no model nothing new is
// written, and what was stored is still served.
//
// The miss is read from `answer_log`, never kept as a state of its own: the
// newest judged answer on a feed question decides, so one answered right since,
// reported or undone settles itself. An answer to a card that was already
// answered or reported (`facets.repeat`: a second tab, another device) can
// settle a miss and never is one.
//
// The second answer (feed.js `applyConsume`) is one ordinary feed answer at a
// guess floor of REASK_GUESS, and names its miss in `facets.reaskOf`. It is
// never a miss to ask again, and the first one stands.
//
// Reads and writes the database only; never calls the model.

import db from './database.js';
import { ACTIVE_PROJECT_JOIN } from './today.js';
import { SLIPPED_TOPIC, slipParams } from './fading.js';
import { bankOf, bankPartLookup } from './questionLog.js';
import { feedRowIsProof, isUnverified } from './questionTrust.js';
import { parseJsonOrNull } from './jsonRepair.js';
import { hasDrawnBlock } from './specFences.js';
import { statementCache } from './statements.js';

const stmt = statementCache();

/** A miss older than this is left to the topic's own checks and recall. */
export const REASK_DAYS = 14;
/** The answer was explained cards ago, so a right one is worth no more than a true/false. */
export const REASK_GUESS = 0.5;
/** Cards between a miss and its second go, and between two of them. */
export const REASK_GAP = 3;
export const REASK_PER_PAGE = 2;
/** Written ahead per course. */
const REASK_AHEAD = 3;
/** Under this, a page opened anew may still be the sitting of the miss. */
const SAME_SITTING_MS = 30 * 60_000;

const DAY_MS = 86_400_000;

/** The question a miss was on, its lesson part, and the keys its card may have had. */
function questionOf(nodeId, itemRef) {
    const [, type, id] = /^(fi|q):(.+)$/.exec(itemRef) ?? [];
    if (type === 'fi') {
        const row = stmt("SELECT content, meta FROM feed_items WHERE id = ? AND kind = 'question'").get(Number(id));
        const meta = parseJsonOrNull(row?.meta) || {};
        return {
            question: row && feedRowIsProof(row) ? parseJsonOrNull(row.content) : null,
            partIndex: Number.isInteger(meta.partIndex) ? meta.partIndex : null,
            cardKeys: [`fi-${id}`],
        };
    }
    const entry = type === 'q' ? bankOf(nodeId).find(b => b.question.uuid === id) : null;
    if (!entry) return { question: null, partIndex: null, cardKeys: [] };
    const plan = stmt("SELECT content, meta FROM feed_items WHERE node_id = ? AND kind = 'plan' LIMIT 1").get(nodeId);
    const planMeta = parseJsonOrNull(plan?.meta);
    const parts = parseJsonOrNull(plan?.content)?.parts;
    return {
        question: isUnverified(entry.question) ? null : entry.question,
        partIndex: planMeta?.bankParts?.map?.[id] && Array.isArray(parts) ? bankPartLookup(planMeta, parts.length)(entry) : null,
        cardKeys: [`savedq-${entry.quizId}-${entry.index}`, `recall-${nodeId}-${entry.quizId}-${entry.index}`],
    };
}

/**
 * Answered right since, wherever it was asked: a quiz or a mastery check
 * settles a miss too, also the check of another topic that borrowed the
 * question. By when it was given, as a miss can arrive after the answer that
 * settled it (server/answerTime.js). Not one given with Explain pressed, which
 * is asked and not judged. `until` leaves out later answers; one already stored
 * with that same time counts.
 */
const rightSince = (r, until = null) => !!stmt(`
    SELECT 1 FROM answer_log
    WHERE item_ref = ? AND (created_at, id) > (?, ?) AND verdict = 'right' AND help = 0 AND voided_at IS NULL
      AND (? IS NULL OR created_at <= ?)
`).get(r.item_ref, r.created_at, r.id, until, until);

/**
 * Was a miss settled by `at` without its second go: its question reported, or
 * answered right elsewhere? A card still open in another tab can be answered
 * after that, and its answer counts for nothing.
 */
export function missSettled(uuid, at) {
    const r = stmt('SELECT id, item_ref, created_at, voided_at FROM answer_log WHERE uuid = ?').get(uuid);
    return !!r && (r.voided_at != null || rightSince(r, at));
}

/**
 * The misses still owed a second go, newest first: `{ uuid, logId, nodeId,
 * projectId, projectName, projectColor, title, status, itemRef, response, at,
 * slot, question, partIndex, cardKeys }`. `question` is null once its text is
 * gone; `slot` is the status of what was written for it, or null. `nodeIds`
 * asks for several topics at once.
 *
 * A miss is the newest judged answer on its question, wrong or half right.
 * Left out: skipped topics, courses that are not active, and a recall question
 * on a topic a look back slipped on, which recall itself keeps asking.
 */
export function openMisses(scope = {}) {
    return bareMisses(scope).map(withQuestion);
}

const withQuestion = (miss) => ({ ...miss, ...questionOf(miss.nodeId, miss.itemRef) });

/** `openMisses` before the question's text is loaded, which a caller may not need. */
function bareMisses({ nodeId = null, nodeIds = nodeId != null ? [nodeId] : null, projectId = null, now = new Date() } = {}) {
    const rows = db.prepare(`
        SELECT a.id, a.uuid, a.node_id, a.item_ref, a.verdict, a.response, a.facets, a.help, a.voided_at, a.created_at,
               n.title, n.status, n.project_id, p.name AS project_name, p.color AS project_color,
               s.status AS slot,
               (json_extract(e.metadata, '$.ghost') IS NOT NULL AND ${SLIPPED_TOPIC}) AS slipping
        FROM answer_log a
        JOIN live_nodes n ON n.id = a.node_id
        ${ACTIVE_PROJECT_JOIN}
        LEFT JOIN mastery_evidence e ON e.id = a.evidence_id
        LEFT JOIN feed_items s ON s.node_id = a.node_id AND s.kind = 'reask' AND s.seq = a.id
        WHERE a.surface = 'feed' AND a.created_at >= ?
          AND n.is_note = 0 AND n.status IS NOT 'skipped'
          ${nodeIds != null ? 'AND n.id IN (SELECT value FROM json_each(?))' : ''} ${projectId != null ? 'AND n.project_id = ?' : ''}
        ORDER BY a.created_at DESC, a.id DESC
    `).all(...slipParams(now), new Date(new Date(now).getTime() - REASK_DAYS * DAY_MS).toISOString(),
        ...[nodeIds && JSON.stringify(nodeIds), projectId].filter(v => v != null));
    const asked = new Set();
    for (const r of rows) {
        const { reaskOf, repeat } = parseJsonOrNull(r.facets) ?? {};
        r.repeat = repeat === true;
        r.second = !!reaskOf;
        if (reaskOf && !r.repeat) asked.add(reaskOf);
    }
    const judged = new Set();
    const out = [];
    for (const r of rows) {
        const key = `${r.node_id}|${r.item_ref}`;
        if (r.verdict === 'right' && r.help) continue;
        if (r.second || !r.item_ref || r.repeat || r.voided_at || judged.has(key) || !['right', 'partly', 'wrong'].includes(r.verdict)) continue;
        judged.add(key);
        if (r.verdict === 'right' || r.slipping || r.slot === 'consumed' || asked.has(r.uuid) || rightSince(r)) continue;
        out.push({
            uuid: r.uuid, logId: r.id, nodeId: r.node_id, projectId: r.project_id,
            projectName: r.project_name, projectColor: r.project_color, title: r.title, status: r.status,
            itemRef: r.item_ref, response: parseJsonOrNull(r.response), at: r.created_at, slot: r.slot ?? null,
        });
    }
    return out;
}

/** The stored second goes a page may serve, oldest miss first: each miss with its `row`. */
export function dueReasks(scope = {}) {
    const rowStmt = db.prepare("SELECT * FROM feed_items WHERE node_id = ? AND kind = 'reask' AND seq = ? AND status = 'ready'");
    return bareMisses(scope).reverse().filter(m => m.slot === 'ready')
        .map(m => ({ ...withQuestion(m), row: rowStmt.get(m.nodeId, m.logId) }));
}

/** The feed card of a due one. */
export function reaskCard(miss) {
    return {
        key: `reask-${miss.row.id}`,
        kind: 'reask',
        feedItemId: miss.row.id,
        nodeId: miss.nodeId,
        projectId: miss.projectId,
        projectName: miss.projectName,
        projectColor: miss.projectColor,
        nodeTitle: miss.title,
        question: parseJsonOrNull(miss.row.content),
    };
}

/**
 * Is there room between a miss and its second go? `before` is every card key
 * above the place it would take, in order: what the page holds, then what this
 * page has so far.
 */
export function gapAfter(miss, before, now = new Date()) {
    const at = Math.max(-1, ...miss.cardKeys.map(key => before.lastIndexOf(key)));
    if (at >= 0) return before.length - 1 - at >= REASK_GAP;
    return before.length >= REASK_GAP || new Date(now).getTime() - Date.parse(miss.at) >= SAME_SITTING_MS;
}

// Tries that decided nothing, by miss: in memory, so a restart asks once more.
// Only those with no verdict from the checker or the judge count towards giving
// up; a model that was away counts for nothing but the wait.
const waits = new Map();

/** A try that decided nothing: this miss is not written for again before `waitMs(tries)` is over. Returns how many ended undecided. */
export function holdReask(miss, waitMs, { undecided = false } = {}) {
    const held = waits.get(miss.uuid);
    const tries = (held?.tries ?? 0) + 1;
    const open = (held?.undecided ?? 0) + (undecided ? 1 : 0);
    waits.set(miss.uuid, { tries, undecided: open, until: Date.now() + waitMs(tries) });
    return open;
}

/**
 * The next miss to write for, newest first, or null: `{ type: 'reask', miss }`.
 * `teachable(nodeId)` leaves out topics no model writes for. A question with a
 * picture is left out too: its words alone do not say what was asked.
 */
export function pendingReask({ now = new Date(), teachable = () => true, ...scope } = {}) {
    const misses = bareMisses({ now, ...scope });
    const ready = new Map();
    for (const m of misses) if (m.slot === 'ready') ready.set(m.projectId, (ready.get(m.projectId) ?? 0) + 1);
    const at = new Date(now).getTime();
    for (const bare of misses) {
        if (bare.slot != null || (ready.get(bare.projectId) ?? 0) >= REASK_AHEAD
            || waits.get(bare.uuid)?.until > at || !teachable(bare.nodeId)) continue;
        const miss = withQuestion(bare);
        if (miss.question && !miss.question.media?.length && !hasDrawnBlock(miss.question.question)) return { type: 'reask', miss };
    }
    return null;
}

/**
 * Keep what was written for a miss, or with `question` null that nothing good
 * could be. Returns the row's id, or null when its slot is taken or the miss
 * was settled meanwhile.
 */
export function storeReask(miss, question, meta = {}) {
    return db.transaction(() => {
        if (!bareMisses({ nodeId: miss.nodeId }).some(m => m.uuid === miss.uuid)) return null;
        const r = db.prepare(`
            INSERT OR IGNORE INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'reask', ?, ?, ?, ?)
        `).run(miss.nodeId, miss.logId, JSON.stringify(question ?? null),
            JSON.stringify({ missed: miss.uuid, ...(miss.partIndex ? { partIndex: miss.partIndex } : {}), ...meta }), question ? 'ready' : 'skipped');
        waits.delete(miss.uuid);
        return r.changes ? Number(r.lastInsertRowid) : null;
    })();
}

/** The share of words two stems have in common that makes one the other over again. */
const SAME_TEXT = 0.8;
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** A stem's words, numbers left out; a script written without spaces gives its letter pairs. */
function wordsOf(question) {
    const out = new Set();
    const plain = String(question?.question ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
    for (const word of plain.match(/[\p{L}\p{N}]+/gu) ?? []) {
        if (/^\p{N}+$/u.test(word)) continue;
        const chars = [...word];
        if (!NO_SPACES.test(word) || chars.length < 2) { out.add(word); continue; }
        for (let i = 0; i + 1 < chars.length; i++) out.add(chars[i] + chars[i + 1]);
    }
    return out;
}

/**
 * Is one question the other over again: the same words, or nearly, whatever the
 * numbers? The old sentence with new numbers is the old question.
 */
export function sameWords(a, b) {
    const x = wordsOf(a);
    const y = wordsOf(b);
    if (!x.size || !y.size) return String(a?.question ?? '').trim() === String(b?.question ?? '').trim();
    const both = [...x].filter(w => y.has(w)).length;
    return both / (x.size + y.size - both) >= SAME_TEXT;
}
