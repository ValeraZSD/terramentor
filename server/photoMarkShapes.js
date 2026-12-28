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
/** A stored list holds at most MAX_MARKS; of a longer one (a course file may
 *  carry anything) only this many entries are read, usable or not. */
const MAX_READ = 24;
/** A box narrower or shorter than this part of the photo marks nothing a learner can find. */
const MIN_SIDE = 0.02;
/** ...and one over more than this much of it marks the whole photo, not a part. */
const MAX_AREA = 0.6;
/** A part over more than this much of the photo (a quarter of it each way) is
 *  plain to see: it gets no mark unasked. */
const PLAIN_AREA = 0.0625;
/** A subject over less than this much of the photo is small: an outline on it
 *  would cover what the learner came to see, so an arrow from outside points at it. */
const SMALL_SUBJECT = 0.25;
/** An arrow's length, as a part of the photo's shorter side, and how far its tail keeps from the edge. */
const ARROW_LENGTH = 0.2;
const EDGE = 0.04;
/** How far outside a small subject an arrow starts, and the longest arrow drawn to get there. */
const CLEAR = 0.06;
const ARROW_LONGEST = 0.5;
/** The longest a part's name may be in the lesson's own words (`lengthOf`).
 *  Longer is a sentence, which names no one part. */
const NAMED_MAX = 64;
/** What stands between the parts a line lists. A line copied whole with one of
 *  these in it names several; "The distinctive yellow wing bar." names one. */
const LISTED = /[,;\u060c\u061b\u3001\uff0c\uff1b](?=.*[\p{L}\p{N}])/su;
/** Scripts that set no space between words, or join endings to them (Korean).
 *  They say as much in fewer letters, so each of theirs counts for more. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const UNSPACED_WEIGHT = 2.5;
/** The way from a part to each side an arrow may come from. */
const SIDES = Object.freeze({ left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] });

const round = (n) => Math.round(n * 1000) / 1000;
/** The joiners Persian, Hindi and emoji spell with; every other format character
 *  (a direction override, a zero-width space) is dropped from a label. */
const JOINERS = new Set([String.fromCharCode(0x200c), String.fromCharCode(0x200d)]);
/** A name as compared: case, spacing and punctuation aside. Vowel signs count:
 *  in Hindi or Thai two names may differ in nothing else. */
const nameKey = (s) => String(s).normalize('NFKC').toLocaleLowerCase()
    // The sign that picks an emoji's look is a mark too, and spells nothing.
    .replace(/\p{Variation_Selector}/gu, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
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
    // Until nothing changes: dropping a character can leave a link standing that
    // no pattern saw before, and a stored label is cleaned again when it is read.
    let text = raw, before;
    do { before = text; text = plainWords(text); } while (text !== before);
    if (!text || text.length > LABEL_MAX) return null;
    // Punctuation alone names nothing.
    if (!/[\p{L}\p{N}]/u.test(text)) return null;
    return text;
}

