// "This is wrong": the learner's report on one item that tests or teaches them.
//
// One module behind both doors — the flag on the item and the assistant's
// prepared report (server/routes/itemReports.js; the assistant only prepares,
// the learner's press sends the same request). What a report does, per kind:
//
//   - Its answers count neither way. Evidence rows that hold it lose it: a row
//     that was only this item is deleted, a sitting that held it is re-scored
//     without it (and below MIN_GATE_QUESTIONS stops being an assessment), and
//     the topic's estimate is replayed from what is left (`rescoreNode`).
//   - It is not served again: a bank question leaves every bank holding it, a
//     feed row is closed, a model-written card is deleted and the learner's
//     own card is parked until they edit it, a drill item is filtered out on
//     the client by the reports listed here, a probe question stops seeding.
//   - Undo puts back exactly what was taken, from the record the report kept.
//
// An assistant's answer and an AI drawing test nothing, so their report moves
// no evidence: the answer is no longer told back to the assistant
// (`reportedAnswers`, chatTurn.js) and the drawing is not shown.
//
// The note is the learner's own words: it is kept here and handed to the
// rewrite's prompt, never written to the activity log (metadata only).

import db, { NOW_ISO } from './database.js';
import { answerId, answerIso, answerIsOn } from './answerTime.js';
import { getNodeMastery, recordOnce, rescoreNode } from './mastery.js';
import { logActivity } from './activityLog.js';
import { getProbeById, applyProbeSeeds } from './placement.js';
import { findDrills, parseDrillBody } from './drillCheck.js';
import { bankRefOfFeedKey } from './questionTrust.js';
import { cardAnswerIsCorrect } from './cardEvidence.js';
import { askedAs } from './sittingReview.js';
import { BY_APP, logScheduleEvent, restore, softDelete } from './softDelete.js';
import { KeyedError, k } from './clientError.js';
import { syncPhotoCards } from './photoCards.js';
import { comparingTopics } from './comparisonTopics.js';
import { unvoidAnswers, voidAnswers } from './answerLog.js';

export const REPORT_REASONS = ['wrong', 'unclear', 'off_topic', 'offensive', 'other'];
export const REPORT_NOTE_MAX = 1000;
// Where a report was sent from: a closed vocabulary, so it may reach the
// activity log beside the kind and the reason.
export const REPORT_SURFACES = new Set([
    'feed', 'quiz', 'mastery_check', 'placement', 'drill', 'review', 'lesson', 'paper', 'topic', 'assistant', 'mock', 'sight',
]);

// A parked card's next review: past every due query (`next_review <= now`)
// and not NULL, which the queues read as a new card.
export const PARKED_UNTIL = '9999-12-31T00:00:00.000Z';

const UUID = /^[A-Za-z0-9-]{8,64}$/;

// Every statement is prepared once, by its text: a report walks banks,
// evidence rows and review logs in loops, and the page context asks about
// each item on screen.
const prepared = new Map();
function stmt(sql) {
    let s = prepared.get(sql);
    if (!s) { s = db.prepare(sql); prepared.set(sql, s); }
    return s;
}

const safeParse = (text, fallback = null) => {
    if (text == null) return fallback;
    try { return JSON.parse(text) ?? fallback; } catch { return fallback; }
};

/** FNV-1a, 32 bits — `drillItemKey` in src/components/drills/parseDrill.ts. */
function fnv(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
}

/** One drill item's identity: a card's id in the card drill, else its prompt and key. */
export function drillItemKey({ prompt, answer, cardId = null }) {
    if (Number.isSafeInteger(cardId) && cardId > 0) return `c${cardId}`;
    return `i${fnv(`${String(prompt ?? '')}\u0000${String(answer ?? '')}`)}`;
}

/** A drawing's identity: its kind and code (`visualRef` in src/utils/itemReports.ts). */
export const visualKey = (kind, code) => `${fnv(`${kind}\u0000${code}`)}-${String(code).length.toString(36)}`;
const VISUAL_CODE_MAX = 200_000;
// The most of an answer or a drawing's code a report keeps.
const REPORT_COPY_CHARS = 20_000;

/**
 * The drill's identity among a topic's drills — `drillKeyOf` on the client,
 * which hashes the fence's text as the markdown renderer hands it over: without
 * its last newline (Markdown.tsx).
 */
function drillKeyOf(body) { return `f${fnv(String(body).replace(/\n$/, ''))}`; }

/**
 * What a ref names, or null. Refs are the client's and the assistant's way to
 * point at an item; the server resolves every one against its own copy.
 *   fi:<feedItemId>                 a feed row (question, lesson, paper exercise)
 *   q:<uuid>                        a bank question, wherever it is asked
 *   card:<id>                       a flashcard
 *   probe:<probeId>:<index>         a placement question
 *   drill:<nodeId>:<drillKey>:<itemKey>   one item of a drill
 *   photo:<uuid>                    a topic's photo, asked "which one is this?"
 *   msg:<id>                        an answer of the assistant's
 *   vis:<hash>                      an AI drawing, by its kind and code (`visualKey`)
 */
export function parseRef(ref) {
    const s = String(ref ?? '').trim();
    let m;
    if ((m = /^photo:(.+)$/.exec(s)) && UUID.test(m[1])) return { type: 'photo', uuid: m[1] };
    if ((m = /^msg:(\d{1,12})$/.exec(s))) return { type: 'msg', messageId: Number(m[1]) };
    if ((m = /^vis:([0-9a-f]{8}-[0-9a-z]{1,6})$/.exec(s))) return { type: 'vis', key: m[1] };
    if ((m = /^fi:(\d{1,12})$/.exec(s))) return { type: 'fi', feedItemId: Number(m[1]) };
    if ((m = /^q:(.+)$/.exec(s)) && UUID.test(m[1])) return { type: 'q', uuid: m[1] };
    if ((m = /^card:(\d{1,12})$/.exec(s))) return { type: 'card', cardId: Number(m[1]) };
    if ((m = /^probe:(\d{1,12}):(\d{1,3})$/.exec(s))) return { type: 'probe', probeId: Number(m[1]), index: Number(m[2]) };
    if ((m = /^drill:(\d{1,12}):(f[0-9a-f]{8}|cards):((?:i[0-9a-f]{8})|(?:c\d{1,12}))$/.exec(s))) {
        const itemKey = m[3].startsWith('c') ? `c${Number(m[3].slice(1))}` : m[3];
        return { type: 'drill', nodeId: Number(m[1]), drillKey: m[2], itemKey };
    }
    return null;
}

/**
 * The one spelling of a ref (`card:007` is `card:7`), or null. Reports are
 * found by this text, so every ref is spelled this way before it is looked up
 * or stored: a second spelling would file a second report on one item.
 */
export function canonicalRef(ref) {
    const p = parseRef(ref);
    return p ? refOf(p) : null;
}

const projectOf = (nodeId) => stmt('SELECT project_id FROM live_nodes nodes WHERE id = ?').get(nodeId)?.project_id ?? null;

/** Every bank row holding this question: its own copy and review copies elsewhere. */
function banksHolding(uuid) {
    const rows = stmt(`SELECT id, node_id, questions, generated_by FROM live_quizzes quizzes WHERE instr(questions, ?) > 0 ORDER BY id`).all(uuid);
    const out = [];
    for (const r of rows) {
        const qs = safeParse(r.questions);
        if (!Array.isArray(qs)) continue;
        qs.forEach((q, index) => { if (q && typeof q === 'object' && q.uuid === uuid) out.push({ quizId: r.id, nodeId: r.node_id, index, question: q, stamp: r.generated_by }); });
    }
    return out;
}

/** The question's own topic: the bank that holds it as its own, else the topic a review copy names. */
function questionHome(holders) {
    const own = holders.find(h => !h.question.isGhost);
    if (own) return { nodeId: own.nodeId, question: own.question };
    const ghost = holders[0];
    return ghost ? { nodeId: Number(ghost.question.ghostNodeId) || ghost.nodeId, question: ghost.question } : null;
}

/** What a question looks like to the learner and to the assistant: no stamps, no bookkeeping. */
function questionView(q) {
    if (!q || typeof q !== 'object') return null;
    const out = { question: q.question, type: q.type || 'multiple_choice' };
    for (const k of ['options', 'correct_answer', 'explanation', 'tolerance', 'unit', 'items', 'language', 'tests_form']) {
        if (q[k] !== undefined) out[k] = q[k];
    }
    return out;
}

/**
 * The model id in a provenance stamp: `{"provider","model"}` (`aiProvenance()`),
 * `{"model","via":"import"}` (a course file's claim), a meta blob holding
 * `model`, or the bare id a question's own claim carries. Null when it names none.
 */
