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
 *    RESTS on a label for about a sixteenth of it (a line that sweeps or a
 *    ball that falls past on its way is not a fault); one on an animateMotion
 *    route, a path whose `d` morphs, a "to" or "by" with no start, or values
 *    it cannot read as one sequence is skipped;
 *  - a label and a stroke collide only while BOTH are visible: opacity,
 *    visibility and display animations (and `set`) are sampled over the loop;
 *  - a stroke under a clip-path counts only inside the clip's rectangle
 *    (percents are of the frame); a clip that is not one plain rectangle
 *    leaves the stroke out;
 *  - two labels in one place are no clash when a moving clip-path shows the
 *    later one and a solid fill moving with it lies between them (a row of
 *    marks that changes as something passes);
 *  - a solid fill painted over the line around a label hides it there; a
 *    gradient only when every stop is solid;
 *  - a drawing that is not an SVG, holds over MAX_NODES elements or is not
 *    read within BUDGET_MS is not judged (null), never "no problems";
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
const propsMemo = new WeakMap();
function ownProps(node, rules) {
    // A node belongs to one parse, and one parse has one set of rules.
    let out = propsMemo.get(node);
    if (out) return out;
    out = readProps(node, rules);
    propsMemo.set(node, out);
    return out;
}

/**
 * A value built down the tree, each node's from its parent's, cached per
 * node so a deep drawing is walked once, not once per element and moment.
 * `start` is the value above the outer <svg>; null stays null below.
 */
function memoDown(node, memo, start, step) {
    const chain = [];
    let n = node;
    for (; n && n.name !== '#root' && !memo.has(n); n = n.parent) chain.push(n);
    let v = n && n.name !== '#root' ? memo.get(n) : start;
    for (let i = chain.length - 1; i >= 0; i--) {
        v = v === null ? null : step(chain[i], v);
        memo.set(chain[i], v);
    }
    return v;
}

