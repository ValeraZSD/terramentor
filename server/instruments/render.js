// server/instruments/render.js — draws a parsed picture (svg.js) with the
// canvas, and measures it.
//
// Our own renderer rather than the canvas library's SVG loader: the tree is
// already plain values, so the library never parses text a model wrote; and
// drawing element by element is what lets the checks take one element's
// pixels alone (a mask) to measure a claim, a colour or a text box.
//
// Paint follows SVG: fill, stroke and the text properties inherit, opacity
// multiplies down the tree (per element: a translucent group is drawn as its
// elements, each translucent), an element with no fill is filled with the
// theme's text colour (`fg`) where SVG would use black. Text is drawn by its
// fill alone: a stroke on text (its own or inherited from a group) is not
// drawn, and a text with no fill shows nothing, which check 4 reports as a
// text with no contrast.

import { createCanvas, Path2D } from '@napi-rs/canvas';
import { FONT_FAMILY } from './font.js';
import { apply, multiply, pathString, outlineOf, positionAlong } from './geometry.js';
import { resolveColour, blend, contrastOf, channels } from './palette.js';
import { CHECK } from './contract.js';

/**
 * Yield to the event loop. The canvas library frees a pixel buffer it handed
 * out (getImageData) only when its finalizer runs, and Node runs those on a
 * later turn: a run that never yields keeps every buffer until it ends (1.1 GB
 * for 300 reads of a 960 px canvas, measured, against about 0.3 GB when it
 * yields). Everything below that reads pixels yields after each read.
 */
export const breathe = () => new Promise((resolve) => setImmediate(resolve));

const INHERITED = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
    'stroke-dasharray', 'stroke-dashoffset', 'fill-opacity', 'stroke-opacity', 'fill-rule',
    'font-size', 'font-weight', 'text-anchor', 'dominant-baseline'];
const DEFAULTS = Object.freeze({
    fill: 'fg', stroke: 'none', 'stroke-width': 1, 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter',
    'stroke-miterlimit': 4, 'stroke-dasharray': 'none', 'stroke-dashoffset': 0, 'fill-opacity': 1,
    'stroke-opacity': 1, 'fill-rule': 'nonzero', 'font-size': 16, 'font-weight': 'normal',
    'text-anchor': 'start', 'dominant-baseline': 'auto',
});

/** Where the picture sits on a canvas `widthPx` wide, with `margin` (a share of each side) around it. */
export function layout(tree, widthPx, margin = 0) {
    const [vx, vy, vw, vh] = tree.viewBox;
    const s = widthPx / vw;
    const w = Math.round(widthPx);
    const h = Math.max(1, Math.round(vh * s));
    const mx = Math.round(w * margin);
    const my = Math.round(h * margin);
    return { s, w, h, mx, my, W: w + 2 * mx, H: h + 2 * my, base: [s, 0, 0, s, mx - vx * s, my - vy * s] };
}

/**
 * Every shape and text in drawing order, with its inherited style, its
 * transform to the canvas, its opacity, and the named elements it belongs to
 * (`owners`: `{ name, id }`, outermost first).
 */
export function drawables(tree, base) {
    const out = [];
    let ids = 0;
    const visit = (node, style, ctm, opacity, owners) => {
        const s = { ...style };
        for (const k of INHERITED) if (node.attrs[k] !== undefined) s[k] = node.attrs[k];
        const m = node.attrs.transform ? multiply(ctm, node.attrs.transform) : ctm;
        const o = opacity * (node.attrs.opacity ?? 1);
        const own = node.attrs['data-name'] ? [...owners, { name: node.attrs['data-name'], id: ++ids }] : owners;
        if (node.name === 'svg' || node.name === 'g') {
            for (const c of node.children) visit(c, s, m, o, own);
            return;
        }
        out.push({ node, style: s, ctm: m, opacity: o, owners: own, names: own.map((x) => x.name) });
    };
    visit(tree, DEFAULTS, base, 1, []);
    return out;
}

function shapePath(node) {
    const a = node.attrs;
    const p = new Path2D();
    switch (node.name) {
        case 'rect': {
            const x = a.x ?? 0, y = a.y ?? 0, w = a.width ?? 0, h = a.height ?? 0;
            if (w <= 0 || h <= 0) return null;
            let rx = a.rx ?? a.ry ?? 0;
            let ry = a.ry ?? a.rx ?? 0;
            rx = Math.min(rx, w / 2);
            ry = Math.min(ry, h / 2);
            if (rx > 0 && ry > 0) {
                return new Path2D(`M${x + rx} ${y} H${x + w - rx} A${rx} ${ry} 0 0 1 ${x + w} ${y + ry} V${y + h - ry} `
                    + `A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h} H${x + rx} A${rx} ${ry} 0 0 1 ${x} ${y + h - ry} V${y + ry} `
                    + `A${rx} ${ry} 0 0 1 ${x + rx} ${y} Z`);
            }
            p.rect(x, y, w, h);
            return p;
        }
        case 'circle':
            if (!(a.r > 0)) return null;
            p.ellipse(a.cx ?? 0, a.cy ?? 0, a.r, a.r, 0, 0, 2 * Math.PI);
            p.closePath();
            return p;
        case 'ellipse':
            if (!(a.rx > 0 && a.ry > 0)) return null;
            p.ellipse(a.cx ?? 0, a.cy ?? 0, a.rx, a.ry, 0, 0, 2 * Math.PI);
            p.closePath();
            return p;
        case 'line':
            p.moveTo(a.x1 ?? 0, a.y1 ?? 0);
            p.lineTo(a.x2 ?? 0, a.y2 ?? 0);
            return p;
        case 'polyline': case 'polygon':
            p.moveTo(...a.points[0]);
            for (const pt of a.points.slice(1)) p.lineTo(...pt);
            if (node.name === 'polygon') p.closePath();
            return p;
        case 'path':
            return new Path2D(pathString(a.d));
        default:
            return null;
    }
}

