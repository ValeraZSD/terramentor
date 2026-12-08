// server/instruments/geometry.js — path data, transforms and outlines for the
// pictures instruments draw, parsed by hand so no model-written text reaches a
// library parser: the canvas only ever sees the canonical forms built here.

// Sticky: read at the scanner's place, the whole number however long.
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

export class GeometryError extends Error {}

/**
 * The largest coordinate, length or transform entry a picture may use. A
 * picture's viewBox is at most 10,000 units wide; this leaves room for any
 * honest drawing and keeps the canvas's arithmetic far from overflow.
 */
export const COORDINATE_MAX = 1e6;

// A scanner over a list of numbers separated by whitespace and commas.
function scanner(text) {
    let i = 0;
    const skip = () => { while (i < text.length && /[\s,]/.test(text[i])) i++; };
    return {
        get done() { skip(); return i >= text.length; },
        peek() { skip(); return text[i]; },
        take() { i++; },
        number() {
            skip();
            NUMBER.lastIndex = i;
            const m = NUMBER.exec(text);
            if (!m) throw new GeometryError(`expected a number at "${text.slice(i, i + 12)}"`);
            i += m[0].length;
            const n = Number(m[0]);
            if (!Number.isFinite(n)) throw new GeometryError(`"${m[0]}" is not a finite number`);
            if (Math.abs(n) > COORDINATE_MAX) throw new GeometryError(`${m[0]} is beyond ±${COORDINATE_MAX}`);
            return n;
        },
        // Arc flags may be written without separators ("a5 5 0 01 10 0").
        flag() {
            skip();
            const c = text[i];
            if (c !== '0' && c !== '1') throw new GeometryError(`expected an arc flag (0 or 1) at "${text.slice(i, i + 12)}"`);
            i++;
            return c === '1' ? 1 : 0;
        },
    };
}

/** A list of numbers ("1 2, 3"), all finite. */
export function parseNumbers(text) {
    const s = scanner(String(text));
    const out = [];
    while (!s.done) out.push(s.number());
    return out;
}

const PATH_ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/**
 * Path data as absolute segments using only M, L, C, Q, A and Z: relative
 * commands made absolute, H and V made L, S and T made C and Q with their
 * reflected control points.
 */
