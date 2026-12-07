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
import db from './database.js';
import { BY_APP, softDelete } from './softDelete.js';
import { lessonReading } from './savedLessons.js';
import { lessonText } from './promptContext.js';

const safeParse = (s) => { try { return JSON.parse(s); } catch { return null; } };

// Statements prepared on first use and kept: `lessonPartsWritten` runs for
// every candidate topic of every burst.
const prepared = new Map();
const stmt = (sql) => {
    let s = prepared.get(sql);
    if (!s) prepared.set(sql, s = db.prepare(sql));
    return s;
};

/** Written ahead by the feed, at most this many cards come from one topic's lesson, however many words it glossed. */
export const LESSON_CARDS_MAX = 12;
/** How much lesson text the card writer reads, split evenly over the parts. */
export const LESSON_CARD_SOURCE_CHARS = 12000;
/** ...and at most this many estimated tokens of it, so a lesson in a script that costs more tokens a character (CJK) still leaves the writer its room. */
export const LESSON_CARD_SOURCE_TOKENS = 4000;
/** At most this many of the course's existing cards are listed for the writer to skip. */
const KNOWN_TERMS_MAX = 150;
/** A listed card that names no term is shown by its question, cut to this length. */
const KNOWN_FRONT_CHARS = 120;
/** After this many failed writes in a row (the waits between them add up to about a day and a half) a topic's lesson cards stop being asked for. */
export const LESSON_CARD_TRIES = 8;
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
 * The topic's written lesson as the card writer reads it: the one lesson
 * reader's parts (savedLessons.js `lessonReading`: a part the learner reported
 * left out, built visuals as `[visual]`, drills as their pairs, no sources
 * line) in order under their titles, LESSON_CARD_SOURCE_CHARS characters and
 * LESSON_CARD_SOURCE_TOKENS estimated tokens shared evenly over them
 * (promptContext.js `lessonText`). Empty when nothing is written.
 */
export function lessonCardSource(nodeId) {
    return lessonText(lessonReading(nodeId), { chars: LESSON_CARD_SOURCE_CHARS, tokens: LESSON_CARD_SOURCE_TOKENS });
}

/** Is every part the plan names written? A card set is made from the whole lesson, never half of it. */
export function lessonPartsWritten(nodeId, planContent) {
    const parts = safeParse(planContent)?.parts;
    if (!Array.isArray(parts) || !parts.length) return false;
    const have = new Set(stmt(`SELECT seq FROM feed_items WHERE node_id = ? AND kind = 'lesson'`).all(nodeId).map(r => r.seq));
    return parts.every((_, i) => have.has(i * 2 + 1));
}

/**
 * What two cards are compared by: a front or a term, with case, spacing,
 * surrounding quotes and end punctuation aside, and the card markup a deck
 * writes (src/utils/cardText.ts): `**emphasis**` and a kana reading after its
 * kanji (`猫[ねこ]`), so an imported `猫[ねこ]` is the lesson's `猫`. Nothing
 * else inside the text is dropped: "B-cell" and "cell" are two cards, "a.u.b."
 * is not "u.b.".
 */
