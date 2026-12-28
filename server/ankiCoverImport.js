// server/ankiCoverImport.js — the drawing on each card of an imported picture.
//
// `notesToCards` (ankiNotes.js) says which notes cover parts of a picture and
// which card asks which number. What is left needs the deck's files: the size
// of the picture the shapes stand on, and for the older add-on's notes the SVG
// files that hold the shapes. A card whose picture or cover is not there is
// dropped with its reason, never shown without what it asks.

import { MAX_MEDIA_BYTES } from './ankiMedia.js';
import { SKIP_REASONS } from './ankiNotes.js';
import {
    MAX_MASK_FILE_BYTES, coverOfFigure, coversOfEntries, drawingFor, pointsToThin, readMasks, tooManyCovers,
} from './ankiCovers.js';
import { sniffMediaType } from './fileKinds.js';
import { shownSize } from './imageHeader.js';
import { ANKI_MAX_NUMBER, cleanCover, pictureCredit, pointsEach } from './pictureCovers.js';
import { derivedUuid } from './syncTables.js';
import { isUuid } from './syncWire.js';

/** What every browser draws. HEIC is not among them. */
const DRAWN = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'image/bmp']);
/** The mask files of one deck, together: hundreds of times what a drawn deck holds. */
const MAX_MASKS_TOTAL_BYTES = 64 * 1024 * 1024;
/** The points of their outlines, together: about a second of work. */
const MAX_MASKS_TOTAL_POINTS = 2_000_000;
/**
 * The drawings of one deck as they are stored, together. Every card holds its
 * picture's whole drawing, so a small file of long outlines asked by hundreds
 * of numbers unfolds to hundreds of megabytes. A thousand pictures of twenty
 * boxes come to 25 MB.
 */
const MAX_DRAWN_TOTAL_BYTES = 64 * 1024 * 1024;
/**
 * Points of the outlines that have to be thinned, together: about three seconds
 * of work. An outline can cost that and cover nothing, so what is stored does
 * not bound it. Drawn by hand it has a dozen points and does not count.
 */
const MAX_THINNED_POINTS = 500_000;
/** Pictures refused for either before the rest is not drawn at all: one of the longest outlines takes a quarter of a second. */
const MAX_REFUSED = 20;
/** The longest this works before other requests get their turn. */
const TURN_MS = 40;

/**
 * Finish the covered cards of `cards`, in place: each gets `covers`, `cover_set`
 * and the picture's credit, or leaves the list with a row in `skipped`.
 *
 *   files  name -> what `extractMedia` stored
 *   read   `(name, cap) => bytes`, from `mediaReader`
 *   mode   'stored' the pictures were extracted; 'sizes' they were not and only
 *          their sizes are wanted (tools/anki-refresh-text.mjs); 'none' the
 *          learner left them out, and a card about a picture with them
 *
 * Returns what the pictures held that no card carries, for the warnings.
 */
