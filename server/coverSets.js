// server/coverSets.js — one drawing on every card of a picture.
//
// Each card of a picture holds the whole drawing (server/pictureCovers.js), and
// an edit writes it to all of them. A course update and a sync bring cards one
// by one: the drawings part, and a card that does not know of a part shows it
// uncovered. Each card is right about its own part, so the drawing is put
// together again from those.

import db from './database.js';
import { statementCache } from './statements.js';
import { derivedUuid } from './syncTables.js';
import { MAX_COVERS, cleanCovers, coverName, coversColumn, parseCovers, samePlace } from './pictureCovers.js';

const stmt = statementCache();

/**
 * The set of a card from a file that names none (one written by hand): the
 * cards with one drawing on one picture are one set. `media` is the card's column.
 */
export const setInFile = (projectId, covers, media) => covers.set
    ?? derivedUuid(['cover-set', projectId, media, JSON.stringify(parseCovers(covers)?.shapes.map(({ n, at }) => [n, at]))]);

/**
 * One set in one course. The course is asked too: a course added twice from
 * one file holds the same set twice, and an edit of one is not an edit of the
 * other.
 */
export const cardsOfSet = (set, projectId) => stmt(`SELECT f.* FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
    WHERE f.cover_set = ? AND n.project_id = ? ORDER BY f.id`).all(set, projectId);

/** Every number the picture's cards ever had in this course, deleted cards included. A copy of the course has its own. */
export const numbersOf = (set, projectId) => stmt(`SELECT f.covers FROM flashcards f /* with deleted */ JOIN nodes n /* with deleted */ ON n.id = f.node_id
    WHERE f.cover_set = ? AND n.project_id = ?`).all(set, projectId)
    .map(r => parseCovers(r.covers)?.ask ?? 0);

/** The parts of pictures these cards ask for, by set: read before the cards go for good. */
export function partsAsked(rows) {
    const parts = new Map();
    for (const r of rows) {
        const ask = r.cover_set ? parseCovers(r.covers)?.ask : null;
        if (ask != null) parts.set(r.cover_set, new Set(parts.get(r.cover_set)).add(ask));
    }
    return parts;
}

/**
 * Those cards are gone for good: the deleted cards of the picture lose their parts too. Nothing would
 * tell a part of a card that is no more from a cover that never had one when they are restored.
 */
export function forgetParts(parts, projectId) {
    for (const [set, asked] of parts) {
        const left = new Set(numbersOf(set, projectId));
        const gone = [...asked].filter(n => !left.has(n));
        if (!gone.length) continue;
        for (const c of stmt(`SELECT f.id, f.covers FROM flashcards f /* with deleted */ JOIN nodes n /* with deleted */ ON n.id = f.node_id
            WHERE f.cover_set = ? AND n.project_id = ? AND f.deleted_at IS NOT NULL`).all(set, projectId)) {
            const covers = parseCovers(c.covers);
            const shapes = covers?.shapes.filter(s => !gone.includes(s.n));
            if (shapes?.length && shapes.length < covers.shapes.length) stmt('UPDATE flashcards SET covers = ? WHERE id = ?').run(coversColumn({ ...covers, shapes }), c.id);
        }
    }
}

/**
 * The shapes a card asks for, called what its answer says: an imported deck, a
 * connected app and a version put back from sync write there and not on the drawing.
 */
export function ownShapes(card, covers) {
    const name = coverName(card.back);
    return covers.shapes.filter(s => s.n === covers.ask).map(({ name: _, ...s }, i) => (name && !i ? { ...s, name } : s));
}

/**
 * Put one drawing on every card of the set, without the parts whose cards were
 * deleted. The order and what is no card's own
 * (the mode, a cover that never had a card) are the lowest number's among the
 * cards not in `last`, which also take the picture of today: it can be another
 * file than when they were deleted. Worked out from the cards' contents alone, so two devices
 * with the same cards write the same drawing and have nothing more to tell each
 * other. Returns how many cards changed, or null when the parts are together more
 * than a picture can have: each card then keeps the drawing it has, whole.
 * `gone`: numbers of cards the learner deleted for good, which no row tells of.
 */
export function settleCoverSet(set, projectId, { last = [], gone = [] } = {}) {
    const cards = [];
    for (const card of cardsOfSet(set, projectId)) {
        const covers = parseCovers(card.covers);
        if (covers) cards.push({ card, covers, late: last.includes(card.id) });
    }
    cards.sort((a, b) => a.late - b.late || a.covers.ask - b.covers.ask || (a.card.uuid < b.card.uuid ? -1 : 1));
    if (!cards.length || cards[0].late) return 0;
    const own = new Map();
    for (const { card, covers } of cards) if (!own.has(covers.ask)) own.set(covers.ask, ownShapes(card, covers));
    const known = new Set([...numbersOf(set, projectId), ...gone]);
    const shapes = [], placed = new Set();
    const place = (n) => { if (!placed.has(n)) { placed.add(n); shapes.push(...own.get(n)); } };
    for (const s of cards[0].covers.shapes) {
        if (own.has(s.n)) place(s.n);
        else if (!known.has(s.n)) shapes.push(s);
    }
    for (const n of own.keys()) place(n);
    const all = shapes.filter(s => own.has(s.n) || !shapes.some(x => own.has(x.n) && samePlace(x, s)));
    // Past the limit the last ones would be cut off, and with them what a card asks.
    if (all.length > MAX_COVERS) return null;
    // Two drawings that fit can be more outline points together than a synced text holds.
    const kept = cleanCovers(all);
    let changed = 0;
    db.transaction(() => {
        const { covers: { hide, w, h }, card: { media } } = cards[0];
        for (const { card, covers, late } of cards) {
            const moved = late && card.media !== media;
            if (moved) stmt('UPDATE flashcards SET media = ? WHERE id = ?').run(media, card.id);
            const column = coversColumn({ ...covers, ...(moved ? { w, h } : {}), hide, shapes: kept });
            changed += stmt('UPDATE flashcards SET covers = ? WHERE id = ? AND covers IS NOT ?').run(column, card.id, column).changes;
        }
    })();
    return changed;
}

/** Every picture whose cards hold drawings that differ, or may still hold a deleted part: in one course, or in the library after a sync brought rows. */
export function settleCoverSets(projectId = null) {
    let changed = 0;
    for (const r of stmt(`SELECT f.cover_set AS cover_set, n.project_id AS project_id FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
        WHERE f.cover_set IS NOT NULL AND (? IS NULL OR n.project_id = ?)
        GROUP BY f.cover_set, n.project_id HAVING COUNT(DISTINCT CASE WHEN json_valid(f.covers) THEN json_remove(f.covers, '$.ask') END) > 1
            OR EXISTS (SELECT 1 FROM flashcards d /* with deleted */ JOIN nodes m /* with deleted */ ON m.id = d.node_id
                WHERE d.cover_set = f.cover_set AND m.project_id = n.project_id AND d.deleted_at IS NOT NULL)`).all(projectId, projectId)) {
        changed += settleCoverSet(r.cover_set, r.project_id) ?? 0;
    }
    return changed;
}
