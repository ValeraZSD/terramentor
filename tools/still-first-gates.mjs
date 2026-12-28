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
// paused on its frame at 70% strength, under one Play button with an
// outline mark (src/components/ui/PlayOverlay.tsx), and:
//   - Play runs it from its start, and the strip's pause and replay take
//     over, with focus on pause (the button that held it is gone);
//   - a drawing the reader asked for in this block (Draw it) plays on
//     arrival: the press was the ask;
//   - with motion reduced, everything arrives still, a press or not;
//   - after Play, a resize or a theme change does not cover it again; a new
//     source does;
//   - in a lesson, a click on the running drawing (or the strip's pause)
//     pauses it under the same Play, which runs it on from that frame;
//     outside one (the settings gallery) a click on it does nothing;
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

// A test holds every answer back by setting `gate` to a promise: a lookup or a
// build answers once it settles.
globalThis.__author = { calls: [], answer: '', gate: null };
const stubs = {
    store: `const state = { theme: 'light', themeTint: '#ffffff', pageTint: '#ffffff', accentColor: '#0e7490', aiTasks: [] };
            export const useStore = Object.assign((sel) => sel(state), { getState: () => state });
            export const isDarkTheme = () => false;
            export const themeKeyOf = (theme, tint) => theme + ':' + tint;`,
    api: `export const newAttemptId = () => 'attempt'; export const api = {
            authorVisual: async (kind, brief, opts = {}) => {
                globalThis.__author.calls.push({ kind, opts: { ...opts } });
                if (globalThis.__author.gate) await globalThis.__author.gate;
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
    // Vite's raw text imports (renderP5's copy of p5 for its sandbox): a mark
    // the whole-document check below swaps for the real p5.
    raw: `export default '/*p5 here*/';`,
};
const stubPlugin = {
    name: 'stubs',
    setup(b) {
        b.onResolve({ filter: /(^|\/)(?:\.\.\/)+(api|store|i18n)$/ }, args => ({ path: args.path.split('/').pop(), namespace: 'stub' }));
        b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
        b.onResolve({ filter: /^\.\/renderPlot$/ }, () => ({ path: 'renderPlot', namespace: 'stub' }));
        b.onResolve({ filter: /\?raw$/ }, () => ({ path: 'raw', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
    },
};

await esbuild.build({
    stdin: {
        contents: `
            import * as React from 'react';
            import { createRoot } from 'react-dom/client';
            import VisualBlock from './src/components/visuals/VisualBlock';
            import renderAnimation from './src/components/visuals/renderAnimation';
            import { buildSketchDoc } from './src/components/visuals/renderP5';
            import { listenWhileShown } from './src/components/visuals/frameListen';
            import { readVisualPalette } from './src/components/visuals/palette';
            globalThis.__listenWhileShown = listenWhileShown;
            globalThis.__buildSketchDoc = buildSketchDoc;
            // The renderer as a host with no Play of its own draws it (the settings gallery).
            globalThis.__renderAnimation = renderAnimation;
            globalThis.__palette = readVisualPalette('light:#ffffff');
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
// A drawing arrives after an async render, and a slow CI runner did not always
// finish inside a fixed wait (red on windows-latest only, on branches that touch
// no drawing). Wait at least `ms`, as long as a check that something does NOT
// happen needs, then until `ready`, at most 5 s in all: a state that never
// comes still fails the check that follows.
const settleUntil = async (ms, ready) => {
    await settle(ms);
    for (let waited = ms; !ready() && waited < 5000; waited += 100) await settle(100);
};
const held = () => !!scene() && !!playButton();
const runs = () => !!scene() && !playButton() && scene().__paused === false;
// A new width redraws through a debounce and an async render, and a slow CI
// runner did not always finish inside a fixed 300 ms ("redrawn false" on
// windows-latest only, three times in four days). Given the scene drawn
// before, wait for its replacement, at most 5 s: a redraw that never comes
// still fails the check that follows.
const resize = async (w, from) => {
    globalThis.__widths.block = w;
    await act(async () => { globalThis.__resizeAll(); window.dispatchEvent(new window.Event('resize')); });
    await settle(300);
    if (from === undefined) return;
    for (let i = 0; scene() === from && i < 47; i++) await settle(100);
    await settle(100);
};
// An auto-repaired scene is drawn after a model answer and an async render. A
// fixed 1.1 s did not always cover that on windows-latest ("Rendering
// animation…" at the check). Wait until it is drawn under its Play and its fix
// has been reported, at most 5 s: a scene that never gets there still fails.
const repairedUnderPlay = async (echoed) => {
    await settle(700);
    for (let i = 0; !(scene() && playButton() && echoed()) && i < 43; i++) await settle(100);
    await settle(100);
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
    await settleUntil(600, held);
    check('the scene is drawn', !!scene(), text());
    check('…and held still', scene()?.__paused === true, `paused ${scene()?.__paused}`);
    check('…on its most drawn moment, not a blank start (0.55 of its 3 s loop)', Math.abs((scene()?.__t ?? -1) - 1.65) < 1e-6, `held at ${scene()?.__t}`);
    check('a Play button covers it, named for what it plays', !!playButton(), host.innerHTML.slice(0, 300));
    const v = playButton();
    check('…the button spans the stage it sits on (one button over the whole picture)', !!v && /(^|\s)absolute(\s|$)/.test(v.className) && /(^|\s)inset-0(\s|$)/.test(v.className), v?.className);
    check('…inside the card that clips it', !!v?.closest('.visual-block'));
    check('…over the drawing at 70% strength (the stage is marked held)', stage()?.classList.contains('vb-held') === true && !stage()?.classList.contains('vb-release'), stage()?.className);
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
    await resize(560, played);
    check('after Play, a new width redraws it playing, not covered again', !playButton() && scene()?.__paused === false && scene() !== played, `play ${!!playButton()}, paused ${scene()?.__paused}, redrawn ${scene() !== played}`);
    m.render({ ...lessonProps, code: SPEC2 });
    // Twice: the source is debounced, and act flushes the debounced value only
    // when the first settle ends, so the render runs in the second.
    await settle(450);
    await settleUntil(700, held);
    check('a new source arrives still again', !!playButton() && scene()?.__paused === true, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    await click(playButton());
    check('…its Play fades the mark out too', !!fading());
    await settle(450);
    check('…which is gone after the fade, even where the fade never reports its end', !fading(), fading()?.outerHTML?.slice(0, 120));
    m.unmount();
}

console.log('\n--- a click on the running picture pauses it, under the same Play ---');
{
    // A video in a feed pauses where it is tapped and waits under its play
    // mark; here the paused drawing takes the look it had before its first
    // Play, and its Play goes on from the frame it stopped on.
    const replayButton = () => [...(stage()?.querySelectorAll('button') ?? [])].find(b => b.title === 'Restart the animation');
    const m = globalThis.__mount(host, { ...lessonProps, code: SPEC });
    await settleUntil(600, held);
    await click(playButton());
    await settle(450);
    const running = scene();
    check('playing, the picture runs uncovered', !!running && running.__paused === false && !playButton() && !fading(), `paused ${running?.__paused}, play ${!!playButton()}`);
    check('…and says a press does something there (a pointer cursor over the running picture)', running?.parentElement?.style.cursor === 'pointer', running?.parentElement?.getAttribute('style') ?? 'no stage');
    const clockBefore = running?.__t;
    stage()?.focus();
    await click(running);
    check('a click on the running picture pauses it where it is: the same scene, its clock not moved', scene() === running && running.__paused === true && running.__t === clockBefore, `same ${scene() === running}, paused ${running?.__paused}, t ${clockBefore} -> ${running?.__t}`);
    check('…dimmed, under the same Play as before its first one', stage()?.classList.contains('vb-held') === true && !!playButton() && !stage()?.classList.contains('vb-release'), `${stage()?.className}, play ${!!playButton()}`);
    check('…the dim easing in and the mark fading in, not snapping', stage()?.classList.contains('vb-hold-ease') === true && /(^|\s)vb-play-enter(\s|$)/.test(playButton()?.className ?? ''), `${stage()?.className} / ${playButton()?.className}`);
    check('…the strip waits under it again, keeping its room', strip()?.style.visibility === 'hidden', strip()?.getAttribute('style') ?? 'no strip');
    // A scene's CSS keyframes stop by the rule the renderer puts in it, which
    // must reach the scene's root as well: a scene may move its own <svg>.
    const pauseRule = [...running.querySelectorAll('style')].map(s => s.textContent).find(t => /animation-play-state/.test(t)) ?? '';
    const pausedBy = pauseRule.slice(0, pauseRule.indexOf('{')).trim();
    const inner = running.querySelector('circle, g, path, rect');
    check('…its CSS animations stop too, on the scene\'s root as on everything in it', !!pausedBy && running.matches(pausedBy) && !!inner?.matches(pausedBy), `rule "${pauseRule}", root ${!!pausedBy && running.matches(pausedBy)}, inner ${!!pausedBy && !!inner?.matches(pausedBy)}`);
    // jsdom has no cascade layers to weigh; in Edge the plain rule loses to a
    // scene's `svg#id { animation: … !important }` and the layered one wins.
    const layered = /@layer [\w-]+ \{\s*([^{]+)\{\s*animation-play-state: paused !important;\s*\}\s*\}/.exec(pauseRule);
    check('…stated in a cascade layer as well, so it outranks a scene rule that is `!important` too, whatever its selector', !!layered && layered[1].trim() === pausedBy, `rule "${pauseRule}"`);
    check('…and focus, which was on the picture, is on that Play', window.document.activeElement === playButton(), window.document.activeElement?.outerHTML?.slice(0, 120));
    // The Play takes no pointer, so a press reaches the paused picture, and it plays on as
    // that Play does. This click is a screen reader's activate (no pointer, `detail` 0),
    // asked of the drawing as it is now; taps and the stage's own scrollbar are
    // tools/plot-gesture-gates (they need layout, which jsdom has not).
    check('…a Play beside the picture, not in it: its press (Enter, Space or a click) never also reaches the picture\'s own click, so one press starts it once', !!playButton() && !!stage() && !stage().contains(playButton()) && playButton().parentElement === stage().parentElement);
    await click(running);
    check('…a click no pointer made on the paused picture plays it on, as its Play does', running.__paused === false && !playButton(), `paused ${running.__paused}, play ${!!playButton()}`);
    await click(playButton());
    await settle(200);
    check('…and that rule lets go of the root and everything in it once Play runs it on', !!pausedBy && !running.matches(pausedBy) && !inner?.matches(pausedBy), `root ${!!pausedBy && running.matches(pausedBy)}`);
    check('its Play goes on from there: the same scene runs again, not a fresh copy from its start', scene() === running && running.__paused === false && !playButton() && running.__t === clockBefore, `same ${scene() === running}, paused ${running?.__paused}, play ${!!playButton()}, t ${running?.__t}`);
    check('…at full strength, with no ease left behind', !stage()?.classList.contains('vb-held') && !stage()?.classList.contains('vb-hold-ease'), stage()?.className);
    check('…the strip back, focus on its pause button', strip()?.style.visibility !== 'hidden' && window.document.activeElement === pauseButton(), `${strip()?.getAttribute('style')} / ${window.document.activeElement?.outerHTML?.slice(0, 120)}`);
    await settle(450);
    await click(replayButton());
    check('a press of the strip\'s replay is not a press on the picture: it restarts, and runs', !playButton() && scene()?.__paused === false && scene() !== running, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    const replayed = scene();
    pauseButton()?.focus();
    await click(pauseButton());
    check('the strip\'s pause gives the same paused look: the same scene, dimmed, under Play, the strip waiting', scene() === replayed && replayed.__paused === true && !!playButton() && stage()?.classList.contains('vb-held') === true && strip()?.style.visibility === 'hidden', `same ${scene() === replayed}, paused ${replayed?.__paused}, play ${!!playButton()}, ${stage()?.className}`);
    check('…with focus moved to the Play that took its place, not dropped with the hidden strip', window.document.activeElement === playButton(), window.document.activeElement?.outerHTML?.slice(0, 120));
    await resize(540, replayed);
    check('paused, a new width redraws it still under Play, not playing', !!playButton() && scene()?.__paused === true && scene() !== replayed && stage()?.classList.contains('vb-held') === true, `play ${!!playButton()}, paused ${scene()?.__paused}, redrawn ${scene() !== replayed}`);
    check('…arriving held, with no ease (a redraw is not the reader\'s press)', !stage()?.classList.contains('vb-hold-ease') && !/(^|\s)vb-play-enter(\s|$)/.test(playButton()?.className ?? ''), `${stage()?.className} / ${playButton()?.className}`);
    await click(playButton());
    await settle(200);
    check('…and that Play runs it', !playButton() && scene()?.__paused === false, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    const playedOn = scene();
    await resize(620, playedOn);
    check('…and played on, a new width redraws it running: that Play ended the pause', !playButton() && scene() !== playedOn && scene()?.__paused === false && !stage()?.classList.contains('vb-held'), `play ${!!playButton()}, redrawn ${scene() !== playedOn}, paused ${scene()?.__paused}`);
    m.render({ ...lessonProps, code: SPEC2 });
    await settle(450);
    await settleUntil(700, held);
    await click(playButton());
    await settle(450);
    check('a new source after a pause is its own drawing: its Play runs it, and it runs', !playButton() && scene()?.__paused === false, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    m.unmount();
}

console.log('\n--- a pause belongs to its drawing: a new source asked for plays ---');
{
    globalThis.__author.answer = SPEC2;
    const m = globalThis.__mount(host, { ...lessonProps, code: SPEC });
    await settleUntil(600, held);
    await click(playButton());
    await settle(450);
    await click(scene());
    check('paused under its Play', !!playButton() && scene()?.__paused === true, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    m.render({ ...lessonProps, code: BRIEF });
    await settleUntil(600, () => button(/Draw it/));
    await click(button(/Draw it/));
    await settleUntil(700, runs);
    check('a new source then drawn on request plays when it lands (the press was the ask), not held by the old pause', !!scene() && !playButton() && scene()?.__paused === false, `scene ${!!scene()}, play ${!!playButton()}, paused ${scene()?.__paused}`);
    m.unmount();
}
{
    // The pause comes while the new source is looked up: the old picture
    // still shows, and its pause stays with it.
    globalThis.__author.answer = SPEC2;
    const m = globalThis.__mount(host, { ...lessonProps, code: SPEC });
    await settleUntil(600, held);
    await click(playButton());
    await settle(450);
    let answerLookup;
    globalThis.__author.gate = new Promise(r => { answerLookup = r; });
    globalThis.__author.calls = [];
    m.render({ ...lessonProps, code: BRIEF });
    await settle(450);
    await settleUntil(200, () => globalThis.__author.calls.length > 0);
    const old = scene();
    check('while a new source is looked up, the old drawing still shows, running', !!old && old.__paused === false && !playButton() && globalThis.__author.calls.length > 0, `scene ${!!old}, paused ${old?.__paused}, lookups ${globalThis.__author.calls.length}`);
    await click(old);
    check('…a click pauses it there, under its Play', !!playButton() && old?.__paused === true, `play ${!!playButton()}, paused ${old?.__paused}`);
    answerLookup();
    globalThis.__author.gate = null;
    await settleUntil(600, () => button(/Draw it/));
    check('…the new source, undrawn, offers Draw it', !!button(/Draw it/), text());
    await click(button(/Draw it/));
    await settleUntil(700, () => scene() !== old && runs());
    check('…and drawn on that press, it plays when it lands: the pause was the old drawing\'s', !!scene() && scene() !== old && !playButton() && scene()?.__paused === false, `scene ${!!scene()}, play ${!!playButton()}, paused ${scene()?.__paused}`);
    m.unmount();
}

console.log('\n--- paused while a redraw is drawn: under Play now, and the redraw arrives held ---');
{
    // A new width is drawn behind the running picture, which shows until the
    // swap; a click on it in that moment is a pause like any other.
    const m = globalThis.__mount(host, { ...lessonProps, code: SPEC });
    await settleUntil(600, held);
    await click(playButton());
    await settle(450);
    const old = scene();
    let open;
    globalThis.__imageGate = new Promise(r => { open = r; });
    await resize(globalThis.__widths.block - 60);
    check('a new width is being drawn, the running picture still showing', scene() === old && old?.__paused === false, `same ${scene() === old}, paused ${old?.__paused}`);
    await click(old);
    check('…a click on it pauses it under Play all the same, not frozen with no Play', old.__paused === true && !!playButton() && stage()?.classList.contains('vb-held') === true, `paused ${old.__paused}, play ${!!playButton()}, ${stage()?.className}`);
    globalThis.__imageGate = null;
    open();
    await settleUntil(700, () => scene() !== old && held());
    check('…and the redraw arrives held under that Play, not playing', scene() !== old && scene()?.__paused === true && !!playButton(), `redrawn ${scene() !== old}, paused ${scene()?.__paused}, play ${!!playButton()}`);
    await click(playButton());
    await settle(200);
    check('…which runs it', !playButton() && scene()?.__paused === false, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    m.unmount();
}

console.log('\n--- Play on a held picture while its redraw is drawn: focus stays where the reader took it ---');
{
    // Play on the old picture (a resize is being drawn behind it) runs it
    // and focuses its pause; the redraw then arrives playing. A reader who
    // has since tabbed on keeps their place; one still on the old picture's
    // controls gets the new picture's pause.
    const outside = window.document.createElement('button');
    outside.textContent = 'Elsewhere';
    window.document.body.appendChild(outside);
    for (const movedOn of [true, false]) {
        const m = globalThis.__mount(host, { ...lessonProps, code: SPEC });
        await settleUntil(600, held);
        let open;
        globalThis.__imageGate = new Promise(r => { open = r; });
        await resize(globalThis.__widths.block - 60);
        await click(playButton());
        await settle(100);
        // Play runs a fresh copy of the old scene: the redraw is the one after it.
        const old = scene();
        if (movedOn) outside.focus();
        globalThis.__imageGate = null;
        open();
        await settleUntil(700, () => scene() !== old && runs());
        const redrawnPlaying = scene() !== old && scene()?.__paused === false && !playButton();
        if (movedOn) check('a reader who moved on keeps focus where they took it when the redraw arrives playing', redrawnPlaying && window.document.activeElement === outside, `playing ${redrawnPlaying}, focus ${window.document.activeElement?.outerHTML?.slice(0, 120)}`);
        else check('…one still on the old picture\'s controls gets the new picture\'s pause', redrawnPlaying && !!pauseButton() && window.document.activeElement === pauseButton(), `playing ${redrawnPlaying}, focus ${window.document.activeElement?.outerHTML?.slice(0, 120)}`);
        m.unmount();
    }
    outside.remove();
}

console.log('\n--- Space or Enter on the stage pauses a running sketch ---');
{
    // jsdom runs no sandbox: a stand-in frame with the doorbell renderP5
    // leaves on it (data-p5-token), listening as the sketch would.
    const m = globalThis.__mount(host, { ...lessonProps, code: SPEC });
    await settleUntil(600, held);
    const frame = window.document.createElement('iframe');
    frame.dataset.p5Token = 'tok';
    const asked = [];
    Object.defineProperty(frame, 'contentWindow', { value: { postMessage: (msg) => asked.push(msg) } });
    stage().appendChild(frame);
    const key = async (k, on = stage()) => {
        const ev = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
        await act(async () => { on.dispatchEvent(ev); });
        return ev;
    };
    stage().focus();
    await key(' ');
    check('held under Play, a key on the stage asks nothing (Play is the press there)', asked.length === 0, JSON.stringify(asked));
    await click(playButton());
    await settle(450);
    const space = await key(' ');
    check('running, Space on the stage asks the sketch in it to pause, by its token, and does not scroll the page', asked.length === 1 && asked[0].type === 'pause' && asked[0].__p5 === 'tok' && space.defaultPrevented, `${JSON.stringify(asked)}, prevented ${space.defaultPrevented}`);
    await key('Enter');
    check('…Enter too', asked.length === 2, JSON.stringify(asked));
    await key('a');
    await key(' ', scene());
    check('…not another key, nor one that comes from inside the stage', asked.length === 2, JSON.stringify(asked));
    frame.inert = true;
    await key(' ');
    check('…nor while the sketch waits under Play (its frame out of reach)', asked.length === 2, JSON.stringify(asked));
    m.unmount();
}

console.log('\n--- outside a lesson, a click on the picture is not a pause ---');
{
    // The settings gallery draws through the same renderer with no Play of
    // its own (no onPaused): its strip toggles as it always did.
    const host2 = window.document.createElement('div');
    window.document.body.appendChild(host2);
    const renderAnimation = globalThis.__renderAnimation;
    if (renderAnimation) {
        await act(async () => { await renderAnimation(host2, SPEC, { width: 400, palette: globalThis.__palette, isDark: false }); });
        const svg = host2.querySelector('svg[viewBox]');
        await click(svg);
        const toggle = [...host2.querySelectorAll('button')].find(b => b.title === 'Pause the animation');
        check('a click on the picture changes nothing there', svg?.__paused !== true && !!toggle, `paused ${svg?.__paused}`);
        await click(toggle);
        check('…and its pause button pauses in place, offering play', svg?.__paused === true && [...host2.querySelectorAll('button')].some(b => b.title === 'Play the animation'), `paused ${svg?.__paused}`);
        check('…with no pointer cursor promising a press', svg?.parentElement?.style.cursor !== 'pointer', svg?.parentElement?.getAttribute('style') ?? '');
    } else check('the gallery renderer is reachable from the gate', false, 'no __renderAnimation');
    host2.remove();
}

console.log('\n--- a fade cut short stays gone ---');
{
    // Play, then within the fade the block turns to an offer (a new source
    // that is a brief); a drawing asked for there later lands playing. The
    // old fade must not come back over it.
    const release = holdFadeFallback();
    globalThis.__author.calls = [];
    const m = globalThis.__mount(host, { ...lessonProps, code: SPEC });
    await settleUntil(600, held);
    await click(playButton());
    check('a fade under way (its end held back, as in a background tab)', !!fading());
    m.render({ ...lessonProps, code: BRIEF });
    await settle(450);
    await settleUntil(700, () => /Ready to draw/.test(text()));
    check('…the block turns to an offer: the fade goes with the drawing', /Ready to draw from this description/.test(text()) && !fading(), text());
    globalThis.__author.answer = SPEC;
    // The scene that played before is still in the stage behind the offer.
    const before = scene();
    await click(button(/Draw it/));
    await settleUntil(700, () => scene() !== before && runs());
    check('…and the drawing asked for there lands playing, with no fade over it', !!scene() && scene() !== before && scene()?.__paused === false && !playButton() && !fading(), `scene ${!!scene()}, paused ${scene()?.__paused}, play ${!!playButton()}, fading ${!!fading()}`);
    m.unmount();
    release();
}

console.log('\n--- what is not held ---');
{
    globalThis.__author.calls = [];
    let m = globalThis.__mount(host, { ...lessonProps, code: BRIEF });
    await settleUntil(500, () => /Ready to draw/.test(text()));
    check('a brief not drawn yet keeps its offer, with no Play over it', /Ready to draw from this description/.test(text()) && !playButton(), text());
    globalThis.__author.answer = SPEC;
    await click(button(/Draw it/));
    await settleUntil(700, runs);
    check('a drawing the reader asked for here plays when it lands', !!scene() && !playButton() && scene()?.__paused === false, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    m.unmount();

    globalThis.__author.calls = [];
    m = globalThis.__mount(host, { ...lessonProps, surface: 'assistant', code: BRIEF, autoBuild: true });
    await settleUntil(700, held);
    check('a drawing made without a press (a fresh answer) arrives still', !!scene() && !!playButton(), `scene ${!!scene()}, play ${!!playButton()}`);
    m.unmount();

    m = globalThis.__mount(host, { kind: 'plot', language: 'plot', code: '{"data":[{"fn":"x^2"}]}', live: false, surface: 'feed' });
    await settleUntil(500, () => stage()?.querySelector('svg[data-drawn]'));
    check('a graph is never held: it does not move by itself', !!stage()?.querySelector('svg[data-drawn]') && !playButton(), text());
    m.unmount();

    m = globalThis.__mount(host, { ...lessonProps, code: '<svg viewBox="0 0 10 10"><circle r="1"/></svg>' });
    await settleUntil(600, () => /couldn't be drawn/.test(text()));
    check('a scene that fails to draw keeps its error card, with no Play', /couldn't be drawn/.test(text()) && !playButton(), text());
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
    await repairedUnderPlay(() => echo);
    check('a scene the model fixed is drawn, held under Play (nobody asked for it)', !!scene() && !!playButton() && !!echo, `scene ${!!scene()}, play ${!!playButton()}, echo ${!!echo}, ${text().slice(0, 120)}`);
    await click(playButton());
    await settle(200);
    await act(async () => { echo?.(); });
    await settle(450);
    await settle(700);
    check('…its fix, written back as the source after Play, does not cover it again', !playButton() && scene()?.__paused === false, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    const beforeResize = scene();
    await resize(500, beforeResize);
    check('…nor does a redraw at a new width after that', !playButton() && scene()?.__paused === false && scene() !== beforeResize, `play ${!!playButton()}, paused ${scene()?.__paused}, redrawn ${scene() !== beforeResize}`);
    m.unmount();
    globalThis.__repairAnswer = '';
}
{
    // Paused before its fix comes back as the source: still the same drawing,
    // so the pause holds through the next redraw as well.
    const BROKEN = '<svg viewBox="0 0 10 10"><circle r="1"/></svg>';
    globalThis.__repairAnswer = SPEC;
    let m = null;
    let props = { ...lessonProps, autoRepair: true, code: BROKEN };
    let echo = null;
    props.onRepaired = (_from, to) => { echo = () => { props = { ...props, code: to }; m.render(props); }; };
    m = globalThis.__mount(host, props);
    await repairedUnderPlay(() => echo);
    await click(playButton());
    await settle(450);
    await click(scene());
    check('a repaired drawing played, then paused, is under its Play before its fix comes back as the source', !!playButton() && scene()?.__paused === true && !!echo, `play ${!!playButton()}, paused ${scene()?.__paused}, echo ${!!echo}`);
    await act(async () => { echo?.(); });
    await settle(450);
    await settle(700);
    const pausedScene = scene();
    await resize(globalThis.__widths.block - 60, pausedScene);
    check('…and redrawn at a new width once the fix came back, it arrives held: the pause was on this drawing', !!playButton() && scene()?.__paused === true && scene() !== pausedScene, `play ${!!playButton()}, paused ${scene()?.__paused}, redrawn ${scene() !== pausedScene}`);
    m.unmount();
    globalThis.__repairAnswer = '';
}
{
    // The fix comes back as the source while the fixed drawing is still being
    // drawn: the code it draws is the same, so nothing starts it again, and
    // the drawing that lands is this source's. Its Play holds through a redraw.
    const BROKEN = '<svg viewBox="0 0 10 10"><circle r="1"/></svg>';
    globalThis.__repairAnswer = SPEC;
    let m = null;
    let open = null;
    let props = { ...lessonProps, autoRepair: true, code: BROKEN };
    props.onRepaired = (_from, to) => {
        globalThis.__imageGate = new Promise(r => { open = r; });
        setTimeout(() => { props = { ...props, code: to }; m.render(props); }, 0);
    };
    m = globalThis.__mount(host, props);
    await settle(700);
    await settleUntil(700, () => open);
    // The written-back source is debounced: let it arrive while the drawing is
    // still held midway, which is the case this block is about.
    await settle(450);
    const heldMidway = !!open;
    globalThis.__imageGate = null;
    open?.();
    await settleUntil(700, held);
    check('a fix written back while it is still being drawn: drawn, held under Play', heldMidway && !!scene() && !!playButton(), `held midway ${heldMidway}, scene ${!!scene()}, play ${!!playButton()}, ${text().slice(0, 120)}`);
    await click(playButton());
    await settle(200);
    const played = scene();
    await resize(globalThis.__widths.block - 60, played);
    check('…after its Play, a redraw at a new width does not cover it again', !playButton() && scene()?.__paused === false && scene() !== played, `play ${!!playButton()}, paused ${scene()?.__paused}, redrawn ${scene() !== played}`);
    m.unmount();
    globalThis.__repairAnswer = '';
}

console.log('\n--- motion reduced: still, a press or not ---');
{
    window.document.documentElement.setAttribute('data-motion', 'reduce');
    globalThis.__author.calls = [];
    globalThis.__author.answer = SPEC;
    const m = globalThis.__mount(host, { ...lessonProps, code: BRIEF });
    await settleUntil(500, () => button(/Draw it/));
    await click(button(/Draw it/));
    await settleUntil(700, held);
    check('a drawing asked for with Draw it still arrives still', !!scene() && !!playButton() && scene()?.__paused === true, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    await click(playButton());
    await settle(200);
    check('…and Play is the explicit start it waits for', !playButton() && scene()?.__paused === false, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    check('…its Play button goes at once, with no fade, and the drawing is at full strength at once', !fading() && !stage()?.classList.contains('vb-held') && !stage()?.classList.contains('vb-release'), `${fading()?.outerHTML?.slice(0, 120)} / ${stage()?.className}`);
    // A redraw after Play (a new width, a theme change) must not read "motion
    // reduced" as "arrives still" again: the reader already asked it to move.
    const playedReduced = scene();
    await resize(globalThis.__widths.block - 80, playedReduced);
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
        await settleUntil(700, () => radius() === (answer === SPEC2 ? '10' : '8'));
    };
    const radius = () => scene()?.querySelector('circle')?.getAttribute('r');

    window.document.documentElement.setAttribute('data-motion', 'reduce');
    let m = globalThis.__mount(host, { ...lessonProps, code: SPEC });
    await settleUntil(600, held);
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
    await settleUntil(600, held);
    await rebuild(SPEC2);
    check('motion on: a rebuild they asked for plays when it lands, with no Play', radius() === '10' && !playButton() && scene()?.__paused === false, `r ${radius()}, play ${!!playButton()}, paused ${scene()?.__paused}`);
    await click(scene());
    check('…paused, it waits under Play', !!playButton() && scene()?.__paused === true, `play ${!!playButton()}, paused ${scene()?.__paused}`);
    await rebuild(SPEC);
    check('…and a rebuild asked for then plays when it lands too: the pause was the old drawing\'s', radius() === '8' && !playButton() && scene()?.__paused === false, `r ${radius()}, play ${!!playButton()}, paused ${scene()?.__paused}`);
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
    await settleUntil(600, held);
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
    await settleUntil(700, () => radius() === '10');
    check('…and the new drawing arrives held, under its own Play', radius() === '10' && !!playButton() && scene()?.__paused === true, `r ${radius()}, play ${!!playButton()}, paused ${scene()?.__paused}`);
    m.unmount();
}

console.log('\n--- p5: a sketch being redrawn off screen still pauses while it shows ---');
{
    // A resize lets go of the shown sketch's render before the redraw is
    // swapped in, and for that time the old sketch is on screen and running:
    // a click that pauses it must still reach the shell.
    const listen = globalThis.__listenWhileShown;
    const removed = [];
    const realRemove = window.removeEventListener;
    window.removeEventListener = function (type, fn, opts) { removed.push(type); return realRemove.call(this, type, fn, opts); };
    const post = (data) => window.dispatchEvent(new window.MessageEvent('message', { data }));
    try {
        const shown = window.document.createElement('iframe');
        window.document.body.appendChild(shown);
        const heard = [];
        const release = listen(shown, (e) => heard.push(e.data?.type));
        release();
        post({ type: 'paused' });
        check('let go while still on the page, its pause still reaches the shell', heard.join() === 'paused' && removed.length === 0, `heard ${heard}, removed ${removed}`);
        shown.remove();
        post({ type: 'ok' });
        post({ type: 'paused' });
        check('…and once the redraw has replaced it, it is heard no more and its listener goes', heard.join() === 'paused' && removed.join() === 'message', `heard ${heard}, removed ${removed}`);
        removed.length = 0;
        const gone = window.document.createElement('iframe');
        window.document.body.appendChild(gone);
        const heardGone = [];
        const releaseGone = listen(gone, (e) => heardGone.push(e.data?.type));
        gone.remove();
        releaseGone();
        post({ type: 'paused' });
        check('a sketch let go after it has left the page stops listening at once', removed.join() === 'message' && heardGone.length === 0, `heard ${heardGone}, removed ${removed}`);
        // Let go on the page, then taken off it with no message after (a new
        // source nobody has drawn mounts no frame): it still lets go.
        removed.length = 0;
        const quiet = window.document.createElement('iframe');
        window.document.body.appendChild(quiet);
        const heardQuiet = [];
        const releaseQuiet = listen(quiet, (e) => heardQuiet.push(e.data?.type));
        releaseQuiet();
        quiet.remove();
        await new Promise(r => setTimeout(r, 1200));
        check('a sketch let go on the page that then leaves it, with no message after, stops listening within a second or so', removed.join() === 'message', `removed ${removed}`);
        post({ type: 'paused' });
        check('…and hears nothing more', heardQuiet.length === 0, `heard ${heardQuiet}`);
    } finally {
        window.removeEventListener = realRemove;
    }
    // Both sandbox renderers, the sketch and the 3D scene, share the listener (frameListen.ts).
    for (const file of ['renderP5.ts', 'renderScene3d.ts']) {
        const src = read(`src/components/visuals/${file}`);
        check(`…and ${file} listens to its shown frame that way`, /const stopListening = listenWhileShown\(frame, onMessage\);/.test(src) && /return \(\) => \{\s*stopListening\(\);\s*stopShowing\(\);\s*\};/.test(src));
    }
}

console.log('\n--- p5: the same terms, in its sandbox (at source) ---');
{
    const p5 = read('src/components/visuals/renderP5.ts');
    const block = read('src/components/visuals/VisualBlock.tsx');
    check('the display sketch is built still when the shell holds it, and moving when the reader set it moving', /buildSketchDoc\(sketch, token, false, themeJs, \{ still: held, moving: ctx\.still === false, pausable: !!ctx\.onPaused \}\)/.test(p5), 'no still display doc');
    check('…stops after its first frame, unless Play came first', /if \(STILL && !playAsked && window\.noLoop\) hold\(\);/.test(p5));
    check('…and runs on the host\'s Play message', /e\.data\.type === 'play'/.test(p5) && /if \(window\.loop\) \{ resume\(\);/.test(p5));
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
        // Held a fraction of a millisecond in, Date.now() is read as the
        // fractions of the real clock and of the wait cross their own
        // boundaries: it must stand still all the same, never step back one.
        const page2 = { real: 5016.125 };
        const sandbox2 = { window: { noLoop() {}, loop() {} }, performance: { now: () => page2.real }, Date: { now: () => 1.7e12 + Math.floor(page2.real) }, Math };
        const clock2 = vm.runInNewContext(`(function () {${clockJs}\n    return { hold: hold, resume: resume }; })()`, sandbox2);
        clock2.hold();
        const heldReads = [5016.375, 5016.75, 5017.25, 5019.6].map((t) => { page2.real = t; return sandbox2.Date.now(); });
        check('…held a fraction of a millisecond in, Date.now() reads the same whole millisecond every time (no step back as the wait rounds up)', heldReads.every(v => v === 1.7e12 + 5016), heldReads.map(v => v - 1.7e12).join());
        clock2.resume();
        page2.real += 5;
        check('…and after Play it goes on from there by the time since', sandbox2.Date.now() === 1.7e12 + 5016 + 5, String(sandbox2.Date.now() - 1.7e12));
        // A real clock that moves on between any two reads, by more each time.
        const page3 = { real: 100, step: 1 };
        const sandbox3 = { window: { noLoop() {}, loop() {} }, performance: { now: () => (page3.real += page3.step++) }, Date: { now: () => 1.7e12 }, Math };
        const clock3 = vm.runInNewContext(`(function () {${clockJs}\n    return { hold: hold, resume: resume }; })()`, sandbox3);
        clock3.hold();
        const held3 = [0, 1, 2, 3].map(() => sandbox3.performance.now());
        check('…held, performance.now() reads one instant every time, however the real clock moves between its reads (never a step back)', held3.every(v => v === held3[0]), held3.join());
        clock3.resume();
        const after3 = sandbox3.performance.now();
        check('…and after Play it goes on from that instant', after3 > held3[0], `${held3[0]} -> ${after3}`);
    }
    check('…and under the Play button the sketch is out of reach (Tab and a screen reader) until Play', /if \(held\) frame\.inert = true;/.test(p5) && /const play = \(\) => \{[^}]*frame\.inert = false;/.test(p5));
    check('the renderer hands the shell its Play', /ctx\.onStill\?\.\(/.test(p5));
    // Paused by a click: in the frame, where the press lands.
    const pauseJs = p5.match(/export const CLICK_PAUSE_JS = `([^`$\\]*)`;/)?.[1];
    check('a click in a running sketch pauses it by a rule inlined in the bootstrap, plain text run here as the sketch runs it', !!pauseJs && /\r?\n\$\{CLICK_PAUSE_JS\}\r?\n/.test(p5));
    if (clockJs && pauseJs) {
        // The bootstrap's own PAUSABLE and send() around it, and a page with no DOM but its cursor.
        const run = (win, pausable = true) => {
            const sent = [];
            const doc = { documentElement: { style: { cursor: '' } } };
            const s = vm.runInNewContext(`(function () {var PAUSABLE = ${pausable};\nfunction send(type) { sent.push(type); }\n${clockJs}\n${pauseJs}\n    return { hold: hold, resume: resume, pressPauses: pressPauses, ownsTheMouse: ownsTheMouse, pauseHere: pauseHere, showCursor: showCursor }; })()`, { window: win, document: doc, sent, performance: { now: () => 1000 }, Date: { now: () => 1.7e12 }, Math });
            return Object.assign(s, { sent, cursor: () => doc.documentElement.style.cursor });
        };
        const page = (extra = {}) => { const w = { looping: true, requestAnimationFrame: () => 0, noLoop() { w.looping = false; }, loop() { w.looping = true; }, isLooping() { return w.looping; }, ...extra }; return w; };
        // A press target as the DOM gives it: the canvas is no control; a slider
        // (createSlider() is an <input>) is one, and so is what it sits in.
        const canvas = { closest: () => null };
        const slider = { closest: (sel) => sel.split(',').map(x => x.trim()).includes('input') ? slider : null };
        let w = page(); let s = run(w);
        check('…a click on a running sketch pauses it', s.pressPauses() === true && s.pressPauses(canvas) === true);
        check('…not a press on one of its own controls (createSlider(), createButton()): that is pressed, not the picture', s.pressPauses(slider) === false);
        s.showCursor(canvas);
        const pointerOnPicture = s.cursor();
        s.showCursor(slider);
        check('…the pointer says so over the picture, and not over its controls', pointerOnPicture === 'pointer' && s.cursor() === '', `${pointerOnPicture} / ${s.cursor()}`);
        s.pauseHere(slider);
        check('…so a press on a control leaves it running and tells the host nothing', w.looping === true && s.sent.length === 0, `looping ${w.looping}, sent ${s.sent}`);
        s.pauseHere(canvas);
        check('…a press on the picture holds it and tells the host, once', w.looping === false && s.sent.join() === 'paused', `looping ${w.looping}, sent ${s.sent}`);
        s.pauseHere(canvas);
        s.showCursor(canvas);
        check('…not one that is held already (held is noLoop(); the host\'s Play covers it): no second word, no pointer', s.pressPauses() === false && s.sent.join() === 'paused' && s.cursor() === '', `sent ${s.sent}, cursor ${s.cursor()}`);
        s.resume();
        check('…and once played on, a click pauses it again', s.pressPauses() === true);
        w = page(); s = run(w); w.looping = false;
        s.showCursor(canvas);
        check('…nor one that stopped itself (its noLoop() at its end stays), and no pointer over it', s.pressPauses() === false && s.cursor() === '', `cursor ${s.cursor()}`);
        for (const name of ['mousePressed', 'mouseClicked', 'touchStarted', 'mouseDragged']) {
            w = page({ [name]: () => {} }); s = run(w);
            check(`…nor one that answers the mouse itself (${name}): the press is the sketch's`, s.pressPauses() === false && s.ownsTheMouse() === true);
        }
        w = page(); s = run(w, false);
        s.pauseHere(canvas);
        s.showCursor(canvas);
        check('…and never for a host with no Play of its own (not PAUSABLE): it runs on, no pointer', w.looping === true && s.sent.length === 0 && s.cursor() === '', `looping ${w.looping}, sent ${s.sent}, cursor ${s.cursor()}`);

        // A press the sketch gave its canvas or an element of its own, run in
        // the real p5 (the one the frame inlines): p5 keeps those handlers on
        // the element, not on window, so only p5 itself can say where.
        const p5Lib = readFileSync(require.resolve('p5/lib/p5.min.js'), 'utf8');
        const stubCtx = () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : typeof k === 'string' ? () => stubCtx() : undefined), set: (t, k, v) => { t[k] = v; return true; } });
        const realSketch = async (setupBody) => {
            const frame = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/', virtualConsole });
            const fw = frame.window;
            fw.HTMLCanvasElement.prototype.getContext = function () { return this.__ctx || (this.__ctx = stubCtx()); };
            fw.eval(`window.setup = function () { ${setupBody}; window.__ready = true; }; window.draw = function () {};`);
            fw.eval(p5Lib);
            fw.eval('if (!p5.instance) new p5();');
            for (let i = 0; i < 100 && !fw.__ready; i++) await new Promise(r => setTimeout(r, 20));
            fw.eval(`(function () { var PAUSABLE = true; function send() {}\n${clockJs}\n${pauseJs}\n    window.__pause = { pressPauses: pressPauses, ownsTheMouse: ownsTheMouse }; })();`);
            return { ready: !!fw.__ready, pause: fw.__pause, canvas: fw.document.querySelector('canvas'), el: (sel) => fw.document.querySelector(sel), close: () => fw.close() };
        };
        let real = await realSketch('createCanvas(200, 100)');
        check('…in the real p5, a click on a plain sketch\'s canvas pauses it (so the cases below test something)', real.ready && real.pause.pressPauses(real.canvas) === true, `ready ${real.ready}`);
        real.close();
        real = await realSketch('createCanvas(200, 100).mousePressed(function () {})');
        check('…nor a sketch whose canvas answers the press itself (createCanvas(w, h).mousePressed(fn)), on the canvas or by a key', real.ready && real.pause.ownsTheMouse() === true && real.pause.pressPauses(real.canvas) === false && real.pause.pressPauses() === false);
        real.close();
        // (mouseClicked(false) takes it off; p5 1.x wraps mousePressed's, so false cannot.)
        real = await realSketch('var c = createCanvas(200, 100); c.mouseClicked(function () {}); c.mouseClicked(false)');
        check('…but one that took that handler off again pauses as a plain one does', real.ready && real.pause.pressPauses(real.canvas) === true);
        real.close();
        real = await realSketch('createCanvas(200, 100); createDiv(\'<b>tap</b>\').id(\'own\').mouseClicked(function () {})');
        check('…nor a press on an element it gave a press of its own (createDiv().mouseClicked(fn)), or on what is inside it; the canvas still pauses', real.ready && real.pause.pressPauses(real.el('#own')) === false && real.pause.pressPauses(real.el('#own b')) === false && real.pause.pressPauses(real.canvas) === true);
        real.close();

        // The hold itself, in the real p5: a sketch that counts its draws. The
        // browser's frames and clock are in the gate's hand, so no check waits
        // on the machine's speed: a frame comes only when the gate gives one,
        // 20 ms after the last (p5 draws at most one per 1000/60 ms). The held
        // clock goes in before p5 makes the sketch, as in the bootstrap.
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const countingSketch = async (heldFromTheStart, stopsItself = false) => {
            const frame = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'outside-only', url: 'http://localhost/', virtualConsole });
            const fw = frame.window;
            let now = 1000, nextId = 0;
            const queued = new Map();
            fw.performance.now = () => now;
            fw.requestAnimationFrame = (cb) => { const id = ++nextId; queued.set(id, cb); return id; };
            fw.cancelAnimationFrame = (id) => { queued.delete(id); };
            const frames = (n) => {
                for (let i = 0; i < n; i++) {
                    now += 20;
                    const due = [...queued.values()];
                    queued.clear();
                    for (const cb of due) cb(now);
                }
            };
            fw.HTMLCanvasElement.prototype.getContext = function () { return this.__ctx || (this.__ctx = stubCtx()); };
            // stopsItself: a still picture, drawn once (noLoop() in its draw).
            fw.eval(`window.__draws = 0; window.setup = function () { createCanvas(200, 100); window.__ready = true; }; window.draw = function () { window.__draws++;${stopsItself ? ' noLoop();' : ''} };`);
            fw.eval(p5Lib);
            fw.eval(`(function () { var played = false;\n${clockJs}\n    window.__clock = { hold: hold, resume: function () { played = true; resume(); } };\n    if (${heldFromTheStart}) holdAtFirstFrame(function () { return !played; }); })();`);
            fw.eval('if (!p5.instance) new p5();');
            for (let i = 0; i < 100 && !fw.__ready; i++) await wait(20);
            return { ready: !!fw.__ready, frames, draws: () => fw.__draws, clock: fw.__clock, looping: () => fw.isLooping(), close: () => fw.close() };
        };
        let counting = await countingSketch(false);
        counting.frames(5);
        const ran = counting.draws();
        counting.clock.hold();
        counting.frames(5);
        check('…in the real p5, a sketch held between frames stops on the frame shown: the frame p5 had already asked for draws nothing (its noLoop() alone lets it)', counting.ready && ran === 5 && counting.draws() === ran && !counting.looping(), `ready ${counting.ready}, ${ran} draws, then ${counting.draws()}`);
        counting.clock.resume();
        counting.frames(3);
        check('…and Play runs it on', counting.draws() > ran && counting.looping(), `${ran} -> ${counting.draws()}`);
        counting.close();
        counting = await countingSketch(true);
        counting.frames(5);
        check('…held from the start, it stops on its very first frame (p5\'s post hook), not frames later at the bootstrap\'s first look', counting.ready && counting.draws() === 1 && !counting.looping(), `ready ${counting.ready}, ${counting.draws()} draws`);
        counting.clock.resume();
        counting.frames(3);
        check('…and Play runs it from there', counting.draws() > 1 && counting.looping(), `${counting.draws()} draws`);
        counting.close();
        counting = await countingSketch(true, true);
        counting.frames(3);
        const stillDrawn = counting.draws();
        counting.clock.resume();
        counting.frames(5);
        check('…a sketch that stopped itself in its first frame (noLoop() in its draw) stays still after Play: Play restarts only a loop the hold stopped', counting.ready && stillDrawn === 1 && counting.draws() === 1 && !counting.looping(), `ready ${counting.ready}, ${stillDrawn} draws, then ${counting.draws()}, looping ${counting.looping()}`);
        counting.close();

        // The whole document a lesson shows, bootstrap and all, past its first
        // look for the canvas (50 ms) and its "ok" (250 ms later), with the
        // browser's frames in the gate's hand: they come at once, or none comes
        // (a frame out of sight may get none for a long while, and p5's first
        // picture waits for one). Either way the held sketch shows exactly one
        // frame: never none, and never a second under Play.
        const TOKEN = 'held-doc';
        const wholeDoc = async (framesCome) => {
            const sketch = 'function setup() { createCanvas(200, 100); } function draw() { window.__draws = (window.__draws || 0) + 1; }';
            const doc = globalThis.__buildSketchDoc(sketch, TOKEN, false, '', { still: true, pausable: true }).replace('/*p5 here*/', () => p5Lib);
            const sent = [];
            const queued = new Map();
            let nextId = 0;
            // The page's clocks are in the gate's hand too. Its frame clock
            // moves 20 ms a frame, and a frame's timestamp reads it, as a
            // browser's reads the page's own clock: the held clock wraps both
            // and takes the held time off itself. Its wall clock (Date.now)
            // moves only when the gate moves it.
            let now = 1000, wall = 1.7e12;
            const frame = new JSDOM(doc, {
                runScripts: 'dangerously', url: 'http://localhost/', virtualConsole,
                beforeParse(w) {
                    w.HTMLCanvasElement.prototype.getContext = function () { return this.__ctx || (this.__ctx = stubCtx()); };
                    w.performance.now = () => now;
                    w.Date.now = () => wall;
                    w.requestAnimationFrame = (cb) => {
                        const id = ++nextId;
                        queued.set(id, cb);
                        if (framesCome) w.setTimeout(() => { if (queued.delete(id)) cb(now += 20); }, 1);
                        return id;
                    };
                    w.cancelAnimationFrame = (id) => { queued.delete(id); };
                    w.addEventListener('message', (e) => { if (e.data && e.data.__p5 === TOKEN && e.data.type) sent.push(e.data.type); });
                },
            });
            const fw = frame.window;
            const tick = () => { const due = [...queued.values()]; queued.clear(); now += 20; for (const cb of due) cb(now); };
            for (let i = 0; i < 100 && !sent.includes('ok') && !sent.includes('error'); i++) await wait(20);
            return {
                sent, tick, draws: () => fw.__draws || 0, looping: () => !!fw.isLooping?.(),
                play: () => fw.postMessage({ __p5: TOKEN, type: 'play' }, '*'), post: (data) => fw.postMessage({ __p5: TOKEN, ...data }, '*'),
                // The wall clock moves on; a press lands in the sketch.
                later: (ms) => { wall += ms; }, press: () => fw.dispatchEvent(new fw.Event('pointerdown')),
                close: () => fw.close(),
            };
        };
        for (const framesCome of [true, false]) {
            const how = framesCome ? 'its frames come at once' : 'no frame comes (out of sight)';
            const whole = await wholeDoc(framesCome);
            await wait(100);
            whole.tick(); whole.tick();
            check(`…and the whole held document, when ${how}, shows one frame past its first look for the canvas and its "ok": painted once, never a second under Play`, whole.sent.includes('ok') && whole.draws() === 1 && !whole.looping(), `sent ${whole.sent}, ${whole.draws()} draws`);
            whole.play();
            for (let i = 0; i < 3; i++) { await wait(20); whole.tick(); }
            check(`…and Play runs it on (${how})`, whole.draws() > 1 && whole.looping(), `${whole.draws()} draws`);
            whole.close();
        }
        // The host sends its Play again when the sketch says it is up. A key
        // on the stage in that moment asks a pause first; the Play sent again
        // (marked so) must not run the sketch on under the shell's Play.
        {
            const whole = await wholeDoc(true);
            await wait(100);
            whole.play();
            for (let i = 0; i < 3; i++) { await wait(20); whole.tick(); }
            whole.post({ type: 'pause' });
            await wait(30);
            whole.post({ type: 'play', again: true });
            for (let i = 0; i < 3; i++) { await wait(20); whole.tick(); }
            const drawsHeld = whole.draws();
            for (let i = 0; i < 3; i++) { await wait(20); whole.tick(); }
            check('…a Play sent again after one it heard does not undo a pause asked since: it stays paused', whole.sent.includes('paused') && !whole.looping() && whole.draws() === drawsHeld, `sent ${whole.sent}, looping ${whole.looping()}, ${drawsHeld} -> ${whole.draws()} draws`);
            whole.play();
            for (let i = 0; i < 3; i++) { await wait(20); whole.tick(); }
            check('…while a Play pressed again runs it on', whole.looping() && whole.draws() > drawsHeld, `looping ${whole.looping()}, ${whole.draws()} draws`);
            whole.close();
        }
        {
            // The first Play lost (the sketch was not up yet): the one sent again is heard.
            const whole = await wholeDoc(true);
            await wait(100);
            whole.post({ type: 'play', again: true });
            for (let i = 0; i < 3; i++) { await wait(20); whole.tick(); }
            check('…and a Play sent again when the first never reached the sketch runs it', whole.looping() && whole.draws() > 1, `looping ${whole.looping()}, ${whole.draws()} draws`);
            whole.close();
        }
        {
            // The study clock hears the sketch played with at most once a
            // second, by the real clock: a pause stops the sketch's clock, not
            // that one. Pressed, paused for 5 s, played, pressed again: heard twice.
            const whole = await wholeDoc(true);
            await wait(100);
            whole.play();
            for (let i = 0; i < 3; i++) { await wait(20); whole.tick(); }
            const actives = () => whole.sent.filter(type => type === 'active').length;
            whole.press();
            await wait(30);
            const first = actives();
            whole.post({ type: 'pause' });
            await wait(30);
            whole.later(5000);
            whole.play();
            await wait(30);
            whole.later(100);
            whole.press();
            await wait(30);
            check('…a press on the sketch tells the study clock again 5 s after the last, a pause and a Play in between (its once-a-second limit reads the real clock, not the held one)', first === 1 && whole.sent.includes('paused') && actives() === 2, `sent ${whole.sent}`);
            whole.close();
        }
    }
    check('…the bootstrap holds a still sketch from its first frame, unless Play came first', /\n\s*if \(STILL\) holdAtFirstFrame\(function \(\) \{ return !playAsked; \}\);\r?\n/.test(p5));
    check('…and hears a Play once per load, then only to run a held sketch on: the Play the host sends again when the sketch is up does not undo a noLoop() the sketch made itself',
        /else if \(e\.data\.type === 'play'\) \{(?:\s*\/\/[^\n]*)*\s*if \(playAsked && \(e\.data\.again \|\| !heldAt\)\) return;\s*playAsked = true;/.test(p5));
    check('…for a host that shows it paused only (the shell\'s onPaused); a real press only, not the sketch clicking its own controls', /pausable: !!ctx\.onPaused/.test(p5) && /if \(PAUSABLE\) \{\s*document\.addEventListener\('click', function \(e\) \{ if \(e\.isTrusted\) pauseHere\(e\.target\); \}\);\s*document\.addEventListener\('pointermove', function \(e\) \{ showCursor\(e\.target\); \}\);/.test(p5));
    check('…the pointer set at its first frame and again when it runs on', /\n\s*showCursor\(\);\s*\n/.test(p5) && /if \(window\.loop\) \{ resume\(\); showCursor\(\); \}/.test(p5));
    check('…a key on the stage asks the sketch by the same rule (its pause message)', /else if \(e\.data\.type === 'pause'\) pauseHere\(\);/.test(p5));
    check('…and the renderer hands the shell the Play that goes on from there, the sketch out of reach under it again, once', /e\.data\.type === 'paused' && ctx\.onPaused && !frame\.inert\) \{\s*frame\.inert = true;\s*ctx\.onPaused\(play\);/.test(p5));
    check('…a frame that comes up (again) while the shell shows it waiting holds too, and only an unheld one gets a Play sent again, marked as sent again', /if \(e\.data\.type === 'ok'\) \{\s*if \(frame\.inert\) frame\.contentWindow\?\.postMessage\(\{ __p5: token, type: 'pause' \}, '\*'\);\s*else if \(played\) askPlay\(true\);\s*\}/.test(p5)
        && /const play = \(\) => \{[^}]*askPlay\(false\);/.test(p5));
    const anim = read('src/components/visuals/renderAnimation.ts');
    check('the animation pauses the same way, only for a host that shows it paused', /if \(ctx\.onPaused\) \{/.test(anim) && /stage\.addEventListener\('click'/.test(anim));
    check('the shell keeps a paused drawing held through a redraw of it, never through a new source\'s', /const arrivesStill = \(\) => STILL_KINDS\.has\(kind\)\s*&& \(pausedRef\.current === sourceGenRef\.current \|\| !motionAskedRef\.current/.test(block)
        && /pausedRef\.current = shownGenRef\.current;/.test(block)
        && /if \(cancelled && pausedRef\.current === sourceGenRef\.current\) setRenderNonce\(/.test(block));
    // A 3D scene is in the set, but its renderer holds only one that moves
    // (renderScene3d: `ctx.still && probed.moves`); a still one is there to turn.
    check('the shell holds the kinds that can move by themselves, and nothing else', /const STILL_KINDS = new Set\(\['animation', 'p5', 'scene3d'\]\)/.test(block));
    const css = read('src/index.css');
    const overlay = read('src/components/ui/PlayOverlay.tsx');
    // The mark grown under a resting pointer and keeping that size as it fades, the Play
    // taking no pointer, its outline gone in forced colours: rendered in tools/plot-gesture-gates.
    check('the mark\'s fade is short and stops for reduced motion', /\.vb-play-leave \{\s*animation: vb-play-leave 1\d0ms/.test(css) && /html\[data-motion="reduce"\] \.vb-play-leave \{\s*animation: none;/.test(css));
    // Its strength, 70% on light paper and 85% on dark, is measured rendered in tools/plot-gesture-gates.
    check('held, the drawing fades toward the stage paper in either theme by opacity alone: not brightness, which greys a light stage, and no filter, which takes the paper-coloured backdrop along (a box on a tinted theme)', !/vb-(held|release|hold-ease)[^{]*\{[^}]*(brightness|filter)/.test(css));
    const leave = css.match(/\.vb-play-leave \{\s*animation: vb-play-leave (\d+)ms (cubic-bezier\([^)]*\))/);
    const back = css.match(/\.visual-block-stage\.vb-release > \* \{\s*transition: opacity (\d+)ms (cubic-bezier\([^)]*\));\s*\}/);
    check('…and Play brings it back on the mark\'s own fade, the same length and ease', !!leave && !!back && back[1] === leave[1] && back[2] === leave[2], `${leave?.slice(1)} / ${back?.slice(1)}`);
    const enter = css.match(/\.vb-play\.vb-play-enter \{\s*animation: vb-play-enter (\d+)ms (cubic-bezier\([^)]*\)) both;\s*\}/);
    const dim = css.match(/\.visual-block-stage\.vb-hold-ease > \* \{\s*transition: opacity (\d+)ms (cubic-bezier\([^)]*\));\s*\}/);
    check('paused by the reader, the dim eases in on the mark\'s own fade in, the same length and ease, as long as Play\'s fade out', !!enter && !!dim && enter[1] === dim[1] && enter[2] === dim[2] && enter[1] === leave?.[1], `${enter?.slice(1)} / ${dim?.slice(1)} / ${leave?.[1]}`);
    check('…and the mark\'s fade in stops for reduced motion', /html\[data-motion="reduce"\] \.vb-play\.vb-play-enter \{\s*animation: none;/.test(css));
    check('…its class set in the same frame as the swap, before the state that renders it', /el\.classList\.toggle\('vb-held', heldBy\.play != null\);\s*setHeld\(heldBy\.play != null\);/.test(block) && /\$\{held \? 'vb-held' : ''\}/.test(block));
    check('…and the ease only while the fading mark is on screen, never beside the held class', /\$\{status === 'ok' && !held && playLeaving \? 'vb-release' : ''\}/.test(block) && /\{status === 'ok' && !held && playLeaving && <PlayLeaving /.test(block));
    check('Higher contrast and forced colours do not dim it: the drawing keeps its full strength and the mark alone says it waits, by selector, not by source order', /html\[data-contrast="more"\] \.visual-block-stage\.vb-held > \* \{\s*opacity: 1;\s*\}/.test(css) && /@media \(forced-colors: active\) \{\s*html \.visual-block-stage\.vb-held > \* \{\s*opacity: 1;\s*\}/.test(css));
    check('the mark is the theme\'s ink on a disc of the stage paper, both themes, never the accent', /'block h-16 w-16 rounded-full bg-field text-strong'/.test(overlay) && !/(text|bg|stroke|fill)-accent/.test(overlay));
    check('…and the button\'s system colours under forced colours, important so the dark theme\'s `.dark` does not outrank them', /'forced-colors:!bg-\[ButtonFace\] forced-colors:!text-\[ButtonText\]'/.test(overlay));
    check('…drawn in lines, ring and triangle (an outline play, no filled shape)', /<svg viewBox="0 0 24 24" className="h-full w-full" fill="none" stroke="currentColor"/.test(overlay) && /<circle cx="12" cy="12" r="10" \/>/.test(overlay) && /<polygon points="9\.5 7\.5 17 12 9\.5 16\.5" \/>/.test(overlay));
    check('…its focus an accent ring set off by the stage paper', /live && 'group-focus-visible:ring-2 group-focus-visible:ring-focus group-focus-visible:ring-offset-2 ring-offset-field'/.test(overlay));
}

try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the OS will */ }
console.log(`\nstill-first gates: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
