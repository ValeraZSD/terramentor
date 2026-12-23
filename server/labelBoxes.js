// server/labelBoxes.js — from a text map to the labels of a picture.
//
// The text model (labelFinderWorker.js) answers one number per pixel: how sure
// it is that the pixel is part of a line of writing. Everything after that is
// plain geometry and lives here, with no model and no picture library, so it is
// tested on its own: the lines of writing (`linesOf`), the lines that make one
// label (`labelsOf`), what is not a label, and the order they are offered in.
//
// A line is `{ cx, cy, w, h, angle, score, text?, conf?, pointers? }` in pixels
// of the picture, `w` along the writing, `h` across it, `angle` in radians, clockwise
// on screen, 0 for ordinary writing. A label is the box around its lines.

/** A pixel this likely to be writing belongs to a line, and a line this likely
 *  on average is kept: a little stricter than the model's own setting (0.4). */
export const PIXEL_SURE = 0.2;
export const LINE_SURE = 0.45;
/** The model marks the middle of a line; the box grows by this share of
 *  area/perimeter to reach the letters' edges (also the model's own). */
export const GROW = 1.4;
/** More lines than this is a page of text or noise, not a diagram. */
export const MAX_LINES = 400;

/** The corners of a line, clockwise from the start of the writing. */
export function cornersOf({ cx, cy, w, h, angle }) {
    const c = Math.cos(angle), s = Math.sin(angle);
    return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]
        .map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]);
}

