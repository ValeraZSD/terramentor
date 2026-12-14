/**
 * Where a drawn animation's words collide with its lines, read without a
 * browser.
 *
 * A specialist drawing can be correct and still hard to read: a label the
 * normal runs through, a guide line that ends inside the caption, two labels
 * stacked on each other. Nothing throws, the repair loop never hears of it,
 * and a reader sees a careless picture. The drawing prompt already says "a
 * label sits beside what it names"; drawings that break it still arrive, so it
 * is measured here, after the drawing, and sent back for one fix pass
 * (server/visualAuthor.js).
 *
 * There is no layout engine on the server, so the geometry is estimated, and
 * every estimate leans towards NOT reporting:
 *  - a label's box is its text at about 0.55 em a character (narrow and wide
 *    letters weighed apart), from the cap height to the baseline, plus the
 *    descent when a letter has one;
 *  - labels count only where they stand still: a label inside a group that
 *    animateTransform or animateMotion moves is skipped;
 *  - a stroke that animateTransform turns, slides or scales, or whose own
 *    ends or size animate, is followed over the loop, and counts only where it
 *    RESTS on a label for at least a sixteenth of it (a line that sweeps or a
 *    ball that falls past on its way is not a fault); one on an animateMotion route, a path
 *    whose `d` morphs, or a transform it cannot read is skipped;
 *  - a label and a stroke collide only while BOTH are visible: opacity,
 *    visibility and display animations (and `set`) are sampled over the loop;
 *  - a stroke under a clip-path counts only inside the clip's rectangle; a
 *    clip that is not one plain rectangle leaves the stroke out;
 *  - fills are never strokes, so a tinted region under a label is fine;
 *  - a label under a rotation, skew or a size it cannot read is skipped.
 *
 * Returns plain sentences, ready to go to the model as the error of a fix pass.
 */

const SAMPLES = 64;
/** Units a stroke must keep from a label's estimated box. */
const CLEARANCE = 1;
/** Fainter than this, a stroke or a label is not drawn at that moment. */
const VISIBLE = 0.1;

// ---- parse: the specs are one flat, well-formed XML element -----------------

function parse(src) {
    const root = { name: '#root', attrs: {}, children: [], parent: null, text: '' };
    let cur = root;
    const tok = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;
    const attr = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m;
    while ((m = tok.exec(src))) {
        if (m[1] !== undefined) { cur.text += m[1]; continue; }
        if (m[6] !== undefined) { cur.text += decode(m[6]); continue; }
        if (!m[3]) continue;
        if (m[2]) { if (cur.parent) cur = cur.parent; continue; }
        const attrs = {};
        let a;
        attr.lastIndex = 0;
        while ((a = attr.exec(m[4]))) attrs[a[1]] = decode(a[2] ?? a[3]);
        const node = { name: m[3], attrs, children: [], parent: cur, text: '' };
        cur.children.push(node);
        if (!m[5]) cur = node;
    }
    return root.children.find(n => n.name === 'svg') || null;
}

