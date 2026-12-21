// server/photoMarkShapes.js — the marks on a lesson photo, as the app keeps them.
//
// A mark points at one part of a photo: a box or an oval around the part, or
// an arrow whose point touches it, each with the part's name. A model that
// sees the photo writes them in thousandths of its width and height
// (server/photoMarks.js); the app keeps them in fractions (0 = the left or
// top edge, 1 = the right or bottom one), so a mark sits on the same part at
// whatever size the photo is drawn. Stored as JSON in `node_photos.marks`:
//
//   [{ "kind": "box" | "circle" | "arrow", "at": [x0, y0, x1, y1], "label": "..." }]
//
// A box or circle's `at` is its bounds (an oval fills them); an arrow's is
// its tail then its tip. The app picks the tail (`arrowTail`), so the model
// names only the point, which is what it can see. Pure: no database, no model.

export const MARK_KINDS = Object.freeze(['box', 'circle', 'arrow']);
export const MAX_MARKS = 3;
/** A label is a part's name in a few words; anything longer covers the photo. */
export const LABEL_MAX = 48;
/** ...and a label sent longer than this is no part's name even before it is
 *  cleaned: the patterns below never run on more. */
const RAW_LABEL_MAX = 300;
/** A box narrower or shorter than this part of the photo marks nothing a learner can find. */
const MIN_SIDE = 0.02;
/** ...and one over more than this much of it marks the whole photo, not a part. */
const MAX_AREA = 0.6;
/** An arrow's length, as a part of the photo's shorter side, and how far its tail keeps from the edge. */
const ARROW_LENGTH = 0.2;
const EDGE = 0.04;

const round = (n) => Math.round(n * 1000) / 1000;
/** The joiners Persian, Hindi and emoji spell with; every other format character
 *  (a direction override, a zero-width space) is dropped from a label. */
const JOINERS = new Set([String.fromCharCode(0x200c), String.fromCharCode(0x200d)]);
/** A name as compared: case, spacing and punctuation aside. */
const nameKey = (s) => String(s).normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const clamp01 = (n) => Math.min(1, Math.max(0, n));
const finite = (n) => typeof n === 'number' && Number.isFinite(n);

/**
 * A mark's words as the photo shows them: plain text on one line, no link,
 * no control character, no markup; null when nothing is left or it is too
 * long to be a part's name.
 * A tag (`<` with `>`) is no part's name either: the label goes, not just the
 * brackets, which would leave the tag's words standing.
 */
