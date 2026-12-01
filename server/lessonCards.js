/**
 * Cards written from a topic's own lesson: the words a language lesson glossed,
 * the terms and facts any other lesson taught.
 *
 * The card writer used to see only the outline (`buildNodeContext`), so a
 * lesson could teach twenty new words and its cards be about none of them.
 * Here is what it now reads instead, what counts as "already a card" across
 * the course, and when a topic's lesson cards are due. The writing itself is
 * `generateMaterial` (server/studyMaterial.js); the timing is feedGen's.
 */
import db, { NOT_REPORTED } from './database.js';
import { teachingText, SPEC_FENCES } from './lessonSources.js';
import { normalizeChoice } from './agentic.js';

const safeParse = (s) => { try { return JSON.parse(s); } catch { return null; } };

/** At most this many cards come from one topic's lesson, however many words it glossed. */
export const LESSON_CARDS_MAX = 12;
/** How much lesson text the card writer reads, split evenly over the parts. */
export const LESSON_CARD_SOURCE_CHARS = 12000;
/** At most this many of the course's existing terms are listed for the writer to skip. */
const KNOWN_TERMS_MAX = 150;
/**
 * A topic finished, or given cards, this many days ago or less is RECENT: its
 * unseen cards may start on Today though the topic left the focus window.
 * Older ones stay where they are, so a course finished last year does not
 * start feeding its old cards in on the day this arrives.
 */
export const RECENTLY_FINISHED_DAYS = 30;
const RETRY_FIRST_MS = 15 * 60 * 1000;
const RETRY_MAX_MS = 24 * 60 * 60 * 1000;

/**
 * The topic's written lesson as the card writer reads it: every part in
 * order under its title, a part the learner reported left out, built visuals
 * as `[visual]`, the sources line and photo markers stripped
 * (`teachingText`). Empty when nothing is written.
 */
export function lessonCardSource(nodeId) {
    const plan = db.prepare(`SELECT content FROM feed_items WHERE node_id = ? AND kind = 'plan' LIMIT 1`).get(nodeId);
    const titles = safeParse(plan?.content)?.parts || [];
    const rows = db.prepare(`
        SELECT seq, content FROM feed_items
        WHERE node_id = ? AND kind = 'lesson' AND ${NOT_REPORTED()}
        ORDER BY seq
    `).all(nodeId);
    const parts = rows
        .map(r => {
            const i = (r.seq + 1) / 2;
            const t = titles[i - 1];
            return { title: (typeof t === 'string' ? t : t?.title) || `Part ${i}`, text: teachingText(r.content).replace(SPEC_FENCES, '[visual]').trim() };
        })
        .filter(p => p.text);
    if (!parts.length) return '';
    const share = Math.floor(LESSON_CARD_SOURCE_CHARS / parts.length);
    return parts
        .map((p, k) => `PART ${k + 1}: ${p.title}\n${p.text.length > share ? `${p.text.slice(0, share).trim()} …` : p.text}`)
        .join('\n\n');
}

/** Is every part the plan names written? A card set is made from the whole lesson, never half of it. */
export function lessonPartsWritten(nodeId, planContent) {
    const parts = safeParse(planContent)?.parts;
    if (!Array.isArray(parts) || !parts.length) return false;
    const have = new Set(db.prepare(`SELECT seq FROM feed_items WHERE node_id = ? AND kind = 'lesson'`).all(nodeId).map(r => r.seq));
    return parts.every((_, i) => have.has(i * 2 + 1));
}

/** What two cards are compared by: a front or a term, case, spacing, quotes and end punctuation aside. */
export function cardKey(s) {
    return normalizeChoice(String(s ?? '').normalize('NFC').replace(/^["'“”„«»‘’`]+|["'“”„«»‘’`]+$/g, ''));
}

/**
 * Everything the course already teaches as a card, as `cardKey`s: the front
 * and the term of every live card in the topic's course, and those of every
 * lesson card the learner removed (a word taken out of a lesson's list is not
 * written back by the next lesson). A card the app withdrew, as when a
 * learner's report has it rewritten, does not block its replacement.
 */
export function courseCardKeys(nodeId) {
    const rows = db.prepare(`
        SELECT f.front, f.term FROM flashcards f JOIN live_nodes n ON n.id = f.node_id
        WHERE n.project_id = (SELECT project_id FROM live_nodes WHERE id = ?)
          AND (f.deleted_at IS NULL OR (f.origin = 'lesson' AND f.deleted_by IS NULL))
    `).all(nodeId);
    const keys = new Set();
    for (const r of rows) {
        for (const v of [r.front, r.term]) {
            const k = cardKey(v);
            if (k) keys.add(k);
        }
    }
    return keys;
}

/** The terms the course's lesson cards already teach, newest first, for the writer to skip. */
export function knownTerms(nodeId) {
    return db.prepare(`
        SELECT f.term FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
        WHERE n.project_id = (SELECT project_id FROM live_nodes WHERE id = ?) AND f.term IS NOT NULL AND f.node_id <> ?
        ORDER BY f.id DESC LIMIT ?
    `).all(nodeId, nodeId, KNOWN_TERMS_MAX).map(r => r.term);
}

/** How many more cards this topic's lesson may make. */
export function lessonCardRoom(nodeId) {
    const have = db.prepare(`SELECT COUNT(*) AS n FROM live_flashcards flashcards WHERE node_id = ? AND origin = 'lesson'`).get(nodeId).n;
    return Math.max(0, LESSON_CARDS_MAX - have);
}

/** The cards a topic's lesson made, as its end lists them. */
export function lessonCardsOf(nodeId) {
    return db.prepare(`
        SELECT id, term, front, back FROM live_flashcards flashcards
        WHERE node_id = ? AND origin = 'lesson' ORDER BY id
    `).all(nodeId);
}

// ---------------------------------------------------------------------------
// The plan's record (`meta.lessonCards`): `{ done: true, made, at }` once
// written; `{ tries, retryAt }` after a failure. Never a skip for good: the
// writer is asked again after a wait that doubles from 15 minutes to a day.
// ---------------------------------------------------------------------------

/** Are this topic's lesson cards still to be written, now? */
export function lessonCardsDue(meta, now = Date.now()) {
    const s = meta?.lessonCards;
    if (!s || typeof s !== 'object') return true;
    if (s.done) return false;
    const at = Date.parse(s.retryAt);
    return !Number.isFinite(at) || at <= now;
}

export function lessonCardsWritten(meta, made, now = Date.now()) {
    return { ...meta, lessonCards: { done: true, made, at: new Date(now).toISOString() } };
}

export function lessonCardsFailed(meta, now = Date.now()) {
    const tries = (Number(meta?.lessonCards?.tries) || 0) + 1;
    const wait = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** (tries - 1));
    return { ...meta, lessonCards: { tries, retryAt: new Date(now + wait).toISOString() } };
}