function readProps(node, rules) {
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
const staticMemo = new WeakMap();
function staticMatrix(node, rules) {
    return memoDown(node, staticMemo, IDENTITY, (n, m) => {
        if (HIDDEN_CONTAINERS.has(n.name)) return null;
        if (n.children.some(c => MOVERS.has(c.name))) return null;
        if (n.children.some(c => (c.name === 'animate' || c.name === 'set') && /^(x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|width|height|d|points|transform)$/.test(c.attrs.attributeName || ''))) return null;
        const t = ownProps(n, rules).transform;
        return t ? mul(m, parseTransform(t)) : m;
    });
}

/** Attributes a stroke's own <animate> or <set> may move and still be followed. */
const GEOMETRY = /^(x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|width|height)$/;

/**
 * A moving stroke's matrix at each of `times`, with animateTransform applied
 * (one per element, replacing or added to its transform), or null when it
 * cannot be followed: an animateMotion route, an animated `transform`
 * attribute or path, a moving ancestor's geometry, a "to" or "by" with no
 * start, or a transform value it cannot read. `memo` holds the groups'
 * series for one drawing.
 */
function motionOf(node, rules, times, memo) {
    const above = memoDown(node.parent, memo, times.map(() => IDENTITY), (n, series) => {
        const own = ownMotion(n, rules, times, false);
        return own && series.map((m, i) => mul(m, own[i]));
    });
    const own = above && ownMotion(node, rules, times, true);
    return own && above.map((m, i) => mul(m, own[i]));
}

function ownMotion(n, rules, times, self) {
    if (HIDDEN_CONTAINERS.has(n.name)) return null;
    if (n.children.some(c => c.name === 'animateMotion')) return null;
    for (const c of n.children) {
        if (c.name !== 'animate' && c.name !== 'set') continue;
        const what = c.attrs.attributeName || '';
        if (what === 'transform' || what === 'd' || what === 'points') return null;
        if (GEOMETRY.test(what) && !self) return null;
    }
    const turns = n.children.filter(c => c.name === 'animateTransform');
    if (turns.length > 1) return null;
    const own = ownProps(n, rules).transform;
    const k = own ? parseTransform(own) : IDENTITY;
    if (!turns.length) return times.map(() => k);
    const a = turns[0];
    // A "to" alone starts from the underlying transform, which is not read here.
    if (a.attrs.values === undefined && a.attrs.from === undefined) return null;
    const type = /^(translate|scale|rotate|skewX|skewY)$/.test(a.attrs.type || '') ? a.attrs.type : a.attrs.type ? null : 'translate';
    if (!type) return null;
    const out = [];
    for (const t of times) {
        const v = animatedValue(a, t);
        if (v === undefined) { out.push(k); continue; }
        if (v === null || !numbers(v).every(Number.isFinite)) return null;
        const moved = parseTransform(`${type}(${v})`);
        out.push(a.attrs.additive === 'sum' ? mul(k, moved) : moved);
    }
    return out;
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

/**
 * The value an <animate>/<set> gives its attribute at time t: undefined when
 * it is not running, null when its values cannot be read as one sequence.
 * `base`, the attribute's own value, is where a "to" with no "from" starts.
 */
function animatedValue(a, t, base) {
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
    // A list may end in ";" (SMIL allows it): the empty entry is no value.
    const list = (s) => String(s).split(';').map(v => v.trim()).filter(v => v !== '');
    const values = a.attrs.values !== undefined ? list(a.attrs.values)
        : a.attrs.from === undefined && a.attrs.to !== undefined ? (base === undefined ? [] : [base, a.attrs.to])
            : [a.attrs.from, a.attrs.to].filter(v => v !== undefined);
    if (!values.length) return a.attrs.values === undefined && a.attrs.to !== undefined ? null : undefined;
    if (values.length === 1) return values[0];
    const p = Math.min(1, local / dur);
    const times = a.attrs.keyTimes ? list(a.attrs.keyTimes).map(Number) : null;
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
    if (from.length !== to.length) return null;
    return from.map((v, k) => v + (to[k] - v) * f).join(' ');
}

const numbers = (s) => String(s).split(/[\s,]+/).filter(Boolean).map(parseFloat);

const VISIBILITY_ATTRS = new Set(['opacity', 'visibility', 'display']);

const UNSET = { opacity: '1', visibility: 'visible', display: 'inline' };

/**
 * A node's opacity at each of `times`, folding in every ancestor; 0 while it
 * is hidden. `memo` holds the groups' series for one drawing.
 */
function opacityOver(node, rules, times, paint, memo) {
    const shown = memoDown(node, memo, times.map(() => 1), (n, above) => {
        const own = ownProps(n, rules);
        const anims = n.children.filter(a => (a.name === 'animate' || a.name === 'set') && VISIBILITY_ATTRS.has(a.attrs.attributeName));
        return above.map((o, i) => {
            const state = { opacity: own.opacity, visibility: own.visibility, display: own.display };
            for (const a of anims) {
                const name = a.attrs.attributeName;
                const v = animatedValue(a, times[i], state[name] ?? UNSET[name]);
                if (v !== undefined && v !== null) state[name] = v;
            }
            return state.display === 'none' || state.visibility === 'hidden' ? 0 : o * num(state.opacity, 1);
        });
    });
    const prop = `${paint}-opacity`;
    const own = ownProps(node, rules)[prop];
    const anims = node.children.filter(a => (a.name === 'animate' || a.name === 'set') && a.attrs.attributeName === prop);
    return shown.map((o, i) => {
        let v = own;
        for (const a of anims) {
            const w = animatedValue(a, times[i], v ?? '1');
            if (w !== undefined && w !== null) v = w;
        }
        return o * num(v, 1);
    });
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

// A tspan that sets its own x or y starts a new line: its words stay apart.
const textOf = (n) => (n.text + n.children.filter(c => c.name === 'tspan' || c.name === 'textPath')
    .map(c => (c.attrs.x !== undefined || c.attrs.y !== undefined ? ' ' : '') + textOf(c)).join('')).replace(/\s+/g, ' ').trim();

function labelsOf(svg, rules) {
    const out = [];
    for (const node of flat(svg).filter(n => n.name === 'text')) {
        const m = staticMatrix(node, rules);
        if (m) out.push(...linesOf(node, rules, m));
    }
    return out;
}

/** The box of each line of a text under matrix `m`; none it cannot measure. */
function linesOf(node, rules, m) {
    const out = [];
    if (node.children.some(c => c.name === 'textPath')) return out;
    // Only translations and uniform scales keep a box a box.
    if (Math.abs(m[1]) > 1e-6 || Math.abs(m[2]) > 1e-6 || Math.abs(m[0] - m[3]) > 1e-6 || m[0] <= 0) return out;
    const size = fontSize(node, rules);
    if (!(size > 0)) return out;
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

function strokesOf(svg, rules, times, until) {
    const out = [];
    const byId = new Map(flat(svg).filter(n => n.attrs.id).map(n => [n.attrs.id, n]));
    const frame = frameSize(svg);
    const motion = new Map();
    for (const node of flat(svg)) {
        if (Date.now() > until) throw OUT_OF_TIME;
        if (!/^(line|polyline|polygon|path|rect|circle|ellipse)$/.test(node.name)) continue;
        const stroke = inherited(node, rules, 'stroke');
        if (!stroke || stroke === 'none' || stroke === 'transparent') continue;
        if (!(num(inherited(node, rules, 'stroke-width'), 1) > 0)) continue;
        const dashed = !!inherited(node, rules, 'stroke-dasharray') && inherited(node, rules, 'stroke-dasharray') !== 'none';
        // A path with curves or arcs is sampled, so its points are not corners.
        const curved = node.name === 'path' && /[QqTtCcSsAa]/.test(String(node.attrs.d || ''));
        const clip = clipBox(node, rules, byId, frame);
        if (clip === SKIP) continue;
        const m = staticMatrix(node, rules);
        if (m) {
            for (const pts of placed(localParts(node, node.attrs), m)) out.push({ node, dashed, curved, clip, pts, bounds: boundsOf([pts]) });
            continue;
        }
        // A moving stroke: where it is at each sample of the loop.
        const series = motionOf(node, rules, times, motion);
        if (!series) continue;
        const moves = node.children.filter(c => (c.name === 'animate' || c.name === 'set') && GEOMETRY.test(c.attrs.attributeName || ''));
        const frames = [];
        for (let i = 0; i < times.length; i++) {
            const attrs = { ...node.attrs };
            let readable = true;
            for (const a of moves) {
                const name = a.attrs.attributeName;
                const v = animatedValue(a, times[i], node.attrs[name] ?? '0');
                if (v === null) { readable = false; break; }
                if (v !== undefined) attrs[name] = v;
            }
            if (!readable) break;
            frames.push(placed(localParts(node, attrs), series[i]));
        }
        if (frames.length === times.length && frames.some(f => f.length)) out.push({ node, dashed, curved, clip, moving: true, frames, bounds: boundsOf(frames.flat()) });
    }
    return out;
}

const OUT_OF_TIME = Symbol('out of time');

/** The frame's width and height in its own units, for lengths given in percent. */
function frameSize(svg) {
    const vb = String(svg.attrs.viewBox || '').trim().split(/[\s,]+/).map(Number);
    if (vb.length === 4 && vb.every(Number.isFinite)) return [vb[2], vb[3]];
    return [num(svg.attrs.width), num(svg.attrs.height)];
}

/** A length that may be a percent of the frame's `whole`. */
function length(v, whole) {
    if (v === undefined) return 0;
    return /%\s*$/.test(String(v)) ? (parseFloat(v) * whole) / 100 : num(v);
}

/** The box around a set of polylines, or null when there is none. */
function boundsOf(runs) {
    let b = null;
    for (const pts of runs) for (const [x, y] of pts) {
        b = b ? [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)] : [x, y, x, y];
    }
    return b;
}

const SKIP = Symbol('skip');

/**
 * The box a stroke's clip paths leave visible, in frame units: null when
 * nothing clips it, SKIP when a clip is not one plain rectangle on a still,
 * unrotated group (a circle, a path, bounding-box units), so the stroke is
 * left out rather than guessed.
 */
function clipBox(node, rules, byId, frame) {
    let box = null;
    const clipped = (n) => { const ref = ownProps(n, rules)['clip-path']; return ref !== undefined && ref !== 'none'; };
    for (let n = node; n && n.name !== '#root'; n = n.parent) {
        if (!clipped(n)) continue;
        const ref = ownProps(n, rules)['clip-path'];
        const id = /^\s*url\(\s*['"]?#([^'")\s]+)['"]?\s*\)\s*$/.exec(String(ref))?.[1];
        const el = id && byId.get(id);
        if (!el || el.name !== 'clipPath' || el.attrs.clipPathUnits === 'objectBoundingBox' || el.attrs.transform || clipped(el)) return SKIP;
        const kids = el.children.filter(c => !/^(title|desc)$/.test(c.name));
        if (kids.length !== 1 || kids[0].name !== 'rect' || kids[0].attrs.transform || clipped(kids[0])) return SKIP;
        // The clip sits in the units of the element that names it, its own transform included.
        const m = staticMatrix(n, rules);
        if (!m || Math.abs(m[1]) > 1e-6 || Math.abs(m[2]) > 1e-6) return SKIP;
        const a = kids[0].attrs;
        const [x, y] = [length(a.x, frame[0]), length(a.y, frame[1])];
        const p = apply(m, x, y);
        const q = apply(m, x + length(a.width, frame[0]), y + length(a.height, frame[1]));
        if (!finite(p) || !finite(q)) return SKIP;
        const here = [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])];
        box = box ? [Math.max(box[0], here[0]), Math.max(box[1], here[1]), Math.min(box[2], here[2]), Math.min(box[3], here[3])] : here;
    }
    return box;
}

/**
 * The clip path that moves over an element (its own or an ancestor's), or null.
 * A row of marks shown through one replaces the row under it as it passes.
 */
function movingClip(node, rules, byId) {
    for (let n = node; n && n.name !== '#root'; n = n.parent) {
        const el = byId.get(/#([^'")\s]+)/.exec(ownProps(n, rules)['clip-path'] || '')?.[1]);
        if (el?.name === 'clipPath' && flat(el).some(c => /^(animate|animateTransform|animateMotion|set)$/.test(c.name))) return el;
    }
    return null;
}

/**
 * Does a passing patch put `over` in the place of `under`? Only when `over`
 * shows through a moving clip and a solid shape painted between the two moves
 * as well, or shows through that same clip: the clip alone hides nothing.
 */
function replacedInPassing(under, over, rules, byId, nodes) {
    const clip = movingClip(over, rules, byId);
    if (!clip || movingClip(under, rules, byId) === clip) return false;
    const moves = (n) => n.children.some(c => /^animate/.test(c.name)) || (n.parent && n.parent.name !== '#root' && n.parent.name !== 'svg' && moves(n.parent));
    return nodes.slice(nodes.indexOf(under) + 1, nodes.indexOf(over)).some(n => {
        if (!/^(rect|circle|ellipse|polygon|path)$/.test(n.name)) return false;
        for (let p = n.parent; p; p = p.parent) if (HIDDEN_CONTAINERS.has(p.name)) return false;
        const fill = String(inherited(n, rules, 'fill') ?? '#000').trim();
        const solid = ['fill-opacity', 'opacity'].every(k => num(inherited(n, rules, k), 1) >= SOLID);
        return fill !== 'none' && fill !== 'transparent' && solid && (movingClip(n, rules, byId) === clip || moves(n));
    });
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
/** Like overlap, but boxes that only meet at an edge count (a line has no width). */
const touches = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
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
 * An empty list when nothing collides; null when the drawing was not judged
 * (not an SVG, too big, or not read within BUDGET_MS). A caller treats null
 * as "no problems it can name" for a first drawing (the check must never cost
 * a drawing that renders) and as "not shown to be better" for a redraw.
 */
export function layoutProblems(source) {
    try { return problemsIn(source); } catch { return null; }
}

/** Past this long a drawing is not judged: real scenes take tens of milliseconds. */
const BUDGET_MS = 1500;

/**
 * A moving stroke counts only when it RESTS on a label for this many samples
 * (about a sixteenth of the loop: a sample counts when the stroke is where it
 * was one sample before): a ball falling past a label, a wave ring growing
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
    const byId = new Map(flat(svg).filter(n => n.attrs.id).map(n => [n.attrs.id, n]));
    for (const node of flat(svg)) {
        if (!/^(rect|circle|ellipse)$/.test(node.name)) continue;
        // SVG fills black when nothing says otherwise.
        const fill = String(inherited(node, rules, 'fill') ?? '#000').trim();
        if (fill === 'none' || fill === 'transparent') continue;
        // A gradient or pattern hides the line only if every stop is solid.
        if (/^url\(/i.test(fill)) {
            const paint = byId.get(/#([^'")\s]+)/.exec(fill)?.[1]);
            const stops = paint && /Gradient$/.test(paint.name) && !paint.attrs.href && !paint.attrs['xlink:href'] ? paint.children.filter(c => c.name === 'stop') : [];
            if (!stops.length || !stops.every(s => num(ownProps(s, rules)['stop-opacity'], 1) >= SOLID)) continue;
        }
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
    const until = Date.now() + BUDGET_MS;
    const svg = parse(String(source || ''));
    if (!svg || flat(svg).length > MAX_NODES) return null;
    const rules = classRules(svg);
    const loop = loopSeconds(svg);
    const times = Array.from({ length: SAMPLES }, (_, i) => (i * loop) / SAMPLES);
    const shown = new Map();
    const labels = labelsOf(svg, rules).map(l => ({ ...l, seen: opacityOver(l.node, rules, times, 'fill', shown).map(o => o > VISIBLE) }));
    const strokes = strokesOf(svg, rules, times, until).map(s => ({ ...s, seen: opacityOver(s.node, rules, times, 'stroke', shown).map(o => o > VISIBLE), still: s.moving ? stillness(s.frames) : null }));
    const order = new Map(flat(svg).map((n, i) => [n, i]));
    const covers = coversOf(svg, rules).map(c => ({ ...c, solid: opacityOver(c.node, rules, times, 'fill', shown).map(o => o >= SOLID) }));
    const problems = [];
    const nodes = flat(svg);
    const byId = new Map(nodes.filter(n => n.attrs.id).map(n => [n.attrs.id, n]));
    for (const l of labels) {
        if (Date.now() > until) throw OUT_OF_TIME;
        if (!l.seen.some(Boolean)) continue;
        const box = grow(l.box, CLEARANCE);
        const crossed = new Set();
        for (const s of strokes) {
            if (crossed.has(s.node) || !s.bounds || !touches(s.bounds, box)) continue;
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
            // Two lines of one text a line apart are its own leading (their
            // estimated boxes can graze); two written on top of each other
            // clash. The same words drawn twice in one place are a halo
            // behind the label, not a clash.
            if (la.node === lb.node && Math.abs(la.box[1] - lb.box[1]) >= 0.75 * (la.box[3] - la.box[1])) continue;
            if (la.text === lb.text && la.box.every((v, i) => Math.abs(v - lb.box[i]) < 2)) continue;
            if (replacedInPassing(la.node, lb.node, rules, byId, nodes)) continue;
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
 * How much a drawing holds: `words` (lines of text a reader sees at some
 * moment of the loop: two labels merged into one text with two lines are
 * still two, a label kept at opacity 0 is none) and `shapes` (every drawn
 * element, texts included), outside defs and markers, and `codes` (texts that
 * are a bare letter code, not chemistry). null when it cannot be counted. A redraw that clears its collisions by dropping or hiding words is
 * not a fix.
 */
export function drawingCensus(source) {
    try {
        const svg = parse(String(source || ''));
        if (!svg) return { words: 0, shapes: 0, codes: 0 };
        const all = flat(svg);
        if (all.length > MAX_NODES) return null;
        const rules = classRules(svg);
        const loop = loopSeconds(svg);
        const times = Array.from({ length: SAMPLES }, (_, i) => (i * loop) / SAMPLES);
        const shown = new Map();
        const hidden = new Set();
        let words = 0, shapes = 0, codes = 0;
        // Document order: a parent comes before its children.
        for (const n of all) {
            if (hidden.has(n.parent) || HIDDEN_CONTAINERS.has(n.parent?.name)) { hidden.add(n); continue; }
            if (!SHAPES.test(n.name)) continue;
            shapes++;
            if (n.name === 'text' && opacityOver(n, rules, times, 'fill', shown).some(o => o > VISIBLE)) {
                words += lineCount(n);
                const text = textOf(n);
                if (CODE.test(text) && !chemical(text)) codes++;
            }
        }
        return { words, shapes, codes };
    } catch {
        return null;
    }
}

/** Lines of a text with words in them: a tspan with its own x or y starts one. */
function lineCount(node) {
    let lines = 0;
    let cur = node.text + node.children.filter(k => k.name === 'textPath').map(textOf).join('');
    for (const c of node.children.filter(k => k.name === 'tspan')) {
        if (c.attrs.x !== undefined || c.attrs.y !== undefined) {
            if (cur.trim()) lines++;
            cur = textOf(c);
        } else cur += textOf(c);
    }
    return lines + (cur.trim() ? 1 : 0);
}

// ---- words that do not teach -------------------------------------------------
//
// A drawing can be laid out cleanly and still teach nothing a learner can say
// back: parts marked with letter codes the picture never spells out ("H", "P"
// and "T" for the three lines of a legion), captions written as notes
// ("coiling; envelope breaks", "warm air = rises"), the main shapes left
// without a name (a building plan of unnamed coloured boxes). Like the layout
// check, every estimate leans towards NOT reporting: a rotated shape, a
// <use> or a <path> is not read, and a drawing not read within BUDGET_MS is
// not judged.

/** A word a learner reads as a word: three letters or more, lower case. */
const WORD = /\p{Ll}{3,}/u;
/** One or two characters standing alone as a label: "H", "VP", "K1". */
const CODE = /^\p{Lu}[\p{Lu}0-9]?$/u;
const ELEMENT_SYMBOLS = new Set('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Ti Cr Mn Fe Co Ni Cu Zn Br Ag Sn I Pt Au Hg Pb U'.split(' '));
/** An atom or a small group of atoms ("O", "OH", "O2"): chemistry's own names. */
const chemical = (text) => /^(?:\p{Lu}\p{Ll}?\d*)+$/u.test(text) && text.match(/\p{Lu}\p{Ll}?/gu).every(s => ELEMENT_SYMBOLS.has(s));
/** A solid shape smaller than this (a dot, a marker) needs no name of its own. */
const NAMED_AREA = 150;
/** A word this close to a shape's box names it. */
const NAME_REACH = 12;
/** A named shape this small is a legend swatch: it names every shape of its colour. */
const SWATCH_AREA = 400;
/** A row name at the left margin names a shape this far along its row. */
const ROW_REACH = 80;

const visibleTexts = (svg, rules, times, shown) => flat(svg)
    .filter(n => n.name === 'text' && !ancestorHidden(n))
    .filter(n => opacityOver(n, rules, times, 'fill', shown).some(o => o > VISIBLE))
    .map(n => ({ node: n, text: textOf(n) }))
    .filter(t => t.text);

function ancestorHidden(node) {
    for (let n = node.parent; n && n.name !== '#root'; n = n.parent) if (HIDDEN_CONTAINERS.has(n.name)) return true;
    return false;
}

/** Why a line of words reads as a note, or '' when it reads as words. */
function noteMark(text) {
    if (/;/.test(text)) return 'a semicolon joins two notes';
    if (/(?:^|\s)&(?=\s|$)|\bw\/o?(?=\s|$)/i.test(text)) return '"&" or "w/" stands for a word';
    // Between two words, not between a symbol and its value, two formulas or
    // the two sides of a word equation ("speed = distance / time").
    for (const [mark, name] of [[/\s*(?:→|->|⇒|⟶|⟹|←|↔|⇌)\s*/, 'an arrow'], [/\s=\s/, 'an equals sign']]) {
        const parts = text.split(mark);
        if (parts.length > 1 && parts.every(p => WORD.test(p)) && !parts.some(p => /[+/×*·−\d]|\s[-x]\s/.test(p))) return `${name} stands between words`;
    }
    return '';
}

/**
 * Where a shape may REST, longest hold first: its static matrix, or, for a
 * shape that pops or slides in and then holds (a building appearing on a
 * plan), each matrix it keeps in view (`seen`, one flag per sample) for at
 * least an eighth of the loop; where it waits unseen does not count. A
 * shape that keeps moving has none and is left to the clock.
 */
function restingMatrices(node, rules, times, memo, seen) {
    const m = staticMatrix(node, rules);
    if (m) return [m];
    const series = motionOf(node, rules, times, memo);
    if (!series) return [];
    const same = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 0.01);
    const held = [];
    for (const cand of series) {
        if (held.some(h => same(h.m, cand))) continue;
        const n = series.filter((x, i) => seen[i] && same(x, cand)).length;
        if (n >= times.length / 8) held.push({ m: cand, n });
    }
    return held.sort((a, b) => b.n - a.n).map(h => h.m);
}

/** A shape's box where it rests in view inside the frame; null when it never does. */
function shapeBox(node, rules, times, memo, frame, seen) {
    for (const m of restingMatrices(node, rules, times, memo, seen)) {
        const b = boxAt(node, m);
        if (b && b[0] >= -1 && b[1] >= -1 && b[2] <= frame[0] + 1 && b[3] <= frame[1] + 1) return b;
    }
    return null;
}

function boxAt(node, m) {
    if (Math.abs(m[1]) > 1e-6 || Math.abs(m[2]) > 1e-6) return null;
    const a = node.attrs;
    let p, q;
    if (node.name === 'rect') {
        p = apply(m, num(a.x, 0), num(a.y, 0));
        q = apply(m, num(a.x, 0) + num(a.width, 0), num(a.y, 0) + num(a.height, 0));
    } else if (node.name === 'circle' || node.name === 'ellipse') {
        const rx = num(node.name === 'circle' ? a.r : a.rx, 0), ry = num(node.name === 'circle' ? a.r : a.ry, 0);
        p = apply(m, num(a.cx, 0) - rx, num(a.cy, 0) - ry);
        q = apply(m, num(a.cx, 0) + rx, num(a.cy, 0) + ry);
    } else {
        const b = boundsOf(placed(localParts(node, a), m));
        return b;
    }
    if (!finite(p) || !finite(q)) return null;
    return [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])];
}