function decode(s) {
    return String(s)
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

/** Every node under `root`, in document order (iterative: nesting can be deep). */
function flat(root) {
    const out = [];
    const stack = [root];
    while (stack.length) {
        const n = stack.pop();
        out.push(n);
        for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
    }
    return out;
}
const num = (s, d = NaN) => { const v = parseFloat(s); return Number.isFinite(v) ? v : d; };
const finite = (p) => Number.isFinite(p[0]) && Number.isFinite(p[1]);
/** Past this many elements a drawing is not judged: real scenes hold a few hundred. */
const MAX_NODES = 5000;

// ---- style: attributes, inline style and simple class rules -----------------

const INHERITED = new Set(['font-size', 'font-family', 'font-weight', 'text-anchor', 'dominant-baseline', 'stroke', 'stroke-width', 'visibility', 'fill', 'fill-opacity']);

function classRules(svg) {
    const rules = new Map();
    for (const style of flat(svg).filter(n => n.name === 'style')) {
        const css = style.text.replace(/\/\*[\s\S]*?\*\//g, '');
        for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
            const decls = declarations(m[2]);
            for (const sel of m[1].split(',')) {
                // `.name` / `text.name` are keyed ".name"; a bare type (`text`) by itself.
                const cls = /^\s*(?:[a-z]+)?\.([\w-]+)\s*$/i.exec(sel);
                const type = /^\s*([a-z][\w-]*)\s*$/i.exec(sel);
                const key = cls ? `.${cls[1]}` : type ? type[1] : null;
                if (!key) continue;
                rules.set(key, { ...(rules.get(key) || {}), ...decls });
            }
        }
    }
    return rules;
}

function declarations(text) {
    const out = {};
    for (const d of String(text || '').split(';')) {
        const i = d.indexOf(':');
        if (i > 0) out[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim();
    }
    return out;
}

/**
 * The element's own declared properties, in CSS's order: presentation
 * attributes lose to any style rule (type, then class), and inline style wins.
 */
function ownProps(node, rules) {
    const out = {};
    for (const [k, v] of Object.entries(node.attrs)) if (k !== 'style' && k !== 'class') out[k] = v;
    Object.assign(out, rules.get(node.name) || {});
    for (const c of String(node.attrs.class || '').split(/\s+/).filter(Boolean)) Object.assign(out, rules.get(`.${c}`) || {});
    Object.assign(out, declarations(node.attrs.style));
    if (out.font) {
        const size = /([\d.]+)(px)?\s+[^\d]/.exec(out.font);
        if (size && out['font-size'] === undefined) out['font-size'] = size[1];
        if (/\bbold\b|\b[6-9]00\b/.test(out.font) && out['font-weight'] === undefined) out['font-weight'] = 'bold';
    }
    return out;
}

function inherited(node, rules, prop) {
    for (let n = node; n && n.name !== '#root'; n = n.parent) {
        const v = ownProps(n, rules)[prop];
        if (v !== undefined && v !== 'inherit') return v;
        if (!INHERITED.has(prop)) return undefined;
    }
    return undefined;
}

// ---- transforms: static affine matrices; anything animated is "moving" ------

const IDENTITY = [1, 0, 0, 1, 0, 0];
const mul = (a, b) => [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

function parseTransform(text) {
    let m = IDENTITY;
    for (const t of String(text || '').matchAll(/(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g)) {
        // parseFloat, so a CSS transform's "20px" or "30deg" reads as its number.
        const a = t[2].split(/[\s,]+/).filter(Boolean).map(parseFloat);
        let k = IDENTITY;
        if (t[1] === 'matrix' && a.length === 6) k = a;
        else if (t[1] === 'translate') k = [1, 0, 0, 1, a[0] || 0, a[1] || 0];
        else if (t[1] === 'scale') k = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0];
        else if (t[1] === 'rotate') {
            const r = (a[0] || 0) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
            const [cx, cy] = [a[1] || 0, a[2] || 0];
            k = mul(mul([1, 0, 0, 1, cx, cy], [c, s, -s, c, 0, 0]), [1, 0, 0, 1, -cx, -cy]);
        } else if (t[1] === 'skewX') k = [1, 0, Math.tan((a[0] || 0) * Math.PI / 180), 1, 0, 0];
        else if (t[1] === 'skewY') k = [1, Math.tan((a[0] || 0) * Math.PI / 180), 0, 1, 0, 0];
        m = mul(m, k);
    }
    return m;
}

const MOVERS = new Set(['animateTransform', 'animateMotion']);
const HIDDEN_CONTAINERS = new Set(['defs', 'marker', 'clipPath', 'mask', 'pattern', 'symbol', 'linearGradient', 'radialGradient', 'filter', 'style', 'title', 'desc', 'metadata']);

/** null when the node moves or is never painted; else its static matrix. */
function staticMatrix(node, rules) {
    const chain = [];
    for (let n = node; n && n.name !== '#root'; n = n.parent) chain.unshift(n);
    let m = IDENTITY;
    for (const n of chain) {
        if (HIDDEN_CONTAINERS.has(n.name)) return null;
        if (n.children.some(c => MOVERS.has(c.name))) return null;
        if (n.children.some(c => c.name === 'animate' && /^(x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|width|height|d|points|transform)$/.test(c.attrs.attributeName || ''))) return null;
        const t = ownProps(n, rules).transform;
        if (t) m = mul(m, parseTransform(t));
    }
    return m;
}

/** Attributes a stroke's own <animate> may move and still be followed. */
const GEOMETRY = /^(x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|width|height)$/;

/**
 * A moving stroke's matrix at time t, with animateTransform applied (one per
 * element, replacing or added to its transform), or null when it cannot be
 * followed: an animateMotion route, an animated `transform` attribute or path,
 * a moving ancestor's geometry, or a transform value it cannot read.
 */
function matrixAt(node, rules, t) {
    const chain = [];
    for (let n = node; n && n.name !== '#root'; n = n.parent) chain.unshift(n);
    let m = IDENTITY;
    for (const n of chain) {
        if (HIDDEN_CONTAINERS.has(n.name)) return null;
        if (n.children.some(c => c.name === 'animateMotion')) return null;
        for (const c of n.children) {
            if (c.name !== 'animate' && c.name !== 'set') continue;
            const what = c.attrs.attributeName || '';
            if (what === 'transform' || what === 'd' || what === 'points') return null;
            if (GEOMETRY.test(what) && n !== node) return null;
        }
        const turns = n.children.filter(c => c.name === 'animateTransform');
        if (turns.length > 1) return null;
        const own = ownProps(n, rules).transform;
        let k = own ? parseTransform(own) : IDENTITY;
        if (turns.length) {
            const a = turns[0];
            if (a.attrs.values === undefined && a.attrs.to === undefined) return null;
            const v = animatedValue(a, t);
            if (v !== undefined) {
                const type = /^(translate|scale|rotate|skewX|skewY)$/.test(a.attrs.type || '') ? a.attrs.type : a.attrs.type ? null : 'translate';
                if (!type || !numbers(v).every(Number.isFinite)) return null;
                const moved = parseTransform(`${type}(${v})`);
                k = a.attrs.additive === 'sum' ? mul(k, moved) : moved;
            }
        }
        m = mul(m, k);
    }
    return m;
}

// ---- the clock: when is a node visible? -------------------------------------

function seconds(s) {
    const m = /^\s*(-?[\d.]+)\s*(ms|s|min|h)?\s*$/.exec(String(s ?? ''));
    if (!m) return NaN;
    const v = parseFloat(m[1]);
    return m[2] === 'ms' ? v / 1000 : m[2] === 'min' ? v * 60 : m[2] === 'h' ? v * 3600 : v;
}

function loopSeconds(svg) {
    let longest = 0;
    for (const a of flat(svg)) {
        if (!/^(animate|animateTransform|animateMotion|set)$/.test(a.name)) continue;
        const d = seconds(a.attrs.dur);
        const b = seconds(a.attrs.begin ?? '0');
        if (Number.isFinite(d) && d > 0) longest = Math.max(longest, d + (Number.isFinite(b) && b > 0 ? b : 0));
    }
    return longest || 1;
}

/** The value an <animate>/<set> gives its attribute at time t, or undefined when it is not running. */
function animatedValue(a, t) {
    const begin = String(a.attrs.begin ?? '0').split(';').map(seconds).find(Number.isFinite);
    if (begin === undefined || t < begin) return undefined;
    if (a.name === 'set') {
        const d = seconds(a.attrs.dur);
        if (Number.isFinite(d) && t >= begin + d && a.attrs.fill !== 'freeze') return undefined;
        return a.attrs.to;
    }
    const dur = seconds(a.attrs.dur);
    if (!Number.isFinite(dur) || dur <= 0) return undefined;
    const reps = a.attrs.repeatCount === 'indefinite' ? Infinity : num(a.attrs.repeatCount, 1);
    let local = t - begin;
    if (local >= dur * reps) {
        if (a.attrs.fill !== 'freeze') return undefined;
        local = dur;
    } else local %= dur;
    const values = a.attrs.values !== undefined
        ? a.attrs.values.split(';').map(s => s.trim())
        : [a.attrs.from, a.attrs.to].filter(v => v !== undefined);
    if (!values.length) return undefined;
    if (values.length === 1) return values[0];
    const p = Math.min(1, local / dur);
    const times = a.attrs.keyTimes ? a.attrs.keyTimes.split(';').map(Number) : null;
    const discrete = a.attrs.calcMode === 'discrete' || !values.every(v => Number.isFinite(parseFloat(v)));
    if (discrete) {
        const n = values.length;
        let i = times && times.length === n ? times.findLastIndex(k => p >= k) : Math.min(n - 1, Math.floor(p * n));
        if (i < 0) i = 0;
        return values[i];
    }
    const kt = times && times.length === values.length ? times : values.map((_, i) => i / (values.length - 1));
    let i = kt.findLastIndex(k => p >= k);
    if (i < 0) i = 0;
    if (i >= values.length - 1) return values[values.length - 1];
    const span = kt[i + 1] - kt[i];
    const f = span > 0 ? (p - kt[i]) / span : 1;
    // A transform's value is a list ("30 170 244"): each number in step.
    const [from, to] = [numbers(values[i]), numbers(values[i + 1])];
    if (from.length !== to.length) return values[i];
    return from.map((v, k) => v + (to[k] - v) * f).join(' ');
}

const numbers = (s) => String(s).split(/[\s,]+/).filter(Boolean).map(parseFloat);

const VISIBILITY_ATTRS = new Set(['opacity', 'visibility', 'display']);

/** Opacity of a node at time t, folding in every ancestor; 0 when hidden. */
function opacityAt(node, rules, t, paint) {
    let o = 1;
    for (let n = node; n && n.name !== '#root'; n = n.parent) {
        const own = ownProps(n, rules);
        const state = { opacity: own.opacity, visibility: own.visibility, display: own.display, paint: own[`${paint}-opacity`] };
        for (const a of n.children) {
            if (a.name !== 'animate' && a.name !== 'set') continue;
            const name = a.attrs.attributeName;
            if (!VISIBILITY_ATTRS.has(name) && name !== `${paint}-opacity`) continue;
            const v = animatedValue(a, t);
            if (v === undefined) continue;
            if (name === `${paint}-opacity`) state.paint = v; else state[name] = v;
        }
        if (state.display === 'none' || state.visibility === 'hidden') return 0;
        o *= num(state.opacity, 1);
        if (n === node) o *= num(state.paint, 1);
    }
    return o;
}

// ---- labels: estimated boxes ------------------------------------------------

const NARROW = new Set("ijlrtfI.,:;'!|()[]{} /\\-");
const WIDE = new Set('MWmw@%');
function textWidth(text, size, bold) {
    let w = 0;
    for (const ch of text) {
        if (NARROW.has(ch)) w += 0.3;
        else if (WIDE.has(ch)) w += 0.85;
        else if (/[A-Z]/.test(ch)) w += 0.66;
        else if (/[0-9]/.test(ch)) w += 0.556;
        else if (ch === '°') w += 0.4;
        else if (ch.codePointAt(0) >= 0x300 && ch.codePointAt(0) <= 0x36f) w += 0;
        else w += 0.53;
    }
    return w * size * (bold ? 1.06 : 1);
}

const textOf = (n) => (n.text + n.children.filter(c => c.name === 'tspan' || c.name === 'textPath').map(textOf).join('')).replace(/\s+/g, ' ').trim();

function labelsOf(svg, rules) {
    const out = [];
    for (const node of flat(svg).filter(n => n.name === 'text')) {
        if (node.children.some(c => c.name === 'textPath')) continue;
        const m = staticMatrix(node, rules);
        if (!m) continue;
        // Only translations and uniform scales keep a box a box.
        if (Math.abs(m[1]) > 1e-6 || Math.abs(m[2]) > 1e-6 || Math.abs(m[0] - m[3]) > 1e-6 || m[0] <= 0) continue;
        const size = fontSize(node, rules);
        if (!(size > 0)) continue;
        const bold = /bold|[6-9]00/.test(String(inherited(node, rules, 'font-weight') || ''));
        const anchor = String(inherited(node, rules, 'text-anchor') || 'start');
        const baseline = String(inherited(node, rules, 'dominant-baseline') || '');
        // A tspan that sets its own x or y starts a line of its own; one that
        // only shifts by dy (a subscript, a superscript) stays on its line and
        // stretches that line's box up or down.
        const lines = [];
        const y0 = num(node.attrs.y, 0) + dyUnits(node.attrs.dy, size);
        let cur = { x: num(node.attrs.x, 0), y: y0, text: node.text.replace(/\s+/g, ' ').trim(), up: 0, down: 0 };
        let shift = 0;
        for (const c of node.children.filter(k => k.name === 'tspan')) {
            if (c.attrs.x !== undefined || c.attrs.y !== undefined) {
                if (cur.text) lines.push(cur);
                const y = num(c.attrs.y, cur.y + shift) + dyUnits(c.attrs.dy, size);
                cur = { x: num(c.attrs.x, cur.x), y, text: textOf(c), up: 0, down: 0 };
                shift = 0;
            } else {
                shift += dyUnits(c.attrs.dy, size);
                cur.up = Math.max(cur.up, -shift);
                cur.down = Math.max(cur.down, shift);
                cur.text = `${cur.text}${textOf(c)}`;
            }
        }
        if (cur.text) lines.push(cur);
        for (const line of lines) {
            const w = textWidth(line.text, size, bold);
            let x0 = line.x;
            if (anchor === 'middle') x0 -= w / 2;
            else if (anchor === 'end') x0 -= w;
            let top = line.y - 0.72 * size - line.up;
            let bottom = line.y + (/[gjpqy,;()[\]{}|]/.test(line.text) ? 0.2 : 0.02) * size + line.down;
            if (/middle|central/.test(baseline)) { top += 0.36 * size; bottom += 0.36 * size; }
            else if (/hanging|text-before-edge/.test(baseline)) { top += 0.72 * size; bottom += 0.72 * size; }
            const a = apply(m, x0, top);
            const b = apply(m, x0 + w, bottom);
            if (!finite(a) || !finite(b)) continue;
            out.push({ node, text: line.text, box: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])] });
        }
    }
    return out;
}