function stampModel(stamp) {
    const v = typeof stamp === 'string' && stamp.trim().startsWith('{') ? safeParse(stamp) : stamp;
    const model = v && typeof v === 'object' ? v.model : v;
    return typeof model === 'string' && model.trim() ? model.trim() : null;
}

/** A stamp that is a file's claim (`"via":"import"`): the learner brought the
 *  row in, whichever model the file says wrote it, so it is theirs, not the app's. */
function importedStamp(stamp) {
    const v = typeof stamp === 'string' && stamp.trim().startsWith('{') ? safeParse(stamp) : stamp;
    return !!v && typeof v === 'object' && v.via === 'import';
}

/** A row's `generated_by` as who wrote it: `{ model }`, or null when no model did (NULL = none). */
const stampWriter = (stamp) => {
    const model = stampModel(stamp);
    return model ? { model } : null;
};

/**
 * Who wrote a course, said once on its page (each item no longer says it): a
 * model that wrote any of what it teaches or tests. Read as `writtenBy` reads
 * each item: a topic's or a bank's or card's stamp, and any feed lesson,
 * question or practice row (only feedGen writes those). A hand-typed outline
 * the feed teaches is still a model's text where the learner reads it. Null
 * when nothing in the course is a model's. `nodes`: the course's topics the
 * caller already holds.
 */
export function courseWriter(projectId, nodes = []) {
    for (const n of nodes) {
        const w = stampWriter(n.generated_by);
        if (w) return w;
    }
    const inCourse = 'node_id IN (SELECT id FROM live_nodes nodes WHERE project_id = ?)';
    const row = stmt(`SELECT meta FROM feed_items WHERE ${inCourse} AND kind IN ('lesson', 'question', 'reask', 'practice') AND status <> 'skipped' LIMIT 1`).get(projectId);
    if (row) return { model: stampModel(safeParse(row.meta, {})) };
    for (const table of ['live_quizzes quizzes', 'live_flashcards flashcards']) {
        for (const r of stmt(`SELECT generated_by FROM ${table} WHERE ${inCourse} AND generated_by IS NOT NULL`).iterate(projectId)) {
            const w = stampWriter(r.generated_by);
            if (w) return w;
        }
    }
    return null;
}

/**
 * Text of a drill's home, each with who wrote it: the topic's Overview and its
 * Material notes (the node's own stamp), and its lesson rows (always a model's).
 */
function drillSources(nodeId) {
    const out = [];
    const node = stmt('SELECT description, generated_by FROM live_nodes nodes WHERE id = ?').get(nodeId);
    if (node?.description) out.push({ text: node.description, by: stampWriter(node.generated_by) });
    for (const n of stmt('SELECT description, generated_by FROM live_nodes nodes WHERE parent_id = ? AND is_note = 1').all(nodeId)) {
        if (n.description) out.push({ text: n.description, by: stampWriter(n.generated_by) });
    }
    for (const r of stmt(`SELECT content, meta FROM feed_items WHERE node_id = ? AND kind = 'lesson'`).all(nodeId)) {
        if (r.content) out.push({ text: r.content, by: { model: stampModel(safeParse(r.meta, {})) } });
    }
    return out;
}

/**
 * Every drill in a node's texts: `{ key, body, by, parsed }`. `parsed` is
 * filled on first use and kept (null for a body that does not parse), so many
 * refs into one drill parse it once.
 */
function drillsOf(nodeId) {
    const out = [];
    for (const { text, by } of drillSources(nodeId)) {
        for (const d of findDrills(text)) out.push({ key: drillKeyOf(d.body), body: d.body, by, parsed: undefined });
    }
    return out;
}

function findDrillItem(nodeId, drillKey, itemKey, drills = null) {
    if (drillKey === 'cards') {
        const m = /^c(\d+)$/.exec(itemKey);
        const card = m ? stmt('SELECT id, node_id, front, back, generated_by FROM live_flashcards flashcards WHERE id = ?').get(Number(m[1])) : null;
        return card && card.node_id === nodeId
            ? { prompt: card.front, answer: card.back, cardId: card.id, by: stampWriter(card.generated_by) } : null;
    }
    for (const d of drills ?? drillsOf(nodeId)) {
        if (d.key !== drillKey) continue;
        if (d.parsed === undefined) d.parsed = parseDrillBody(d.body) ?? null;
        const parsed = d.parsed;
        const hit = parsed?.items.find(it => drillItemKey(it) === itemKey);
        if (hit) return { prompt: hit.prompt, answer: hit.answer, title: parsed.title || null, by: d.by };
    }
    return null;
}

/**
 * Every bank holding each of these questions, in one pass over the banks:
 * `banksHolding` for many uuids at once.
 */
function banksHoldingAll(uuids) {
    const out = new Map(uuids.map(u => [u, []]));
    if (!uuids.length) return out;
    const rows = stmt(`SELECT id, node_id, questions, generated_by FROM live_quizzes quizzes WHERE ${uuids.map(() => 'instr(questions, ?) > 0').join(' OR ')} ORDER BY id`).all(...uuids);
    for (const r of rows) {
        const qs = safeParse(r.questions);
        if (!Array.isArray(qs)) continue;
        qs.forEach((q, index) => {
            const list = q && typeof q === 'object' ? out.get(q.uuid) : null;
            if (list) list.push({ quizId: r.id, nodeId: r.node_id, index, question: q, stamp: r.generated_by });
        });
    }
    return out;
}

/** The bank copies a standing report took out of their banks (its `undo`), named as `banksHolding` names them. */
function reportedHolders(p) {
    const undo = safeParse(activeFor(refOf(p))?.undo, {});
    return (undo?.banks || []).flatMap(b => (b?.taken || [])
        .filter(t => t?.question?.uuid === p.uuid)
        .map(t => ({ quizId: b.quizId, index: t.index, question: t.question,
            // The stamp the report kept; a report filed before it kept one reads the bank.
            stamp: 'stamp' in b ? b.stamp : (stmt('SELECT generated_by FROM live_quizzes quizzes WHERE id = ?').get(b.quizId)?.generated_by ?? null) })));
}

/**
 * Who wrote the item a ref names, for the "Written by AI" its flag shows (EU AI
 * Act Art. 50: a reader is told which text a model wrote). `{ model }` when a
 * model did, `model` null for a model's row older than its stamp; null when a
 * person did, a file claimed nothing, or the item is gone.
 *
 * Read from what the row says, never from its text. A feed row or placement
 * question is a model's by where it lives (only feedGen and placement.js write
 * them), stamped or not. A bank question, card or topic is a model's only when
 * stamped: one made before its table had the column reads as a person's. A
 * stamped text keeps its stamp when a person edits it in the app; a course
 * update that rewrites it takes the file's claim instead (courseUpdate.js).
 *
 * `memo` (from `writtenByRefs`) holds what one request already read.
 */
export function writtenBy(ref, memo = null) {
    const p = typeof ref === 'string' ? parseRef(ref) : ref;
    if (!p) return null;
    if (p.type === 'fi') {
        // Only feedGen writes the rows a learner reads here, each a model's.
        const row = stmt('SELECT kind, meta FROM feed_items WHERE id = ?').get(p.feedItemId);
        return row && ['lesson', 'question', 'reask', 'practice'].includes(row.kind) ? { model: stampModel(safeParse(row.meta, {})) } : null;
    }
    if (p.type === 'q') {
        let holders = memo?.banks.get(p.uuid) ?? banksHolding(p.uuid);
        // A standing report took it out of its banks: the copies it kept speak for it.
        if (!holders.length) holders = reportedHolders(p);
        const own = holders.filter(h => !h.question.isGhost);
        // The question's own claim (a course file's), else its bank's stamp. A
        // review copy's bank is the practice quiz that borrowed it, so a copy
        // on its own speaks only through its own claim. One uuid held as its
        // own by two topics (two files claimed it) shares one ref: a model's
        // claim on either copy marks it, so model text is never left unmarked.
        if (own.length) return own.map(h => stampWriter(h.question.generated_by) ?? stampWriter(h.stamp)).find(Boolean) ?? null;
        return holders.map(h => stampWriter(h.question.generated_by)).find(Boolean) ?? null;
    }
    if (p.type === 'card') {
        const card = stmt('SELECT generated_by FROM live_flashcards flashcards WHERE id = ?').get(p.cardId)
            ?? safeParse(activeFor(refOf(p))?.undo, {})?.card;
        return stampWriter(card?.generated_by);
    }
    if (p.type === 'probe') {
        // Only placement.js writes these, each a model's.
        const probes = memo?.probes;
        if (probes && !probes.has(p.probeId)) probes.set(p.probeId, getProbeById(p.probeId));
        const q = (probes ? probes.get(p.probeId) : getProbeById(p.probeId))?.questions?.[p.index];
        return q ? { model: stampModel(q.generated_by) } : null;
    }
    if (p.type === 'msg') {
        const row = stmt("SELECT generated_by FROM chat_messages WHERE id = ? AND role = 'assistant'").get(p.messageId);
        return row ? { model: stampModel(row.generated_by) } : null;
    }
    if (p.type === 'drill') {
        const drills = memo?.drills;
        if (drills && !drills.has(p.nodeId)) drills.set(p.nodeId, drillsOf(p.nodeId));
        return findDrillItem(p.nodeId, p.drillKey, p.itemKey, drills?.get(p.nodeId) ?? null)?.by ?? null;
    }
    return null;
}