/** The upright box around a line. */
export function boxOf(line) {
    const p = cornersOf(line);
    const xs = p.map(q => q[0]), ys = p.map(q => q[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The outline of a set of points (Andrew's monotone chain), counter-clockwise. */
function hull(points) {
    const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (p.length < 3) return p;
    const turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = (list) => {
        const out = [];
        for (const q of list) {
            while (out.length > 1 && turn(out[out.length - 2], out[out.length - 1], q) <= 0) out.pop();
            out.push(q);
        }
        out.pop();
        return out;
    };
    return [...half(p), ...half([...p].reverse())];
}

/** The smallest rectangle, at any angle, around a set of points. One of its
 *  sides always lies along a side of the outline, so each is tried. */
export function smallestRect(points) {
    const out = hull(points);
    let best = null;
    for (let i = 0; i < out.length; i++) {
        const [ax, ay] = out[i], [bx, by] = out[(i + 1) % out.length];
        const angle = Math.atan2(by - ay, bx - ax);
        const c = Math.cos(angle), s = Math.sin(angle);
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
        for (const [x, y] of out) {
            const u = x * c + y * s, v = y * c - x * s;
            if (u < u0) u0 = u; if (u > u1) u1 = u;
            if (v < v0) v0 = v; if (v > v1) v1 = v;
        }
        const area = (u1 - u0) * (v1 - v0);
        if (!best || area < best.area - 1e-9) {
            const u = (u0 + u1) / 2, v = (v0 + v1) / 2;
            best = { area, cx: u * c - v * s, cy: u * s + v * c, w: u1 - u0, h: v1 - v0, angle };
        }
    }
    return best;
}

/** Turn a rectangle so its long side is the writing and the angle is within a
 *  quarter turn of level. A nearly square one is a letter or two: level. */
function asWriting(r) {
    let { w, h, angle } = r;
    if (h > w) { [w, h] = [h, w]; angle += Math.PI / 2; }
    while (angle > Math.PI / 2 + 1e-6) angle -= Math.PI;
    while (angle <= -Math.PI / 2 + 1e-6) angle += Math.PI;
    if (w < h * 1.3 && Math.abs(angle) > Math.PI / 4) { [w, h] = [h, w]; angle -= Math.sign(angle) * Math.PI / 2; }
    return { cx: r.cx, cy: r.cy, w, h, angle };
}

/** Writing this close to level is level: a short word's outline leans by a
 *  letter's tail, and an upright box then fits it better. */
const LEVEL = 4 * Math.PI / 180;

/**
 * The lines of writing in a text map.
 * @param {Float32Array} map how likely each pixel is writing, row by row
 * @param {number} w  the map's width
 * @param {number} h  the map's height
 * @param {number} sx picture pixels per map pixel, across
 * @param {number} sy and down
 */
export function linesOf(map, w, h, sx = 1, sy = 1, { pixelSure = PIXEL_SURE, lineSure = LINE_SURE, grow = GROW } = {}) {
    const seen = new Uint8Array(w * h);
    const stack = [];
    const lines = [];
    for (let start = 0; start < map.length; start++) {
        if (seen[start] || !(map[start] > pixelSure)) continue;
        // One connected patch: its likelihood, and the first and last pixel of
        // each row, which are all the outline can touch.
        const rows = new Map();
        let sum = 0, count = 0;
        seen[start] = 1; stack.push(start);
        while (stack.length) {
            const i = stack.pop();
            const x = i % w, y = (i - x) / w;
            sum += map[i]; count++;
            const row = rows.get(y);
            if (!row) rows.set(y, [x, x]);
            else if (x < row[0]) row[0] = x;
            else if (x > row[1]) row[1] = x;
            for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) {
                for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
                    const n = ny * w + nx;
                    if (!seen[n] && map[n] > pixelSure) { seen[n] = 1; stack.push(n); }
                }
            }
        }
        const score = sum / count;
        if (count < 6 || score < lineSure) continue;
        const points = [];
        for (const [y, [x0, x1]] of rows) {
            points.push([x0 * sx, y * sy], [(x1 + 1) * sx, y * sy], [x0 * sx, (y + 1) * sy], [(x1 + 1) * sx, (y + 1) * sy]);
        }
        let r = asWriting(smallestRect(points));
        if (Math.abs(r.angle) < LEVEL) {
            const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
            const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
            r = { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0, angle: 0 };
        }
        const d = grow * (r.w * r.h) / (2 * (r.w + r.h));
        lines.push({ ...r, w: r.w + 2 * d, h: r.h + 2 * d, score });
    }
    return lines.sort((a, b) => b.score - a.score).slice(0, MAX_LINES);
}

// ── Which lines make one label ──────────────────────────────────────────────

const middleOf = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };

/** Ink differs from what is around it by at least this much, of 255. */
const INK = 60;

/** Which rows of one column, `reach` above and below a line's middle, hold ink:
 *  what differs from the colour most of the column has. Null off the picture. */
function inkIn(px, width, height, x, cy, reach) {
    if (x < 0 || x >= width) return null;
    const from = Math.max(0, Math.round(cy - reach)), to = Math.min(height - 1, Math.round(cy + reach));
    if (to - from < 2) return null;
    const mid = [0, 1, 2].map(c => {
        const v = [];
        for (let y = from; y <= to; y++) v.push(px[(y * width + x) * 4 + c]);
        return v.sort((p, q) => p - q)[v.length >> 1];
    });
    const rows = [];
    for (let y = from; y <= to; y++) {
        const i = (y * width + x) * 4;
        if (Math.max(Math.abs(px[i] - mid[0]), Math.abs(px[i + 1] - mid[1]), Math.abs(px[i + 2] - mid[2])) > INK) rows.push(y - cy);
    }
    return rows;
}

/** Lines this far from level are left alone by what reads the pixels upright. */
const UPRIGHT = 0.2;

/**
 * Where a pointer line ends beside a line of writing: `[before, after]`, each
 * the height it ends at as a share of the line's height from its middle, or
 * null. Two lines of writing with a pointer each are two labels, however close
 * they stand.
 * @param {{cx:number,cy:number,w:number,h:number,angle:number}} line
 * @param {Uint8ClampedArray} px the picture, four bytes a pixel
 */
export function pointersOf(line, px, width, height) {
    if (Math.abs(line.angle) > UPRIGHT) return [null, null];
    const side = (dir) => {
        let run = 0, end = null;
        for (let i = 1; i <= line.h * 1.6; i++) {
            const rows = inkIn(px, width, height, Math.round(line.cx + dir * (line.w / 2 + i)), line.cy, line.h * 0.6);
            if (rows?.length && rows.length <= Math.max(3, line.h * 0.2)) {
                if (!run) end = rows.reduce((s, y) => s + y, 0) / rows.length / line.h;
                if (++run >= Math.max(4, line.h * 0.3)) return end;
            } else run = 0;
        }
        return null;
    };
    return [side(-1), side(1)];
}

/** Nothing written over this share of a line's height parts two labels that
 *  stand side by side; a space between words is a quarter of it. */
const PARTED = 0.58;

/** The text model takes two labels side by side for one line: cut it where the
 *  picture shows an empty stretch far wider than a space. */
export function cutAtGaps(line, px, width, height) {
    if (Math.abs(line.angle) > UPRIGHT || line.w < line.h * 3) return [line];
    const x0 = Math.round(line.cx - line.w / 2), x1 = Math.round(line.cx + line.w / 2);
    const cuts = [];
    let last = null;
    const gaps = [];
    for (let x = x0; x <= x1; x++) {
        if (!inkIn(px, width, height, x, line.cy, line.h * 0.42)?.length) continue;
        if (last !== null && x - last > 1) gaps.push([last, x]);
        last = x;
    }
    // Letters set wide apart are one name: a gap counts only beside the others.
    const usual = middleOf(gaps.map(([p, q]) => q - p));
    for (const [p, q] of gaps) if (q - p > line.h * PARTED && q - p > usual * 3) cuts.push([p, q]);
    if (!cuts.length || cuts.length > 3) return [line];
    const edges = [x0, ...cuts.flat(), x1];
    const parts = [];
    for (let i = 0; i < edges.length; i += 2) {
        const from = i ? edges[i] - line.h * 0.12 : edges[i], to = i + 2 < edges.length ? edges[i + 1] + line.h * 0.12 : edges[i + 1];
        if (to - from > line.h * 0.6) parts.push({ ...line, cx: (from + to) / 2, w: to - from });
    }
    return parts.length ? parts : [line];
}

/** `b` seen from `a`: along its writing, across it, and how the two line up. */
function seenFrom(a, b) {
    const c = Math.cos(a.angle), s = Math.sin(a.angle);
    const dx = b.cx - a.cx, dy = b.cy - a.cy;
    const along = dx * c + dy * s, across = dy * c - dx * s;
    const h = (a.h + b.h) / 2;
    return {
        across: across / h,
        overlap: (Math.min(a.w / 2, along + b.w / 2) - Math.max(-a.w / 2, along - b.w / 2)) / Math.min(a.w, b.w),
        gap: (Math.abs(along) - (a.w + b.w) / 2) / h,
        start: Math.abs(along - b.w / 2 + a.w / 2) / h,
        end: Math.abs(along + b.w / 2 - a.w / 2) / h,
        middle: Math.abs(along) / h,
        size: Math.max(a.h, b.h) / Math.min(a.h, b.h),
        turn: Math.abs(a.angle - b.angle),
    };
}

/** Lines of one label stand this close, in line heights from middle to middle;
 *  a line that plainly goes on (a bracket, a small letter) may stand further. */
const CLOSE = 1.35;
const CLOSE_WHEN_IT_GOES_ON = 1.7;

const firstLetter = (t) => (t || '').match(/\p{L}/u)?.[0] || '';
const isSmall = (c) => c !== '' && c !== c.toUpperCase();
const isBig = (c) => c !== '' && c !== c.toLowerCase();
const ENTRY = /^\s*(?:\d{1,3}|[a-zA-Z])\s*[.):]\s*\S/;