/**
 * A text's font size in frame units: a bare number or px as written, em and %
 * of the parent's size, pt and rem converted; NaN for a unit it cannot read
 * (vw, a keyword), so the label is skipped rather than guessed.
 */
function fontSize(node, rules) {
    const chain = [];
    for (let n = node; n && n.name !== '#root'; n = n.parent) {
        const v = ownProps(n, rules)['font-size'];
        if (v !== undefined && v !== 'inherit') chain.push(String(v).trim());
    }
    let size = 16;
    for (const v of chain.reverse()) {
        const m = /^(-?[\d.]+)\s*(px|em|%|pt|rem)?$/i.exec(v);
        if (!m) return NaN;
        const n = parseFloat(m[1]);
        const unit = (m[2] || '').toLowerCase();
        size = unit === 'em' ? n * size : unit === '%' ? n / 100 * size : unit === 'pt' ? n * 4 / 3 : unit === 'rem' ? n * 16 : n;
    }
    return size;
}

function dyUnits(dy, size) {
    if (dy === undefined) return 0;
    const m = /^\s*(-?[\d.]+)\s*(em)?/.exec(String(dy).split(/[\s,]+/)[0]);
    if (!m) return 0;
    return parseFloat(m[1]) * (m[2] ? size : 1);
}

// ---- strokes: polylines in the frame's units --------------------------------