/**
 * `writtenBy` for each ref, keyed by the ref as asked; a ref no model wrote is
 * left out. One request reads the banks once, and each topic's drills and each
 * placement once, however many refs name them.
 */
export function writtenByRefs(refs) {
    const asked = [...new Set((refs || []).filter(r => typeof r === 'string'))];
    const uuids = [...new Set(asked.map(parseRef).filter(p => p?.type === 'q').map(p => p.uuid))];
    const memo = { banks: banksHoldingAll(uuids), drills: new Map(), probes: new Map() };
    const out = {};
    for (const ref of asked) {
        const by = writtenBy(ref, memo);
        if (by) out[ref] = by;
    }
    return out;
}

/**
 * The item a ref names, as the server holds it, or null.
 * `{ ref, kind, nodeId, projectId, item, modelWritten }` — `kind` is what the
 * learner sees: question | lesson | paper | card | drill | probe | photo | answer | visual.
 */
export function resolveTarget(ref) {
    const p = typeof ref === 'string' ? parseRef(ref) : ref;
    if (!p) return null;
    return liveTarget(p) || reportedTarget(p);
}

/**
 * An item a standing report took away (a question out of its bank, a model's
 * card deleted, a lesson out for a rewrite) is still on the learner's screen
 * until they move on: it is named by the copy the report kept, so the
 * assistant can still talk about it and the flag can still show its Undo.
 */
function reportedTarget(p) {
    const ref = refOf(p);
    const row = ref ? activeFor(ref) : null;
    if (!row) return null;
    return {
        ref, kind: row.kind, nodeId: row.node_id, projectId: row.project_id,
        item: safeParse(row.item, {})?.view ?? null, modelWritten: row.kind !== 'card' || !!safeParse(row.undo, {})?.card,
        parsed: p, gone: true,
    };
}

function refOf(p) {
    if (p.type === 'fi') return `fi:${p.feedItemId}`;
    if (p.type === 'q') return `q:${p.uuid}`;
    if (p.type === 'card') return `card:${p.cardId}`;
    if (p.type === 'probe') return `probe:${p.probeId}:${p.index}`;
    if (p.type === 'drill') return `drill:${p.nodeId}:${p.drillKey}:${p.itemKey}`;
    if (p.type === 'photo') return `photo:${p.uuid}`;
    if (p.type === 'msg') return `msg:${p.messageId}`;
    if (p.type === 'vis') return `vis:${p.key}`;
    return null;
}

function liveTarget(p) {
    if (p.type === 'fi') {
        const row = stmt('SELECT id, node_id, kind, seq, content, status FROM feed_items WHERE id = ?').get(p.feedItemId);
        if (!row) return null;
        const kind = row.kind === 'question' || row.kind === 'reask' ? 'question' : row.kind === 'lesson' ? 'lesson' : row.kind === 'practice' ? 'paper' : null;
        if (!kind) return null;
        const content = kind === 'lesson' ? row.content : safeParse(row.content);
        const item = kind === 'question' ? questionView(content)
            // The brief only: the reference solution is the key, kept off every
            // card until the learner has worked it (server/feed.js).
            : kind === 'paper' ? { brief: content?.brief || '' }
            : { text: String(content || '').slice(0, 4000) };
        return { ref: `fi:${row.id}`, kind, nodeId: row.node_id, projectId: projectOf(row.node_id), item, modelWritten: true, parsed: p };
    }
    if (p.type === 'q') {
        const holders = banksHolding(p.uuid);
        const home = questionHome(holders);
        if (!home) return null;
        return { ref: `q:${p.uuid}`, kind: 'question', nodeId: home.nodeId, projectId: projectOf(home.nodeId), item: questionView(home.question), modelWritten: true, parsed: p };
    }
    if (p.type === 'card') {
        const card = stmt('SELECT id, node_id, front, back, covers, generated_by FROM live_flashcards flashcards WHERE id = ?').get(p.cardId);
        if (!card) return null;
        return {
            ref: `card:${card.id}`, kind: 'card', nodeId: card.node_id, projectId: projectOf(card.node_id),
            // An imported card is parked like the learner's own, never deleted
            // as the app's: the deck or course file they chose is its source.
            item: { front: card.front, back: card.back, ...(card.covers ? { covered: true } : {}) }, modelWritten: card.generated_by != null && !importedStamp(card.generated_by), parsed: p,
        };
    }
    if (p.type === 'probe') {
        const probe = getProbeById(p.probeId);
        const q = probe?.questions?.[p.index];
        if (!q) return null;
        // A probe question leaves the server without its key until it is
        // answered (routes/placement.js): the report's preview keeps that.
        const item = questionView(q);
        if (!(probe.answers || []).some(a => Number(a?.questionIndex) === p.index)) {
            delete item.correct_answer;
            delete item.explanation;
        }
        return { ref: `probe:${p.probeId}:${p.index}`, kind: 'probe', nodeId: q.node_id ?? null, projectId: probe.projectId, item, modelWritten: true, parsed: p };
    }
    if (p.type === 'drill') {
        const hit = findDrillItem(p.nodeId, p.drillKey, p.itemKey);
        if (!hit) return null;
        return {
            ref: `drill:${p.nodeId}:${p.drillKey}:${p.itemKey}`, kind: 'drill', nodeId: p.nodeId, projectId: projectOf(p.nodeId),
            item: { prompt: hit.prompt, answer: hit.answer }, modelWritten: p.drillKey !== 'cards', parsed: p,
        };
    }
    if (p.type === 'photo') {
        // The archive's photo a model picked for an example (server/topicPhotos.js).
        const row = stmt(`SELECT p.uuid, p.node_id, p.hash, p.subject, p.shows, n.title, n.project_id FROM node_photos p
            JOIN live_nodes n ON n.id = p.node_id WHERE p.uuid = ? AND p.status = 'found' AND p.hash IS NOT NULL`).get(p.uuid);
        if (!row) return null;
        return {
            ref: `photo:${row.uuid}`, kind: 'photo', nodeId: row.node_id, projectId: row.project_id,
            item: { hash: row.hash, topic: row.title, subject: row.subject, shows: row.shows || '' }, modelWritten: true, parsed: p,
        };
    }
    if (p.type === 'msg') {
        const row = stmt("SELECT id, content FROM chat_messages WHERE id = ? AND role = 'assistant'").get(p.messageId);
        return row ? {
            ref: `msg:${row.id}`, kind: 'answer', nodeId: null, projectId: null,
            item: { text: row.content.slice(0, REPORT_COPY_CHARS) }, modelWritten: true, parsed: p,
        } : null;
    }
    return null;
}

/**
 * A drawing lives inside a text (a topic, a lesson, an answer), so no row is
 * its own: the client sends its code, which has to be the one its ref names.
 */
function visualTarget(p, visual) {
    if (!visual) return null;
    if (visualKey(visual.kind, visual.code) !== p.key) throw new ReportError(400, BAD_REF);
    const nodeId = visual.nodeId != null && projectOf(visual.nodeId) != null ? visual.nodeId : null;
    return {
        ref: refOf(p), kind: 'visual', nodeId, projectId: nodeId == null ? null : projectOf(nodeId),
        item: { kind: visual.kind, code: visual.code.slice(0, REPORT_COPY_CHARS) }, modelWritten: true, parsed: p,
        // The answer it stands in: the report goes when that does (database.js item_reports_message_ad).
        messageId: visual.messageId,
    };
}

const evidenceRow = (id) => stmt('SELECT * FROM mastery_evidence WHERE id = ?').get(id);

