// tools/still-first-gates.mjs — a drawing that moves arrives still, under a
// Play button, and moves when the reader asks.
//
// Run:  node tools/still-first-gates.mjs
//
// WHY. An animation started the moment it was drawn, wherever the reader was.
// A lesson card below the fold played its whole first loop to nobody, and a
// reader who scrolled to it met it halfway through. Video players and the
// learning apps that show motion start on a still frame with a play button
// over it; the reader starts it. So a drawn ```animation or ```p5 now arrives
// paused on its frame at half strength, under one Play button with an
// outline mark (src/components/ui/PlayOverlay.tsx), and:
//   - Play runs it from its start, and the strip's pause and replay take
//     over, with focus on pause (the button that held it is gone);
//   - a drawing the reader asked for in this block (Draw it) plays on
//     arrival: the press was the ask;
//   - with motion reduced, everything arrives still, a press or not;
//   - after Play, a resize or a theme change does not cover it again; a new
//     source does;
//   - a drawing that is not ready keeps its own states (no Play over an
//     offer, a progress line or an error), and a graph or a widget is never
//     held: they do not move by themselves.
//
// Mounts the REAL VisualBlock and the REAL animation renderer in jsdom
// (api/store/i18n stubbed; the SVG clock is a stand-in jsdom lacks). p5 runs
// in a sandboxed frame jsdom cannot run, so its half is asserted at source.
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM, VirtualConsole } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const cache = join(root, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const scratch = mkdtempSync(join(cache, 'still-first-gates-'));
const out = join(scratch, 'bundle.cjs');

// jsdom has no canvas: the motion probe says "could not run" (null), which is
// the path every renderer takes when it cannot look. Its notice is noise here.
const virtualConsole = new VirtualConsole();
virtualConsole.on('jsdomError', (e) => { if (!/getContext|Not implemented/.test(String(e?.message))) console.error(e); });
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true, url: 'http://localhost/', virtualConsole });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
// The DOM's own names (NodeFilter, DOMParser …), as a browser has them: the
// sanitizer walks the scene with them.
for (const name of Object.getOwnPropertyNames(window)) {
    if (!(name in globalThis) && /^[A-Z]/.test(name)) globalThis[name] = window[name];
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.__observers = new Set();
globalThis.__resizeAll = () => { for (const o of [...globalThis.__observers]) o.cb([]); };
window.ResizeObserver = class {
    constructor(cb) { this.cb = cb; }
    observe() { globalThis.__observers.add(this); }
    unobserve() { }
    disconnect() { globalThis.__observers.delete(this); }
};
globalThis.ResizeObserver = window.ResizeObserver;
// React names its animation-end listener by whether the window has
// AnimationEvent (a browser does, jsdom does not: it would listen for the
// webkit name instead). Set before React loads.
window.AnimationEvent = globalThis.AnimationEvent = class AnimationEvent extends window.Event {
    constructor(type, init = {}) { super(type, init); this.animationName = init.animationName ?? ''; this.elapsedTime = init.elapsedTime ?? 0; this.pseudoElement = init.pseudoElement ?? ''; }
};
window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
globalThis.requestAnimationFrame ??= (cb) => setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame ??= (id) => clearTimeout(id);
globalThis.__widths = { block: 640 };
const clientWidth = Object.getOwnPropertyDescriptor(window.Element.prototype, 'clientWidth');
Object.defineProperty(window.Element.prototype, 'clientWidth', {
    configurable: true,
    get() { return this.classList?.contains('visual-block') ? globalThis.__widths.block : clientWidth.get.call(this); },
});
// The SVG clock jsdom lacks: paused or running, and the time it was put at.
Object.assign(window.SVGSVGElement.prototype, {
    pauseAnimations() { this.__paused = true; },
    unpauseAnimations() { this.__paused = false; },
    animationsPaused() { return !!this.__paused; },
    setCurrentTime(t) { this.__t = t; },
    getCurrentTime() { return this.__t ?? 0; },
});
// jsdom loads no image and has no canvas, so the motion probe's frames are
// stand-ins: an image "loads" at once, and frame i of each probe (its 0, 0.3,
// 0.55 and 0.8 of the loop) has __ink[i] pixels drawn over a white page. The
// scene below draws itself in: most of it is there at 0.55 of the loop.
globalThis.__ink = [40, 90, 400, 260];
// A test holds a render mid-way by setting __imageGate to a promise: the probe's
// frames load once it settles.
window.Image = globalThis.Image = class {
    set src(_) {
        const load = () => setTimeout(() => this.onload?.(), 0);
        if (globalThis.__imageGate) globalThis.__imageGate.then(load); else load();
    }
};
let probeFrame = 0;
window.HTMLCanvasElement.prototype.getContext = () => ({
    clearRect() { }, drawImage() { },
    getImageData: (_x, _y, w, h) => {
        const data = new Uint8ClampedArray(w * h * 4).fill(255);
        const ink = globalThis.__ink[probeFrame++ % 4];
        for (let p = 1; p <= ink && p < w * h; p++) { data[p * 4] = 14; data[p * 4 + 1] = 116; data[p * 4 + 2] = 144; }
        return { data };
    },
});

globalThis.__author = { calls: [], answer: '' };
const stubs = {
    store: `const state = { theme: 'light', themeTint: '#ffffff', accentColor: '#0e7490', aiTasks: [] };
            export const useStore = Object.assign((sel) => sel(state), { getState: () => state });
            export const isDarkTheme = () => false;
            export const themeKeyOf = (theme, tint) => theme + ':' + tint;`,
    api: `export const api = {
            authorVisual: async (kind, brief, opts = {}) => {
                globalThis.__author.calls.push({ kind, opts: { ...opts } });
                if (opts.cacheOnly) return { spec: '', cached: false };
                return { spec: globalThis.__author.answer, cached: false };
            },
            compileWidget: async () => ({ html: '', cached: false }),
            reportVisualBuildFailure: async () => ({ recorded: true }),
            repairVisual: async () => ({ code: globalThis.__repairAnswer ?? '' }),
            reportRepairUnusable: async () => ({}),
            reportVisual: async () => ({ id: null }),
            cancelTask: async () => ({}),
          };`,
    i18n: `const t = (k, o = {}) => k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => String(o[n] ?? ''));
           export const k = (s) => s;
           export const setUiLanguage = async () => {};
           export const i18nReady = Promise.resolve();
           export const currentLocale = () => 'en-GB';
           export default { t };`,
    'react-i18next': `const t = (k, o = {}) => k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => String(o[n] ?? ''));
           export const useTranslation = () => ({ t });`,
    renderPlot: `export default async (el, code) => {
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('data-drawn', code);
            el.appendChild(svg);
          };`,
};
const stubPlugin = {
    name: 'stubs',
    setup(b) {
        b.onResolve({ filter: /(^|\/)(?:\.\.\/)+(api|store|i18n)$/ }, args => ({ path: args.path.split('/').pop(), namespace: 'stub' }));
        b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\/renderPlot$/ }, () => ({ path: 'renderPlot', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
    },
};

await esbuild.build({
    stdin: {
        contents: `
            import * as React from 'react';
            import { createRoot } from 'react-dom/client';
            import VisualBlock from './src/components/visuals/VisualBlock';
            const act = React.act;
            globalThis.__act = (fn) => act(fn);
            globalThis.__mount = (el, props) => {
                const root = createRoot(el);
                const render = (p) => act(() => { root.render(React.createElement(VisualBlock, p)); });
                render(props);
                return { render, unmount: () => act(() => root.unmount()) };
            };`,
        resolveDir: root,
        loader: 'tsx',
    },
    bundle: true, format: 'cjs', platform: 'node', outfile: out,
    jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl' },
    packages: 'external',
    // p5's source is text the sandbox writes; this gate never opens one.
    external: ['p5/*'],
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    plugins: [stubPlugin],
    logLevel: 'silent',
});
require(out);

const act = globalThis.__act;
const host = window.document.getElementById('root');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const settle = async (ms = 400) => { await act(async () => { await new Promise(r => setTimeout(r, ms)); }); };
const text = () => host.textContent.replace(/\s+/g, ' ').trim();
const click = async (el) => { if (!el) return; await act(async () => { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); }); };
const playButton = () => host.querySelector('button[aria-label="Play the animation"], button[aria-label="Play the simulation"]');
const stage = () => host.querySelector('.visual-block-stage');
const scene = () => stage()?.querySelector('svg[viewBox]');
const strip = () => [...(stage()?.querySelectorAll('div') ?? [])].find(d => /replay/.test(d.textContent || '') && d.querySelector('button'));
const pauseButton = () => [...(stage()?.querySelectorAll('button') ?? [])].find(b => b.title === 'Pause the animation');
const button = (re) => [...host.querySelectorAll('button')].find(b => !b.closest('[inert]') && re.test(b.textContent || ''));
const resize = async (w) => {
    globalThis.__widths.block = w;
    await act(async () => { globalThis.__resizeAll(); window.dispatchEvent(new window.Event('resize')); });
    await settle(300);
};

// A background tab: the fade's end and its 400 ms fallback both wait. Only the
// fading mark (PlayOverlay's PlayLeaving) sets a 400 ms timer.
const holdFadeFallback = () => {
    const real = window.setTimeout;
    window.setTimeout = (fn, ms, ...rest) => (ms === 400 ? -1 : real.call(window, fn, ms, ...rest));
    return () => { window.setTimeout = real; };
};
const fading = () => host.querySelector('.vb-play-leave');

const SPEC = '<svg viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="200" height="100" fill="#ffffff"/><circle cx="20" cy="50" r="8" fill="#0e7490"><animate attributeName="cx" values="20;180;20" dur="3s" repeatCount="indefinite"/></circle></svg>';
const SPEC2 = SPEC.replace('r="8"', 'r="10"');
const BRIEF = 'Shows: a ball rolling across.\nDraw: a ball on a line.\nMoves: the ball rolls left to right.\nNotice: it keeps its speed.';
const lessonProps = { kind: 'animation', language: 'animation', live: false, autoRepair: false, autoBuild: false, surface: 'feed', nodeId: 3 };

console.log('\n--- a drawn animation in a lesson arrives still, under Play ---');
{
    const m = globalThis.__mount(host, { ...lessonProps, code: SPEC });
    await settle(600);
    check('the scene is drawn', !!scene(), text());
    check('…and held still', scene()?.__paused === true, `paused ${scene()?.__paused}`);
    check('…on its most drawn moment, not a blank start (0.55 of its 3 s loop)', Math.abs((scene()?.__t ?? -1) - 1.65) < 1e-6, `held at ${scene()?.__t}`);
    check('a Play button covers it, named for what it plays', !!playButton(), host.innerHTML.slice(0, 300));
    const v = playButton();
    check('…the button spans the stage it sits on (one button over the whole picture)', !!v && /(^|\s)absolute(\s|$)/.test(v.className) && /(^|\s)inset-0(\s|$)/.test(v.className), v?.className);
    check('…inside the card that clips it', !!v?.closest('.visual-block'));
    check('…over the drawing at half strength (the stage is marked held)', stage()?.classList.contains('vb-held') === true && !stage()?.classList.contains('vb-release'), stage()?.className);
    const mark = v?.querySelector('svg');
    check('…its mark drawn in lines: a ring and a triangle, outlined in the theme\'s ink, no fill', mark?.getAttribute('fill') === 'none' && mark?.getAttribute('stroke') === 'currentColor' && !!mark?.querySelector('circle') && !!mark?.querySelector('polygon'), mark?.outerHTML?.slice(0, 200) ?? 'no mark');
    check('the strip\'s pause and replay wait under it, keeping their room', strip()?.style.visibility === 'hidden', strip()?.getAttribute('style') ?? 'no strip');
    const before = scene();
    v?.focus();
    const release = holdFadeFallback();
    await click(v);
    const leaving = fading();
    check('…Play brings the drawing back to full strength, on the fade\'s ease', !stage()?.classList.contains('vb-held') && stage()?.classList.contains('vb-release') === true, stage()?.className);
    check('…its mark fades out over it, a picture and not a control (hidden from assistive tech, no button)', !!leaving && leaving.tagName === 'DIV' && leaving.getAttribute('aria-hidden') === 'true' && !leaving.querySelector('button, [tabindex]'), leaving?.outerHTML?.slice(0, 160) ?? 'no fading mark');
    check('…never in the way: a press or a drag in the drawing\'s first moment reaches the drawing', /(^|\s)pointer-events-none(\s|$)/.test(leaving?.className ?? ''), leaving?.className ?? 'no fading mark');
    const leavingMark = leaving?.firstElementChild;
    check('…the fading mark answers no hover or focus, and keeps its resting size when no pointer rested on it', !!leavingMark && !/(^|\s)group(\s|$)/.test(leaving.className) && !/group-hover|group-focus|scale-105/.test(leavingMark.className), `${leaving?.className} / ${leavingMark?.className}`);
    await settle(200);
    check('Play takes the button away', !playButton(), host.innerHTML.slice(0, 200));
    check('…and runs the scene', scene()?.__paused === false, `paused ${scene()?.__paused}`);
    check('…from its start (a fresh copy of the scene)', !!scene() && scene() !== before);
    check('…the strip is back', strip()?.style.visibility !== 'hidden', strip()?.getAttribute('style') ?? 'no strip');
    check('…and focus is on its pause button, not lost with the button', window.document.activeElement === pauseButton(), window.document.activeElement?.outerHTML?.slice(0, 120));
    await act(async () => { fading()?.firstElementChild?.dispatchEvent(new window.AnimationEvent('animationend', { bubbles: true, animationName: 'spin' })); });
    check('…a part of it finishing an animation of its own does not end the fade', !!fading());
    await act(async () => { fading()?.dispatchEvent(new window.AnimationEvent('animationend', { bubbles: true, animationName: 'vb-play-leave' })); });
    check('…its own fade ending takes it off the stage', !fading(), fading()?.outerHTML?.slice(0, 120));
    check('…and the ease with it: a drawing\'s own changes of strength never ease', !stage()?.classList.contains('vb-release'), stage()?.className);
    release();
    const played = scene();
    await resize(560);
    check('after Play, a new width redraws it playing, not covered again', !playButton() && scene()?.__paused === false && scene() !== played, `play ${!!playButton()}, paused ${scene()?.__paused}, redrawn ${scene() !== played}`);
    m.render({ ...lessonProps, code: SPEC2 });
    // Twice: the source is debounced, and act flushes the debounced value only
    // when the first settle ends, so the render runs in the second.
    await settle(450);
    await settle(700);
    check('a new source arrives still again', !!playButton() && scene()?.__paused === true, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    await click(playButton());
    check('…its Play fades the mark out too', !!fading());
    await settle(450);
    check('…which is gone after the fade, even where the fade never reports its end', !fading(), fading()?.outerHTML?.slice(0, 120));
    m.unmount();
}

console.log('\n--- a fade cut short stays gone ---');
{
    // Play, then within the fade the block turns to an offer (a new source
    // that is a brief); a drawing asked for there later lands playing. The
    // old fade must not come back over it.
    const release = holdFadeFallback();
    globalThis.__author.calls = [];
    const m = globalThis.__mount(host, { ...lessonProps, code: SPEC });
    await settle(600);
    await click(playButton());
    check('a fade under way (its end held back, as in a background tab)', !!fading());
    m.render({ ...lessonProps, code: BRIEF });
    await settle(450);
    await settle(700);
    check('…the block turns to an offer: the fade goes with the drawing', /Ready to draw from this description/.test(text()) && !fading(), text());
    globalThis.__author.answer = SPEC;
    await click(button(/Draw it/));
    await settle(700);
    check('…and the drawing asked for there lands playing, with no fade over it', !!scene() && scene()?.__paused === false && !playButton() && !fading(), `scene ${!!scene()}, paused ${scene()?.__paused}, play ${!!playButton()}, fading ${!!fading()}`);
    m.unmount();
    release();
}

console.log('\n--- what is not held ---');
{
    globalThis.__author.calls = [];
    let m = globalThis.__mount(host, { ...lessonProps, code: BRIEF });
    await settle(500);
    check('a brief not drawn yet keeps its offer, with no Play over it', /Ready to draw from this description/.test(text()) && !playButton(), text());
    globalThis.__author.answer = SPEC;
    await click(button(/Draw it/));
    await settle(700);
    check('a drawing the reader asked for here plays when it lands', !!scene() && !playButton() && scene()?.__paused === false, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    m.unmount();

    globalThis.__author.calls = [];
    m = globalThis.__mount(host, { ...lessonProps, surface: 'assistant', code: BRIEF, autoBuild: true });
    await settle(700);
    check('a drawing made without a press (a fresh answer) arrives still', !!scene() && !!playButton(), `scene ${!!scene()}, play ${!!playButton()}`);
    m.unmount();

    m = globalThis.__mount(host, { kind: 'plot', language: 'plot', code: '{"data":[{"fn":"x^2"}]}', live: false, surface: 'feed' });
    await settle(500);
    check('a graph is never held: it does not move by itself', !!stage()?.querySelector('svg[data-drawn]') && !playButton(), text());
    m.unmount();

    m = globalThis.__mount(host, { ...lessonProps, code: '<svg viewBox="0 0 10 10"><circle r="1"/></svg>' });
    await settle(600);
    check('a scene that fails to draw keeps its error card, with no Play', /Couldn't render/.test(text()) && !playButton(), text());
    m.unmount();
}

console.log('\n--- a repaired drawing, written back as its source ---');
{
    // The block's own fix comes back from its host as the new source (the
    // lesson now holds the fixed scene), a debounce later. That is the same
    // drawing, not a new one: a Play pressed on it before the source caught
    // up holds through the next redraw.
    const BROKEN = '<svg viewBox="0 0 10 10"><circle r="1"/></svg>';
    globalThis.__repairAnswer = SPEC;
    let m = null;
    let props = { ...lessonProps, autoRepair: true, code: BROKEN };
    let echo = null;
    props.onRepaired = (_from, to) => { echo = () => { props = { ...props, code: to }; m.render(props); }; };
    m = globalThis.__mount(host, props);
    await settle(700);
    await settle(400);
    check('a scene the model fixed is drawn, held under Play (nobody asked for it)', !!scene() && !!playButton() && !!echo, `scene ${!!scene()}, play ${!!playButton()}, echo ${!!echo}, ${text().slice(0, 120)}`);
    await click(playButton());
    await settle(200);
    await act(async () => { echo?.(); });
    await settle(450);
    await settle(700);
    check('…its fix, written back as the source after Play, does not cover it again', !playButton() && scene()?.__paused === false, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    const beforeResize = scene();
    await resize(500);
    check('…nor does a redraw at a new width after that', !playButton() && scene()?.__paused === false && scene() !== beforeResize, `play ${!!playButton()}, paused ${scene()?.__paused}, redrawn ${scene() !== beforeResize}`);
    m.unmount();
    globalThis.__repairAnswer = '';
}

console.log('\n--- motion reduced: still, a press or not ---');
{
    window.document.documentElement.setAttribute('data-motion', 'reduce');
    globalThis.__author.calls = [];
    globalThis.__author.answer = SPEC;
    const m = globalThis.__mount(host, { ...lessonProps, code: BRIEF });
    await settle(500);
    await click(button(/Draw it/));
    await settle(700);
    check('a drawing asked for with Draw it still arrives still', !!scene() && !!playButton() && scene()?.__paused === true, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    await click(playButton());
    await settle(200);
    check('…and Play is the explicit start it waits for', !playButton() && scene()?.__paused === false, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    check('…its Play button goes at once, with no fade, and the drawing is at full strength at once', !fading() && !stage()?.classList.contains('vb-held') && !stage()?.classList.contains('vb-release'), `${fading()?.outerHTML?.slice(0, 120)} / ${stage()?.className}`);
    // A redraw after Play (a new width, a theme change) must not read "motion
    // reduced" as "arrives still" again: the reader already asked it to move.
    const playedReduced = scene();
    await resize(globalThis.__widths.block - 80);
    check('…and after Play, a new width redraws it still playing, not covered again', !playButton() && scene()?.__paused === false && scene() !== playedReduced, `play ${!!playButton()}, paused ${scene()?.__paused}, redrawn ${scene() !== playedReduced}`);
    m.unmount();
    window.document.documentElement.removeAttribute('data-motion');
}

console.log('\n--- a rebuild from "Fix this" is a new drawing: its own Play ---');
{
    const typeNote = async (value) => {
        const area = host.querySelector('textarea');
        if (!area) return;
        await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(area, value);
            area.dispatchEvent(new window.Event('input', { bubbles: true }));
        });
    };
    const rebuild = async (answer) => {
        globalThis.__repairAnswer = answer;
        await click(button(/^Fix this$/));
        await typeNote('The ball should be bigger.');
        await click(button(/^Save and rebuild$/));
        await settle(700);
    };
    const radius = () => scene()?.querySelector('circle')?.getAttribute('r');

    window.document.documentElement.setAttribute('data-motion', 'reduce');
    let m = globalThis.__mount(host, { ...lessonProps, code: SPEC });
    await settle(600);
    await click(playButton());
    await settle(200);
    check('motion reduced: the first drawing plays after its Play', !!scene() && !playButton() && scene()?.__paused === false, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    await rebuild(SPEC2);
    check('…the rebuilt drawing arrives held, under its own Play (the press was on the old one)', radius() === '10' && !!playButton() && scene()?.__paused === true, `r ${radius()}, play ${!!playButton()}, paused ${scene()?.__paused}`);
    await click(playButton());
    await settle(200);
    check('…and its Play starts it', radius() === '10' && !playButton() && scene()?.__paused === false, `r ${radius()}, play ${!!playButton()}, paused ${scene()?.__paused}`);
    m.unmount();
    window.document.documentElement.removeAttribute('data-motion');

    m = globalThis.__mount(host, { ...lessonProps, code: SPEC });
    await settle(600);
    await rebuild(SPEC2);
    check('motion on: a rebuild they asked for plays when it lands, with no Play', radius() === '10' && !playButton() && scene()?.__paused === false, `r ${radius()}, play ${!!playButton()}, paused ${scene()?.__paused}`);
    m.unmount();
    globalThis.__repairAnswer = '';
}

console.log('\n--- Play on the old picture while a new source is drawn ---');
{
    // A new source is drawn behind the old picture, which keeps its Play until
    // the swap. A press there plays the old picture; the new one is a
    // different drawing and arrives held, under its own Play.
    const radius = () => scene()?.querySelector('circle')?.getAttribute('r');
    const m = globalThis.__mount(host, { ...lessonProps, code: SPEC });
    await settle(600);
    check('the first source is held under Play', radius() === '8' && !!playButton(), `r ${radius()}, play ${!!playButton()}`);
    let open;
    globalThis.__imageGate = new Promise(r => { open = r; });
    m.render({ ...lessonProps, code: SPEC2 });
    await settle(450);
    await settle(200);
    check('…while the new source is drawn, the old picture and its Play stay', radius() === '8' && !!playButton(), `r ${radius()}, play ${!!playButton()}`);
    await click(playButton());
    await settle(100);
    check('…its Play plays the old picture', radius() === '8' && !playButton() && scene()?.__paused === false, `r ${radius()}, play ${!!playButton()}, paused ${scene()?.__paused}`);
    globalThis.__imageGate = null;
    open();
    await settle(700);
    check('…and the new drawing arrives held, under its own Play', radius() === '10' && !!playButton() && scene()?.__paused === true, `r ${radius()}, play ${!!playButton()}, paused ${scene()?.__paused}`);
    m.unmount();
}

console.log('\n--- p5: the same terms, in its sandbox (at source) ---');
{
    const p5 = read('src/components/visuals/renderP5.ts');
    const block = read('src/components/visuals/VisualBlock.tsx');
    check('the display sketch is built still when the shell holds it, and moving when the reader set it moving', /buildSketchDoc\(sketch, token, false, themeJs, \{ still: held, moving: ctx\.still === false \}\)/.test(p5), 'no still display doc');
    check('…stops after its first frame, unless Play came first', /if \(STILL && !playAsked && window\.noLoop\) hold\(\);/.test(p5));
    check('…and runs on the host\'s Play, the one new message it accepts', /e\.data\.type === 'play'/.test(p5) && /if \(window\.loop\) resume\(\);/.test(p5));
    check('…its own reduced-motion stop is kept only for a sketch nobody holds and nobody set moving', /const stopForMotion = !still && !moving && motionReduced\(\);/.test(p5) && /if \(\$\{stopForMotion \? 'true' : 'false'\} && window\.noLoop\) \{\s*hold\(\);/.test(p5));
    check('…and its tap to play resumes the same way', /p\.addEventListener\('click', function \(\) \{ p\.remove\(\); resume\(\); \}\)/.test(p5));
    // Time runs on through noLoop(): without the held clock the first frame
    // after Play has a deltaTime, a millis() and a Date.now() that count the
    // whole hold, and a sketch that moves by them leaps.
    check('…its hold and resume are the held clock\'s, inlined in the bootstrap', /\r?\n\$\{HELD_CLOCK_JS\}\r?\n/.test(p5));
    const clockJs = p5.match(/export const HELD_CLOCK_JS = `([^`$\\]*)`;/)?.[1];
    check('…which is plain text (no interpolation or escape), run here as the sketch runs it', !!clockJs);
    if (clockJs) {
        // A fake page: its real clocks are whatever `real` says, and a frame
        // runs when the test says, stamped with the real time.
        const page = { real: 5000, looping: true, frames: [] };
        const win = {
            requestAnimationFrame: (cb) => { page.frames.push(cb); return page.frames.length; },
            noLoop: () => { page.looping = false; },
            loop: () => { page.looping = true; },
        };
        const sandbox = { window: win, performance: { now: () => page.real }, Date: { now: () => 1.7e12 + Math.floor(page.real) }, Math };
        const clock = vm.runInNewContext(`(function () {${clockJs}\n    return { hold: hold, resume: resume }; })()`, sandbox);
        const now = () => sandbox.performance.now();
        const wall = () => sandbox.Date.now();
        const frameStamp = () => { let t = null; win.requestAnimationFrame((ts) => { t = ts; }); page.frames.pop()(page.real); return t; };
        page.real = 5016.4;
        const at = { perf: now(), wall: wall(), frame: frameStamp() };
        check('…unheld, every clock reads the real time', at.perf === 5016.4 && at.wall === 1.7e12 + 5016 && at.frame === 5016.4, JSON.stringify(at));
        clock.hold();
        page.real += 1500.3;
        check('…held, the sketch stops and its clocks stand still', !page.looping && Math.abs(now() - at.perf) < 1e-6 && wall() === at.wall, `looping ${page.looping}, perf ${now()}, wall ${wall()}`);
        clock.resume();
        page.real += 17;
        const after = { perf: now() - at.perf, wall: wall() - at.wall, frame: frameStamp() - at.frame };
        check('…after Play it runs, and performance.now(), Date.now() and the frame time p5\'s deltaTime reads move on by the 17 ms since, not the 1.5 s held', page.looping && Math.abs(after.perf - 17) < 1e-6 && after.wall === 17 && Math.abs(after.frame - 17) < 1e-6, JSON.stringify(after));
        check('…and Date.now() stays a whole number of milliseconds', Number.isInteger(wall()), String(wall()));
        clock.hold();
        page.real += 900;
        clock.resume();
        page.real += 10;
        check('…a second hold leaves out both waits', Math.abs(now() - at.perf - 27) < 1e-6 && wall() - at.wall === 27, `perf +${now() - at.perf}, wall +${wall() - at.wall}`);
    }
    check('…and under the Play button the sketch is out of reach (Tab and a screen reader) until Play', /if \(held\) frame\.inert = true;/.test(p5) && /const play = \(\) => \{[^}]*frame\.inert = false;/.test(p5));
    check('the renderer hands the shell its Play', /ctx\.onStill\?\.\(/.test(p5));
    check('the shell holds both kinds that move by themselves, and nothing else', /const STILL_KINDS = new Set\(\['animation', 'p5'\]\)/.test(block));
    const css = read('src/index.css');
    const overlay = read('src/components/ui/PlayOverlay.tsx');
    check('the fading mark keeps the size the press left it, grown under a resting pointer (no shrink as it fades)', /onPlay\(e\.currentTarget\.matches\(':hover'\)\)/.test(overlay) && /lifted && 'can-hover:motion-on:scale-105'/.test(overlay) && /hovered \? 'lifted' : 'rest'/.test(block));
    check('the mark\'s fade is short and stops for reduced motion', /\.vb-play-leave \{\s*animation: vb-play-leave 1\d0ms/.test(css) && /html\[data-motion="reduce"\] \.vb-play-leave \{\s*animation: none;/.test(css));
    check('source: the Play button sets forced-colors:outline-0 (Tailwind 3 outline-none is a transparent outline, which forced colours paint)', /'group cursor-pointer outline-none forced-colors:outline-0'/.test(overlay));
    check('held, the drawing is at half strength, toward the stage paper in either theme (not brightness, which greys a light stage), by opacity alone (a filter takes the paper-coloured backdrop along: a box on a tinted theme)', /\.visual-block-stage\.vb-held > \* \{\s*opacity: 0\.5;\s*\}/.test(css) && !/vb-(held|release)[^{]*\{[^}]*(brightness|filter)/.test(css));
    const leave = css.match(/\.vb-play-leave \{\s*animation: vb-play-leave (\d+)ms (cubic-bezier\([^)]*\))/);
    const back = css.match(/\.visual-block-stage\.vb-release > \* \{\s*transition: opacity (\d+)ms (cubic-bezier\([^)]*\));\s*\}/);
    check('…and Play brings it back on the mark\'s own fade, the same length and ease', !!leave && !!back && back[1] === leave[1] && back[2] === leave[2], `${leave?.slice(1)} / ${back?.slice(1)}`);
    check('…its class set in the same frame as the swap, before the state that renders it', /el\.classList\.toggle\('vb-held', heldBy\.play != null\);\s*setHeld\(heldBy\.play != null\);/.test(block) && /\$\{held \? 'vb-held' : ''\}/.test(block));
    check('…and the ease only while the fading mark is on screen, never beside the held class', /\$\{status === 'ok' && !held && playLeaving \? 'vb-release' : ''\}/.test(block) && /\{status === 'ok' && !held && playLeaving && <PlayLeaving /.test(block));
    check('Higher contrast and forced colours do not dim it: the drawing keeps its full strength and the mark alone says it waits, by selector, not by source order', /html\[data-contrast="more"\] \.visual-block-stage\.vb-held > \* \{\s*opacity: 1;\s*\}/.test(css) && /@media \(forced-colors: active\) \{\s*html \.visual-block-stage\.vb-held > \* \{\s*opacity: 1;\s*\}/.test(css));
    check('the mark is the theme\'s ink on a disc of the stage paper, both themes, never the accent', /'block h-16 w-16 rounded-full bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100'/.test(overlay) && !/(text|bg|stroke|fill)-accent/.test(overlay));
    check('…and the button\'s system colours under forced colours, important so the dark theme\'s `.dark` does not outrank them', /'forced-colors:!bg-\[ButtonFace\] forced-colors:!text-\[ButtonText\]'/.test(overlay));
    check('…drawn in lines, ring and triangle (an outline play, no filled shape)', /<svg viewBox="0 0 24 24" className="h-full w-full" fill="none" stroke="currentColor"/.test(overlay) && /<circle cx="12" cy="12" r="10" \/>/.test(overlay) && /<polygon points="9\.5 7\.5 17 12 9\.5 16\.5" \/>/.test(overlay));
    check('…its focus an accent ring set off by the stage paper', /live && 'group-focus-visible:ring-2 group-focus-visible:ring-accent group-focus-visible:ring-offset-2 ring-offset-white dark:ring-offset-slate-900'/.test(overlay));
}

try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the OS will */ }
console.log(`\nstill-first gates: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