function strokesOf(svg, rules, times) {
    const out = [];
    const byId = new Map(flat(svg).filter(n => n.attrs.id).map(n => [n.attrs.id, n]));
    for (const node of flat(svg)) {
        if (!/^(line|polyline|polygon|path|rect|circle|ellipse)$/.test(node.name)) continue;
        const stroke = inherited(node, rules, 'stroke');
        if (!stroke || stroke === 'none' || stroke === 'transparent') continue;
        if (!(num(inherited(node, rules, 'stroke-width'), 1) > 0)) continue;
        const dashed = !!inherited(node, rules, 'stroke-dasharray') && inherited(node, rules, 'stroke-dasharray') !== 'none';
        // A path with curves or arcs is sampled, so its points are not corners.
        const curved = node.name === 'path' && /[QqTtCcSsAa]/.test(String(node.attrs.d || ''));
        const clip = clipBox(node, rules, byId);
        if (clip === SKIP) continue;
        const m = staticMatrix(node, rules);
        if (m) {
            for (const pts of placed(localParts(node, node.attrs), m)) out.push({ node, dashed, curved, clip, pts });
            continue;
        }
        // A moving stroke: where it is at each sample of the loop.
        const moves = node.children.filter(c => c.name === 'animate' && GEOMETRY.test(c.attrs.attributeName || ''));
        const frames = [];
        for (const t of times) {
            const mt = matrixAt(node, rules, t);
            if (!mt) break;
            const attrs = { ...node.attrs };
            for (const a of moves) {
                const v = animatedValue(a, t);
                if (v !== undefined) attrs[a.attrs.attributeName] = v;
            }
            frames.push(placed(localParts(node, attrs), mt));
        }
        if (frames.length === times.length && frames.some(f => f.length)) out.push({ node, dashed, curved, clip, moving: true, frames });
    }
    return out;
}