/**
 * Take a share out of one evidence row: `ds` of its score and `dt` of its total,
 * the voided entries moved to `metadata.voided`. A row left with nothing is
 * deleted, its sitting review with it. The before-image goes on `undo`.
 */
function shrinkEvidence(undo, row, { ds, dt, keep = null, voided = [] }) {
    if (dt <= 0) return;
    const sitting = stmt('SELECT * FROM sitting_reviews WHERE evidence_id = ?').get(row.id) || null;
    const total = row.total - dt;
    const score = Math.max(0, Math.min(total, row.score - ds));
    if (total <= 0) {
        stmt('DELETE FROM mastery_evidence WHERE id = ?').run(row.id);
    } else {
        const meta = safeParse(row.metadata, {}) || {};
        if (keep) meta.items = keep;
        meta.voided = [...(Array.isArray(meta.voided) ? meta.voided : []), ...voided];
        stmt('UPDATE mastery_evidence SET score = ?, total = ?, metadata = ? WHERE id = ?')
            .run(score, total, JSON.stringify(meta), row.id);
    }
    // The before-image, and this report's own share of the row: two reports
    // can take items out of one sitting, and undoing the first must give back
    // only what it took (`restoreEvidence`).
    undo.evidence.push({ before: row, sitting, share: { ds: row.score - score, dt, voided }, after: total <= 0 ? null : evidenceRow(row.id) });
    const n = undo.moved[row.node_id] || (undo.moved[row.node_id] = { score: 0, total: 0 });
    // Placement rows never moved the counters (no BKT on a probe answer).
    if (row.evidence_type !== 'placement') { n.score += Math.min(ds, row.score); n.total += dt; }
}

/** Void the entries of `metadata.items` that `match` picks, on every row given. */
function voidItems(undo, rows, match) {
    for (const row of rows) {
        const meta = safeParse(row.metadata, null);
        if (!Array.isArray(meta?.items)) continue;
        const hit = meta.items.filter(match);
        if (!hit.length) continue;
        shrinkEvidence(undo, row, {
            ds: hit.filter(e => e?.c).length,
            dt: hit.length,
            keep: meta.items.filter(e => !match(e)),
            voided: hit,
        });
    }
}

/** Snapshot every touched topic's estimate, then replay each from what is left. */
function rescoreTouched(undo, nodesBefore) {
    for (const [nodeId, before] of nodesBefore) {
        // Nothing was taken from this topic (an item never answered): its
        // estimate is left exactly as it is.
        if (!undo.evidence.some(e => e.before.node_id === nodeId)) continue;
        const moved = undo.moved[nodeId] || { score: 0, total: 0 };
        rescoreNode(nodeId, { score: -moved.score, total: -moved.total });
        undo.mastery.push({ before, after: getNodeMastery(nodeId) });
    }
}

const masteryNow = (nodeId) => ({ ...getNodeMastery(nodeId) });

/** How many answers the reports not undone took out of one evidence row (their before-images say). */
function takenFromRow(row) {
    return stmt('SELECT undo FROM item_reports WHERE node_id IS ? AND undone_at IS NULL').all(row.node_id)
        .flatMap(r => safeParse(r.undo, {})?.evidence || [])
        .filter(e => e?.before?.id === row.id)
        .reduce((n, e) => n + (Number(e.share?.dt) || 0), 0);
}

function reportBankQuestion(undo, target) {
    const { uuid } = target.parsed;
    const holders = banksHolding(uuid);
    const home = questionHome(holders);
    const stem = typeof home?.question?.question === 'string' ? home.question.question : null;
    // Review copies that do not carry their source's uuid: the same stem and
    // key asked as a review of the same topic (`askedAs`). Looked for as
    // written inside the stored JSON (quotes and newlines escaped).
    const needle = stem ? JSON.stringify(stem).slice(1, -1) : null;
    const ghostCopies = (needle ? stmt(`SELECT id, questions FROM live_quizzes quizzes WHERE instr(questions, ?) > 0`).all(needle) : [])
        .flatMap(r => {
            const qs = safeParse(r.questions);
            return Array.isArray(qs) ? qs.map((q, index) => ({ quizId: r.id, index, question: q })) : [];
        })
        .filter(h => h.question?.isGhost && h.question.question === stem && Number(h.question.ghostNodeId) === Number(target.nodeId)
            && h.question.uuid !== uuid && askedAs(h, home.question));
    const all = [...holders, ...ghostCopies];
    const uuids = new Set([uuid, ...ghostCopies.map(h => h.question.uuid).filter(Boolean)]);
    const positions = all.map(h => ({ quizId: h.quizId, index: h.index }));

    // Evidence first, while the legacy feed keys still point at their positions.
    // A mock exam from the course names its questions the same way (server/mockExams.js).
    const rows = stmt(`SELECT * FROM mastery_evidence WHERE node_id = ? AND evidence_type IN ('quiz', 'mastery_check', 'mock') ORDER BY id`).all(target.nodeId);
    voidItems(undo, rows, e => uuids.has(e?.u));
    // A topic that compares this one asks its questions in its own check
    // (comparisonTopics.js), and that check names them by uuid like any other.
    for (const comparing of comparingTopics(target.nodeId)) {
        voidItems(undo, stmt(`SELECT * FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'mastery_check' ORDER BY id`).all(comparing), e => uuids.has(e?.u));
    }
    for (const row of rows) {
        if (undo.evidence.some(x => x.before.id === row.id)) continue;
        const meta = safeParse(row.metadata, null);
        if (meta?.source !== 'feed') continue;
        const byUuid = typeof meta.uuid === 'string' && uuids.has(meta.uuid);
        const ref = !meta.uuid ? bankRefOfFeedKey(meta.key) : null;
        const byPlace = ref && positions.some(p => p.quizId === ref.quizId && p.index === ref.index);
        if (byUuid || byPlace) shrinkEvidence(undo, row, { ds: row.score, dt: row.total });
    }
    // A sitting whose evidence does not name its items: its kept record
    // (`sitting_reviews`) says which questions it asked and how each went. Only
    // a complete record, one entry per counted answer, is matched, by stem and
    // key (`askedAs`). The record is never shortened, so answers earlier
    // reports took out of the row are counted back first.
    if (stem) {
        for (const row of rows) {
            if (undo.evidence.some(x => x.before.id === row.id)) continue;
            const meta = safeParse(row.metadata, null);
            if (Array.isArray(meta?.items) || meta?.source === 'feed') continue;
            const review = safeParse(stmt('SELECT items FROM sitting_reviews WHERE evidence_id = ?').get(row.id)?.items, null);
            if (!Array.isArray(review) || review.length !== row.total + takenFromRow(row)) continue;
            const hit = review.filter(e => askedAs(e, home.question));
            if (hit.length) shrinkEvidence(undo, row, { ds: hit.filter(e => e.correct === true).length, dt: hit.length });
        }
    }

    // Then out of every bank, highest index first so the rest keep theirs.
    const byQuiz = new Map();
    for (const h of all) {
        if (!byQuiz.has(h.quizId)) byQuiz.set(h.quizId, []);
        byQuiz.get(h.quizId).push(h);
    }
    for (const [quizId, hs] of byQuiz) {
        const row = stmt('SELECT * FROM live_quizzes quizzes WHERE id = ?').get(quizId);
        const qs = safeParse(row?.questions);
        if (!Array.isArray(qs)) continue;
        const taken = [];
        for (const h of [...hs].sort((a, b) => b.index - a.index)) {
            const at = qs[h.index]?.uuid === h.question.uuid && qs[h.index]?.question === h.question.question ? h.index : -1;
            if (at < 0) continue;
            taken.push({ index: at, question: qs[at] });
            qs.splice(at, 1);
        }
        if (!taken.length) continue;
        stmt('UPDATE quizzes SET questions = ? WHERE id = ?').run(JSON.stringify(qs), quizId);
        // The bank's stamp goes with it: a bank deleted later would take its writer along.
        undo.banks.push({ quizId, stamp: row.generated_by ?? null, taken: taken.reverse() });
    }
    return [...uuids].map(u => `q:${u}`);
}

