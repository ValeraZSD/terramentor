#!/usr/bin/env node
/**
 * tools/drawing-board-gates.mjs — the drawing board behind the assistant's "+".
 *
 *   node tools/drawing-board-gates.mjs
 *
 * A board to work something out by hand and put it in the message as a
 * picture. What this suite pins:
 *
 *   1. the model (`src/utils/drawing.ts`): a drawing is a list of operations,
 *      so undo, redo and clear are exact and a clear is undone like anything
 *      else; an operation the learner could not see (a clear of a blank board,
 *      an eraser stroke nowhere near a line) is not added, so Undo never
 *      visibly does nothing; a stylus's pressure moves the line's width and a
 *      mouse or a finger keeps one width; a line drawn piece by piece as its
 *      samples arrive is exactly the line drawn whole; the picture is cut to
 *      the drawing with at least 24 pixels of margin, centred on it, never
 *      more than twice as wide as tall (the paper carries on
 *      past the board's edge, its lines at the same step) and at most 2048
 *      pixels long; who may draw (one line at a time, the main button, no
 *      finger once a stylus has touched the board);
 *   2. the board, mounted in jsdom from the real `AttachMenu`: "Draw" is in the
 *      "+" menu with a mouse and on a touch screen; a mouse line keeps one
 *      width, a stylus line follows its pressure, a finger after a stylus draws
 *      nothing, the eraser rubs out (`destination-out`) and only ink; undo,
 *      redo and clear, by button and by Ctrl+Z / Ctrl+Y; the hand-on button is
 *      off until something is drawn; closing keeps the drawing, handing it on
 *      gives the composer one PNG `File` named for when it was drawn and empties
 *      the board; the board follows the theme (a dark page in the dark one)
 *      and the picture is sent as drawn, the board's page and ink; a
 *      file dropped on the board never reaches the chat's drop; and nothing in
 *      the whole flow makes a request.
 *
 * Deterministic: no server, no model, no network.
 */
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bundleTs } from './lib/bundleTs.mjs';

const require = createRequire(import.meta.url);
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

let pass = 0, fail = 0;
function ok(name, cond, detail = '') {
    if (cond) { pass++; console.log(`  ok    ${name}`); }
    else { fail++; console.log(`  FAIL  ${name}${detail ? `\n        ${String(detail).slice(0, 600)}` : ''}`); }
}

// A folder of this run's own under node_modules/.cache, so the bundles find
// `react` from there and another checkout running the suite never shares it.
const cacheRoot = join(repoRoot, 'node_modules', '.cache');
mkdirSync(cacheRoot, { recursive: true });
const scratch = mkdtempSync(join(cacheRoot, 'drawing-board-gates-'));
process.once('exit', () => rmSync(scratch, { recursive: true, force: true }));

// ---- 1. the model ------------------------------------------------------------------
console.log('1. the model: operations, widths, pieces, the picture\'s frame, who may draw');
const modelFile = await bundleTs('src/utils/drawing.ts', scratch, {
    what: 'drawing model',
    needs: ['commit', 'undo', 'redo', 'isBlank', 'anyInk', 'shownStrokes', 'widthAt', 'smoothPressure', 'strokeSegments', 'inkBounds', 'exportRect', 'exportScale', 'paperLines', 'mayDraw', 'isEraserEnd', 'drawingFileName'],
});
if (!modelFile) process.exit(0);
const M = typeof modelFile === 'string' ? await import(pathToFileURL(modelFile).href) : modelFile;

const pts = (...xy) => xy.flatMap(([x, y, p = 0.5]) => [x, y, p]);
const pen = (points, extra = {}) => ({ kind: 'stroke', stroke: { tool: 'pen', ink: 'ink', pressure: false, points, ...extra } });
const eraser = points => ({ kind: 'stroke', stroke: { tool: 'eraser', ink: 'ink', pressure: false, points } });

{
    let h = M.EMPTY_HISTORY;
    h = M.commit(h, pen(pts([10, 10], [50, 50])));
    h = M.commit(h, pen(pts([60, 10], [90, 40])));
    ok('two lines are two operations', h.done.length === 2 && h.undone.length === 0);
    const u = M.undo(h);
    ok('undo takes the last one back, redo puts the same one back', u.done.length === 1 && u.undone.length === 1 && M.redo(u).done[1] === h.done[1]);
    const branched = M.commit(u, pen(pts([0, 90], [40, 90])));
    ok('a new line after an undo empties the redo list', branched.undone.length === 0 && branched.done.length === 2);
    const cleared = M.commit(h, { kind: 'clear' });
    ok('a clear empties the board and is one operation', M.shownStrokes(cleared.done).length === 0 && cleared.done.length === 3 && M.isBlank(cleared.done));
    ok('undoing a clear brings every line back', M.shownStrokes(M.undo(cleared).done).length === 2);
    ok('a clear of a blank board is not added (an Undo would do nothing visible)', M.commit(M.EMPTY_HISTORY, { kind: 'clear' }) === M.EMPTY_HISTORY && M.commit(cleared, { kind: 'clear' }) === cleared);
    ok('an eraser stroke nowhere near a line is not added', M.commit(h, eraser(pts([300, 300], [340, 300]))) === h);
    const rubbed = M.commit(h, eraser(pts([20, 20], [40, 40])));
    ok('an eraser stroke over a line is added', rubbed.done.length === 3 && rubbed.done[2].stroke.tool === 'eraser');
    ok('a stroke with no points is not added', M.commit(h, pen([])) === h);
    ok('an eraser stroke alone leaves the board blank (nothing to send)', M.isBlank([eraser(pts([1, 1], [2, 2]))]) && !M.isBlank(h.done));
    ok('pixels hold ink when one is clearly drawn; a faint fringe a rubbed-out line leaves is not ink',
        M.anyInk(new Uint8Array([0, 0, 0, 0, 30, 41, 59, 200])) && !M.anyInk(new Uint8Array([0, 0, 0, 0, 30, 41, 59, 20])) && !M.anyInk(new Uint8Array(0)));
    ok('undo and redo of nothing change nothing', M.undo(M.EMPTY_HISTORY) === M.EMPTY_HISTORY && M.redo(h) === h);
}