const SKIP = Symbol('skip');

/**
 * The box a stroke's clip paths leave visible, in frame units: null when
 * nothing clips it, SKIP when a clip is not one plain rectangle on a still,
 * unrotated group (a circle, a path, bounding-box units), so the stroke is
 * left out rather than guessed.
 */
function clipBox(node, rules, byId) {
    let box = null;
    for (let n = node; n && n.name !== '#root'; n = n.parent) {
        const ref = ownProps(n, rules)['clip-path'];
        if (ref === undefined || ref === 'none') continue;
        const id = /^\s*url\(\s*['"]?#([^'")\s]+)['"]?\s*\)\s*$/.exec(String(ref))?.[1];
        const el = id && byId.get(id);
        if (!el || el.name !== 'clipPath' || el.attrs.clipPathUnits === 'objectBoundingBox' || el.attrs.transform) return SKIP;
        const kids = el.children.filter(c => !/^(title|desc)$/.test(c.name));
        if (kids.length !== 1 || kids[0].name !== 'rect' || kids[0].attrs.transform) return SKIP;
        // The clip sits in the units of the element that names it, its own transform included.
        const m = staticMatrix(n, rules);
        if (!m || Math.abs(m[1]) > 1e-6 || Math.abs(m[2]) > 1e-6) return SKIP;
        const a = kids[0].attrs;
        const p = apply(m, num(a.x, 0), num(a.y, 0));
        const q = apply(m, num(a.x, 0) + num(a.width, 0), num(a.y, 0) + num(a.height, 0));
        if (!finite(p) || !finite(q)) return SKIP;
        const here = [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])];
        box = box ? [Math.max(box[0], here[0]), Math.max(box[1], here[1]), Math.min(box[2], here[2]), Math.min(box[3], here[3])] : here;
    }
    return box;
}

/** An element's outline as polylines in its own units. */
function localParts(node, a) {
    if (node.name === 'line') return [[[num(a.x1, 0), num(a.y1, 0)], [num(a.x2, 0), num(a.y2, 0)]]];
    if (node.name === 'polyline' || node.name === 'polygon') {
        const v = String(a.points || '').trim().split(/[\s,]+/).map(Number);
        const pts = [];
        for (let i = 0; i + 1 < v.length; i += 2) pts.push([v[i], v[i + 1]]);
        if (node.name === 'polygon' && pts.length) pts.push(pts[0]);
        return [pts];
    }
    if (node.name === 'rect') {
        const [x, y, w, h] = [num(a.x, 0), num(a.y, 0), num(a.width, 0), num(a.height, 0)];
        return w > 0 && h > 0 ? [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]] : [];
    }
    if (node.name === 'circle' || node.name === 'ellipse') {
        const rx = num(node.name === 'circle' ? a.r : a.rx, 0), ry = num(node.name === 'circle' ? a.r : a.ry, 0);
        if (!(rx > 0 && ry > 0)) return [];
        const [cx, cy] = [num(a.cx, 0), num(a.cy, 0)];
        return [Array.from({ length: 49 }, (_, k) => [cx + rx * Math.cos(k * Math.PI / 24), cy + ry * Math.sin(k * Math.PI / 24)])];
    }
    return pathPolylines(a.d || '');
}

/**
 * Polylines through matrix m. A point that is not a number (a malformed list,
 * an unreadable transform) breaks the line there instead of joining across it.
 */
function placed(parts, m) {
    const out = [];
    for (const pts of parts) {
        let run = [];
        for (const p of pts.map(([x, y]) => apply(m, x, y))) {
            if (finite(p)) { run.push(p); continue; }
            if (run.length > 1) out.push(run);
            run = [];
        }
        if (run.length > 1) out.push(run);
    }
    return out;
}

