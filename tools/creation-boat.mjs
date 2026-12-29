// tools/creation-boat.mjs — the boat of the creation scene, measured frame by frame.
//
// Run:  node tools/creation-boat.mjs                    (the working tree)
//       node tools/creation-boat.mjs --against <ref>    (the scene as it was at a commit)
//       node tools/creation-boat.mjs --report           (every run's numbers, not only the checks)
//       node tools/creation-boat.mjs --seed <text>     (the same runs on another course's islands)
//
// WHY. The boat went out at one island and came up at the next when the writing was faster than it
// sailed, turned on the spot and swung from one tack to the other within two frames. Each picture of
// it was fine and the motion was not: only its place, its heading and whether it is drawn, frame after
// frame through whole runs, show that. Run it after a change to `src/components/creation/islands/`:
// how a boat sails is not in `npm test`.
//
// The real scene runs in Node. The graphics card is a stand-in that takes every call and keeps what
// the boat's program is told (`Bo`: where it lies and heads, `Bw` and `hv`: how much of it is drawn),
// so the meter reads the same from any version of the scene. No browser, no server, no model.
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n) => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; };
const AGAINST = arg('--against');
const REPORT = process.argv.includes('--report');
const ONLY = arg('--only');
const SAVE = arg('--save');
const SEED = arg('--seed') || 'a course';

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

// ---- the scene and its memory, from the tree or from a commit; the runs share it, each worker sails its own
let scratch = workerData?.scratch;
if (isMainThread) {
    mkdirSync(join(root, 'node_modules', '.cache'), { recursive: true });
    scratch = mkdtempSync(join(root, 'node_modules', '.cache', 'creation-boat-'));
    process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
    const at = 'src/components/creation';
    const files = AGAINST
        ? execFileSync('git', ['ls-tree', '-r', '--name-only', AGAINST, `${at}/islands`], { cwd: root, encoding: 'utf8' }).trim().split('\n')
        : readdirSync(join(root, at, 'islands')).map(f => `${at}/islands/${f}`);
    mkdirSync(join(scratch, 'islands'));
    for (const f of [`${at}/sceneState.ts`, ...files.filter(f => f.endsWith('.js'))]) {
        const text = AGAINST ? execFileSync('git', ['show', `${AGAINST}:${f}`], { cwd: root, encoding: 'utf8', maxBuffer: 1e8 }) : readFileSync(join(root, f), 'utf8');
        writeFileSync(join(scratch, f.slice(at.length + 1)), text);
    }
    writeFileSync(join(scratch, 'entry.ts'), "export * from './sceneState';\nexport { createIslands } from './islands/islandsScene.js';\n");
    await esbuild.build({
        entryPoints: [join(scratch, 'entry.ts')], bundle: true, format: 'esm', platform: 'node', outfile: join(scratch, 'scene.mjs'),
        allowOverwrite: true, logLevel: 'silent',
    });
}
const { foldScene, sceneAt, createIslands } = await import(pathToFileURL(join(scratch, 'scene.mjs')).href);
// How the shader uses the shifts of the waves: which one, and times how much.
const SHIFTS = [...readFileSync(join(scratch, 'islands', 'shaders.js'), 'utf8').matchAll(/\b(o[ABC])\.(xy|zw)(?:\s*\*\s*([\d.]+))?/g)].map(m => ({ n: m[1], at: m[2] === 'xy' ? [0, 1] : [2, 3], by: Number(m[3] ?? 1) }));

// ---- the stand-ins for the graphics card and the letters
const pen = () => new Proxy({ font: '' }, {
    get(o, k) {
        if (k === 'measureText') return (s) => ({ width: String(s).length * 0.52 * (Number(/([\d.]+)px/.exec(o.font)?.[1]) || 14) });
        return k in o ? o[k] : () => {};
    },
});
globalThis.document = { createElement: () => { const p = pen(); return { width: 1, height: 1, getContext: () => p }; } };