{
    const mouse = { tool: 'pen', pressure: false };
    const stylus = { tool: 'pen', pressure: true };
    ok('a mouse or finger line keeps one width whatever pressure it reports', [0, 0.5, 1].every(p => M.widthAt(mouse, p) === M.PEN_WIDTH));
    const light = M.widthAt(stylus, 0.05), hard = M.widthAt(stylus, 1);
    ok('a stylus line is thinner pressed lightly and thicker pressed hard', light < M.PEN_WIDTH && hard > M.PEN_WIDTH && light >= M.PEN_WIDTH * 0.45 && hard <= M.PEN_WIDTH * 1.55, `${light} ${hard}`);
    ok('the eraser keeps its width', M.widthAt({ tool: 'eraser', pressure: true }, 0.1) === M.ERASER_WIDTH && M.widthAt({ tool: 'eraser', pressure: false }, 1) === M.ERASER_WIDTH);
    ok('a stylus that reports 0 while touching is taken as medium', M.smoothPressure(null, 0) === 0.5);
    const s1 = M.smoothPressure(0.2, 1);
    ok('a jump in pressure is smoothed, not followed at once', s1 > 0.2 && s1 < 1, String(s1));
}

{
    // A line drawn as its samples arrive, piece by piece, then ended.
    const all = pts([0, 0], [10, 2], [20, 8], [30, 18], [38, 30], [42, 44]);
    const growing = { tool: 'pen', ink: 'ink', pressure: false, points: [] };
    const drawnLive = [];
    for (let i = 0; i < all.length; i += 3) {
        growing.points.push(all[i], all[i + 1], all[i + 2]);
        drawnLive.push(...M.strokeSegments(growing, false, drawnLive.length));
    }
    drawnLive.push(...M.strokeSegments(growing, true, drawnLive.length));
    const whole = M.strokeSegments({ ...growing, points: all }, true);
    ok('a line drawn piece by piece is the same line drawn whole', JSON.stringify(drawnLive) === JSON.stringify(whole), `${drawnLive.length} vs ${whole.length}`);
    ok('it starts at the first sample and ends at the last', whole[0].x0 === 0 && whole[0].y0 === 0 && whole.at(-1).x1 === 42 && whole.at(-1).y1 === 44);
    ok('each piece starts where the one before ended (no gap, no overlap jump)', whole.every((s, i) => i === 0 || (s.x0 === whole[i - 1].x1 && s.y0 === whole[i - 1].y1)));
    ok('the inner pieces are curves through the samples', whole.slice(1, -1).every(s => Array.isArray(s.c)));
    const tap = { tool: 'pen', ink: 'ink', pressure: false, points: pts([5, 5]) };
    ok('a tap is one dot once it ends, nothing while the pen is still down', M.strokeSegments(tap, false).length === 0 && M.strokeSegments(tap, true).length === 1);
}