export async function finishCovers({ cards, pictures, skipped, deckCounts, files, read, mode }) {
    const left = { pictures: 0, cards: 0, labels: 0, colours: 0, comments: 0, otherMedia: 0, unread: 0 };
    const mine = pictures.map(() => []);
    for (const card of cards) if (card.picture !== undefined) mine[card.picture].push(card);
    const gone = new Set();
    const drop = (card, reason) => {
        gone.add(card);
        skipped.push({ note: card.noteId, reason });
        deckCounts.set(card.deck, (deckCounts.get(card.deck) ?? 1) - 1);
    };
    const sets = new Set();
    const budget = { bytes: 0, points: 0, thinned: 0, drawn: 0, refused: 0, unread: new Set() };
    let since = performance.now();

    for (const [i, row] of pictures.entries()) {
        const own = mine[i];
        // A large deck must not hold up every other request of this process.
        if (performance.now() - since > TURN_MS) { await new Promise(r => setImmediate(r)); since = performance.now(); }
        const dropAll = (reason) => { for (const card of own) drop(card, reason); };
        if (mode === 'none') { dropAll(SKIP_REASONS.COVER_UNSEEN); continue; }
        if (budget.refused >= MAX_REFUSED) { dropAll(SKIP_REASONS.COVER_DECK); continue; }
        const picture = await pictureOf(row, { files, read, mode });
        if (!picture) { dropAll(SKIP_REASONS.COVER_PICTURE); continue; }
        const drawing = row.batch ? await enhancedDrawing(row, picture, { read, budget }) : nativeDrawing(row, picture, budget);
        if (drawing === TOO_LONG) { budget.refused++; dropAll(SKIP_REASONS.COVER_DECK); continue; }
        if (drawing) {
            // As a save here would leave them: a drawing longer than a synced text would stay on this device.
            const most = pointsEach(drawing.list.map(s => s.cover));
            for (const s of drawing.list) if (s.cover.points?.length > most) s.cover = cleanCover(s.cover, most) ?? s.cover;
        }
        const drawn = drawing ? JSON.stringify(drawing.list.map(s => s.cover)).length * new Set(own.map(c => c.ask)).size : 0;
        if (!drawing) { dropAll(SKIP_REASONS.COVER_MANY); continue; }
        if (budget.drawn + drawn > MAX_DRAWN_TOTAL_BYTES) { budget.refused++; dropAll(SKIP_REASONS.COVER_DECK); continue; }
        budget.drawn += drawn;

        const set = setOf(row, sets);
        const seen = new Set();
        // Two of the add-on's notes can ask one mask: the card studied most is the one kept.
        const most = new Map();
        for (const card of own) if (!most.has(card.ask) || (card.sched?.reps ?? 0) > (most.get(card.ask).sched?.reps ?? 0)) most.set(card.ask, card);
        for (const card of own) {
            const n = card.ask;
            if (most.get(n) !== card) { drop(card, SKIP_REASONS.COVER_TWICE); continue; }
            if (!drawing.list.some(s => s.numbers.includes(n))) {
                drop(card, n > ANKI_MAX_NUMBER ? SKIP_REASONS.COVER_MANY : drawing.missing?.has(n) ? SKIP_REASONS.COVER_FILE : SKIP_REASONS.COVER_NONE);
                continue;
            }
            seen.add(n);
            card.covers = { ask: n, hide: row.hide, w: picture.width ?? null, h: picture.height ?? null, shapes: drawingFor(drawing.list, n) };
            card.cover_set = set;
            const credit = pictureCredit(row.credit);
            if (credit) card.credit = credit;
        }
        if (!seen.size) continue;
        left.pictures++;
        left.cards += seen.size;
        left.labels += row.entries?.labels ?? 0;
        left.colours += row.entries?.colours ?? 0;
        left.unread += (row.entries?.unread ?? 0) + drawing.unread;
        left.comments += row.comments;
        left.otherMedia += row.otherMedia;
    }

    let kept = 0;
    for (const card of cards) {
        delete card.picture;
        delete card.ask;
        if (!gone.has(card)) cards[kept++] = card;
    }
    cards.length = kept;
    return left;
}

/** The picture a row stands on, as `{ width, height }`, or null when no browser would draw it. */
async function pictureOf(row, { files, read, mode }) {
    if (!row.image) return null;
    if (mode === 'stored') {
        const file = files.get(row.image.file);
        return file && DRAWN.has(file.mime) ? file : null;
    }
    const buf = await read(row.image.file, MAX_MEDIA_BYTES);
    return buf && DRAWN.has(sniffMediaType(buf)?.mime) ? shownSize(buf) : null;
}

/** The answer for a picture whose outlines are more than what is left for the deck. */
const TOO_LONG = Symbol('too long');
function overThinned(figures, budget) {
    const points = figures.reduce((sum, f) => sum + pointsToThin(f.points), 0);
    if (budget.thinned + points > MAX_THINNED_POINTS) return true;
    budget.thinned += points;
    return false;
}

