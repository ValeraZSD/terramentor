// Headless verification of the atlas map: mounts the REAL component against
// the REAL atlas payload from the project database, with a recording 2-D
// context, and drives real DOM events. Proves behaviour, never pixels.
import { prepareAtlasLibrary } from './atlasFixture.mjs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
// jsdom is a devDependency, so a plain clone can run this. HARNESS_MODULES
// points at an out-of-tree scratch install instead.
const SCRATCH = process.env.HARNESS_MODULES;
const jsdomSpecifier = SCRATCH ? SCRATCH + '/jsdom' : 'jsdom';
const { JSDOM } = require(jsdomSpecifier);

// Decide WHICH library before importing anything under server/ — `database.js`
// opens its connection at import, so the choice cannot be made afterwards.
const library = await prepareAtlasLibrary();
const { buildAtlas } = await import('../../server/atlas.js');

const atlas = await buildAtlas({ refresh: true });
if (!atlas.available) {
    // On a fixture this is only reachable when the build has no sqlite-vec, in
    // which case the atlas is *designed* to be unavailable and there is nothing
    // to draw — a supported build, not a failure.
    const fatal = library.mode === 'real' || library.vecAvailable;
    console.log(`atlas unavailable (${library.mode} library):`, atlas.reason);
    await library.cleanup();
    process.exit(fatal ? 1 : 0);
}
console.log(`atlas built from the ${library.mode} library: ` +
    `${atlas.stats.mapped} topics, ${atlas.regions.length} regions`);

const dom = new JSDOM('<!doctype html><html><body><div id="root" style="width:900px;height:600px"></div></body></html>', {
    pretendToBeVisual: true, url: 'http://localhost/',
});
const { window } = dom;

// --- recording canvas context ------------------------------------------------
// The map strokes a great many lines — the graticule, coasts, borders, cities —
// so a line is told apart by what it is drawn IN: `strokes` keeps every
// `stroke()` whole, with its colour, width, alpha and points, and the walked
// route is the strokes in the page's ink (`INK` below), each laid on a halo in
// its paper (`LIT`). `fills` does the same for every `fill()`: a territory is
// filled even-odd, its colour over bare ground only while it is dimmed (at full
// strength the opaque colour hides the ground, so none is painted), and a
// started city even-odd too but inside its country's clip — which is how a
// territory's colour is found among the sea, the cities and the marks.
const rec = { arcs: [], texts: [], segs: [], strokes: [], fills: [], rects: 0, calls: 0 };
const ctxState = { globalAlpha: 1, lineWidth: 1 };
let pathPts = [];
/** The disc the current path is, where it is one: how big, and how much of the way round. */
let disc = null;
// The transform is tracked rather than ignored, because the replay's arrow is
// drawn in its OWN space — translated to where it is and rotated to where it is
// going. Dropping the transform recorded that arrow as a handful of lines
// around the origin, which is both a false record of the arrow and three stray
// segments in every assertion about where the path runs.
let tf = { x: 0, y: 0, cos: 1, sin: 0, k: 1 };
const tfStack = [];
// How many clips are in force, saved and restored with the transform: a
// started city is filled inside its country's clip, a territory is not.
let clips = 0;
const clipStack = [];
const map = (x, y) => ({
    x: tf.x + (x * tf.cos - y * tf.sin) * tf.k,
    y: tf.y + (x * tf.sin + y * tf.cos) * tf.k,
});
const ctx = new Proxy({
    canvas: null, globalAlpha: 1, font: '', textAlign: '', lineJoin: '', lineCap: '', lineWidth: 1,
    fillStyle: '', strokeStyle: '',
    setTransform() { tf = { x: 0, y: 0, cos: 1, sin: 0, k: 1 }; }, fillRect() { rec.rects++; }, clearRect() { },
    beginPath() { this._path = {}; pathPts = []; disc = null; },
    arc(x, y, r, from = 0, to = Math.PI * 2) { const p = map(x, y); disc = { x: p.x, y: p.y, r, sweep: Math.abs(to - from) }; rec.arcs.push({ x: p.x, y: p.y, r, a: ctxState.globalAlpha }); },
    moveTo(x, y) { pathPts.push({ ...map(x, y), move: true }); },
    lineTo(x, y) { pathPts.push({ ...map(x, y), move: false }); },
    // A curve is recorded as ONE segment, from where it starts to where it
    // ends, with its handles beside it. The journey is drawn as curves now, and
    // sampling them into a polyline would report a dozen "segments" whose ends
    // are nowhere in particular — which is exactly what the assertions below
    // are asking about.
    bezierCurveTo(cx1, cy1, cx2, cy2, x, y) {
        const h1 = map(cx1, cy1), h2 = map(cx2, cy2);
        pathPts.push({ ...map(x, y), move: false, curve: { h1, h2 } });
    },
    createRadialGradient() { return { addColorStop() { } }; },
    closePath() { },
    // The planet draws with calls the sheet never makes — an ellipse for every
    // cap, a clip for the body — and this recorder is a written list rather
    // than a Proxy that swallows anything, so they have to be here or the
    // globe's own frame throws. Recorded as arcs at their mean radius: what the
    // assertions ask of a cap is where it is and how big, and nothing here
    // measures its foreshortening.
    ellipse(x, y, rx, ry, _turn, from = 0, to = Math.PI * 2) {
        const p = map(x, y);
        disc = { x: p.x, y: p.y, r: Math.sqrt(Math.abs(rx * ry)), sweep: Math.abs(to - from) };
        rec.arcs.push({ x: p.x, y: p.y, r: Math.sqrt(Math.abs(rx * ry)), a: ctxState.globalAlpha, frame: rec.rects });
    },
    clip() { clips++; },
    rect() { },
    setLineDash() { },
    createLinearGradient() { return { addColorStop() { } }; },
    // The fill is attached to the arc AFTER the fact, because the map sets
    // `fillStyle` between `arc()` and `fill()` — reading it at arc time records
    // whatever the previous shape was painted in.
    fill(rule) {
        const last = rec.arcs[rec.arcs.length - 1];
        if (last && last.f === undefined) last.f = this.fillStyle;
        rec.fills.push({
            f: this.fillStyle, a: ctxState.globalAlpha, n: pathPts.length,
            x0: pathPts[0]?.x, y0: pathPts[0]?.y, rule, clips, disc, pts: pathPts,
        });
    },
    stroke() {
        // An arc that is only stroked is a ring: the next shape's fill is not its.
        const last = rec.arcs[rec.arcs.length - 1];
        if (last && last.f === undefined) last.f = null;
        if (pathPts.length) {
            rec.strokes.push({
                s: this.strokeStyle, w: ctxState.lineWidth, a: ctxState.globalAlpha,
                pts: pathPts.map(p => ({ x: p.x, y: p.y, move: p.move })),
            });
        }
        for (let i = 1; i < pathPts.length; i++) {
            if (pathPts[i].move) continue;
            rec.segs.push({
                x1: pathPts[i - 1].x, y1: pathPts[i - 1].y,
                x2: pathPts[i].x, y2: pathPts[i].y,
                a: ctxState.globalAlpha, w: ctxState.lineWidth,
                // Which layer this stroke belongs to. The journey is painted
                // twice — a halo in the paper's own colour, then the ink over
                // it — so "the heaviest stroke" is a question about the ink.
                s: this.strokeStyle,
                curve: pathPts[i].curve || null,
            });
        }
    },
    measureText(t) { return { width: t.length * 6.2 }; },
    strokeText() { },
    // The SIZE is recorded with the text, not assumed: region names are sized
    // from their bubble now, so a box model that guesses 12px reports a label
    // as overlapping itself the moment it wraps at 9px.
    // The ALPHA is recorded too: a label that arrives at full strength and one
    // that fades in are the same pixels a quarter of a second later, and only
    // this tells them apart.
    fillText(t, x, y) {
        rec.texts.push({
            t, x, y, a: ctxState.globalAlpha,
            size: Number((/(\d+(?:\.\d+)?)px/.exec(this.font) || [])[1]) || 12,
            // A topic's name is lighter than its country's, which can be the
            // very same words.
            weight: Number(/^\d+/.exec(this.font)?.[0]) || 400,
        });
    },
    save() { tfStack.push({ ...tf }); clipStack.push(clips); },
    restore() {
        if (tfStack.length) tf = tfStack.pop();
        if (clipStack.length) clips = clipStack.pop();
    },
    translate(x, y) { const p = map(x, y); tf = { ...tf, x: p.x, y: p.y }; },
    rotate(a) {
        const cos = Math.cos(a), sin = Math.sin(a);
        tf = { ...tf, cos: tf.cos * cos - tf.sin * sin, sin: tf.sin * cos + tf.cos * sin };
    },
    scale(k) { tf = { ...tf, k: tf.k * k }; },
}, {
    get(t, k) { rec.calls++; return t[k]; },
    set(t, k, v) {
        t[k] = v;
        if (k === 'globalAlpha') ctxState.globalAlpha = v;
        if (k === 'lineWidth') ctxState.lineWidth = v;
        return true;
    },
});

window.HTMLCanvasElement.prototype.getContext = () => ctx;
window.devicePixelRatio = 1;
// jsdom reports every element as 0×0; the map sizes itself from the wrapper.
// The frame is 900 × 600 unless a check resizes it (`resizeTo`).
const frameBox = { w: 900, h: 600 };
window.Element.prototype.getBoundingClientRect = function () {
    // The panels floating over the map keep jsdom's 0×0: given the whole
    // frame, each would reserve all of it and no name could be placed.
    if (this.closest('[data-map-chrome]')) {
        return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() { } };
    }
    const { w, h } = frameBox;
    return { x: 0, y: 0, top: 0, left: 0, right: w, bottom: h, width: w, height: h, toJSON() { } };
};
const observers = new Set();
window.ResizeObserver = class {
    constructor(cb) { this.cb = cb; }
    observe() { observers.add(this); this.cb([]); }
    disconnect() { observers.delete(this); }
};
/** Give every mounted map a frame of `w` × `h`, as a window resize would. */
const resizeTo = (w, h) => {
    frameBox.w = w; frameBox.h = h;
    const run = () => { for (const o of observers) o.cb([]); };
    if (globalThis.__act) globalThis.__act(run); else run();
};
let rafQueue = [];
/** How far this harness has pushed the clock past the real one. */
let clockOffset = 0;
window.requestAnimationFrame = (cb) => { rafQueue.push(cb); return rafQueue.length; };
window.cancelAnimationFrame = () => { };
/**
 * Run `n` animation frames, each a frame's worth of TIME apart.
 *
 * The clock matters here now: the component eases its camera and flies its
 * arrow by the milliseconds between frames rather than by a fixed share per
 * frame — a fixed share means a 30fps phone and a 144Hz screen move the camera
 * at different speeds, which is half of what "laggy" was. A `flush` that ran
 * sixty callbacks inside one real millisecond therefore moved NOTHING, and a
 * fly-to that never converged left the map wherever it started.
 */
const FRAME = 1000 / 60;
const tick = (ms) => {
    clockOffset += ms;
    const q = rafQueue; rafQueue = [];
    q.forEach(cb => cb(performance.now()));
};
const flush = (n = 6) => {
    const run = () => { for (let i = 0; i < n; i++) tick(FRAME); };
    if (globalThis.__act) globalThis.__act(run); else run();
};
window.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });

// A clock this harness can push forward.
//
// The replay's arrow flies through TIME: the component eases its drawn position
// toward the step it has been given, at so many steps per second. A frame loop
// driven by `flush()` runs every queued callback in a few real milliseconds, so
// on the real clock a replay never moves at all and every assertion about it
// would be asserting the first instant of a flight. The clock is SYNTHETIC — a
// fixed base plus the offset — never the real one plus an offset: the real
// clock keeps running between two ticks, so a runner's hiccup (a GC pause, a
// slow CI box) landed in the frame's own dt and drew a lurch the camera never
// makes (worst 2.72x on the Windows runner, 1.6x here, same code). React's
// scheduler only needs the clock to be monotonic, which a stepped one is.
const clockBase = performance.now();
performance.now = () => clockBase + clockOffset;
/**
 * Move the clock on, in frame-sized pieces, drawing each one.
 *
 * Not in a single jump: the component treats a long gap between frames as the
 * loop having been idle (a paused tab, a course only just chosen) and pointedly
 * does NOT fly through the time that passed while nothing was drawn. Jumping
 * the clock 300ms therefore moves the arrow nowhere, which would make every
 * assertion below pass for the wrong reason.
 */
/**
  * Let time pass with NOTHING drawn — which is what the end of every beat is,
  * once the arrow has landed and the camera has settled and the loop has
  * stopped asking for frames.
  */
const idle = (ms) => { clockOffset += ms; };
const advance = (ms, chunk = 50) => {
    const run = () => {
        for (let left = ms; left > 0; left -= chunk) tick(Math.min(chunk, left));
    };
    if (globalThis.__act) globalThis.__act(run); else run();
};

for (const k of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'MouseEvent',
    'KeyboardEvent', 'Event', 'CustomEvent', 'HTMLCanvasElement', 'ResizeObserver', 'MutationObserver',
    'requestAnimationFrame', 'cancelAnimationFrame', 'devicePixelRatio', 'matchMedia', 'getComputedStyle']) {
    Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
class PointerEventPolyfill extends window.MouseEvent {
    constructor(type, init = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; }
}
globalThis.PointerEvent = window.PointerEvent = PointerEventPolyfill;
window.HTMLElement.prototype.setPointerCapture = function () { };
window.HTMLElement.prototype.releasePointerCapture = function () { };

// Rebuild the bundle every run. A checked-in bundle is a trap: edit the
// component, forget the build step, and the harness cheerfully verifies the
// previous version.
const here = fileURLToPath(new URL('.', import.meta.url));
require('esbuild').buildSync({
    entryPoints: [join(here, 'entry.tsx')],
    outfile: join(here, 'bundle.cjs'),
    bundle: true, format: 'cjs', platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.url': '"file:///land/"' }, logLevel: 'error',
});
require('./bundle.cjs');

// One hue per course for the whole library, made the way `AtlasView` makes it and
// handed to both surfaces — the separation pass sorts every project on the map,
// so a second copy would be a second answer.
const courseHueMap = globalThis.__courseHues(
    atlas.regions.flatMap(r => r.projects.map(p => ({ id: p.id, color: p.color }))));

// --- mount -------------------------------------------------------------------
// The Map: the one renderer (`GlobeMap`) with the planet unrolled onto a sheet.
// Everything below is read off what it DREW and off the camera it reports, never
// off a second copy of its projection here: that copy is the mirror that drifts.
const selections = [];
const opened = [];
let fsToggles = 0;
const el = window.document.getElementById('root');
/** The journey's ink and its halo, on the dark page this mount draws. */
const { ink: INK, lit: LIT } = globalThis.__atlasSurfaces(true);
const sheetProps = {
    regions: atlas.regions,
    selectedId: null,
    onSelect: (id) => selections.push(id),
    onOpenTopic: (t) => opened.push(t.id),
    matches: null,
    dark: true,
    themeTint: '', pageTint: '',
    accent: '#8b5cf6',
    trace: null,
    journeyStep: null,
    colorMode: 'mastery',
    hues: courseHueMap,
    fullscreen: false,
    onToggleFullscreen: () => { fsToggles++; },
};
const handle = globalThis.__mountAtlas(el, sheetProps);
flush(10);
await new Promise(r => setTimeout(r, 60));
flush(10);
// The cities are built beside the map and fade in when they land: every frame
// read below is of the finished map, so wait for them, however slow the machine.
for (let i = 0; i < 400 && !handle.ref.current.citiesSettled(); i++) {
    await new Promise(r => setTimeout(r, 25));
    flush(1);
}
// They land outside `act`, where React asks for the frame that starts the fade in
// a task of its own: let that run, then draw the fade to its end.
await new Promise(r => setTimeout(r, 50));
flush(60);

const canvas = window.document.querySelector('canvas');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const snapshot = () => ({
    arcs: rec.arcs.slice(), texts: rec.texts.slice(), segs: rec.segs.slice(),
    strokes: rec.strokes.slice(), fills: rec.fills.slice(),
});
const reset = () => {
    rec.arcs.length = 0; rec.texts.length = 0; rec.segs.length = 0;
    rec.strokes.length = 0; rec.fills.length = 0;
};

const pointer = (type, x, y, extra = {}) => globalThis.__act(() => canvas.dispatchEvent(
    new PointerEventPolyfill(type, { clientX: x, clientY: y, bubbles: true, ...extra })));
const wheel = (dy, x, y) => {
    const e = new window.Event('wheel', { bubbles: true, cancelable: true });
    Object.assign(e, { deltaY: dy, deltaMode: 0, clientX: x, clientY: y });
    globalThis.__act(() => canvas.dispatchEvent(e));
};
/** The wheel turn that takes the zoom from where it is to `k` (the renderer's
 *  own rate: a notch multiplies the zoom by `exp(-deltaY × 0.0015)`). */
const wheelTo = (k, x, y) => wheel(-Math.log(k / cam().k) / 0.0015, x, y);
/** The camera, as the renderer reports it. */
const cam = () => handle.ref.current.camera();
/** A clean frame at the settled camera: nothing in flight, nothing half-faded. */
const settle = () => {
    flush(120);
    reset();
    pointer('pointermove', 3, 3);
    flush(3);
    return snapshot();
};
/** Back to the opening view, and a clean frame of it. */
const home = () => {
    globalThis.__act(() => handle.ref.current.reset());
    return settle();
};
/** What the card is answering ABOUT: `region`, `topic`, or nothing at all. */
const card = () => el.querySelector('[data-testid="atlas-card"]')?.dataset.kind ?? 'none';
/**
 * Each territory's colour. A territory is filled twice over one path, bare
 * ground and then its colour at however present it is, so its colour is the
 * second of two fills over the same outline — which nothing else on the map is.
 */
const landColours = (snap) => {
    const samePath = (a, b) => !!a && !!b && a.n === b.n && a.x0 === b.x0 && a.y0 === b.y0;
    const land = snap.fills.filter(f => f.rule === 'evenodd' && f.n > 8);
    // The land is the shallowest clip any even-odd fill is made in; a city is
    // one clip deeper, inside its country.
    const depth = Math.min(...land.map(f => f.clips));
    // …and a bare-ground fill is the one with the same path filled right after it.
    return land.filter(f => f.clips === depth && !samePath(f, snap.fills[snap.fills.indexOf(f) + 1]));
};
/** A region's name as drawn, and the region it names. Names wrap and shorten
 *  (`…`), so a drawn line is matched as the start of a label. The biggest
 *  region's when it is there: the most ground around its name. */
const regionLabel = (snap) => {
    const named = snap.texts.map(t => {
        const stem = t.t.replace(/…$/, '');
        const region = stem.length > 3 ? atlas.regions.find(r => (r.label || '').startsWith(stem)) : null;
        return region ? { x: t.x, y: t.y, region } : null;
    }).filter(Boolean);
    return named.sort((a, b) => b.region.size - a.region.size)[0] || null;
};
/** How far the MAP moved between two frames: the shift most of its circles
 *  agree on, or most of its names while no circle is out. */
const mapShift = (a, b) => {
    // A snapshot can hold several frames; the last one is where the map is.
    const circles = (snap) => {
        const all = snap.arcs.filter(c => c.frame && c.r > 2 && c.r < 12);
        const last = Math.max(...all.map(c => c.frame));
        return all.filter(c => c.frame === last);
    };
    let pairs = circles(a).flatMap(p => circles(b).map(q => ({ dx: q.x - p.x, dy: q.y - p.y })));
    if (!pairs.length) pairs = a.texts.flatMap(p => b.texts.filter(q => q.t === p.t).map(q => ({ dx: q.x - p.x, dy: q.y - p.y })));
    const agree = (s) => pairs.filter(o => Math.hypot(o.dx - s.dx, o.dy - s.dy) < 1.5).length;
    return pairs.map(s => ({ ...s, n: agree(s) })).sort((x, y) => y.n - x.n)[0] ?? null;
};
const inFrame = (p, m = 0) => p.x > -m && p.x < 900 + m && p.y > -m && p.y < 600 + m;

console.log(`\n--- the map draws (${atlas.regions.length} regions, ${atlas.stats.mapped} topics) ---`);
check('the canvas mounted', !!canvas);
check('the cities have come in and the map is at rest, asking for no more frames',
    handle.ref.current.citiesSettled() && handle.ref.current.settled() && rafQueue.length === 0,
    `${rafQueue.length} frames asked for`);
const first = settle();
// The whole sheet is in frame at the opening view, so every territory is.
check('every region is drawn as land', landColours(first).length >= atlas.regions.length - 5,
    `${landColours(first).length} territories painted for ${atlas.regions.length} regions`);
check('region names are drawn', first.texts.length > 3, `${first.texts.length} labels`);
check('no label is drawn on top of another', (() => {
    // Re-derive the collision test from the drawn output: no two label boxes
    // may overlap. The box height is the LINE height (0.85 + 0.31 = 1.16 x
    // size), not a guess around the baseline: a name that wraps to two lines
    // is two fillText calls one line apart, and a taller box makes a label
    // overlap itself and reports a collision that is not there.
    const boxes = first.texts.map(t => ({
        x0: t.x - (t.t.length * 6.2) / 2 - 3, x1: t.x + (t.t.length * 6.2) / 2 + 3,
        y0: t.y - t.size * 0.85, y1: t.y + t.size * 0.31,
    }));
    for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
            const a = boxes[i], b = boxes[j];
            // EPS, because the two lines of one wrapped name abut EXACTLY, and
            // in floating point "exactly" lands either side of the boundary at
            // random. A tenth of a pixel of contact is not an overlap.
            const EPS = 0.5;
            if (a.x0 < b.x1 - EPS && a.x1 > b.x0 + EPS && a.y0 < b.y1 - EPS && a.y1 > b.y0 + EPS) {
                if (process.env.DBG) console.log('   overlap:', JSON.stringify(first.texts[i]), JSON.stringify(first.texts[j]));
                return false;
            }
        }
    }
    return true;
})());
check('every drawn label is inside the frame',
    first.texts.every(t => t.x > -200 && t.x < 1100 && t.y > -60 && t.y < 660));

