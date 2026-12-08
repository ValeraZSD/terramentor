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
// theme's text colour (`fg`) where SVG would use black.

import { createCanvas, Path2D } from '@napi-rs/canvas';
import { FONT_FAMILY } from './font.js';
import { apply, multiply, pathString, outlineOf, positionAlong } from './geometry.js';
import { resolveColour, blend, contrastOf, channels } from './palette.js';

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

function paint(ctx, d, palette, mask) {
    ctx.setTransform(...d.ctm);
    if (d.node.name === 'text') {
        if (!d.node.text || d.style.fill === 'none' || !(d.style['font-size'] > 0)) return;
        textSetup(ctx, d);
        ctx.globalAlpha = mask ? 1 : d.opacity * d.style['fill-opacity'];
        ctx.fillStyle = mask ? '#000000' : resolveColour(d.style.fill, palette);
        ctx.fillText(d.node.text, d.node.attrs.x ?? 0, d.node.attrs.y ?? 0);
        return;
    }
    const path = shapePath(d.node);
    if (!path) return;
    if (hasFill(d)) {
        ctx.globalAlpha = mask ? 1 : d.opacity * d.style['fill-opacity'];
        ctx.fillStyle = mask ? '#000000' : resolveColour(d.style.fill, palette);
        ctx.fill(path, d.style['fill-rule']);
    }
    if (hasStroke(d)) {
        const dash = d.style['stroke-dasharray'];
        ctx.globalAlpha = mask ? 1 : d.opacity * d.style['stroke-opacity'];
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

// ---- claims ---------------------------------------------------------------------

/**
 * Measure each claim on the picture. `range` ({ min, max }) turns a share or
 * a position into a value on the item's scale; without it the raw fraction
 * is the value. Returns, per claim, `{ value, raw }` or `{ error }`.
 */
export function measureClaims(tree, claims, { widthPx, margin = 0.25, range = null }) {
    const L = layout(tree, widthPx, margin);
    const all = drawables(tree, L.base);
    const named = (name) => all.filter((d) => d.names.includes(name));
    const masks = new Map();
    const maskOf = (key, include) => {
        if (!masks.has(key)) masks.set(key, alphaOf(renderTree(tree, null, { widthPx, margin, mask: true, include, reuse: true })));
        return masks.get(key);
    };
    const byName = (name) => maskOf(`name:${name}`, (d) => d.names.includes(name));
    const onScale = (f) => (range ? range.min + f * (range.max - range.min) : f);
    const missing = (name) => (named(name).length ? null : { error: `No element is named "${name}" (data-name="${name}").` });
    return claims.map((claim) => {
        if (claim.type === 'share') {
            const gone = missing(claim.part) || missing(claim.whole);
            if (gone) return gone;
            const P = byName(claim.part);
            const W = byName(claim.whole);
            let inter = 0, whole = 0;
            for (let i = 0; i < W.length; i++) { whole += W[i]; inter += Math.min(P[i], W[i]); }
            if (!whole) return { error: `"${claim.whole}" draws nothing, so no share of it can be measured.` };
            const share = inter / whole;
            return { raw: share, value: onScale(share) };
        }
        if (claim.type === 'position') {
            const gone = missing(claim.mark) || missing(claim.scale);
            if (gone) return gone;
            const M = byName(claim.mark);
            let sum = 0, sx = 0, sy = 0;
            for (let i = 0; i < M.length; i++) {
                if (!M[i]) continue;
                sum += M[i];
                sx += M[i] * ((i % L.W) + 0.5);
                sy += M[i] * (Math.floor(i / L.W) + 0.5);
            }
            if (!sum) return { error: `The mark "${claim.mark}" draws nothing.` };
            const scale = named(claim.scale)[0];
            const line = outlineOf(scale.node)[0]?.map(([x, y]) => apply(scale.ctm, x, y));
            if (!line || line.length < 2) return { error: `The scale "${claim.scale}" has no outline to measure along.` };
            const at = positionAlong(line, [sx / sum, sy / sum]);
            if (!at.length) return { error: `The scale "${claim.scale}" has no length.` };
            if (at.distance > 0.25 * Math.max(L.w, L.h)) return { error: `The mark "${claim.mark}" is far from the scale "${claim.scale}".` };
            return { raw: at.fraction, value: onScale(at.fraction) };
        }
        if (claim.type === 'count') {
            const gone = missing(claim.name);
            if (gone) return gone;
            const ids = [...new Set(all.flatMap((d) => d.owners.filter((o) => o.name === claim.name).map((o) => o.id)))];
            const kept = [];
            for (const id of ids) {
                const m = maskOf(`id:${id}`, (d) => d.owners.some((o) => o.id === id));
                let area = 0;
                for (let i = 0; i < m.length; i++) area += m[i] > 0 ? 1 : 0;
                if (!area) continue;
                const same = kept.some((k) => {
                    let both = 0, either = 0;
                    for (let i = 0; i < m.length; i++) {
                        const a = m[i] > 0, b = k[i] > 0;
                        if (a && b) both++;
                        if (a || b) either++;
                    }
                    return either && both / either >= 0.9;
                });
                if (!same) kept.push(m);
            }
            return { raw: kept.length, value: kept.length };
        }
        return { error: `Unknown claim type ${claim.type}.` };
    });
}

// ---- what a learner would see -------------------------------------------------------

function paintsOf(d, palette) {
    const out = [];
    if (d.node.name === 'text') {
        if (d.style.fill !== 'none') out.push(blend(resolveColour(d.style.fill, palette), d.opacity * d.style['fill-opacity'], palette.bg));
        return out;
    }
    if (hasFill(d)) out.push(blend(resolveColour(d.style.fill, palette), d.opacity * d.style['fill-opacity'], palette.bg));
    if (hasStroke(d)) out.push(blend(resolveColour(d.style.stroke, palette), d.opacity * d.style['stroke-opacity'], palette.bg));
    return out;
}

let measuring = null;

/**
 * The facts check 4 judges, for one picture: per theme the share of the
 * picture painted and each named mark's contrast; once, the share drawn
 * outside the frame and, per text, its box, its size on the narrowest card,
 * and the characters the font cannot draw; per theme, each text's contrast
 * with what lies under its glyphs.
 */
export function pictureFacts(tree, palettes, { widthPx, margin, narrowCardPx, roles, coverage }) {
    const L = layout(tree, widthPx, margin);
    const all = drawables(tree, L.base);
    const texts = all.filter((d) => d.node.name === 'text' && d.node.text);
    const facts = { clippedShare: 0, texts: [], themes: {} };

    // Drawn outside the frame: every element as a mask, counted beyond a
    // one-pixel band around the frame (anti-aliasing of an edge that touches it).
    const A = alphaOf(renderTree(tree, null, { widthPx, margin, mask: true, reuse: true }));
    let outside = 0;
    for (let y = 0; y < L.H; y++) {
        for (let x = 0; x < L.W; x++) {
            if (!A[y * L.W + x]) continue;
            if (x < L.mx - 1 || x > L.mx + L.w || y < L.my - 1 || y > L.my + L.h) outside++;
        }
    }
    facts.clippedShare = outside / (L.w * L.h);

    measuring ??= createCanvas(4, 4).getContext('2d');
    const measure = measuring;
    for (const d of texts) {
        textSetup(measure, d);
        const m = measure.measureText(d.node.text);
        const x = d.node.attrs.x ?? 0;
        const y = d.node.attrs.y ?? 0;
        const corners = [
            [x - m.actualBoundingBoxLeft, y - m.actualBoundingBoxAscent], [x + m.actualBoundingBoxRight, y - m.actualBoundingBoxAscent],
            [x + m.actualBoundingBoxRight, y + m.actualBoundingBoxDescent], [x - m.actualBoundingBoxLeft, y + m.actualBoundingBoxDescent],
        ].map(([px, py]) => apply(d.ctm, px, py));
        const xs = corners.map((c) => c[0]);
        const ys = corners.map((c) => c[1]);
        const vertical = Math.hypot(d.ctm[2], d.ctm[3]);
        facts.texts.push({
            d,
            text: d.node.text,
            box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
            narrowPx: d.style['font-size'] * vertical * (narrowCardPx / widthPx),
            missing: [...new Set([...d.node.text].filter((c) => c !== ' ' && !coverage.has(c.codePointAt(0))))],
        });
    }
    // Glyph pixels per text, once: they do not depend on the theme.
    const glyphs = texts.map((d) => {
        const g = alphaOf(renderTree(tree, null, { widthPx, margin, mask: true, include: (e) => e === d, reuse: true }));
        const at = [];
        for (let i = 0; i < g.length; i++) if (g[i] >= 128) at.push(i);
        return at;
    });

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
        const marks = [];
        for (const [name, role] of Object.entries(roles)) {
            const own = all.filter((d) => d.names.includes(name) && d.node.name !== 'text');
            const colours = own.flatMap((d) => paintsOf(d, palette));
            marks.push({ name, role: role.role, against: 'background', ratio: Math.max(1, ...colours.map((c) => contrastOf(c, palette.bg))) });
            if (role.whole) {
                const wholes = all.filter((d) => d.names.includes(role.whole) && d.node.name !== 'text').flatMap((d) => paintsOf(d, palette));
                const best = Math.max(1, ...colours.flatMap((c) => wholes.map((w) => contrastOf(c, w))));
                marks.push({ name, role: role.role, against: role.whole, ratio: best });
            }
        }
        // What lies under each text: the picture drawn without its texts.
        const under = renderTree(tree, palette, { widthPx, margin, include: (d) => d.node.name !== 'text', reuse: true })
            .getContext('2d').getImageData(0, 0, L.W, L.H).data;
        const textContrast = texts.map((d, t) => {
            if (!glyphs[t].length) return null;
            const lum = glyphs[t].map((i) => {
                const r = under[i * 4], g = under[i * 4 + 1], b = under[i * 4 + 2];
                return { r, g, b, l: 0.2126 * r + 0.7152 * g + 0.0722 * b };
            }).sort((p, q) => p.l - q.l);
            const mid = lum[Math.floor(lum.length / 2)];
            const backdrop = `#${[mid.r, mid.g, mid.b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
            const ink = blend(resolveColour(d.style.fill, palette), d.opacity * d.style['fill-opacity'], backdrop);
            return contrastOf(ink, backdrop);
        });
        facts.themes[theme] = { paintedShare: painted / (L.w * L.h), marks, textContrast };
    }
    return facts;
}