function reportFeedRow(undo, target) {
    const id = target.parsed.feedItemId;
    const row = stmt('SELECT * FROM feed_items WHERE id = ?').get(id);
    undo.feedRow = row;
    const result = safeParse(row.result, null);
    if (row.status === 'ready') {
        stmt(`UPDATE feed_items SET status = 'consumed', consumed_at = ${NOW_ISO}, result = ? WHERE id = ?`)
            .run(JSON.stringify({ reported: true }), id);
    } else {
        stmt('UPDATE feed_items SET result = ? WHERE id = ?').run(JSON.stringify({ ...(result || {}), reported: true }), id);
    }
    if (target.kind === 'question') {
        const rows = stmt(`SELECT * FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'quiz' ORDER BY id`).all(target.nodeId);
        for (const r of rows) {
            const meta = safeParse(r.metadata, null);
            if (meta?.source === 'feed' && meta.key === `fi-${id}`) shrinkEvidence(undo, r, { ds: r.score, dt: r.total });
        }
    }
    if (target.kind === 'paper') {
        const attempts = new Set(stmt('SELECT id FROM paper_attempts WHERE feed_item_id = ?').all(id).map(a => a.id));
        const rows = stmt(`SELECT * FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'paper' ORDER BY id`).all(target.nodeId);
        for (const r of rows) {
            const meta = safeParse(r.metadata, null);
            if (attempts.has(Number(meta?.attemptId))) shrinkEvidence(undo, r, { ds: r.score, dt: r.total });
        }
    }
}

/** The ref a card's answers in a drill of the topic's cards were logged under (server/routes/mastery.js). */
const cardDrillRef = (card) => `drill:${card.node_id}:cards:c${card.id}`;

function voidCardEvidence(undo, card) {
    const ratings = stmt(`SELECT id, uuid, rating FROM review_log WHERE card_id = ? AND source = 'app' ORDER BY id`).all(card.id);
    undo.reviewsThrough = ratings.at(-1)?.id ?? 0;
    // An earlier report on this card, settled by an edit, already took the
    // ratings up to its `reviewsThrough` out of these rows (the evidence keeps
    // its from/through span), so only the edited version's ratings are left.
    const taken = stmt(`SELECT undo FROM item_reports WHERE item_key = ? AND undone_at IS NULL`).all(`card:${card.id}`)
        .reduce((m, r) => Math.max(m, Number(safeParse(r.undo, {})?.reviewsThrough) || 0), 0);
    const rows = stmt(`SELECT * FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'flashcard' ORDER BY id`).all(card.node_id);
    for (const r of rows) {
        const meta = safeParse(r.metadata, null);
        // An observation names its reviews by uuid (cardEvidence.js); one from before uuids by its row span.
        const named = Array.isArray(meta?.reviews) ? new Set(meta.reviews) : null;
        const from = Number(meta?.from), through = Number(meta?.through);
        if (!named && (!Number.isInteger(from) || !Number.isInteger(through))) continue;
        const inside = ratings.filter(x => x.id > taken && (named ? named.has(x.uuid) : x.id >= from && x.id <= through));
        if (inside.length) shrinkEvidence(undo, r, { ds: inside.filter(x => cardAnswerIsCorrect(x.rating)).length, dt: inside.length });
    }
    const drills = stmt(`SELECT * FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'drill' ORDER BY id`).all(card.node_id)
        .filter(r => safeParse(r.metadata, null)?.drillKey === 'cards');
    voidItems(undo, drills, e => e?.k === `c${card.id}`);
}

function reportCard(undo, target) {
    const card = stmt('SELECT * FROM live_flashcards flashcards WHERE id = ?').get(target.parsed.cardId);
    voidCardEvidence(undo, card);
    if (target.modelWritten) {
        // A card the model wrote goes: the learner never asked for it.
        // Deleted softly, as the app: its reviews stay with it, and the undo
        // restores the same row.
        undo.card = card;
        softDelete('flashcards', card.id, { by: BY_APP });
    } else {
        // The learner's own card (written or imported) is theirs to fix: parked
        // until it is edited, never deleted.
        undo.parked = { cardId: card.id, nextReview: card.next_review };
        stmt('UPDATE flashcards SET next_review = ? WHERE id = ?').run(PARKED_UNTIL, card.id);
        logScheduleEvent(card.id, 'park', { schedule: { next_review: PARKED_UNTIL } });
    }
    return [target.ref, cardDrillRef(card)];
}

function reportDrillItem(undo, target) {
    const { nodeId, drillKey, itemKey } = target.parsed;
    const rows = stmt(`SELECT * FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'drill' ORDER BY id`).all(nodeId)
        .filter(r => safeParse(r.metadata, null)?.drillKey === drillKey);
    voidItems(undo, rows, e => e?.k === itemKey);
}

/**
 * A photo's answers: one evidence row each (server/photoPractice.js), all on
 * the photo's topic. Its card (server/photoCards.js) asks the same thing, so it
 * goes too, with its reviews' share of the evidence, as a reported card the app
 * made does; the undo puts back the same row.
 */
function reportPhoto(undo, target) {
    const rows = stmt(`SELECT * FROM mastery_evidence WHERE node_id = ? AND json_extract(metadata, '$.source') = 'sight'
        AND json_extract(metadata, '$.photo') = ? ORDER BY id`).all(target.nodeId, target.parsed.uuid);
    for (const r of rows) shrinkEvidence(undo, r, { ds: r.score, dt: r.total });
    const card = stmt('SELECT * FROM live_flashcards flashcards WHERE photo_uuid = ?').get(target.parsed.uuid);
    if (card) {
        voidCardEvidence(undo, card);
        undo.card = card;
        softDelete('flashcards', card.id, { by: BY_APP });
    }
    return card ? [target.ref, cardDrillRef(card)] : [target.ref];
}

function reportProbeQuestion(undo, target) {
    const { probeId, index } = target.parsed;
    const row = stmt('SELECT questions, created_at FROM placement_probes WHERE id = ?').get(probeId);
    const qs = safeParse(row.questions, []);
    const q = qs[index];
    qs[index] = { ...q, reported: true };
    stmt('UPDATE placement_probes SET questions = ? WHERE id = ?').run(JSON.stringify(qs), probeId);
    undo.probe = { probeId, index };
    const rows = stmt(`SELECT * FROM mastery_evidence WHERE node_id = ? AND evidence_type = 'placement' ORDER BY id`).all(q.node_id);
    for (const r of rows) {
        const meta = safeParse(r.metadata, null);
        const named = meta?.probeId != null;
        const mine = named ? Number(meta.probeId) === probeId && Number(meta.questionIndex) === index
            // Written before probe answers named their question: the probe asks
            // one question per topic, so its row is the topic's placement row
            // written since the probe opened.
            : String(r.created_at) >= String(row.created_at).replace('T', ' ').slice(0, 19);
        if (mine) shrinkEvidence(undo, r, { ds: r.score, dt: r.total });
    }
}

/**
 * A question in a course mock that is still being answered leaves the server
 * without its key (server/mockExams.js): the report's preview keeps that until
 * the mock is finished. What is STORED stays whole. The assistant's page
 * context withholds the key only for items the mock itself lists
 * (server/pageContext.js), so the same question in a quiz keeps its key there.
 */
export function isOpenMockRef(ref) {
    if (typeof ref !== 'string' || !ref.startsWith('q:')) return false;
    return !!stmt(`
        SELECT 1 FROM exam_paper_parts pp
        JOIN exam_papers e ON e.id = pp.paper_id AND e.source = 'course'
        JOIN mock_sittings s ON s.paper_id = e.id AND s.status <> 'done'
        WHERE json_extract(pp.item, '$.uuid') = ? LIMIT 1
    `).get(ref.slice(2));
}

export function withoutOpenMockKey(ref, view) {
    if (!view || !isOpenMockRef(ref)) return view;
    const { correct_answer: _key, explanation: _why, tolerance: _tol, ...rest } = view;
    return rest;
}

/** A card whose question is a photo alone: there are no words to write again. @param {{ front?: string | null } | null | undefined} card */
export const onlyAPicture = (card) => !String(card?.front ?? '').trim();

function publicReport(row) {
    if (!row) return null;
    const item = safeParse(row.item, {}) || {};
    const rewrite = safeParse(row.rewrite, null);
    const undo = safeParse(row.undo, {}) || {};
    return {
        id: row.id,
        ref: row.item_key,
        kind: row.kind,
        nodeId: row.node_id,
        projectId: row.project_id,
        reason: row.reason,
        note: row.note || null,
        surface: row.surface || null,
        createdAt: row.created_at,
        undoneAt: row.undone_at || null,
        item: withoutOpenMockKey(row.item_key, item.view ?? null),
        // A card the learner wrote or imported is theirs to fix: the editor is
        // offered instead of a rewrite.
        editable: row.kind === 'card' && !!undo.parked,
        canRewrite: ['question', 'lesson', 'paper'].includes(row.kind) || (row.kind === 'card' && !!undo.card && !onlyAPicture(undo.card)),
        rewrite,
    };
}

const reportById = (id) => stmt('SELECT * FROM item_reports WHERE id = ?').get(id);