const gap = (a, b) => Math.max(0, a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3]);

/** A rect, circle or ellipse's box in its parent's coordinates (its own transform applied). */
function localBox(node) {
    const a = node.attrs;
    let b;
    if (node.name === 'rect') b = [num(a.x, 0), num(a.y, 0), num(a.x, 0) + num(a.width, 0), num(a.y, 0) + num(a.height, 0)];
    else if (node.name === 'circle' || node.name === 'ellipse') {
        const rx = num(node.name === 'circle' ? a.r : a.rx, 0), ry = num(node.name === 'circle' ? a.r : a.ry, 0);
        b = [num(a.cx, 0) - rx, num(a.cy, 0) - ry, num(a.cx, 0) + rx, num(a.cy, 0) + ry];
    } else return null;
    if (!a.transform) return b;
    const k = parseTransform(a.transform);
    if (Math.abs(k[1]) > 1e-6 || Math.abs(k[2]) > 1e-6) return null;
    const p = apply(k, b[0], b[1]), q = apply(k, b[2], b[3]);
    return [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])];
}

function wordingIn(source) {
    const until = Date.now() + BUDGET_MS;
    const svg = parse(String(source || ''));
    if (!svg || flat(svg).length > MAX_NODES) return null;
    const rules = classRules(svg);
    const loop = loopSeconds(svg);
    const times = Array.from({ length: SAMPLES }, (_, i) => (i * loop) / SAMPLES);
    const shown = new Map();
    const texts = visibleTexts(svg, rules, times, shown);
    const problems = [];

    for (const t of texts) {
        const why = noteMark(t.text);
        if (why) problems.push({ kind: 'note', label: t.text, message: `The words "${t.text}" are a note, not a sentence a learner can read aloud: ${why}. Write them as a short plain sentence in full words.` });
    }

    // A code on two or more labels marks a kind of thing; it teaches only
    // when some label spells it out ("H = hastati", "H: hastati"). Labels
    // that are all element symbols are a molecule, where letters ARE names.
    const codeTexts = texts.filter(t => CODE.test(t.text));
    if (!codeTexts.every(t => chemical(t.text))) {
        const counts = new Map();
        for (const t of codeTexts) counts.set(t.text, (counts.get(t.text) || 0) + 1);
        for (const [code, n] of counts) {
            if (n < 2) continue;
            // "H = hastati", "H: hastati", "H stands for hastati", "hastati (H)".
            const key = new RegExp(`(?:^|[^\\p{L}])${code}(?:\\s*[=:–—-]\\s*|\\s+(?:is|for|stands for|means)\\s+)\\p{L}{3,}|\\p{L}{3,}\\s*\\(${code}\\)`, 'u');
            if (texts.some(t => t.text !== code && key.test(t.text))) continue;
            problems.push({ kind: 'code', label: code, message: `"${code}" is written on ${n} parts but nothing on the picture says what it stands for. Write the part's own name in full words instead of the letter (or name it once in a key beside the drawing).` });
        }
    }

    // A shape the learner must tell apart is named when words sit on or
    // beside it, at the start of its row, in its own group, or when a shape
    // of the same size and colour is named (a row of boxes, a mirrored pair,
    // named once).
    const [fw, fh] = frameSize(svg);
    const frame = fw > 0 && fh > 0 ? [fw, fh] : [360, 240];
    const frameArea = frame[0] * frame[1];
    const textBoxes = labelsOf(svg, rules).filter(l => texts.some(t => t.node === l.node)).map(l => l.box);
    const textNodes = new Set(texts.map(t => t.node));
    // Leader lines: a still line from a label to the part it names.
    const leaders = flat(svg).filter(n => n.name === 'line' && !ancestorHidden(n)).map(n => {
        const m = staticMatrix(n, rules);
        if (!m) return null;
        const a = n.attrs;
        return [apply(m, num(a.x1, 0), num(a.y1, 0)), apply(m, num(a.x2, 0), num(a.y2, 0))];
    }).filter(l => l && l.every(finite));
    const groups = new Map();
    // Same-fill shapes in one <g> drawn as one part (the tiers of a bracket set).
    const clusters = new Map();
    const motionMemo = new WeakMap();
    for (const node of flat(svg)) {
        if (!/^(rect|circle|ellipse|polygon)$/.test(node.name) || ancestorHidden(node)) continue;
        const fill = String(inherited(node, rules, 'fill') ?? '#000').trim().toLowerCase();
        if (fill === 'none' || fill === 'transparent' || /^url\(/.test(fill)) continue;
        // A bare tint is a region, not a thing; a tint with a drawn outline
        // (a room on a plan) is a thing. A ghost never shown is neither.
        const stroke = String(inherited(node, rules, 'stroke') ?? 'none').trim().toLowerCase();
        const outlined = stroke !== 'none' && stroke !== 'transparent' && num(inherited(node, rules, 'stroke-width'), 1) > 0;
        const solidFill = num(inherited(node, rules, 'fill-opacity'), 1) >= 0.5;
        if (!solidFill && !outlined) continue;
        const seen = opacityOver(node, rules, times, outlined && !solidFill ? 'stroke' : 'fill', shown).map(o => o >= 0.5);
        if (!seen.some(Boolean)) continue;
        if (Date.now() > until) return null;
        const b = shapeBox(node, rules, times, motionMemo, frame, seen);
        if (!b) continue;
        const [w, h] = [b[2] - b[0], b[3] - b[1]];
        if (w * h < NAMED_AREA || w * h > frameArea / 5 || Math.min(w, h) < 6) continue;
        // A strip across the frame is ground, a road or a table top.
        if (w >= frame[0] * 0.8 || h >= frame[1] * 0.8) continue;
        const kind = `${node.name} ${r(w)}x${r(h)} ${fill}`;
        if (!groups.has(kind)) groups.set(kind, { node, fill, w, h, boxes: [], parts: [], grouped: false });
        let c = null;
        if (node.parent?.name === 'g') {
            if (!clusters.has(node.parent)) clusters.set(node.parent, new Map());
            const byFill = clusters.get(node.parent);
            if (!byFill.has(fill)) byFill.set(fill, { box: b.slice() });
            c = byFill.get(fill);
            c.box = [Math.min(c.box[0], b[0]), Math.min(c.box[1], b[1]), Math.max(c.box[2], b[2]), Math.max(c.box[3], b[3])];
        }
        groups.get(kind).boxes.push(b);
        groups.get(kind).parts.push(c);
        // Words in the shape's own group travel with it (a word tile that
        // slides, a part that grows in with its name): compare them in the
        // group's own coordinates.
        const own = localBox(node);
        if (own && node.parent?.children.some(c => textNodes.has(c) && !c.attrs.transform
            && linesOf(c, rules, IDENTITY).some(l => gap(own, l.box) <= NAME_REACH))) groups.get(kind).grouped = true;
    }
    // A row name starts at the left margin, level with its row, before it.
    const rowName = (b, t) => t[0] <= frame[0] / 5 && t[2] <= b[0]
        && Math.min(b[3], t[3]) - Math.max(b[1], t[1]) >= (t[3] - t[1]) / 2 && gap(b, t) <= ROW_REACH;
    const near = (box, p) => gap(box, [p[0], p[1], p[0], p[1]]) <= NAME_REACH;
    const isNamed = (b) => {
        const mine = leaders.filter(([p, q]) => near(b, p) || near(b, q));
        return textBoxes.some(t => gap(b, t) <= NAME_REACH || rowName(b, t)
            || mine.some(([p, q]) => (near(b, p) && near(t, q)) || (near(b, q) && near(t, p))));
    };
    const partSized = (c) => c && (c.box[2] - c.box[0]) * (c.box[3] - c.box[1]) <= frameArea / 5;
    for (const g of groups.values()) {
        if (Date.now() > until) return null;
        g.named = g.grouped || g.boxes.some((b, i) => isNamed(b) || (partSized(g.parts[i]) && isNamed(g.parts[i].box)));
    }
    // A named legend swatch names every shape of its colour.
    const keyed = new Set([...groups.values()].filter(g => g.named && g.w * g.h <= SWATCH_AREA).map(g => g.fill));
    for (const g of groups.values()) {
        if (g.named || keyed.has(g.fill)) continue;
        const [b, n] = [g.boxes[0], g.boxes.length];
        const what = `${g.fill} ${g.node.name} about ${r(g.w)} by ${r(g.h)}`;
        problems.push({
            kind: 'unnamed', label: '',
            message: n > 1
                ? `${n} shapes (each a ${what}, the first at x ${r(b[0])}, y ${r(b[1])}) have no name on the picture. Write the lesson's name for them beside one of them, in full words.`
                : `A ${what} at x ${r(b[0])}, y ${r(b[1])} has no name on the picture. Write the lesson's name for it beside it, in full words.`,
        });
    }
    return problems;
}

/**
 * Words on a drawing that do not teach: captions written as notes (`note`),
 * letter codes the picture never spells out (`code`), solid shapes with no
 * name (`unnamed`). Each has a `message` for the fix pass; null when the
 * drawing cannot be read within BUDGET_MS.
 */
export function wordingProblems(source) {
    try { return wordingIn(source); } catch { return null; }
}

/** The fix-pass error for a list of problems (at most `max` of them named). */
export function layoutError(problems, max = 6) {
    const named = problems.slice(0, max).map(p => `- ${p.message}`);
    const rest = problems.length > max ? `\n- and ${problems.length - max} more like these.` : '';
    return `The drawing works, but words collide with lines or with each other, so a reader cannot read them:\n${named.join('\n')}${rest}\nMove each label so it sits beside what it names with at least 4 units of clear space from every line, arrow, arc and other label (shorten or end a guide line before a label or caption rather than running it through). Keep everything else in the drawing exactly as it is.`;
}

/** The fix-pass error for wordingProblems (at most `max` of them named). */
export function wordingError(problems, max = 6) {
    const named = problems.slice(0, max).map(p => `- ${p.message}`);
    const rest = problems.length > max ? `\n- and ${problems.length - max} more like these.` : '';
    return `The drawing works, but some of its words do not teach, so a learner watching it cannot say what it showed:\n${named.join('\n')}${rest}\nUse the names and terms the scene brief gives. Keep every shape, motion and timing as it is, and keep each new word at least 4 units clear of every line and other label (make the frame taller, up to 320, if it needs the room).`;
}
