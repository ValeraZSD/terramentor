// server/ankiCovers.js — covered parts of a picture as Anki writes them, read
// into the shapes of server/pictureCovers.js, and written back.
//
// Two forms come in:
//   * Anki's own: one entry per shape in a field of the note,
//     `{{c1::image-occlusion:rect:left=.42:top=.08:width=.16:height=.088:oi=1}}`,
//     in fractions of the picture. The 2.1.61 to 2.1.64 betas wrote pixels of a
//     scaled-down copy, and `hideinactive`, the opposite of `oi`.
//   * the older Image Occlusion Enhanced add-on: SVG files, one mask per note.
//
// **A turn is in the picture's pixels, not in fractions of it**, and Anki turns
// a shape about its left top corner where this app turns it about its middle.
// So a shape is held here as a middle and two half axes in pixels: turning it
// moves the middle too, and nothing is approximated.
//
// The SVG files are somebody else's, so they are read as data by the small
// reader below: no document type, no entities but XML's own five, nothing
// followed, nothing kept but numbers, and every length bounded. They are never
// stored or sent to the page.
//
// Pure: no database, no files. Part of it runs in the deck reader's own process.

import {
    ANKI_MAX_NUMBER, MAX_COVERS, MAX_COVER_POINTS, MIN_COVER_SIDE, boundsOfPoints, cleanCover,
} from './pictureCovers.js';

/** A mask file larger than this is not a drawing of masks. */
export const MAX_MASK_FILE_BYTES = 2 * 1024 * 1024;
const MAX_ELEMENTS = 5000;
const MAX_DEPTH = 32;
/** Numbers in one path: far past any outline drawn by hand. */
const MAX_PATH_TOKENS = 20_000;
/**
 * Points in the outlines of one mask file. A curve is a dozen points for a few
 * letters of the file, so its size alone does not bound what it unfolds to: a
 * file within the limit above came to six million points and 750 MB.
 */
const MAX_FILE_POINTS = 100_000;
/** Points an outline is thinned from, at most, so thinning stays quick. */
const MAX_RAW_POINTS = 400;
/** Points kept of one entry's outline: a note may hold 200 of them. */
const MAX_ENTRY_POINTS = 2000;
const ROUND_POINTS = 72;
/** Coordinates past this are pixels: a fraction of the picture is about 1 at most. */
const PIXELS_FROM = 2;
/** The beta scaled a picture down to this many pixels before measuring on it. */
const BETA_PIXELS = 1_000_000;

// ---- figures: a middle with two half axes, or an outline, in pixels ---------

const boxFigure = (kind, x, y, a, b, turn = 0) => {
    const cos = Math.cos(turn), sin = Math.sin(turn);
    const u = [a * cos, a * sin], v = [-b * sin, b * cos];
    return { kind, c: [x + u[0] + v[0], y + u[1] + v[1]], u, v };
};

const outlineOf = ({ kind, c, u, v }) => (kind === 'box'
    ? [[-1, -1], [1, -1], [1, 1], [-1, 1]]
    : Array.from({ length: ROUND_POINTS }, (_, i) => [Math.cos(i / ROUND_POINTS * 2 * Math.PI), Math.sin(i / ROUND_POINTS * 2 * Math.PI)])
).map(([s, t]) => [c[0] + s * u[0] + t * v[0], c[1] + s * u[1] + t * v[1]]);

/** An outline cut to the picture (0..1 both ways): one edge at a time. */
function clipped(points) {
    let out = points;
    for (const [axis, limit, keep] of [[0, 0, 1], [0, 1, -1], [1, 0, 1], [1, 1, -1]]) {
        const inside = (p) => (p[axis] - limit) * keep >= 0;
        const from = out;
        out = [];
        for (let i = 0; i < from.length; i++) {
            const a = from[i], b = from[(i + 1) % from.length];
            if (inside(a)) out.push(a);
            if (inside(a) !== inside(b)) {
                const k = (limit - a[axis]) / (b[axis] - a[axis]);
                out.push([a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])]);
            }
        }
    }
    return out;
}