/** Keeps what the program `boat` is told and how far the waves have shifted, and nothing else. */
function card(told) {
    let program = null;
    const get = {
        createProgram: () => ({}),
        createShader: () => ({}),
        createTexture: () => ({}),
        createFramebuffer: () => ({}),
        createBuffer: () => ({}),
        getExtension: () => null,
        getProgramParameter: () => true,
        getUniformLocation: (P, n) => ({ P, n }),
        isContextLost: () => false,
        useProgram: (P) => { program = P; },
        drawArrays: () => {},
    };
    const keep = (l, ...v) => { if (l && l.P === program && (l.n === 'Bo' || l.n === 'Bw' || l.n === 'hv' || /^o[ABC]$/.test(l.n))) told[l.n] = v; };
    return new Proxy(get, {
        get: (o, k) => k in o ? o[k] : /^uniform\df$/.test(k) ? keep : /^[A-Z0-9_]+$/.test(k) ? 1 : () => {},
    });
}

// ---- the pages it is shown on, as the page measures them
const PAGES = {
    phone: { w: 390, h: 844, dpr: 2, phone: true, field: { x: 0, y: 64, w: 390, h: 470 }, quiet: { x: 0, y: 546, w: 390, h: 298 }, edge: [60, 60], origin: { x: 195, y: 780, w: 340, h: 48, r: 10, fill: null } },
    computer: { w: 1280, h: 800, dpr: 1.5, phone: false, field: { x: 0, y: 24, w: 1280, h: 545 }, quiet: { x: 380, y: 581, w: 520, h: 219 }, edge: [150, 60], origin: { x: 760, y: 690, w: 150, h: 40, r: 10, fill: null } },
};
const words = {
    none: 'Not written yet', planning: 'Planning', writing: 'Writing', stopped: 'Stopped here',
    stoppedAt: (n, t) => `Stopped at ${n} of ${t}`, some: (n, t) => t ? `${n} of ${t} written` : `${n} topics written`,
    of: (n, t) => `${n} of ${t}`, all: (n) => `${n} topics written`,
};
const envOf = (page, more) => ({ ...PAGES[page], dark: false, rtl: false, still: false, em: 1, font: 'sans-serif', accent: [0.15, 0.39, 0.92], beside: false, seed: SEED, words, ...more });

// ---- the runs: what the store says exists, and when
const NAMES = ['Sound and rhythm', 'Reading the page', 'Scales and keys', 'Building chords', 'Songs by ear', 'Small forms', 'Playing with others', 'A piece of your own'];
/** `beats`: seconds until the plan, between two phases' sections, between two sections' topics, between two written topics. */
function course(shape, [plan, sections, topics, topic]) {
    const steps = [];
    const tree = shape.map((s, i) => ({ key: 'c' + i, title: NAMES[i % NAMES.length], description: '', depth: 0, status: 'pending', resourceCount: 0, children: [] }));
    const later = (t, change) => steps.push([t, change]);
    let t = plan, live = [];
    const put = (time, f) => later(time, () => { live = f(structuredClone(live)); return live; });
    if (shape.length === 1 && typeof shape[0] === 'number') {
        const n = shape[0];
        put(t, () => Array.from({ length: n }, (_, k) => ({ key: 't' + k, title: 'Topic ' + k, description: '', depth: 2, status: 'pending', resourceCount: 0, children: [] })));
        for (let k = 0; k < n; k++) put(t += topic, (L) => { L[k].status = 'created'; return L; });
        return { steps, end: t + 0.05, shape: 'short' };
    }
    put(t, () => tree);
    // The outline comes phase by phase, the topics section by section, then each topic is written, all in the course's order.
    shape.forEach((s, i) => {
        put(t += sections, (L) => { L[i].children = s.map((_, j) => ({ key: `c${i}e${j}`, title: `Part ${j}`, description: '', depth: 1, status: 'pending', resourceCount: 0, children: [] })); return L; });
        s.forEach((n, j) => put(t += topics, (L) => { L[i].children[j].children = Array.from({ length: n }, (_, k) => ({ key: `c${i}e${j}t${k}`, title: `Topic ${k}`, description: '', depth: 2, status: 'pending', resourceCount: 0, children: [] })); return L; }));
        s.forEach((n, j) => { for (let k = 0; k < n; k++) put(t += topic, (L) => { L[i].children[j].children[k].status = 'created'; return L; }); });
    });
    return { steps, end: t + 0.05, shape: 'phased' };
}
const FIVE = [[3, 3, 4, 4], [4, 3, 3], [3, 3, 3, 3], [4, 4, 3], [3, 3, 3, 3]];
const EIGHT = [[4, 4, 5, 4, 4], [5, 5, 4, 4], [4, 4, 5, 4], [4, 5, 4, 4, 5], [4, 5, 5, 5, 4], [5, 4, 5, 5], [4, 5, 4, 5, 5], [4, 4, 4, 5, 5]];
const RUNS = {
    'at a real pace': { course: course(FIVE, [40, 9.5, 8, 5]), upTo: 330 },
    'in a time-lapse': { course: course(FIVE, [2.4, 0.5, 0.3, 0.12]) },
    'a phase a second': { course: course(FIVE, [1.5, 0.12, 0.06, 0.04]) },
    'all at once': { course: course(FIVE, [1.2, 0.02, 0.01, 0.003]) },
    'one short course': { course: course([6], [9, 0, 0, 2.5]) },
    'one topic': { course: course([1], [9, 0, 0, 2.5]) },
    'a long course': { course: course(EIGHT, [6, 1.2, 0.8, 0.3]) },
    'right to left': { course: course(FIVE, [4, 1.5, 0.8, 0.45]), env: { rtl: true } },
    'opened while it is written': { course: course(FIVE, [4, 1.5, 0.8, 0.45]), openAt: 31 },
    'stopped on the way': { course: course(FIVE, [4, 1.5, 0.8, 0.45]), stopAt: 27.2 },
    'two phases': { course: course([[3, 4, 3], [4, 3]], [4, 1.5, 0.8, 0.45]) },
    'twelve phases': { course: course([...EIGHT.slice(0, 7), ...FIVE], [5, 0.8, 0.4, 0.15]) },
    'opened when all is written': { course: course(FIVE, [4, 1.5, 0.8, 0.45]), openAt: 90 },
    'stopped, then continued': { course: course(FIVE, [4, 1.5, 0.8, 0.45]), stopAt: 15.2, again: 19 },
    'the picture made anew on the way': { course: course(FIVE, [4, 1.5, 0.8, 0.45]), anew: [2.6, 9.4, 15.4, 23.7, 41.2] },
    'a phase taken out on the way': { course: course(FIVE, [4, 1.5, 0.8, 0.45]), without: [16, 'c3'] },
    'the words grown over it': { course: course(FIVE, [4, 1.5, 0.8, 0.45]), openAt: 90, under: true },
    'motion reduced': { course: course(FIVE, [4, 1.5, 0.8, 0.45]), env: { still: true } },
};