export function parsePath(d) {
    const s = scanner(String(d));
    const segs = [];
    let cmd = null;
    let x = 0, y = 0, sx = 0, sy = 0;
    let lastC = null; // the last cubic's second control point, for S
    let lastQ = null; // the last quadratic's control point, for T
    while (!s.done) {
        const c = s.peek();
        if (/[a-zA-Z]/.test(c)) {
            if (!(c.toUpperCase() in PATH_ARGS)) throw new GeometryError(`"${c}" is not a path command`);
            cmd = c;
            s.take();
        } else if (cmd === null) {
            throw new GeometryError('path data must start with a move (M)');
        } else if (cmd === 'Z' || cmd === 'z') {
            throw new GeometryError('numbers after a close (Z) need a command');
        }
        if (!segs.length && cmd.toUpperCase() !== 'M') throw new GeometryError('path data must start with a move (M)');
        const rel = cmd === cmd.toLowerCase();
        const up = cmd.toUpperCase();
        const ox = rel ? x : 0;
        const oy = rel ? y : 0;
        let nextC = null;
        let nextQ = null;
        switch (up) {
            case 'Z':
                segs.push({ c: 'Z' });
                x = sx; y = sy;
                break;
            case 'M': {
                x = ox + s.number(); y = oy + s.number();
                sx = x; sy = y;
                segs.push({ c: 'M', x, y });
                cmd = rel ? 'l' : 'L'; // further pairs are lines
                break;
            }
            case 'L': x = ox + s.number(); y = oy + s.number(); segs.push({ c: 'L', x, y }); break;
            case 'H': x = ox + s.number(); segs.push({ c: 'L', x, y }); break;
            case 'V': y = (rel ? y : 0) + s.number(); segs.push({ c: 'L', x, y }); break;
            case 'C': {
                const x1 = ox + s.number(), y1 = oy + s.number(), x2 = ox + s.number(), y2 = oy + s.number();
                x = ox + s.number(); y = oy + s.number();
                segs.push({ c: 'C', x1, y1, x2, y2, x, y });
                nextC = [x2, y2];
                break;
            }
            case 'S': {
                const [x1, y1] = lastC ? [2 * x - lastC[0], 2 * y - lastC[1]] : [x, y];
                const x2 = ox + s.number(), y2 = oy + s.number();
                x = ox + s.number(); y = oy + s.number();
                segs.push({ c: 'C', x1, y1, x2, y2, x, y });
                nextC = [x2, y2];
                break;
            }
            case 'Q': {
                const x1 = ox + s.number(), y1 = oy + s.number();
                x = ox + s.number(); y = oy + s.number();
                segs.push({ c: 'Q', x1, y1, x, y });
                nextQ = [x1, y1];
                break;
            }
            case 'T': {
                const [x1, y1] = lastQ ? [2 * x - lastQ[0], 2 * y - lastQ[1]] : [x, y];
                x = ox + s.number(); y = oy + s.number();
                segs.push({ c: 'Q', x1, y1, x, y });
                nextQ = [x1, y1];
                break;
            }
            case 'A': {
                const rx = Math.abs(s.number()), ry = Math.abs(s.number()), rot = s.number();
                const large = s.flag(), sweep = s.flag();
                x = ox + s.number(); y = oy + s.number();
                segs.push({ c: 'A', rx, ry, rot, large, sweep, x, y });
                break;
            }
        }
        lastC = nextC;
        lastQ = nextQ;
    }
    if (!segs.length) throw new GeometryError('path data is empty');
    for (const seg of segs) {
        for (const v of Object.values(seg)) {
            if (typeof v === 'number' && !(Math.abs(v) <= COORDINATE_MAX)) throw new GeometryError(`path data runs beyond ±${COORDINATE_MAX}`);
        }
    }
    return segs;
}

/** Canonical path data for segments from parsePath. */
export function pathString(segs) {
    return segs.map((g) => {
        switch (g.c) {
            case 'M': case 'L': return `${g.c}${g.x} ${g.y}`;
            case 'C': return `C${g.x1} ${g.y1} ${g.x2} ${g.y2} ${g.x} ${g.y}`;
            case 'Q': return `Q${g.x1} ${g.y1} ${g.x} ${g.y}`;
            case 'A': return `A${g.rx} ${g.ry} ${g.rot} ${g.large} ${g.sweep} ${g.x} ${g.y}`;
            default: return 'Z';
        }
    }).join(' ');
}

// ---- transforms: [a, b, c, d, e, f] maps (x, y) to (a x + c y + e, b x + d y + f)

export const IDENTITY = Object.freeze([1, 0, 0, 1, 0, 0]);

export function multiply(m, n) {
    return [
        m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
        m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
        m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
    ];
}