/** A path's `d` as polylines (curves and arcs sampled). */
function pathPolylines(d) {
    const tokens = String(d).match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) || [];
    const out = [];
    let pts = [];
    let i = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0, lastCtrl = null;
    const next = () => Number(tokens[i++]);
    // An arc's two flags may be written run together with what follows
    // ("a50 50 0 01100 0" is flags 0 and 1, then 100 0).
    const flag = () => {
        const t = tokens[i];
        if (typeof t === 'string' && t.length > 1 && /^[01]/.test(t)) { tokens[i] = t.slice(1); return Number(t[0]); }
        i++;
        return Number(t);
    };
    const push = (px, py) => { pts.push([px, py]); x = px; y = py; };
    const flush = () => { if (pts.length > 1) out.push(pts); pts = []; };
    while (i < tokens.length) {
        const at = i;
        if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++];
        else if (!cmd) { i++; continue; }
        const rel = cmd === cmd.toLowerCase();
        const C = cmd.toUpperCase();
        const ox = rel ? x : 0, oy = rel ? y : 0;
        if (C === 'M') {
            flush();
            const px = next() + ox, py = next() + oy;
            push(px, py); sx = px; sy = py;
            cmd = rel ? 'l' : 'L';
            lastCtrl = null;
        } else if (C === 'L') { push(next() + ox, next() + oy); lastCtrl = null; }
        else if (C === 'H') { push(next() + ox, y); lastCtrl = null; }
        else if (C === 'V') { push(x, next() + oy); lastCtrl = null; }
        // Z takes no numbers: one after it is skipped (by the `!cmd` branch),
        // never read again as another Z.
        else if (C === 'Z') { push(sx, sy); flush(); pts = [[sx, sy]]; lastCtrl = null; cmd = ''; }
        else if (C === 'Q' || C === 'T') {
            let cx, cy;
            if (C === 'Q') { cx = next() + ox; cy = next() + oy; }
            else { cx = lastCtrl ? 2 * x - lastCtrl[0] : x; cy = lastCtrl ? 2 * y - lastCtrl[1] : y; }
            const ex = next() + ox, ey = next() + oy;
            const x0 = x, y0 = y;
            for (let k = 1; k <= 12; k++) {
                const t = k / 12, u = 1 - t;
                push(u * u * x0 + 2 * u * t * cx + t * t * ex, u * u * y0 + 2 * u * t * cy + t * t * ey);
            }
            lastCtrl = [cx, cy];
        } else if (C === 'C' || C === 'S') {
            let c1x, c1y;
            if (C === 'C') { c1x = next() + ox; c1y = next() + oy; }
            else { c1x = lastCtrl ? 2 * x - lastCtrl[0] : x; c1y = lastCtrl ? 2 * y - lastCtrl[1] : y; }
            const c2x = next() + ox, c2y = next() + oy, ex = next() + ox, ey = next() + oy;
            const x0 = x, y0 = y;
            for (let k = 1; k <= 16; k++) {
                const t = k / 16, u = 1 - t;
                push(u * u * u * x0 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * ex,
                    u * u * u * y0 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * ey);
            }
            lastCtrl = [c2x, c2y];
        } else if (C === 'A') {
            const rx = Math.abs(next()), ry = Math.abs(next()), rot = next(), large = flag(), sweep = flag();
            const ex = next() + ox, ey = next() + oy;
            for (const p of arcPoints(x, y, rx, ry, rot, large, sweep, ex, ey)) push(p[0], p[1]);
            lastCtrl = null;
        } else { i++; }
        // Every pass reads at least one token, so no input can loop forever.
        if (i === at) i++;
    }
    flush();
    return out;
}

/** SVG arc to points (endpoint to centre parameterisation, SVG 1.1 F.6.5). */
function arcPoints(x1, y1, rx, ry, rotDeg, large, sweep, x2, y2) {
    if (!(rx > 0 && ry > 0) || (x1 === x2 && y1 === y2)) return [[x2, y2]];
    const phi = rotDeg * Math.PI / 180, cp = Math.cos(phi), sp = Math.sin(phi);
    const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
    const x1p = cp * dx + sp * dy, y1p = -sp * dx + cp * dy;
    const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
    const sign = large === sweep ? -1 : 1;
    const num_ = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    const co = sign * Math.sqrt(Math.max(0, num_ / (rx * rx * y1p * y1p + ry * ry * x1p * x1p)));
    const cxp = co * rx * y1p / ry, cyp = -co * ry * x1p / rx;
    const cx = cp * cxp - sp * cyp + (x1 + x2) / 2, cy = sp * cxp + cp * cyp + (y1 + y2) / 2;
    const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    else if (sweep && dt < 0) dt += 2 * Math.PI;
    const n = Math.max(4, Math.ceil(Math.abs(dt) / (Math.PI / 24)));
    const pts = [];
    for (let k = 1; k <= n; k++) {
        const t = t1 + dt * k / n;
        pts.push([cx + rx * Math.cos(t) * cp - ry * Math.sin(t) * sp, cy + rx * Math.cos(t) * sp + ry * Math.sin(t) * cp]);
    }
    return pts;
}

// ---- geometry -----------------------------------------------------------------