// A report stands until it is undone, or — on the learner's own card — until
// they edited the card: it is theirs again, shows the flag again and can be
// reported again. The edited report still keeps the ratings of the version
// they reported out of the evidence (cardEvidence.js reads it directly).
const STANDING = `undone_at IS NULL AND (rewrite IS NULL OR json_extract(rewrite, '$.state') IS NOT 'edited')`;
const activeFor = (ref) => stmt(`SELECT * FROM item_reports WHERE item_key = ? AND ${STANDING} ORDER BY id DESC LIMIT 1`).get(ref);

export function getReport(id) { return publicReport(reportById(id)); }

/** The refs starting with `prefix` (`photo:`) that a report stands on, as a Set. */
export function standingRefs(prefix) {
    return new Set(stmt(`SELECT item_key FROM item_reports WHERE substr(item_key, 1, length(?)) = ? AND ${STANDING}`)
        .all(prefix, prefix).map(r => r.item_key));
}

/** Which of these messages a report stands on: not told to the assistant as its own words. */
export function reportedAnswers(messageIds) {
    return new Set(messageIds.filter(id => activeFor(`msg:${id}`)));
}

const BAD_REF = k('ref must name one item (fi:, q:, card:, probe:, drill:, photo:, msg: or vis:)');

export class ReportError extends KeyedError {
    constructor(status, key, params) { super(key, params); this.status = status; }
}

/** Validate what a client sent; returns the clean fields or throws a ReportError (400). */
export function readReportBody(body) {
    const ref = typeof body?.ref === 'string' ? canonicalRef(body.ref) : null;
    if (!ref) throw new ReportError(400, BAD_REF);
    const reason = body?.reason;
    if (!REPORT_REASONS.includes(reason)) throw new ReportError(400, `reason must be one of: ${REPORT_REASONS.join(', ')}`);
    let note = body?.note;
    if (note != null && typeof note !== 'string') throw new ReportError(400, 'note must be text');
    note = typeof note === 'string' ? note.trim() : '';
    if (note.length > REPORT_NOTE_MAX) throw new ReportError(400, `note must be at most ${REPORT_NOTE_MAX} characters`);
    const surface = typeof body?.surface === 'string' && REPORT_SURFACES.has(body.surface) ? body.surface : null;
    let visual = null;
    if (body.visual != null) {
        const { kind, code, nodeId, messageId } = body.visual;
        if (typeof kind !== 'string' || !/^[a-z0-9]{1,24}$/.test(kind) || typeof code !== 'string' || code.length > VISUAL_CODE_MAX) {
            throw new ReportError(400, BAD_REF);
        }
        visual = { kind, code, nodeId: Number.isSafeInteger(nodeId) && nodeId > 0 ? nodeId : null, messageId: Number.isSafeInteger(messageId) && messageId > 0 ? messageId : null };
    }
    return { ref, reason, note: note || null, surface, visual };
}