console.log('\n--- it moves ---');
pointer('pointerdown', 450, 300);
pointer('pointermove', 250, 200);
pointer('pointerup', 250, 200);
const panned = settle();
const dragShift = mapShift(first, panned);
check('dragging pans the map', !!dragShift && Math.hypot(dragShift.dx, dragShift.dy) > 100,
    dragShift ? `moved ${Math.hypot(dragShift.dx, dragShift.dy).toFixed(0)}px` : 'nothing drawn in both frames');
check('a drag does NOT select anything (it is a pan, not a click)', selections.length === 0,
    JSON.stringify(selections));

console.log('\n--- it zooms ---');
const kBefore = cam().k;
wheel(-600, 450, 300);
flush(4);
check('the wheel zooms in', cam().k > kBefore * 1.5,
    `k ${kBefore.toFixed(2)} → ${cam().k.toFixed(2)}`);

// Fly to a real region, then come in far enough that its topics must appear: a
// fly-to on the sheet comes close enough to see the country and no closer.
const biggest = [...atlas.regions].sort((a, b) => b.size - a.size)[0];
globalThis.__act(() => handle.ref.current.flyTo(biggest.id));
flush(120);
wheelTo(8, 450, 300);
const deep = settle();
const deepDots = deep.arcs.filter(a => a.r > 1 && inFrame(a));
check('zooming into a region reveals its individual topics',
    deepDots.length >= Math.min(biggest.size, 4),
    `${biggest.label} holds ${biggest.size} topics; ${deepDots.length} dots in frame at k=${cam().k.toFixed(1)}`);
check('topic names appear once the dots are big enough to name',
    deep.texts.some(t => biggest.topics.some(tp => tp.title.startsWith(t.t.replace(/…$/, '')))),
    `${deep.texts.length} labels: ${deep.texts.slice(0, 3).map(t => t.t).join(' | ')}`);
check('every topic is packed INSIDE its own region',
    atlas.regions.every(r => r.topics.every(t =>
        Math.hypot(t.x - r.x, t.y - r.y) <= r.radius + 1e-6)));

// ---- a hover asks about ONE layer ---------------------------------------
//
// Zoomed in among a region's topics, the pointer spends half its time between
// dots, and every one of those in-between frames must not answer with the
// REGION's card — a panel over the topics, appearing and vanishing at
// dot → gap → dot. The country down there is scenery; the topics are the layer.
//
// Read off the DOM rather than the canvas, because the card IS the DOM.
console.log('\n--- a hover asks about the layer the reader is in ---');
{
    const middle = { x: 450, y: 300 };
    const dots = deepDots
        .filter(a => a.x > 20 && a.x < 880 && a.y > 20 && a.y < 580)
        .sort((a, b) => Math.hypot(a.x - middle.x, a.y - middle.y) - Math.hypot(b.x - middle.x, b.y - middle.y));
    check('there are topic dots to point at', dots.length > 3, `${dots.length} dots`);
    // Places near the middle that are NOT by a dot: the ground the pointer
    // crosses. Taken from the drawn frame, so these are real gaps in the real
    // picture rather than places the harness believes are empty.
    const gaps = (() => {
        const found = [];
        for (let ring = 30; ring <= 260; ring += 20) {
            for (let a = 0; a < 360; a += 11) {
                const x = middle.x + Math.cos(a * Math.PI / 180) * ring;
                const y = middle.y + Math.sin(a * Math.PI / 180) * ring;
                if (x < 20 || x > 880 || y < 20 || y > 580) continue;
                if (dots.every(d => Math.hypot(d.x - x, d.y - y) > 26)) found.push({ x, y });
            }
        }
        return found.filter((_, i) => i % 4 === 0);
    })();
    if (dots.length) {
        pointer('pointermove', dots[0].x, dots[0].y);
        flush(3);
        check('hovering a topic still opens its card', card() === 'topic', `card is ${card()}`);
        // Every dot, not only the one in the middle: with the cities built a
        // dot sits in its city, out towards the coast and past the region's
        // cap, and a pick that looked only as far as the cap missed them.
        const misses = dots.filter(d => {
            pointer('pointermove', d.x, d.y);
            flush(2);
            return card() !== 'topic';
        });
        check('every topic dot in the frame answers a hover with its card', misses.length === 0,
            `${misses.length} of ${dots.length} dots answer nothing`);
        // Pointing is not rearranging: with a card of a real size open, each name
        // is where it was, and only one the card would cut is left out.
        const size = { offsetWidth: 150, offsetHeight: 90 };
        const was = {};
        for (const [key, px] of Object.entries(size)) {
            was[key] = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, key);
            Object.defineProperty(window.HTMLElement.prototype, key, { configurable: true,
                get() { return this.dataset?.testid === 'atlas-card' ? px : was[key].get.call(this); } });
        }
        // Every frame from the pointer's arrival on: a name on its way to a new place counts.
        const names = (at) => {
            pointer('pointermove', at.x, at.y);
            flush(40);
            return [...new Set(snapshot().texts.map(t => `${t.t} ${Math.round(t.x)},${Math.round(t.y)}`))];
        };
        const calm = new Set((() => { pointer('pointermove', dots[0].x, dots[0].y); flush(60); reset(); return names({ x: 3, y: 3 }); })());
        const moved = [], hidden = [];
        for (const d of dots.slice(0, 8)) {
            pointer('pointermove', 3, 3);
            flush(40);
            reset();
            const now = names(d);
            moved.push(...now.filter(t => !calm.has(t)));
            hidden.push(calm.size - now.length);
        }
        for (const key of Object.keys(size)) Object.defineProperty(window.HTMLElement.prototype, key, was[key]);
        check('pointing at a topic moves no name on the map', calm.size > 5 && moved.length === 0,
            `${moved.length} moved: ${[...new Set(moved)].slice(0, 4).join(' | ')}`);
        check('…and leaves out only what its card covers', Math.max(...hidden) > 0 && Math.max(...hidden) < calm.size / 2,
            `${hidden.join(', ')} of ${calm.size} left out`);
    }
    // A topic is its city, so the ground away from its middle is the topic too;
    // the sea is nothing. Never the country, which is scenery at this zoom.
    const over = gaps.map(g => { pointer('pointermove', g.x, g.y); flush(2); return card(); });
    const said = (kind) => over.filter(k => k === kind).length;
    check('hovering a city away from its middle opens its topic\'s card',
        gaps.length > 10 && said('topic') > gaps.length / 2,
        `${said('topic')} of ${gaps.length} places, ${said('none')} nothing`);
    check('…and never the country\'s', said('region') === 0, `${said('region')} did`);
    // …and zoomed out, where the countries ARE the layer, the region's card is
    // exactly what a hover should give.
    const out = home();
    const name = regionLabel(out);
    if (name) {
        pointer('pointermove', name.x, name.y);
        flush(3);
    }
    check('zoomed out, hovering a region opens its card', !!name && card() === 'region',
        name ? `card is ${card()} over "${name.region.label}"` : 'no region name drawn');
    pointer('pointermove', 3, 3);
    flush(3);
}

console.log('\n--- topic names arrive by fading, never in one frame ---');
// Reported from a phone: "the main blobs' names fade out slow, nice — the small
// blobs' text appears in an instant, wrong". Zoom in one jump (a wheel notch is
// instant, exactly like a pinch), then walk the frames: the names must climb,
// not appear.
const isTopicName = (t) => t.weight < 700 && atlas.regions.some(r => r.topics.some(
    tp => tp.title.startsWith(t.t.replace(/…$/, '')) && t.t.length > 3));
const nameAlphas = () => snapshot().texts.filter(isTopicName).map(t => t.a);
// Zoom AT a country's name: the sheet keeps the ground under the pointer where
// it is, so its topics come in around it instead of the gap between countries.
const fitted = home();
const zoomAt = regionLabel(fitted);
check('the opening view names its countries', !!zoomAt, `${fitted.texts.length} labels`);
reset();
// One notch, past the end of the topics' fade-in — instant, exactly like a
// pinch, which is the state the fade has to survive.
wheelTo(8, zoomAt?.x ?? 450, zoomAt?.y ?? 300);
const arrival = [];
// Under half a second: the countries' names go first.
for (let i = 0; i < 28; i++) {
    reset();
    flush(1);
    const alphas = nameAlphas();
    arrival.push(alphas.length ? Math.max(...alphas) : 0);
}
const firstDrawn = arrival.findIndex(a => a > 0);
const settled = Math.max(...arrival);
check('the names do turn up', firstDrawn >= 0 && settled > 0.5,
    `frames: ${arrival.map(a => a.toFixed(2)).join(' ')}`);
check('the first frame that shows one shows it FAINT, not finished',
    firstDrawn >= 0 && arrival[firstDrawn] < settled * 0.5,
    `first ${arrival[firstDrawn]?.toFixed(2)} vs settled ${settled.toFixed(2)}`);
check('and it climbs over several frames',
    arrival.filter((a, i) => i > 0 && a > arrival[i - 1] + 0.01).length >= 3,
    `frames: ${arrival.map(a => a.toFixed(2)).join(' ')}`);

// And it must actually STOP. The draw loop is on demand; a fade that never
// converges holds it open at 60Hz for as long as the map is on screen, which on
// a phone is a battery bug rather than a visual one.
flush(90);
const paintedBefore = rec.rects;
flush(12);
check('a settled map is not still repainting', rec.rects === paintedBefore,
    `${rec.rects - paintedBefore} surface fills over 12 frames with nothing happening`);

console.log('\n--- it selects ---');
{
    const out = home();
    const name = regionLabel(out);
    if (name) {
        pointer('pointerdown', name.x, name.y);
        pointer('pointerup', name.x, name.y);
        flush(4);
    }
    check('clicking a country selects that region', !!name && selections.at(-1) === name.region.id,
        name ? `expected ${name.region.id} (${name.region.label}), got ${selections.at(-1)}` : 'no region name drawn');
    // The corner is off the sheet at the opening view: nothing there to select.
    pointer('pointerdown', 8, 8);
    pointer('pointerup', 8, 8);
    flush(2);
    check('clicking off the land clears the selection', selections.at(-1) === null,
        `got ${selections.at(-1)}`);
}

console.log('\n--- keyboard ---');
{
    const before = cam();
    globalThis.__act(() => canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    flush(40);
    check('arrow keys move the map', Math.abs(cam().yaw - before.yaw) > 1e-3,
        `yaw ${before.yaw.toFixed(3)} → ${cam().yaw.toFixed(3)}`);
}

console.log('\n--- controls ---');
const buttons = [...window.document.querySelectorAll('button')];
const named = (re) => buttons.find(b => re.test(b.getAttribute('aria-label') || ''));
check('zoom in, zoom out, fit and full screen are all real buttons',
    !!named(/^Zoom in$/) && !!named(/^Zoom out$/) && !!named(/^Fit/) && !!named(/^Full screen$/),
    buttons.map(b => b.getAttribute('aria-label')).join(' | '));
check('every control clears the 44px touch-target floor',
    buttons.filter(b => /Zoom|Fit|Full screen/.test(b.getAttribute('aria-label') || ''))
        .every(b => /w-11/.test(b.className) && /h-11/.test(b.className)));
check('the controls sit at the BOTTOM of the map, clear of the region names', (() => {
    // The box that places them: the nearest positioned ancestor of the cluster
    // (`MapOverlay`'s bottom strip, which it shares with the player).
    let panel = named(/^Zoom in$/)?.parentElement;
    while (panel && !/\babsolute\b/.test(panel.className)) panel = panel.parentElement;
    return !!panel && /bottom-3/.test(panel.className) && !/top-3/.test(panel.className);
})());
globalThis.__act(() => named(/^Full screen$/).dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
check('the full-screen button reports back to the page that owns the layout', fsToggles === 1,
    `${fsToggles} toggles`);
globalThis.__act(() => canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'f', bubbles: true })));
check('and "f" does the same from the keyboard', fsToggles === 2, `${fsToggles} toggles`);

const renderWith = (props) => globalThis.__act(() => handle.root.render(globalThis.__element({
    ...sheetProps, ref: handle.ref, ...props,
})));

console.log('\n--- a press of + or - ---');
// One zoom, not a cut: soft at its first frame, there in a fifth of a second, and presses that
// come faster than that add up to one longer zoom, never a queue of them.
{
    home();
    const press = (re) => globalThis.__act(() => named(re).dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
    const run = (n) => Array.from({ length: n }, () => { flush(1); return cam().k; });
    idle(5000);
    const k0 = cam().k;
    press(/^Zoom in$/);
    const ks = [k0, ...run(30)];
    const most = Math.max(...ks.slice(1).map((k, i) => k / ks[i]));
    check('a press of + is a zoom, not a cut', most < 1.08 && ks.every((k, i) => !i || k >= ks[i - 1] - 1e-9), `x${most.toFixed(3)} in a frame at most`);
    check('…there in about a fifth of a second', Math.log(ks[14] / k0) > 0.9 * Math.log(1.4) && Math.abs(ks.at(-1) / k0 - 1.4) < 1e-6, `x${(ks[14] / k0).toFixed(3)} after 13 frames, x${(ks.at(-1) / k0).toFixed(3)} in the end`);
    home(); idle(5000);
    for (let i = 0; i < 3; i++) { press(/^Zoom in$/); run(3); }
    const after = run(24);
    check('three quick presses add up, and end as soon as one does', Math.abs(after.at(-1) / k0 - 1.4 ** 3) < 1e-6 && after[15] / k0 > 1.4 ** 3 * 0.96, `x${(after[15] / k0).toFixed(3)} 16 frames after the last, x${(after.at(-1) / k0).toFixed(3)} in the end`);
    press(/^Zoom in$/); run(2); press(/^Zoom out$/); run(40);
    check('…and one the other way takes it back', Math.abs(cam().k / k0 - 1.4 ** 3) < 1e-6, `x${(cam().k / k0).toFixed(3)}`);
    const stood = cam().k;
    press(/^Zoom in$/); press(/^Zoom out$/);
    check('…also before the first has moved', run(30).every(k => Math.abs(k / stood - 1) < 1e-3), `x${(cam().k / stood).toFixed(3)}`);
    press(/^Zoom out$/); flush(1);
    for (let i = 0; i < 6; i++) { idle(300); flush(1); }
    check('a screen that draws three times a second gets there too', Math.abs(cam().k / stood - 1 / 1.4) < 1e-3, `x${(cam().k / stood).toFixed(3)}`);
    for (let i = 0; i < 30; i++) press(/^Zoom in$/);
    run(60);
    const top = cam().k;
    home(); idle(5000);
    // While they are still under way: at rest nothing saved up would be left to see.
    for (let i = 0; i < 30; i++) press(/^Zoom in$/);
    run(4); press(/^Zoom out$/); run(60);
    check('presses past the end are not saved up', Math.abs(cam().k / top - 1 / 1.4) < 1e-6, `from ${top.toFixed(2)} to ${cam().k.toFixed(2)}`);
    home(); idle(5000);
    for (let i = 0; i < 3; i++) press(/^Zoom in$/);
    run(4);
    const left = cam().k;
    const key = (k) => globalThis.__act(() => canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true })));
    key('0');
    const back = run(120);
    check('the whole map asked for mid-press never zooms in first', left > k0 * 1.1 && Math.max(...back) <= left * 1.001 && Math.abs(back.at(-1) / k0 - 1) < 1e-3, `x${(left / k0).toFixed(3)}, then x${(Math.max(...back) / k0).toFixed(3)} at most`);
    home(); idle(5000);
    const yaw0 = cam().yaw;
    press(/^Zoom in$/); run(3); key('ArrowRight'); run(30);
    check('an arrow lets the zoom under way finish', Math.abs(cam().k / k0 - 1.4) < 1e-6 && Math.abs(cam().yaw - yaw0) > 1e-3, `x${(cam().k / k0).toFixed(3)}`);
    press(/^Zoom in$/); run(3); pointer('pointerdown', 300, 300); const caught = cam().k; run(20);
    check('a hand on the map stops it there', Math.abs(cam().k - caught) < 1e-9);
    pointer('pointermove', 320, 300); pointer('pointerup', 320, 300);
    // Close in, where topics are named.
    const at = regionLabel(home());
    wheelTo(8, at?.x ?? 450, at?.y ?? 300); flush(120);
    const lit = () => { reset(); flush(1); return snapshot().texts.filter(isTopicName).filter(t => t.a > 0.8).length; };
    pointer('pointermove', 3, 3); // At rest nothing is drawn until something asks.
    const named0 = lit();
    press(/^Zoom out$/);
    const during = Array.from({ length: 14 }, lit);
    check('the topics keep their names while it zooms', named0 > 0 && Math.min(...during) >= named0 / 2, `${named0} at rest, ${Math.min(...during)} at the fewest`);
    home();

    // Terra, and a reader who asked for less motion.
    for (const less of [false, true]) {
        if (less) window.document.documentElement.setAttribute('data-motion', 'reduce');
        const box = window.document.createElement('div');
        box.style.width = '900px'; box.style.height = '600px';
        window.document.body.appendChild(box);
        const g = globalThis.__mountGlobe(box, sheetProps);
        flush(60);
        const k = g.ref.current.camera().k;
        globalThis.__act(() => [...box.querySelectorAll('button')].find(b => /^Zoom in$/.test(b.getAttribute('aria-label') ?? ''))
            .dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
        flush(2);
        const soon = g.ref.current.camera().k / k;
        flush(40);
        const end = g.ref.current.camera().k / k;
        check(less ? 'with less motion asked for, a press is there at once' : 'Terra zooms the same way',
            Math.abs(end - 1.4) < 1e-3 && (less ? Math.abs(soon - 1.4) < 1e-3 : soon < 1.15), `x${soon.toFixed(3)} after two frames, x${end.toFixed(3)} in the end`);
        globalThis.__act(() => g.root.unmount());
        box.remove();
        window.document.documentElement.removeAttribute('data-motion');
    }
}

