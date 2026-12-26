/**
 * The globe on a canvas (WebGL2). Making it is the slow part, a few hundred
 * milliseconds; a frame after that is one ray per pixel and one ribbon.
 */
import type { Frame } from './camera';
import type { ScenePalette } from './palette';
import type { Plan } from './plan';
import {
    ARROW_F, ARROW_V, FAN_V, FIELD_F, FLAT_F, GLOBE_F, LAMP_F, LAMP_V, LINE_F, LINE_V, QUAD_V, ROUTE_F, ROUTE_V, SLOPE_F, STOP_F, STOP_V,
} from './shaders';
import { add, DEG, dot, unit, type Vec3 } from './sphere';
import { FILL_POINTS } from './fill';
import type { Country, Field, Line, World } from './types';

/** One moment of the walk. */
export interface Look extends Frame {
    /** How much of everything, and of the sky, is there. */
    all: number;
    cover: number;
    /** 0 while the camera follows the line, 1 for the finished picture. */
    rest: number;
    /** Seconds; and 1 when every field is lit whatever the time. */
    now: number;
    done: number;
    /** Arc length the line has reached, where that is, its light on the land there, and the bead itself. */
    head: number;
    headAt: Vec3;
    /** The same for the fields, which fill with it. */
    fill: number;
    glow: number;
    lamp: number;
    lampSize: number;
    /** The least half-width of the line, in pixels. */
    least: number;
    /** The wave of light from the last topic: how far it has come and how strong it is. */
    wave: number;
    waveOn: number;
    /** The stops' size; 1 on a screen. */
    stops?: number;
}

export interface Painter {
    render: (look: Look, w: number, h: number, dpr: number) => void;
    free: () => void;
}

const SIZE = 1024;
/** How far, in degrees, the fine and the wide distances reach, and the glow in the course's own shallows. */
const FINE = 0.8 * DEG;
const WIDE = 8 * DEG;
const GLOW = 5.5 * DEG;
/** A field's number is below this, another country's from here on. */
const COUNTRIES_FROM = 32768;
/** What is kept of every field: how it fills, how it looks, the ground of a country, the line through it. */
const ROWS = 3 + FILL_POINTS;

/** The six faces of the cube: right, down and forward, seen from the globe's middle. */
const FACES: [Vec3, Vec3, Vec3][] = [
    [[0, 0, -1], [0, -1, 0], [1, 0, 0]], [[0, 0, 1], [0, -1, 0], [-1, 0, 0]],
    [[1, 0, 0], [0, 0, 1], [0, 1, 0]], [[1, 0, 0], [0, 0, -1], [0, -1, 0]],
    [[1, 0, 0], [0, -1, 0], [0, 0, 1]], [[-1, 0, 0], [0, -1, 0], [0, 0, -1]],
];

type Mask = [boolean, boolean, boolean, boolean];
/** Triangles that fill an outline, by where they start in the buffer. */
interface Fan { start: number; count: number }
interface Fill extends Fan {
    /** Nothing outside this land. */
    within?: Fan;
    u: Vec3;
    cap: number;
    colour: [number, number, number, number];
    mask: Mask;
}

