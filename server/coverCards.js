// server/coverCards.js — the cards of one picture with covered parts.
//
// One picture, one card per cover number (server/pictureCovers.js says what a
// card holds). The cards share `cover_set`; every edit goes to all of them in
// one transaction, and each is otherwise an ordinary card: its own schedule,
// its own review history, deleted and restored alone.
//
// What stays the same when a picture is edited: a cover that keeps its number
// keeps its card, with every review of it. A cover taken away puts its card in
// Recently deleted; a new one makes a new card. A part covered again gets the
// card it had back, reviews and all, and never a second one beside it.

import { createHash, randomInt, randomUUID } from 'node:crypto';
import db from './database.js';
import { deleteTime, revive, softDelete } from './softDelete.js';
import { writeCard } from './cardWrite.js';
import { cardEdited } from './itemReports.js';
import { markLearnerEdit } from './courseUpdate.js';
import { derivedUuid } from './syncTables.js';
import { LEAF_NODE } from './today.js';
import { statusError } from './clientError.js';
import { imageSize } from './imageHeader.js';
import { sniffMediaType } from './fileKinds.js';
import { keepFile } from './storageRoom.js';
import { statementCache } from './statements.js';
import { cardsOfSet, numbersOf, ownShapes, settleCoverSet } from './coverSets.js';
import { COVER_PICTURE_SIDE, MAX_COVERS, ankiNumber, cleanCovers, coverMedia, coverName, coverNumbers, coveredAgain, coversColumn, nameOfCover, neverAsked, parseCovers, samePlace } from './pictureCovers.js';

const stmt = statementCache();