console.log('\n--- search lights up the map ---');
// A search must HIGHLIGHT rather than filter: a map that deletes everything you
// did not search for stops being a map, and "where is this in my library" is
// exactly the question being asked.
{
    const target = atlas.regions.find(r => r.size >= 5);
    const matchIds = new Set(target.topics.slice(0, 2).map(t => t.id));
    renderWith({ matches: matchIds });
    const searched = home();
    const land = landColours(searched);
    check('every region is still drawn while searching',
        land.length >= atlas.regions.length - 5,
        `${land.length} territories for ${atlas.regions.length} regions`);
    check('non-matching regions are dimmed rather than removed',
        land.some(f => f.a < 0.3) && land.some(f => f.a > 0.8),
        `alphas ${Math.min(...land.map(f => f.a)).toFixed(2)}..${Math.max(...land.map(f => f.a)).toFixed(2)}`);
    // What was found shows its circle in a country that is still closed, and
    // pointing at it has to answer with the topic, not the country round it.
    const found = searched.arcs.filter(a => a.r > 2 && a.r < 12 && a.a > 0.5 && inFrame(a));
    const said = found.map(a => { pointer('pointermove', a.x, a.y); flush(2); return card(); });
    check('…and none of them is under a country\'s name', new Set(found.map(a => `${a.x | 0} ${a.y | 0}`)).size >= matchIds.size, `${found.length} for ${matchIds.size} found circles are seen`);
    check('zoomed out, a topic the search found answers a hover itself', said.length > 0 && said.every(k => k === 'topic'),
        `${said.length} found circles say ${said.join(', ')}`);
    pointer('pointermove', 3, 3);
    // A country the search found nothing in has no circles to make room for, so
    // its name keeps the size it had.
    const sizes = (snap) => new Map(snap.texts.filter(t => t.weight >= 700 && !target.label.includes(t.t)).map(t => [t.t, t.size]));
    renderWith({ matches: null });
    const calm = sizes(home());
    const shrunk = [...sizes(searched)].filter(([name, size]) => calm.has(name) && calm.get(name) !== size);
    check('…and the names of the countries it found nothing in keep their size', calm.size > 3 && shrunk.length === 0,
        `${shrunk.length} of ${calm.size}: ${shrunk.slice(0, 4).map(([n, s]) => `${n} ${calm.get(n)} to ${s}`).join(', ')}`);
}

console.log('\n--- a country\'s name rides its land ---');
// Reported from a clip: "all the titles of countries jump around constantly with
// even small smooth movements". Under a hand moving at one speed a thing on the
// land moves by nearly the same step every frame; a name that looks for a better
// place takes one step that is nothing like the last.
{
    const countries = (snap) => new Map(snap.texts.filter(t => t.weight >= 700).map(t => [t.t, t]));
    /** Every name through these moves, one drawn frame each: its worst change of
     *  step, and whether it ever went and came back. */
    const ride = (moves) => {
        const frames = moves.map(move => { reset(); move(); flush(1); return countries(snapshot()); });
        let worst = 0, who = '', seen = 0, back = 0;
        for (const name of new Set(frames.flatMap(f => [...f.keys()]))) {
            const at = frames.map(f => f.get(name));
            for (let i = 2; i < at.length; i++) {
                if (at[i] && !at[i - 1] && at.slice(0, i - 1).some(Boolean)) back++;
                if (!at[i] || !at[i - 1] || !at[i - 2]) continue;
                seen++;
                const jump = Math.hypot(at[i].x - 2 * at[i - 1].x + at[i - 2].x, at[i].y - 2 * at[i - 1].y + at[i - 2].y);
                if (jump > worst) { worst = jump; who = name; }
            }
        }
        return { worst, who, seen, back };
    };
    const told = (r) => `${r.worst.toFixed(2)} px at most (${r.who}), ${r.back} came back, ${r.seen} steps`;
    home();
    wheelTo(1.6, 450, 300);
    settle();
    pointer('pointerdown', 450, 300);
    // Past the first pixels, where a press is not a drag yet, and up to speed.
    for (let i = 1; i < 6; i++) { pointer('pointermove', 450 - i * 2, 300 - i * 0.5); flush(1); }
    const drag = ride(Array.from({ length: 80 }, (_, i) => () => pointer('pointermove', 438 - i * 2, 297 - i * 0.5)));
    pointer('pointerup', 280, 257.5);
    check('dragged slowly, no country\'s name takes a step of its own', drag.seen > 80 && drag.worst < 0.5 && !drag.back, told(drag));
    home();
    const zoom = ride(Array.from({ length: 30 }, () => () => wheel(-14, 450, 300)));
    check('…nor through a slow zoom', zoom.seen > 50 && zoom.worst < 3 && !zoom.back, told(zoom));

    home();
    const opening = countries(settle()).size;
    check('the opening view names its countries', opening >= 5, `${opening} names`);

    // A name at the frame's edge is there whole or not at all.
    const cut = [];
    let nearEdge = 0;
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        home();
        wheelTo(1.6, 450, 300);
        settle();
        for (let i = 0; i < 12; i++) {
            pointer('pointerdown', 450, 300);
            for (let j = 1; j <= 4; j++) { pointer('pointermove', 450 + dx * j * 7, 300 + dy * j * 7); flush(1); }
            pointer('pointerup', 450 + dx * 28, 300 + dy * 28);
            flush(120);
            await new Promise(r => setTimeout(r, 80));
            for (const t of settle().texts.filter(t => t.weight >= 700 && t.a > 0.05)) {
                // The recorder's letters are 6.2 px wide.
                const room = Math.min(t.x - t.t.length * 3.1, 900 - t.x - t.t.length * 3.1, t.y - t.size * 0.7, 600 - t.y);
                if (room < 0) cut.push(`${t.t} by ${(-room).toFixed(1)}`);
                if (room < 40) nearEdge++;
            }
        }
    }
    check('no country\'s name is cut by the edge of the map', nearEdge > 10 && !cut.length, `${nearEdge} near an edge; cut: ${cut.slice(0, 4).join(', ')}`);

    // "When we are zoomed in and see names of cities, the names of countries
    // should not be visible": at any zoom one of the two is on the map, never both.
    const both = [], none = [];
    let open = 0, shut = 0;
    for (const pick of [null, biggest.id]) {
        renderWith({ selectedId: pick });
        home();
        for (let k = 1; k <= 8; k *= 1.18) {
            wheelTo(k, 450, 300);
            // The last of a fade runs on the map's own timer, a real one.
            flush(120);
            await new Promise(r => setTimeout(r, 80));
            const snap = settle(), cities = snap.texts.filter(isTopicName).length, lands = countries(snap).size;
            if (cities && lands) both.push(`${k.toFixed(1)}: ${[...countries(snap).keys()].join(', ')}`);
            if (cities) open++; else if (lands) shut++; else none.push(k.toFixed(1));
        }
    }
    renderWith({});
    check('with the cities\' names on the map no country\'s is, picked or not', open > 5 && shut > 5 && !both.length, both.join(' | '));
    check('…and far out it is the countries that are named', none.length <= 2, `no name at all at ${none.join(', ')}`);
    home();
}

console.log('\n--- a fresh copy of the atlas leaves the camera where the reader put it ---');
// The page shows the cached atlas, then the fresh one; a rename hands over a new
// regions array too. Same places, new objects: a camera the reader has dragged
// must stay put, rather than snap back to the opening view. A fresh mount, so
// nothing earlier in this file has moved the camera already.
{
    const el3 = window.document.createElement('div');
    el3.style.width = '900px'; el3.style.height = '600px';
    window.document.body.appendChild(el3);
    const sheet = globalThis.__mountAtlas(el3, sheetProps);
    flush(10);
    const c3 = el3.querySelector('canvas');
    const press = (type, x, y) => globalThis.__act(() => c3.dispatchEvent(
        new PointerEventPolyfill(type, { clientX: x, clientY: y, bubbles: true })));
    press('pointerdown', 450, 300);
    press('pointermove', 330, 250);
    press('pointerup', 330, 250);
    flush(10);
    const dragged = sheet.ref.current.camera();
    globalThis.__act(() => sheet.root.render(globalThis.__element({
        ...sheetProps, ref: sheet.ref, regions: atlas.regions.map(r => ({ ...r })),
    })));
    flush(10);
    // Finding every name's place again takes longer than one frame may: none
    // goes meanwhile, and none moves.
    const clock = performance.now, named3 = () => new Map(snapshot().texts.filter(t => t.weight >= 700).map(t => [t.t, t]));
    flush(60); reset(); flush(1); press('pointermove', 331, 251); flush(1);
    const stood = named3(), gone = [];
    let ticks = 0;
    performance.now = () => clock() + (ticks += 2);
    globalThis.__act(() => sheet.root.render(globalThis.__element({
        ...sheetProps, ref: sheet.ref, regions: atlas.regions.map(r => ({ ...r, topics: r.topics.map(t => ({ ...t })) })),
    })));
    for (let i = 0; i < 20; i++) {
        reset(); flush(1);
        const now = named3();
        if (snapshot().fills.length) for (const [t, was] of stood) {
            const is = now.get(t);
            if (!is || is.a < was.a - 0.01 || Math.hypot(is.x - was.x, is.y - was.y) > 0.01) gone.push(`${t} on frame ${i}`);
        }
    }
    performance.now = clock;
    check('…nor takes a country\'s name off the map or moves it', stood.size > 2 && !gone.length, `${stood.size} names; ${gone.slice(0, 4).join(', ')}`);
    // A rebuild numbers the regions afresh, on a map that is close in at the time.
    const kept3 = sheet.ref.current.camera();
    const near = (by) => { const e = new window.Event('wheel', { bubbles: true, cancelable: true }); Object.assign(e, { deltaY: -Math.log(by) / 0.0015, deltaMode: 0, clientX: 450, clientY: 300 }); globalThis.__act(() => c3.dispatchEvent(e)); };
    const rest3 = async () => { for (let i = 0; i < 4; i++) { flush(60); await new Promise(r => setTimeout(r, 260)); } flush(60); reset(); press('pointermove', 5 + Math.random(), 5); flush(1); return snapshot(); };
    near(6);
    const closeIn = (await rest3()).texts.filter(isTopicName).length;
    const renumbered = atlas.regions.map(r => ({ ...r, id: r.id + 5000, topics: r.topics.map(t => ({ ...t, ...('regionId' in t ? { regionId: r.id + 5000 } : {}) })) }));
    globalThis.__act(() => sheet.root.render(globalThis.__element({ ...sheetProps, ref: sheet.ref, regions: renumbered })));
    flush(10);
    near(1 / 6);
    const farOut = (await rest3()).texts.filter(t => t.weight >= 700).length;
    check('a rebuild that numbers the regions afresh keeps the countries\' names', closeIn > 0 && farOut > 2, `${closeIn} topics named close in, ${farOut} countries far out`);
    const after = kept3;
    check('a new copy of the same atlas does not send a dragged camera home',
        Math.abs(after.yaw - dragged.yaw) < 1e-6 && Math.abs(after.pitch - dragged.pitch) < 1e-6,
        `yaw ${dragged.yaw.toFixed(3)} → ${after.yaw.toFixed(3)}, pitch ${dragged.pitch.toFixed(3)} → ${after.pitch.toFixed(3)}`);
    globalThis.__act(() => sheet.root.unmount());
    el3.remove();
}

console.log('\n--- tracing a course across the map ---');
// The paths layer answers the one question the atlas deliberately cannot: the
// map groups by MEANING, so a course is scattered across it and nothing says
// how that course runs or how far the learner has got. Every fault in it is a
// picture, so what is asserted here is where the strokes actually landed.
const courses = globalThis.__coursePaths.listCourses(atlas.regions);
const traceable = [...courses].sort((a, b) => b.finished - a.finished)[0];
const trace = globalThis.__coursePaths.traceCourse(atlas.regions, traceable.id);
console.log(`  tracing "${traceable.name}": ${traceable.topics} topics, ${trace.journey.length} finished`);

/** How many circles on the frame are filled as proven, all the way round and out
 *  to the rim. Every circle is filled faintly first, and that is its whole size:
 *  half of one, and one a replay is still filling, wear the same colour. */
const PROVEN = globalThis.__proofColor(undefined, 'mastery', sheetProps.accent, true);
const fullOnes = (snap) => snap.fills.filter((f, i) => {
    const whole = snap.fills[i - 1]?.disc;
    return f.f === PROVEN && f.a > 0.5 && f.disc && whole && f.disc.sweep > Math.PI * 2 - 1e-6
        && Math.hypot(whole.x - f.disc.x, whole.y - f.disc.y) < 1e-6 && f.disc.r > whole.r * 0.99;
});
const fullCircles = (snap) => fullOnes(snap).length;
const fullAt = (snap, p) => fullOnes(snap).some(f => Math.hypot(f.disc.x - p.x, f.disc.y - p.y) < 2.5);
/** Is this point under a name? A name's lines share one middle, and its block is
 *  as wide as the widest: a circle under it steps aside. */
const underName = (snap, p) => snap.texts.some(t => {
    const block = snap.texts.filter(o => Math.abs(o.x - t.x) < 0.01 && o.size === t.size && Math.abs(o.y - t.y) < t.size * 1.2);
    const half = Math.max(...block.map(o => o.t.length)) * 6.2 / 2 + 3;
    return Math.abs(p.x - t.x) < half + 6 && p.y > t.y - t.size - 6 && p.y < t.y + t.size * 0.31 + 6;
});
/** The walked route: every stroke in the page's ink. */
const inkOf = (snap) => snap.strokes.filter(s => s.s === INK);
const samePts = (a, b) => a.pts.length === b.pts.length
    && a.pts.every((p, i) => p.x === b.pts[i].x && p.y === b.pts[i].y);
/** From where a stroke starts to where it has got to. */
const away = (s) => (s ? Math.hypot(s.pts.at(-1).x - s.pts[0].x, s.pts.at(-1).y - s.pts[0].y) : 0);
/** Does every end of a leg that is on screen sit on a drawn dot? A leg that
 *  crosses the seam is drawn in two pieces, and its inner ends are the sheet's
 *  edges rather than topics, so only whole legs are asked. */
const endsOnDots = (snap) => {
    const onDot = (p) => snap.arcs.some(a => Math.hypot(a.x - p.x, a.y - p.y) < 2.5);
    const ends = inkOf(snap)
        .filter(s => !s.pts.slice(1).some(p => p.move))
        .flatMap(s => [s.pts[0], s.pts.at(-1)])
        .filter(p => inFrame(p));
    return { seen: ends.length, bare: ends.filter(p => !onDot(p)).length };
};
const frameCourse = () => {
    globalThis.__act(() => handle.ref.current.frameOnCourse(trace));
    return settle();
};

renderWith({ trace: null });
const untraced = home();
check('nothing is drawn in ink until a course is traced',
    inkOf(untraced).length === 0, `${inkOf(untraced).length} strokes`);

renderWith({ trace });
const framed = frameCourse();
check('tracing a course draws the route it walked', inkOf(framed).length > 0,
    `${inkOf(framed).length} strokes`);
check('framing the course puts every step of the route on screen',
    inkOf(framed).every(s => s.pts.every(p => inFrame(p, 1))),
    `${inkOf(framed).filter(s => !s.pts.every(p => inFrame(p, 1))).length} strokes leave the frame`);
{
    const { seen, bare } = endsOnDots(framed);
    check('every leg runs from one marked topic to the next', seen > 0 && bare === 0,
        `${bare} of ${seen} leg ends on screen are away from a dot`);
    // A picked course's countries are open from any distance, so each stop is
    // the topic's own circle, and one the walk has been to is a full one.
    const stops = inkOf(framed).flatMap(s => [s.pts[0], s.pts.at(-1)]);
    const full = stops.filter(p => fullAt(framed, p)), unmarked = stops.filter(p => !fullAt(framed, p) && !underName(framed, p));
    check('…and each stop on it is a full circle, however far out the course is framed',
        full.length === stops.length && unmarked.length === 0,
        `${full.length} of ${stops.length} leg ends on a full circle, ${unmarked.length} with neither a circle nor a name over them`);
}
{
    // …and in a frame so small that a country's cities are specks on it.
    resizeTo(150, 100);
    const small = frameCourse();
    const stops = inkOf(small).flatMap(s => [s.pts[0], s.pts.at(-1)]);
    const bare = stops.filter(p => !fullAt(small, p) && !underName(small, p));
    check('…in a frame too small for its cities as well', stops.length > 0 && fullCircles(small) > 0 && bare.length === 0,
        `${fullCircles(small)} full circles, ${bare.length} of ${stops.length} leg ends with neither a circle nor a name over them`);
    // What shows as a topic answers as one, and what cannot be seen is not painted.
    const deaf = fullOnes(small).filter(f => {
        pointer('pointermove', f.disc.x, f.disc.y);
        flush(2);
        return card() !== 'topic';
    });
    check('…and each of those circles answers a hover with its topic', deaf.length === 0,
        `${deaf.length} of ${fullCircles(small)} answer as something else`);
    const unseen = small.fills.filter(f => f.a < 0.01).length;
    check('…with no city painted that nobody can see', unseen === 0, `${unseen} of ${small.fills.length} fills`);
    // A search dims the circles it did not find; the walk keeps its marks.
    renderWith({ trace, matches: new Set([-1]) });
    const searched = frameCourse();
    const beads = searched.arcs.filter(a => a.f === INK);
    const lost = inkOf(searched).flatMap(s => [s.pts[0], s.pts.at(-1)])
        .filter(p => !beads.some(b => Math.hypot(b.x - p.x, b.y - p.y) < 2.5));
    check('…and a search leaves the walk its marks', beads.length > 0 && lost.length === 0,
        `${beads.length} marks, ${lost.length} leg ends without one`);
    renderWith({ trace });
    resizeTo(900, 600);
    frameCourse();
}
{
    const land = landColours(framed);
    check('the rest of the library is dimmed, not deleted',
        land.some(f => f.a < 0.35) && land.some(f => f.a > 0.6),
        `${land.length} territories, alphas ` +
        `${Math.min(...land.map(f => f.a)).toFixed(2)}..${Math.max(...land.map(f => f.a)).toFixed(2)}`);
}
// Age is drawn as presence: the newest step is solid, the oldest is a trace.
// It is the only thing that says which way the route runs.
check('the journey fades back into the past rather than being one flat line',
    trace.journey.length < 3
    || (inkOf(framed).some(s => s.a > 0.9) && inkOf(framed).some(s => s.a < 0.7)),
    `alphas ${Math.min(...inkOf(framed).map(s => s.a)).toFixed(2)}..${Math.max(...inkOf(framed).map(s => s.a)).toFixed(2)}`);