{
    const small = M.exportRect({ x0: 500, y0: 300, x1: 520, y1: 320 });
    ok('a small drawing gets a page 240 wide and half that tall, centred on it',
        small.x1 - small.x0 === 240 && small.y1 - small.y0 === 120 && Math.abs((small.x0 + small.x1) / 2 - 510) <= 1 && Math.abs((small.y0 + small.y1) / 2 - 310) <= 1, JSON.stringify(small));
    // The chat shows a picture at a fixed height, up to twice as wide: a
    // longer line of working lost its ends there.
    const line = M.exportRect({ x0: 0, y0: 0, x1: 1000, y1: 60 });
    ok('a long line of working is never more than twice as wide as tall, so the chat shows it whole',
        (line.x1 - line.x0) <= 2 * (line.y1 - line.y0) && line.x0 === -24 && line.x1 === 1024 && Math.abs((line.y0 + line.y1) / 2 - 30) <= 1, JSON.stringify(line));
    const big = M.exportRect({ x0: 100, y0: 100, x1: 700, y1: 400 });
    ok('a larger drawing keeps a margin of 24 round it', big.x0 === 76 && big.y0 === 76 && big.x1 === 724 && big.y1 === 424, JSON.stringify(big));
    // A formula written along the top of a phone's board, 400 wide, from edge
    // to edge: kept inside the board, it came out with no margin above it or
    // at its sides and all the spare paper below it.
    const top = M.exportRect({ x0: 10, y0: 10, x1: 390, y1: 130 });
    ok('a drawing along the board\'s top and sides keeps its 24 of margin at the sides and more above and below: the paper carries on past the edge',
        top.x0 === -14 && top.x1 === 414 && top.y0 < 10 - 24, JSON.stringify(top));
    ok('and stays centred in its frame: as much paper above it as below', Math.abs((10 - top.y0) - (top.y1 - 130)) <= 1, JSON.stringify(top));
    // A frame at least 240 tall left this sum in a band of white several times its height.
    ok('with only the paper its shape needs above and below: half the width tall', top.y1 - top.y0 === 214, JSON.stringify(top));
    const corner = M.exportRect({ x0: 2, y0: 3, x1: 20, y1: 30 });
    ok('a drawing in a corner is centred in its frame, the frame reaching past the corner',
        corner.x0 < 0 && corner.y0 < 0 && Math.abs((corner.x0 + corner.x1) / 2 - 11) <= 1 && Math.abs((corner.y0 + corner.y1) / 2 - 16.5) <= 1, JSON.stringify(corner));
    // Written on a phone held upright, then turned sideways: the board is now
    // 228 tall and the working sits below that. It is still the drawing.
    const turned = M.exportRect({ x0: 100, y0: 300, x1: 300, y1: 700 });
    ok('ink past the board\'s edge (the board got smaller) is in the picture with its margin',
        turned.x0 === 76 && turned.x1 === 324 && turned.y0 === 276 && turned.y1 === 724, JSON.stringify(turned));
    ok('the picture is twice the board\'s resolution when that fits', M.exportScale({ x0: 0, y0: 0, x1: 600, y1: 400 }) === 2);
    const huge = { x0: 0, y0: 0, x1: 1900, y1: 900 };
    ok('and at most 2048 pixels on its long edge', Math.round(1900 * M.exportScale(huge)) <= 2048 && M.exportScale(huge) < 2);
    const box = M.inkBounds([pen(pts([10, 10], [50, 60])), eraser(pts([500, 500], [520, 520]))]);
    ok('the drawing\'s box holds the ink only, never the eraser\'s path', box && box.x1 < 100 && box.y1 < 100, JSON.stringify(box));
    ok('a blank board has no box', M.inkBounds([]) === null && M.inkBounds([pen(pts([1, 1])), { kind: 'clear' }]) === null);
}

{
    const area = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 });
    const lined = M.paperLines('lined', area(0, 0, 200, 100)), grid = M.paperLines('grid', area(0, 0, 100, 60)), blank = M.paperLines('blank', area(0, 0, 100, 100));
    ok('ruled paper has rows only, a step apart', lined.columns.length === 0 && JSON.stringify(lined.rows) === JSON.stringify([32, 64, 96]));
    ok('grid paper has rows and columns', JSON.stringify(grid.rows) === JSON.stringify([24, 48]) && JSON.stringify(grid.columns) === JSON.stringify([24, 48, 72, 96]));
    ok('blank paper has none', !blank.rows.length && !blank.columns.length);
    const past = M.paperLines('grid', area(-50, -30, 30, 30));
    ok('past the board\'s edge the lines carry on at the same step, through the edge itself',
        JSON.stringify(past.rows) === JSON.stringify([-24, 0, 24]) && JSON.stringify(past.columns) === JSON.stringify([-48, -24, 0, 24]), JSON.stringify(past));
    const edge = M.paperLines('grid', area(-48, 0, 48, 48));
    ok('a line on the frame\'s own edge is left out', JSON.stringify(edge.columns) === JSON.stringify([-24, 0, 24]) && JSON.stringify(edge.rows) === JSON.stringify([24]), JSON.stringify(edge));
}

{
    const free = { drawing: false, penSeen: false };
    ok('a mouse draws with its main button only', M.mayDraw({ pointerType: 'mouse', button: 0 }, free) && !M.mayDraw({ pointerType: 'mouse', button: 2 }, free));
    ok('one line at a time: a second finger is not a second line', !M.mayDraw({ pointerType: 'touch', button: 0 }, { drawing: true, penSeen: false }));
    ok('a finger draws until a stylus has touched the board, then the palm resting on it does not', M.mayDraw({ pointerType: 'touch', button: 0 }, free) && !M.mayDraw({ pointerType: 'touch', button: 0 }, { drawing: false, penSeen: true }));
    ok('a stylus draws with its tip and its eraser end, not its barrel button', M.mayDraw({ pointerType: 'pen', button: 0 }, free) && M.mayDraw({ pointerType: 'pen', button: 5 }, free) && !M.mayDraw({ pointerType: 'pen', button: 2 }, free));
    ok('the eraser end is known as the eraser', M.isEraserEnd({ pointerType: 'pen', button: 5, buttons: 0 }) && M.isEraserEnd({ pointerType: 'pen', button: -1, buttons: 33 }) && !M.isEraserEnd({ pointerType: 'pen', button: 0, buttons: 1 }) && !M.isEraserEnd({ pointerType: 'mouse', button: 5, buttons: 32 }));
    const name = M.drawingFileName('Drawing', new Date(2026, 11, 3, 9, 5, 7));
    ok('the picture is named for what it is and when, with no character Windows refuses', name === 'Drawing 2026-12-03 09.05.07.png', name);
    ok('a translated word with a slash or a colon still makes a file name', M.drawingFileName('A/B: C', new Date(2026, 0, 1)) === 'A B C 2026-01-01 00.00.00.png' && M.drawingFileName('', new Date(2026, 0, 1)).startsWith('Drawing '));
}