export function apply(m, x, y) {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

const rad = (deg) => (deg * Math.PI) / 180;

/** A transform attribute as one matrix. */
export function parseTransform(text) {
    let m = IDENTITY;
    const re = /\s*(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)\s*,?/y;
    const src = String(text).trim();
    let at = 0;
    while (at < src.length) {
        re.lastIndex = at;
        const hit = re.exec(src);
        if (!hit) throw new GeometryError(`"${src.slice(at, at + 24)}" is not a transform this renderer draws (matrix, translate, scale, rotate, skewX, skewY)`);
        at = re.lastIndex;
        const [, fn, argText] = hit;
        const a = parseNumbers(argText);
        const want = { matrix: [6], translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewX: [1], skewY: [1] }[fn];
        if (!want.includes(a.length)) throw new GeometryError(`${fn}() takes ${want.join(' or ')} numbers, not ${a.length}`);
        let n;
        if (fn === 'matrix') n = a;
        else if (fn === 'translate') n = [1, 0, 0, 1, a[0], a[1] ?? 0];
        else if (fn === 'scale') n = [a[0], 0, 0, a[1] ?? a[0], 0, 0];
        else if (fn === 'skewX') n = [1, 0, Math.tan(rad(a[0])), 1, 0, 0];
        else if (fn === 'skewY') n = [1, Math.tan(rad(a[0])), 0, 1, 0, 0];
        else {
            const cos = Math.cos(rad(a[0])), sin = Math.sin(rad(a[0]));
            n = [cos, sin, -sin, cos, 0, 0];
            if (a.length === 3) n = multiply(multiply([1, 0, 0, 1, a[1], a[2]], n), [1, 0, 0, 1, -a[1], -a[2]]);
        }
        m = multiply(m, n);
    }
    if (!m.every((v) => Math.abs(v) <= COORDINATE_MAX)) throw new GeometryError(`transform scales or moves beyond ±${COORDINATE_MAX}`);
    return m;
}

// ---- outlines, flattened to points (for measuring where a mark sits on a scale)

// SVG arc to centre form (SVG 2, appendix B.2.4), then sampled.
function arcPoints(x0, y0, { rx, ry, rot, large, sweep, x, y }) {
    if (rx === 0 || ry === 0 || (x0 === x && y0 === y)) return [[x, y]];
    const phi = rad(rot);
    const cos = Math.cos(phi), sin = Math.sin(phi);
    const dx = (x0 - x) / 2, dy = (y0 - y) / 2;
    const x1 = cos * dx + sin * dy;
    const y1 = -sin * dx + cos * dy;
    // In ratios, never squares of the radii: a radius of 1e-170 squared is
    // zero. Radii too small for the endpoints grow until the arc just fits,
    // centred between them.
    // The centre sits off the chord's midpoint along the unit normal (u), by
    // sqrt(1 - reach²): nothing here divides by a square that may vanish.
    const reach = Math.hypot(x1 / rx, y1 / ry);
    if (!(reach > 0) || !Number.isFinite(reach)) return [[x, y]];
    const ux = x1 / rx / reach, uy = y1 / ry / reach;
    let off = 0;
    if (reach >= 1) { rx *= reach; ry *= reach; }
    else off = (large === sweep ? -1 : 1) * Math.sqrt(1 - reach * reach);
    if (!(Math.max(rx, ry) <= 4 * COORDINATE_MAX)) throw new GeometryError(`an arc's radius grows beyond ±${4 * COORDINATE_MAX} to reach its end point`);
    const cx1 = off * rx * uy;
    const cy1 = -off * ry * ux;
    const cx = cos * cx1 - sin * cy1 + (x0 + x) / 2;
    const cy = sin * cx1 + cos * cy1 + (y0 + y) / 2;
    const angle = (ux, uy, vx, vy) => {
        const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
        return a;
    };
    const t1 = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
    let dt = angle((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    if (sweep && dt < 0) dt += 2 * Math.PI;
    const steps = Math.max(8, Math.ceil(Math.abs(dt) / (Math.PI / 90)));
    const out = [];
    for (let i = 1; i <= steps; i++) {
        const t = t1 + (dt * i) / steps;
        const px = rx * Math.cos(t), py = ry * Math.sin(t);
        out.push([cos * px - sin * py + cx, sin * px + cos * py + cy]);
    }
    return out;
}

function curvePoints(p0, c, steps = 32) {
    const out = [];
    for (let i = 1; i <= steps; i++) {
        const t = i / steps, u = 1 - t;
        if (c.c === 'C') {
            out.push([
                u * u * u * p0[0] + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x,
                u * u * u * p0[1] + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y,
            ]);
        } else {
            out.push([u * u * p0[0] + 2 * u * t * c.x1 + t * t * c.x, u * u * p0[1] + 2 * u * t * c.y1 + t * t * c.y]);
        }
    }
    return out;
}

/** Path segments as polylines, one per subpath, in the path's own units. */
export function flattenPath(segs) {
    const lines = [];
    let cur = null;
    let start = null;
    let at = [0, 0];
    for (const g of segs) {
        if (g.c === 'M') {
            cur = [[g.x, g.y]];
            lines.push(cur);
            start = at = [g.x, g.y];
            continue;
        }
        if (g.c === 'Z') {
            // A close with nothing open since the last one draws nothing.
            if (!cur) continue;
            cur.push(start);
            cur.closed = true;
            // What is drawn after a close starts a new subpath at its start.
            cur = null;
            at = start;
            continue;
        }
        if (!cur) {
            cur = [start];
            lines.push(cur);
        }
        const pts = g.c === 'L' ? [[g.x, g.y]] : g.c === 'A' ? arcPoints(at[0], at[1], g) : curvePoints(at, g);
        cur.push(...pts);
        at = [g.x, g.y];
    }
    return lines;
}

// A closed outline ends on its exact start and says it is closed (no caps,
// a join where it meets itself); a polyline back at its start is still open.
const closedLine = (pts) => Object.assign([...pts, pts[0]], { closed: true });

/** An element's outline as polylines, in its own units (circles start at 3 o'clock and run clockwise, as SVG draws them). */
export function outlineOf(node) {
    const a = node.attrs;
    switch (node.name) {
        case 'line': return [[[a.x1 ?? 0, a.y1 ?? 0], [a.x2 ?? 0, a.y2 ?? 0]]];
        case 'polyline': return [a.points];
        case 'polygon': return [closedLine(a.points)];
        case 'path': return flattenPath(a.d);
        case 'rect': {
            const x = a.x ?? 0, y = a.y ?? 0, w = a.width ?? 0, h = a.height ?? 0;
            // The corner radii as render.js draws them: each defaults to the
            // other, at most half the side.
            const rx = Math.min(a.rx ?? a.ry ?? 0, w / 2);
            const ry = Math.min(a.ry ?? a.rx ?? 0, h / 2);
            if (!(rx > 0 && ry > 0)) return [closedLine([[x, y], [x + w, y], [x + w, y + h], [x, y + h]])];
            // From the top edge's left end, clockwise, as the drawn path goes.
            const pts = [];
            const corner = (cx, cy, from) => {
                for (let i = 0; i <= 16; i++) {
                    const t = rad(from + (90 * i) / 16);
                    pts.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]);
                }
            };
            pts.push([x + rx, y]);
            corner(x + w - rx, y + ry, -90);
            corner(x + w - rx, y + h - ry, 0);
            corner(x + rx, y + h - ry, 90);
            corner(x + rx, y + ry, 180);
            pts.pop(); // the last corner ends where the outline began
            return [closedLine(pts)];
        }
        case 'circle': case 'ellipse': {
            const rx = node.name === 'circle' ? a.r ?? 0 : a.rx ?? 0;
            const ry = node.name === 'circle' ? a.r ?? 0 : a.ry ?? 0;
            const pts = [];
            for (let i = 0; i < 360; i++) pts.push([(a.cx ?? 0) + rx * Math.cos(rad(i)), (a.cy ?? 0) + ry * Math.sin(rad(i))]);
            return [closedLine(pts)];
        }
        default: return [];
    }
}

/**
 * Where a point falls along a polyline: the fraction of the line's length
 * from its start to the point on it nearest `p`.
 */
export function positionAlong(line, p) {
    let total = 0;
    let best = { d: Infinity, at: 0 };
    for (let i = 1; i < line.length; i++) {
        const [x0, y0] = line[i - 1];
        const [x1, y1] = line[i];
        const dx = x1 - x0, dy = y1 - y0;
        const len = Math.hypot(dx, dy);
        const t = len ? Math.max(0, Math.min(1, ((p[0] - x0) * dx + (p[1] - y0) * dy) / (len * len))) : 0;
        const d = Math.hypot(x0 + t * dx - p[0], y0 + t * dy - p[1]);
        if (d < best.d) best = { d, at: total + t * len };
        total += len;
    }
    return { fraction: total ? best.at / total : 0, distance: best.d, length: total };
}