/** The outlines as numbers for the graphics card. */
function shapes(world: World, plan: Plan) {
    const coast: number[] = [];
    const border: number[] = [];
    const field: number[] = [];
    const ownCoast: number[] = [];
    const fan: number[] = [];
    const segments = (l: Line, out: number[]) => {
        for (let i = 0; i + 5 < l.length; i += 3) {
            if (l[i] !== l[i + 3] || l[i + 1] !== l[i + 4] || l[i + 2] !== l[i + 5]) out.push(l[i], l[i + 1], l[i + 2], l[i + 3], l[i + 4], l[i + 5]);
        }
    };
    const fanOf = (loops: Line[]): Fan => {
        const start = fan.length / 9;
        for (const l of loops) {
            for (let i = 3; i + 5 < l.length; i += 3) fan.push(l[0], l[1], l[2], l[i], l[i + 1], l[i + 2], l[i + 3], l[i + 4], l[i + 5]);
        }
        return { start, count: fan.length / 9 - start };
    };
    world.coasts.forEach(l => segments(l, coast));
    world.borders.forEach(l => segments(l, border));

    const holds = (f: Field) => plan.lighting.has(f.topic) || plan.skipped.has(f.topic);
    const lit = (c: Country, p: Vec3) => {
        let best: Field | null = null;
        let most = -2;
        for (const f of c.fields) for (const a of f.ats ?? [f.at]) { const q = dot(a, p); if (q > most) { most = q; best = f; } }
        return !!best && plan.lighting.has(best.topic);
    };
    const tone = (c: Country) => ((c.id * 7919) % 97) / 97;

    const lands = world.countries.map((c, i): Fill => {
        const mine = c.fields.some(holds);
        const filled = fanOf(c.loops);
        if (mine) {
            for (const l of c.loops) {
                for (let i = 0; i + 5 < l.length; i += 3) if (lit(c, [l[i], l[i + 1], l[i + 2]])) segments(l.slice(i, i + 6), ownCoast);
            }
        }
        return {
            ...filled, u: c.u, cap: c.cap, mask: [true, true, true, true],
            colour: mine ? [0, 0, tone(c), 1] : [(i % 256) / 255, (128 + (i >> 8)) / 255, tone(c), 0],
        };
    });
    const allLand: Fan = { start: 0, count: fan.length / 9 };

    const mostMs = Math.max(1, ...plan.steps.map(s => s.ms ?? 0));
    const spent = new Map(plan.steps.map(s => [s.id, s.ms]));
    const fills = [...lands];
    /** The texels of each field, as `GLOBE_F` reads them. */
    const table: { own: number[]; look: number[]; path: number[] }[] = [];
    world.countries.forEach((c, i) => {
        const edges = new Set<string>();
        const point = (l: Line, i: number) => `${l[i]},${l[i + 1]},${l[i + 2]}`;
        if (c.fields.some(holds)) for (const l of c.fieldBorders) for (let i = 0; i < l.length; i += 3) edges.add(point(l, i));
        for (const f of c.fields) {
            if (!holds(f)) continue;
            // A field that is the whole country has the country's own outline.
            const loops = c.fields.length < 2 ? c.loops : f.loops;
            const number = table.length + 1;
            fills.push({
                ...fanOf(loops), within: lands[i], u: f.at, cap: c.cap,
                colour: [(number % 256) / 255, (number >> 8) / 255, 0, 0], mask: [true, true, false, false],
            });
            for (const l of loops) {
                for (let i = 0; i + 5 < l.length; i += 3) if (edges.has(point(l, i)) || edges.has(point(l, i + 3))) segments(l.slice(i, i + 6), field);
            }
            const light = plan.lighting.get(f.topic);
            table.push({
                own: light ? [light.from, light.to, light.first, light.spread] : [0, 1, 0, 1],
                look: [light?.trail ?? 0, Math.sqrt((spent.get(f.topic) ?? mostMs * 0.3) / mostMs), light ? 0 : 1, light?.blur ?? 1],
                path: (light?.path ?? Array(FILL_POINTS).fill(f.at)).flatMap(p => [...p, 0]),
            });
        }
    });
    return { coast, border, field, ownCoast, fan, fills, allLand, table };
}

type Value = number | boolean | readonly number[];
interface Program { program: WebGLProgram; uniforms: Map<string, { at: WebGLUniformLocation; type: number }> }