const reportTx = db.transaction(({ ref, reason, note, surface, visual }) => {
    const existing = activeFor(ref);
    if (existing) return { report: publicReport(existing), existing: true };
    const parsed = parseRef(ref);
    const target = parsed.type === 'vis' ? visualTarget(parsed, visual) : resolveTarget(ref);
    if (!target) throw new ReportError(404, 'That item is not here any more.');
    if (!answerIsOn(target.nodeId)) throw new ReportError(409, 'This answer belongs to something that is no longer in this library.');

    const undo = { evidence: [], mastery: [], banks: [], moved: {}, ...(target.messageId ? { messageId: target.messageId } : {}) };
    const touched = new Set([target.nodeId].filter(n => n != null));
    // A bank question may also have been answered in the check of a topic
    // that compares its own (comparisonTopics.js).
    if (target.parsed.type === 'q' && target.nodeId != null) for (const id of comparingTopics(target.nodeId)) touched.add(id);
    // Rows on other topics are never touched otherwise, but a card's or question's own
    // topic is where every row lives — snapshot it before anything moves.
    const nodesBefore = new Map([...touched].map(n => [n, masteryNow(n)]));

    // Each handler returns the refs its item's answers were logged under
    // (server/answerLog.js): its own, and any copy it reported with it.
    let answerRefs = [target.ref];
    if (target.parsed.type === 'q') answerRefs = reportBankQuestion(undo, target);
    else if (target.parsed.type === 'fi') reportFeedRow(undo, target);
    else if (target.parsed.type === 'card') answerRefs = reportCard(undo, target);
    else if (target.parsed.type === 'drill') reportDrillItem(undo, target);
    else if (target.parsed.type === 'probe') reportProbeQuestion(undo, target);
    else if (target.parsed.type === 'photo') answerRefs = reportPhoto(undo, target);
    // Their answers stop counting with the item; the undo gives back exactly these.
    undo.answers = voidAnswers(answerRefs);

    if (target.parsed.type === 'probe') {
        const probe = getProbeById(target.parsed.probeId);
        applyProbeSeeds(probe.projectId, probe);
    } else {
        rescoreTouched(undo, nodesBefore);
    }

    const info = stmt(`
        INSERT INTO item_reports (kind, item_key, node_id, project_id, reason, note, surface, item, undo, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(target.kind, target.ref, target.nodeId, target.projectId, reason, note, surface,
        JSON.stringify({ view: target.item }), JSON.stringify(undo), answerIso());
    return { report: publicReport(reportById(Number(info.lastInsertRowid))), existing: false };
});

/**
 * File a report, or return the one already standing on that item (a second
 * press, the assistant preparing one the flag already sent). One a page kept
 * (server/answerTime.js) is filed once by its id, dated when it was made: sent
 * again it is that report, also when the learner has undone it since. Throws a
 * ReportError for a bad body (400) or an item that is gone (404).
 */
export function fileReport(body) {
    const clean = readReportBody(body);
    let out = null;
    const { duplicate, outcome } = recordOnce('item_report', answerId(), () => {
        out = reportTx(clean);
        return { report: reportById(out.report.id).uuid };
    }, `report|${clean.ref}|`);
    if (duplicate) return { report: publicReport(stmt('SELECT * FROM item_reports WHERE uuid = ?').get(outcome.report)), existing: true };
    if (!out.existing) {
        // Three closed vocabularies: the kind, one of REPORT_REASONS (readReportBody
        // refuses any other word) and one of REPORT_SURFACES. The note is the
        // learner's own text and never reaches the log.
        const closedWords = [out.report.kind, clean.reason, clean.surface].filter(Boolean).join(' · ');
        logActivity({
            area: 'feed', event: 'item.reported', detail: closedWords,
            projectId: out.report.projectId ?? undefined, nodeId: out.report.nodeId ?? undefined,
        });
    }
    return out;
}

/** `list` without one occurrence of each entry in `drop`, compared by value. */
function withoutEntries(list, drop) {
    const left = [...(Array.isArray(list) ? list : [])];
    for (const d of drop || []) {
        const at = left.findIndex(e => JSON.stringify(e) === JSON.stringify(d));
        if (at >= 0) left.splice(at, 1);
    }
    return left;
}

/** A row image with a report's share taken out again (a later report still standing). */
function minusShare(img, share) {
    const meta = safeParse(img.metadata, {}) || {};
    if (share.voided?.length) {
        meta.items = withoutEntries(meta.items, share.voided);
        meta.voided = [...(Array.isArray(meta.voided) ? meta.voided : []), ...share.voided];
    }
    const total = img.total - share.dt;
    return { ...img, total, score: Math.max(0, Math.min(total, img.score - share.ds)), metadata: JSON.stringify(meta) };
}

/** A row image with a report's share given back, its items in their first order. */
function plusShare(img, share, original) {
    const meta = safeParse(img.metadata, {}) || {};
    if (share.voided?.length) {
        const first = safeParse(original.metadata, {})?.items;
        const want = [...(Array.isArray(meta.items) ? meta.items : []), ...share.voided];
        // In the order the sitting first held them; anything else at the end.
        const ordered = [];
        const pool = [...want];
        for (const e of Array.isArray(first) ? first : []) {
            const at = pool.findIndex(x => JSON.stringify(x) === JSON.stringify(e));
            if (at >= 0) ordered.push(pool.splice(at, 1)[0]);
        }
        meta.items = [...ordered, ...pool];
        meta.voided = withoutEntries(meta.voided, share.voided);
        if (!meta.voided.length && !Array.isArray(safeParse(original.metadata, {})?.voided)) delete meta.voided;
    }
    return { ...img, total: img.total + share.dt, score: img.score + share.ds, metadata: JSON.stringify(meta) };
}

const EVIDENCE_COLUMNS = (row) => Object.keys(row);
const sameEvidence = (a, b) => !!a && !!b && EVIDENCE_COLUMNS(b).every(c => (a[c] ?? null) === (b[c] ?? null));

/**
 * The other reports that took something out of one evidence row, oldest
 * first, and whether each still holds its share out. An edited card's report
 * does: the ratings of the version it was about stay out. A comparison
 * topic's check row is also touched by reports on the topics it compares
 * (comparisonTopics.js), so their reports are read too.
 */
function othersOnRow(rowId, rowNodeId, report) {
    return stmt(`SELECT id, undo, undone_at FROM item_reports
        WHERE id <> ? AND (node_id IS ? OR node_id IS ? OR node_id IN (SELECT compared_id FROM topic_comparisons WHERE node_id = ?))
        ORDER BY id`).all(report.id, report.node_id, rowNodeId, rowNodeId)
        .map(r => ({ id: r.id, standing: !r.undone_at, entries: (safeParse(r.undo, {})?.evidence || []).filter(x => x?.before?.id === rowId) }))
        .filter(r => r.entries.length);
}

/**
 * Put back what one report took from one evidence row. With no other report
 * standing on the row (the usual case) that is the row exactly as it was.
 * When another report still holds items of the same sitting out, only this
 * report's share goes back, and the other's stays out.
 */
function restoreEvidence({ before, sitting, share, after }, report) {
    const cols = EVIDENCE_COLUMNS(before);
    const write = (img, exists) => (exists
        ? stmt(`UPDATE mastery_evidence SET ${cols.filter(c => c !== 'id').map(c => `${c} = @${c}`).join(', ')} WHERE id = @id`).run(img)
        : stmt(`INSERT INTO mastery_evidence (${cols.join(', ')}) VALUES (${cols.map(c => `@${c}`).join(', ')})`).run(img));
    const now = evidenceRow(before.id);
    const others = share ? othersOnRow(before.id, before.node_id, report) : [];
    const standing = others.filter(o => o.standing);
    // The row before the FIRST report touched it (evidence rows are written
    // once; only reports change them).
    const first = others[0] && others[0].id < report.id ? others[0].entries[0].before : before;
    if (!standing.length) {
        // Nothing else holds a share of this row out: it goes back to that,
        // so reports undone in any order leave the row exactly as it was.
        if (now) write(first, true);
        else if (first.total > 0) write(first, false);
    } else if (now) {
        // Its items back in the order the sitting first held them.
        write(after && sameEvidence(now, after) ? before : plusShare(now, share, first), true);
    } else {
        // Gone: a later report still standing took the rest of it.
        let img = before;
        for (const o of standing.filter(s => s.id > report.id)) {
            for (const e of o.entries) if (e.share) img = minusShare(img, e.share);
        }
        if (img.total > 0) write(img, false);
    }
    if (sitting && !stmt('SELECT 1 FROM sitting_reviews WHERE evidence_id = ?').get(sitting.evidence_id)) {
        const sc = Object.keys(sitting);
        stmt(`INSERT INTO sitting_reviews (${sc.join(', ')}) VALUES (${sc.map(c => `@${c}`).join(', ')})`).run(sitting);
    }
}

const MASTERY_COLUMNS = ['mastery_score', 'total_attempts', 'correct_attempts', 'last_updated'];

const sameRow = (a, b) => MASTERY_COLUMNS.every(c => (a?.[c] ?? null) === (b?.[c] ?? null));

const undoTx = db.transaction((id) => {
    const row = reportById(id);
    if (!row) throw new ReportError(404, 'No such report.');
    if (row.undone_at) return { report: publicReport(row), undid: false };
    // Settled by an edit: the card is a new version. Putting the report's
    // share back would count the reported version's ratings again (the
    // cut-off in `cardEvidence` holds only while a report has no Undo).
    if (safeParse(row.rewrite, null)?.state === 'edited') {
        throw new ReportError(409, 'This card was edited after it was reported, so there is nothing to undo.');
    }
    const undo = safeParse(row.undo, {}) || {};

    for (const e of [...(undo.evidence || [])].reverse()) restoreEvidence(e, row);

    for (const b of undo.banks || []) {
        const q = stmt('SELECT questions FROM live_quizzes quizzes WHERE id = ?').get(b.quizId);
        const qs = safeParse(q?.questions);
        if (!Array.isArray(qs)) continue;
        for (const t of b.taken) {
            if (qs.some(x => x?.uuid && x.uuid === t.question.uuid && x.question === t.question.question)) continue;
            qs.splice(Math.min(t.index, qs.length), 0, t.question);
        }
        stmt('UPDATE quizzes SET questions = ? WHERE id = ?').run(JSON.stringify(qs), b.quizId);
    }

    if (undo.feedRow) {
        const r = undo.feedRow;
        const now = stmt('SELECT id FROM feed_items WHERE id = ?').get(r.id);
        if (now) {
            stmt('UPDATE feed_items SET status = ?, consumed_at = ?, result = ? WHERE id = ?').run(r.status, r.consumed_at, r.result, r.id);
        } else if (!stmt('SELECT 1 FROM feed_items WHERE node_id = ? AND kind = ? AND seq = ?').get(r.node_id, r.kind, r.seq)) {
            // Rewritten since: the old row comes back only where its slot is free.
            const cols = Object.keys(r);
            stmt(`INSERT INTO feed_items (${cols.join(', ')}) VALUES (${cols.map(c => `@${c}`).join(', ')})`).run(r);
        }
    }

    // The card was withdrawn softly and comes back as the same row. A report
    // filed by an older build removed the row: it comes back from the snapshot.
    const withdrawn = undo.card ? restore('flashcards', undo.card.id, { app: true }) : null;
    if (withdrawn?.refused === 'not_deleted' && !stmt('SELECT 1 FROM flashcards WHERE id = ? /* with deleted */').get(undo.card.id)
        && stmt('SELECT 1 FROM live_nodes nodes WHERE id = ?').get(undo.card.node_id)) {
        const cols = Object.keys(undo.card);
        stmt(`INSERT INTO flashcards (${cols.join(', ')}) VALUES (${cols.map(c => `@${c}`).join(', ')})`).run(undo.card);
        for (const rl of undo.reviews || []) {
            const rc = Object.keys(rl);
            stmt(`INSERT OR IGNORE INTO review_log (${rc.join(', ')}) VALUES (${rc.map(c => `@${c}`).join(', ')})`).run(rl);
        }
    }
    if (undo.parked) {
        const moved = stmt('UPDATE flashcards SET next_review = ? WHERE id = ? AND next_review = ?')
            .run(undo.parked.nextReview, undo.parked.cardId, PARKED_UNTIL).changes;
        if (moved) logScheduleEvent(undo.parked.cardId, 'unpark', { schedule: { next_review: undo.parked.nextReview } });
    }

    if (undo.probe) {
        const p = stmt('SELECT questions FROM placement_probes WHERE id = ?').get(undo.probe.probeId);
        const qs = safeParse(p?.questions, null);
        if (Array.isArray(qs) && qs[undo.probe.index]) {
            const { reported: _r, ...rest } = qs[undo.probe.index];
            qs[undo.probe.index] = rest;
            stmt('UPDATE placement_probes SET questions = ? WHERE id = ?').run(JSON.stringify(qs), undo.probe.probeId);
            const probe = getProbeById(undo.probe.probeId);
            applyProbeSeeds(probe.projectId, probe);
        }
    }

    // The estimate: exactly as it was when nothing has moved it since the
    // report; otherwise replayed from the evidence that is back.
    for (const m of undo.mastery || []) {
        const nodeId = m.before.node_id;
        if (!stmt('SELECT 1 FROM live_nodes nodes WHERE id = ?').get(nodeId)) continue;
        const now = getNodeMastery(nodeId);
        if (sameRow(now, m.after)) {
            stmt(`UPDATE node_mastery SET ${MASTERY_COLUMNS.map(c => `${c} = @${c}`).join(', ')} WHERE node_id = @node_id`).run(m.before);
        } else {
            const moved = undo.moved?.[nodeId] || { score: 0, total: 0 };
            rescoreNode(nodeId, { score: moved.score, total: moved.total });
        }
    }

    // The answers the report voided count again; rows voided by another report stay voided.
    unvoidAnswers(undo.answers);

    stmt(`UPDATE item_reports SET undone_at = ${NOW_ISO} WHERE id = ?`).run(id);
    return { report: publicReport(reportById(id)), undid: true };
});

/** Undo a report: everything it took is put back. Idempotent: a second Undo changes and logs nothing. */
export function undoReport(id) {
    const { report: out, undid } = undoTx.immediate(Number(id));
    // A photo reported before it had a card gets its card now, not at the next start.
    if (undid && out.kind === 'photo' && out.projectId != null) {
        try { syncPhotoCards(out.projectId); } catch { /* made at the next start */ }
    }
    if (undid) logActivity({ area: 'feed', event: 'item.report_undone', detail: out.kind, projectId: out.projectId ?? undefined, nodeId: out.nodeId ?? undefined });
    return out;
}

/**
 * Reports standing (not undone, not settled by an edit) on a topic, a
 * project, or a list of refs. Asked by refs, every ref asked can be answered:
 * the limit is never below their number.
 */
export function listReports({ nodeId = null, projectId = null, refs = null, includeSettled = false, limit = 50 } = {}) {
    const where = [];
    const args = [];
    const keys = Array.isArray(refs) ? [...new Set(refs.map(canonicalRef).filter(Boolean))] : [];
    // A list of refs, even an empty one, is a filter: it never lists every report.
    if (Array.isArray(refs) && !keys.length) return [];
    if (nodeId != null) { where.push('node_id = ?'); args.push(nodeId); }
    if (projectId != null) { where.push('project_id = ?'); args.push(projectId); }
    if (keys.length) { where.push(`item_key IN (${keys.map(() => '?').join(',')})`); args.push(...keys); }
    if (!includeSettled) where.push(STANDING);
    // Not one of a deleted topic or course: its report holds the item's text.
    where.push('(node_id IS NULL OR node_id IN (SELECT id FROM live_nodes))', '(project_id IS NULL OR project_id IN (SELECT id FROM live_projects))');
    const sql = `SELECT * FROM item_reports ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`;
    // Its text varies with the number of refs: prepared here, not kept.
    return db.prepare(sql).all(...args, Math.max(1, Math.min(200, Math.max(limit, keys.length)))).map(publicReport);
}

/** Record what the rewrite did (`{ state, taskId?, at }`). */
export function setRewrite(id, rewrite) {
    stmt('UPDATE item_reports SET rewrite = ? WHERE id = ?').run(JSON.stringify(rewrite), id);
    return getReport(id);
}

/**
 * The feed's generator wrote (`done`) or gave up on (`failed`) a slot a
 * report asked to have written again: those reports stop asking, so a later
 * write of the same slot is not handed an old report's fault
 * (`learnerFaultForSlot`).
 */
export function settleSlotRewrites(nodeId, kind, seq, state) {
    const rows = stmt(`
        SELECT id, undo, rewrite FROM item_reports
        WHERE node_id = ? AND kind = ? AND undone_at IS NULL AND rewrite IS NOT NULL
    `).all(nodeId, kind);
    for (const r of rows) {
        if (safeParse(r.rewrite, {})?.state !== 'requested') continue;
        if ((safeParse(r.undo, {}) || {}).feedRow?.seq === seq) setRewrite(r.id, { state, at: new Date().toISOString() });
    }
}

/** The raw record a rewrite needs: the item as reported and the row's snapshot. */
export function rewriteSource(id) {
    const row = reportById(id);
    if (!row) return null;
    return { row, report: publicReport(row), undo: safeParse(row.undo, {}) || {} };
}

const REASON_WORDS = {
    wrong: 'is wrong',
    unclear: 'is unclear',
    off_topic: 'is not about this topic',
    offensive: 'is offensive or harmful',
    other: 'has a problem',
};

/**
 * The fault a rewrite starts from, in the words the generators' `priorFault`
 * takes: what the learner said, then the version they said it about.
 */
export function learnerFaultText(report) {
    if (!report) return null;
    const what = report.kind === 'lesson' ? 'lesson' : report.kind === 'card' ? 'flashcard' : report.kind === 'paper' ? 'paper exercise' : 'question';
    const note = report.note ? `"${String(report.note).replace(/\s+/g, ' ').slice(0, REPORT_NOTE_MAX)}"` : '';
    // From the assistant the note is its summary of what the learner said,
    // which they confirmed by pressing Report: not their own words.
    const said = !note ? ''
        : report.surface === 'assistant' ? ` The note with the report, from the assistant's talk with them: ${note}.`
        : ` They wrote: ${note}.`;
    const view = report.item ? JSON.stringify(report.item).slice(0, 3000) : '';
    return `A learner reported that the previous ${what} ${REASON_WORDS[report.reason] || REASON_WORDS.other}.${said}`
        + (view ? ` The ${what} they reported was: ${view}. Write a replacement that does not repeat its fault.` : '');
}

/**
 * The learner's fault for a feed slot being rewritten (a reported lesson or
 * paper exercise with a rewrite asked), or null. Read by feedGen when it writes
 * that slot again, so the new lesson starts from what the learner said.
 */
export function learnerFaultForSlot(nodeId, kind, seq) {
    const rows = stmt(`
        SELECT * FROM item_reports
        WHERE node_id = ? AND kind = ? AND undone_at IS NULL AND rewrite IS NOT NULL
        ORDER BY id DESC LIMIT 20
    `).all(nodeId, kind);
    for (const r of rows) {
        const undo = safeParse(r.undo, {}) || {};
        if (undo.feedRow?.seq === seq && safeParse(r.rewrite, {})?.state === 'requested') return learnerFaultText(publicReport(r));
    }
    return null;
}

/**
 * The standing report whose rewrite is asked for this lesson row, by id, or
 * null. The row stays in its slot, hidden as reported, until the writer has
 * the new part: then the new one takes the slot (feedGen.js, through
 * `replaceLessonPart` in server/savedLessons.js), and a rewrite that fails
 * leaves the old text where it was.
 */
export function rewriteAskedFor(row) {
    if (!row?.id || !safeParse(row.result, null)?.reported) return null;
    const rows = stmt(`
        SELECT id, undo, rewrite FROM item_reports
        WHERE node_id = ? AND kind = 'lesson' AND ${STANDING} AND rewrite IS NOT NULL
        ORDER BY id DESC LIMIT 20
    `).all(row.node_id);
    for (const r of rows) {
        if (safeParse(r.rewrite, {})?.state !== 'requested') continue;
        if ((safeParse(r.undo, {}) || {}).feedRow?.id === row.id) return r.id;
    }
    return null;
}

/**
 * Is this card parked by a report that stands? Its schedule is the report's
 * until the report is undone or the card edited: a rating from a page that
 * missed the report (another tab) would put it back in the due queues.
 */
export function parkedByReport(card) {
    if (!card || card.next_review !== PARKED_UNTIL) return false;
    return !!safeParse(activeFor(`card:${card.id}`)?.undo, {})?.parked;
}

/**
 * Is this card gone because of a report that stands (one a model wrote, or its
 * photo's)? The report's Undo brings the same row back, so it is not deleted
 * for good. A report that only parked the card did not take it: a card its
 * owner deletes after that stays deleted, whatever becomes of the report.
 */
export function takenByReport(cardId) {
    const photo = stmt('SELECT photo_uuid FROM flashcards WHERE id = ? /* with deleted */').pluck().get(cardId);
    const took = (ref) => !!safeParse(activeFor(ref)?.undo, {})?.card;
    return took(`card:${cardId}`) || (!!photo && took(`photo:${photo}`));
}

/**
 * A learner's own card was edited: the report on it is settled, the card goes
 * back into its queue, and its ratings from now on count again (the ones made
 * of the version they reported stay out).
 */
export function cardEdited(cardId) {
    // An edit already settled it (`activeFor` no longer finds it): a second
    // edit changes nothing here.
    const row = activeFor(`card:${cardId}`);
    if (!row) return null;
    const undo = safeParse(row.undo, {}) || {};
    if (!undo.parked) return null;
    const moved = stmt('UPDATE flashcards SET next_review = ? WHERE id = ? AND next_review = ?').run(undo.parked.nextReview, cardId, PARKED_UNTIL).changes;
    if (moved) logScheduleEvent(cardId, 'unpark', { schedule: { next_review: undo.parked.nextReview } });
    // Every rating up to now was of the version they reported, so none of them
    // counts; the card's evidence starts again from its next rating.
    const newest = stmt(`SELECT MAX(id) AS id FROM review_log WHERE card_id = ? AND source = 'app'`).get(cardId)?.id ?? 0;
    stmt('UPDATE item_reports SET undo = ? WHERE id = ?').run(JSON.stringify({ ...undo, reviewsThrough: newest }), row.id);
    return setRewrite(row.id, { state: 'edited', at: new Date().toISOString() });
}