const within = (L, x, y) => {
    let odd = false;
    for (let i = 0, j = L.length - 1; i < L.length; j = i++)
        if (L[i][1] > y !== L[j][1] > y && x < (L[j][0] - L[i][0]) * (y - L[i][1]) / (L[j][1] - L[i][1]) + L[i][0]) odd = !odd;
    return odd;
};

/** The dotted line runs through the wash; the sand begins a little inside it. */
const ashore = (L) => {
    const cx = L.reduce((s, p) => s + p[0], 0) / L.length, cy = L.reduce((s, p) => s + p[1], 0) / L.length;
    return L.map(p => [cx + (p[0] - cx) * 0.93, cy + (p[1] - cy) * 0.93]);
};

/** One whole run, 60 frames a second: where the boat is in every one of them. */
function sail(page, { course: c, env, openAt = 0, stopAt = Infinity, again = Infinity, upTo = Infinity, anew = [], without, under }) {
    const told = {};
    const gl = card(told);
    const P = PAGES[page];
    const make = (boat) => createIslands({ width: P.w * P.dpr, height: P.h * P.dpr }, { ...envOf(page, env), gl, boat });
    // Where a picture with more sea left the boat: the page's words begin above it now.
    let scene = make(under ? { x: 0.5, y: (P.quiet.y + 24) / P.h, w: P.w, h: P.h, a: 0, v: 0, rtl: false } : null);
    // The scene's own camera, so that a place on the sea is a place on the screen.
    const { field, w, h } = P, tall = field.w < field.h * 1.15;
    const U = 100 * Math.min(2.4, Math.max(0.7, Math.sqrt((field.w * field.h) / (tall ? 217000 : 716800))));
    const F = (1500 / 844) * Math.max(h, 700), D = F / U, ct = Math.cos(0.74), st = Math.sin(0.74), X = field.x + field.w / 2, Y = field.y + field.h * 0.5;
    const screen = (x, y, z) => { const vy = y - D * st, vz = z - D * ct, dz = -vy * st - vz * ct; return [X + F * x / dz, Y - F * (vy * ct - vz * st) / dz, F / dz]; };
    const open = openAt ? 'return' : 'create';
    let memory = null, live = [], k = 0, seconds = 0;
    const run = (status) => ({ name: 'A course', status, shape: c.shape, attempt: seconds >= again ? 1 : 0, startedAt: 0, tree: without && memory && seconds >= without[0] ? live.filter(p => p.key !== without[1]) : live, track: null });
    const frames = [];
    const pause = again < Infinity ? again - stopAt : 0; // continued, it is written on from where it stopped
    let coasts = 0;
    const last = Math.min(upTo, Math.max(8, Math.min(c.end + pause, again < Infinity ? Infinity : stopAt) + 22 - openAt)); // on a narrow page it may have to sail on to open water before it can come round
    let status = 'live', dirty = true, slow = 0, slowAt = 0, waves = null, glint = 0, glintAt = 0;
    for (let i = 0; i / 60 <= last; i++) {
        const t = i / 60, now = t + openAt;
        seconds = now;
        // The window was resized or the card lost its memory: a second scene goes on where the first one was.
        if (anew.some(v => Math.round(v * 60) === i)) scene = make(scene.boat?.() ?? null);
        while (k < c.steps.length && c.steps[k][0] <= (now >= again ? now - pause : Math.min(now, stopAt))) { live = c.steps[k++][1](); dirty = true; }
        const s = now >= stopAt && now < again ? 'cancelled' : now >= c.end + pause ? 'complete' : 'live';
        if (s !== status || dirty) { status = s; memory = foldScene(memory, run(s), t, open); dirty = false; }
        told.Bo = told.Bw = told.hv = null;
        const moment = sceneAt(memory, t);
        const from = performance.now();
        scene.draw({ ...moment, open: memory.open, t, leave: -1 });
        const took = performance.now() - from;
        if (i > 60 && took > slow) { slow = took; slowAt = t; }
        // The picture of the waves repeats: a shift by whole tiles shows nothing, any other step is a jump.
        const sea = { oA: told.oA, oB: told.oB, oC: told.oC };
        if (waves?.oA && sea.oA) for (const { n, at, by } of SHIFTS) for (const j of at) {
            const d = (sea[n][j] - waves[n][j]) * by, leap = Math.abs(d - Math.round(d));
            if (leap > glint) { glint = leap; glintAt = t; }
        }
        waves = sea;
        const seen = told.Bo ? Math.min(1, (told.hv?.[0] ?? 1)) : 0;
        const [x, , z, a] = told.Bo ?? [0, 0, 0, 0];
        const [sx, sy, scale] = screen(x, 0, z);
        // Its bow, its stern and what lies between them, against the coast of every island that stands: before, its dotted
        // line runs through open water.
        const size = told.Bw?.[0] ?? 0, lands = told.Bo && scene.draw.places ? scene.draw.places().map(l => ({ ...l, edge: ashore(l.edge) })) : [];
        coasts += lands.length;
        let dry = 0;
        for (const k of [-0.42, -0.2, 0, 0.22, 0.46]) {
            const [px, py] = screen(x + Math.cos(a) * size * k, 0, z - Math.sin(a) * size * k);
            for (const l of lands) if (!(l.up <= 0.6) && within(l.edge, px, py)) dry++;
        }
        frames.push({ t, dry, x: sx, y: sy, a, seen, u: scale, wx: x, wz: z, ship: size });
    }
    return { frames, page, slow, slowAt, glint, glintAt, coasts };
}