const thinningStep = (points) => Math.ceil(points.length / MAX_RAW_POINTS);
/** The points thinning an outline works through, none for one that is short enough as it is. */
export const pointsToThin = (points) => (points?.length > MAX_COVER_POINTS ? Math.ceil(points.length / thinningStep(points)) : 0);

/** An outline of at most `MAX_COVER_POINTS`: the point that changes it least goes first. */
function thinned(points) {
    const step = thinningStep(points);
    const out = step > 1 ? points.filter((_, i) => i % step === 0) : [...points];
    const area = (i) => {
        const a = out[(i + out.length - 1) % out.length], b = out[i], c = out[(i + 1) % out.length];
        return Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]));
    };
    while (out.length > MAX_COVER_POINTS) {
        let least = 0, smallest = Infinity;
        for (let i = 0; i < out.length; i++) {
            const s = area(i);
            if (s < smallest) { smallest = s; least = i; }
        }
        out.splice(least, 1);
    }
    return out;
}

/** A figure in a space `w` by `h` as one of the app's shapes, or null when it covers nothing. */
export function coverOfFigure(fig, n, w, h) {
    let points = fig.points;
    if (!points) {
        const a = Math.hypot(...fig.u), b = Math.hypot(...fig.v);
        if (!(a > 0 && b > 0) || !Number.isFinite(a + b + fig.c[0] + fig.c[1])) return null;
        const skew = Math.abs(fig.u[0] * fig.v[0] + fig.u[1] * fig.v[1]) / (a * b);
        let deg = Math.atan2(fig.u[1], fig.u[0]) * 180 / Math.PI;
        deg = Math.round((((deg % 180) + 180) % 180) * 10) / 10;
        if (skew < 0.001) {
            const quarter = deg === 90, upright = quarter || deg === 0 || deg === 180;
            // Anki draws and asks a sliver this app would refuse: it is made just wide enough.
            const least = (MIN_COVER_SIDE + 0.0002) / 2;
            const x = Math.max((quarter ? b : a) / w, least), y = Math.max((quarter ? a : b) / h, least);
            const cx = fig.c[0] / w, cy = fig.c[1] / h;
            const at = [cx - x, cy - y, cx + x, cy + y];
            const within = at.every(v => v > -0.0005 && v < 1.0005);
            // An upright box past the edge ends at the edge. A turned or a round
            // one cannot be cut and stay what it is.
            if (within || (upright && fig.kind === 'box')) return cleanCover({ n, kind: fig.kind, at, ...(upright ? {} : { angle: deg }) });
        }
        points = outlineOf(fig);
    }
    if (points.length < 3 || !points.every(p => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return null;
    const inside = clipped(points.map(([x, y]) => [x / w, y / h]));
    if (inside.length < 3) return null;
    return cleanCover({ n, kind: 'polygon', points: thinned(inside) });
}

// ---- Anki's own entries -----------------------------------------------------

const ENTRY = /\{\{c([\d,]+)::image-occlusion:([\s\S]*?)\}\}/g;

export const holdsCovers = (raw) => /\{\{c[\d,]+::image-occlusion:/.test(String(raw ?? ''));

/** `rect:left=.1:text=a\:b` cut at the colons that are not part of a value. */
function parts(body) {
    const out = [''];
    for (let i = 0; i < body.length; i++) {
        if (body[i] === '\\' && i + 1 < body.length) out[out.length - 1] += body[++i];
        else if (body[i] === ':') out.push('');
        else out[out.length - 1] += body[i];
    }
    return out;
}

/** Anki writes `.5`, `1.` and `.` for zero. */
const number = (raw) => {
    const s = String(raw ?? '').trim();
    if (/^-?\.$/.test(s)) return 0;
    return /^-?(?:\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : NaN;
};

/**
 * The entries of one field, as written: `{ hide, pixels, shapes, labels,
 * colours, unread }`. A shape of number 0 has no card and always covers: its
 * `numbers` is empty. `labels` are the texts drawn on the picture (number 0 too),
 * `colours` covers given a colour of their own, `unread` entries that say
 * nothing usable.
 */
export function readCoverEntries(raw) {
    const out = { hide: 'one', pixels: false, shapes: [], labels: 0, colours: 0, unread: 0 };
    for (const m of String(raw ?? '').matchAll(ENTRY)) {
        const [kind, ...pairs] = parts(m[2]);
        const v = {};
        for (const p of pairs) { const at = p.indexOf('='); if (at > 0) v[p.slice(0, at).trim()] = p.slice(at + 1); }
        if (v.oi === '1' || v.hideinactive === 'false') out.hide = 'all';
        const given = m[1].split(',').map(Number), numbers = [...new Set(given)].filter(n => n > 0 && n <= ANKI_MAX_NUMBER);
        if (kind === 'text') { out.labels++; continue; }
        if (!numbers.length && !given.includes(0)) { out.unread++; continue; }
        const left = number(v.left ?? '0'), top = number(v.top ?? '0'), angle = number(v.angle ?? '0');
        let shape = null;
        if (kind === 'rect') shape = { a: number(v.width) / 2, b: number(v.height) / 2 };
        else if (kind === 'ellipse') shape = { a: number(v.rx), b: number(v.ry) };
        else if (kind === 'polygon') {
            const all = String(v.points ?? '').trim().split(/\s+/).slice(0, MAX_PATH_TOKENS);
            // Every so many of a very long outline: it is thinned further when it is placed.
            const step = Math.ceil(all.length / MAX_ENTRY_POINTS);
            const points = all.filter((_, i) => i % step === 0).map(p => p.split(',').map(number));
            if (points.length >= 3 && points.every(p => p.length === 2 && p.every(Number.isFinite))) shape = { points };
        }
        if (!shape || ![left, top, angle, shape.a ?? 1, shape.b ?? 1].every(Number.isFinite)) { out.unread++; continue; }
        if (v.fill) out.colours++;
        if ('hideinactive' in v || [shape.a, shape.b].some(x => x * 2 > PIXELS_FROM) || shape.points?.flat().some(x => x > PIXELS_FROM)) out.pixels = true;
        out.shapes.push({ numbers, kind, left, top, turn: angle / 10000 * 2 * Math.PI, ...shape });
    }
    return out;
}

/** The size of the copy the beta measured on. */
function betaSize(w, h) {
    const scale = w * h > BETA_PIXELS ? Math.sqrt(BETA_PIXELS / (w * h)) : 1;
    return [Math.floor(w * scale), Math.floor(h * scale)];
}

/**
 * Entries as the app's shapes on a picture `w` by `h` (null when unknown: a
 * turned shape and the beta's pixels cannot be placed then).
 * A list of `{ numbers, cover }`, one per shape; one without a card gets a number no card has.
 */
export function coversOfEntries({ shapes, pixels }, w, h) {
    const known = w > 0 && h > 0;
    const out = [];
    let unread = 0;
    let free = Math.max(0, ...shapes.flatMap(s => s.numbers));
    const [sw, sh] = pixels && known ? betaSize(w, h) : [w, h];
    for (const s of shapes) {
        if (!known && (pixels || s.turn)) { unread++; continue; }
        // Fractions are measured out in pixels first: a turn means nothing in fractions.
        const [ux, uy] = pixels ? [1, 1] : known ? [w, h] : [1, 1];
        let fig;
        if (s.points) {
            // The reviewer moves the outline so that its left top lands on `left` and `top`.
            const [minX, minY] = pixels ? [s.left, s.top] : boundsOfPoints(s.points);
            fig = { points: s.points.map(([x, y]) => [(x - minX + s.left) * ux, (y - minY + s.top) * uy]) };
        } else fig = boxFigure(s.kind === 'rect' ? 'box' : 'circle', s.left * ux, s.top * uy, s.a * ux, s.b * uy, s.turn);
        const numbers = s.numbers.length ? s.numbers : [++free];
        const cover = coverOfFigure(fig, numbers[0], known ? sw : 1, known ? sh : 1);
        if (cover) out.push({ numbers, cover }); else unread++;
    }
    return { list: out, unread };
}

// ---- the add-on's SVG masks -------------------------------------------------

const XML_ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const xmlText = (s) => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w{1,8}));/gi, (whole, dec, hex, name) => {
    if (name) return XML_ENTITIES[name] ?? whole;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
});
const KEPT = new Set(['id', 'class', 'transform', 'display', 'x', 'y', 'width', 'height', 'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points', 'viewBox']);
const TAG_NAME = /[A-Za-z_][\w.:-]*/y;
const ATTRIBUTE = /\s+([^\s=/>"'<]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
const TAG_END = /\s*(\/?)>/y;

/** The elements of an SVG file as `{ tag, attrs, children }`; throws on anything that is no plain drawing. */
function readSvg(text) {
    if (text.length > MAX_MASK_FILE_BYTES) throw new Error('the file is too large');
    const root = { tag: '', attrs: {}, children: [] };
    const open = [root];
    let at = 0, elements = 0;
    const refuse = (why) => { throw new Error(why); };
    const past = (mark, from) => { const i = text.indexOf(mark, from); return i < 0 ? refuse('it is cut short') : i + mark.length; };
    for (;;) {
        at = text.indexOf('<', at);
        if (at < 0) break;
        if (text.startsWith('<!--', at)) { at = past('-->', at + 4); continue; }
        if (text.startsWith('<![CDATA[', at)) { at = past(']]>', at + 9); continue; }
        if (text[at + 1] === '!') refuse('it declares a document type');
        if (text[at + 1] === '?') { at = past('?>', at + 2); continue; }
        const closing = text[at + 1] === '/';
        TAG_NAME.lastIndex = at + (closing ? 2 : 1);
        const name = TAG_NAME.exec(text)?.[0] ?? refuse('it is not XML');
        const tag = name.slice(name.indexOf(':') + 1);
        at = TAG_NAME.lastIndex;
        if (closing) {
            if (open.length < 2 || open.pop().tag !== tag) refuse('its elements do not close');
            at = past('>', at);
            continue;
        }
        if (++elements > MAX_ELEMENTS) refuse('it holds too many elements');
        const node = { tag, attrs: {}, children: [] };
        for (;;) {
            ATTRIBUTE.lastIndex = at;
            const m = ATTRIBUTE.exec(text);
            if (!m) break;
            at = ATTRIBUTE.lastIndex;
            if (KEPT.has(m[1])) node.attrs[m[1]] = xmlText(m[2] ?? m[3]);
        }
        TAG_END.lastIndex = at;
        const end = TAG_END.exec(text) ?? refuse('it is not XML');
        at = TAG_END.lastIndex;
        open.at(-1).children.push(node);
        if (!end[1]) { open.push(node); if (open.length > MAX_DEPTH) refuse('its elements are nested too deep'); }
    }
    if (open.length > 1) refuse('it is cut short');
    const svg = root.children.find(c => c.tag === 'svg');
    return svg ?? refuse('it is not an SVG picture');
}

const IDENTITY = [1, 0, 0, 1, 0, 0];
const times = ([a, b, c, d, e, f], [g, h, i, j, k, l]) => [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
const moved = ([a, b, c, d, e, f], [x, y]) => [a * x + c * y + e, b * x + d * y + f];
const NUMBERS = /[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;

function transformOf(raw) {
    let m = IDENTITY;
    // Longer is no transform a drawing program writes, and no name of one has more letters.
    for (const [, name, args] of String(raw ?? '').slice(0, 1000).matchAll(/([a-zA-Z]{1,12})\s*\(([^()]*)\)/g)) {
        const v = (args.match(NUMBERS) ?? []).map(Number);
        const rad = (v[0] ?? 0) * Math.PI / 180;
        const own = name === 'matrix' && v.length === 6 ? v
            : name === 'translate' ? [1, 0, 0, 1, v[0] ?? 0, v[1] ?? 0]
                : name === 'scale' ? [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0]
                    : name === 'rotate' ? times(times([1, 0, 0, 1, v[1] ?? 0, v[2] ?? 0], [Math.cos(rad), Math.sin(rad), -Math.sin(rad), Math.cos(rad), 0, 0]), [1, 0, 0, 1, -(v[1] ?? 0), -(v[2] ?? 0)])
                        : name === 'skewX' ? [1, 0, Math.tan(rad), 1, 0, 0]
                            : name === 'skewY' ? [1, Math.tan(rad), 0, 1, 0, 0] : IDENTITY;
        m = times(m, own);
    }
    return m;
}

const PATH_TOKEN = /[\s,]*([a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/y;
const PATH_ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2 };
const CURVE_STEPS = 12;

/** The outlines of a path, curves followed in short lines; null for one this cannot follow. */
function pathOutlines(d, spent) {
    const tokens = [];
    PATH_TOKEN.lastIndex = 0;
    for (let m; (m = PATH_TOKEN.exec(d));) {
        if (tokens.length >= MAX_PATH_TOKENS) return null;
        tokens.push(/[a-zA-Z]/.test(m[1][0]) ? m[1] : Number(m[1]));
    }
    const lines = [];
    let line = null, p = [0, 0], start = [0, 0], bend = null, bent = '';
    const go = (q) => {
        if (++spent.points > MAX_FILE_POINTS) throw Object.assign(new Error('its outlines hold too many points'), { points: spent.points });
        if (!line) lines.push(line = [p]);
        line.push(q);
        p = q;
    };
    for (let i = 0; i < tokens.length;) {
        const cmd = tokens[i++];
        if (typeof cmd !== 'string') return null;
        const C = cmd.toUpperCase(), rel = cmd !== C;
        if (C === 'Z') { p = start; line = null; bent = ''; continue; }
        const size = PATH_ARGS[C];
        if (!size) return null;
        for (let k = 0; k === 0 || typeof tokens[i] === 'number'; k++) {
            const v = tokens.slice(i, i + size);
            i += size;
            if (v.length < size || v.some(x => typeof x !== 'number')) return null;
            const [ox, oy] = rel ? p : [0, 0];
            if (C === 'H') { go([ox + v[0], p[1]]); bent = ''; continue; }
            if (C === 'V') { go([p[0], oy + v[0]]); bent = ''; continue; }
            const q = [];
            for (let j = 0; j < size; j += 2) q.push([ox + v[j], oy + v[j + 1]]);
            if (C === 'M' && k === 0) { p = start = q[0]; line = null; bent = ''; continue; }
            if (C === 'M' || C === 'L') { go(q[0]); bent = ''; continue; }
            // A smooth curve leaves in the direction the last one of its kind arrived.
            const family = C === 'C' || C === 'S' ? 'cubic' : 'square';
            const first = C === 'S' || C === 'T' ? (bent === family ? [2 * p[0] - bend[0], 2 * p[1] - bend[1]] : p) : q.shift();
            const curve = [p, first, ...q];
            bend = curve.at(-2); bent = family;
            for (let s = 1; s <= CURVE_STEPS; s++) {
                let c = curve;
                while (c.length > 1) c = c.slice(1).map((b, j) => [c[j][0] + (b[0] - c[j][0]) * s / CURVE_STEPS, c[j][1] + (b[1] - c[j][1]) * s / CURVE_STEPS]);
                go(c[0]);
            }
        }
    }
    return lines.filter(l => l.length >= 3);
}

/** What one element and those inside it draw. */
function figuresOf(node, outer, spent) {
    const { tag, attrs } = node;
    if (attrs.display === 'none') return [];
    const m = times(outer, transformOf(attrs.transform));
    if (tag === 'g') return node.children.flatMap(c => figuresOf(c, m, spent));
    const v = (name) => parseFloat(attrs[name] ?? '0') || 0;
    const round = tag === 'ellipse' || tag === 'circle';
    if (tag === 'rect' || round) {
        const [a, b] = tag === 'rect' ? [v('width') / 2, v('height') / 2] : tag === 'circle' ? [v('r'), v('r')] : [v('rx'), v('ry')];
        const c = round ? [v('cx'), v('cy')] : [v('x') + a, v('y') + b];
        return [{ kind: round ? 'circle' : 'box', c: moved(m, c), u: [m[0] * a, m[1] * a], v: [m[2] * b, m[3] * b] }];
    }
    let outlines = null;
    if (tag === 'path') outlines = pathOutlines(attrs.d ?? '', spent);
    else if (tag === 'polygon' || tag === 'polyline') outlines = pathOutlines(`M${attrs.points ?? ''}`, spent);
    return (outlines ?? []).map(points => ({ points: points.map(p => moved(m, p)) }));
}

const MASK_ID = /^[0-9a-f]{32}-(?:ao|oa|aa)-(\d{1,4})$/i;
const asked = (node) => /(?:^|\s)qshape(?:\s|$)/.test(node.attrs.class ?? '') || node.children.some(asked);

/**
 * The masks of one of the add-on's SVG files: `{ w, h, points, masks: [{ id, number,
 * asked, figures }] }`, in the file's own space; `points` is what its outlines came to. A mask is an element that
 * carries a note's id, or stands in the last layer. Throws on a file that is
 * no plain drawing.
 */
export function readMasks(text) {
    const svg = readSvg(String(text));
    const box = (svg.attrs.viewBox?.slice(0, 200).match(NUMBERS) ?? []).map(Number);
    const own = box.length === 4 && box[2] > 0 && box[3] > 0;
    const px = (raw) => (/%\s*$/.test(raw ?? '') ? 0 : parseFloat(raw) || 0);
    const [w, h] = own ? [box[2], box[3]] : [px(svg.attrs.width), px(svg.attrs.height)];
    const masks = [];
    const spent = { points: 0 };
    const add = (node, m) => masks.push({ node, id: node.attrs.id ?? '', number: Number(MASK_ID.exec(node.attrs.id ?? '')?.[1] ?? 0), asked: asked(node), figures: figuresOf(node, m, spent) });
    const layers = svg.children.filter(c => c.tag === 'g');
    const layer = layers.at(-1) ?? svg;
    const walk = (node, m) => {
        for (const c of node.children) {
            if (node === layer || MASK_ID.test(c.attrs.id ?? '')) add(c, m);
            else walk(c, times(m, transformOf(c.attrs.transform)));
        }
    };
    walk(svg, own ? [1, 0, 0, 1, -box[0], -box[1]] : IDENTITY);
    return { w, h, points: spent.points, masks: masks.filter(k => k.figures.length).map(({ node, ...k }) => k) };
}

/** One mask as the app's shapes, every one of them number `n`. */
export const coversOfMask = (mask, n, w, h) => mask.figures.map(f => coverOfFigure(f, n, w, h)).filter(Boolean);

// ---- one card's drawing -----------------------------------------------------

const place = (s) => JSON.stringify([s.kind, s.at, s.points ?? null, s.angle ?? 0]);

/**
 * The shapes one card holds. A part that two cards ask (`c1,2` in Anki) is here
 * once: a second cover on it would stay when the card turns, over the answer.
 */
export function drawingFor(list, ask) {
    return list.map(({ numbers, cover }) => ({ ...cover, n: numbers.includes(ask) ? ask : numbers[0] }));
}

/** Too many to be a drawing: refused whole, never cut short. */
export const tooManyCovers = (list) => list.length > MAX_COVERS;

// ---- export -----------------------------------------------------------------

const fraction = (v) => String(Math.round(v * 10000) / 10000);

/** One of the app's shapes as Anki's entry for the card numbers in `numbers`. */
function coverEntry(shape, numbers, w, h, hideAll) {
    const [x0, y0, x1, y1] = shape.at;
    const a = (x1 - x0) / 2, b = (y1 - y0) / 2;
    let left = x0, top = y0, turn = '';
    if (shape.angle && shape.kind !== 'polygon') {
        const steps = Math.round(shape.angle / 360 * 10000) % 10000, r = steps / 10000 * 2 * Math.PI;
        // The middle stays; Anki's corner is where a turn about the middle puts it, in pixels.
        left = x0 + a - (a * w * Math.cos(r) - b * h * Math.sin(r)) / w;
        top = y0 + b - (a * w * Math.sin(r) + b * h * Math.cos(r)) / h;
        if (steps) turn = `:angle=${steps}`;
    }
    const own = shape.kind === 'polygon' ? `:points=${shape.points.map(p => p.map(fraction).join(',')).join(' ')}`
        : shape.kind === 'circle' ? `:rx=${fraction(a)}:ry=${fraction(b)}` : `:width=${fraction(a * 2)}:height=${fraction(b * 2)}`;
    const kind = { box: 'rect', circle: 'ellipse', polygon: 'polygon' }[shape.kind];
    return `{{c${numbers.join(',')}::image-occlusion:${kind}:left=${fraction(left)}:top=${fraction(top)}${turn}${own}${hideAll ? ':oi=1' : ''}}}<br>`;
}

/** Every shape of a picture as the field Anki draws it from. One place asked by two cards is one entry. */
export function coverEntries(shapes, { w, h, hide }) {
    const byPlace = new Map();
    for (const s of shapes) {
        const known = byPlace.get(place(s));
        if (known) known.numbers.add(s.n); else byPlace.set(place(s), { shape: s, numbers: new Set([s.n]) });
    }
    return [...byPlace.values()]
        .map(({ shape, numbers }) => coverEntry(shape, [...numbers].sort((a, b) => a - b), w || 4, h || 3, hide === 'all'))
        .join('');
}

/**
 * What each covered part is called, and a note that is one card's own, in the
 * field Anki keeps for comments: `{{c2::Aorta<br>its note}}`. The first line
 * break ends the name, so a name of two lines is written on one. Anki shows a card
 * its own line there (`cloze-only`), and gives the names back on the way in.
 */
export const partWords = (list) => list.map((w) => ({ ...w, name: w.name.replace(/\s*<br\s*\/?>\s*/gi, ' ') })).filter(({ name, note }) => name || note)
    .map(({ n, name, note }) => `{{c${n}::${name}${note ? `<br>${note}` : ''}}}`).join('<br>');

/** The same field read back: number -> `{ name, note }`, both as Anki's HTML. */
export function readPartWords(raw) {
    const out = new Map();
    for (const [, n, body] of String(raw ?? '').matchAll(/\{\{c(\d+)::([\s\S]*?)\}\}/g)) {
        const cut = body.search(/<br\s*\/?>/i);
        out.set(Number(n), { name: cut < 0 ? body : body.slice(0, cut), note: cut < 0 ? '' : body.slice(cut) });
    }
    return out;
}

/** Text that means something to Anki in a field of a covered note, written so that it does not. */
export const quietBraces = (html) => html.replace(/\{/g, '&#123;').replace(/\}/g, '&#125;').replace(/::/g, '&#58;&#58;');
