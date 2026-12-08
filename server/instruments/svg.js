// server/instruments/svg.js — the strict parser every instrument picture passes
// before anything draws it.
//
// A picture is SVG a model wrote. Nothing here hands that text to a library:
// this parser reads it against an allowlist of elements and attributes,
// refuses everything else with a sentence the builder can act on, and returns
// a tree of plain values (numbers, matrices, absolute path segments). The
// renderer draws that tree; the re-serialised form below is the only SVG any
// other code is given. No DOM, so no DOMPurify and no jsdom: the server has
// neither in production.

import { parsePath, pathString, parseTransform, parseNumbers, outlineOf, multiply, GeometryError, COORDINATE_MAX } from './geometry.js';
import { isPaint, resolveColour, PALETTE_NAMES } from './palette.js';

export const SVG_LIMITS = Object.freeze({
    bytes: 100 * 1024,
    elements: 2000,
    depth: 16,
    pathChars: 20000,
    points: 2000,
    text: 200,
    // Text elements per picture: each is measured and judged on its own.
    texts: 100,
    viewBoxMin: 0.01,
    viewBoxMax: 10000,
    aspect: 4,
    // Dashes one stroke may be cut into.
    dashes: 10000,
});

const SVG_NS = 'http://www.w3.org/2000/svg';

const PAINT = ['fill', 'stroke'];
const STYLE = ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
    'stroke-dasharray', 'stroke-dashoffset', 'fill-opacity', 'stroke-opacity', 'fill-rule'];
const TEXT_STYLE = ['font-size', 'font-weight', 'text-anchor', 'dominant-baseline'];
const COMMON = ['data-name', 'opacity', 'transform', ...STYLE];

// Null-prototype tables: a name such as "constructor" or "toString" is looked
// up as itself, never found on Object.prototype.
const table = (entries) => Object.freeze(Object.assign(Object.create(null), entries));

const ELEMENTS = table({
    svg: ['xmlns', 'viewBox', 'width', 'height', ...STYLE, ...TEXT_STYLE],
    g: [...COMMON, ...TEXT_STYLE],
    rect: [...COMMON, 'x', 'y', 'width', 'height', 'rx', 'ry'],
    circle: [...COMMON, 'cx', 'cy', 'r'],
    ellipse: [...COMMON, 'cx', 'cy', 'rx', 'ry'],
    line: [...COMMON, 'x1', 'y1', 'x2', 'y2'],
    polyline: [...COMMON, 'points'],
    polygon: [...COMMON, 'points'],
    path: [...COMMON, 'd'],
    text: [...COMMON, ...TEXT_STYLE, 'x', 'y'],
});
export const ALLOWED_ELEMENTS = Object.freeze(Object.keys(ELEMENTS));

const ENUMS = table({
    'stroke-linecap': ['butt', 'round', 'square'],
    'stroke-linejoin': ['miter', 'round', 'bevel'],
    'fill-rule': ['nonzero', 'evenodd'],
    'font-weight': ['normal', 'bold', '400', '700'],
    'text-anchor': ['start', 'middle', 'end'],
    'dominant-baseline': ['auto', 'alphabetic', 'middle', 'central', 'hanging'],
});
const REQUIRED = table({ polyline: 'points', polygon: 'points', path: 'd' });
const NON_NEGATIVE = new Set(['width', 'height', 'r', 'rx', 'ry', 'stroke-width', 'font-size', 'stroke-miterlimit']);
const UNIT_INTERVAL = new Set(['opacity', 'fill-opacity', 'stroke-opacity']);
const NUMERIC = new Set(['x', 'y', 'cx', 'cy', 'x1', 'y1', 'x2', 'y2', 'stroke-dashoffset', ...NON_NEGATIVE, ...UNIT_INTERVAL]);
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;

class SvgError extends Error {}
const refuse = (message) => { throw new SvgError(message); };