/** Does segment (p, q) touch the box [x0, y0, x1, y1]? Liang-Barsky clipping. */
function segmentHitsBox(p, q, b) {
    // NaN fails every comparison below, which would read as a hit.
    if (!finite(p) || !finite(q) || !b.every(Number.isFinite)) return false;
    let t0 = 0, t1 = 1;
    const dx = q[0] - p[0], dy = q[1] - p[1];
    const edges = [[-dx, p[0] - b[0]], [dx, b[2] - p[0]], [-dy, p[1] - b[1]], [dy, b[3] - p[1]]];
    for (const [pe, qe] of edges) {
        if (pe === 0) { if (qe < 0) return false; continue; }
        const r = qe / pe;
        if (pe < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
        else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
    return true;
}

const overlap = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const grow = (b, d) => [b[0] - d, b[1] - d, b[2] + d, b[3] + d];
const r = (v) => Math.round(v);

/**
 * The stroke in words, at the piece `k` (pts[k] to pts[k + 1]) that touched
 * the label: a bent line names its touching segment, a curve the point it
 * passes there, so the drawer moves the label away from where the contact is.
 */
function describeStroke(s, k = 0) {
    const [p, q] = [s.pts[0], s.pts[s.pts.length - 1]];
    const closed = Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.5;
    if (s.node.name === 'rect' || closed) {
        const xs = s.pts.map(v => v[0]), ys = s.pts.map(v => v[1]);
        const what = s.node.name === 'rect' ? 'the edge of a box' : /circle|ellipse/.test(s.node.name) ? 'the outline of a circle' : 'the outline of a shape';
        return `${what} spanning x ${r(Math.min(...xs))}-${r(Math.max(...xs))}, y ${r(Math.min(...ys))}-${r(Math.max(...ys))}`;
    }
    const dashed = s.dashed ? 'a dashed' : 'a';
    if (s.curved) {
        const [a, b] = [s.pts[k], s.pts[k + 1] || s.pts[k]];
        return `${dashed} curve where it passes (${r((a[0] + b[0]) / 2)}, ${r((a[1] + b[1]) / 2)})`;
    }
    if (s.pts.length > 2) {
        const [a, b] = [s.pts[k], s.pts[k + 1]];
        return `${dashed} line's piece from (${r(a[0])}, ${r(a[1])}) to (${r(b[0])}, ${r(b[1])})`;
    }
    return `${dashed} line from (${r(p[0])}, ${r(p[1])}) to (${r(q[0])}, ${r(q[1])})`;
}

function span(times, hits, loop) {
    const on = times.filter((_, i) => hits[i]);
    if (on.length === times.length) return 'the whole time';
    const step = loop / SAMPLES;
    return `from about ${on[0].toFixed(1)} s to ${(on[on.length - 1] + step).toFixed(1)} s`;
}

/**
 * Collisions in an animated SVG's source: `[{ kind, label, other, when, message }]`.
 * An empty list when nothing collides or the source cannot be read.
 */
export function layoutProblems(source) {
    // A drawing it cannot read is a drawing with no problems it can name: the
    // check must never cost the learner a drawing that renders.
    try { return problemsIn(source); } catch { return []; }
}

/**
 * A moving stroke counts only when it RESTS on a label for this many samples
 * (a sixteenth of the loop): a ball falling past a label, a wave ring growing
 * through it or a ray sweeping over it is motion, not a careless layout.
 */
const MOVING_HITS = SAMPLES / 16;

/** For each sample, whether a moving stroke is where it was one sample before (half a unit). */
function stillness(frames) {
    const same = (a, b) => a.length === b.length && a.every((run, j) => run.length === b[j].length
        && run.every((p, k) => Math.abs(p[0] - b[j][k][0]) <= 0.5 && Math.abs(p[1] - b[j][k][1]) <= 0.5));
    return frames.map((f, i) => i > 0 && same(f, frames[i - 1]));
}

/**
 * The first piece of any polyline that touches the box: `{ pts, k }`, or null.
 * With a clip box, only the part of the line inside it is drawn: the line
 * touches the label where it meets the box and the clip together.
 */
function touchIn(runs, box, clip = null) {
    if (clip) {
        box = [Math.max(box[0], clip[0]), Math.max(box[1], clip[1]), Math.min(box[2], clip[2]), Math.min(box[3], clip[3])];
        if (!(box[0] <= box[2] && box[1] <= box[3])) return null;
    }
    for (const pts of runs) {
        for (let k = 0; k + 1 < pts.length; k++) if (segmentHitsBox(pts[k], pts[k + 1], box)) return { pts, k };
    }
    return null;
}

/** At least this opaque, a filled shape hides what is painted under it. */
const SOLID = 0.9;

/**
 * Static filled boxes, discs and ovals, each with `holds(box)`: whether the
 * box lies wholly inside it. Only translations and uniform scales, like labels.
 */
function coversOf(svg, rules) {
    const out = [];
    for (const node of flat(svg)) {
        if (!/^(rect|circle|ellipse)$/.test(node.name)) continue;
        // SVG fills black when nothing says otherwise.
        const fill = String(inherited(node, rules, 'fill') ?? '#000').trim();
        if (fill === 'none' || fill === 'transparent') continue;
        if (num(inherited(node, rules, 'fill-opacity'), 1) < SOLID) continue;
        const m = staticMatrix(node, rules);
        if (!m || Math.abs(m[1]) > 1e-6 || Math.abs(m[2]) > 1e-6 || Math.abs(m[0] - m[3]) > 1e-6 || m[0] <= 0) continue;
        const a = node.attrs;
        if (node.name === 'rect') {
            const p = apply(m, num(a.x, 0), num(a.y, 0));
            const q = apply(m, num(a.x, 0) + num(a.width, 0), num(a.y, 0) + num(a.height, 0));
            if (!finite(p) || !finite(q)) continue;
            out.push({ node, holds: (b) => b[0] >= p[0] && b[1] >= p[1] && b[2] <= q[0] && b[3] <= q[1] });
        } else {
            const [cx, cy] = apply(m, num(a.cx, 0), num(a.cy, 0));
            const rx = num(node.name === 'circle' ? a.r : a.rx, 0) * m[0], ry = num(node.name === 'circle' ? a.r : a.ry, 0) * m[0];
            if (!(rx > 0 && ry > 0) || !Number.isFinite(cx) || !Number.isFinite(cy)) continue;
            const inside = (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
            out.push({ node, holds: (b) => inside(b[0], b[1]) && inside(b[2], b[1]) && inside(b[0], b[3]) && inside(b[2], b[3]) });
        }
    }
    return out;
}

function problemsIn(source) {
    const svg = parse(String(source || ''));
    if (!svg || flat(svg).length > MAX_NODES) return [];
    const rules = classRules(svg);
    const loop = loopSeconds(svg);
    const times = Array.from({ length: SAMPLES }, (_, i) => (i * loop) / SAMPLES);
    const labels = labelsOf(svg, rules).map(l => ({ ...l, seen: times.map(t => opacityAt(l.node, rules, t, 'fill') > VISIBLE) }));
    const strokes = strokesOf(svg, rules, times).map(s => ({ ...s, seen: times.map(t => opacityAt(s.node, rules, t, 'stroke') > VISIBLE), still: s.moving ? stillness(s.frames) : null }));
    const order = new Map(flat(svg).map((n, i) => [n, i]));
    const covers = coversOf(svg, rules).map(c => ({ ...c, solid: times.map(t => opacityAt(c.node, rules, t, 'fill') >= SOLID) }));
    const problems = [];
    for (const l of labels) {
        if (!l.seen.some(Boolean)) continue;
        const box = grow(l.box, CLEARANCE);
        const crossed = new Set();
        for (const s of strokes) {
            if (crossed.has(s.node)) continue;
            const both = times.map((_, i) => l.seen[i] && s.seen[i]);
            if (!both.some(Boolean)) continue;
            let hits, other;
            if (s.moving) {
                // Where it touches at each moment; the first touch names it.
                const at = times.map((_, i) => (both[i] && s.still[i] ? touchIn(s.frames[i], box, s.clip) : null));
                hits = at.map(Boolean);
                if (hits.filter(Boolean).length < MOVING_HITS) continue;
                const i = hits.indexOf(true);
                other = `${describeStroke({ ...s, pts: at[i].pts }, at[i].k).replace(/^(a|the) /, '$1 moving ')} (where it rests at ${times[i].toFixed(1)} s)`;
            } else {
                const touch = touchIn([s.pts], box, s.clip);
                if (!touch) continue;
                hits = both;
                other = describeStroke(s, touch.k);
            }
            // A solid shape painted over the line around the whole label (a
            // meter's disc on its wire, a caption's backing box) hides the
            // line there: the label sits on the shape, not on the line.
            if (covers.some(c => order.get(c.node) > order.get(s.node) && c.holds(box) && hits.every((on, i) => !on || c.solid[i]))) continue;
            crossed.add(s.node);
            const when = span(times, hits, loop);
            problems.push({
                kind: 'stroke', label: l.text, other, when,
                message: `The label "${l.text}" (about x ${r(l.box[0])}-${r(l.box[2])}, y ${r(l.box[1])}-${r(l.box[3])}) touches ${other}, ${when}.`,
            });
        }
    }
    for (let a = 0; a < labels.length; a++) {
        for (let b = a + 1; b < labels.length; b++) {
            const [la, lb] = [labels[a], labels[b]];
            if (!overlap(la.box, lb.box)) continue;
            // Two lines of one text set their own spacing; the same words
            // drawn twice in one place are a halo behind the label, not a clash.
            if (la.node === lb.node) continue;
            if (la.text === lb.text && la.box.every((v, i) => Math.abs(v - lb.box[i]) < 2)) continue;
            const both = times.map((_, i) => la.seen[i] && lb.seen[i]);
            if (!both.some(Boolean)) continue;
            const when = span(times, both, loop);
            problems.push({
                kind: 'label', label: la.text, other: lb.text, when,
                message: `The labels "${la.text}" and "${lb.text}" overlap, ${when}.`,
            });
        }
    }
    return problems;
}

const SHAPES = /^(line|polyline|polygon|path|rect|circle|ellipse|text|image|use)$/;

/**
 * How much a drawing holds: `words` (texts with something in them) and
 * `shapes` (every drawn element, texts included), outside defs and markers.
 * A redraw that clears its collisions by dropping words is not a fix.
 */
export function drawingCensus(source) {
    try {
        const svg = parse(String(source || ''));
        if (!svg) return { words: 0, shapes: 0 };
        let words = 0, shapes = 0;
        for (const n of flat(svg)) {
            if (!SHAPES.test(n.name)) continue;
            let hidden = false;
            for (let p = n.parent; p && !hidden; p = p.parent) hidden = HIDDEN_CONTAINERS.has(p.name);
            if (hidden) continue;
            shapes++;
            if (n.name === 'text' && textOf(n)) words++;
        }
        return { words, shapes };
    } catch {
        return { words: 0, shapes: 0 };
    }
}

/** The fix-pass error for a list of problems (at most `max` of them named). */
export function layoutError(problems, max = 6) {
    const named = problems.slice(0, max).map(p => `- ${p.message}`);
    const rest = problems.length > max ? `\n- and ${problems.length - max} more like these.` : '';
    return `The drawing works, but words collide with lines or with each other, so a reader cannot read them:\n${named.join('\n')}${rest}\nMove each label so it sits beside what it names with at least 4 units of clear space from every line, arrow, arc and other label (shorten or end a guide line before a label or caption rather than running it through). Keep everything else in the drawing exactly as it is.`;
}