// ---- 2. the board in the page --------------------------------------------------------
console.log('\n2. the board, mounted from the "+" menu in jsdom');
{
    const { JSDOM } = require('jsdom');
    const esbuild = require('esbuild');
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
    const { window } = dom;
    globalThis.window = window;
    globalThis.document = window.document;
    Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
    for (const k of ['HTMLElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
        if (window[k]) globalThis[k] = typeof window[k] === 'function' && !/^[A-Z]/.test(k) ? window[k].bind(window) : window[k];
    }
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;

    // A mouse (fine pointer) or a touch screen, switched between mounts.
    const device = { fine: true };
    window.matchMedia = q => ({
        matches: /pointer:\s*fine/.test(q) ? device.fine : /hover:\s*hover/.test(q) ? device.fine : false,
        media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    });
    // A resize is told to every observer by `resized()`, after `layout` changes.
    const observers = new Set();
    window.ResizeObserver = globalThis.ResizeObserver = class {
        constructor(cb) { this.cb = cb; }
        observe() { observers.add(this); }
        unobserve() {}
        disconnect() { observers.delete(this); }
    };
    const resized = () => { for (const o of observers) o.cb([]); };
    // jsdom lays nothing out: every box is a board of 800 by 500, unless a check changes it.
    const layout = { w: 800, h: 500 };
    Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return layout.w; } });
    Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return layout.h; } });
    window.HTMLElement.prototype.scrollIntoView = () => {};

    // Every request the page makes. The board makes none.
    const requests = [];
    window.fetch = globalThis.fetch = async (url) => { requests.push(String(url)); throw new Error('no network in this suite'); };
    window.XMLHttpRequest = class { open(m, u) { requests.push(String(u)); } send() {} setRequestHeader() {} };

    // A canvas that records what is drawn on it. `log` is every call, in order,
    // with the state it was made in.
    const canvases = [];
    const pixels = { ink: true, reads: [] };
    window.HTMLCanvasElement.prototype.getContext = function getContext(kind) {
        if (kind !== '2d') return null;
        if (this.__ctx) return this.__ctx;
        const canvas = this;
        const log = [];
        canvases.push(canvas);
        const state = { globalCompositeOperation: 'source-over', lineWidth: 1, strokeStyle: '#000', fillStyle: '#000', lineCap: 'butt', lineJoin: 'miter' };
        const record = name => (...args) => { log.push({ name, args, ...state }); };
        const ctx = { canvas };
        for (const k of Object.keys(state)) Object.defineProperty(ctx, k, { get: () => state[k], set: v => { state[k] = v; } });
        for (const m of ['setTransform', 'fillRect', 'beginPath', 'moveTo', 'lineTo', 'quadraticCurveTo', 'arc', 'fill', 'stroke', 'drawImage', 'clearRect', 'rect', 'clip']) ctx[m] = record(m);
        // No pixels here: a read answers as `pixels.ink` says (one opaque pixel, or none).
        ctx.getImageData = (x, y, w, h) => {
            pixels.reads.push({ canvas, x, y, w, h });
            const data = new Uint8ClampedArray(w * h * 4);
            if (pixels.ink && data.length) data[3] = 255;
            return { data, width: w, height: h };
        };
        canvas.__log = log;
        this.__ctx = ctx;
        return ctx;
    };
    // A new size empties a real canvas; the record starts over too.
    for (const dim of ['width', 'height']) {
        const own = Object.getOwnPropertyDescriptor(window.HTMLCanvasElement.prototype, dim);
        Object.defineProperty(window.HTMLCanvasElement.prototype, dim, {
            configurable: true,
            get() { return own.get.call(this); },
            set(v) { own.set.call(this, v); if (this.__log) this.__log.length = 0; },
        });
    }
    const exports = [];
    window.HTMLCanvasElement.prototype.toBlob = function toBlob(cb, type) {
        exports.push({ canvas: this, type, w: this.width, h: this.height, log: [...(this.__log ?? [])] });
        const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
        setTimeout(() => cb(new window.Blob([png], { type })), 0);
    };
    globalThis.Blob = window.Blob;
    globalThis.File = window.File;

    const store = { theme: 'light', themeTint: 'slate', pageTint: 'slate' };
    const clock = [];
    const stubs = {
        'react-i18next': 'export const useTranslation = () => ({ t: (k, o) => (o ? k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => o[n]) : k), i18n: { language: "en" } });',
        'store': 'export const useStore = sel => sel(globalThis.__board.store); export const themeKeyOf = (t, tint) => `${t}:${tint}`;',
        'clock': 'export function useStudyClock(...a) { globalThis.__board.clock.push(a); }',
        'i18n': 'export const currentLocale = () => "en"; export default { language: "en" };',
    };
    globalThis.__board = { store, clock };
    const stubPlugin = {
        name: 'stubs',
        setup(b) {
            b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
            b.onResolve({ filter: /\/hooks\/useStudyClock$/ }, () => ({ path: 'clock', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, a => ({ contents: stubs[a.path], loader: 'js', resolveDir: repoRoot }));
        },
    };
    const bundle = join(scratch, 'board.cjs');
    await esbuild.build({
        stdin: { contents: "export { default as AttachMenu } from './src/components/attachments/AttachMenu.tsx';", resolveDir: repoRoot, loader: 'ts' },
        bundle: true, format: 'cjs', platform: 'node', outfile: bundle, jsx: 'automatic', packages: 'external', logLevel: 'silent',
        plugins: [stubPlugin],
    });
    const React = require('react');
    const { createRoot } = require('react-dom/client');
    const { AttachMenu } = require(bundle);
    const act = fn => React.act(fn);
    const settle = (ms = 10) => act(async () => { await new Promise(r => setTimeout(r, ms)); });

    const added = [];
    const parentDrops = [];
    let drawn = 0;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const mount = () => act(() => root.render(React.createElement('div', { onDrop: () => parentDrops.push(1), 'data-chat': '' },
        React.createElement(AttachMenu, { onFiles: files => added.push(...files), onDrawn: () => { drawn++; } }))));
    await mount();

    const $ = sel => document.querySelector(sel);
    const plus = () => host.querySelector('button[aria-haspopup="menu"]');
    const dialog = () => document.querySelector('[role="dialog"][aria-modal="true"]');
    const button = name => [...(dialog()?.querySelectorAll('button') ?? [])].find(b => b.getAttribute('aria-label')?.startsWith(name) || b.textContent.trim() === name);
    const ink = () => dialog()?.querySelector('canvas[role="img"]');
    const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')].map(b => b.textContent.trim());
    const click = async el => {
        if (!el) throw new Error('a control this suite presses is not on screen (see the FAIL above)');
        await act(async () => { el.click(); });
        await settle();
    };
    const openMenu = async () => { await click(plus()); };
    const openBoard = async () => {
        await openMenu();
        const draw = [...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.trim() === 'Draw');
        await click(draw);
    };
    const pointer = (type, o) => new window.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, buttons: 1, pressure: 0.5, ...o });
    /** A line: down at the first point, moves through the rest, up at the last. */
    const line = async (points, o = {}) => {
        const c = ink();
        const [first, ...rest] = points;
        await act(async () => {
            c.dispatchEvent(pointer('pointerdown', { clientX: first[0], clientY: first[1], pressure: first[2] ?? o.pressure ?? 0.5, ...o }));
            for (const [x, y, p] of rest) c.dispatchEvent(pointer('pointermove', { clientX: x, clientY: y, pressure: p ?? o.pressure ?? 0.5, ...o, button: -1 }));
            const [x, y, p] = points.at(-1);
            c.dispatchEvent(pointer('pointerup', { clientX: x, clientY: y, pressure: p ?? 0, ...o, buttons: 0 }));
        });
        await settle();
    };
    const strokes = () => (ink()?.__log ?? []).filter(e => e.name === 'stroke' || e.name === 'fill');
    const key = async (k, o = {}) => {
        await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o })); });
        await settle();
    };

    // The menu, with a mouse.
    await openMenu();
    ok('"Draw" is in the "+" menu with a mouse', menuItems().includes('Draw'), menuItems().join(' | '));
    await key('Escape');

    await openBoard();
    ok('Draw opens the board, a dialog named "Drawing board"', !!dialog() && document.getElementById(dialog().getAttribute('aria-labelledby'))?.textContent === 'Drawing board');
    ok('the board counts as time in a dialog for the study clock', clock.some(a => a[0] === null && a[1]?.layer === 'dialog' && a[1]?.enabled === true), JSON.stringify(clock.slice(-1)));
    ok('on a blank board, the hand-on button, Undo, Redo and Clear are off', button('Add to message')?.disabled && button('Undo')?.disabled && button('Redo')?.disabled && button('Clear')?.disabled);
    ok('and the hand-on button says why', button('Add to message')?.title === 'Draw something first');
    ok('the paper canvas is drawn (white, with no lines on blank paper)', (() => {
        const paper = dialog().querySelector('canvas[aria-hidden="true"]');
        const fills = (paper?.__log ?? []).filter(e => e.name === 'fillRect');
        return fills.length === 1 && fills[0].fillStyle.toLowerCase() === '#ffffff';
    })());

    // A mouse line.
    await line([[100, 100], [140, 110], [180, 130], [220, 160], [260, 200]], { pointerType: 'mouse', pressure: 0.5 });
    const mouseStrokes = strokes();
    ok('a mouse line is drawn on the ink canvas', mouseStrokes.length >= 3, String(mouseStrokes.length));
    ok('in one width, the pen\'s', mouseStrokes.filter(e => e.name === 'stroke').every(e => e.lineWidth === 3), mouseStrokes.map(e => e.lineWidth).join(','));
    ok('in the theme\'s ink, painted over (not rubbed out)', mouseStrokes.every(e => e.globalCompositeOperation === 'source-over' && e.strokeStyle.toLowerCase() === '#1e293b'), JSON.stringify(mouseStrokes[0]));
    ok('then the hand-on button, Undo and Clear are on; Redo is still off', !button('Add to message').disabled && !button('Undo').disabled && !button('Clear').disabled && button('Redo').disabled);

    // A stylus line with its pressure rising.
    const before = strokes().length;
    await line([[100, 300, 0.05], [130, 300, 0.05], [160, 300, 0.05], [190, 300, 0.05], [220, 300, 1], [250, 300, 1], [280, 300, 1], [310, 300, 1], [340, 300, 1]], { pointerType: 'pen', pointerId: 2 });
    const penWidths = strokes().slice(before).filter(e => e.name === 'stroke').map(e => e.lineWidth);
    ok('a stylus line follows its pressure: thinner pressed lightly, thicker pressed hard', penWidths.length >= 4 && Math.min(...penWidths) < 3 && Math.max(...penWidths) > 3, penWidths.map(w => w.toFixed(2)).join(','));

    // A finger after the stylus: the palm.
    const afterPen = strokes().length;
    await line([[400, 100], [420, 140], [440, 180]], { pointerType: 'touch', pointerId: 3 });
    ok('a finger after a stylus draws nothing (a palm resting on the screen)', strokes().length === afterPen, `${afterPen} -> ${strokes().length}`);

    // A second pointer while a line is being drawn is not a second line.
    {
        const c = ink();
        const n0 = strokes().length;
        await act(async () => {
            c.dispatchEvent(pointer('pointerdown', { pointerType: 'pen', pointerId: 7, clientX: 500, clientY: 100 }));
            c.dispatchEvent(pointer('pointerdown', { pointerType: 'pen', pointerId: 8, clientX: 600, clientY: 100 }));
            c.dispatchEvent(pointer('pointermove', { pointerType: 'pen', pointerId: 8, clientX: 640, clientY: 140 }));
            c.dispatchEvent(pointer('pointerup', { pointerType: 'pen', pointerId: 8, clientX: 640, clientY: 140 }));
            c.dispatchEvent(pointer('pointermove', { pointerType: 'pen', pointerId: 7, clientX: 540, clientY: 120 }));
            c.dispatchEvent(pointer('pointerup', { pointerType: 'pen', pointerId: 7, clientX: 560, clientY: 140, buttons: 0 }));
        });
        await settle();
        const path = ink().__log.filter(e => ['moveTo', 'lineTo', 'quadraticCurveTo', 'arc'].includes(e.name));
        ok('a second pointer pressed while a line is drawn adds nothing of its own (the first line still ends)',
            strokes().length > n0 && !path.some(e => e.args[0] >= 600 || e.args.at(-2) >= 600), JSON.stringify(path.slice(-6).map(e => [e.name, ...e.args.map(v => Math.round(v))])));
        await click(button('Undo'));
    }

    // A line whose pointer capture is lost, with no pointerup after it.
    {
        const c = ink();
        await act(async () => {
            c.dispatchEvent(pointer('pointerdown', { pointerType: 'pen', pointerId: 9, clientX: 300, clientY: 300 }));
            c.dispatchEvent(pointer('pointermove', { pointerType: 'pen', pointerId: 9, clientX: 340, clientY: 330 }));
            c.dispatchEvent(pointer('lostpointercapture', { pointerType: 'pen', pointerId: 9, clientX: 340, clientY: 330, buttons: 0 }));
        });
        await settle();
        const n1 = strokes().length;
        await line([[300, 400], [340, 430], [380, 460]], { pointerType: 'pen', pointerId: 10 });
        ok('a line whose pointer capture is lost ends there, and the next line still draws', strokes().length > n1, `${n1} -> ${strokes().length}`);
        await click(button('Undo'));
        await click(button('Undo'));
    }

    // The eraser.
    const readsBeforeEraser = pixels.reads.length;
    const eraserRadio = [...dialog().querySelectorAll('[role="radio"]')].find(r => r.textContent.includes('Eraser'));
    await click(eraserRadio);
    ok('the eraser is chosen from the same row as the pens', eraserRadio?.getAttribute('aria-checked') === 'true');
    ok('with the eraser, the board shows a ring where it rubs instead of the crosshair', ink().className.includes('cursor-none'));
    const preErase = strokes().length;
    await line([[120, 105], [160, 120], [200, 140]], { pointerType: 'mouse' });
    const erased = strokes().slice(preErase).filter(e => e.name === 'stroke');
    ok('the eraser rubs out ink (destination-out), 24 wide', erased.length > 0 && erased.every(e => e.globalCompositeOperation === 'destination-out' && e.lineWidth === 24), JSON.stringify(erased[0]));
    ok('it draws on the ink canvas only: the paper\'s lines are never rubbed out', (dialog().querySelector('canvas[aria-hidden="true"]').__log ?? []).every(e => e.globalCompositeOperation === 'source-over'));
    // Rubbed out to nothing: the pixels decide, since every pen line is still in the history.
    const inkReads = pixels.reads.slice(readsBeforeEraser);
    ok('after the eraser the board reads its ink pixels, inside the pen lines\' box, once',
        inkReads.length === 1 && inkReads[0].canvas === ink() && inkReads[0].w > 0 && inkReads[0].w < ink().width, JSON.stringify(inkReads.map(r => [r.x, r.y, r.w, r.h])));
    ok('with ink left after the eraser, the hand-on button stays on', !button('Add to message').disabled);
    pixels.ink = false;
    await click(button('Undo'));
    ok('a board with no eraser stroke on it reads no pixels', pixels.reads.length === readsBeforeEraser + 1);
    await click(button('Redo'));
    ok('every pen line rubbed out: nothing to send, the hand-on button is off', button('Add to message').disabled && button('Add to message').title === 'Draw something first', button('Add to message').title);
    pixels.ink = true;
    await click(button('Undo'));
    await click(button('Redo'));
    ok('ink back on the canvas turns it on again', !button('Add to message').disabled);
    // The board gets smaller (a phone turned sideways): the pen lines now reach
    // past its edge, where the canvas cannot show them and the picture still
    // takes them in.
    pixels.ink = false;
    layout.h = 100;
    await act(async () => resized());
    await settle();
    ok('ink past the edge of a board that got smaller keeps the hand-on button on', !button('Add to message').disabled, button('Add to message').title);
    layout.h = 500;
    await act(async () => resized());
    await settle();
    pixels.ink = true;
    await click([...dialog().querySelectorAll('[role="radio"]')].find(r => r.textContent.includes('Blue pen')));

    // Undo and redo, by button and by key.
    await click(button('Undo'));
    ok('Undo takes the eraser stroke back: the canvas is redrawn without it', strokes().length > 0 && strokes().every(e => e.globalCompositeOperation === 'source-over') && !button('Redo').disabled);
    await click(button('Redo'));
    ok('Redo puts it back', strokes().some(e => e.globalCompositeOperation === 'destination-out') && button('Redo').disabled);
    dialog().focus();
    await key('z', { ctrlKey: true });
    ok('Ctrl+Z undoes', !button('Redo').disabled && strokes().every(e => e.globalCompositeOperation === 'source-over'));
    await key('y', { ctrlKey: true });
    ok('Ctrl+Y redoes', button('Redo').disabled && strokes().some(e => e.globalCompositeOperation === 'destination-out'));
    await key('z', { ctrlKey: true });
    await key('z', { ctrlKey: true, shiftKey: true });
    ok('Ctrl+Shift+Z redoes too', button('Redo').disabled);
    // On a Russian layout the key printed Z types я and Y types н: the physical key decides.
    await key('я', { ctrlKey: true, code: 'KeyZ' });
    ok('Ctrl+Z undoes on a layout with no Latin letters', !button('Redo').disabled);
    await key('н', { ctrlKey: true, code: 'KeyY' });
    ok('Ctrl+Y redoes there too', button('Redo').disabled);
    ok('the keys name themselves on the buttons for a mouse user', /\(Ctrl\+?\s?Z\)|\(⌘Z\)/.test(button('Undo').getAttribute('aria-label')), button('Undo').getAttribute('aria-label'));

    // Clear, then undo it.
    await click(button('Clear'));
    ok('Clear empties the board at once (no question) and turns the hand-on button off', strokes().length === 0 && button('Add to message').disabled && button('Clear').disabled);
    await click(button('Undo'));
    ok('and Undo brings the drawing back', strokes().length > 0 && !button('Add to message').disabled);

    // The paper menu. A redraw of the ink would empty its record and fill it with new entries.
    const inkHead = ink().__log[0];
    await click(button('Paper: Blank'));
    const papers = menuItems();
    ok('the paper button opens a menu of blank, lined and grid paper', ['Blank', 'Lined', 'Grid'].every(p => papers.includes(p)), papers.join(' | '));
    await click([...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.trim() === 'Grid'));
    const paperFills = (dialog().querySelector('canvas[aria-hidden="true"]').__log ?? []).filter(e => e.name === 'fillRect');
    ok('grid paper draws its rows and columns under the ink', paperFills.length > 20 && !!button('Paper: Grid'), String(paperFills.length));
    ok('and the ink is not redrawn for it', !!inkHead && ink().__log[0] === inkHead && strokes().length > 0);

    // A file dropped on the board.
    {
        const drop = target => {
            const e = new window.Event('drop', { bubbles: true, cancelable: true });
            Object.defineProperty(e, 'dataTransfer', { value: { dropEffect: 'copy', files: [] } });
            target.dispatchEvent(e);
            return e;
        };
        const before = parentDrops.length;
        let refused;
        await act(async () => { refused = drop(ink()); });
        await act(async () => { drop(dialog().parentElement.firstElementChild); });
        ok('a file dropped on the board or the dimmed page round it never reaches the chat\'s drop', parentDrops.length === before && refused.defaultPrevented, `${before} -> ${parentDrops.length}`);
        const beforeControl = parentDrops.length;
        await act(async () => { drop(host.querySelector('[data-chat]')); });
        ok('control: a drop on the chat itself still reaches it', parentDrops.length === beforeControl + 1);
    }

    // Close keeps the drawing.
    await key('Escape');
    ok('Escape closes the board', !dialog());
    ok('and focus goes back to the "+"', document.activeElement === plus(), document.activeElement?.outerHTML?.slice(0, 120));
    await openBoard();
    ok('opened again, the drawing is as it was left (closing never throws it away)', strokes().length > 0 && !button('Add to message').disabled && !button('Undo').disabled);
    ok('with the same paper and pen', !!button('Paper: Grid') && [...dialog().querySelectorAll('[role="radio"]')].find(r => r.textContent.includes('Blue pen'))?.getAttribute('aria-checked') === 'true');

    // Hand it on.
    await click(button('Add to message'));
    await settle(30);
    const file = added.at(-1);
    ok('Add to message gives the composer one picture', added.length === 1 && file instanceof window.File, String(added.length));
    ok('a PNG named for when it was drawn', file?.type === 'image/png' && /^Drawing \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.png$/.test(file?.name ?? '') && file.size > 0, `${file?.type} ${file?.name}`);
    ok('the board closes and the caller is told (it moves focus to the message)', !dialog() && drawn === 1);
    const pic = exports.at(-1);
    ok('the picture is cut to the drawing with its margin, at twice the board\'s resolution', pic && pic.w <= 2048 && pic.h <= 2048 && pic.w < 800 * 2 && pic.h < 500 * 2 && pic.w >= 480, `${pic?.w}x${pic?.h}`);
    ok('on white paper', pic?.log.find(e => e.name === 'fillRect')?.fillStyle.toLowerCase() === '#ffffff');
    ok('with the ink drawn on a layer of its own and laid on the paper (the eraser never takes the paper\'s lines)', pic?.log.some(e => e.name === 'drawImage'));

    await openBoard();
    ok('opened after handing on, the board is blank', strokes().length === 0 && button('Add to message').disabled && button('Undo').disabled);

    // In dark: the board is the dark theme's page, and the picture is sent as
    // drawn, the same page and ink (a picture flipped to white looked nothing
    // like the board it came from).
    await key('Escape');
    store.theme = 'dark';
    await mount();
    await openBoard();
    const darkPaper = (dialog().querySelector('canvas[aria-hidden="true"]').__log ?? []).find(e => e.name === 'fillRect');
    ok('in the dark theme the board is a dark page', !!darkPaper && darkPaper.fillStyle.toLowerCase() !== '#ffffff', darkPaper?.fillStyle);
    await line([[100, 100], [150, 140], [200, 180]], { pointerType: 'mouse' });
    const boardInk = strokes().find(e => e.name === 'stroke')?.strokeStyle.toLowerCase();
    ok('with light ink on it', !!boardInk && boardInk !== '#1e293b', boardInk);
    await click(button('Add to message'));
    await settle(30);
    const darkPic = exports.at(-1);
    const darkLayer = darkPic && canvases.find(c => c !== darkPic.canvas && c.width === darkPic.w && c.height === darkPic.h && (c.__log ?? []).some(e => e.name === 'stroke'));
    ok('the picture is sent as drawn: the board\'s dark page', darkPic?.log.find(e => e.name === 'fillRect')?.fillStyle.toLowerCase() === darkPaper?.fillStyle.toLowerCase(), darkPic?.log.find(e => e.name === 'fillRect')?.fillStyle);
    ok('and the board\'s ink', !!darkLayer && darkLayer.__log.filter(e => e.name === 'stroke').every(e => e.strokeStyle.toLowerCase() === boardInk), darkLayer?.__log.find(e => e.name === 'stroke')?.strokeStyle);
    store.theme = 'light';

    // A formula written along the board's top from edge to edge: the picture's
    // frame reaches past the board, so the line keeps paper above it as well as
    // below (kept inside the board, it lost the margin there and put the spare
    // paper below).
    await mount();
    await openBoard();
    await line([[4, 6], [400, 12], [796, 8]], { pointerType: 'mouse' });
    await click(button('Add to message'));
    await settle(30);
    const edgePic = exports.at(-1);
    const edgeLayer = edgePic && canvases.filter(c => c !== edgePic.canvas && c.width === edgePic.w && c.height === edgePic.h && (c.__log ?? []).some(e => e.name === 'stroke')).at(-1);
    const shift = edgeLayer?.__log.find(e => e.name === 'setTransform')?.args;
    ok('ink along the board\'s top and sides is framed past the board\'s edge, with paper beyond it on every side',
        !!shift && shift[4] > 0 && shift[5] > 0 && edgePic.w > 800 * 2, `${JSON.stringify(shift)} ${edgePic?.w}x${edgePic?.h}`);

    // A line dragged on past the board's top edge: the part off the board was never seen.
    await mount();
    await openBoard();
    await line([[300, 200], [350, 100], [400, -150]], { pointerType: 'mouse' });
    await click(button('Add to message'));
    await settle(30);
    const offPic = exports.at(-1);
    const offLayer = offPic && canvases.filter(c => c !== offPic.canvas && c.width === offPic.w && c.height === offPic.h && (c.__log ?? []).some(e => e.name === 'stroke')).at(-1);
    const offShift = offLayer?.__log.find(e => e.name === 'setTransform')?.args;
    const clipAt = offLayer?.__log.findIndex(e => e.name === 'clip') ?? -1;
    ok('a line dragged off the board\'s top is framed from the board\'s edge, its unseen part left out',
        !!offShift && offShift[5] <= 24 * 2 + 2 && clipAt >= 0 && clipAt < offLayer.__log.findIndex(e => e.name === 'stroke'), `${JSON.stringify(offShift)} clip ${clipAt}`);

    // On a touch screen.
    device.fine = false;
    await mount();
    await openMenu();
    const touchItems = menuItems();
    ok('"Draw" is in the "+" menu on a touch screen too, beside the camera, photos and files', touchItems.includes('Draw') && touchItems.includes('Take a photo'), touchItems.join(' | '));
    await click([...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.trim() === 'Draw'));
    await line([[100, 100], [130, 130], [160, 160], [190, 190]], { pointerType: 'touch', pointerId: 11, pressure: 1 });
    const fingerWidths = strokes().filter(e => e.name === 'stroke').map(e => e.lineWidth);
    ok('on a board opened afresh a finger draws, in one width whatever pressure it reports', fingerWidths.length > 0 && fingerWidths.every(w => w === 3), fingerWidths.join(','));
    ok('the buttons carry no keyboard shortcut on a touch screen', button('Undo')?.getAttribute('aria-label') === 'Undo');
    await key('Escape');

    ok('nothing in the whole flow made a request', requests.length === 0, requests.join(' '));
    await act(async () => root.unmount());
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