/** A picture's heading and its note are card sides: the same ceiling as any other. */
const HEADING_MAX = 300;
const NOTE_MAX = 2000;
/** One picture, as the page sends it: it is made smaller there before it is sent. */
export const COVER_PICTURE_BYTES = 12 * 1024 * 1024;
/** The kinds every browser draws and this server can read. */
const PICTURE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const line = (raw, max) => (typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const block = (raw, max) => (typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n').trim().slice(0, max) : '');

/**
 * The card of cover `n` in one course has this uuid in every copy of the
 * library, so two that made it have one card. The course is part of it: one deck
 * or file added twice holds one set in two courses.
 */
const coverCardUuid = (projectId, set, n) => derivedUuid(['cover-card', stmt('SELECT uuid FROM live_projects projects WHERE id = ?').pluck().get(projectId), set, n]);

/**
 * The number of a part added to a picture that has cards. By chance, not the
 * next one up: two devices apart, or an author and a learner of the course,
 * would both take the next one, and their two parts would be one card. The next
 * one up can also be that of a part deleted for good, whose reviews other copies
 * still hold.
 *
 * Nor one that would be another part's in Anki (`ankiNumber`): its reviews would
 * go to that card. `taken` holds the deleted parts too, whose cards a deck made
 * before may still have. Only a picture that used up Anki's numbers shares one.
 */
function addedNumber(taken) {
    const inAnki = new Set([...taken].map(ankiNumber));
    let n, tries = 0;
    do n = randomInt(1_000_000, 2_000_000_000); while (taken.has(n) || (inAnki.has(ankiNumber(n)) && ++tries < 10_000));
    return n;
}

function topicFor(nodeId) {
    const node = stmt(`SELECT n.id, n.project_id, n.is_note, (${LEAF_NODE}) AS leaf FROM live_nodes n WHERE n.id = ?`).get(Number(nodeId));
    if (!node) throw statusError(404, 'That topic does not exist.');
    if (node.is_note) throw statusError(400, 'A card belongs to a topic, not to a note.');
    if (!node.leaf) throw statusError(400, 'A card belongs to a topic, not to a section.');
    return node;
}

const mediaColumn = (picture) => JSON.stringify(coverMedia(picture));

const pictureOf = (card) => {
    try {
        const m = JSON.parse(card.media)?.front?.find(x => x?.kind === 'image' && typeof x.hash === 'string');
        return m ? { hash: m.hash, name: m.name ?? null, credit: m.credit ?? null } : null;
    } catch { return null; }
};

/**
 * A covered card's picture as the editor opens it, or null when the card is no
 * such card. Each card says what its own cover is: one restored from Recently
 * deleted comes back with its cover, whatever the others hold.
 */
export function readCoverSet(cardId) {
    const card = stmt('SELECT f.*, n.project_id FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE f.id = ?').get(Number(cardId));
    const covers = card?.cover_set ? parseCovers(card.covers) : null;
    if (!covers) return null;
    const shapes = [];
    const cards = [];
    const rows = cardsOfSet(card.cover_set, card.project_id);
    for (const c of rows) {
        const own = parseCovers(c.covers);
        // Two cards of one part: the opened one stands for it.
        if (!own || (c.id !== card.id && own.ask === covers.ask) || cards.some(x => x.n === own.ask)) continue;
        cards.push({ id: c.id, n: own.ask, name: c.back, reviews: c.review_count ?? 0 });
        shapes.push(...ownShapes(c, own));
    }
    // A cover that never had a card still hides its part (an imported picture can
    // hold some). One whose card was deleted does not come back.
    const known = new Set(numbersOf(card.cover_set, card.project_id));
    shapes.push(...covers.shapes.filter(s => !known.has(s.n) && !shapes.some(x => samePlace(x, s))));
    const read = {
        set: card.cover_set, cardId: card.id, nodeId: card.node_id, projectId: card.project_id,
        heading: card.front, note: card.extra ?? '', hide: covers.hide,
        picture: { ...pictureOf(card), w: covers.w, h: covers.h },
        shapes, cards,
        // The page numbers a new cover past these, until it is saved.
        highest: Math.max(...covers.shapes.map(s => s.n), ...known),
    };
    return { ...read, revision: revisionOf(read, rows) };
}

/** The picture's cards in its topic as rows, the way the topic's card list has them: a page shows a save without asking again. */
const rowsOf = ({ set, projectId, nodeId }) => cardsOfSet(set, projectId).filter(c => c.node_id === nodeId);

/** The pages of the found pictures a topic already has cards from. */
export const picturesUsedIn = (nodeId) => new Set(stmt('SELECT DISTINCT media FROM live_flashcards WHERE node_id = ? AND cover_set IS NOT NULL').all(nodeId)
    .map(card => pictureOf(card)?.credit?.sourceUrl).filter(Boolean));

/** The cards of the picture the learner deleted and can bring back, the last deleted first. */
const deletedOfSet = (set, projectId) => stmt(`SELECT f.* FROM flashcards f /* with deleted */ JOIN live_nodes n ON n.id = f.node_id
    WHERE f.cover_set = ? AND n.project_id = ? AND f.deleted_at IS NOT NULL AND f.deleted_by IS NULL ORDER BY f.deleted_at DESC, f.id DESC`).all(set, projectId);

/**
 * What an edit is made on: the drawing, and every card's heading and picture,
 * since a course update can change those of one card alone. A save made on
 * another one would delete the cards added since, or put a cover drawn on the
 * picture of before on today's.
 */
const revisionOf = ({ heading, note, hide, shapes }, rows) => createHash('sha256')
    .update(JSON.stringify([heading, note, hide, shapes, rows.map((c) => {
        const own = parseCovers(c.covers);
        return [c.id, own?.ask, c.front, pictureOf(c)?.hash, own?.w, own?.h];
    })])).digest('hex').slice(0, 16);

/** The picture's bytes checked and kept in the store: `{ hash, w, h, name }`. */
export function keepCoverPicture(projectId, buf, { filename = null, description = null, describedBy = null } = {}) {
    const type = Buffer.isBuffer(buf) ? sniffMediaType(buf) : null;
    if (!type || !PICTURE_MIMES.has(type.mime)) throw statusError(400, 'That file is not a picture the app can show.');
    const { width: w, height: h } = imageSize(buf);
    if (!(w > 0 && h > 0) || w > COVER_PICTURE_SIDE || h > COVER_PICTURE_SIDE) throw statusError(400, 'That file is not a picture the app can show.');
    const name = String(filename ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 120) || `picture.${type.ext}`;
    const { hash, size } = keepFile('media', buf);
    stmt(`INSERT OR IGNORE INTO media_files (project_id, hash, filename, mime, kind, size, description, described_by)
        VALUES (?, ?, ?, ?, 'image', ?, ?, ?)`).run(projectId, hash, name, type.mime, size, description, describedBy);
    return { hash, w, h, name };
}

/**
 * What the page sent, checked: throws a sentence the learner can act on. `before`
 * is the picture as saved: an import can bring a longer heading or note than the
 * page lets anyone type, and a save about something else must not cut them.
 */
function drawingOf(body, before = null) {
    if (body?.shapes?.length > MAX_COVERS) throw statusError(400, 'A picture can have at most {{max}} covered parts.', { max: MAX_COVERS });
    const shapes = cleanCovers(body?.shapes);
    if (!shapes.length) throw statusError(400, 'Cover at least one part of the picture.');
    return {
        shapes,
        hide: body.hide === 'one' ? 'one' : 'all',
        heading: before && body.heading === before.heading ? before.heading : line(body.heading, Math.max(HEADING_MAX, before?.heading.length ?? 0)),
        note: before && body.note === before.note ? before.note : block(body.note, Math.max(NOTE_MAX, before?.note.length ?? 0)),
    };
}

/** What a drawing covers and calls it, whatever its parts' numbers and order. */
const drawingText = ({ shapes, hide, heading, note }) => JSON.stringify([hide, heading, note, coverNumbers(shapes)
    .map(n => JSON.stringify(shapes.filter(s => s.n === n).map(({ n: _, ...s }) => s))).sort()]);

/**
 * How each new picture was left by the page that made it: its revision, by course
 * and set. Only the last few hundred, and gone with a restart: a page that sends
 * its picture again does so at once.
 */
const leftByPage = new Map();
const LEFT_KEPT = 500;
function rememberLeft(key, revision) {
    leftByPage.delete(key);
    leftByPage.set(key, revision);
    if (leftByPage.size > LEFT_KEPT) leftByPage.delete(leftByPage.keys().next().value);
}

/**
 * Make the cards of a picture. `keep` stores the picture and answers
 * `{ hash, w, h, name, credit }`: it is asked once everything else is known to
 * be in order, so a refused request leaves no file behind. Returns the set as
 * the editor reads it.
 *
 * `body.attempt` names one picture on the page. Sent again because the answer
 * never came, it is the same picture's cards, as drawn now, and no second set.
 * Once another page or device changed those cards, a different drawing is
 * refused, as any save made on an older one is.
 */
export function createCoverSet({ nodeId, keep, body, generatedBy = null, set = null }) {
    const node = topicFor(nodeId);
    const { shapes, hide, heading, note } = drawingOf(body);
    let left = null;
    if (!set && typeof body.attempt === 'string' && /^[0-9a-f]{16,64}$/.test(body.attempt)) {
        const named = derivedUuid(['cover-set', body.attempt]);
        const [made] = cardsOfSet(named, node.project_id);
        left = `${node.project_id}:${named}`;
        if (made) {
            const saved = updateCoverSet(made.id, { ...body, revision: leftByPage.get(left) ?? '' });
            rememberLeft(left, saved.revision);
            return saved;
        }
        // Made and deleted since: those cards stay where they are.
        if (!numbersOf(named, node.project_id).length) set = named; else left = null;
    }
    set ??= randomUUID();
    const picture = keep(node.project_id);
    const media = mediaColumn(picture);
    const ids = db.transaction(() => coverNumbers(shapes).map(n => Number(
        stmt(`INSERT INTO flashcards (node_id, front, back, extra, media, generated_by, covers, cover_set, uuid)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(node.id, heading, nameOfCover(shapes, n), note || null, media, generatedBy,
            coversColumn({ ask: n, hide, w: picture.w, h: picture.h, shapes }), set, coverCardUuid(node.project_id, set, n)).lastInsertRowid)))();
    const saved = readCoverSet(ids[0]);
    if (left) rememberLeft(left, saved.revision);
    return { ...saved, rows: rowsOf(saved), added: ids.length };
}

/**
 * Save an edited picture: `body` as `createCoverSet` takes it, with the
 * `revision` it was read at. Returns the set, with how many cards were added
 * and removed.
 */
export function updateCoverSet(cardId, body) {
    const before = readCoverSet(cardId);
    if (!before) throw statusError(404, 'Flashcard not found');
    const { shapes: drawn, hide, heading, note } = drawingOf(body, before);
    if (body.revision !== undefined && body.revision !== before.revision) {
        // The save whose answer never came, sent again: it is all there.
        if (drawingText({ shapes: drawn, hide, heading, note }) === drawingText(before)) return { ...before, rows: rowsOf(before), added: 0, removed: 0 };
        throw statusError(409, 'These cards were changed in another window or on another device. Close this and open it again.');
    }
    const { set, projectId, nodeId, picture } = before;
    // Covered on every card and asked by none, as before.
    const unasked = new Set(neverAsked(drawn, before));
    if (coverNumbers(drawn).every(n => unasked.has(n))) throw statusError(400, 'Cover at least one part of the picture.');
    let added = 0;
    const removedIds = [];
    db.transaction(() => {
        // Two cards of one part: an update brought it back, and then the learner restored their own.
        const byNumber = () => Map.groupBy(cardsOfSet(set, projectId), c => parseCovers(c.covers)?.ask);
        const kept = byNumber();
        const numbers = new Set(coverNumbers(drawn));
        const fresh = [...numbers].filter(n => !kept.has(n) && !unasked.has(n));
        // Parts this save takes off come first, then those in Recently deleted.
        const gone = !fresh.length ? [] : [...[...kept.values()].flat().filter(c => !numbers.has(parseCovers(c.covers)?.ask)), ...deletedOfSet(set, projectId)].flatMap((card) => {
            const own = parseCovers(card.covers);
            return own ? [{ n: own.ask, name: card.back, shapes: own.shapes.filter(s => s.n === own.ask), card }] : [];
        });
        const old = coveredAgain(drawn, fresh, gone);
        const back = new Set([...old.values()].filter(n => !kept.has(n)).map(n => gone.find(g => g.n === n).card.id));
        added += revive('flashcards', [...back]);
        const taken = new Set([...numbers, ...numbersOf(set, projectId)]);
        const renumbered = new Map(fresh.map(n => {
            const as = old.get(n) ?? addedNumber(taken);
            taken.add(as);
            return [n, as];
        }));
        // Covered again without a name: the name its card has, or the answer would go.
        const named = new Map([...old].filter(([n]) => !nameOfCover(drawn, n)).map(([n, was]) => [n, coverName(gone.find(g => g.n === was).name)]));
        const shapes = drawn.map((s) => {
            const name = named.get(s.n);
            named.delete(s.n);
            return { ...s, ...(renumbered.has(s.n) ? { n: renumbered.get(s.n) } : {}), ...(name ? { name } : {}) };
        });
        const live = byNumber();
        // The one the learner had open. A part of their own can still be on the picture an update replaced.
        const { media } = [...kept.values()].flat().find(c => c.id === before.cardId);
        const places = (list, n) => JSON.stringify(list.filter(s => s.n === n).map(({ name: _, ...s }) => s));
        // In the page's order, so new cards are asked in the order their parts were covered.
        for (const drawnAs of coverNumbers(drawn)) {
            if (unasked.has(drawnAs)) continue;
            const n = renumbered.get(drawnAs) ?? drawnAs;
            const covers = coversColumn({ ask: n, hide, w: picture.w, h: picture.h, shapes });
            if (!live.has(n)) {
                stmt(`INSERT INTO flashcards (node_id, front, back, extra, media, generated_by, covers, cover_set, uuid)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(nodeId, heading, nameOfCover(shapes, n), note || null,
                    media, null, covers, set, coverCardUuid(projectId, set, n));
                added++;
                continue;
            }
            const name = nameOfCover(shapes, n);
            const asDrawn = (list) => JSON.stringify(list.filter(s => s.n === n));
            for (const card of live.get(n)) {
                const was = parseCovers(card.covers);
                const redrawn = !!was && places(was.shapes, n) !== places(shapes, n);
                // The page shows every part on the open picture and each card holds the whole drawing, so
                // every card is on that picture after a save: one drawing is never on two pictures.
                const moved = !!was && pictureOf(card)?.hash !== picture.hash;
                // An answer longer than a name on a cover, or a card's own note, stays as it is until it is changed here.
                const text = {
                    front: heading,
                    back: name === coverName(card.back) ? card.back : name,
                    extra: (card.extra ?? '') === before.note || (!card.extra && back.has(card.id)) ? note || null : card.extra,
                };
                // The words go through the card writer, which settles a report, keeps
                // the speech marks and tells a course update the learner changed them.
                const { status, json } = writeCard(card.id, text);
                if (status !== 200) throw new Error(json?.error ?? `card ${card.id}: ${status}`);
                if (moved) {
                    stmt('UPDATE flashcards SET media = ? WHERE id = ?').run(media, card.id);
                    // The cover is the learner's on this picture, also where its place and the size are the same.
                    markLearnerEdit('card', card.uuid, ['covers']);
                }
                if (covers !== card.covers) {
                    stmt('UPDATE flashcards SET covers = ? WHERE id = ?').run(covers, card.id);
                    // This part or the mode, not another part of the drawing: that is its own card's edit, and a
                    // course update asks about each edit it meets (the drawing is one again after it, coverSets.js).
                    if (hide !== was?.hide || asDrawn(was?.shapes ?? []) !== asDrawn(shapes)) markLearnerEdit('card', card.uuid, ['covers']);
                    // Moving the reported cover is the repair as much as renaming it is.
                    if (!was || redrawn) cardEdited(card.id);
                }
            }
            live.delete(n);
        }
        const at = deleteTime(set);
        for (const card of [...live.values()].flat()) if (softDelete('flashcards', card.id, { at })) removedIds.push(card.id);
    })();
    // Answered from the card that was opened, or a part with two cards would list the other one.
    const live = cardsOfSet(set, projectId);
    const saved = readCoverSet((live.find(c => c.id === before.cardId) ?? live[0]).id);
    // The rows of the topic it was edited in: the picture's first card can be in another.
    return { ...saved, rows: rowsOf(before), added, removed: removedIds.length, removedIds };
}

/**
 * Cards of a picture came back from Recently deleted: the picture's cards hold
 * one drawing again, in today's mode and under today's heading. Without this
 * the others would show the returned parts uncovered, those would show parts
 * taken away since, and the next save would put their old heading on every card.
 * Throws when the picture would have more parts than it can: run it with the
 * restore in one transaction, so the cards then stay deleted.
 */
export function rejoinCoverSet(cardIds) {
    const card = stmt('SELECT f.cover_set, n.project_id FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE f.id = ?').get(Number(cardIds[0]));
    if (!card?.cover_set) return;
    const cards = cardsOfSet(card.cover_set, card.project_id);
    // The others hold the drawing as last saved; only a returned card knows its own part.
    const other = cards.find(c => !cardIds.includes(c.id));
    db.transaction(() => {
        for (const c of cards) {
            if (!other || !cardIds.includes(c.id) || c.front === other.front) continue;
            stmt('UPDATE flashcards SET front = ? WHERE id = ?').run(other.front, c.id);
            markLearnerEdit('card', c.uuid, ['front']);
        }
        if (settleCoverSet(card.cover_set, card.project_id, { last: other ? cardIds : [] }) === null) {
            throw statusError(409, 'A picture can have at most {{max}} covered parts.', { max: MAX_COVERS });
        }
    })();
}

/** The same for a topic that came back with everything under it. */
export function rejoinCoverSetsUnder(nodeId) {
    const back = new Map();
    for (const c of stmt(`WITH RECURSIVE sub(id) AS (SELECT id FROM live_nodes WHERE id = ? UNION ALL SELECT n.id FROM live_nodes n JOIN sub ON n.parent_id = sub.id)
        SELECT f.id, f.cover_set FROM live_flashcards f JOIN sub ON sub.id = f.node_id WHERE f.cover_set IS NOT NULL ORDER BY f.id`).all(nodeId)) {
        back.set(c.cover_set, [...(back.get(c.cover_set) ?? []), c.id]);
    }
    for (const ids of back.values()) rejoinCoverSet(ids);
}

/** Delete every card of the picture: one entry in Recently deleted. */
export function deleteCoverSet(cardId) {
    const found = readCoverSet(cardId);
    if (!found) throw statusError(404, 'Flashcard not found');
    return db.transaction(() => {
        const at = deleteTime(found.set);
        const ids = cardsOfSet(found.set, found.projectId).filter(c => softDelete('flashcards', c.id, { at })).map(c => c.id);
        return { removed: ids.length, ids };
    })();
}