export function markLabel(raw) {
    if (typeof raw !== 'string' || raw.length > RAW_LABEL_MAX) return null;
    if (/<[^>]*>/.test(raw)) return null;
    const text = raw
        // A link in any form: a scheme (http:, javascript:, mailto:), www., a
        // host with a path after it, an e-mail address.
        .replace(/\b[a-z][a-z0-9+.-]*:(?=\S)\S*/gi, ' ')
        .replace(/\bwww\.\S+/gi, ' ')
        .replace(/\S*[\w-]\.[a-z]{2,}\/\S*/gi, ' ')
        .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, ' ')
        .replace(/\p{Cf}/gu, (ch) => (JOINERS.has(ch) ? ch : ''))
        .replace(/[\u0000-\u001f\u007f-\u009f<>[\]{}`*_#|\\]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!text || text.length > LABEL_MAX) return null;
    // Punctuation alone names nothing.
    if (!/[\p{L}\p{N}]/u.test(text)) return null;
    return text;
}

/** A box or oval's bounds, kept only when it marks a part a learner can find. */
function boundsOk([x0, y0, x1, y1]) {
    if (!(x1 - x0 >= MIN_SIDE && y1 - y0 >= MIN_SIDE)) return false;
    return (x1 - x0) * (y1 - y0) <= MAX_AREA;
}

/** How much of the smaller of two crossing outlines the other may cover before one goes. */
const CROSS_SHARE = 0.1;
/** Points taken around an oval's outline, and across a mark on each side,
 *  where an oval leaves no formula for what lies inside it. */
const RIM_POINTS = 64;
const GRID = 32;
/** A box or oval mark's own area: an oval fills π/4 of its bounds. */
const areaOf = ({ kind, at: [x0, y0, x1, y1] }) => (x1 - x0) * (y1 - y0) * (kind === 'circle' ? Math.PI / 4 : 1);
/** How far past an outline a point may fall and still be on it: an oval's
 *  outline points are computed, and land a rounding step off its bounds. */
const SLACK = 1e-9;
/** True when a point lies inside a box or oval mark, its outline included. */
function covers({ kind, at: [x0, y0, x1, y1] }, x, y) {
    if (kind !== 'circle') return x >= x0 - SLACK && x <= x1 + SLACK && y >= y0 - SLACK && y <= y1 + SLACK;
    const rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
    const u = (x - x0 - rx) / rx, v = (y - y0 - ry) / ry;
    return u * u + v * v <= 1 + SLACK;
}
/** Points on a mark's outline: a box's corners, or points around an oval. */
function outline({ kind, at: [x0, y0, x1, y1] }) {
    if (kind !== 'circle') return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
    return Array.from({ length: RIM_POINTS }, (_, i) => {
        const t = (2 * Math.PI * i) / RIM_POINTS;
        return [x0 + rx + rx * Math.cos(t), y0 + ry + ry * Math.sin(t)];
    });
}
/** One mark wholly inside another. Both shapes are convex, so its outline
 *  inside the other is all of it inside. */
const holds = (outer, inner) => outline(inner).every(([x, y]) => covers(outer, x, y));
/** How much of `inner`'s area `outer` covers, from 0 to 1. */
function coveredShare(outer, inner) {
    if (outer.kind !== 'circle' && inner.kind !== 'circle') {
        const w = Math.min(outer.at[2], inner.at[2]) - Math.max(outer.at[0], inner.at[0]);
        const h = Math.min(outer.at[3], inner.at[3]) - Math.max(outer.at[1], inner.at[1]);
        return w > 0 && h > 0 ? (w * h) / areaOf(inner) : 0;
    }
    // An oval in the pair: counted over a grid of points across `inner`.
    const [x0, y0, x1, y1] = inner.at;
    let own = 0, both = 0;
    for (let i = 0; i < GRID; i++) {
        for (let j = 0; j < GRID; j++) {
            const x = x0 + ((i + 0.5) / GRID) * (x1 - x0), y = y0 + ((j + 0.5) / GRID) * (y1 - y0);
            if (!covers(inner, x, y)) continue;
            own++;
            if (covers(outer, x, y)) both++;
        }
    }
    return own ? both / own : 0;
}
/**
 * Two outlines that cut through each other: each runs its lines across the
 * part the other marks. One inside the other (a head and its eye) does not
 * cross, and nor do two that only touch at their edges. An oval is its own
 * shape here, not its bounds: a box whose corner pokes out past an oval's
 * line crosses it, as one poking out past a box's would.
 */
function crosses(a, b) {
    if (holds(a, b) || holds(b, a)) return false;
    const [small, large] = areaOf(a) <= areaOf(b) ? [a, b] : [b, a];
    return coveredShare(large, small) > CROSS_SHARE;
}

/**
 * Where an arrow pointing at `tip` starts, in fractions. It comes from the
 * side of the part away from the photo's middle, where the background usually
 * is, as long as the photo's shorter side's ARROW_LENGTH fits; near an edge it
 * turns along a diagonal, then inwards. `aspect` is width over height, so the
 * arrow is as long across as down. A direction whose tail, rounded to the
 * stored thousandths, lands on the tip is passed over (on a photo hundreds of
 * times wider than tall, the way across is shorter than a thousandth of its
 * width); null when every direction does.
 */
export function arrowTail(tip, aspect = 1) {
    const a = finite(aspect) && aspect > 0 ? aspect : 1;
    // Units of the shorter side: the photo is sx wide and sy tall.
    const sx = a >= 1 ? a : 1;
    const sy = a >= 1 ? 1 : 1 / a;
    const [tx, ty] = [tip[0] * sx, tip[1] * sy];
    const dx = tx - sx / 2, dy = ty - sy / 2;
    const len = Math.hypot(dx, dy);
    const d = Math.SQRT1_2;
    const out = len > 0.05 ? [dx / len, dy / len] : null;
    const dirs = [
        ...(out ? [out] : []),
        [-d, -d], [d, -d], [-d, d], [d, d],
        ...(out ? [[-out[0], -out[1]]] : []),
    ];
    // How far along a direction the tail may go and stay EDGE inside the photo.
    const room = ([ux, uy]) => {
        let t = ARROW_LENGTH;
        const lo = [EDGE * sx, EDGE * sy], hi = [(1 - EDGE) * sx, (1 - EDGE) * sy];
        for (const [p, u, l, h] of [[tx, ux, lo[0], hi[0]], [ty, uy, lo[1], hi[1]]]) {
            if (u > 1e-9) t = Math.min(t, (h - p) / u);
            else if (u < -1e-9) t = Math.min(t, (l - p) / u);
        }
        return Math.max(0, t);
    };
    const tipAt = [round(tip[0]), round(tip[1])];
    let best = null, bestRoom = -1;
    for (const u of dirs) {
        const r = room(u);
        const tail = [round(clamp01((tx + u[0] * r) / sx)), round(clamp01((ty + u[1] * r) / sy))];
        if (tail[0] === tipAt[0] && tail[1] === tipAt[1]) continue;
        if (r >= ARROW_LENGTH - 1e-9) return tail;
        if (r > bestRoom) { best = tail; bestRoom = r; }
    }
    return best;
}

/**
 * The marks a model's answer places, in fractions, at most MAX_MARKS of them,
 * in its order. `reply` is the parsed answer (`{ marks: [...] }`); each mark
 * is `{ kind, left, top, right, bottom, label }` for a box or circle and
 * `{ kind: "arrow", x, y, label }` for an arrow, in thousandths. An answer
 * whose numbers are all 1 or less wrote fractions and is read so. A mark of
 * another shape, outside the photo, too small, over most of it, or with no
 * usable name is dropped; a second mark with the same name too.
 * `width`/`height`: the photo's, for the arrow's tail. A mark named after
 * `subject`, the photo's whole subject, points at no part of it and goes too.
 * Of two outlines that cross, the larger goes: the smaller names the more
 * exact part, and the larger's lines would run through it.
 */
export function cleanMarks(reply, { width = null, height = null, subject = null } = {}) {
    const list = Array.isArray(reply?.marks) ? reply.marks : Array.isArray(reply) ? reply : [];
    // A number, or a numeral in a string; an empty, null or true/false
    // coordinate is missing (Number() would read it as 0, an edge).
    const num = (n) => (typeof n === 'number' ? n : typeof n === 'string' && n.trim() !== '' ? Number(n) : NaN);
    const numbersOf = (m) => (m?.kind === 'arrow' ? [m.x, m.y] : [m?.left, m?.top, m?.right, m?.bottom]).map(num);
    const all = list.flatMap(numbersOf).filter(Number.isFinite);
    const scale = all.length && all.every(n => Math.abs(n) <= 1) ? 1 : 1000;
    const aspect = width > 0 && height > 0 ? width / height : 1;
    const out = [];
    const names = new Set(typeof subject === 'string' && nameKey(subject) ? [nameKey(subject)] : []);
    for (const m of list) {
        if (out.length >= MAX_MARKS) break;
        if (!m || typeof m !== 'object' || !MARK_KINDS.includes(m.kind)) continue;
        const label = markLabel(m.label);
        if (!label || names.has(nameKey(label))) continue;
        const nums = numbersOf(m);
        if (!nums.every(Number.isFinite)) continue;
        // A point a little past the edge is the edge; one far off it is not on the photo.
        if (nums.some(n => n / scale < -0.02 || n / scale > 1.02)) continue;
        const f = nums.map(n => round(clamp01(n / scale)));
        let at;
        if (m.kind === 'arrow') {
            const tail = arrowTail(f, aspect);
            if (!tail) continue;
            at = [...tail, f[0], f[1]];
        } else {
            if (!boundsOk(f)) continue;
            at = f;
            const mark = { kind: m.kind, at };
            const crossed = out.filter(k => k.kind !== 'arrow' && crosses(k, mark));
            if (crossed.some(k => areaOf(k) <= areaOf(mark))) continue;
            for (const k of crossed) {
                out.splice(out.indexOf(k), 1);
                names.delete(nameKey(k.label));
            }
        }
        names.add(nameKey(label));
        out.push({ kind: m.kind, at, label });
    }
    return out;
}

/**
 * Marks as stored or as a course file carries them, held to the shape the app
 * draws: a list of `{ kind, at, label }` in fractions. Anything else in it is
 * dropped; null when `raw` is not a list (none were placed).
 */
export function storedMarks(raw) {
    let list = raw;
    if (typeof raw === 'string') {
        try { list = JSON.parse(raw); } catch { return null; }
    }
    if (!Array.isArray(list)) return null;
    const out = [];
    const names = new Set();
    for (const m of list) {
        if (out.length >= MAX_MARKS) break;
        if (!m || typeof m !== 'object' || !MARK_KINDS.includes(m.kind)) continue;
        const label = markLabel(m.label);
        if (!label || names.has(nameKey(label))) continue;
        if (!Array.isArray(m.at) || m.at.length !== 4 || !m.at.every(n => finite(n) && n >= 0 && n <= 1)) continue;
        const at = m.at.map(round);
        if (m.kind !== 'arrow' && !boundsOk(at)) continue;
        // An arrow of no length points nowhere. A short one is right on a photo far
        // wider than tall: `arrowTail` measures its length in pixels.
        if (m.kind === 'arrow' && at[0] === at[2] && at[1] === at[3]) continue;
        names.add(nameKey(label));
        out.push({ kind: m.kind, at, label });
    }
    return out;
}

/** What a stored list is held to, for the sync wire's digest (server/syncWire.js):
 *  two builds that hold marks to different rules speak different declarations. */
export const STORED_MARK_RULES = Object.freeze({
    kinds: MARK_KINDS, max: MAX_MARKS, labelMax: LABEL_MAX, minSide: MIN_SIDE, maxArea: MAX_AREA,
    read: storedMarks, label: markLabel, bounds: boundsOk, name: nameKey,
});