// The walked path is stroked twice — a halo in the paper's colour, then the ink
// over it — so every stroke of ink is IMMEDIATELY PRECEDED by a wider stroke in
// the paper's colour along exactly the same points.
check('every step of the journey is laid on a halo of the paper it crosses', (() => {
    const s = framed.strokes;
    const bare = s.filter((x, i) => x.s === INK
        && !(i > 0 && s[i - 1].s === LIT && s[i - 1].w > x.w && samePts(s[i - 1], x)));
    return inkOf(framed).length > 0 && bare.length === 0;
})());
check('and the newest step is the heaviest stroke of ink on the map',
    trace.journey.length < 3
    || Math.max(...inkOf(framed).filter(s => s.a > 0.9).map(s => s.w))
    >= Math.max(...inkOf(framed).map(s => s.w)) - 1e-6);

// The same claim from somewhere else entirely: fly into one region the course
// reaches and come in close, and the ends of the strokes are still the dots of
// the same topics. A place that depended on the camera would show here.
{
    const byRegion = new Map();
    for (const id of trace.journey) {
        const r = trace.points.get(id).regionId;
        byRegion.set(r, (byRegion.get(r) ?? 0) + 1);
    }
    const busiest = [...byRegion.entries()].sort((a, b) => b[1] - a[1])[0];
    globalThis.__act(() => handle.ref.current.flyTo(busiest[0]));
    flush(120);
    wheelTo(8, 450, 300);
    const near = settle();
    const { seen, bare } = endsOnDots(near);
    check('zoomed in, the line still runs between the dots of those topics',
        seen > 0 && bare === 0, `${bare} of ${seen} leg ends on screen are away from a dot at k=${cam().k.toFixed(1)}`);
    frameCourse();
}

// The replay: step 1 is a single point, so no journey segment may be drawn yet.
renderWith({ trace, journeyStep: 1 });
const atStart = settle();
renderWith({ trace, journeyStep: trace.journey.length });
const atEnd = settle();
check('a replay at its first step draws no line at all',
    inkOf(atStart).length === 0, `${inkOf(atStart).length} strokes`);
check('a replay at its last step draws the whole path', (() => {
    renderWith({ trace, journeyStep: null });
    const whole = settle();
    return inkOf(whole).length === inkOf(atEnd).length && inkOf(atEnd).length > 0;
})(), 'the finished replay and the resting path disagree');
check('a replay fills the course\'s circles as it reaches them, not before',
    fullCircles(atStart) >= 1 && fullCircles(atStart) < fullCircles(atEnd),
    `${fullCircles(atStart)} full at its first step, ${fullCircles(atEnd)} at its last`);
{
    // A topic still under way is on the course and never on its route: while the
    // course replays it reads as not begun, in its circle and in its country's
    // colour alike. New hues are a new paint cache, so that frame is painted
    // from nothing: a colour kept from before the replay shows as a difference.
    const apart = atlas.regions.filter(r => !r.topics.some(t => trace.points.has(t.id))).slice(0, 3).map(r => r.id);
    const regions = atlas.regions.map(r => (apart.includes(r.id)
        ? { ...r, topics: r.topics.map(t => ({ ...t, status: 'in_progress' })) } : r));
    const inProgress = regions.filter(r => apart.includes(r.id));
    const anyPoint = [...trace.points.values()][0];
    const wider = { ...trace, points: new Map([...trace.points, ...inProgress.flatMap(r => r.topics.map(t => [t.id, anyPoint]))]) };
    const colours = (props) => { renderWith({ regions, trace: wider, ...props }); return landColours(settle()).map(f => f.f).join(' '); };
    const rest = colours({ journeyStep: null });
    const kept = colours({ journeyStep: 1 });
    const fresh = colours({ journeyStep: 1, hues: new Map(courseHueMap) });
    check('…and a country whose topics are only under way wears the same colour however the replay was started',
        inProgress.length > 0 && kept === fresh && kept !== rest,
        `${inProgress.length} such countries, ${kept === fresh ? 'same' : 'stale'} colours, ${kept === rest ? 'as before it' : 'changed by it'}`);
    renderWith({ trace, journeyStep: null });
}
{
    // What a search finds is shown wherever it is, a picked course or not.
    const outside = atlas.regions.find(r => r.size >= 3 && !r.topics.some(t => trace.points.has(t.id)));
    const marks = () => home().arcs.filter(a => a.r > 2 && a.r < 12 && a.a > 0.5 && inFrame(a));
    renderWith({ trace, journeyStep: null, matches: null });
    const route = marks();
    renderWith({ trace, journeyStep: null, matches: new Set(outside.topics.map(t => t.id)) });
    const seen = marks().filter(a => !route.some(b => Math.hypot(a.x - b.x, a.y - b.y) < 2)).length;
    check('with a course picked, a search still shows what it found outside it', seen > 0,
        `${seen} circles for ${outside.topics.length} topics found`);
    renderWith({ trace, journeyStep: null, matches: null });
}
check('the step on screen is named while the replay runs', (() => {
    renderWith({ trace, journeyStep: 2 });
    const mid = settle();
    const title = trace.points.get(trace.journey[1]).topic.title;
    return mid.texts.some(t => title.startsWith(t.t.replace(/…$/, '')) && t.t.length > 3);
})(), 'the current step has no label');

console.log('\n--- the replay flies, it does not cut ---');
// The thing a replay has to say is that one topic was reached AFTER another,
// and the only way a picture says "after" is by moving. A step is therefore not
// a new leg appearing whole: the drawn path grows along its curve as time
// passes and the arrow is at the end of what has been drawn.
//
// Everything here is measured off the newest stroke of ink — the one drawn at
// full strength, last — whose far end IS the arrow's position.
renderWith({ trace, journeyStep: null });
frameCourse();
/** Draw one measured frame, `ms` of flight after the last one. */
const flightFrame = (ms) => {
    if (ms) advance(ms);
    reset();
    // A settled map stops asking for frames — by design, and asserted higher up
    // — so the measured frame is provoked the way `settle` provokes one.
    pointer('pointermove', 3, 3);
    flush(1);
    return snapshot();
};
/** The leg being flown: the newest stroke of ink at full strength. */
const head = (snap) => inkOf(snap).filter(s => s.a > 0.95).at(-1) || null;

/**
 * Long enough that ANY leg has finished flying: the worst case is
 * `STEP_MAX_MS × FLIGHT_SHARE`. Asked of the module rather than typed, so a
 * change to either constant cannot quietly un-fix this.
 */
const FLOWN = Math.ceil(globalThis.__coursePaths.STEP_MAX_MS * globalThis.__coursePaths.FLIGHT_SHARE) + 200;

// A step the flight has completed, to measure the others against.
renderWith({ trace, journeyStep: 1 });
flightFrame(FLOWN);
renderWith({ trace, journeyStep: 2 });
const whole = head(flightFrame(FLOWN));
check('a completed step draws a leg with two ends', !!whole && away(whole) > 2,
    whole ? `${away(whole).toFixed(1)}px` : 'no stroke at full strength');

// The same step again, sampled while it is being flown.
renderWith({ trace, journeyStep: 1 });
flightFrame(FLOWN);
renderWith({ trace, journeyStep: 2 });
const t0 = head(flightFrame(0));
const t1 = head(flightFrame(100));
const t2 = head(flightFrame(100));
const t3 = head(flightFrame(FLOWN));
const walked = [t0, t1, t2, t3].map(away);
check('the first instant of a step has gone almost nowhere',
    !!whole && walked[0] < away(whole) * 0.25, `${walked[0].toFixed(1)} of ${away(whole).toFixed(1)}px`);
check('...and it is further along at every later instant',
    walked[1] > walked[0] && walked[2] > walked[1] && walked[3] >= walked[2],
    walked.map(v => v.toFixed(1)).join(' → '));
{
    // The last leg is flown like the others: the step clock is already at the
    // end while the arrow is still on its way, and what it is flying to is not
    // finished until it lands.
    const end = trace.journey.length;
    renderWith({ trace, journeyStep: end - 1 });
    const before = flightFrame(FLOWN);
    renderWith({ trace, journeyStep: end });
    const leaving = flightFrame(0), midway = flightFrame(100), landed = flightFrame(FLOWN);
    const lands = (snap) => landColours(snap).map(f => f.f).join(' ');
    const stop = head(landed)?.pts.at(-1) ?? { x: -99, y: -99 };
    const full = [before, leaving, midway, landed].map(snap => fullAt(snap, stop));
    check('the last topic of a replay fills when the arrow lands on it, not when it sets off',
        full.join() === 'false,false,false,true' && lands(leaving) === lands(before) && lands(landed) !== lands(before),
        `full before, leaving, on the way, landed: ${full.join(', ')}; colours ${lands(leaving) === lands(before) ? 'kept' : 'changed'} on leaving`);
}
check('mid-flight the arrow is between the two topics, at neither',
    !!whole && walked[1] > 1 && walked[1] < away(whole) - 1 && walked[2] < away(whole) - 1,
    `${walked[1].toFixed(1)}, ${walked[2].toFixed(1)} of ${away(whole).toFixed(1)}px`);
check('and it lands exactly on the topic, not near it',
    !!whole && !!t3 && Math.hypot(t3.pts.at(-1).x - whole.pts.at(-1).x, t3.pts.at(-1).y - whole.pts.at(-1).y) < 0.5,
    t3 && whole ? `${Math.hypot(t3.pts.at(-1).x - whole.pts.at(-1).x, t3.pts.at(-1).y - whole.pts.at(-1).y).toFixed(2)}px off` : 'nothing drawn');
// The route bends. A polyline turns its corners in a single frame however
// smoothly the position is interpolated, which is the jump this replaced.
check('the route between two topics is a curve, not a straight line', (() => {
    if (!whole) return false;
    const a = whole.pts[0], b = whole.pts.at(-1);
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const off = (p) => Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len;
    return Math.max(...whole.pts.map(off)) > 0.5;
})(), 'every point of the leg sits on its chord');

// ---- the camera DRIFTS with the journey ---------------------------------
// It follows a window — where the arrow is and the next few places it is going
// — so it moves while the arrow flies, and moves across several legs rather
// than restarting at each one. What it must never do is JUMP. And whatever it is
// doing, the hop being flown has to stay on screen.
//
// Measured on the CAMERA: the names that would show it move are the ones a
// replay quiets, and the picture's own movement is what the camera reports.
const FRAME_MS = 1000 / 60;
const { FLAT_DX_DLON, FLAT_HALF_W, FLAT_HALF_H } = globalThis.__proj;
/** About how many pixels one unit of the sheet is at zoom 1 in this frame. */
const SHEET_UNIT = Math.max(900 / (2 * FLAT_HALF_W), 600 / (2 * FLAT_HALF_H));
/** How far the PICTURE moves between two cameras, pan and zoom together, in
 *  screen pixels: a turn slides the sheet by the unit times the angle across
 *  (`FLAT_DX_DLON`) or down. */
const sheetPx = (a, b) => {
    const R = SHEET_UNIT * (a.k + b.k) / 2;
    const across = (b.yaw - a.yaw) * Math.cos((a.pitch + b.pitch) / 2) * FLAT_DX_DLON;
    return Math.hypot(across, b.pitch - a.pitch) * R + Math.abs(Math.log(b.k / a.k)) * R * 0.5;
};
/** …and as a speed, for a pair of consecutive frames. */
const sheetSpeed = (a, b) => sheetPx(a, b) / (FRAME_MS / 1000);
{
    globalThis.__act(() => handle.ref.current.followJourney());
    renderWith({ trace, journeyStep: 1 });
    flightFrame(FLOWN);
    renderWith({ trace, journeyStep: 2 });
    const drifting = [];
    const cams = [];
    for (let i = 0; i < 8; i++) { drifting.push(flightFrame(50)); cams.push(cam()); }
    const hops = [];
    for (let i = 1; i < cams.length; i++) hops.push(sheetPx(cams[i - 1], cams[i]));
    const sortedHops = hops.slice().sort((a, b) => a - b);
    check('the camera drifts rather than jumping', (() => {
        const median = sortedHops[Math.floor(sortedHops.length / 2)];
        // Nothing moves the map more than a few pixels in a frame's worth of
        // time, and no single frame is wildly unlike its neighbours.
        return Math.max(...hops) < 40 && Math.max(...hops) <= median * 4 + 2;
    })(), hops.map(v => v.toFixed(1)).join(' / ') + 'px between frames');
    check('the hop being flown stays on screen from end to end',
        drifting.every(snap => { const h = head(snap); return !h || h.pts.every(p => inFrame(p, 10)); }));
}

// ---- a beat nobody drew is not a beat the arrow flew --------------------
// The map stops drawing once the arrow has landed and the camera has settled,
// so the rest of the beat passes with no frames at all. Charging that gap to
// the first frame of the next leg is what made the arrow appear a third of the
// way along it before anything moved.
//
// The camera is handed back first (going home cancels the follow), because
// these two samples are measured in PIXELS.
home();
frameCourse();
// On the FIRST leg, where the only ink on the map is the leg being flown.
renderWith({ trace, journeyStep: 1 });
flightFrame(FLOWN);
idle(200);
renderWith({ trace, journeyStep: 2 });
const afterIdle = head(flightFrame(0));
const wholeLeg = head(flightFrame(FLOWN));
// Nothing drawn at all is the ideal answer here — the leg has not begun — so
// the absence of a stroke passes, and only a stroke that is already a real part
// of the leg fails.
check('a beat that passed with the loop idle is not flown through',
    !!wholeLeg && away(wholeLeg) > 20 && away(afterIdle) < away(wholeLeg) * 0.25,
    `${away(afterIdle).toFixed(1)} of ${away(wholeLeg).toFixed(1)}px on the first frame`);

// ---- equal milliseconds buy equal millimetres ---------------------------
// A curve is not traversed evenly by its own parameter, so an arrow advanced in
// `t` crawls out of a topic and then bolts. The flight is parameterised by
// arc length; this measures the result by watching one leg in equal slices of
// its own beat — on the LEAST even leg this course has, because a near-straight
// hop is traversed almost evenly by its parameter too and asks nothing.
//
// Which leg that is, is read off the resting path: every leg is drawn at equal
// steps of its parameter, so the spacing of its drawn points IS its unevenness.
renderWith({ trace, journeyStep: null });
const resting = settle();
let bendiest = 2;
let bendiestBy = 0;
inkOf(resting).forEach((s, i) => {
    if (away(s) < 40 || s.pts.slice(1).some(p => p.move)) return;
    const gaps = [];
    for (let j = 1; j < s.pts.length; j++) gaps.push(Math.hypot(s.pts[j].x - s.pts[j - 1].x, s.pts[j].y - s.pts[j - 1].y));
    const e = Math.max(...gaps) / (Math.min(...gaps) || 1e-9);
    if (e > bendiestBy) { bendiestBy = e; bendiest = i + 2; }
});
renderWith({ trace, journeyStep: bendiest - 1 });
flightFrame(FLOWN);
renderWith({ trace, journeyStep: bendiest });
const quarter = globalThis.__coursePaths.stepDurationMs(trace, bendiest)
    * globalThis.__coursePaths.FLIGHT_SHARE / 4;
// The frame a step ARRIVES on carries no travel — that is the design — and
// counting it inside the first slice measures the harness's own starting line
// rather than the flight.
const startLine = away(head(flightFrame(FRAME)));
const along = [flightFrame(quarter), flightFrame(quarter), flightFrame(quarter)].map(f => away(head(f)));
const slices = [along[0] - startLine, along[1] - along[0], along[2] - along[1]];
check('equal slices of the beat cover equal stretches of the leg',
    Math.min(...slices) > 1 && Math.max(...slices) / Math.min(...slices) < 1.7,
    `step ${bendiest}, ${bendiestBy.toFixed(1)}x uneven by parameter: `
    + slices.map(v => v.toFixed(1)).join(' / ') + 'px');

// A jump is a cut, not a flight: choosing a course, rewinding, restarting. The
// reference is taken in the SAME camera, for the same reason.
renderWith({ trace, journeyStep: trace.journey.length });
// A country's name comes back on the map's own timer, a real one.
flush(120);
await new Promise(r => setTimeout(r, 260));
const drawnWhole = settle();
renderWith({ trace, journeyStep: 1 });
flightFrame(FLOWN);
renderWith({ trace, journeyStep: trace.journey.length });
const cut = flightFrame(0);
check('a jump of many steps is drawn at once, never flown through',
    inkOf(cut).length === inkOf(drawnWhole).length && inkOf(cut).length > 0,
    `${inkOf(cut).length} vs ${inkOf(drawnWhole).length} strokes`);

renderWith({ trace: null, journeyStep: null });
home();

// ---- the camera HOLDS A SHOT --------------------------------------------
//
// The replay's camera is a number moving through time, and the way it goes
// wrong is invisible in any one frame: every frame of a camera that zooms in
// and out twice a second is a perfectly reasonable picture. So this plays a
// stretch of the journey at 60Hz, writes down where the camera was on every
// frame, and asks the questions a chart of it would answer
// (`tools/harness/cam-trace.mjs` prints all of it).
console.log('\n--- the camera holds a shot ---');
const camRun = [];
{
    renderWith({ trace, journeyStep: 1 });
    globalThis.__act(() => handle.ref.current.followJourney());
    const last = Math.min(14, trace.journey.length);
    let step = 1;
    let left = globalThis.__coursePaths.stepDurationMs(trace, step);
    while (step <= last) {
        flush(1);
        camRun.push(cam());
        left -= FRAME_MS;
        if (left <= 0) {
            step += 1;
            if (step > last) break;
            renderWith({ trace, journeyStep: step });
            // The beat a step owns is the one the PAGE gives it: at journeyStep
            // s it waits `stepDurationMs(trace, s)` before asking for s + 1.
            left += globalThis.__coursePaths.stepDurationMs(trace, step);
        }
    }
}
/** The hand-over into the replay is a fly-to, and is meant to be brisk. */
const SETTLED = 40;
const ride = camRun.slice(SETTLED);
const zoomTurns = (() => {
    let dir = 0, turns = 0;
    for (let i = 1; i < ride.length; i++) {
        const d = ride[i].k - ride[i - 1].k;
        // A change too small to see is not a change of direction.
        if (Math.abs(d) < ride[i].k * 0.002) continue;
        const sign = Math.sign(d);
        if (dir && sign !== dir) turns++;
        dir = sign;
    }
    return turns;
})();
check('the zoom holds still rather than breathing', zoomTurns <= 4,
    `${zoomTurns} changes of direction over ${(ride.length * FRAME_MS / 1000).toFixed(1)}s`);
