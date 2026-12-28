// server/pictureCovers.js — a card that asks for one covered part of a picture.
//
// A picture with covers makes one card per cover number. The cards of one
// picture share `flashcards.cover_set`; each holds the whole drawing in
// `flashcards.covers`, so any one of them can be shown, sent or synced alone:
//
//   { "ask": 2, "hide": "all" | "one", "w": 1280, "h": 960,
//     "shapes": [{ "n": 1, "kind": "box" | "circle" | "polygon",
//                  "at": [x0, y0, x1, y1], "points": [[x, y], ...],
//                  "angle": 30, "name": "..." }] }
//
// `n` is the cover's number and stays with it: the card of cover 2 keeps its
// reviews when the cover is moved, renamed or others are removed. A new picture
// counts from 1; a cover added later gets a number by chance (coverCards.js), so
// it is never one that was used before, here or on another device. Learners see
// a part's place in the list, not its number. Covers with one number are one
// question. `ask` is the number this card asks.
// Places are fractions of the picture (0 = left or top, 1 = right or bottom),
// as in server/photoMarkShapes.js, so a cover sits on the same part at any
// size. A turned box (`angle`, degrees clockwise about its middle) and a
// polygon come from imported decks as well as from the editor.
//
// `hide`: 'all' covers every part and asks one, so no answer is given away by
// its neighbour; 'one' covers only the part it asks.
//
// Pure: no database, no model. The page and the server both import it.

export const COVER_KINDS = Object.freeze(['box', 'circle', 'polygon']);
export const HIDE_MODES = Object.freeze(['all', 'one']);
/** More covers than this on one picture is a broken file, not a drawing. */
export const MAX_COVERS = 200;
export const MAX_COVER_POINTS = 100;
/** All outlines of one picture together: every card holds them, and one longer than a synced text would stay on this device. */
const MAX_PICTURE_POINTS = 7000;
/** The widest and tallest picture that can be covered, in pixels. */
export const COVER_PICTURE_SIDE = 12_000;
/** The highest cover number kept. */
export const MAX_COVER_NUMBER = 2 ** 31 - 1;
export const COVER_NAME_MAX = 120;
/** A cover narrower or shorter than this part of the picture cannot be seen or pressed. */
export const MIN_COVER_SIDE = 0.004;

const round = (n) => Math.round(n * 10000) / 10000;
const clamp01 = (n) => Math.min(1, Math.max(0, n));
const finite = (n) => typeof n === 'number' && Number.isFinite(n);

/** What a covered part is called: one line of plain text, '' when it has no name. */
export function coverName(raw) {
    if (typeof raw !== 'string') return '';
    return raw.slice(0, COVER_NAME_MAX * 4)
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
        .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, COVER_NAME_MAX)
        .trim();
}