const ENTITIES = table({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" });

function decode(text, where) {
    return text.replace(/&([^;\s&]{0,12});?/g, (all, body) => {
        if (!all.endsWith(';')) refuse(`An "&" in ${where} must start an entity such as &amp;.`);
        if (body in ENTITIES) return ENTITIES[body];
        const num = /^#(?:x([0-9a-fA-F]{1,6})|(\d{1,7}))$/.exec(body);
        if (num) {
            const cp = num[1] ? parseInt(num[1], 16) : Number(num[2]);
            if (cp === 0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) refuse(`&${body}; in ${where} is not a character.`);
            return String.fromCodePoint(cp);
        }
        refuse(`The entity &${body}; in ${where} is not allowed: only &amp; &lt; &gt; &quot; &apos; and numeric ones are.`);
        return '';
    });
}

function number(name, raw, el) {
    let s = raw.trim();
    if (['width', 'height', 'font-size', 'stroke-width'].includes(name)) s = s.replace(/px$/, '');
    const n = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s) ? Number(s) : NaN;
    if (!Number.isFinite(n)) refuse(`${name}="${raw.slice(0, 20)}" on <${el}> is not a plain finite number.`);
    if (NON_NEGATIVE.has(name) && n < 0) refuse(`${name} on <${el}> cannot be negative.`);
    if (UNIT_INTERVAL.has(name) && (n < 0 || n > 1)) refuse(`${name} on <${el}> must be between 0 and 1.`);
    if (Math.abs(n) > COORDINATE_MAX) refuse(`${name} on <${el}> is beyond ±${COORDINATE_MAX}.`);
    return n;
}

function attribute(el, name, raw) {
    if (!ELEMENTS[el].includes(name)) {
        const why = /^on/i.test(name) ? ' Event handlers never are.'
            : name === 'style' ? ' Use the presentation attributes (fill, stroke, ...) instead.'
                : /href/i.test(name) ? ' Nothing in a picture may point anywhere.'
                    : name === 'id' || name === 'class' ? ' Nothing may refer to another element; name a mark with data-name.' : '';
        refuse(`The attribute ${name} is not allowed on <${el}>.${why}`);
    }
    try {
        if (name === 'xmlns') {
            if (raw !== SVG_NS) refuse(`xmlns must be ${SVG_NS}.`);
            return raw;
        }
        if (name === 'viewBox') {
            const v = parseNumbers(raw);
            if (v.length !== 4) refuse('viewBox takes four numbers: x, y, width and height.');
            const { viewBoxMin: lo, viewBoxMax: hi } = SVG_LIMITS;
            if (!(v[2] >= lo && v[3] >= lo && v[2] <= hi && v[3] <= hi)) refuse(`viewBox width and height must be from ${lo} to ${hi}.`);
            if (v[2] / v[3] > SVG_LIMITS.aspect || v[3] / v[2] > SVG_LIMITS.aspect) refuse(`The picture is too long and thin: keep its sides within ${SVG_LIMITS.aspect} to 1.`);
            return v;
        }
        if (name === 'width' || name === 'height') {
            if (el === 'svg') {
                if (!/^\s*\d+(?:\.\d+)?\s*(?:px|%)?\s*$/.test(raw)) refuse(`${name} on <svg> must be a plain size.`);
                return undefined; // the renderer decides the size; the viewBox decides the shape
            }
            return number(name, raw, el);
        }
        if (PAINT.includes(name)) {
            const v = raw.trim();
            if (!isPaint(v)) refuse(`${name}="${raw.slice(0, 24)}" is not a colour this renderer draws. Use none, a palette name (${PALETTE_NAMES.join(', ')}) or #rgb / #rrggbb.`);
            return v.toLowerCase().startsWith('#') ? resolveColour(v, null) : v;
        }
        if (name in ENUMS) {
            const v = raw.trim();
            if (!ENUMS[name].includes(v)) refuse(`${name}="${raw.slice(0, 20)}" must be one of ${ENUMS[name].join(', ')}.`);
            return v === '400' ? 'normal' : v === '700' ? 'bold' : v === 'alphabetic' ? 'auto' : v;
        }
        if (name === 'data-name') {
            if (!NAME.test(raw)) refuse(`data-name="${raw.slice(0, 20)}" must be a letter followed by letters, digits, - or _ (at most 40).`);
            return raw;
        }
        if (name === 'transform') return parseTransform(raw);
        if (name === 'points') {
            const v = parseNumbers(raw);
            if (v.length % 2 || v.length < 4) refuse(`points on <${el}> must be pairs of numbers, at least two points.`);
            if (v.length / 2 > SVG_LIMITS.points) refuse(`<${el}> has more than ${SVG_LIMITS.points} points.`);
            const pts = [];
            for (let i = 0; i < v.length; i += 2) pts.push([v[i], v[i + 1]]);
            return pts;
        }
        if (name === 'd') {
            if (raw.length > SVG_LIMITS.pathChars) refuse(`A path's data is longer than ${SVG_LIMITS.pathChars} characters.`);
            return parsePath(raw);
        }
        if (name === 'stroke-dasharray') {
            if (raw.trim() === 'none') return 'none';
            const v = parseNumbers(raw);
            if (!v.length || v.length > 16 || v.some((n) => n < 0) || v.every((n) => n === 0)) refuse('stroke-dasharray takes up to 16 non-negative numbers, not all zero.');
            return v;
        }
        if (NUMERIC.has(name)) return number(name, raw, el);
    } catch (err) {
        if (err instanceof GeometryError) refuse(`${name} on <${el}>: ${err.message}.`);
        throw err;
    }
    refuse(`The attribute ${name} is not allowed on <${el}>.`);
    return undefined;
}

/**
 * Parse a picture. Returns `{ tree }` or `{ error: { code: 'svg', message } }`.
 * The tree: `{ name, attrs, children }` per element, `text` on a text element,
 * and `viewBox` ([x, y, width, height]) on the root.
 */
export function parseSvg(source) {
    try {
        return { tree: parse(String(source ?? '')) };
    } catch (err) {
        if (err instanceof SvgError) return { error: { code: 'svg', message: err.message } };
        throw err;
    }
}

function parse(src) {
    if (Buffer.byteLength(src, 'utf8') > SVG_LIMITS.bytes) refuse(`The picture is larger than ${SVG_LIMITS.bytes / 1024} KB.`);
    let i = 0;
    let elements = 0;
    let texts = 0;
    let root = null;
    const stack = [];
    const ws = () => { while (i < src.length && /\s/.test(src[i])) i++; };
    ws();
    if (/^<\?xml(?:\s|\?>)/.test(src.slice(i, i + 7))) {
        const end = src.indexOf('?>', i);
        if (end < 0) refuse('The XML declaration is not closed.');
        i = end + 2;
    }
    while (i < src.length) {
        const lt = src.indexOf('<', i);
        const text = lt < 0 ? src.slice(i) : src.slice(i, lt);
        if (text) {
            const top = stack.at(-1);
            if (top?.name === 'text') top.raw += text;
            else if (text.trim()) refuse(top ? `Text may only sit inside <text>, not <${top.name}>.` : 'There is text outside the <svg> element.');
        }
        if (lt < 0) break;
        i = lt;
        if (src.startsWith('<!--', i)) {
            const end = src.indexOf('-->', i + 4);
            if (end < 0) refuse('A comment is not closed.');
            i = end + 3;
            continue;
        }
        if (src.startsWith('<!', i)) refuse(src.startsWith('<![CDATA[', i) ? 'CDATA sections are not allowed; write the text with entities.' : 'A DOCTYPE or other declaration is not allowed.');
        if (src.startsWith('<?', i)) refuse('Processing instructions are not allowed.');
        if (src.startsWith('</', i)) {
            const m = /^<\/([A-Za-z][\w:.-]*)\s*>/.exec(src.slice(i, i + 64));
            if (!m) refuse('A closing tag is malformed.');
            const open = stack.pop();
            if (!open || open.name !== m[1]) refuse(`</${m[1]}> closes ${open ? `<${open.name}>` : 'nothing'}.`);
            close(open);
            i += m[0].length;
            continue;
        }
        const m = /^<([A-Za-z][\w:.-]*)/.exec(src.slice(i, i + 64));
        if (!m) refuse('A "<" that does not start a tag; write &lt; in text.');
        const name = m[1];
        i += m[0].length;
        if (!(name in ELEMENTS)) { // ELEMENTS has no prototype
            refuse(`The picture uses <${name}>, which instruments may not use. Allowed: ${ALLOWED_ELEMENTS.join(', ')}.`);
        }
        if (name === 'svg' && (stack.length || root)) refuse(root ? 'A picture has exactly one <svg> root.' : '<svg> cannot be nested.');
        if (name !== 'svg' && !stack.length) refuse(root ? 'A picture has exactly one <svg> root.' : 'The picture must start with <svg>.');
        if (stack.at(-1)?.name === 'text') refuse('<text> holds plain text only (no <tspan> or other elements).');
        const parent = stack.at(-1)?.name;
        if (parent && parent !== 'svg' && parent !== 'g') refuse(`<${name}> sits inside <${parent}>, which holds no elements and would not draw it; put both in a <g>.`);
        if (++elements > SVG_LIMITS.elements) refuse(`The picture has more than ${SVG_LIMITS.elements} elements.`);
        if (stack.length > SVG_LIMITS.depth) refuse(`Elements are nested more than ${SVG_LIMITS.depth} deep.`);
        if (name === 'text' && ++texts > SVG_LIMITS.texts) refuse(`The picture has more than ${SVG_LIMITS.texts} <text> elements.`);
        const attrs = {};
        const seen = new Set();
        let selfClosing = false;
        for (;;) {
            ws();
            if (src.startsWith('/>', i)) { selfClosing = true; i += 2; break; }
            if (src[i] === '>') { i++; break; }
            const a = /^([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/.exec(src.slice(i, i + SVG_LIMITS.pathChars + 64));
            if (!a) refuse(`An attribute of <${name}> is malformed (attributes are name="value", with no "<" inside).`);
            if (seen.has(a[1])) refuse(`<${name}> has ${a[1]} twice.`);
            seen.add(a[1]);
            const value = attribute(name, a[1], decode(a[2] ?? a[3], `an attribute of <${name}>`));
            if (value !== undefined) attrs[a[1]] = value;
            i += a[0].length;
        }
        if (REQUIRED[name] && attrs[REQUIRED[name]] === undefined) refuse(`<${name}> needs its ${REQUIRED[name]} attribute.`);
        const node = { name, attrs, children: [] };
        if (name === 'svg') {
            if (!attrs.viewBox) refuse('<svg> needs a viewBox (x y width height).');
            node.viewBox = attrs.viewBox;
            delete attrs.viewBox;
            delete attrs.xmlns;
            root = node;
        } else stack.at(-1).children.push(node);
        if (name === 'text') node.raw = '';
        if (selfClosing) close(node);
        else stack.push(node);
    }
    if (stack.length) refuse(`<${stack.at(-1).name}> is not closed.`);
    if (!root) refuse('There is no <svg> element.');
    checkOutlines(root, 'none', [1, 0, 0, 1, 0, 0]);
    return root;
}

// What only the whole tree shows: transforms that stay small one by one but
// multiply far beyond any picture, arcs that grow past it to reach their end
// point, and a dash pattern far finer than the stroke it cuts (the canvas
// would draw millions of dashes; counted by the element's own length).
function checkOutlines(node, inherited, outer) {
    const ctm = node.attrs.transform ? multiply(outer, node.attrs.transform) : outer;
    if (!ctm.every((v) => Math.abs(v) <= COORDINATE_MAX)) refuse(`The transforms around <${node.name}> together scale or move it beyond ±${COORDINATE_MAX}.`);
    const dash = node.attrs['stroke-dasharray'] ?? inherited;
    const dashed = Array.isArray(dash) && node.name !== 'svg' && node.name !== 'g' && node.name !== 'text';
    if (dashed || node.name === 'path') {
        let lines;
        try { lines = outlineOf(node); } catch (err) {
            if (err instanceof GeometryError) refuse(`<${node.name}>: ${err.message}.`);
            throw err;
        }
        if (dashed) {
            const period = dash.reduce((a, b) => a + b, 0) * (dash.length % 2 ? 2 : 1);
            let length = 0;
            for (const line of lines) {
                for (let k = 1; k < line.length; k++) length += Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]);
            }
            if (!(length / period <= SVG_LIMITS.dashes)) refuse(`stroke-dasharray on <${node.name}> cuts it into more than ${SVG_LIMITS.dashes} dashes; use longer dashes.`);
        }
    }
    for (const c of node.children) checkOutlines(c, dash, ctm);
}

function close(node) {
    if (node.name !== 'text') return;
    // SVG's default whitespace handling: newlines dropped, tabs to spaces,
    // runs of spaces to one, ends trimmed.
    const text = decode(node.raw, '<text>').replace(/[\r\n]+/g, '').replace(/\t/g, ' ').replace(/ {2,}/g, ' ').trim();
    delete node.raw;
    if ([...text].length > SVG_LIMITS.text) refuse(`A <text> holds more than ${SVG_LIMITS.text} characters.`);
    if (/[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/u.test(text)) refuse('A <text> holds control or invisible formatting characters.');
    node.text = text;
}

// ---- writing it back -----------------------------------------------------------

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function attrText(name, value, palette) {
    if (name === 'transform') return `matrix(${value.join(' ')})`;
    if (name === 'd') return pathString(value);
    if (name === 'points') return value.map((p) => p.join(',')).join(' ');
    if (name === 'stroke-dasharray') return Array.isArray(value) ? value.join(' ') : value;
    if (palette && PAINT.includes(name)) return resolveColour(value, palette) ?? 'none';
    return String(value);
}

/**
 * The tree as SVG text. Palette names stay names unless `palette` is given,
 * when they become that theme's colours; `widthPx` sets the drawn size. An
 * element with no fill gets the theme's text colour (`fg`), as the renderer
 * draws it, where SVG itself would use black.
 */
export function serializeSvg(tree, { palette = null, widthPx = null } = {}) {
    const [x, y, w, h] = tree.viewBox;
    const size = widthPx ? ` width="${widthPx}" height="${Math.round((widthPx * h) / w)}"` : '';
    const rootFill = palette && tree.attrs.fill === undefined ? ` fill="${resolveColour('fg', palette)}"` : '';
    const own = (node) => Object.entries(node.attrs).map(([k, v]) => ` ${k}="${esc(attrText(k, v, palette))}"`).join('');
    const write = (node) => {
        if (node.name === 'text') return `<text${own(node)}>${esc(node.text)}</text>`;
        if (!node.children.length) return `<${node.name}${own(node)}/>`;
        return `<${node.name}${own(node)}>${node.children.map(write).join('')}</${node.name}>`;
    };
    return `<svg xmlns="${SVG_NS}" viewBox="${x} ${y} ${w} ${h}"${size}${rootFill}${own(tree)}>${tree.children.map(write).join('')}</svg>`;
}