const hasFill = (d) => d.node.name !== 'line' && d.style.fill !== 'none';
const hasStroke = (d) => d.node.name !== 'text' && d.style.stroke !== 'none' && d.style['stroke-width'] > 0;

function textSetup(ctx, d) {
    const st = d.style;
    ctx.font = `${st['font-weight'] === 'bold' ? 'bold' : 'normal'} ${st['font-size']}px "${FONT_FAMILY}"`;
    ctx.textAlign = st['text-anchor'] === 'middle' ? 'center' : st['text-anchor'] === 'end' ? 'right' : 'left';
    const b = st['dominant-baseline'];
    ctx.textBaseline = b === 'middle' || b === 'central' ? 'middle' : b === 'hanging' ? 'hanging' : 'alphabetic';
}

// A paint nobody sees: an opacity the 8-bit PNG rounds to 0.
const seen = (alpha) => alpha >= 0.5 / 255;

// A mask draws every paint opaque, except one nobody sees.
function paint(ctx, d, palette, mask) {
    ctx.setTransform(...d.ctm);
    const fillAlpha = d.opacity * d.style['fill-opacity'];
    const strokeAlpha = d.opacity * d.style['stroke-opacity'];
    if (d.node.name === 'text') {
        if (!d.node.text || d.style.fill === 'none' || !(d.style['font-size'] > 0) || !seen(fillAlpha)) return;
        textSetup(ctx, d);
        ctx.globalAlpha = mask ? 1 : fillAlpha;
        ctx.fillStyle = mask ? '#000000' : resolveColour(d.style.fill, palette);
        ctx.fillText(d.node.text, d.node.attrs.x ?? 0, d.node.attrs.y ?? 0);
        return;
    }
    const path = shapePath(d.node);
    if (!path) return;
    if (hasFill(d) && seen(fillAlpha)) {
        ctx.globalAlpha = mask ? 1 : fillAlpha;
        ctx.fillStyle = mask ? '#000000' : resolveColour(d.style.fill, palette);
        ctx.fill(path, d.style['fill-rule']);
    }
    if (hasStroke(d) && seen(strokeAlpha)) {
        const dash = d.style['stroke-dasharray'];
        ctx.globalAlpha = mask ? 1 : strokeAlpha;
        ctx.strokeStyle = mask ? '#000000' : resolveColour(d.style.stroke, palette);
        ctx.lineWidth = d.style['stroke-width'];
        ctx.lineCap = d.style['stroke-linecap'];
        ctx.lineJoin = d.style['stroke-linejoin'];
        ctx.miterLimit = d.style['stroke-miterlimit'];
        ctx.setLineDash(dash === 'none' ? [] : dash.length % 2 ? [...dash, ...dash] : dash);
        ctx.lineDashOffset = d.style['stroke-dashoffset'];
        ctx.stroke(path);
    }
}

// A canvas's pixels live outside the JavaScript heap, where the garbage
// collector does not see them: a check run that made a new canvas for every
// mask held over a gigabyte (measured) before any was freed. The measuring
// below draws on scratch canvases instead, one per size, and reads each out
// before the next drawing.
const scratch = new Map();
function scratchCanvas(w, h) {
    const key = `${w}x${h}`;
    let canvas = scratch.get(key);
    if (!canvas) {
        if (scratch.size >= 3) scratch.delete(scratch.keys().next().value);
        canvas = createCanvas(w, h);
        scratch.set(key, canvas);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, w, h);
    return canvas;
}

/**
 * Draw the picture onto a canvas `widthPx` wide (plus `margin`). With `mask`,
 * every drawn element is opaque black on transparent, for measuring coverage;
 * `include` picks which elements are drawn. With `reuse`, the canvas is a
 * scratch one that the next drawing of the same size overwrites: read it
 * before drawing again.
 */