/** The upright box a list of points fills. */
export function boundsOfPoints(points) {
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** An outline with too many points keeps its form with fewer, and how far it reaches: without its one low point a triangle covers nothing. */
function thinned(points, max) {
    if (points.length <= max) return points;
    const far = [0, 1].flatMap((axis) => {
        // Counted, not spread: a file can hold more points than a call takes arguments.
        let low = 0, high = 0;
        points.forEach((p, i) => { if (p[axis] < points[low][axis]) low = i; if (p[axis] > points[high][axis]) high = i; });
        return [low, high];
    });
    const kept = new Set(far);
    for (let i = 0; i < max && kept.size < max; i++) kept.add(Math.floor(i * points.length / max));
    return points.filter((_, i) => kept.has(i));
}

/** One stored or sent shape in the form above, or null when it covers nothing. */
export function cleanCover(raw, maxPoints = MAX_COVER_POINTS) {
    if (!raw || typeof raw !== 'object' || !COVER_KINDS.includes(raw.kind)) return null;
    const n = Number(raw.n);
    if (!Number.isInteger(n) || n < 1 || n > MAX_COVER_NUMBER) return null;
    const out = { n, kind: raw.kind };
    if (raw.kind === 'polygon') {
        if (!Array.isArray(raw.points)) return null;
        const points = thinned(raw.points.filter(p => Array.isArray(p) && finite(p[0]) && finite(p[1])), maxPoints)
            .map(p => [round(clamp01(p[0])), round(clamp01(p[1]))]);
        if (points.length < 3) return null;
        out.at = boundsOfPoints(points);
        out.points = points;
    } else {
        if (!Array.isArray(raw.at) || raw.at.length !== 4 || !raw.at.every(finite)) return null;
        const [a, b, c, d] = raw.at.map(v => round(clamp01(v)));
        out.at = [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
        const angle = finite(raw.angle) ? ((raw.angle % 360) + 360) % 360 : 0;
        if (angle) out.angle = Math.round(angle * 10) / 10;
    }
    if (!(out.at[2] - out.at[0] >= MIN_COVER_SIDE && out.at[3] - out.at[1] >= MIN_COVER_SIDE)) return null;
    const name = coverName(raw.name);
    if (name) out.name = name;
    return out;
}

/** How many points each outline of a picture may have, so that together they stay under the picture's. */
export const pointsEach = (shapes) => Math.min(MAX_COVER_POINTS, Math.floor(MAX_PICTURE_POINTS / Math.max(1, shapes.filter(s => s?.kind === 'polygon').length)));

/** Every usable shape of a list, in its order. */
export function cleanCovers(list) {
    const shapes = Array.isArray(list) ? list.slice(0, MAX_COVERS) : [];
    const maxPoints = pointsEach(shapes);
    return shapes.map(s => cleanCover(s, maxPoints)).filter(Boolean);
}

const side = (v) => (Number.isInteger(v) && v > 0 && v <= 100_000 ? v : null);

/**
 * A card's `covers` column as an object, or null when this is no such card (no
 * value, not JSON, or nothing left to ask). `raw` may be parsed already.
 */
export function parseCovers(raw) {
    let v = raw;
    if (typeof raw === 'string') {
        try { v = JSON.parse(raw); } catch { return null; }
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const shapes = cleanCovers(v.shapes);
    const ask = Number(v.ask);
    if (!shapes.some(s => s.n === ask)) return null;
    return { ask, hide: v.hide === 'one' ? 'one' : 'all', w: side(v.w), h: side(v.h), shapes };
}

/** What a card's `covers` column holds: one order of fields, so equal drawings are equal text. */
export const coversColumn = ({ ask, hide, w, h, shapes }) => JSON.stringify({ ask, hide, w: w ?? null, h: h ?? null, shapes });

/** The credit a picture carries to the full-screen view, or null when it has none to give. */
export function pictureCredit(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
    const link = (v) => { try { const u = new URL(String(v)); return u.protocol === 'https:' && !u.username && !u.password ? u.toString().slice(0, 600) : null; } catch { return null; } };
    const credit = { author: text(raw.author, 300), licence: text(raw.licence, 80), licenceUrl: link(raw.licenceUrl), sourceUrl: link(raw.sourceUrl) };
    return Object.values(credit).some(Boolean) ? credit : null;
}

/**
 * The `media` of a covered card: the picture on the question side, marked
 * `prompt` so nothing describes it by what is covered
 * (src/components/cardImageAlt.ts). The page draws it on both sides.
 */
export const coverMedia = ({ hash, name = null, credit = null }) => ({
    front: [{ hash, kind: 'image', ...(name ? { name } : {}), prompt: true, ...(credit ? { credit } : {}) }],
    back: [],
});

const pictureIn = (media) => {
    try { return (typeof media === 'string' ? JSON.parse(media) : media)?.front?.find(m => m?.kind === 'image') ?? null; } catch { return null; }
};

/**
 * Whether a file's drawing was made on another picture than the card has here:
 * by the picture's hash, or by its size in a file that does not name one.
 */
export function onOtherPicture(covers, { media, covers: held }) {
    const hash = pictureIn(media)?.hash;
    if (covers.picture && hash) return covers.picture !== hash;
    const has = parseCovers(held);
    return !!(covers.w && covers.h && has?.w && has.h) && (covers.w !== has.w || covers.h !== has.h);
}

/**
 * A covered card in a course file: `covers` is the column's object with the set
 * it belongs to, the picture's credit and its hash (a plain file has no
 * picture, and the drawing is only true of that one), beside the picture's name
 * in `media`.
 */
export function coversForFile(card) {
    const covers = parseCovers(card.covers);
    if (!covers) return null;
    const picture = pictureIn(card.media), credit = pictureCredit(picture?.credit);
    return { set: card.cover_set, ...covers, ...(credit ? { credit } : {}), ...(picture?.hash ? { picture: picture.hash } : {}) };
}

/** A covered card's stored `media` from what a file's names resolved to, or null when its picture is not there. */
export function coveredPicture(media, covers) {
    const stored = typeof media === 'string' ? JSON.parse(media) : media;
    const picture = stored?.front?.find(m => m.kind === 'image');
    return picture ? coverMedia({ ...picture, credit: covers.credit }) : null;
}

/** The same read back from a file someone gave: checked, or null when it asks nothing. */
export function coversFromFile(raw, isUuid) {
    const covers = raw && typeof raw === 'object' ? parseCovers(raw) : null;
    if (!covers) return null;
    return { set: isUuid(raw.set) ? String(raw.set).toLowerCase() : null, ...covers, credit: pictureCredit(raw.credit),
        picture: /^[0-9a-f]{64}$/.test(raw.picture) ? raw.picture : null };
}

/** The highest number a cover can have in Anki, which makes no card for one above it. */
export const ANKI_MAX_NUMBER = 500;
/** From here on up are the places for parts added later: a picture's first parts count from 1. */
const ANKI_LATER_FROM = 101;

/** The number a cover has in an Anki deck. The same on every export and every device, so it is worked out from `n` alone. */
export const ankiNumber = (n) => (n <= ANKI_MAX_NUMBER ? n : ANKI_LATER_FROM + n % (ANKI_MAX_NUMBER - ANKI_LATER_FROM + 1));

/** The numbers a drawing asks, in order: one card each. */
export const coverNumbers = (shapes) => [...new Set(shapes.map(s => s.n))].sort((a, b) => a - b);

/** What the part under cover `n` is called: the first name among its shapes. */
export const nameOfCover = (shapes, n) => shapes.find(s => s.n === n && s.name)?.name ?? '';

/**
 * The covers of a saved picture that make no card: an imported picture can have
 * parts that are always covered and never asked. Named here, one becomes a card.
 */
export const neverAsked = (shapes, saved) => coverNumbers(shapes).filter(n => saved.shapes.some(s => s.n === n)
    && !saved.cards.some(c => c.n === n) && nameOfCover(shapes, n) === nameOfCover(saved.shapes, n));

/**
 * A number for a cover drawn on the page, until it is saved. `used`: numbers of
 * removed covers whose cards still exist. Past the highest number kept, the
 * highest free one: a low one may be a deleted card's.
 */
export function nextCoverNumber(shapes, used = []) {
    const taken = new Set([...shapes.map(s => s.n), ...used]);
    let n = Math.max(0, ...taken) + 1;
    if (n > MAX_COVER_NUMBER) for (n = MAX_COVER_NUMBER; taken.has(n);) n--;
    return n;
}

/**
 * How each shape is drawn on one side of a card:
 *   'asked'    the covered part the card asks for (question side)
 *   'covered'  another part, kept covered so this card gives no other away
 *   'answer'   the part just asked, uncovered and outlined (answer side)
 *   null       not drawn
 * On the answer side the other parts stay covered: they are the next cards'
 * questions. The learner may uncover them there (covers/CoverFace.tsx).
 */
export function coverState(shape, covers, flipped) {
    if (shape.n === covers.ask) return flipped ? 'answer' : 'asked';
    // One part can be two cards' question (`c1,2` in Anki): the other card's cover would stay over the answer.
    if (covers.shapes?.some(s => s.n === covers.ask && samePlace(s, shape))) return null;
    return covers.hide === 'all' ? 'covered' : null;
}

const placeOf = (s) => JSON.stringify([s.kind, s.at, s.points ?? null, s.angle ?? 0]);
/** Do two shapes cover exactly the same part? */
export const samePlace = (a, b) => a === b || placeOf(a) === placeOf(b);

/** Do two upright boxes share any of the picture? */
const touching = (a, b) => Math.min(a.at[2], b.at[2]) > Math.max(a.at[0], b.at[0]) && Math.min(a.at[3], b.at[3]) > Math.max(a.at[1], b.at[1]);

/**
 * Parts covered again after their cover was taken off: each is the old card's
 * part, by its number, its very place, or its name over the same spot. `fresh`:
 * the numbers in `shapes` that have no card. `gone`: the parts whose cover was
 * taken off, `{ n, name, shapes }`, the likeliest first. Answers the old number
 * for each fresh one that has one.
 */
export function coveredAgain(shapes, fresh, gone) {
    const said = (name) => coverName(name).toLowerCase();
    const same = [
        (n, _own, g) => g.n === n,
        (_n, own, g) => own.some(s => g.shapes.some(o => samePlace(o, s))),
        (n, own, g) => !!said(g.name) && said(nameOfCover(shapes, n)) === said(g.name) && own.some(s => g.shapes.some(o => touching(o, s))),
    ];
    const old = new Map(), taken = new Set();
    for (const matches of same) for (const n of fresh) {
        if (old.has(n)) continue;
        const own = shapes.filter(s => s.n === n);
        const g = gone.find(x => !taken.has(x) && ![...old.values()].includes(x.n) && matches(n, own, x));
        if (g) { old.set(n, g.n); taken.add(g); }
    }
    return old;
}

/** The turn's cosine and sine for a shape's middle in the picture's own pixels. */
function turned(points, [cx, cy], angle, w, h) {
    const r = (angle * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r);
    return points.map(([x, y]) => {
        const dx = (x - cx) * w, dy = (y - cy) * h;
        return [cx + (dx * cos - dy * sin) / w, cy + (dx * sin + dy * cos) / h];
    });
}

/**
 * The upright box a shape fills on the picture, a turned one's corners
 * included. `w` and `h` are the picture's sides: a turn is in its pixels, not
 * in fractions.
 */
export function coverBounds(shape, w = 1, h = 1) {
    const [x0, y0, x1, y1] = shape.at;
    if (!shape.angle) return [x0, y0, x1, y1];
    const corners = turned([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], [(x0 + x1) / 2, (y0 + y1) / 2], shape.angle, w || 1, h || 1);
    return boundsOfPoints(corners);
}