function painterOf(g: WebGL2RenderingContext, canvas: HTMLCanvasElement, world: World, plan: Plan, colours: ScenePalette): Painter | null {
    const { coast, border, field, ownCoast, fan, fills, allLand, table } = shapes(world, plan);
    const columns = Math.max(1, table.length, world.countries.length);
    if (table.length >= COUNTRIES_FROM || columns > g.getParameter(g.MAX_TEXTURE_SIZE)) return null;

    // Every program is sent off first and asked about afterwards, so the driver
    // can build them side by side.
    const sent = ([
        [LINE_V, LINE_F], [FAN_V, FLAT_F], [QUAD_V, FLAT_F], [QUAD_V, FIELD_F], [QUAD_V, SLOPE_F],
        [QUAD_V, GLOBE_F], [ROUTE_V, ROUTE_F], [STOP_V, STOP_F], [LAMP_V, LAMP_F], [ARROW_V, ARROW_F],
    ] as const).map(([vertex, fragment]) => {
        const program = g.createProgram()!;
        for (const [type, source] of [[g.VERTEX_SHADER, vertex], [g.FRAGMENT_SHADER, fragment]] as const) {
            const shader = g.createShader(type)!;
            g.shaderSource(shader, source);
            g.compileShader(shader);
            g.attachShader(program, shader);
        }
        g.linkProgram(program);
        return program;
    });
    const built = sent.map((program): Program | null => {
        if (!g.getProgramParameter(program, g.LINK_STATUS)) {
            if (!g.isContextLost()) {
                console.warn('[completion] A globe shader did not build:', g.getProgramInfoLog(program),
                    ...(g.getAttachedShaders(program) ?? []).map(s => g.getShaderInfoLog(s)));
            }
            return null;
        }
        const uniforms: Program['uniforms'] = new Map();
        for (let i = 0; i < g.getProgramParameter(program, g.ACTIVE_UNIFORMS); i++) {
            const u = g.getActiveUniform(program, i)!;
            uniforms.set(u.name, { at: g.getUniformLocation(program, u.name)!, type: u.type });
        }
        return { program, uniforms };
    });
    if (built.some(p => !p)) return null;
    const [lineP, fanP, flatP, fieldP, slopeP, globeP, routeP, stopP, lampP, arrowP] = built as Program[];

    const use = ({ program, uniforms }: Program, values: Record<string, Value>) => {
        g.useProgram(program);
        for (const [name, value] of Object.entries(values)) {
            const u = uniforms.get(name);
            if (!u) continue;
            const list = value as readonly number[];
            if (u.type === g.FLOAT_VEC2) g.uniform2fv(u.at, list);
            else if (u.type === g.FLOAT_VEC3) g.uniform3fv(u.at, list);
            else if (u.type === g.FLOAT_VEC4) g.uniform4fv(u.at, list);
            else if (u.type === g.FLOAT_MAT3) g.uniformMatrix3fv(u.at, false, list);
            else if (u.type === g.FLOAT) g.uniform1f(u.at, Number(value));
            else g.uniform1i(u.at, Number(value));
        }
    };
    /** Numbers on the card, and which of them each name in the shader reads. */
    const vertices = ({ program }: Program, data: number[], stride: number, names: [string, number, number][], perInstance: boolean) => {
        const vao = g.createVertexArray()!;
        g.bindVertexArray(vao);
        g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer());
        g.bufferData(g.ARRAY_BUFFER, new Float32Array(data), g.STATIC_DRAW);
        for (const [name, size, offset] of names) {
            const at = g.getAttribLocation(program, name);
            if (at < 0) continue;
            g.enableVertexAttribArray(at);
            g.vertexAttribPointer(at, size, g.FLOAT, false, stride * 4, offset * 4);
            g.vertexAttribDivisor(at, perInstance ? 1 : 0);
        }
        g.bindVertexArray(null);
        return vao;
    };
    const nothing = g.createVertexArray()!;
    const quad = () => { g.bindVertexArray(nothing); g.drawArrays(g.TRIANGLE_STRIP, 0, 4); };

    const cube = (size: number, how: 'linear' | 'nearest' | 'mipmaps') => {
        const t = g.createTexture()!;
        g.bindTexture(g.TEXTURE_CUBE_MAP, t);
        g.texStorage2D(g.TEXTURE_CUBE_MAP, how === 'mipmaps' ? Math.log2(size) + 1 : 1, g.RGBA8, size, size);
        g.texParameteri(g.TEXTURE_CUBE_MAP, g.TEXTURE_MIN_FILTER, how === 'nearest' ? g.NEAREST : how === 'mipmaps' ? g.LINEAR_MIPMAP_LINEAR : g.LINEAR);
        g.texParameteri(g.TEXTURE_CUBE_MAP, g.TEXTURE_MAG_FILTER, how === 'nearest' ? g.NEAREST : g.LINEAR);
        return t;
    };
    const bind = (unit: number, target: number, t: WebGLTexture) => { g.activeTexture(g.TEXTURE0 + unit); g.bindTexture(target, t); };
    const plainTexture = () => {
        const t = g.createTexture()!;
        g.bindTexture(g.TEXTURE_2D, t);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.NEAREST);
        g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.NEAREST);
        return t;
    };

    // ---- the maps: distances, owners, ground
    const near = cube(SIZE, 'linear');
    const far = cube(256, 'linear');
    const glow = cube(128, 'linear');
    const owners = cube(SIZE, 'nearest');
    const distances = cube(SIZE, 'mipmaps');
    const slopes = cube(SIZE, 'mipmaps');
    const stencil = g.createRenderbuffer();
    g.bindRenderbuffer(g.RENDERBUFFER, stencil);
    g.renderbufferStorage(g.RENDERBUFFER, g.DEPTH24_STENCIL8, SIZE, SIZE);
    const target = g.createFramebuffer();
    g.bindFramebuffer(g.FRAMEBUFFER, target);
    g.disable(g.DEPTH_TEST);

    const outlines = Object.fromEntries(Object.entries({ coast, border, field, ownCoast }).map(([name, data]) => [name, {
        vao: vertices(lineP, data, 6, [['a', 3, 0], ['b', 3, 3]], true), count: data.length / 6,
    }])) as Record<'coast' | 'border' | 'field' | 'ownCoast', { vao: WebGLVertexArrayObject; count: number }>;
    const fans = vertices(fanP, fan, 3, [['a', 3, 0]], false);

    FACES.forEach(([S, T, M], i) => {
        const F = [S[0], T[0], M[0], S[1], T[1], M[1], S[2], T[2], M[2]];
        const onto = (t: WebGLTexture, size: number) => {
            g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_CUBE_MAP_POSITIVE_X + i, t, 0);
            g.viewport(0, 0, size, size);
            g.colorMask(true, true, true, true);
        };
        const draw = (which: keyof typeof outlines, R: number, mask: Mask = [true, true, true, true]) => {
            use(lineP, { F, R });
            g.colorMask(...mask);
            g.bindVertexArray(outlines[which].vao);
            g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, outlines[which].count);
        };
        /** Counts crossings in the stencil, so an outline with holes and bays fills right. */
        const fill = (what: Fan, within: Fan | undefined, colour: Fill['colour'], mask: Mask) => {
            use(fanP, { F });
            g.bindVertexArray(fans);
            g.enable(g.STENCIL_TEST);
            g.stencilFunc(g.ALWAYS, 0, 3);
            g.stencilOp(g.KEEP, g.KEEP, g.INVERT);
            g.colorMask(false, false, false, false);
            g.stencilMask(1);
            g.drawArrays(g.TRIANGLES, what.start * 3, what.count * 3);
            if (within) { g.stencilMask(2); g.drawArrays(g.TRIANGLES, within.start * 3, within.count * 3); }
            g.stencilMask(3);
            g.stencilFunc(g.EQUAL, within ? 3 : 1, 3);
            g.stencilOp(g.ZERO, g.ZERO, g.ZERO);
            g.colorMask(...mask);
            use(flatP, { col: colour });
            quad();
            g.disable(g.STENCIL_TEST);
        };
        g.clearColor(0, 0, 0, 0);
        g.framebufferRenderbuffer(g.FRAMEBUFFER, g.DEPTH_STENCIL_ATTACHMENT, g.RENDERBUFFER, null);
        g.enable(g.BLEND);
        g.blendEquation(g.MAX);
        onto(far, 256);
        g.clear(g.COLOR_BUFFER_BIT);
        draw('coast', WIDE);
        onto(glow, 128);
        g.clear(g.COLOR_BUFFER_BIT);
        draw('ownCoast', GLOW);
        onto(near, SIZE);
        g.framebufferRenderbuffer(g.FRAMEBUFFER, g.DEPTH_STENCIL_ATTACHMENT, g.RENDERBUFFER, stencil);
        g.stencilMask(3);
        g.clear(g.COLOR_BUFFER_BIT | g.STENCIL_BUFFER_BIT);
        draw('coast', FINE, [true, false, false, false]);
        draw('border', FINE, [false, true, false, false]);
        draw('field', FINE, [false, false, true, false]);
        g.disable(g.BLEND);
        g.blendEquation(g.FUNC_ADD);
        fill(allLand, undefined, [1, 1, 1, 1], [false, false, false, true]);
        onto(owners, SIZE);
        g.clear(g.COLOR_BUFFER_BIT);
        // Only what can be on this face.
        for (const q of fills) if (dot(q.u, M) > Math.min(0.1, Math.cos(1 + q.cap * 1.7))) fill(q, q.within, q.colour, q.mask);
    });
    g.framebufferRenderbuffer(g.FRAMEBUFFER, g.DEPTH_STENCIL_ATTACHMENT, g.RENDERBUFFER, null);
    g.colorMask(true, true, true, true);

    const height = plainTexture();
    g.texStorage2D(g.TEXTURE_2D, 1, g.RGBA8, SIZE, SIZE);
    bind(2, g.TEXTURE_2D, height);
    bind(1, g.TEXTURE_CUBE_MAP, far);
    bind(0, g.TEXTURE_CUBE_MAP, near);
    g.viewport(0, 0, SIZE, SIZE);
    FACES.forEach(([S, T, M], i) => {
        const F = [S[0], T[0], M[0], S[1], T[1], M[1], S[2], T[2], M[2]];
        const face = g.TEXTURE_CUBE_MAP_POSITIVE_X + i;
        const onto = (kind: number, t: WebGLTexture) => { g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, kind, t, 0); quad(); };
        use(fieldP, { F, A: 0, W: 1, rough: 0 });
        onto(face, distances);
        use(fieldP, { rough: 1 });
        onto(g.TEXTURE_2D, height);
        use(slopeP, { F, T: 2, N: SIZE });
        onto(face, slopes);
    });
    g.bindFramebuffer(g.FRAMEBUFFER, null);
    for (const t of [near, far, height]) g.deleteTexture(t);
    g.deleteRenderbuffer(stencil);
    g.deleteFramebuffer(target);
    g.activeTexture(g.TEXTURE0);
    for (const t of [distances, slopes]) { g.bindTexture(g.TEXTURE_CUBE_MAP, t); g.generateMipmap(g.TEXTURE_CUBE_MAP); }

    // ---- one column per field and per country
    const rows = new Float32Array(columns * 4 * ROWS);
    table.forEach(({ own, look, path }, i) => {
        rows.set(own, i * 4);
        rows.set(look, (columns + i) * 4);
        for (let k = 0; k < FILL_POINTS; k++) rows.set(path.slice(k * 4, k * 4 + 4), (columns * (3 + k) + i) * 4);
    });
    world.countries.forEach((c, i) => rows.set([...colours.ground(c.ground?.[colours.dark ? 'dark' : 'light']), 1], (columns * 2 + i) * 4));
    const data = plainTexture();
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA32F, columns, ROWS, 0, g.RGBA, g.FLOAT, rows);

    // ---- the line and its stops
    const { route: { points, stops: lengths }, stops, arrive, end, each, own, lineWidth } = plan;
    const n = stops.length;
    const ribbon: number[] = [];
    points.forEach((p, i) => {
        const along = unit(add(points[Math.min(points.length - 1, i + 1)].g, points[Math.max(0, i - 1)].g, -1));
        for (const side of [-1, 1]) ribbon.push(...p.g, p.s, ...along, side, p.quiet, p.jump);
    });
    const line = vertices(routeP, ribbon, 10, [['a', 4, 0], ['t', 4, 4], ['l', 1, 8], ['j', 1, 9]], false);
    // The start is drawn last: where the walk ends beside it, both are seen.
    const beads = stops.map((s, i) => {
        const last = i === n - 1;
        return [...s.p, last ? Math.max(arrive[i], end + 0.06) : arrive[i], last ? 2 : i ? 0 : 1];
    });
    const marks = vertices(stopP, [...beads.slice(1), beads[0]].flat(), 5, [['a', 4, 0], ['k', 1, 4]], true);

    const { arrows } = plan;
    const heads = vertices(arrowP, arrows.flatMap(p => [...p.at, ...p.along]), 6, [['a', 3, 0], ['d', 3, 3]], true);

    return {
        render(look, w, h, dpr) {
            const [pw, ph] = [Math.round(w * dpr), Math.round(h * dpr)];
            if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
            g.viewport(0, 0, pw, ph);
            g.disable(g.BLEND);
            g.disable(g.DEPTH_TEST);
            g.clearColor(0, 0, 0, 0);
            g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT);
            const shared = {
                C: look.C, X: look.X, Y: look.Y, Z: look.Z, f: look.f, res: [w, h], shift: look.shift, L: look.light,
                all: look.all, dark: colours.dark, px: 1 / dpr, rest: look.rest, now: look.now, done: look.done,
                wave: look.wave, wf: look.waveOn, E: stops[n - 1].p,
                line: colours.line, casing: colours.casing, air: colours.air, land: colours.land,
            };
            bind(0, g.TEXTURE_CUBE_MAP, distances);
            bind(1, g.TEXTURE_CUBE_MAP, slopes);
            bind(2, g.TEXTURE_CUBE_MAP, owners);
            bind(3, g.TEXTURE_2D, data);
            bind(4, g.TEXTURE_CUBE_MAP, glow);
            use(globeP, {
                ...shared, A: 0, N: 1, I: 2, D: 3, O: 4,
                hi: colours.hi, sea: colours.sea, shallow: colours.shallow, plain: colours.plain,
                sky: colours.sky, bg: colours.page, key: colours.key, fil: colours.fill,
                H: look.headAt, fill: look.fill, cover: look.cover, headOn: look.glow, sink: colours.dark ? 0 : 0.4,
            });
            quad();
            g.enable(g.BLEND);
            if (n > 1 && look.head > 0) {
                g.bindVertexArray(line);
                use(routeP, {
                    ...shared, head: look.head, wide: lineWidth, mn: look.least, thin: 1, flatv: 1,
                    // A long walk grows stronger toward its end, so there is a way through it.
                    old: each || own ? 0 : lengths[n - 1],
                });
                g.blendFuncSeparate(g.ZERO, g.ONE_MINUS_SRC_ALPHA, g.ZERO, g.ONE);
                g.drawArrays(g.TRIANGLE_STRIP, 0, points.length * 2);
                // With depth, so the line never thickens where it crosses itself.
                g.enable(g.DEPTH_TEST);
                g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
                use(routeP, { flatv: 0 });
                g.drawArrays(g.TRIANGLE_STRIP, 0, points.length * 2);
                g.disable(g.DEPTH_TEST);
            }
            g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
            const sz = lineWidth / 0.0062 * (look.stops ?? 1);
            if (arrows.length && look.rest > 0.01) {
                g.bindVertexArray(heads);
                use(arrowP, { ...shared, sz });
                g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, arrows.length);
            }
            g.bindVertexArray(marks);
            use(stopP, { ...shared, sz, mid: each });
            g.drawArraysInstanced(g.TRIANGLE_STRIP, 0, 4, n);
            const lamp = look.lamp * look.all;
            if (lamp > 0.01) {
                use(lampP, { ...shared, P: look.headAt.map(v => v * 1.0012), r: look.lampSize, all: lamp });
                quad();
            }
        },
        free: () => g.getExtension('WEBGL_lose_context')?.loseContext(),
    };
}

/** Null when this browser cannot, which the caller answers with the plain summary. */
export function paintGlobe(canvas: HTMLCanvasElement, world: World, plan: Plan, colours: ScenePalette): Painter | null {
    const g = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true });
    return g && !g.isContextLost() ? painterOf(g, canvas, world, plan, colours) : null;
}