// How fast the PICTURE moved, pan and zoom together, in screen pixels: a camera
// can hold a sensible zoom and still lurch, and what a reader calls jerky is
// one frame moving many times what its neighbours did.
const shot = [];
for (let i = 1; i < ride.length; i++) shot.push(sheetSpeed(ride[i - 1], ride[i]));
const sortedShot = shot.slice().sort((a, b) => a - b);
const medShot = sortedShot[Math.floor(sortedShot.length / 2)];
const peakShot = sortedShot[sortedShot.length - 1];
// Asked of each frame against ITS OWN NEIGHBOURHOOD: against the median of the
// whole ride it measures the zoom's RANGE, not jerk. A frame that moves 2.5
// times what the frames either side of it moved is a lurch at any zoom.
const jerk = shot.map((v, i) => {
    const win = shot.slice(Math.max(0, i - 15), i + 16).sort((a, b) => a - b);
    return v / (win[Math.floor(win.length / 2)] || 1e-6);
});
const worstJerk = Math.max(...jerk);
check('no frame of it lurches', worstJerk < 2.5,
    `worst frame is ${worstJerk.toFixed(2)}x its own neighbourhood; ` +
    `peak ${peakShot.toFixed(0)}px/s against a ride median of ${medShot.toFixed(0)}`);
const stalled = shot.filter(v => v < medShot * 0.15).length;
// 1%, because 3.4% is what standing still for the tail of every beat looks
// like: the arrow lands at 72% of its beat and rests, and a camera tied to the
// arrow rests with it. The camera runs on the BEAT instead.
check('and it never stops dead in the middle of the journey',
    stalled < shot.length * 0.01,
    `${stalled} of ${shot.length} frames under a sixth of the median`);

// ---- …and then it LETS GO ------------------------------------------------
//
// The last thing a replay does is pull back to the whole course. Three faults
// can live in that move, each of them invisible in a frame and plain in the trace
// (`tools/harness/cam-trace.mjs`, which plays the same ending on either
// surface):
//
//  * the camera closed IN during the hold on the last arrival, because the
//    window the zoom is bought from runs out of steps at the end of a journey
//    and a window with nothing in it asks for the closest shot there is;
//  * the pull-out was a fly-to, which is a stiff spring meant for a
//    destination: the whole library crossed in under half a second;
//  * and on the planet it was an exponential ease, whose first frame is its
//    fastest.
//
// What avoids them is one idea: the ending is the camera the reader has been
// riding LETTING GO, so it keeps that camera's weight and its speed.
console.log('\n--- the ending is a move, not a cut ---');
const { END_HOLD_MS } = globalThis.__coursePaths;
/**
 * Ride the last few steps of a journey, hold, let go — and hand back every
 * frame of the hold and of the pull-out.
 */
const rideToTheEnd = ({ renderStep, follow, end, camera }) => {
    const total = trace.journey.length;
    const from = Math.max(1, total - 3);
    renderStep(from);
    follow();
    flush(30);
    let step = from;
    let left = globalThis.__coursePaths.stepDurationMs(trace, step);
    for (; ;) {
        flush(1);
        left -= FRAME_MS;
        if (left <= 0) {
            if (step >= total) break;
            step += 1;
            renderStep(step);
            left += globalThis.__coursePaths.stepDurationMs(trace, step);
        }
    }
    const hold = [];
    for (let i = 0; i < Math.round(END_HOLD_MS / FRAME_MS); i++) { flush(1); hold.push(camera()); }
    renderStep(null);
    globalThis.__act(() => end());
    const out = [];
    for (let i = 0; i < Math.round(3000 / FRAME_MS); i++) { flush(1); out.push(camera()); }
    return { hold, out };
};
/** What the ending has to be, on whichever surface is being asked. */
const checkEnding = (where, { hold, out }, speed) => {
    // Two numbers, because a camera with weight is allowed to COAST: the last
    // framing move of the journey may still have some speed in it when the
    // journey ends. What the fault was is a NEW move — the zoom climbing for
    // the whole hold and finishing it further in than it started. So: never
    // far, and never ending closer than it began.
    const closedIn = Math.max(...hold.map(c => c.k)) / hold[0].k;
    const finishedAt = hold[hold.length - 1].k / hold[0].k;
    if (process.env.CAM_DEBUG) {
        console.log(`  ${where} hold k: ` +
            hold.filter((_, i) => i % 6 === 0).map(c => c.k.toFixed(3)).join(' '));
    }
    check(`${where}: the hold on the last arrival does not close in`,
        closedIn <= 1.05 && finishedAt <= 1.005,
        `x${closedIn.toFixed(3)} at its closest, x${finishedAt.toFixed(3)} by the end ` +
        `of the ${(hold.length * FRAME_MS / 1000).toFixed(1)}s hold`);
    const speeds = [];
    for (let i = 1; i < out.length; i++) speeds.push(speed(out[i - 1], out[i]));
    const firstFrame = speed(hold[hold.length - 1], out[0]);
    const peak = Math.max(...speeds);
    // A spring from rest starts at nothing and builds; an ease starts at its
    // own maximum and decays. That difference IS the snap.
    check(`${where}: the pull-out begins gently rather than at full speed`,
        firstFrame < peak * 0.25,
        `first frame ${firstFrame.toFixed(0)}px/s of a ${peak.toFixed(0)}px/s peak`);
    let settledAt = speeds.length - 1;
    while (settledAt > 0 && speeds[settledAt - 1] < peak * 0.05) settledAt--;
    const took = (settledAt + 1) * FRAME_MS / 1000;
    check(`${where}: and it takes a second or more to get there`, took >= 0.8,
        `${took.toFixed(2)}s`);
    const jerks = speeds.map((v, i) => {
        const win = speeds.slice(Math.max(0, i - 15), i + 16).sort((a, b) => a - b);
        return v / (win[Math.floor(win.length / 2)] || 1e-6);
    });
    check(`${where}: no frame of it lurches`, Math.max(...jerks) < 2.5,
        `worst ${Math.max(...jerks).toFixed(2)}x its own neighbourhood`);
    let dir = 0, turns = 0;
    for (let i = 1; i < out.length; i++) {
        const d = out[i].k - out[i - 1].k;
        if (Math.abs(d) < out[i].k * 0.002) continue;
        const sign = Math.sign(d);
        if (dir && sign !== dir) turns++;
        dir = sign;
    }
    check(`${where}: the zoom goes out and stays out`, turns === 0,
        `${turns} changes of direction`);
    check(`${where}: it ends further out than the journey was watched from`,
        out[out.length - 1].k < hold[0].k,
        `k ${hold[0].k.toFixed(2)} → ${out[out.length - 1].k.toFixed(2)}`);
};
{
    renderWith({ trace: null, journeyStep: null });
    home();
    renderWith({ trace, journeyStep: null });
    const run = rideToTheEnd({
        renderStep: (s) => renderWith({ trace, journeyStep: s }),
        follow: () => globalThis.__act(() => handle.ref.current.followJourney()),
        end: () => handle.ref.current.endJourney(trace),
        camera: () => cam(),
    });
    checkEnding('the sheet', run, sheetSpeed);
    // The move has a destination as well as a shape: the whole course, in
    // frame. A beautifully weighted pull-out to the wrong place is still wrong.
    const stopped = settle();
    const off = inkOf(stopped).filter(s => !s.pts.every(p => inFrame(p, 1))).length;
    check('the sheet: and the whole route is in frame when it stops',
        inkOf(stopped).length > 0 && off === 0,
        `${off} of ${inkOf(stopped).length} legs leave the frame`);
}

// The same ending, on the planet — which is the surface it was worst on, and
// which cannot borrow the sheet's arithmetic: a camera that turns moves the
// picture by the drawn radius times the angle, and the drawn radius is what the
// zoom decides.
{
    const el2 = window.document.createElement('div');
    window.document.body.appendChild(el2);
    const globeProps = {
        regions: atlas.regions, selectedId: null, onSelect: () => { },
        onOpenTopic: () => { }, matches: null, dark: true, theme: 'dark',
        accent: '#8b5cf6', hues: courseHueMap, trace: null, journeyStep: null,
        colorMode: 'mastery', fullscreen: false, onToggleFullscreen: () => { },
    };
    const globe = globalThis.__mountGlobe(el2, globeProps);
    const renderGlobe = (props) => globalThis.__act(() => globe.root.render(
        globalThis.__globeElement({ ...globeProps, ref: globe.ref, ...props })));
    flush(30);
    const R = Math.min(900, 600) * 0.44 / 2;
    const globeSpeed = (a, b) => {
        const k = (a.k + b.k) / 2;
        const dyaw = (b.yaw - a.yaw) * Math.cos((a.pitch + b.pitch) / 2);
        return (Math.hypot(dyaw, b.pitch - a.pitch) * R * k
            + Math.abs(Math.log(b.k / a.k)) * R * k) / (FRAME_MS / 1000);
    };
    const run = rideToTheEnd({
        renderStep: (s) => renderGlobe({ trace, journeyStep: s }),
        follow: () => globalThis.__act(() => globe.ref.current.followJourney()),
        end: () => globe.ref.current.endJourney(trace),
        camera: () => globe.ref.current.camera(),
    });
    checkEnding('the planet', run, globeSpeed);
    globalThis.__act(() => globe.root.unmount());
    el2.remove();
}

// --- the planet follows the hand ---------------------------------------------
//
// A drag is the one gesture this surface is made of, and every way it can be
// wrong is a FEEL: the planet answers with roughly the right move, or goes on
// moving after the hand has stopped. A pointer handler that moves the camera
// AND feeds a velocity the frame loop integrates again turns the planet about
// twice the drag, keeps it sliding for as long as a still hand holds the
// button down, and throws it on release.
//
// So this drives a drag the way a mouse drives one — pointer events between
// frames, on their own clock — and measures what the camera did with it.
//
// It asks about the SIZE of the move and never about where the grabbed point
// landed: an even turn per pixel is the mapping this surface wants (the exact
// solve was built, measured and rejected as jagged), and under it the point
// under the cursor falls behind as it approaches the limb, by the
// foreshortening and on purpose.
console.log('\n--- dragging the planet ---');
{
    const el3 = window.document.createElement('div');
    window.document.body.appendChild(el3);
    const props = {
        regions: atlas.regions, selectedId: null, onSelect: () => { },
        onOpenTopic: () => { }, matches: null, dark: true, theme: 'dark',
        accent: '#8b5cf6', hues: courseHueMap, trace: null, journeyStep: null,
        colorMode: 'mastery', fullscreen: false, onToggleFullscreen: () => { },
    };
    const g = globalThis.__mountGlobe(el3, props);
    flush(20);
    const canvas3 = el3.querySelector('canvas');
    const at = (type, x, y) => globalThis.__act(() => canvas3.dispatchEvent(
        new PointerEventPolyfill(type, { clientX: x, clientY: y, bubbles: true })));
    const frame = () => globalThis.__act(() => tick(FRAME_MS));
    const BASE_FILL = 0.44, CX = 450, CY = 300;
    const cam = () => g.ref.current.camera();
    const R = () => Math.min(900, 600) * BASE_FILL * cam().k;
    /** How far the camera has turned since `was`, in pixels of surface. */
    const moved = (was) => Math.hypot((cam().yaw - was.yaw) * Math.cos(was.pitch),
        cam().pitch - was.pitch) * R();

    /** One drag: `steps` moves of `dx`, one per frame, from (x, y). */
    const dragFrom = (x, y, dx, steps) => {
        globalThis.__act(() => g.ref.current.reset());
        for (let i = 0; i < 90; i++) frame();
        const from = cam();
        at('pointerdown', x, y);
        let px = x;
        for (let i = 0; i < steps; i++) {
            px += dx;
            at('pointermove', px, y);
            frame();
        }
        return { from, x: px, y };
    };

    const slow = dragFrom(450, 300, 200 / 24, 24);          // 200px over 24 frames
    const gain = moved(slow.from) / 200;
    check('a drag turns the planet by what the hand asked for, not twice it',
        gain > 0.9 && gain < 1.15, `${(gain * 100).toFixed(0)}% of the drag`);

    // A hand that has found what it was looking for stops moving, and the
    // button is still down. Nothing may move.
    const holding = cam();
    for (let i = 0; i < 18; i++) frame();                    // 300ms of holding still
    check('a still hand holds the planet still',
        moved(holding) < 0.5, `${moved(holding).toFixed(1)}px while the hand did not move`);

    // …and letting go of a drag that was placing something leaves it placed.
    at('pointerup', slow.x, slow.y);
    const released = cam();
    for (let i = 0; i < 60; i++) frame();
    check('letting go of a slow drag does not fling the planet',
        moved(released) < 1, `${moved(released).toFixed(1)}px after the hand came off`);

    // The one release that SHOULD keep going, so the flick is not quietly dead.
    const fast = dragFrom(380, 300, 300 / 4, 4);             // 300px in four frames
    at('pointerup', fast.x, fast.y);
    const thrown = cam();
    for (let i = 0; i < 60; i++) frame();
    check('…but a flick still throws it',
        moved(thrown) > 100, `${moved(thrown).toFixed(0)}px of coast after a throw`);

    globalThis.__act(() => g.root.unmount());
    el3.remove();
}

console.log('\n--- colour by course ---');
// Mastery is a few ordinal steps of ONE hue, so that is all the map can ever
// paint its land with. Colour by course is one hue per project, so a library
// with seventeen of them cannot come out looking the same — and if it does, the
// mode is not reaching the canvas.
renderWith({ trace: null, journeyStep: null, colorMode: 'mastery' });
const byMastery = home();
renderWith({ trace: null, journeyStep: null, colorMode: 'course' });
const byCourse = settle();
const paints = (snap) => new Set(landColours(snap).map(f => f.f));
const projectCount = new Set(atlas.regions.flatMap(r => r.projects.map(p => p.id))).size;
check('mastery paints from the five-step ramp and no more',
    paints(byMastery).size <= 5, `${paints(byMastery).size} distinct fills`);
check('colour by course paints more colours than the ramp has',
    projectCount < 2 || paints(byCourse).size > paints(byMastery).size,
    `${paints(byCourse).size} vs ${paints(byMastery).size} distinct fills over ${projectCount} courses`);
check('every territory is still painted — no mode leaves a region colourless',
    landColours(byCourse).length === landColours(byMastery).length
    && landColours(byCourse).every(f => typeof f.f === 'string' && f.f.length > 0),
    `${landColours(byCourse).length} vs ${landColours(byMastery).length} territories`);
check('switching back restores exactly the ramp', (() => {
    renderWith({ trace: null, journeyStep: null, colorMode: 'mastery' });
    const back = settle();
    return [...paints(back)].every(f => paints(byMastery).has(f));
})());

console.log('\n--- a course framed above the player ---');
// The player along the bottom covers what is under it, so a framed course is
// fitted into the box above its top (`framing.ts`). jsdom lays nothing out:
// every box is the whole 600px stage, so the strip measures taller than the
// map and is held to its share, the bottom half.
{
    const proto = window.HTMLElement.prototype;
    const was = Object.getOwnPropertyDescriptor(proto, 'offsetParent');
    Object.defineProperty(proto, 'offsetParent', { configurable: true, get() { return this.parentElement; } });
    const pointsOf = (snap) => inkOf(snap).flatMap(s => s.pts).filter(p => !p.move);
    /** The route's top and bottom on screen. */
    const span = (snap) => {
        const ys = pointsOf(snap).map(p => p.y);
        return ys.length ? { top: Math.min(...ys), bottom: Math.max(...ys) } : null;
    };
    renderWith({ trace, journeyStep: null });
    const without = span(frameCourse());
    renderWith({ trace, journeyStep: null, player: globalThis.__h('div', null, 'player') });
    const withPlayer = span(frameCourse());
    // Centred on the whole map the route's middle is the map's (y 300); in the
    // box above the strip it is that box's (y 150), and nothing is below 300.
    const mid = (s) => (s.top + s.bottom) / 2;
    check('with the player along the bottom, the framed course stays above it',
        !!without && !!withPlayer && withPlayer.bottom <= 301 && mid(withPlayer) < mid(without) - 75,
        without && withPlayer
            ? `route y ${without.top.toFixed(0)}..${without.bottom.toFixed(0)} without the player, ${withPlayer.top.toFixed(0)}..${withPlayer.bottom.toFixed(0)} with it`
            : 'no route drawn');
    if (was) Object.defineProperty(proto, 'offsetParent', was);
    else delete proto.offsetParent;
    renderWith({ trace: null, journeyStep: null });
}