/** One pass of the cleaning. It only takes characters away or makes them spaces, so repeating it ends. */
function plainWords(text) {
    const kept = text.replace(/\p{Cf}/gu, (ch) => (JOINERS.has(ch) ? ch : ''));
    return withoutLinks(kept)
        // A joiner standing alone joins nothing, and goes.
        .replace(/(^|\s)[\u200c\u200d]+(?=\s|$)/g, '$1')
        .replace(/[\u0000-\u001f\u007f-\u009f<>[\]{}`*_#|\\]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/** A link in any form becomes a space: a scheme (http:, javascript:, mailto:),
 *  www., a host with a path after it, an e-mail address. It is looked for with
 *  the joiners out, since one inside it would hide it, and cut from the text
 *  as it is, so the words beside it keep theirs. */
function withoutLinks(text) {
    const links = [
        /\b[a-z][a-z0-9+.-]*:(?=\S)\S*/gi,
        /\bwww\.\S+/gi,
        /\S*[\w-]\.[a-z]{2,}\/\S*/gi,
        /[^\s@]+@[^\s@]+\.[^\s@]+/g,
    ];
    for (const link of links) {
        // Where each character of the text without joiners stands in the text.
        const at = Array.from(text.split(''), (_, i) => i).filter(i => !JOINERS.has(text[i]));
        const bare = at.map(i => text[i]).join('');
        let out = '', end = 0;
        for (const m of bare.matchAll(link)) {
            out += `${text.slice(end, at[m.index])} `;
            end = at[m.index + m[0].length - 1] + 1;
        }
        text = out + text.slice(end);
    }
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
 * side of the part away from `middle` (the subject's, when it is known; else
 * the photo's), where the background usually is, as long as the photo's shorter side's ARROW_LENGTH fits; near an edge it
 * turns along a diagonal, then inwards. `aspect` is width over height, so the
 * arrow is as long across as down. A direction whose tail, rounded to the
 * stored thousandths, lands on the tip is passed over (on a photo hundreds of
 * times wider than tall, the way across is shorter than a thousandth of its
 * width); null when every direction does.
 * `around`, a small subject's bounds: the arrow starts outside them, on the
 * side it crosses least of the subject from, and is as long as that takes.
 * `from`, a side of SIDES the model chose because the way is clear there (no
 * outline tells where a face is): tried before any other, unless it crosses
 * far more of the subject than the shortest way that fits on the photo; not
 * used when no arrow from outside the subject fits.
 */
export function arrowTail(tip, aspect = 1, { middle = [0.5, 0.5], around = null, from = null } = {}) {
    const a = finite(aspect) && aspect > 0 ? aspect : 1;
    // Units of the shorter side: the photo is sx wide and sy tall.
    const sx = a >= 1 ? a : 1;
    const sy = a >= 1 ? 1 : 1 / a;
    const [tx, ty] = [tip[0] * sx, tip[1] * sy];
    const dx = tx - middle[0] * sx, dy = ty - middle[1] * sy;
    const len = Math.hypot(dx, dy);
    const d = Math.SQRT1_2;
    const out = len > 0.05 ? [dx / len, dy / len] : null;
    const side = typeof from === 'string' && Object.hasOwn(SIDES, from) ? SIDES[from] : null;
    const dirs = [
        ...(side ? [side] : []),
        ...(out ? [out] : []),
        [-d, -d], [d, -d], [-d, d], [d, d],
        ...(out ? [[-out[0], -out[1]]] : []),
    ];
    // How far along a direction the tail may go and stay EDGE inside the photo.
    const room = ([ux, uy], most = ARROW_LENGTH) => {
        let t = most;
        const lo = [EDGE * sx, EDGE * sy], hi = [(1 - EDGE) * sx, (1 - EDGE) * sy];
        for (const [p, u, l, h] of [[tx, ux, lo[0], hi[0]], [ty, uy, lo[1], hi[1]]]) {
            if (u > 1e-9) t = Math.min(t, (h - p) / u);
            else if (u < -1e-9) t = Math.min(t, (l - p) / u);
        }
        return Math.max(0, t);
    };
    const tipAt = [round(tip[0]), round(tip[1])];
    if (around) {
        // How far along a direction the subject's far side is; 0 when the way
        // misses it. A tip beside the subject may still look across all of it.
        const exit = ([ux, uy]) => {
            let near = 0, far = Infinity;
            for (const [p, u, l, h] of [[tx, ux, around[0] * sx, around[2] * sx], [ty, uy, around[1] * sy, around[3] * sy]]) {
                if (Math.abs(u) > 1e-9) {
                    near = Math.max(near, Math.min((l - p) / u, (h - p) / u));
                    far = Math.min(far, Math.max((l - p) / u, (h - p) / u));
                } else if (p < l || p > h) return 0;
            }
            return far > near ? far : 0;
        };
        // The ways that fit on the photo, the shortest across the subject first.
        const ways = [...dirs, [0, -1], [-1, 0], [1, 0], [0, 1]]
            .map(u => { const out = exit(u); return { u, out, long: Math.max(ARROW_LENGTH, out + CLEAR) }; })
            .filter(({ u, long }) => long <= ARROW_LONGEST && room(u, long) >= long - 1e-9)
            .sort((p, q) => p.out - q.out);
        const own = side ? ways.findIndex(w => w.u === side) : -1;
        if (own > 0 && ways[own].out <= 2 * ways[0].out + CLEAR) ways.unshift(...ways.splice(own, 1));
        for (const { u, long } of ways) {
            const tail = [round((tx + u[0] * long) / sx), round((ty + u[1] * long) / sy)];
            if (tail[0] !== tipAt[0] || tail[1] !== tipAt[1]) return tail;
        }
    }
    let best = null, bestRoom = -1;
    for (const u of dirs) {
        if (around && u === side) continue;
        const r = room(u);
        const tail = [round(clamp01((tx + u[0] * r) / sx)), round(clamp01((ty + u[1] * r) / sy))];
        if (tail[0] === tipAt[0] && tail[1] === tipAt[1]) continue;
        if (r >= ARROW_LENGTH - 1e-9) return tail;
        if (r > bestRoom) { best = tail; bestRoom = r; }
    }
    return best;
}

// A number, or a numeral in a string; an empty, null or true/false
// coordinate is missing (Number() would read it as 0, an edge).
const num = (n) => (typeof n === 'number' ? n : typeof n === 'string' && n.trim() !== '' ? Number(n) : NaN);
const numbersOf = (m) => (m?.kind === 'arrow' ? [m.x, m.y] : [m?.left, m?.top, m?.right, m?.bottom]).map(num);
/** What an answer's numbers count in: 1 for fractions, 1000 for thousandths. */
const scaleOf = (list) => unitOf(list.flatMap(numbersOf));
function unitOf(nums) {
    const all = nums.filter(Number.isFinite);
    return all.length && all.every(n => Math.abs(n) <= 1) ? 1 : 1000;
}
/** All numbers there and on the photo. A point a little past the edge is the edge; one far off it is not on the photo. */
const onPhoto = (nums, scale) => nums.every(n => Number.isFinite(n) && n / scale >= -0.02 && n / scale <= 1.02);

/**
 * True when an answer's list holds at least one mark in the form asked for (a
 * known kind, its numbers on the photo, a name), is empty, or says of every part that it needs none. A list with none
 * (another key for the box, pixels) was not understood: that is no answer,
 * where marks understood and turned down by `cleanMarks` are "nothing to mark".
 * Nor was one that says of no mark whether it is needed, nor one asked for the
 * words of `shows` whose needed marks carry none: `neededMarks` would drop
 * them all, and the photo would stay unmarked for good.
 */
export function readableMarks(list, { shows = '' } = {}) {
    if (list.length && !list.some(m => saysNeeded(m) || m?.needed === false || m?.needed === 'false')) return false;
    const needed = list.filter(saysNeeded);
    if (shows && needed.length && !needed.some(m => wordsOf(m.words).length)) return false;
    const scale = scaleOf(list);
    return !list.length || list.every(m => m?.needed === false) || list.some(m => MARK_KINDS.includes(m?.kind) && typeof m.label === 'string' && onPhoto(numbersOf(m), scale));
}

/** The part's bounds or point in fractions, or null when a number is missing or off the photo. */
function fractionsOf(nums, scale) {
    return onPhoto(nums, scale) ? nums.map(n => clamp01(n / scale)) : null;
}

/** True when the model said plainly that a mark is needed. */
const saysNeeded = (m) => m?.needed === true || m?.needed === 'true';
/** The words of a text, each as `nameKey` compares it. */
const wordsOf = (text) => (typeof text === 'string' ? text.split(/[^\p{L}\p{M}\p{N}]+/u).map(nameKey).filter(Boolean) : []);

/** A text's length in letters and digits, one of an unspaced script counted as UNSPACED_WEIGHT. */
const lengthOf = (text) => (text.match(/[\p{L}\p{N}]/gu) || []).reduce((n, ch) => n + (UNSPACED.test(ch) ? UNSPACED_WEIGHT : 1), 0);

/** True when a mark's `words`, the lesson's own for its part, stand in `shows`,
 *  the line that says what to look at: each of them, in any order. A model asked
 *  for the parts named there may still mark another (a door, a window).
 *  A word is matched whole ("ear" does not stand in "appears"); in a script
 *  that sets no spaces, anywhere in the line, and a word of another script
 *  among it ("USB") ends where that script goes on. Another form of a word does
 *  not count: the model is asked to copy, and a part it misnames goes unmarked. */
function namedIn(shows, words) {
    const keys = wordsOf(words);
    if (!keys.length) return false;
    const line = nameKey(shows);
    if (lengthOf(words) > NAMED_MAX || (nameKey(words) === line && LISTED.test(shows))) return false;
    const apart = shows.replace(new RegExp(UNSPACED, 'gu'), ' ');
    const there = new Set([...wordsOf(shows), ...wordsOf(apart)]);
    return keys.every(k => there.has(k) || (UNSPACED.test(k) && line.includes(k)));
}

/** Where an answer says the photo's subject is: its bounds in fractions (null when it does not), whether it is small, its middle. */
function subjectOf(reply) {
    const s = reply?.subject;
    const sides = s && typeof s === 'object' ? [s.left, s.top, s.right, s.bottom].map(num) : [];
    const at = sides.length ? fractionsOf(sides, unitOf(sides)) : null;
    if (!at || !(at[2] > at[0] && at[3] > at[1])) return { bounds: null, small: false, middle: undefined };
    return { bounds: at, small: (at[2] - at[0]) * (at[3] - at[1]) < SMALL_SUBJECT, middle: [(at[0] + at[2]) / 2, (at[1] + at[3]) / 2] };
}

/**
 * An answer's marks held to "only where the learner needs one", as a list for
 * `cleanMarks`, with where the subject is (`middle`, `around`) and `max` for it.
 * A mark goes when the model did not say plainly that it is needed, when its
 * part is not one that `shows` (the lesson's line on what to look at) names, or when
 * its part is large in the photo (PLAIN_AREA); a part too small for an outline
 * gets an arrow. On a small subject, or one
 * whose place the answer does not give, a box or oval becomes an arrow at its
 * middle, and one mark is all there is room for.
 */
export function neededMarks(reply, { shows = '' } = {}) {
    const list = Array.isArray(reply?.marks) ? reply.marks : [];
    const scale = scaleOf(list);
    const { bounds, small: isSmall, middle } = subjectOf(reply);
    const known = !!bounds, small = !known || isSmall;
    const marks = [];
    for (const m of list) {
        if (!saysNeeded(m)) continue;
        if (shows && !namedIn(shows, m.words)) continue;
        if (m.kind === 'arrow') { marks.push(m); continue; }
        const at = fractionsOf(numbersOf(m), scale);
        if (!at || !(at[2] > at[0] && at[3] > at[1]) || (at[2] - at[0]) * (at[3] - at[1]) > PLAIN_AREA) continue;
        marks.push((small || !boundsOk(at)) && MARK_KINDS.includes(m.kind)
            ? { kind: 'arrow', x: (at[0] + at[2]) / 2 * scale, y: (at[1] + at[3]) / 2 * scale, label: m.label, from: m.from }
            : m);
    }
    return {
        marks, scale, max: small ? 1 : MAX_MARKS,
        middle,
        around: known && small ? bounds : null,
    };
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
 * `middle`, `around`: the subject's middle and bounds, for `arrowTail`; `max`: how many to keep;
 * `scale`: what the numbers count in, when the whole answer already told.
 * Of two outlines that cross, the larger goes: the smaller names the more
 * exact part, and the larger's lines would run through it.
 */
export function cleanMarks(reply, { width = null, height = null, subject = null, middle, around = null, max = MAX_MARKS, scale: known = null } = {}) {
    const list = Array.isArray(reply?.marks) ? reply.marks : Array.isArray(reply) ? reply : [];
    const scale = known ?? scaleOf(list);
    const aspect = width > 0 && height > 0 ? width / height : 1;
    const out = [];
    const names = new Set(typeof subject === 'string' && nameKey(subject) ? [nameKey(subject)] : []);
    for (const m of list) {
        if (out.length >= max) break;
        if (!m || typeof m !== 'object' || !MARK_KINDS.includes(m.kind)) continue;
        const label = markLabel(m.label);
        if (!label || names.has(nameKey(label))) continue;
        const nums = numbersOf(m);
        if (!onPhoto(nums, scale)) continue;
        const f = nums.map(n => round(clamp01(n / scale)));
        let at;
        if (m.kind === 'arrow') {
            const tail = arrowTail(f, aspect, { middle, around, from: m.from });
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

/** An asked part covering at least this much of a small subject is the subject itself, near enough: an outline covers nothing of it. */
const WHOLE_SHARE = 0.5;

/**
 * The marks for parts a learner ASKED to see (server/photoMarks.js `markAsked`),
 * in fractions, one for each of `parts` the answer says it found, labelled with
 * the learner's own words. `reply` is `{ subject, marks: [{ part, found, kind,
 * ...numbers, from }] }`. The learner asked, so none of the lesson's reasons to
 * leave a mark out applies (`neededMarks`): a part plain to see is marked too.
 * What an outline would spoil becomes an arrow at its middle: a part too small
 * for one, one over most of the photo, a part of a small subject, and outlines
 * that cross. Returns `{ marks, missing }`, `missing` the parts not found.
 */
export function askedMarks(reply, parts, { width = null, height = null } = {}) {
    const list = (Array.isArray(reply?.marks) ? reply.marks : []).filter(m => m && typeof m === 'object');
    const { bounds, small, middle } = subjectOf(reply);
    const inner = small ? bounds : null;
    // Read by the numbers an entry carries, whatever it calls its shape.
    const pointOf = (m) => [m.x, m.y].map(num);
    const boundsOfPart = (m) => [m.left, m.top, m.right, m.bottom].map(num);
    const scale = unitOf(list.flatMap(m => [...pointOf(m), ...boundsOfPart(m)]));
    const placed = [], missing = [], unsure = [];
    parts.forEach((label, i) => {
        const m = list.find(x => num(x.part) === i + 1);
        const at = m && (m.found === true || m.found === 'true') ? fractionsOf(boundsOfPart(m), scale) : null;
        const point = m && (m.found === true || m.found === 'true') ? fractionsOf(pointOf(m), scale) : null;
        const area = at && at[2] > at[0] && at[3] > at[1] ? at.map(round) : null;
        const tip = area ? [(at[0] + at[2]) / 2, (at[1] + at[3]) / 2] : point;
        // Only the reply's own no means the photo does not show it.
        if (!tip) { (String(m?.found) === 'false' ? missing : unsure).push(label); return; }
        const share = area && inner ? areaOf({ at }) / areaOf({ at: inner }) : 1;
        const outlined = area && m.kind !== 'arrow' && boundsOk(area) && share >= WHOLE_SHARE;
        placed.push({ label, tip, from: m.from, kind: outlined ? (m.kind === 'circle' ? 'circle' : 'box') : 'arrow', at: outlined ? area : null });
    });
    const crossed = placed.filter(a => a.at && placed.some(b => b !== a && b.at && crosses(a, b)));
    for (const m of crossed) { m.kind = 'arrow'; m.at = null; }
    const aspect = width > 0 && height > 0 ? width / height : 1;
    const marks = [];
    for (const { label, tip, from, kind, at } of placed) {
        const point = tip.map(round);
        // Over a small subject the shortest way is measured, so it goes before the
        // side the model names: from a bird's front, an arrow to its eye hides the bill.
        const tail = at ? null : arrowTail(point, aspect, { middle, around: inner, from: inner ? null : from });
        if (at) marks.push({ kind, at, label });
        else if (tail) marks.push({ kind, at: [...tail, ...point], label });
        else unsure.push(label);
    }
    return { marks, missing, unsure };
}

/** True when an answer about asked parts can be read: a list that says of at least one part whether it was found. */
export const readableAsked = (list) => list.some(m => num(m?.part) >= 1 && ['true', 'false'].includes(String(m.found)));

/** The parts a learner named, as labels: cleaned, once each, in their order. */
export function askedParts(raw, max = Infinity) {
    const out = [], names = new Set();
    for (const words of String(raw ?? '').split(/[;\uff1b\n]/)) {
        const label = markLabel(words);
        if (!label || names.has(nameKey(label))) continue;
        names.add(nameKey(label));
        out.push(label);
        if (out.length >= max) break;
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
    for (const m of list.slice(0, MAX_READ)) {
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
    kinds: MARK_KINDS, max: MAX_MARKS, maxRead: MAX_READ, labelMax: LABEL_MAX, minSide: MIN_SIDE, maxArea: MAX_AREA,
    read: storedMarks, label: markLabel, words: plainWords, links: withoutLinks, bounds: boundsOk, name: nameKey,
});