/** The first picture of `n` phases on a page: 'drawn', 'no room', or what broke. */
function first(env, n) {
    const phase = (i) => ({ key: 'c' + i, title: NAMES[i % NAMES.length], description: '', depth: 0, status: 'pending', resourceCount: 0, children: [] });
    const scene = createIslands({ width: env.w * env.dpr, height: env.h * env.dpr }, { ...env, gl: card({}), boat: null });
    const memory = foldScene(null, { name: 'A course', status: 'live', shape: 'phased', attempt: 0, startedAt: 0, tree: Array.from({ length: n }, (_, i) => phase(i)), track: null }, 0, 'return');
    try { scene.draw({ ...sceneAt(memory, 1), open: memory.open, t: 1, leave: -1 }); return 'drawn'; } catch (e) { return e.noRoom ? 'no room' : String(e); }
}

const turn = (a, b) => Math.abs(((b - a) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI) * 180 / Math.PI;
/** What the eye would have to follow, in numbers. Steps are measured on the screen, in CSS pixels. */
function numbers({ frames, page }) {
    const from = frames.findIndex(f => f.seen > 0.02), L = frames.slice(from < 0 ? 0 : from), P = PAGES[page];
    const o = { gone: 0, leap: 0, step: 0, stepAt: 0, turn: 0, turnAt: 0, spot: 0, still: 0, side: 0, off: 0, far: 0, jerk: 0, dry: L.filter(f => f.dry).length, dryAt: L.find(f => f.dry)?.t ?? 0 };
    if (from < 0) return { ...o, gone: frames.length };
    const settled = L.findIndex(f => f.seen >= 0.98);
    let lost = settled < 0 ? L.length : 0;
    for (let i = 1; i < L.length; i++) {
        const a = L[i - 1], b = L[i], v = Math.hypot(b.x - a.x, b.y - a.y), g = turn(a.a, b.a), ship = 0.87 * b.ship * b.u;
        if (i > settled && b.seen < 0.98) lost++;
        if (a.seen < 0.02 || b.seen < 0.02) continue;
        o.far += v;
        if (v / ship > o.leap) { o.leap = v / ship; o.step = v; o.stepAt = b.t; }
        if (g > o.turn) { o.turn = g; o.turnAt = b.t; }
        // A turn needs way under the keel: the ground it covers, against what it turns by.
        const way = Math.hypot(b.wx - a.wx, b.wz - a.wz) / (0.87 * b.ship);
        if (g > 0.15 && way < g * Math.PI / 180 * 0.45) o.spot++;
        // Its bow points where it goes.
        if (way > 0.004) { const course = Math.atan2(a.wz - b.wz, b.wx - a.wx); if (Math.min(turn(course, a.a), turn(course, b.a)) > 12) o.side++; }
        if (i > 1) { const c = L[i - 2], w = Math.hypot(a.x - c.x, a.y - c.y); if (c.seen > 0.02) o.jerk = Math.max(o.jerk, Math.abs(v - w) / ship); }
        if (b.x < ship * 0.4 || b.x > P.w - ship * 0.4 || b.y < ship * 0.8 || b.y > P.h) o.off++;
    }
    o.gone = lost;
    o.under = L.at(-1).y - P.quiet.y;
    // The last stretch of the run: it has arrived and lies still.
    const E = L.slice(-90);
    o.still = Math.max(...E.map(f => Math.hypot(f.x - E[0].x, f.y - E[0].y))) + Math.max(...E.map(f => turn(E[0].a, f.a)));
    return o;
}

const every = Object.keys(PAGES).flatMap(page => Object.keys(RUNS).map(name => ({ page, name })));
const jobs = every.filter(j => !ONLY || `${j.page} ${j.name}`.includes(ONLY));
if (!jobs.length) {
    console.error(`--only ${ONLY} names none of the runs:\n${every.map(j => `  ${j.page} ${j.name}`).join('\n')}`);
    process.exit(1);
}
if (!isMainThread) {
    parentPort.on('message', ({ page, name }) => {
        const s = sail(page, RUNS[name]), n = numbers(s);
        if (SAVE) writeFileSync(join(SAVE, `${page}-${name.replace(/ /g, '-')}.json`), JSON.stringify(s.frames.map(f => [f.t, f.x, f.y, f.a, f.seen].map(v => +v.toFixed(4)))));
        parentPort.postMessage({ page, name, ...n, frames: s.frames.length, slow: s.slow, slowAt: s.slowAt, coasts: s.coasts, glint: s.glint, glintAt: s.glintAt });
    });
}

const out = [];
if (isMainThread) {
    if (SAVE) mkdirSync(SAVE, { recursive: true });
    // The longest first, each to the next free hand.
    const left = [...jobs].sort((a, b) => (RUNS[b.name].upTo ?? RUNS[b.name].course.end) - (RUNS[a.name].upTo ?? RUNS[a.name].course.end));
    await Promise.all(Array.from({ length: Math.min(jobs.length, Math.max(2, Math.min(6, availableParallelism() - 1))) }, () => new Promise((ended, broke) => {
        const hand = new Worker(new URL(import.meta.url), { workerData: { scratch }, argv: process.argv.slice(2) });
        let over = false;
        const more = () => { const j = left.shift(); if (j) hand.postMessage(j); else { over = true; hand.terminate().then(ended); } };
        hand.on('message', (o) => { out.push(o); more(); });
        hand.on('error', broke);
        hand.on('exit', (code) => { if (!over) broke(new Error(`a worker ended with ${code}`)); });
        more();
    })));
    out.sort((a, b) => jobs.findIndex(j => j.page === a.page && j.name === a.name) - jobs.findIndex(j => j.page === b.page && j.name === b.name));
    tell();
}

function tell() {
if (REPORT) {
    console.log('page      run                          frames  not seen  step px   (at s)  turn deg  (at s)  on the spot  sideways  off screen  jerk %   way px  on land  (at s)  slowest ms (at s)');
    for (const o of out) console.log(`${o.page.padEnd(9)} ${o.name.padEnd(28)} ${String(o.frames).padStart(6)} ${String(o.gone).padStart(9)} ${o.step.toFixed(1).padStart(8)} ${o.stepAt.toFixed(1).padStart(8)} ${o.turn.toFixed(1).padStart(9)} ${o.turnAt.toFixed(1).padStart(7)} ${String(o.spot).padStart(12)} ${String(o.side).padStart(9)} ${String(o.off).padStart(11)} ${(o.jerk * 100).toFixed(2).padStart(8)} ${o.far.toFixed(0).padStart(7)} ${String(o.dry).padStart(8)} ${o.dryAt.toFixed(1).padStart(7)} ${o.slow.toFixed(1).padStart(10)} ${o.slowAt.toFixed(1).padStart(8)}`);
}

if (!ONLY) {
    section('as many islands as there is room for');
    const small = { ...envOf('phone'), w: 360, h: 640, field: { x: 0, y: 64, w: 360, h: 330 }, quiet: { x: 0, y: 406, w: 360, h: 234 }, origin: { x: 180, y: 580, w: 320, h: 48, r: 10, fill: null } };
    const planned = [1, 2, 5, 8, 10].map(n => first(small, n));
    check('a small phone: every size a course is planned at is drawn', planned.every(v => v === 'drawn'), planned.join());
    check('a small phone: a course of 24 phases is refused, not broken', first(small, 24) === 'no room', first(small, 24));
}
for (const page of Object.keys(PAGES)) {
    section(`on a ${page}`);
    for (const o of out.filter(v => v.page === page)) {
        const calm = o.name === 'motion reduced';
        check(`${o.name}: once there it is drawn whole in every frame`, o.gone === 0, `${o.gone} of ${o.frames} frames without it or with a part of it`);
        check(`${o.name}: it never leaps`, o.leap <= 0.09, `${o.step.toFixed(1)} px in one frame at ${o.stepAt.toFixed(1)} s, ${(o.leap * 100).toFixed(0)}% of the boat's length`);
        // With a phase taken out the other islands are laid out anew, one of them perhaps where the boat is.
        if (!RUNS[o.name].without) check(`${o.name}: it keeps to the water`, o.coasts > 0 && o.dry === 0, o.coasts ? `${o.dry} frames over an island's coast, the first at ${o.dryAt.toFixed(1)} s` : 'no coast was measured');
        if (calm) {
            check(`${o.name}: the boat lies still from first to last`, o.far === 0 && o.turn === 0, `${o.far.toFixed(1)} px, ${o.turn.toFixed(1)}°`);
            continue;
        }
        check(`${o.name}: it never swings round`, o.turn <= 3.2, `${o.turn.toFixed(1)}° in one frame at ${o.turnAt.toFixed(1)} s`);
        check(`${o.name}: it turns under way, never on the spot`, o.spot === 0, `${o.spot} frames`);
        check(`${o.name}: it goes where its bow points`, o.side === 0, `${o.side} frames`);
        check(`${o.name}: it gathers way and loses it gently`, o.jerk <= 0.012, `${(o.jerk * 100).toFixed(1)}% of its length from one frame to the next`);
        check(`${o.name}: it stays on the picture`, o.off === 0, `${o.off} frames`);
        if (RUNS[o.name].upTo) check(`${o.name}: the glints on the water never jump`, SHIFTS.length > 8 && o.glint < 0.01, `${(o.glint * 100).toFixed(0)}% of a tile in one frame at ${o.glintAt.toFixed(1)} s`);
        check(`${o.name}: it ends clear of the words`, o.under < 0, `${o.under.toFixed(0)} px under their top`);
        if (!RUNS[o.name].upTo) check(`${o.name}: at the end it lies still`, o.still < 0.5, o.still.toFixed(2));
    }
}
console.log(`\ncreation boat: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
}