console.log('\n--- a course let go leaves the land where it is ---');
// The player goes, and on a phone the list grows back under the map: the frame changes, the land
// does not. The sheet is bent away from its middle, so a camera that turns to a new middle can
// hold the ground there and still move every country at the edges: they are what is measured.
{
    const proto = window.HTMLElement.prototype;
    const was = Object.getOwnPropertyDescriptor(proto, 'offsetParent');
    Object.defineProperty(proto, 'offsetParent', { configurable: true, get() { return this.parentElement; } });
    const player = globalThis.__h('div', null, 'player');
    // The strip along the bottom, 120px of the map as it is on a phone.
    const boxOf = window.Element.prototype.getBoundingClientRect;
    window.Element.prototype.getBoundingClientRect = function () {
        const box = boxOf.call(this);
        return this.closest('[data-map-chrome]') ? { ...box, y: frameBox.h - 120, top: frameBox.h - 120, bottom: frameBox.h - 120 } : box;
    };
    /** One frame: the lines of its grid, eleven of 73 points each wherever the camera is, so one
     *  place is the same point in every frame, and the outline of every territory. */
    const lands = (hand = [3, 3]) => {
        reset(); pointer('pointermove', ...hand); flush(1);
        const snap = snapshot();
        return { grid: snap.strokes.filter(s => s.pts.length === 73).slice(-11).map(s => s.pts), land: landColours(snap).map(f => f.pts) };
    };
    /** How far the land moved between two frames, by the edge of the frame it stood near. */
    const moved = (a, b, w, h) => {
        const by = { left: [], right: [], top: [], bottom: [], middle: [] };
        if (a.grid.length !== 11 || b.grid.length !== 11) return { worst: Infinity, seen: 0, by: {} };
        // What goes out over one side of the sheet comes back in at the other.
        const xs = a.grid.flat().map(p => p.x), world = Math.max(...xs) - Math.min(...xs);
        const measure = (was, now) => was.forEach((p, j) => {
            const q = now[j];
            if (p.x < 0 || p.x > w || p.y < 0 || p.y > h || Math.abs(q.x - p.x) > world / 2) return;
            const near = [['left', p.x / w], ['right', 1 - p.x / w], ['top', p.y / h], ['bottom', 1 - p.y / h]].filter(e => e[1] < 0.25);
            for (const [edge] of near.length ? near : [['middle']]) by[edge].push(Math.hypot(q.x - p.x, q.y - p.y));
        });
        a.grid.forEach((line, i) => measure(line, b.grid[i]));
        // A camera that moved draws its coasts through other points: those say nothing.
        if (a.land.length === b.land.length && a.land.every((l, i) => l.length === b.land[i].length)) a.land.forEach((l, i) => measure(l, b.land[i]));
        const most = Object.fromEntries(Object.entries(by).map(([k, v]) => [k, Math.max(0, ...v)]));
        return { worst: Math.max(...Object.values(most)), seen: Object.values(by).filter(v => v.length).length, by: most };
    };
    const say = (m) => Object.entries(m.by).map(([k, v]) => `${k} ${Number(v).toFixed(1)}`).join(', ');
    const pick = () => { renderWith({ trace, journeyStep: null, player }); frameCourse(); };
    const letGo = () => renderWith({ trace: null, journeyStep: null });
    const cases = [
        { name: 'a computer\'s map', w: 900, h: 600, to: 600 },
        { name: 'a phone\'s map', w: 390, h: 564, to: 564 },
        { name: 'a phone\'s map as its list grows back', w: 390, h: 564, to: 431 },
    ];
    for (const c of cases) {
        resizeTo(c.w, c.h);
        pick();
        const stood = lands();
        letGo();
        if (c.to !== c.h) resizeTo(c.w, c.to);
        let worst = moved(stood, lands(), c.w, c.to);
        for (let i = 0; i < 40; i++) { const m = moved(stood, lands(), c.w, c.to); if (m.worst > worst.worst) worst = m; }
        check(`${c.name}: no land moves, at no edge`, worst.seen === 5 && worst.worst <= 2, `px at most: ${say(worst)}`);

        // The reader's own move starts from there too: a hand, the wheel, the way home.
        const at = [c.w / 2, c.to / 2];
        const held = lands();
        pointer('pointerdown', ...at);
        const drag = moved(held, lands([at[0] + 2, at[1]]), c.w, c.to);
        // Not a tap, which would open a card.
        pointer('pointermove', at[0] + 12, at[1]); pointer('pointerup', at[0] + 12, at[1]);
        check(`${c.name}: …and a hand laid on it takes it from there`, drag.worst > 0 && drag.worst < 12, `px for a drag of 2: ${say(drag)}`);
        const before = lands();
        wheelTo(cam().k * 1.01, ...at);
        const zoomed = moved(before, lands(), c.w, c.to);
        check(`${c.name}: …as does the wheel`, zoomed.worst > 0 && zoomed.worst < 12, `px for a hundredth of zoom: ${say(zoomed)}`);
        // From before the press: a jump in the very frame of it counts too.
        let last = lands(), first = 0;
        globalThis.__act(() => handle.ref.current.reset());
        for (let i = 0; i < 3; i++) { const now = lands(); first = Math.max(first, moved(last, now, c.w, c.to).worst); last = now; }
        check(`${c.name}: …and the way home begins softly`, first < 30, `${first.toFixed(1)} px in a frame`);

        // Zoomed all the way out, the sheet fills the frame as it always does.
        home();
        const opened = lands();
        pick(); letGo(); if (c.to !== c.h) resizeTo(c.w, c.to);
        lands();
        for (const k of [0.1, 1]) { wheelTo(k, ...at); flush(60); }
        const out = lands(), top = (l) => Math.min(...l.grid.flat().map(p => p.y));
        check(`${c.name}: …and zoomed out the sheet stands in the middle again`, Math.abs(cam().k - 1) < 1e-6 && Math.abs(cam().pitch) < 1e-9
            && Math.abs(top(out) - top(opened)) < 0.5, `k ${cam().k}, pitch ${cam().pitch}, its top at ${top(out).toFixed(1)}, opened at ${top(opened).toFixed(1)}`);
        renderWith({ trace: null, journeyStep: null });
        home();
    }
    resizeTo(900, 600);
    // Let go on the way there, it stops there.
    const wide = (l) => { const xs = l.grid.flat().map(p => p.x); return Math.max(...xs) - Math.min(...xs); };
    const middle = (l) => { const ys = l.grid.flat().map(p => p.y); return (Math.min(...ys) + Math.max(...ys)) / 2; };
    /** The most any land moves in one frame of the next `n`. */
    const quickest = (n, w, h) => { let last = lands(), most = 0; for (let i = 0; i < n; i++) { const now = lands(); most = Math.max(most, moved(last, now, w, h).worst); last = now; } return most; };
    home();
    renderWith({ trace, journeyStep: null, player });
    globalThis.__act(() => handle.ref.current.frameOnCourse(trace));
    flush(12);
    const under = lands(), going = moved(under, lands(), 900, 600).worst;
    const last = lands();
    letGo();
    let stopped = 0;
    for (let i = 0; i < 40; i++) stopped = Math.max(stopped, moved(last, lands(), 900, 600).worst);
    check('a course let go on the way there stops the map there', going > 2 && stopped <= 2, `${going.toFixed(1)} px a frame before, ${stopped.toFixed(1)} px after`);

    // Already as far out as it goes, one more step out still brings the middle back.
    for (const [w, h] of [[900, 600], [390, 564]]) {
        resizeTo(w, h);
        home(); wheelTo(0.1, w / 2, h / 2); flush(60);
        const least = lands();
        pick(); wheelTo(0.1, w / 2, h / 2); flush(60);
        letGo(); lands();
        const off = Math.abs(middle(lands()) - middle(least));
        wheel(200, w / 2, h / 2);
        const soft = quickest(4, w, h);
        flush(120);
        const left = Math.abs(middle(lands()) - middle(least));
        check(`zoomed out as far as it goes at ${w}x${h}, a step out still brings the middle back`, off > 20 && left < 0.5 && soft < 30, `${off.toFixed(1)} px off, ${left.toFixed(1)} after, ${soft.toFixed(1)} px in a frame`);
        home();
    }

    // The list was open over the map when the course went, and folds: a taller map than it left.
    resizeTo(390, 385);
    pick(); letGo(); flush(40);
    const mids = [lands()];
    resizeTo(390, 564);
    for (let i = 0; i < 120; i++) mids.push(lands());
    const hops = mids.slice(1).map((l, i) => Math.abs(middle(l) - middle(mids[i])));
    check('a map made taller than the course left it eases to its middle, never at once', Math.max(...hops) < 40 && Math.abs(middle(mids.at(-1)) - 282) < 0.5,
        `${Math.max(...hops).toFixed(1)} px in a frame at most, its middle at ${middle(mids.at(-1)).toFixed(1)} of 564`);

    // A country picked next is never further off than the reader stands.
    home(); resizeTo(390, 564); pick(); letGo(); resizeTo(390, 300); lands(); wheelTo(cam().k * 1.4, 195, 150); flush(2);
    const stands = wide(lands());
    const broad = atlas.regions.reduce((a, b) => (b.topics.length > a.topics.length ? b : a));
    globalThis.__act(() => handle.ref.current.flyTo(broad.id)); flush(200);
    const flew = wide(lands());
    check('a country picked after it never backs the map out', flew >= stands * 0.999, `the world ${stands.toFixed(0)} px wide, then ${flew.toFixed(0)}`);
    renderWith({ trace: null, journeyStep: null }); resizeTo(900, 600); home();

    // Closer than the zoom goes, a step in on a course just closed never draws the land smaller.
    home(); resizeTo(390, 900); pick(); wheelTo(15.9, 195, 100); flush(60);
    letGo(); resizeTo(390, 144); lands();
    const sizes = [wide(lands())];
    for (let i = 0; i < 12; i++) { wheelTo(cam().k * 1.01, 195, 72); sizes.push(wide(lands())); }
    check('zooming in as far as it goes on a course just closed never shrinks the land', sizes[0] > 0 && sizes.every((s, i) => !i || s >= sizes[i - 1] * 0.9999) && sizes.at(-1) > sizes[0],
        sizes.map(s => s.toFixed(1)).join(' '));
    // …and what is left of the lift is given back on the way out, as after any other zoom.
    for (const k of [0.1, 1]) { wheelTo(k, 195, 72); flush(60); }
    const backOut = middle(lands());
    check('...and zoomed out from there the sheet stands in the middle again', Math.abs(backOut - 72) < 0.5, `${backOut.toFixed(1)} of 144`);
    renderWith({ trace: null, journeyStep: null }); resizeTo(900, 600); home();

    // Home asked for in the very frame a course goes is not lost with it.
    pick(); letGo();
    const back = home() && cam();
    check('a move asked for as the course goes still happens', back.k === 1 && back.pitch === 0, JSON.stringify(back));
    window.Element.prototype.getBoundingClientRect = boxOf;

    // The task dock stands in the middle of the map. A language that reads the other way puts the
    // list on the other side of it: the map moves and keeps its size.
    const page = document.documentElement, dockX = () => page.style.getPropertyValue('--task-dock-x');
    window.Element.prototype.getBoundingClientRect = function () { return { ...boxOf.call(this), left: page.dir === 'rtl' ? 0 : 350 }; };
    renderWith({ trace: null, journeyStep: null, clearDock: true });
    const reading = dockX();
    page.dir = 'rtl'; await Promise.resolve();
    const other = dockX();
    page.dir = ''; await Promise.resolve();
    check('the task dock goes with the map to the other side of the page', reading === '800px' && other === '450px' && dockX() === reading, `${reading}, ${other}, ${dockX()}`);
    renderWith({ trace: null, journeyStep: null, clearDock: false });
    page.dir = 'rtl'; await Promise.resolve();
    check('...and is let go with the map', dockX() === '', dockX());
    page.removeAttribute('dir');
    window.Element.prototype.getBoundingClientRect = boxOf;
    if (was) Object.defineProperty(proto, 'offsetParent', was);
    else delete proto.offsetParent;
}

console.log('\n--- a framed course stands clear of the surface switch ---');
// Far out the sheet does not tip, so a northern course stands high on a phone's map, where the
// Map | Terra switch is. The switch is put over the top of the course's own land, wherever this
// library has it: the course has to come down from under it, and nothing may change its size.
{
    const proto = window.HTMLElement.prototype;
    const was = Object.getOwnPropertyDescriptor(proto, 'offsetParent');
    Object.defineProperty(proto, 'offsetParent', { configurable: true, get() { return this.parentElement; } });
    const boxOf = window.Element.prototype.getBoundingClientRect;
    let sw = { x: 0, w: 0, bottom: 0 }, strip = 0;
    window.Element.prototype.getBoundingClientRect = function () {
        if (this.id !== 'a-switch' && strip && this.closest('[data-map-chrome]')) return { ...boxOf.call(this), y: frameBox.h - strip, top: frameBox.h - strip, bottom: frameBox.h - strip };
        return this.id === 'a-switch' ? { x: sw.x, y: 0, left: sw.x, right: sw.x + sw.w, top: 0, bottom: sw.bottom, width: sw.w, height: sw.bottom, toJSON() { } } : boxOf.call(this);
    };
    const children = globalThis.__h('div', { id: 'a-switch' }, 'switch');
    /** The course's lands: the ones at full strength. */
    const its = () => { const all = landColours(frameCourse()); const most = Math.max(...all.map(f => f.a)); return all.filter(f => f.a > most - 0.01).flatMap(f => f.pts); };
    resizeTo(390, 564);
    home();
    renderWith({ trace, journeyStep: null, children });
    const free = its(), high = free.reduce((a, b) => (b.y < a.y ? b : a));
    const span = (pts) => Math.max(...pts.map(p => p.y)) - Math.min(...pts.map(p => p.y));
    check('its land is seen, in the middle of the width', free.length > 8 && Math.abs(Math.min(...free.map(p => p.x)) + Math.max(...free.map(p => p.x)) - 390) < 4,
        `${free.length} points, ${Math.min(...free.map(p => p.x)).toFixed(1)} to ${Math.max(...free.map(p => p.x)).toFixed(1)} of 390`);
    /** The course's lands as they stand, with nothing asked of the camera. */
    const shown = () => { reset(); pointer('pointermove', 3, 3); flush(1); return snapshot(); };
    const now = () => { const all = landColours(shown()), most = Math.max(...all.map(f => f.a)); return all.filter(f => f.a > most - 0.01).flatMap(f => f.pts); };
    const foot = (pts) => Math.max(...pts.map(p => p.y));
    resizeTo(390, 340); flush(120);
    const lowFree = foot(now());
    sw = { x: high.x - 60, w: 120, bottom: high.y + 20 };
    renderWith({ trace: null, journeyStep: null, children });
    resizeTo(390, 565); resizeTo(390, 564); home();
    renderWith({ trace, journeyStep: null, children });
    const clear = its();
    const behind = (pts) => pts.filter(p => p.x > sw.x && p.x < sw.x + sw.w && p.y < sw.bottom).length;
    check('land behind the switch comes down from under it', behind(free) > 0 && behind(clear) === 0, `${behind(free)} points behind it, then ${behind(clear)}`);
    check('…at the same size', Math.abs(span(clear) / span(free) - 1) < 0.02, `${span(free).toFixed(1)} px tall, then ${span(clear).toFixed(1)}`);
    const again = its();
    check('…and asked for again', Math.abs(span(again) / span(clear) - 1) < 0.01 && behind(again) === 0, `${span(clear).toFixed(1)} px tall, then ${span(again).toFixed(1)}`);
    // Asked for again before the map has got there. In a wide, low map its size goes by the height.
    const seen = sw;
    for (const [w, h] of [[390, 564], [900, 420]]) {
        const open = () => { renderWith({ trace: null, journeyStep: null, children }); flush(120); home(); renderWith({ trace, journeyStep: null, children }); };
        sw = { x: 0, w: 0, bottom: 0 };
        resizeTo(w, h); open();
        const top = its().reduce((m, p) => (p.y < m.y ? p : m));
        sw = { x: top.x - 60, w: 120, bottom: top.y + 20 };
        resizeTo(w, h + 1); resizeTo(w, h); open();
        const once = its();
        open();
        globalThis.__act(() => handle.ref.current.frameOnCourse(trace)); flush(3);
        const twice = its();
        check(`…also on its way there, in a map of ${w} by ${h}`, behind(once) === 0 && Math.abs(span(twice) / span(once) - 1) < 0.01, `${behind(once)} behind; ${span(once).toFixed(1)} px tall, then ${span(twice).toFixed(1)}`);
    }
    sw = seen;
    renderWith({ trace: null, journeyStep: null, children }); resizeTo(390, 565); resizeTo(390, 564); flush(120); home();
    renderWith({ trace, journeyStep: null, children });
    its();
    // Another course picked and the map taken in hand before it goes there: nothing slides.
    const others = atlas.regions.flatMap(r => r.projects).find(p => p.id !== trace.projectId);
    const stands = () => foot(landColours(shown()).flatMap(f => f.pts));
    const stood = stands();
    renderWith({ trace: globalThis.__coursePaths.traceCourse(atlas.regions, others.id), journeyStep: null, children }); flush(120);
    check('…and another course picked, but not gone to, moves nothing', Math.abs(stands() - stood) < 1, `${stood.toFixed(1)}, then ${stands().toFixed(1)}`);
    renderWith({ trace, journeyStep: null, children }); flush(120);
    // The list pulled up over the map takes the room under the course, so it stands no lower there.
    resizeTo(390, 544); flush(120);
    check('…a little shorter with room to spare, it stays clear of the switch', behind(now()) === 0, `${behind(now())} points behind it`);
    resizeTo(390, 564); flush(120);
    resizeTo(390, 340); flush(120);
    const low = foot(now());
    resizeTo(390, 564); flush(120);
    check('a map that gets shorter takes the course up again', low < lowFree + 2 && behind(now()) === 0, `its foot at ${low.toFixed(1)} of 340, ${lowFree.toFixed(1)} with no switch; ${behind(now())} behind it after`);
    // With the player along the bottom: the end of a replay shows the whole course above it, and
    // one whose player grows makes room for it. In the wide map this course is taller than the box
    // above the player and starts over the map's top edge: no place there is clear of the switch.
    const player = globalThis.__h('div', null, 'player');
    for (const [w, h, tall] of [[390, 564, 120], [900, 420, 120]]) {
        const fresh = () => { renderWith({ trace: null, journeyStep: null, children, player: undefined }); resizeTo(w, h + 1); resizeTo(w, h); flush(120); home(); renderWith({ trace, journeyStep: null, children, player }); };
        sw = { x: 0, w: 0, bottom: 0 }; strip = tall; fresh();
        const plain = its(), top = plain.reduce((m, p) => (p.y < m.y ? p : m));
        fresh();
        globalThis.__act(() => handle.ref.current.frameOnCourse(trace)); flush(3);
        const twice = its();
        check(`picked again on its way there, above a player, it is the size it was, in a map of ${w} by ${h}`, Math.abs(span(twice) / span(plain) - 1) < 0.01, `${span(plain).toFixed(1)} px tall, then ${span(twice).toFixed(1)}`);
        sw = { x: top.x - 60, w: 120, bottom: top.y + 20 }; fresh(); its();
        globalThis.__act(() => handle.ref.current.endJourney(trace)); flush(200);
        const end = now();
        check(`the end of a replay stands above the player, in a map of ${w} by ${h}`, foot(end) < h - tall && (behind(end) === 0 || top.y < 0), `its foot at ${foot(end).toFixed(1)}, the player at ${h - tall}, ${behind(end)} behind the switch`);
        const stood_ = foot(end);
        strip = tall + 60; resizeTo(w, h + 1); resizeTo(w, h); flush(120);
        const grown = foot(now());
        check('...and when the player grows it makes room', grown < stood_ && grown < h - strip, `its foot at ${stood_.toFixed(1)}, then ${grown.toFixed(1)}, the player at ${h - strip}`);
    }
    strip = 0;
    renderWith({ trace: null, journeyStep: null, player: undefined });
    window.Element.prototype.getBoundingClientRect = boxOf;
    if (was) Object.defineProperty(proto, 'offsetParent', was);
    else delete proto.offsetParent;
    renderWith({ trace: null, journeyStep: null }); resizeTo(900, 600); home();
}