export function renderTree(tree, palette, { widthPx, margin = 0, background = true, include = null, mask = false, reuse = false } = {}) {
    const L = layout(tree, widthPx, margin);
    const canvas = reuse ? scratchCanvas(L.W, L.H) : createCanvas(L.W, L.H);
    const ctx = canvas.getContext('2d');
    if (background && !mask) {
        ctx.fillStyle = palette.bg;
        ctx.fillRect(0, 0, L.W, L.H);
    }
    for (const d of drawables(tree, L.base)) {
        if (include && !include(d)) continue;
        paint(ctx, d, palette, mask);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    return canvas;
}

/** The picture as a PNG, `widthPx` wide, in `palette`'s theme. */
export function renderPng(tree, palette, widthPx) {
    return renderTree(tree, palette, { widthPx, reuse: true }).encodeSync('png');
}

function alphaOf(canvas) {
    const rgba = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    const a = new Uint8Array(rgba.length / 4);
    for (let i = 0; i < a.length; i++) a[i] = rgba[i * 4 + 3];
    return a;
}

// The pixels a mask covers, one bit each, kept only from the first to the
// last word that holds any (`bits[0]` is word `lo`), with how many.
function coveredOf(canvas) {
    const rgba = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    const all = new Uint32Array(Math.ceil(rgba.length / 4 / 32));
    let count = 0;
    for (let i = 3, k = 0; i < rgba.length; i += 4, k++) if (rgba[i]) { all[k >>> 5] |= 1 << (k & 31); count++; }
    let lo = 0, hi = all.length - 1;
    while (lo <= hi && !all[lo]) lo++;
    while (hi >= lo && !all[hi]) hi--;
    return { bits: all.slice(lo, hi + 1), count, lo, hi };
}

function bitCount(v) {
    v -= (v >>> 1) & 0x55555555;
    v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
    return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

// |a and b| over |a or b| of two masks.
function overlapOf(a, b) {
    let both = 0;
    for (let w = Math.max(a.lo, b.lo), end = Math.min(a.hi, b.hi); w <= end; w++) both += bitCount(a.bits[w - a.lo] & b.bits[w - b.lo]);
    const either = a.count + b.count - both;
    return either ? both / either : 0;
}

/**
 * Where a shape's outline and stroke reach, through its transform: [minX,
 * minY, maxX, maxY] in canvas units, or null for text and empty shapes. The
 * stroke is taken as drawn: each segment widened across itself, the joins
 * (a miter's tip within the miter limit, a round join's circle) and the caps
 * (a square cap's extension, a round cap's circle), all in the shape's own
 * units and then transformed, so a transform that stretches one axis
 * stretches the stroke only where it is drawn.
 */
export function boundsOf(d) {
    if (d.node.name === 'text') return null;
    const m = d.ctm;
    let b = null;
    const add = (x, y) => {
        const [px, py] = apply(m, x, y);
        if (!Number.isFinite(px) || !Number.isFinite(py)) return;
        b = b ? [Math.min(b[0], px), Math.min(b[1], py), Math.max(b[2], px), Math.max(b[3], py)] : [px, py, px, py];
    };
    // A stroke at an opacity the PNG drops reaches nowhere.
    const half = hasStroke(d) && seen(d.opacity * d.style['stroke-opacity']) ? d.style['stroke-width'] / 2 : 0;
    // A circle of radius `half` about a point, through the transform: an
    // ellipse whose reach along x and y is half the length of each row.
    const reachX = half * Math.hypot(m[0], m[2]);
    const reachY = half * Math.hypot(m[1], m[3]);
    const circle = (x, y) => {
        const [px, py] = apply(m, x, y);
        if (!Number.isFinite(px) || !Number.isFinite(py)) return;
        b = b ? [Math.min(b[0], px - reachX), Math.min(b[1], py - reachY), Math.max(b[2], px + reachX), Math.max(b[3], py + reachY)]
            : [px - reachX, py - reachY, px + reachX, py + reachY];
    };
    const cap = d.style['stroke-linecap'];
    const join = d.style['stroke-linejoin'];
    for (const line of outlineOf(d.node)) {
        // A bare move draws nothing, not even a cap.
        if (line.length < 2) continue;
        if (!half) { for (const [x, y] of line) add(x, y); continue; }
        const segs = [];
        for (let i = 1; i < line.length; i++) {
            const [x0, y0] = line[i - 1];
            const [x1, y1] = line[i];
            const len = Math.hypot(x1 - x0, y1 - y0);
            if (!len) continue;
            const ux = (x1 - x0) / len, uy = (y1 - y0) / len;
            add(x0 - uy * half, y0 + ux * half); add(x0 + uy * half, y0 - ux * half);
            add(x1 - uy * half, y1 + ux * half); add(x1 + uy * half, y1 - ux * half);
            segs.push({ x0, y0, x1, y1, ux, uy });
        }
        if (!segs.length) {
            // A dot: drawn only by a round or square cap.
            if (!line.length) continue;
            const [x, y] = line[0];
            if (cap === 'round') circle(x, y);
            else if (cap === 'square') { add(x - half, y - half); add(x + half, y + half); add(x - half, y + half); add(x + half, y - half); }
            continue;
        }
        const first = segs[0];
        const last = segs.at(-1);
        const closed = line.closed === true;
        const joins = segs.slice(1).map((s, i) => [segs[i], s]);
        if (closed) joins.push([last, first]);
        for (const [a, c] of joins) {
            if (join === 'round') { circle(a.x1, a.y1); continue; }
            if (join !== 'miter') continue; // a bevel stays inside the segments' corners
            // The miter's length over the stroke width is 1 / sin(theta / 2),
            // theta the angle between the segments at the join.
            const sinHalf = Math.sqrt(Math.max(0, (1 + (a.ux * c.ux + a.uy * c.uy)) / 2));
            if (!sinHalf || 1 / sinHalf > d.style['stroke-miterlimit']) continue;
            // The tip lies out along the corner's outer bisector, whichever
            // way the path turns; the inner side stays within the segments.
            const bx = a.ux - c.ux, by = a.uy - c.uy;
            const bl = Math.hypot(bx, by);
            if (!bl) continue;
            const k = half / sinHalf / bl;
            add(a.x1 + bx * k, a.y1 + by * k);
        }
        if (closed) continue;
        if (cap === 'round') { circle(first.x0, first.y0); circle(last.x1, last.y1); }
        if (cap === 'square') {
            for (const [s, x, y, dir] of [[first, first.x0, first.y0, -1], [last, last.x1, last.y1, 1]]) {
                const ex = x + dir * s.ux * half, ey = y + dir * s.uy * half;
                add(ex - s.uy * half, ey + s.ux * half); add(ex + s.uy * half, ey - s.ux * half);
            }
        }
    }
    return b;
}

/**
 * How wide a stroke is drawn across itself on the canvas, in pixels: the
 * widest over its segments, each by how the transform stretches the
 * direction across it (a line drawn upright under scale(10 0.1) is ten times
 * its width, one drawn flat a tenth).
 */
function strokeAcrossPx(d) {
    const m = d.ctm;
    const det = Math.abs(m[0] * m[3] - m[1] * m[2]);
    const width = d.style['stroke-width'];
    let widest = 0;
    let segments = 0;
    for (const line of outlineOf(d.node)) {
        for (let i = 1; i < line.length; i++) {
            const dx = line[i][0] - line[i - 1][0], dy = line[i][1] - line[i - 1][1];
            const len = Math.hypot(dx, dy);
            if (!len) continue;
            const along = Math.hypot(m[0] * dx + m[2] * dy, m[1] * dx + m[3] * dy) / len;
            if (!along) continue;
            segments++;
            widest = Math.max(widest, (det * width) / along);
        }
    }
    return segments ? widest : width * Math.sqrt(det);
}

// ---- claims ---------------------------------------------------------------------

/**
 * Measure each claim on the picture. `range` ({ min, max }) turns a share or
 * a position into a value on the item's scale; without it the raw fraction
 * is the value. Resolves, per claim, to `{ value, raw }` or `{ error }`. A
 * count claim counts at most CHECK.countMax elements.
 */
export async function measureClaims(tree, claims, { widthPx, margin = 0.25, range = null }) {
    const L = layout(tree, widthPx, margin);
    const all = drawables(tree, L.base);
    const named = (name) => all.filter((d) => d.names.includes(name));
    const byName = async (name) => {
        const m = alphaOf(renderTree(tree, null, { widthPx, margin, mask: true, include: (d) => d.names.includes(name), reuse: true }));
        await breathe();
        return m;
    };
    const onScale = (f) => (range ? range.min + f * (range.max - range.min) : f);
    const missing = (name) => (named(name).length ? null : { error: `No element is named "${name}" (data-name="${name}").` });
    const out = [];
    for (const claim of claims) out.push(await measureOne(claim));
    return out;

    async function measureOne(claim) {
        if (claim.type === 'share') {
            const gone = missing(claim.part) || missing(claim.whole);
            if (gone) return gone;
            const P = await byName(claim.part);
            const W = await byName(claim.whole);
            let inter = 0, whole = 0;
            for (let i = 0; i < W.length; i++) { whole += W[i]; inter += Math.min(P[i], W[i]); }
            if (!whole) return { error: `"${claim.whole}" draws nothing, so no share of it can be measured.` };
            const share = inter / whole;
            return { raw: share, value: onScale(share) };
        }
        if (claim.type === 'position') {
            const gone = missing(claim.mark) || missing(claim.scale);
            if (gone) return gone;
            const M = await byName(claim.mark);
            let sum = 0, sx = 0, sy = 0;
            for (let i = 0; i < M.length; i++) {
                if (!M[i]) continue;
                sum += M[i];
                sx += M[i] * ((i % L.W) + 0.5);
                sy += M[i] * (Math.floor(i / L.W) + 0.5);
            }
            if (!sum) return { error: `The mark "${claim.mark}" draws nothing.` };
            // The scale is its first subpath that goes somewhere (a bare
            // move draws nothing); ticks drawn after it are not the scale.
            const scale = named(claim.scale)[0];
            const line = outlineOf(scale.node).map((l) => l.map(([x, y]) => apply(scale.ctm, x, y)))
                .find((l) => l.some(([x, y], i) => i && (x !== l[i - 1][0] || y !== l[i - 1][1])));
            if (!line) return { error: `The scale "${claim.scale}" has no outline to measure along.` };
            const at = positionAlong(line, [sx / sum, sy / sum]);
            if (!at.length) return { error: `The scale "${claim.scale}" has no length.` };
            if (at.distance > 0.25 * Math.max(L.w, L.h)) return { error: `The mark "${claim.mark}" is far from the scale "${claim.scale}".` };
            return { raw: at.fraction, value: onScale(at.fraction) };
        }
        if (claim.type === 'count') {
            // None of them drawn is a count of 0; a misspelt name then fails
            // every seed whose count is not 0.
            const ids = [...new Set(all.flatMap((d) => d.owners.filter((o) => o.name === claim.name).map((o) => o.id)))];
            if (ids.length > CHECK.countMax) return { error: `"${claim.name}" names ${ids.length} elements; a count claim counts at most ${CHECK.countMax}.` };
            // Elements drawn on top of each other (90% the same pixels) count
            // once, and so does a chain of them: the count is the number of
            // groups, whatever order they were drawn in.
            const masks = [];
            for (const id of ids) {
                const covered = coveredOf(renderTree(tree, null, { widthPx, margin, mask: true, include: (d) => d.owners.some((o) => o.id === id), reuse: true }));
                await breathe();
                if (covered.count) masks.push(covered);
            }
            // Two masks of sizes a and b overlap by at most min/max of them.
            const same = (a, b) => Math.min(a.count, b.count) >= 0.9 * Math.max(a.count, b.count) && overlapOf(a, b) >= 0.9;
            const group = masks.map((_, i) => i);
            const root = (i) => { while (group[i] !== i) i = group[i] = group[group[i]]; return i; };
            for (let i = 0; i < masks.length; i++) {
                for (let j = i + 1; j < masks.length; j++) if (root(i) !== root(j) && same(masks[i], masks[j])) group[root(j)] = root(i);
            }
            const groups = masks.filter((_, i) => root(i) === i).length;
            return { raw: groups, value: groups };
        }
        return { error: `Unknown claim type ${claim.type}.` };
    }
}

/**
 * Marks drawn on a position claim's scale that no claim names: ticks,
 * gridlines, a start mark (exported for the gate). A learner reads the
 * answer against them, so one in the wrong place is as wrong as a needle in
 * the wrong place; unclaimed, nothing measures it. A shape counts when it is
 * small (its reach at most CHECK.scaleMarkSize of the picture's longer side)
 * and some point of its outline comes within the scale's half stroke plus
 * CHECK.scaleMarkGap of that side of the scale's line. Text is a label, not
 * a mark. One `{ scale, count }` per scale.
 */
export function scaleMarks(tree, claims, { widthPx, margin = 0.25 }) {
    const L = layout(tree, widthPx, margin);
    const all = drawables(tree, L.base);
    // A scale's own name does not hide a mark: ticks drawn inside the scale's
    // group are still ticks. Names other claims measure do.
    const scales = new Set(claims.filter((c) => c.type === 'position').map((c) => c.scale));
    const claimed = new Set(claims.flatMap((c) => [c.part, c.whole, c.mark, c.scale, c.name]).filter((n) => typeof n === 'string' && !scales.has(n)));
    const side = Math.max(L.w, L.h);
    // Points along each segment, not only its ends: a tick centred on the
    // line has both ends off it.
    const along = (l) => l.flatMap(([x, y], i) => (i ? [0.25, 0.5, 0.75, 1].map((t) => [l[i - 1][0] + (x - l[i - 1][0]) * t, l[i - 1][1] + (y - l[i - 1][1]) * t]) : [[x, y]]));
    const out = [];
    for (const name of new Set(claims.filter((c) => c.type === 'position').map((c) => c.scale))) {
        const scale = all.find((d) => d.names.includes(name));
        if (!scale) continue;
        const line = outlineOf(scale.node).map((l) => l.map(([x, y]) => apply(scale.ctm, x, y)))
            .find((l) => l.some(([x, y], i) => i && (x !== l[i - 1][0] || y !== l[i - 1][1])));
        if (!line) continue;
        const m = scale.ctm;
        const half = hasStroke(scale) ? (scale.style['stroke-width'] / 2) * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) : 0;
        const near = half + CHECK.scaleMarkGap * side;
        let count = 0;
        for (const d of all) {
            if (d === scale || d.node.name === 'text' || d.names.some((n) => claimed.has(n))) continue;
            const b = boundsOf(d);
            if (!b || Math.hypot(b[2] - b[0], b[3] - b[1]) > CHECK.scaleMarkSize * side) continue;
            const points = outlineOf(d.node).flatMap((l) => along(l.map(([x, y]) => apply(d.ctm, x, y))));
            if (points.some((p) => positionAlong(line, p).distance <= near)) count++;
        }
        out.push({ scale: name, count });
    }
    return out;
}

// ---- what a learner would see -------------------------------------------------------

// The paints an element shows: colour, opacity, and whether it is a fill. A
// paint nobody sees is left out: a stroke under one pixel wide on the judged
// canvas, a fill or stroke at an opacity the PNG rounds to 0.
function paintsOf(d, palette) {
    const out = [];
    const add = (colour, alpha, fill) => { if (seen(alpha)) out.push({ colour: resolveColour(colour, palette), alpha, fill }); };
    if (d.node.name === 'text') {
        if (d.style.fill !== 'none') add(d.style.fill, d.opacity * d.style['fill-opacity'], true);
        return out;
    }
    if (hasFill(d)) add(d.style.fill, d.opacity * d.style['fill-opacity'], true);
    if (hasStroke(d) && strokeAcrossPx(d) >= 1) add(d.style.stroke, d.opacity * d.style['stroke-opacity'], false);
    return out;
}

/** Whether a text paints anything: the rule `paint` draws it by. */
export function textPaints(d) {
    return d.node.name === 'text' && !!d.node.text && d.style.fill !== 'none' && d.style['font-size'] > 0 && seen(d.opacity * d.style['fill-opacity']);
}

// Whether a shape paints anything: a shape with an area or a length, and a
// fill or stroke at an opacity the PNG keeps.
export function paints(d) {
    if (d.node.name === 'text') return false;
    const a = d.node.attrs;
    if (d.node.name === 'rect' && !((a.width ?? 0) > 0 && (a.height ?? 0) > 0)) return false;
    if (d.node.name === 'circle' && !(a.r > 0)) return false;
    if (d.node.name === 'ellipse' && !(a.rx > 0 && a.ry > 0)) return false;
    return (hasFill(d) && seen(d.opacity * d.style['fill-opacity'])) || (hasStroke(d) && seen(d.opacity * d.style['stroke-opacity']));
}

// How clearly an element shows on a backdrop: its clearest paint, each
// drawn over that backdrop at its opacity.
const clearestOn = (paints, backdrop) => Math.max(1, ...paints.map((p) => contrastOf(blend(p.colour, p.alpha, backdrop), backdrop)));

// Glyph pixels kept per text for its backdrop: a sample spread over all of
// them, so a huge text holds no more than a small one.
const GLYPH_SAMPLES = 2048;

// Whether two drawings of the canvas differ at pixel `i` by more than
// anti-aliasing noise.
const differs = (a, b, i) => Math.max(Math.abs(a[i * 4] - b[i * 4]), Math.abs(a[i * 4 + 1] - b[i * 4 + 1]), Math.abs(a[i * 4 + 2] - b[i * 4 + 2])) > 8;
const hex = (r, g, b) => `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
// WCAG contrast of two pixels, from a table of linear channel values.
const LINEAR = Float64Array.from({ length: 256 }, (_, v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
const lumAt = (px, i) => 0.2126 * LINEAR[px[i * 4]] + 0.7152 * LINEAR[px[i * 4 + 1]] + 0.0722 * LINEAR[px[i * 4 + 2]];
const contrastAt = (a, b, i) => { const x = lumAt(a, i), y = lumAt(b, i); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
// The contrast a glyph pixel needs with what lies under it to show the
// text there: a glyph pixel of a text that passes CHECK.textContrast keeps
// at least this when half covered by its own edge, a veil leaves it less.
const TEXT_SHOWS = 1.5;

let measuring = null;

/** A text's box as the font measures it, through its transform: [minX, minY, maxX, maxY] in canvas units. */
export function textBoundsOf(d) {
    measuring ??= createCanvas(4, 4).getContext('2d');
    textSetup(measuring, d);
    const m = measuring.measureText(d.node.text);
    const x = d.node.attrs.x ?? 0;
    const y = d.node.attrs.y ?? 0;
    const corners = [
        [x - m.actualBoundingBoxLeft, y - m.actualBoundingBoxAscent], [x + m.actualBoundingBoxRight, y - m.actualBoundingBoxAscent],
        [x + m.actualBoundingBoxRight, y + m.actualBoundingBoxDescent], [x - m.actualBoundingBoxLeft, y + m.actualBoundingBoxDescent],
    ].map(([px, py]) => apply(d.ctm, px, py));
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * The facts check 4 judges, for one picture: per theme the share of the
 * picture painted and each named mark's contrast (the faintest of the
 * elements so named, each by its clearest paint); once, the share drawn
 * outside the frame, the shapes drawn beyond the judged canvas and, per
 * text, its box, whether it leaves the frame, its size on the narrowest
 * card, and the characters the font cannot draw; per theme, each text's
 * contrast with what lies under its glyphs.
 */
export async function pictureFacts(tree, palettes, { widthPx, margin, narrowCardPx, roles, coverage }) {
    const L = layout(tree, widthPx, margin);
    const all = drawables(tree, L.base);
    const texts = all.filter((d) => d.node.name === 'text' && d.node.text);
    const facts = { clippedShare: 0, beyondCanvas: 0, texts: [], themes: {} };

    // Drawn outside the frame: every element as a mask, counted beyond a
    // one-pixel band around the frame (anti-aliasing of an edge that touches it).
    const A = alphaOf(renderTree(tree, null, { widthPx, margin, mask: true, reuse: true }));
    await breathe();
    let outside = 0;
    for (let y = 0; y < L.H; y++) {
        for (let x = 0; x < L.W; x++) {
            if (!A[y * L.W + x]) continue;
            if (x < L.mx - 1 || x > L.mx + L.w || y < L.my - 1 || y > L.my + L.h) outside++;
        }
    }
    facts.clippedShare = outside / (L.w * L.h);
    // A shape past the judged canvas leaves no pixels to count; its outline
    // still says where it went. One that paints nothing is not cut off.
    for (const d of all) {
        if (!paints(d)) continue;
        const b = boundsOf(d);
        if (b && (b[0] < -1 || b[1] < -1 || b[2] > L.W + 1 || b[3] > L.H + 1)) facts.beyondCanvas++;
    }

    for (const d of texts) {
        const vertical = Math.hypot(d.ctm[2], d.ctm[3]);
        const box = textBoundsOf(d);
        facts.texts.push({
            d,
            text: d.node.text,
            box,
            outside: box[0] < L.mx - 1 || box[1] < L.my - 1 || box[2] > L.mx + L.w + 1 || box[3] > L.my + L.h + 1,
            narrowPx: d.style['font-size'] * vertical * (narrowCardPx / widthPx),
            missing: [...new Set([...d.node.text].filter((c) => c !== ' ' && !coverage.has(c.codePointAt(0))))],
        });
    }
    // Glyph pixels per text, once (they do not depend on the theme), read
    // only inside the text's box.
    const glyphs = [];
    for (let t = 0; t < texts.length; t++) {
        const [bx0, by0, bx1, by1] = facts.texts[t].box;
        const x0 = Math.max(0, Math.floor(bx0) - 2);
        const y0 = Math.max(0, Math.floor(by0) - 2);
        const x1 = Math.min(L.W, Math.ceil(bx1) + 2);
        const y1 = Math.min(L.H, Math.ceil(by1) + 2);
        let at = new Int32Array(0);
        if (x1 > x0 && y1 > y0 && Number.isFinite(x0 + y0 + x1 + y1)) {
            const canvas = renderTree(tree, null, { widthPx, margin, mask: true, include: (e) => e.node === texts[t].node, reuse: true });
            const g = canvas.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0).data;
            const w = x1 - x0;
            let n = 0;
            for (let i = 3; i < g.length; i += 4) if (g[i] >= 128) n++;
            const every = Math.max(1, Math.ceil(n / GLYPH_SAMPLES));
            at = new Int32Array(Math.ceil(n / every));
            for (let i = 3, seen = 0, kept = 0; i < g.length; i += 4) {
                if (g[i] < 128) continue;
                if (seen++ % every) continue;
                const k = (i - 3) / 4;
                at[kept++] = (y0 + Math.floor(k / w)) * L.W + x0 + (k % w);
            }
            await breathe();
        }
        glyphs.push(at);
    }

    // The elements each judged name stands for, by the element that carries
    // the name (a named group is one element).
    const elementsNamed = (name) => {
        const groups = new Map();
        for (const d of all) {
            if (d.node.name === 'text') continue;
            const owner = d.owners.find((o) => o.name === name);
            if (!owner) continue;
            if (!groups.has(owner.id)) groups.set(owner.id, []);
            groups.get(owner.id).push(d);
        }
        return [...groups.values()];
    };

    // Each element a judged name stands for (a named group is one) that
    // something drawn after it may cover (its box meets a later painting
    // shape's): its pixels, sampled like a text's glyphs. An element nothing
    // later reaches cannot be covered and is not drawn again. A whole is not
    // covered by its own parts: a part lies on its whole by design.
    const meets = (a, b) => a && b && a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
    const partsOf = (name) => (roles[name].role === 'whole' ? Object.keys(roles).filter((n) => roles[n].wholes.includes(name)) : []);
    const coverable = new Map();
    for (const name of Object.keys(roles)) {
        const parts = partsOf(name);
        const groups = new Map();
        all.forEach((d, i) => {
            if (d.node.name === 'text') return;
            const owner = d.owners.find((o) => o.name === name);
            if (!owner) return;
            if (!groups.has(owner.id)) groups.set(owner.id, []);
            groups.get(owner.id).push(i);
        });
        for (const own of groups.values()) {
            const boxes = own.map((i) => boundsOf(all[i])).filter(Boolean);
            if (!boxes.length) continue;
            const box = boxes.reduce((u, b) => [Math.min(u[0], b[0]), Math.min(u[1], b[1]), Math.max(u[2], b[2]), Math.max(u[3], b[3])]);
            // Anything after the element may cover it, another element of
            // the same name too; only a whole's own parts may not.
            const covers = (d) => !d.names.some((n) => parts.includes(n))
                && (d.node.name === 'text' ? textPaints(d) && meets(textBoundsOf(d), box) : paints(d) && meets(boundsOf(d), box));
            if (!all.slice(own.at(-1) + 1).some(covers)) continue;
            const nodes = new Set(own.map((i) => all[i].node));
            const g = renderTree(tree, null, { widthPx, margin, mask: true, include: (d) => nodes.has(d.node), reuse: true })
                .getContext('2d').getImageData(0, 0, L.W, L.H).data;
            let n = 0;
            for (let i = 3; i < g.length; i += 4) if (g[i] >= 128) n++;
            const every = Math.max(1, Math.ceil(n / GLYPH_SAMPLES));
            const at = [];
            for (let i = 3, k = 0; i < g.length; i += 4) if (g[i] >= 128 && k++ % every === 0) at.push((i - 3) / 4);
            // Too thin to sample: its contrast judges it instead.
            if (at.length) {
                if (!coverable.has(name)) coverable.set(name, []);
                coverable.get(name).push({ nodes, at });
            }
            await breathe();
        }
    }

    for (const [theme, palette] of Object.entries(palettes)) {
        const scene = renderTree(tree, palette, { widthPx, margin, reuse: true }).getContext('2d').getImageData(0, 0, L.W, L.H).data;
        const [br, bg, bb] = channels(palette.bg);
        let painted = 0;
        for (let y = L.my; y < L.my + L.h; y++) {
            for (let x = L.mx; x < L.mx + L.w; x++) {
                const i = (y * L.W + x) * 4;
                if (Math.max(Math.abs(scene[i] - br), Math.abs(scene[i + 1] - bg), Math.abs(scene[i + 2] - bb)) > 8) painted++;
            }
        }
        await breathe();
        const marks = [];
        for (const [name, role] of Object.entries(roles)) {
            const elements = elementsNamed(name).map((ds) => ds.flatMap((d) => paintsOf(d, palette)));
            // A count of none: nothing to judge.
            if (!elements.length && role.counted) continue;
            // The faintest element, each on the faintest of the backdrops.
            const faintest = (backdrops) => (elements.length && backdrops.length
                ? Math.min(...elements.map((paints) => Math.min(...backdrops.map((b) => clearestOn(paints, b))))) : 1);
            const mark = { name, role: role.role, against: 'background', ratio: faintest([palette.bg]) };
            // Covered by what is drawn after it: the scene drawn without the
            // element is the same over most of it (a whole's own parts left
            // out of both).
            const groups = coverable.get(name);
            if (groups && mark.ratio > 1.05) {
                const parts = partsOf(name);
                const isPart = (d) => d.names.some((n) => parts.includes(n));
                const base = parts.length
                    ? renderTree(tree, palette, { widthPx, margin, include: (d) => !isPart(d), reuse: true }).getContext('2d').getImageData(0, 0, L.W, L.H).data
                    : scene;
                if (parts.length) await breathe();
                for (const { nodes, at } of groups) {
                    const without = renderTree(tree, palette, { widthPx, margin, include: (d) => !nodes.has(d.node) && !isPart(d), reuse: true })
                        .getContext('2d').getImageData(0, 0, L.W, L.H).data;
                    const shown = at.reduce((s, i) => s + (differs(base, without, i) ? 1 : 0), 0);
                    await breathe();
                    if (shown * 2 < at.length) { mark.hidden = true; break; }
                }
            }
            // The whole a share is read against may be as quiet as the
            // theme's borders, never quieter.
            if (role.role === 'whole') mark.floor = contrastOf(palette.border, palette.bg);
            marks.push(mark);
            // A part lies on its whole: on the whole's fills, or on its
            // strokes when it has no fill, as they show on the background.
            // A part drawn inside its whole's group is no part of its backdrop.
            for (const whole of role.wholes ?? []) {
                const paints = elementsNamed(whole).flat().filter((d) => !d.names.includes(name)).flatMap((d) => paintsOf(d, palette));
                const under = paints.some((p) => p.fill) ? paints.filter((p) => p.fill) : paints;
                marks.push({ name, role: role.role, against: whole, ratio: faintest(under.map((p) => blend(p.colour, p.alpha, palette.bg))) });
            }
        }
        // What lies under each text: the picture drawn without its texts.
        const under = renderTree(tree, palette, { widthPx, margin, include: (d) => d.node.name !== 'text', reuse: true })
            .getContext('2d').getImageData(0, 0, L.W, L.H).data;
        // A text nobody can see has no contrast at all; one with no glyph
        // pixels on the canvas is judged by the clipping checks instead. One
        // a shape drawn after it covers, or veils, shows against the scene
        // without the texts at under TEXT_SHOWS on most of its glyphs.
        const textHidden = texts.map(() => false);
        const textContrast = texts.map((d, t) => {
            if (d.style.fill === 'none' || !seen(d.opacity * d.style['fill-opacity'])) return 1;
            if (!glyphs[t].length) return null;
            const shown = glyphs[t].reduce((s, i) => s + (contrastAt(scene, under, i) >= TEXT_SHOWS ? 1 : 0), 0);
            if (shown * 2 < glyphs[t].length) textHidden[t] = true;
            const lum = Array.from(glyphs[t], (i) => {
                const r = under[i * 4], g = under[i * 4 + 1], b = under[i * 4 + 2];
                return { r, g, b, l: 0.2126 * r + 0.7152 * g + 0.0722 * b };
            }).sort((p, q) => p.l - q.l);
            const mid = lum[Math.floor(lum.length / 2)];
            const backdrop = hex(mid.r, mid.g, mid.b);
            const ink = blend(resolveColour(d.style.fill, palette), d.opacity * d.style['fill-opacity'], backdrop);
            return contrastOf(ink, backdrop);
        });
        await breathe();
        // Text drawn too close to the colour under it is not hidden; its
        // contrast says so.
        textContrast.forEach((ratio, t) => { if (ratio !== null && ratio < TEXT_SHOWS) textHidden[t] = false; });
        facts.themes[theme] = { paintedShare: painted / (L.w * L.h), marks, textContrast, textHidden };
    }
    return facts;
}