/** Anki's own note: null when it holds more covers than one picture may. */
function nativeDrawing(row, { width, height }, budget) {
    if (tooManyCovers(row.entries.shapes)) return null;
    if (overThinned(row.entries.shapes, budget)) return TOO_LONG;
    return coversOfEntries(row.entries, width, height);
}

/**
 * The add-on's notes of one picture. The file every note shares (`-O.svg`) holds
 * all the masks; a note's own question file (`-Q.svg`) is read for a mask it
 * does not have. A mask no card asks still covers its part.
 */
async function enhancedDrawing(row, picture, { read, budget }) {
    const found = new Map();   // number -> [{ figures, w, h }]
    const loose = [];
    const missing = new Set();
    const open = async (name) => {
        if (!name || budget.unread.has(name) || budget.bytes > MAX_MASKS_TOTAL_BYTES || budget.points > MAX_MASKS_TOTAL_POINTS) return null;
        const buf = await read(name, MAX_MASK_FILE_BYTES);
        // Asked once: hundreds of notes can name one file that is too large, and each try unpacks it again.
        if (!buf) { budget.unread.add(name); return null; }
        budget.bytes += buf.length;
        try {
            const file = readMasks(buf.toString('utf8'));
            budget.points += file.points;
            // A file without a size of its own was drawn on the picture's.
            const w = file.w || picture.width, h = file.h || picture.height;
            return w > 0 && h > 0 ? { ...file, w, h } : null;
        } catch (err) {
            // A file refused for its points was read up to them.
            budget.points += err?.points ?? 0;
            return null;
        }
    };
    const add = (number, file, mask) => {
        if (!found.has(number)) found.set(number, []);
        found.get(number).push({ figures: mask.figures, w: file.w, h: file.h });
    };
    const take = (file, withLoose) => {
        const known = new Set(found.keys());
        for (const mask of file.masks) {
            if (mask.number > 0) { if (!known.has(mask.number)) add(mask.number, file, mask); }
            else if (withLoose) loose.push({ figures: mask.figures, w: file.w, h: file.h });
        }
    };

    // The add-on writes a new file when its masks are edited: the newest note names it.
    const notes = [...row.masks].sort((a, b) => b.noteId - a.noteId);
    for (const name of new Set(notes.map(k => k.original))) {
        const file = await open(name);
        if (file) take(file, !found.size && !loose.length);
    }
    for (const { number, question } of notes) {
        if (found.has(number)) continue;
        const file = await open(question);
        const asked = file?.masks.find(k => k.asked) ?? file?.masks.find(k => k.number === number);
        if (!asked) { missing.add(number); continue; }
        add(number, file, asked);
        take({ ...file, masks: file.masks.filter(k => k !== asked) }, false);
    }

    const all = [...found].sort(([a], [b]) => a - b);
    let next = Math.max(0, ...all.map(([n]) => n), ...row.masks.map(k => k.number));
    for (const mask of loose) all.push([++next, [mask]]);
    const figures = all.flatMap(([n, masks]) => masks.flatMap(m => m.figures.map(f => ({ n, f, w: m.w, h: m.h }))));
    if (tooManyCovers(figures)) return null;
    if (overThinned(figures.map(x => x.f), budget)) return TOO_LONG;
    const list = [];
    let unread = 0;
    for (const { n, f, w, h } of figures) {
        const cover = coverOfFigure(f, n, w, h);
        if (cover) list.push({ numbers: [n], cover }); else unread++;
    }
    return { list, unread, missing };
}

/**
 * The set the picture's cards share. A note id that is a uuid already (ours is,
 * ankiExport.js) stays; any other names one that is the same on every import.
 */
function setOf(row, sets) {
    let set = !row.batch && isUuid(row.guid) ? row.guid.toLowerCase() : derivedUuid(['anki-picture', row.batch ?? row.guid ?? row.noteId]);
    if (sets.has(set)) set = derivedUuid(['anki-picture', row.batch ?? row.guid, row.noteId]);
    sets.add(set);
    return set;
}