console.log('\n--- a faded country\'s name stays off the open course ---');
// While a course is open the other countries stay, faded, and so do their names. One that runs out
// past its own country must not be printed across the course's land, which is what is being read.
// Judged by what was drawn: the letters' box against the outlines filled at full strength.
{
    const inside = (p, pts) => {
        let odd = false;
        const loops = [];
        for (const q of pts) { if (q.move) loops.push([]); loops.at(-1)?.push(q); }
        for (const l of loops) for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
            if ((l[i].y > p.y) !== (l[j].y > p.y) && p.x < (l[j].x - l[i].x) * (p.y - l[i].y) / (l[j].y - l[i].y) + l[i].x) odd = !odd;
        }
        return odd;
    };
    // Course 1 on one land, and round it, close, the small lands of course 2 with long names.
    const model = atlas.regions.reduce((a, b) => (b.size > a.size ? b : a));
    const names = ['Food allergies and diets', 'Debt and banking basics', 'Origins of the Renaissance', 'Household budget planning', 'Kitchen hygiene and storage',
        'Personal insurance choices', 'Painting in Northern Italy', 'Reading nutrition labels', 'Savings and investment', 'Workshops and their patrons'];
    const land = (id, label, u, cap, course, n) => ({
        ...model, id, signature: `s${id}`, label, medoidLabel: label, u, cap, topicRadius: cap / 6, size: n, projects: [{ ...model.projects[0], id: course, name: `Course ${course}`, count: n }],
        topics: model.topics.slice(0, n).map((t, i) => ({ ...t, id: id * 100 + i, projectId: course, projectName: `Course ${course}` })),
    });
    const round = (away, turn) => { const u = [Math.cos(away), Math.sin(away) * Math.cos(turn), Math.sin(away) * Math.sin(turn)], n = Math.hypot(...u); return u.map(v => v / n); };
    const regions = [land(1, 'The Roman Republic', [1, 0, 0], 0.364, 1, 12), ...names.map((name, i) => land(i + 2, name, round(0.549, i / names.length * 2 * Math.PI + 5.086), 0.079, 2, 4))];
    const picked = globalThis.__coursePaths.traceCourse(regions, 1);
    const faded = (snap) => snap.texts.filter(t => t.weight >= 700 && t.a > 0.1 && t.a < 0.35 && t.t.length > 3 && names.some(l => l.includes(t.t)));
    for (const flat of [true, false]) {
        const where = flat ? 'Map' : 'Terra';
        const el7 = window.document.createElement('div');
        window.document.body.appendChild(el7);
        const props = { ...sheetProps, flat, regions };
        const g = globalThis.__mountGlobe(el7, props);
        for (let i = 0; i < 400 && !g.ref.current.citiesSettled(); i++) { await new Promise(r => setTimeout(r, 25)); flush(1); }
        const s = { ref: () => g.ref.current, show: (p) => globalThis.__act(() => g.root.render(globalThis.__globeElement({ ...props, ref: g.ref, ...p }))), on: el7.querySelector('canvas') };
        const across = [];
        let seen = 0, back = 0, overEdge = 0;
        {
            s.show({ trace: picked, journeyStep: null });
            globalThis.__act(() => s.ref().frameOnCourse(picked, { instant: true }));
            const zoomBy = (by) => {
                const e = new window.Event('wheel', { bubbles: true, cancelable: true });
                Object.assign(e, { deltaY: -Math.log(by) / 0.0015, deltaMode: 0, clientX: 450, clientY: 300 });
                globalThis.__act(() => s.on.dispatchEvent(e));
            };
            const drag = (dx) => {
                for (const [type, x] of [['pointerdown', 450], ['pointermove', 450 + dx / 2], ['pointermove', 450 + dx], ['pointerup', 450 + dx]]) {
                    const e = new window.Event(type, { bubbles: true, cancelable: true });
                    Object.assign(e, { clientX: x, clientY: 300, pointerId: 41, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerType: 'mouse', isPrimary: true });
                    globalThis.__act(() => s.on.dispatchEvent(e));
                    flush(3);
                }
            };
            // As the course opened, further out, and then sideways until its land has gone over the
            // Map's edge and come back at the other.
            for (const [zoom, dx] of [[1, 0], [0.75, 0], [0.75, 0], [0.75, 0], [0.75, 0], ...Array.from({ length: 24 }, () => [1, flat ? 40 : 14])]) {
                if (zoom !== 1) zoomBy(zoom);
                if (dx) drag(dx);
                // Until it rests: between two moves of a hand a fade waits on the map's own timer, which
                // runs on the real clock.
                do { flush(60); await new Promise(r => setTimeout(r, 70)); } while (rafQueue.length);
                // A map at rest draws nothing: the smallest step of the wheel asks it for one frame.
                reset(); zoomBy(1.00001); flush(1);
                const edge = landColours(snapshot());
                if (flat && edge.some(f => f.a > 0.9 && f.pts.some(p => p.x < 5)) && edge.some(f => f.a > 0.9 && f.pts.some(p => p.x > 895))) overEdge++;
                const snap = snapshot(), land = landColours(snap), most = Math.max(...land.map(f => f.a));
                const bright = land.filter(f => f.a > most - 0.01);
                for (const t of faded(snap)) {
                    seen++;
                    const half = t.t.length * 6.2 / 2, tall = t.size * 0.35;
                    const spots = Array.from({ length: 21 }, (_, i) => t.x - half + half * i / 10).flatMap(x => [-tall, 0, tall].map(d => ({ x, y: t.y + d })));
                    if (spots.some(p => bright.some(f => inside(p, f.pts)))) across.push(t.t);
                }
            }
            s.show({ trace: null, journeyStep: null });
            globalThis.__act(() => s.ref().reset());
            flush(120); reset(); zoomBy(1.00001); flush(1);
            back = names.filter(l => rec.texts.some(t => t.weight >= 700 && t.a > 0.9 && t.t.length > 3 && l.startsWith(t.t))).length;
        }
        check(`${where}: no faded country's name lies on the course's own land`, seen > 10 && !across.length, `${across.length} of ${seen}: ${[...new Set(across)].slice(0, 6).join(', ')}`);
        if (flat) check('…and it was looked at with that land on both edges of the Map', overEdge > 0, `${overEdge} times`);
        check(`${where}: …and the names are back once the course is closed`, back > 2, `${back} of ${names.length} seen`);
        globalThis.__act(() => g.root.unmount());
        el7.remove();
    }
    renderWith({ trace: null, journeyStep: null }); home();
}

console.log('\n--- two fingers ---');
// The pinch. Every fault here is a FEEL rather than an error: the map lurches,
// or slides out from under the fingers holding it, and nothing throws. Two that
// mattered: lifting one finger of a pinch counted as a TAP on whatever was
// under it, and the finger that stayed down carried a stale starting point, so
// its next move applied the whole gap to the other finger as a pan.
renderWith({ trace: null, journeyStep: null, colorMode: 'mastery' });
home();
const k2 = cam().k;
const tapsBefore = selections.length;

pointer('pointerdown', 400, 300, { pointerId: 11 });
pointer('pointerdown', 500, 300, { pointerId: 12 });
pointer('pointermove', 350, 300, { pointerId: 11 });
pointer('pointermove', 550, 300, { pointerId: 12 });
flush(4);
reset();
pointer('pointermove', 550, 300, { pointerId: 12 });
flush(3);
const pinched = snapshot();
check('spreading two fingers zooms in', cam().k > k2 * 1.3,
    `k ${k2.toFixed(2)} -> ${cam().k.toFixed(2)}`);

// Two fingers sliding together must carry the map with them, not just scale it.
reset();
pointer('pointermove', 380, 340, { pointerId: 11 });
pointer('pointermove', 580, 340, { pointerId: 12 });
flush(4);
const dragged = snapshot();
const carried = mapShift(pinched, dragged);
check('two fingers moving together carry the map with them',
    !!carried && Math.abs(carried.dx - 30) < 8 && Math.abs(carried.dy - 40) < 8,
    carried ? `moved ${carried.dx.toFixed(1)}, ${carried.dy.toFixed(1)}px for fingers moved 30, 40px` : 'nothing drawn in both frames');

// The lurch: lift one finger, nudge the one that stayed.
reset();
pointer('pointerup', 380, 340, { pointerId: 11 });
pointer('pointermove', 586, 340, { pointerId: 12 });
flush(4);
const resumed = snapshot();
const nudge = mapShift(dragged, resumed);
const jump = nudge ? Math.hypot(nudge.dx, nudge.dy) : 0;
check('lifting one finger does not jerk the map', !!nudge && jump < 20,
    `a 6px nudge moved the map ${jump.toFixed(0)}px`);
check('and the finger that stayed keeps panning', jump > 1, `${jump.toFixed(1)}px`);

// A pinch must never end as a tap on whatever was under a finger — the first
// finger up included.
pointer('pointerup', 586, 340, { pointerId: 12 });
flush(3);
check('a pinch never counts as a tap', selections.length === tapsBefore,
    JSON.stringify(selections.slice(tapsBefore)));

// …nor a third finger landing on a country during it: that finger began a
// gesture of its own, and lifting it unmoved selected the country.
{
    const name = regionLabel(home());
    const before = selections.length;
    if (name) {
        pointer('pointerdown', name.x - 120, name.y, { pointerId: 21 });
        pointer('pointerdown', name.x + 120, name.y, { pointerId: 22 });
        pointer('pointerdown', name.x, name.y, { pointerId: 23 });
        pointer('pointerup', name.x, name.y, { pointerId: 23 });
        pointer('pointerup', name.x - 120, name.y, { pointerId: 21 });
        pointer('pointerup', name.x + 120, name.y, { pointerId: 22 });
        flush(3);
    }
    check('a third finger on a country during a pinch is no tap', !!name && selections.length === before,
        name ? JSON.stringify(selections.slice(before)) : 'no region name drawn');
}

// ---- the sheet's floor follows the frame ---------------------------------
// A frame much narrower than the sheet may zoom out to the world's whole width
// (`flatMinK`); a wider one may not. When the frame widens under a camera that
// was out there, the camera comes back to the new floor, and a move that was
// aimed under it still arrives instead of chasing a zoom it can never reach.
console.log('\n--- the sheet\'s floor follows the frame ---');
{
    resizeTo(390, 600);
    home();
    wheelTo(0.05, 195, 300);
    flush(30);
    const narrowK = cam().k;
    check('a phone-shaped frame zooms the sheet out past 1, toward the whole world', narrowK < 0.6,
        `k ${narrowK.toFixed(3)}`);
    resizeTo(900, 600);
    flush(30);
    check('…widening the frame brings the zoom back up to the floor', cam().k >= 1 - 1e-9,
        `k ${cam().k.toFixed(3)}`);

    // A course spread over every country is framed at the narrow frame's
    // floor; the frame widens while the camera is still on its way.
    const anyPoint = trace.points.values().next().value;
    const everywhere = {
        ...trace, journey: [],
        points: new Map(atlas.regions.flatMap(r => r.topics.map(t => [t.id, anyPoint]))),
    };
    resizeTo(390, 600);
    home();
    renderWith({ trace: everywhere, journeyStep: null });
    globalThis.__act(() => handle.ref.current.frameOnCourse(everywhere));
    flush(3);
    resizeTo(900, 600);
    flush(600);
    check('…and a move aimed under a floor that rose still arrives', handle.ref.current.settled() && cam().k >= 1 - 1e-9,
        `settled ${handle.ref.current.settled()}, k ${cam().k.toFixed(3)}`);
    renderWith({ trace: null, journeyStep: null });
    home();
}

// --- the planet draws what shows, at the detail it shows ---------------------
//
// A frame's cost on a phone is how many points it projects and how many shapes
// it paints. Zoomed out, a coastline's points fall several to a pixel, and the
// planet projected every one of them on every frame of a turn; zoomed in, most
// of the near side is off the frame, and every topic dot there was painted
// anyway. Asked of the drawn frame, against itself at two zooms, so neither
// answer is a constant tied to one library.
console.log('\n--- the planet draws what shows ---');
{
    const el4 = window.document.createElement('div');
    window.document.body.appendChild(el4);
    const props = {
        regions: atlas.regions, selectedId: null, onSelect: () => { },
        onOpenTopic: () => { }, matches: null, dark: true, theme: 'dark',
        accent: '#8b5cf6', hues: courseHueMap, trace: null, journeyStep: null,
        colorMode: 'mastery', fullscreen: false, onToggleFullscreen: () => { },
    };
    const g = globalThis.__mountGlobe(el4, props);
    // Its cities are at hand only while no other library was mapped since.
    for (let i = 0; i < 400 && !g.ref.current.citiesSettled(); i++) { await new Promise(r => setTimeout(r, 25)); flush(1); }
    flush(20);
    const canvas4 = el4.querySelector('canvas');
    const k = () => g.ref.current.camera().k;
    const zoomTo = (to) => {
        const e = new window.Event('wheel', { bubbles: true, cancelable: true });
        Object.assign(e, { deltaY: -Math.log(to / k()) / 0.0015, deltaMode: 0, clientX: 450, clientY: 300 });
        globalThis.__act(() => canvas4.dispatchEvent(e));
        flush(120);
        reset();
        // A move the reader made, so the frame is drawn again from still.
        globalThis.__act(() => canvas4.dispatchEvent(
            new PointerEventPolyfill('pointermove', { clientX: 3, clientY: 3, bubbles: true })));
        flush(3);
        return snapshot();
    };
    // The coast is the one line drawn at every zoom in one ink and width.
    // More coasts come in as the reader zooms, so the measure is the points
    // a coast stroke carries on average, not the frame's total (the fixture
    // drew 184 a stroke at both zooms before the change).
    const COAST_W = 1.25;
    const perCoast = (snap) => {
        const coasts = snap.strokes.filter(s => s.w === COAST_W);
        return coasts.length ? coasts.reduce((n, s) => n + s.pts.length, 0) / coasts.length : 0;
    };
    globalThis.__act(() => g.ref.current.reset());
    flush(120);
    const k0 = k();
    const nFar = perCoast(zoomTo(k0));
    const nNear = perCoast(zoomTo(k0 * 2.5));
    check('zoomed out, the planet projects fewer of a coast\'s points than zoomed in on the same side',
        nFar > 10 && nFar < nNear * 0.9,
        `${nFar.toFixed(1)} points a coast at k ${k0.toFixed(2)}, ${nNear.toFixed(1)} at ${(k0 * 2.5).toFixed(2)}`);
    // Far out a country is one colour with nothing on it. Closer, it opens: a
    // city is a fill one clip deeper than the land, and stands on the colour the
    // whole country had, with a circle in every city that is on the frame.
    const cityFills = (snap) => {
        const land = snap.fills.filter(f => f.rule === 'evenodd' && f.n > 8);
        const depth = Math.min(...land.map(f => f.clips));
        return snap.fills.filter(f => f.rule === 'evenodd' && f.clips > depth).length;
    };
    const spots = (snap) => snap.arcs.filter(a => a.r < 30 && a.f).length;
    const colours = (snap) => new Set(landColours(snap).map(f => f.f));
    const away = zoomTo(k0), near = zoomTo(k0 * 2.5);
    check('far out every country is whole: no cities, no circles', cityFills(away) === 0 && spots(away) === 0,
        `${cityFills(away)} cities, ${spots(away)} circles at k ${k0.toFixed(2)}`);
    check('…closer they open into cities, each with its circle', cityFills(near) > 0 && spots(near) > 0,
        `${cityFills(near)} cities, ${spots(near)} circles at k ${(k0 * 2.5).toFixed(2)}`);
    check('…and the country keeps its colour as it opens', [...colours(near)].every(f => colours(away).has(f)),
        [...colours(near)].filter(f => !colours(away).has(f)).join(', '));
    // A name stands beside its own circle and clear of every other, whole: a
    // name ending against a neighbour's half circle read as that circle's.
    const onCircles = (zooms) => {
        const touched = [];
        let asked = 0;
        for (const to of zooms) {
            const snap = zoomTo(k0 * to);
            const rings = snap.arcs.filter(c => c.r > 2 && c.r < 12);
            for (const t of snap.texts.filter(isTopicName)) {
                asked++;
                const half = t.t.length * 6.2 / 2 + 3, top = t.y - t.size * 0.85, foot = t.y + t.size * 0.31;
                const hit = rings.find(c => c.x > t.x - half - c.r && c.x < t.x + half + c.r && c.y > top - c.r && c.y < foot + c.r);
                if (hit) touched.push(`${t.t} at x${to}`);
            }
        }
        return { asked, touched, said: `${touched.length} of ${asked} names: ${touched.slice(0, 4).join(', ')}` };
    };
    const calm = onCircles([2, 2.5, 3, 3.5, 4, 5, 6, 7]);
    check('a topic\'s name touches no circle', calm.asked > 10 && calm.touched.length === 0, calm.said);
    // A search dims every circle it did not find, and a dimmed one is still there.
    const third = new Set(atlas.regions.flatMap(r => r.topics.map(t => t.id)).filter((_, i) => i % 3 === 0));
    globalThis.__act(() => g.root.render(globalThis.__globeElement({ ...props, ref: g.ref, matches: third })));
    flush(5);
    const searched = onCircles(Array.from({ length: 29 }, (_, i) => 2 + i / 4));
    check('…nor one a search has dimmed', searched.asked > 10 && searched.touched.length === 0, searched.said);
    globalThis.__act(() => g.root.render(globalThis.__globeElement({ ...props, ref: g.ref })));
    flush(5);

    // A name stands inside its own city where the city has the room. Asked of
    // the borders as they were drawn: at rest, close in, most names cross none.
    // The map looks for the place once it has rested, so the check waits.
    const crossed = (snap) => {
        const depth = Math.min(...snap.fills.filter(f => f.rule === 'evenodd' && f.n > 8).map(f => f.clips));
        const cities = snap.fills.filter(f => f.rule === 'evenodd' && f.clips > depth);
        return snap.texts.filter(isTopicName).map(t => {
            const half = t.t.length * 6.2 / 2, x0 = t.x - half, x1 = t.x + half, y0 = t.y - t.size * 0.7, y1 = t.y;
            const cuts = cities.some(({ pts }) => {
                let from = pts[0], start = pts[0];
                const enters = (a, b) => {
                    for (let i = 0; i <= 40; i++) {
                        const x = a.x + (b.x - a.x) * i / 40, y = a.y + (b.y - a.y) * i / 40;
                        if (x > x0 && x < x1 && y > y0 && y < y1) return true;
                    }
                    return false;
                };
                for (const p of pts.slice(1)) {
                    if (p.move) { if (enters(from, start)) return true; start = p; } else if (enters(from, p)) return true;
                    from = p;
                }
                return enters(from, start);
            });
            return { ...t, cuts };
        });
    };
    // A map at rest draws nothing until it is asked to: the frame's own size,
    // said again, asks for the same picture once more.
    const redrawn = () => {
        reset();
        resizeTo(frameBox.w, frameBox.h);
        flush(1);
        return snapshot();
    };
    const rested = async (to) => {
        zoomTo(to);
        for (let i = 0; i < 3; i++) { await new Promise(r => setTimeout(r, 110)); flush(40); }
        return redrawn();
    };
    const homes = [];
    for (const to of [4, 5, 6, 7]) homes.push(...crossed(await rested(k0 * to)));
    // A third, not a quarter: with the country's name gone, the topics it used to
    // keep silent are named too, long ones in small places among them.
    const over = homes.filter(t => t.cuts);
    check('close in, topics\' names stand inside their own borders', homes.length > 10 && over.length <= homes.length / 3,
        `${over.length} of ${homes.length} lines cross a border: ${over.slice(0, 4).map(t => t.t).join(', ')}`);
    // Close in or not, no name stands mostly on other ground: there it would be
    // read as that ground's. One with no better place waits for the reader.
    const astray = [];
    let placedNames = 0;
    // On a phone's frame, where a city is small beside its name.
    resizeTo(390, 700);
    flush(20);
    for (const to of [2, 2.5, 3, 4]) {
        const snap = await rested(k0 * to);
        const depth = Math.min(...snap.fills.filter(f => f.rule === 'evenodd' && f.n > 8).map(f => f.clips));
        const cities = snap.fills.filter(f => f.rule === 'evenodd' && f.clips > depth).map(f => f.pts);
        const cityOf = (x, y) => cities.findIndex(pts => {
            let odd = false, start = 0;
            for (let i = 0; i < pts.length; i++) {
                if (pts[i].move) start = i;
                const a = pts[i], b = i + 1 < pts.length && !pts[i + 1].move ? pts[i + 1] : pts[start];
                if ((a.y > y) !== (b.y > y) && x < a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y)) odd = !odd;
            }
            return odd;
        });
        const rings = snap.arcs.filter(c => c.r > 2 && c.r < 12);
        for (const t of snap.texts.filter(isTopicName)) {
            const near = rings.reduce((a, b) => (Math.hypot(b.x - t.x, b.y - t.y) < Math.hypot(a.x - t.x, a.y - t.y) ? b : a), rings[0]);
            const home = near && cityOf(near.x, near.y);
            if (home == null || home < 0) continue;
            placedNames++;
            const half = t.t.length * 6.2 / 2;
            const over = [-1, -0.5, 0, 0.5, 1].filter(s => cityOf(t.x + half * s, t.y - t.size * 0.35) !== home).length;
            if (over > 3) astray.push(`${t.t} at x${to}`);
        }
    }
    // A search names what it found, room or not, and gives the place up again
    // when it is cleared, on a map nobody moved.
    const lines = (snap) => snap.texts.filter(isTopicName).map(t => `${t.t} ${Math.round(t.x)} ${Math.round(t.y)}`).sort().join('|');
    const plain = lines(await rested(k0 * 2));
    const search = async (found) => {
        globalThis.__act(() => g.root.render(globalThis.__globeElement({ ...props, ref: g.ref, matches: found })));
        for (let i = 0; i < 3; i++) { await new Promise(r => setTimeout(r, 110)); flush(40); }
        return lines(redrawn());
    };
    // Searched for on the way there, so the places are taken for the search.
    await rested(k0 * 3);
    await search(new Set(atlas.regions.flatMap(r => r.topics.map(t => t.id))));
    const named = lines(await rested(k0 * 2)), cleared = await search(null);
    check('a search names topics that had no room, and clearing it takes those names away',
        named.split('|').length > plain.split('|').length && cleared.split('|').length <= plain.split('|').length,
        `${plain.split('|').length} lines, ${named.split('|').length} searched, ${cleared.split('|').length} cleared`);
    resizeTo(900, 600);
    flush(20);
    check('no name stands mostly on other ground', placedNames > 5 && astray.length === 0,
        `${astray.length} of ${placedNames}: ${astray.slice(0, 4).join(', ')}`);
    // A name on its way to another place fades in there: none is anywhere at
    // full strength that it was not a frame before. And then the map is quiet.
    const hops = [];
    let watched = 0;
    for (const to of [7, 3.2, 6, 2.8, 5, 3.6, 4.4]) {
        zoomTo(k0 * to);
        let last = null;
        for (let i = 0; i < 24; i++) {
            if (i % 6 === 5) await new Promise(r => setTimeout(r, 100));
            reset();
            resizeTo(frameBox.w, frameBox.h);
            flush(1);
            const now = snapshot().texts.filter(isTopicName);
            // By the line: a name broken another way is at another place too.
            for (const n of last ? now : []) {
                watched++;
                if (n.a > 0.3 && !last.some(p => p.t === n.t && Math.hypot(n.x - p.x, n.y - p.y) < 3)) hops.push(`${n.t} at x${to}`);
            }
            last = now;
        }
    }
    check('no name hops: at another place it fades in', watched > 100 && hops.length === 0,
        `${hops.length} of ${watched}: ${hops.slice(0, 4).join(', ')}`);
    await rested(k0 * 7);
    const quiet = rec.rects;
    for (let i = 0; i < 3; i++) { await new Promise(r => setTimeout(r, 110)); flush(12); }
    check('…and a rested map draws nothing', rec.rects === quiet, `${rec.rects - quiet} fills`);
    // Pointing at things moves no name.
    const spotsOf = (snap) => snap.texts.filter(isTopicName).map(t => `${t.t} ${t.x.toFixed(1)} ${t.y.toFixed(1)}`).sort().join('|');
    const rest = snapshot(), before = spotsOf(rest);
    const pointed = [];
    for (const c of rest.arcs.filter(c => c.r > 2 && c.r < 12).slice(0, 6)) {
        globalThis.__act(() => canvas4.dispatchEvent(new PointerEventPolyfill('pointermove', { clientX: c.x, clientY: c.y, bubbles: true })));
        flush(20);
        await new Promise(r => setTimeout(r, 110));
        flush(20);
        pointed.push(spotsOf(redrawn()));
    }
    check('…and none moves when the pointer crosses the circles', pointed.length > 2 && pointed.every(s => s === before),
        `${pointed.filter(s => s !== before).length} of ${pointed.length} times`);
    // A topic renamed under a map nobody moves gets its new name.
    const shown = homes.at(-1).t, topicOf = atlas.regions.flatMap(r => r.topics).find(t => t.title.startsWith(shown));
    const renamed = atlas.regions.map(r => ({ ...r, topics: r.topics.map(t => (t.id === topicOf.id ? { ...t, title: 'Quartz clocks' } : t)) }));
    globalThis.__act(() => g.root.render(globalThis.__globeElement({ ...props, regions: renamed, ref: g.ref })));
    for (let i = 0; i < 3; i++) { await new Promise(r => setTimeout(r, 110)); flush(40); }
    const after = redrawn().texts.map(t => t.t);
    check('a topic renamed under a still map gets its new name', after.join(' ').includes('Quartz') && !after.includes(shown),
        after.join(' | '));
    globalThis.__act(() => g.root.render(globalThis.__globeElement({ ...props, ref: g.ref })));
    flush(5);
    globalThis.__act(() => g.ref.current.reset());
    flush(120);
    zoomTo(k0 * 2.5);

    // A search still marks what it found. Before the change the fixture painted
    // 33 dots here, 26 of them off the frame.
    globalThis.__act(() => g.root.render(globalThis.__globeElement({
        ...props, ref: g.ref, matches: new Set(atlas.regions.flatMap(r => r.topics.map(t => t.id))),
    })));
    flush(5);
    const close = zoomTo(4.5);
    const dots = close.arcs.filter(a => a.r < 30);
    const outside = dots.filter(a => !inFrame(a, a.r + 1));
    check('zoomed in, every topic dot painted is on the frame', dots.length >= 3 && outside.length === 0,
        `${dots.length} dots painted, ${outside.length} off the frame at k ${k().toFixed(2)}`);

    // A picked topic's city wears one light and one outline. A fresh copy of the
    // atlas looks the card's topic up again for the pin and for the pointer,
    // and two answers for one topic drew the city twice as strong.
    const near4 = dots.filter(a => inFrame(a, -60)).sort((a, b) => Math.hypot(a.x - 450, a.y - 300) - Math.hypot(b.x - 450, b.y - 300))[0];
    for (const type of ['pointermove', 'pointerdown', 'pointerup']) {
        globalThis.__act(() => canvas4.dispatchEvent(new PointerEventPolyfill(type, { clientX: near4.x, clientY: near4.y, bubbles: true })));
    }
    flush(60);
    // The outline is the only stroke this wide. One frame each: the one drawn when the regions arrive.
    const outlines = (regions) => {
        reset();
        globalThis.__act(() => g.root.render(globalThis.__globeElement({ ...props, ref: g.ref, regions })));
        flush(1);
        return snapshot().strokes.filter(s => s.w === 5).length;
    };
    const one = outlines(atlas.regions);
    const two = outlines(atlas.regions.map(r => ({ ...r })));
    // On this dark page the ground under a pointed-at circle goes deeper, never
    // brighter: a proven circle is bright, and lost its contrast on a lit ground.
    const wash = snapshot().fills.filter(f => f.rule === 'evenodd').at(-1);
    check('a picked topic\'s city moves away from its circle', !!wash && wash.a < 1 && parseInt(wash.f.slice(1, 3), 16) < 0x40,
        `washed with ${wash?.f} at ${wash?.a}`);
    check('a picked topic\'s city is outlined once, a fresh copy of the atlas or not', one === 1 && two === 1, `outlined ${one} times, then ${two}`);
    globalThis.__act(() => g.root.unmount());
    el4.remove();
}