/** Two pointers at different heights: each line has its own. */
function eachPointed(a, b, across) {
    return [0, 1].some(i => {
        const p = a.pointers?.[i], q = b.pointers?.[i];
        return p != null && q != null && Math.abs(across + q - p) > 0.55;
    });
}

/** How the line under another lines up with it: on its middle, on an edge, or
 *  (two lines equally long) on both, which says nothing by itself. */
function setting({ start, end, middle }) {
    if (middle < 0.3 && start > 0.2 && end > 0.2) return 'middle';
    if (Math.min(start, end) < 0.2 && Math.max(start, end) > 0.35) return 'edge';
    return middle < 0.3 ? 'either' : 'none';
}

/**
 * Does `b`, the line right under `a`, belong to the same label as `top`, the
 * label's first line? `run` is how many lines stand in this column at this
 * same distance: three and more, each starting like a name of its own, are a
 * list. `centred` says the picture sets its broken names on their middle.
 */
function goesOn(top, { a, b, see }, run, centred) {
    const at = (a.text || '').trim(), bt = (b.text || '').trim();
    const sure = a.sure && b.sure;
    if (sure && ENTRY.test(bt)) return false;
    if (sure && /^\(/.test(bt)) return true;
    if (sure && /\p{L}[-‐]$/u.test(at) && see.across < CLOSE) return true;
    const from = firstLetter(top.text), to = firstLetter(bt);
    if (sure && isBig(from) && isSmall(to)) return true;
    if (see.across > CLOSE || eachPointed(a, b, see.across)) return false;
    const how = setting(see);
    const middle = how === 'middle' || (how === 'either' && centred && run < 3);
    // Two capitals, or a script without them: only the setting can tell.
    if (sure && !isSmall(to)) return middle;
    return middle || run < 3;
}

/** Group the lines into labels: each label is its lines, top to bottom. */
export function joinLines(lines) {
    const below = new Map(), above = new Map();
    const near = [];
    for (const a of lines) for (const b of lines) {
        if (a === b) continue;
        const see = seenFrom(a, b);
        if (see.turn > 0.17 || see.across < 0.4 || see.across > CLOSE_WHEN_IT_GOES_ON || see.size > 1.6 || see.overlap < 0.5) continue;
        if (Math.min(see.start, see.end, see.middle) > 1) continue;
        near.push({ a, b, see });
    }
    near.sort((p, q) => p.see.across - q.see.across);
    for (const p of near) if (!below.has(p.a) && !above.has(p.b)) { below.set(p.a, p); above.set(p.b, p); }
    const runOf = (p) => {
        let n = 2;
        const even = (q) => q && Math.abs(q.see.across - p.see.across) < 0.12;
        for (let q = above.get(p.a); even(q) && n < 9; q = above.get(q.a)) n++;
        for (let q = below.get(p.b); even(q) && n < 9; q = below.get(q.b)) n++;
        return n;
    };
    const pairs = [...below.values()].filter(p => p.see.across < CLOSE);
    const count = (how) => pairs.filter(p => setting(p.see) === how).length;
    const centred = count('middle') > count('edge');
    const out = [];
    const taken = new Set();
    for (const first of [...lines].sort((a, b) => a.cy - b.cy)) {
        // Start at the head of each column and cut it where a new label begins.
        if (taken.has(first) || above.has(first)) continue;
        let label = [first];
        taken.add(first);
        for (let p = below.get(first); p && !taken.has(p.b); p = below.get(p.b)) {
            taken.add(p.b);
            if (goesOn(label[0], p, runOf(p), centred)) label.push(p.b);
            else { out.push(label); label = [p.b]; }
        }
        out.push(label);
    }
    for (const l of lines) if (!taken.has(l)) out.push([l]);
    return out;
}

// ── Names, and what is not a label ──────────────────────────────────────────

/** A pointer line or a map dot beside a word reads as a dash or a full stop. */
function tidyLine(text) {
    let t = (text || '').replace(/\s+/g, ' ').trim();
    t = t.replace(/^[\s.,·•_'’`|~–—-]+(?=\p{L})/u, '');
    t = t.replace(/[\s,·•_`|~–—-]+$/u, '');
    // "Septum." is a dot beside the word; "Renal v." is how the word is written.
    return t.replace(/(\p{L}{4,})\.$/u, '$1');
}

/** The words of a label from its lines: a word broken over two lines is put
 *  back together, a double name keeps its dash. */
export function nameOf(lines) {
    let out = '';
    lines.forEach((line, i) => {
        const raw = (line.text || '').trim();
        const t = tidyLine(raw);
        if (!t) return;
        if (!out) { out = t; }
        else if (/\p{L}[-‐]$/u.test((lines[i - 1].text || '').trim())) out += isSmall(firstLetter(t)) ? t : `-${t}`;
        else out += ` ${t}`;
    });
    return out;
}

const ADDRESS = /https?:|www\.|\.(?:com|org|gov|net|edu)\b|©|\(c\)\s*\d|copyright|creative commons|cc[- ]by|\bto scale\b/i;
const MEASURE = /^[~≈]?[\d\s.,]*\d\s*(?:km|m|mi|miles?|cm|mm|µm|μm|um|nm|ft|in|%|°|x|×)?$/i;

/** Words that are never a part to name: an address or a credit, a bare number
 *  or a distance (a scale bar), a lone letter (a figure's, a compass's). */
export function isNoLabel(name) {
    if (ADDRESS.test(name)) return true;
    if (MEASURE.test(name) && !/^[12]\d{3}$/.test(name)) return true;
    return /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]$/u.test(name);
}

const SCRIPTS = ['Latin', 'Greek', 'Cyrillic', 'Han', 'Hiragana', 'Katakana', 'Hangul'].map(n => [n, new RegExp(`\\p{Script=${n}}`, 'u')]);

/** Hatching and arrows are read as a stray character of some other script: a
 *  short name in a script hardly anything else in the picture uses goes. */
function inItsScript(labels) {
    const scriptsOf = (name) => SCRIPTS.filter(([, re]) => re.test(name)).map(([n]) => n);
    const seen = {};
    for (const l of labels) for (const n of scriptsOf(l.name)) seen[n] = (seen[n] || 0) + 1;
    return labels.filter(l => {
        const own = scriptsOf(l.name);
        return !own.length || [...l.name].length > 3 || own.some(n => seen[n] > labels.length * 0.1);
    });
}

/** Letters read with less than this are a guess. */
export const NAME_SURE = 0.86;

/**
 * The labels of a picture from its lines of writing.
 * @returns {{ box: number[], name: string, sure: boolean, lines: object[], size: number }[]} `size` is its tallest line
 */
export function labelsOf(lines, width, height, { sureAt = NAME_SURE } = {}) {
    const read = lines.map(l => ({ ...l, sure: !!l.text && (l.conf ?? 0) >= sureAt }));
    // A picture the reader can read has little it cannot: what is left over is
    // hatching and arrows. In a script it does not know, everything is unsure.
    const words = read.filter(l => l.w > l.h * 1.5);
    const readable = words.filter(l => l.sure).length >= words.length * 0.25;
    const typical = middleOf(read.filter(l => (readable ? l.sure : l.score > 0.8)).map(l => l.h));
    const kept = read.filter(l => {
        if (readable) return l.sure || ((l.conf ?? 0) >= 0.6 && l.h < typical * 2 && l.h > typical * 0.5);
        // Without words to go by, only what is plainly written: well found, of
        // the usual size, and long if it does not lie level.
        return l.score > 0.65 && l.h > typical * 0.6 && l.h < typical * 2 && l.w > l.h * (Math.abs(l.angle) < UPRIGHT ? 1.1 : 3);
    });
    let labels = joinLines(kept).map(ls => {
        const boxes = ls.map(boxOf);
        const box = [Math.max(0, Math.min(...boxes.map(b => b[0]))), Math.max(0, Math.min(...boxes.map(b => b[1]))),
            Math.min(width, Math.max(...boxes.map(b => b[2]))), Math.min(height, Math.max(...boxes.map(b => b[3])))];
        // Letters of a script the reader does not know come out as other letters.
        return { box, name: readable ? nameOf(ls) : '', sure: readable && ls.every(l => l.sure), lines: ls, size: Math.max(...ls.map(l => l.h)) };
    }).filter(l => !readable || (/[\p{L}\p{N}]/u.test(l.name) && !isNoLabel(l.name)));
    if (readable) labels = inItsScript(labels);
    // The title: one text far larger than the rest, and alone in being so.
    const bySize = labels.filter(l => Math.abs(l.lines[0].angle) < UPRIGHT).sort((a, b) => b.size - a.size);
    if (bySize.length > 3 && bySize[0].size > typical * 1.7 && bySize[0].size > bySize[1].size * 1.2) labels = labels.filter(l => l !== bySize[0]);
    return readingOrder(labels);
}

/** Top to bottom, and left to right among labels on one height. */
export function readingOrder(labels) {
    const left = [...labels].sort((a, b) => a.box[1] - b.box[1]);
    const out = [];
    while (left.length) {
        const first = left[0];
        const line = first.box[1] + (first.box[3] - first.box[1]) / 2;
        const row = left.filter(l => l.box[1] <= line);
        row.sort((a, b) => a.box[0] - b.box[0]);
        out.push(...row);
        for (const l of row) left.splice(left.indexOf(l), 1);
    }
    return out;
}