export function cardKey(s) {
    return String(s ?? '')
        .normalize('NFC')
        .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '$1')
        // The space a deck sets before a base with a reading (`時[じ] 間[かん]`) is
        // only a separator: the card shows 時間, as cardText.ts draws it.
        .replace(/[ 　](?=[\p{Script=Han}々〆ヶ0-9０-９]+\[[ぁ-ゟ゠-ヿㇰ-ㇿｦ-ﾟ]{1,12}\])/gu, '')
        .replace(/(?<=[\p{Script=Han}々〆ヶ0-9０-９])\[[ぁ-ゟ゠-ヿㇰ-ㇿｦ-ﾟ]{1,12}\]/gu, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^["'“”„«»‘’`]+/, '')
        .replace(/["'“”„«»‘’`\s.!?;:,…]+$/, '')
        .trim();
}

/**
 * The cards that count as "the course already teaches this": every live card
 * in the topic's course, and every lesson card the learner removed (a word
 * taken out of a lesson's list is not written back by the next lesson). A card
 * the app withdrew, as when a learner's report has it rewritten, does not
 * block its replacement, and neither does any card of a deleted topic: the
 * learner no longer has those words, so a later lesson may card them again.
 * `?` = the topic.
 */
const COURSE_CARDS = `
    FROM flashcards /* with deleted */ f JOIN live_nodes n ON n.id = f.node_id
    WHERE n.project_id = (SELECT project_id FROM live_nodes WHERE id = ?)
      AND (f.deleted_at IS NULL OR (f.origin = 'lesson' AND f.deleted_by IS NULL))`;

/**
 * Everything the course already teaches as a card (`COURSE_CARDS`), as the
 * `cardKey`s of each one's front and term. `answers`, for a course that
 * teaches a language: each card's back too, since there a card asked the
 * other way ("Translate into Dutch: the desk" -> "het bureau", a deck's
 * meaning-first cards) already teaches the word its answer is. Elsewhere a
 * back is no word of its own: "Water" answering one card is not a card about
 * water.
 */
export function courseCardKeys(nodeId, { answers = false } = {}) {
    const keys = new Set();
    for (const r of stmt(`SELECT f.front, f.term, f.back ${COURSE_CARDS}`).all(nodeId)) {
        for (const v of answers ? [r.front, r.term, r.back] : [r.front, r.term]) {
            const k = cardKey(v);
            if (k) keys.add(k);
        }
    }
    return keys;
}

/**
 * What the writer is told the course already has (`COURSE_CARDS`), for it to
 * skip: each card's term, or its question when it names none (an older card,
 * one written from the outline). The topic's own come first, then the
 * newest, so the cards nearest this lesson are the ones never cut.
 */
export function knownTerms(nodeId) {
    const rows = stmt(`
        SELECT COALESCE(NULLIF(TRIM(f.term), ''), f.front) AS k ${COURSE_CARDS}
        ORDER BY (f.node_id = ?) DESC, f.id DESC LIMIT ?
    `).all(nodeId, nodeId, KNOWN_TERMS_MAX * 2);
    const seen = new Set();
    const out = [];
    for (const { k } of rows) {
        const text = String(k ?? '').replace(/\s+/g, ' ').trim().slice(0, KNOWN_FRONT_CHARS);
        const key = cardKey(text);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(text);
        if (out.length >= KNOWN_TERMS_MAX) break;
    }
    return out;
}

/** How many more cards the feed may write ahead from this topic's lesson. */
export function lessonCardRoom(nodeId) {
    const have = stmt(`SELECT COUNT(*) AS n FROM live_flashcards flashcards WHERE node_id = ? AND origin = 'lesson'`).get(nodeId).n;
    return Math.max(0, LESSON_CARDS_MAX - have);
}

/**
 * A topic's lesson cards no review has met, withdrawn by the app: its plan is
 * being replaced before the learner opened it (feedGen `writePlan`), so they
 * came from a lesson nobody read and would test words it never taught. A card
 * the learner reviewed stays. Withdrawn by the app, they block no card of the
 * new lesson (`COURSE_CARDS`) and free the topic's room. Returns how many.
 */
export function withdrawUnseenLessonCards(nodeId) {
    const ids = stmt(`
        SELECT f.id FROM live_flashcards f
        WHERE f.node_id = ? AND f.origin = 'lesson' AND f.last_reviewed IS NULL
          AND NOT EXISTS (SELECT 1 FROM review_log r WHERE r.card_id = f.id)
    `).pluck().all(nodeId);
    for (const id of ids) softDelete('flashcards', id, { by: BY_APP });
    return ids.length;
}

/** The cards a topic's lesson made, as its end lists them. */
export function lessonCardsOf(nodeId) {
    return stmt(`
        SELECT id, term, front, back FROM live_flashcards flashcards
        WHERE node_id = ? AND origin = 'lesson' ORDER BY id
    `).all(nodeId);
}

// ---------------------------------------------------------------------------
// The plan's record (`meta.lessonCards`): `{ done: true, made, at }` once
// written; `{ tries, retryAt }` after a failure. One failure is never a skip:
// the writer is asked again after a wait that doubles from 15 minutes to a
// day. A lesson it fails on LESSON_CARD_TRIES times running (a model that
// cannot read it, a check that disputes every card) is recorded done with
// `gaveUp`, so it is not asked about every day for ever; the topic's card
// panel and the bulk dialog still write its cards on request.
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

/**
 * The model could not be reached (busy, timed out, down): that says nothing
 * about the lesson, so it uses none of its tries, but the cards wait the
 * first wait before they are asked again. Without it the feed would ask on
 * every pass, and the topic's check, which comes after its cards, would wait
 * behind them for as long as the model stays unreachable.
 */
export function lessonCardsWait(meta, now = Date.now()) {
    const tries = Number(meta?.lessonCards?.tries) || 0;
    return { ...meta, lessonCards: { tries, retryAt: new Date(now + RETRY_FIRST_MS).toISOString() } };
}

export function lessonCardsFailed(meta, now = Date.now()) {
    const tries = (Number(meta?.lessonCards?.tries) || 0) + 1;
    if (tries >= LESSON_CARD_TRIES) {
        return { ...meta, lessonCards: { done: true, made: 0, gaveUp: true, tries, at: new Date(now).toISOString() } };
    }
    const wait = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** (tries - 1));
    return { ...meta, lessonCards: { tries, retryAt: new Date(now + wait).toISOString() } };
}