// A page can lay a still of the old land over the planet while new land is built under it. A name lies
// over both: one that came with its country then would stand on the sea of the still.
console.log('\n--- new land under a still of the old ---');
{
    const el7 = window.document.createElement('div');
    window.document.body.appendChild(el7);
    let veiled = false;
    const layer = window.document.createElement('canvas');
    const stage = { inset: 0, drift: false, lights: () => [], covered: () => [], names: () => layer, veiled: () => veiled, onPaint() { }, onTake() { } };
    const props = (regions) => ({ ...sheetProps, regions, controls: false, stage, hues: courseHueMap });
    const g = globalThis.__mountGlobe(el7, props([]));
    const shown = async (regions) => {
        if (regions) globalThis.__act(() => g.root.render(globalThis.__globeElement({ ...props(regions), ref: g.ref })));
        const seen = new Set();
        for (let i = 0; i < 24; i++) {
            globalThis.__act(() => g.ref.current.redraw());
            reset(); flush(4);
            for (const t of snapshot().texts) if (t.weight >= 700 && t.a > 0.02) seen.add(t.t);
            await new Promise(r => setTimeout(r, 5));
        }
        return seen;
    };
    await shown();
    veiled = true;
    const under = await shown(atlas.regions);
    check('a new country has no name while the old land still lies over it', under.size === 0, [...under].join(', '));
    veiled = false;
    const after = await shown();
    check('…and has it once its land is seen', after.size > 2, `${after.size} lines`);
    veiled = true;
    const kept = await shown(atlas.regions.slice(0, -1));
    check('…and the names that were there stay meanwhile', kept.size > 2 && [...kept].every(t => after.has(t)), `${kept.size} of ${after.size} lines`);
    // Where a page has the planet look, and what it is told of it.
    {
        const map = g.ref.current, topics = atlas.regions[0].topics, u = map.placeOf(topics[0].id);
        check('a topic has its place on the planet, and one that is not on it has none',
            !!u && Math.abs(Math.hypot(...u) - 1) < 1e-6 && topics.every(t => map.placeOf(t.id)) && map.placeOf(-1) === null, JSON.stringify(u));
        const off = () => { const v = map.view(), s = v.spot(u); return Math.hypot(s.x - v.cx, s.y - v.cy); };
        // To the far side first, so that there is a way to go.
        globalThis.__act(() => map.face(u.map(x => -x), 1.2, { instant: true }));
        for (let i = 0; i < 20; i++) { flush(4); await new Promise(r => setTimeout(r, 5)); }
        const behind = map.view().spot(u).front < 0, before = map.atRest(1);
        globalThis.__act(() => map.face(u, 1.9, { omega: 1.3 }));
        flush(2);
        const under = map.atRest(1);
        let frames = 0;
        while (!map.atRest(1) && frames < 3000) { flush(1); frames++; }
        check('the planet turns to a place and is at rest when it is there, not before',
            behind && before && !under && frames > 10 && off() < 2 && map.view().spot(u).front > 0.99 && Math.abs(map.camera().k - 1.9) < 0.02,
            `behind ${behind}, rest ${before} ${under}, ${frames} frames, ${off().toFixed(2)} px off, k ${map.camera().k.toFixed(2)}`);
        globalThis.__act(() => map.face(u.map(x => -x), 1.2, { instant: true }));
        flush(1);
        check('...and at once where it may not move', map.view().spot(u).front < -0.99 && Math.abs(map.camera().k - 1.2) < 0.02, `${map.view().spot(u).front.toFixed(3)}`);
        globalThis.__act(() => map.face(u, 1, { instant: true }));
        flush(4);
    }
    // It is a picture behind a page's words: a press on it does nothing, so it does not stop the planet.
    {
        const land = el7.querySelector('canvas'), own = stage.onTake;
        let taken = 0;
        stage.onTake = () => { taken++; };
        const at = (type, x, pointerId = 1) => globalThis.__act(() => land.dispatchEvent(new PointerEventPolyfill(type, { clientX: x, clientY: 300, bubbles: true, pointerId })));
        const from = g.ref.current.camera();
        at('pointerdown', 450); at('pointermove', 452); at('pointermove', 453); at('pointerup', 453);
        const cam = g.ref.current.camera();
        check('a press on a page\'s planet does not take it in hand', taken === 0 && cam.yaw === from.yaw && cam.pitch === from.pitch, `${taken} ${cam.yaw - from.yaw}`);
        at('pointerdown', 450); at('pointermove', 470); at('pointermove', 500); at('pointerup', 500);
        check('…and a drag does, and turns it', taken === 1 && Math.abs(g.ref.current.camera().yaw - from.yaw) > 0.05, `${taken} ${g.ref.current.camera().yaw - from.yaw}`);
        at('pointerdown', 450, 1); at('pointerdown', 500, 2); at('pointerup', 450, 1); at('pointerup', 500, 2);
        check('…and two fingers do', taken === 2, taken);
        check('…and neither the keyboard nor a reader\'s voice stops at it', !land.hasAttribute('tabindex') && !land.hasAttribute('role'));
        stage.onTake = own;
    }
    globalThis.__act(() => g.root.unmount());
    el7.remove();
}

// The cities are built beside the map and can fail; until they are there the
// circles and names still say which topics a country holds. One country fewer is
// an atlas nobody has built cities for, and nothing here waits, so none land.
console.log('\n--- the map before its cities ---');
{
    const el5 = window.document.createElement('div');
    window.document.body.appendChild(el5);
    const chosen = [];
    const g = globalThis.__mountGlobe(el5, {
        ...sheetProps, regions: atlas.regions.slice(1), onOpenTopic: (t) => chosen.push(t.id), hues: courseHueMap,
    });
    flush(20);
    const canvas5 = el5.querySelector('canvas');
    const at = (type, x, y) => globalThis.__act(() => canvas5.dispatchEvent(
        new PointerEventPolyfill(type, { clientX: x, clientY: y, bubbles: true })));
    const e = new window.Event('wheel', { bubbles: true, cancelable: true });
    Object.assign(e, { deltaY: -Math.log(3) / 0.0015, deltaMode: 0, clientX: 450, clientY: 300 });
    globalThis.__act(() => canvas5.dispatchEvent(e));
    flush(120);
    reset();
    at('pointermove', 3, 3);
    flush(3);
    const snap = snapshot();
    const rings = snap.arcs.filter(a => a.r > 2 && a.r < 12 && inFrame(a));
    check('close up, a country without cities still shows its circles and their names',
        !g.ref.current.citiesSettled() && rings.length > 3 && snap.texts.some(isTopicName),
        `cities ${g.ref.current.citiesSettled() ? 'landed' : 'not there'}, ${rings.length} circles, ${snap.texts.filter(isTopicName).length} names`);
    const said = rings.slice(0, 12).map(a => { at('pointermove', a.x + a.r + 3, a.y); flush(2); return el5.querySelector('[data-testid="atlas-card"]')?.getAttribute('data-kind'); });
    check('…and the ground beside a circle answers with the topic', said.filter(s => s === 'topic').length >= said.length * 0.7 && said.length > 3,
        said.join(', '));
    globalThis.__act(() => g.root.unmount());
    el5.remove();
}

// A hand on the map already asks for a frame at every move. Names that asked for
// their own on top had the map drawn eight times as often as it was moved.
console.log('\n--- a drag draws once a move ---');
for (const flat of [false, true]) {
    const el6 = window.document.createElement('div');
    window.document.body.appendChild(el6);
    const g = globalThis.__mountGlobe(el6, { ...sheetProps, flat, hues: courseHueMap });
    flush(200);
    const canvas6 = el6.querySelector('canvas');
    const at = (type, x, y) => globalThis.__act(() => canvas6.dispatchEvent(
        new PointerEventPolyfill(type, { clientX: x, clientY: y, bubbles: true, buttons: 1 })));
    at('pointerdown', 300, 300);
    let drew = 0;
    const moves = 40, seenAt = [];
    for (let i = 1; i <= moves; i++) {
        reset();
        at('pointermove', 300 + i * 5, 300);
        for (let f = 0; f < 5; f++) { if (rafQueue.length) { drew++; reset(); } flush(1); }
        seenAt.push(new Map(snapshot().texts.filter(t => t.weight >= 700).map(t => [t.t, t])));
    }
    // On both surfaces a name turns with its land: its step hardly changes.
    let worst = 0, steps = 0;
    for (let i = 4; i < moves; i++) for (const [name, c] of seenAt[i]) {
        const a = seenAt[i - 2].get(name), b = seenAt[i - 1].get(name);
        if (!a || !b) continue;
        steps++;
        worst = Math.max(worst, Math.hypot(c.x - 2 * b.x + a.x, c.y - 2 * b.y + a.y));
    }
    check('…and no country\'s name takes a step of its own', steps > 40 && worst < 1, `${worst.toFixed(2)} px at most, ${steps} steps`);
    check(`${flat ? 'the sheet' : 'the planet'} is drawn about once for every move of the hand`, drew >= moves * 0.9 && drew <= moves * 1.5, `${drew} frames for ${moves} moves`);
    // Let go on the very move that zoomed the names away: they finish on their own.
    const bold = () => snapshot().texts.filter(t => t.weight >= 700), light = () => snapshot().texts.filter(isTopicName);
    const zoom6 = (by) => {
        const e = new window.Event('wheel', { bubbles: true, cancelable: true });
        Object.assign(e, { deltaY: -Math.log(by) / 0.0015, deltaMode: 0, clientX: 450, clientY: 300 });
        globalThis.__act(() => canvas6.dispatchEvent(e));
    };
    at('pointerup', 500, 300);
    const swaps = [], ends = [];
    for (const by of [6, 1 / 6]) {
        zoom6(by);
        for (let f = 0; f < 90; f++) {
            // The map's own timers run on the real clock.
            if (!rafQueue.length) await new Promise(r => setTimeout(r, 70));
            reset(); flush(1);
            const a = bold().filter(t => t.a > 0.26).length, b = light().filter(t => t.a > 0.26).length;
            if (a && b) swaps.push(`${by > 1 ? 'in' : 'out'} ${f}: ${a} and ${b}`);
            if (a || b) ends[by > 1 ? 0 : 1] = { bold: a, light: b, least: Math.min(...[...bold(), ...light()].map(t => t.a)) };
        }
    }
    check('…the countries\' names are gone before the topics\' come, and the other way round',
        !swaps.length && ends[0]?.light > 0 && !ends[0].bold && ends[1]?.bold > 0 && !ends[1].light, `${swaps.slice(0, 4).join('; ')} ${JSON.stringify(ends)}`);
    // A drag that ends while names are fading leaves none half there.
    at('pointerdown', 450, 300);
    let half = 0;
    for (let i = 1; i <= 60 && !half; i++) {
        reset(); at('pointermove', 450 + i * 6, 300); flush(1);
        half = bold().filter(t => t.a > 0.05 && t.a < 0.9).length;
    }
    at('pointerup', 0, 0);
    const byItself = [];
    for (let i = 0; i < 40; i++) {
        await new Promise(r => setTimeout(r, 40));
        if (rafQueue.length) { reset(); flush(1); byItself.push(bold().filter(t => t.a > 0.05 && t.a < 0.9).length); }
    }
    check('…and a drag that ends while a name fades leaves none half there', half > 0 && byItself.length > 0 && byItself.at(-1) === 0 && !rafQueue.length,
        `${half} half there at the end of the drag, then ${byItself.join(' ')}`);
    globalThis.__act(() => g.root.unmount());
    el6.remove();
}

console.log('\n--- land that was traced ahead ---');
// A page whose land changes under the reader's eyes has it traced beside the page (`landBuild.ts`).
// The map has to take that land and not trace its own: here it is empty, so taken it draws none.
{
    const known = globalThis.Worker, el7 = document.createElement('div');
    document.body.appendChild(el7);
    globalThis.Worker = class {
        postMessage() { setTimeout(() => this.onmessage({ data: { land: { territories: [], borders: [], coasts: [], waterlines: [], landShare: 0 } } })); }
        terminate() { }
    };
    const some = atlas.regions.slice(0, 5), others = atlas.regions.slice(0, 4);
    const landOf = (regions) => {
        reset();
        const g = globalThis.__mountAtlas(el7, { ...sheetProps, regions });
        // Not `settle()`, which draws the page's other map again.
        flush(60);
        const n = snapshot().fills.filter(f => f.rule === 'evenodd' && f.n > 8).length;
        globalThis.__act(() => g.root.unmount());
        return n;
    };
    await globalThis.__prepareLand(some);
    globalThis.Worker = known;
    const taken = landOf(some), own = landOf(others);
    check('the map takes the land that was traced for its places, and traces any other itself', taken === 0 && own > 0, `${taken} pieces of land, then ${own}`);
    el7.remove();
}

console.log(`\n${pass} passed, ${fail} failed`);
await library.cleanup();   // a fixture run leaves a scratch database and a stub server behind
process.exit(fail ? 1 : 0);
