// tools/screen-swap-gates.mjs — one click, one change of screen.
//
// Run:  node tools/screen-swap-gates.mjs
//
// One click must not show the Projects grid, then an EMPTY page, then the
// course arriving in pieces (the tree, the dashboard's sections, the pace
// pill), each one moving what is below it. Filmed frame by frame on a large
// library, that is six states in half a second, 300 ms of them blank, and the
// same for every move between screens. Two causes, both asserted here:
//
//   * a screen's code downloaded on its first visit, behind a blank
//     fallback. `preloadRouteChunk` fetches it in advance, and a route whose
//     module is here draws on its FIRST render, with no fallback at all.
//
//   * a screen drawn the moment the address changes, before anything it
//     shows has been read. `useShownLocation` keeps the old screen (and the
//     store's route) until `swapScreen` draws the new one inside the browser's
//     view transition, which holds the old picture until the new screen's
//     reads are back: the reads it started, not background health checks or
//     writes, and never longer than the cap. The same test keeps the app out
//     of sight at start-up until its first screen is whole.
//
// The pre-fix shape (a route drawn straight from the address, a route that
// was never preloaded) runs through the same assertions where it can, so the
// gate is shown to see the old bug.
//
// jsdom + the shipped TypeScript bundled with esbuild. No model, no server,
// and no real clock: every hold is timed on the gate's own, moved by hand.
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const cache = fileURLToPath(new URL('../node_modules/.cache', import.meta.url));
mkdirSync(cache, { recursive: true });
const scratch = mkdtempSync(join(cache, 'screen-swap-gates-'));
process.on('exit', () => { try { rmSync(scratch, { recursive: true, force: true }); } catch { /* held */ } });
const out = join(scratch, 'harness.mjs');

await esbuild.build({
    entryPoints: [fileURLToPath(new URL('./screen-swap-harness/entry.tsx', import.meta.url))],
    bundle: true, format: 'esm', platform: 'browser', target: 'es2020', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false' },
    outfile: out, logLevel: 'silent',
});

const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true, url: 'http://localhost/a' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Element = dom.window.Element;
globalThis.Node = dom.window.Node;
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
dom.window.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });

await import(pathToFileURL(out).href);
const { React, createRoot, act, MemoryRouter, Shell, storeSaw, RouteChunk, preloadRouteChunk, swap, screenOf, navigate } = globalThis.__harness;
const { swapScreen, trackRead, revealFirstScreen, HOLD_CAP_MS, FIRST_SCREEN_CAP_MS, FIRST_SCREEN_READS_MS, afterReads, AFTER_READS_CAP_MS } = swap;

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const h = React.createElement;
const doc = dom.window.document;
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

// The gate's own clock. Every hold, cap and check below is timed on it and
// moved by hand, so a slow or busy machine cannot turn a pass into a fail or
// a fail into a pass: `performance.now()` and `setTimeout`, all `screenSwap`
// reads, answer from it. React took the real timers when it loaded and keeps
// them, so rendering still runs on its own.
const realSetTimeout = globalThis.setTimeout;
const clock = { now: 1000, timers: [], seq: 0 };
globalThis.setTimeout = (fn, ms = 0, ...args) => {
    const id = ++clock.seq;
    clock.timers.push({ id, at: clock.now + Math.max(0, Number(ms) || 0), fn: () => fn(...args) });
    return id;
};
globalThis.clearTimeout = (id) => { clock.timers = clock.timers.filter((t) => t.id !== id); };
Object.defineProperty(performance, 'now', { value: () => clock.now, configurable: true, writable: true });
/** Let promises and React's rendering run, with no time passing. */
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
/** Move the clock on by `ms`, running each timer that falls due, in order. */
async function advance(ms) {
    const end = clock.now + ms;
    for (;;) {
        await settle();
        clock.timers.sort((a, b) => a.at - b.at || a.id - b.id);
        const next = clock.timers[0];
        if (!next || next.at > end) break;
        clock.timers.shift();
        clock.now = next.at;
        next.fn();
    }
    clock.now = end;
    await settle();
}
/** A real wait, for React alone; nothing timed reads it. */
const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));

/** A stand-in for the browser's view transition: records each update
 *  callback, runs it only when the test says, and reports when it settled. */
let transitions = [];
function installTransitions() {
    transitions = [];
    doc.startViewTransition = (update) => {
        const t = { update, ran: false, settledAt: null, startedAt: null };
        t.run = async () => { t.ran = true; t.startedAt = performance.now(); await update(); t.settledAt = performance.now(); };
        transitions.push(t);
        const p = new Promise(() => {});
        return { ready: p, finished: p, updateCallbackDone: p };
    };
}
function removeTransitions() { delete doc.startViewTransition; }
/** How long the update callback held the old screen, on the gate's clock:
 *  `during` runs inside the hold, then the clock moves on until it ends
 *  (Infinity if it never does). */
async function holdFor(t, during = async () => {}) {
    void t.run();
    await during();
    for (let i = 0; t.settledAt === null && i < 200; i++) await advance(50);
    return t.settledAt === null ? Infinity : t.settledAt - t.startedAt;
}

console.log('\n--- a browser without view transitions ---');
{
    removeTransitions();
    let drawn = 0;
    swapScreen(() => { drawn++; });
    check('the next screen is drawn at once, exactly once', drawn === 1, `drawn ${drawn}`);
}

console.log('\n--- the hold: what it waits for ---');
{
    installTransitions();
    let drawn = 0;
    swapScreen(() => { drawn++; });
    check('the old screen stays until the browser runs the swap', drawn === 0 && transitions.length === 1);

    // A read the new screen starts: held until it is back.
    const read = deferred();
    const t = transitions[0];
    const ms = await holdFor(t, async () => {
        trackRead(read.promise, 'GET', '/api/projects/3/dashboard');
        await advance(200);
        check('the new screen is drawn inside the swap', drawn === 1, `drawn ${drawn}`);
        check('...and is not shown while its read is out', t.settledAt === null);
        read.resolve({});
    });
    check('it is shown soon after its read comes back', ms > 200 && ms < 260, `${ms} ms`);
}
{
    installTransitions();
    swapScreen(() => {});
    const never = deferred();
    let early = null;
    const ms = await holdFor(transitions[0], async () => {
        trackRead(never.promise, 'GET', '/api/atlas');
        await advance(HOLD_CAP_MS - 20);
        early = transitions[0].settledAt;
    });
    never.resolve({});
    check(`a read that never ends holds up to the cap (${HOLD_CAP_MS} ms) and no longer`,
        early === null && ms >= HOLD_CAP_MS && ms < HOLD_CAP_MS + 50, `${ms} ms`);
}
// The other side of the list below: a read whose address only STARTS like a
// background one is a screen's own read, and holds.
for (const url of ['/api/updatesx', '/api/versions-list', '/api/ai/modelsets']) {
    installTransitions();
    swapScreen(() => {});
    const read = deferred();
    const ms = await holdFor(transitions[0], async () => {
        trackRead(read.promise, 'GET', url);
        await advance(200);
        read.resolve({});
    });
    check(`${url} is a screen's own read and holds it`, ms > 200, `${ms} ms`);
}
for (const [label, method, url] of [
    ['a health check that may reach a provider', 'GET', '/api/ai/status'],
    ['a model list asked of a provider', 'GET', '/api/ai/connections/4/models'],
    ['the update check', 'GET', '/api/updates'],
    ['a write', 'POST', '/api/study-time'],
]) {
    installTransitions();
    swapScreen(() => {});
    const never = deferred();
    const ms = await holdFor(transitions[0], async () => { trackRead(never.promise, method, url); });
    never.resolve({});
    check(`${label} does not hold the screen`, ms < 100, `${ms} ms`);
}
{
    installTransitions();
    const main = doc.createElement('main');
    doc.body.appendChild(main);
    swapScreen(() => {});
    const ms = await holdFor(transitions[0], async () => {
        main.innerHTML = '<div aria-busy="true"></div><button aria-busy="true">Saving</button>';
        await advance(250);
        main.querySelector('div').removeAttribute('aria-busy');
    });
    check('a part of the screen marked busy holds it; a busy button does not', ms > 250 && ms < 310, `${ms} ms`);
    main.remove();
}
{
    installTransitions();
    swapScreen(() => {});
    const first = transitions[0];
    const never = deferred();
    const ms = await holdFor(first, async () => {
        trackRead(never.promise, 'GET', '/api/feed');
        await advance(100);
        swapScreen(() => {});
    });
    check('a newer move ends the older hold at once', ms < 150, `${ms} ms`);
    never.resolve({});
    await holdFor(transitions[1]);
}

console.log('\n--- the routes follow the shown location ---');
{
    installTransitions();
    const host = doc.createElement('div');
    doc.body.appendChild(host);
    const root = createRoot(host);
    storeSaw.length = 0;
    await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/a'] }, h(Shell))); });
    check('the first screen is drawn without a swap', /screen A/.test(host.textContent) && transitions.length === 0);

    await act(async () => { navigate('/b'); });
    check('after a click the OLD screen is still the one drawn', /screen A/.test(host.textContent), host.textContent);
    check('...and the store has not been told to leave it', storeSaw.join() === '/a', storeSaw.join());
    await act(async () => { await holdFor(transitions[0]); });
    check('the swap draws the new screen', /screen B/.test(host.textContent), host.textContent);
    check('...and moves the store with it', storeSaw.join() === '/a,/b', storeSaw.join());

    // Two quick moves: the browser skips the older transition for the newer
    // one but still runs its update callback, before the newer one takes its
    // picture of the screen on view. That callback must draw nothing, or the
    // picture held is the next screen (or its blank fallback), not this one.
    await act(async () => { navigate('/c'); });
    await act(async () => { navigate('/a'); });
    await act(async () => { await holdFor(transitions[1]); });
    check('a swap a newer move replaced draws nothing: the screen on view stays for the newer one to hold',
        /screen B/.test(host.textContent) && storeSaw.join() === '/a,/b', `${host.textContent}; ${storeSaw.join()}`);
    await act(async () => { await holdFor(transitions[2]); });
    check('two quick moves end on the newer one', /screen A/.test(host.textContent) && storeSaw.join() === '/a,/b,/a', `${host.textContent}; ${storeSaw.join()}`);

    const before = transitions.length;
    await act(async () => { navigate('/a?tab=2'); });
    check('a change of query on the same screen is not a swap', transitions.length === before && /screen A/.test(host.textContent));

    // A course's tab is a screen; the topic picked inside it is not.
    await act(async () => { navigate('/project/1/tree'); });
    await act(async () => { await holdFor(transitions.at(-1)); });
    check('opening a course tab is a swap', transitions.length === before + 1 && /course tree topic none/.test(host.textContent), host.textContent);
    await act(async () => { navigate('/project/1/tree/41'); });
    check('picking a topic inside it is shown at once, with no swap',
        transitions.length === before + 1 && /course tree topic 41/.test(host.textContent) && storeSaw.at(-1) === '/project/1/tree/41', host.textContent);
    await act(async () => { navigate('/project/1/dashboard/41'); });
    check('another tab of the course is a swap again', transitions.length === before + 2, `${transitions.length - before}`);
    await act(async () => { await holdFor(transitions.at(-1)); });

    // Back to the screen on view before its swap ran: the waiting swap must
    // not hold the page for a screen it no longer draws.
    await act(async () => { navigate('/b'); });
    const pendingSwap = transitions.at(-1);
    await act(async () => { navigate(-1); });
    check('back before the swap keeps the screen that was on view', /course dashboard topic 41/.test(host.textContent), host.textContent);
    const never = deferred();
    let ms = 0;
    await act(async () => { ms = await holdFor(pendingSwap, async () => { trackRead(never.promise, 'GET', '/api/feed'); }); });
    never.resolve({});
    check('...and the swap left waiting ends at once instead of holding to the cap', ms < 100 && /course dashboard topic 41/.test(host.textContent), `${ms} ms, ${host.textContent}`);

    // A page that rewrites its own address as it arrives (a replace on the
    // same screen) is a move within the NEW screen: its hold goes on.
    await act(async () => { navigate('/c'); });
    const arriving = transitions.at(-1);
    const read = deferred();
    let held = 0;
    // The swap draws from the browser's callback here, outside any act().
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    const settling = holdFor(arriving, async () => {
        trackRead(read.promise, 'GET', '/api/projects');
        await advance(30);
        navigate('/c?seen=1', { replace: true });
        await advance(270);
        read.resolve({});
    });
    held = await settling;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    check('a page rewriting its own address on arrival does not cut its hold short', held > 300 && held < 360 && /screen C/.test(host.textContent), `${held} ms, ${host.textContent}`);

    check('a course with no tab named is its dashboard, one screen with it',
        screenOf('/project/3') === screenOf('/project/3/dashboard') && screenOf('/project/3/') === screenOf('/project/3/dashboard/7')
        && screenOf('/project/3/tree') !== screenOf('/project/3/dashboard') && screenOf('/project/4') !== screenOf('/project/3'));
    await act(async () => { root.unmount(); });
    host.remove();
}

console.log('\n--- a screen whose code was fetched in advance ---');
{
    const Screen = () => h('p', null, 'the course');
    const load = () => Promise.resolve({ default: Screen });
    // Every node the route ever put on the page, in order: a blank fallback
    // that was shown for even one commit is in this list.
    const mountRoute = async (name, load) => {
        const host = doc.createElement('div');
        doc.body.appendChild(host);
        const added = [];
        const watch = new dom.window.MutationObserver((records) => {
            for (const r of records) for (const n of r.addedNodes) added.push(n.nodeType === 1 && n.getAttribute('aria-busy') === 'true' ? 'blank' : 'content');
        });
        watch.observe(host, { childList: true, subtree: true });
        const root = createRoot(host);
        await act(async () => { root.render(h(RouteChunk, { name, load })); });
        await act(async () => { await sleep(10); });
        await sleep(0);
        watch.disconnect();
        const seen = { added, text: host.textContent };
        await act(async () => { root.unmount(); });
        host.remove();
        return seen;
    };
    const cold = await mountRoute('never preloaded', load);
    check('the known-bad case: a route not fetched shows a blank page before the screen',
        cold.added[0] === 'blank' && cold.text === 'the course', JSON.stringify(cold));
    await preloadRouteChunk('preloaded', load);
    const warm = await mountRoute('preloaded', load);
    check('a preloaded route never shows the blank page', !warm.added.includes('blank') && warm.text === 'the course', JSON.stringify(warm));
}

console.log('\n--- opening the app ---');
{
    const html = doc.documentElement;
    const appRoot = doc.getElementById('root');
    const state = () => html.getAttribute('data-first-screen');
    /** The start screen index.html draws after #root, as far into its fade as `opacity`. */
    const startScreen = (opacity) => {
        doc.getElementById('start')?.remove();
        const el = doc.createElement('div');
        el.id = 'start';
        el.style.opacity = String(opacity);
        appRoot.after(el);
    };
    // The page's frames, on the gate's clock: a hidden tab draws none.
    let frames = 0, hidden = false;
    dom.window.requestAnimationFrame = (fn) => { if (!hidden) globalThis.setTimeout(() => { frames++; fn(clock.now); }, 16); return 0; };
    appRoot.innerHTML = '';
    startScreen(0.6);
    revealFirstScreen();
    check('the app is out of sight while it starts', state() === 'pending');
    await advance(200);
    check('...and stays so while nothing is drawn yet', state() === 'pending');
    const read = deferred();
    trackRead(read.promise, 'GET', '/api/projects');
    appRoot.innerHTML = '<main><p>Your projects</p></main>';
    await advance(150);
    check('...and while the first screen\'s read is out', state() === 'pending');
    read.resolve({});
    for (let i = 0; i < 100 && state() === 'pending'; i++) await advance(1);
    // An app that is not on view is not drawn, and a fade whose clock starts
    // before the first drawing is over spends its first steps on it: the page
    // jumps in half-shown.
    check('once the first screen is drawn and read, the browser gets to draw it before the fade begins',
        state() === 'painting' && !!doc.getElementById('start') && frames === 0, `${state()} after ${frames} frames`);
    for (let i = 0; i < 100 && state() === 'painting'; i++) await advance(1);
    check('...for a few frames, not longer', frames >= 2 && frames <= 4, `${frames} frames`);
    check('...then the start screen hands over to it instead of being cut',
        state() === 'leaving' && !!doc.getElementById('start'), String(state()));
    check('...leaving from the strength it had reached, not from full',
        html.style.getPropertyValue('--start-from') === '0.6', html.style.getPropertyValue('--start-from'));
    const fadeEnds = (el) => el.dispatchEvent(new dom.window.Event('animationend', { bubbles: true }));
    fadeEnds(appRoot.firstElementChild);
    check('...for as long as the fade takes, whatever animation inside the app ends first', state() === 'leaving' && !!doc.getElementById('start'));
    fadeEnds(appRoot);
    check('...then both are gone, and nothing is left on the page', !html.hasAttribute('data-first-screen')
        && !doc.getElementById('start') && !/start-from|first-screen/.test(html.getAttribute('style') ?? ''), html.getAttribute('style') ?? '');

    // A quick open, over before the drawing began to show: a shorter fade.
    const handover = async (opacity) => {
        startScreen(opacity);
        revealFirstScreen();
        for (let i = 0; i < 100 && (state() === 'pending' || state() === 'painting'); i++) await advance(5);
        const ms = parseFloat(html.style.getPropertyValue('--first-screen-ms')) || 0;
        if (state()) fadeEnds(appRoot);
        return ms;
    };
    const quick = await handover(0), full = await handover(1);
    check('a quick open, where the drawing never showed, hands over faster', quick > 0 && quick < full && full <= 500, `${quick} ms, ${full} ms`);
    // The mark is drawn over the middle of the page: while both can be read,
    // each is in the other's way. So it goes first, and the page waits for it.
    const css = readFileSync(fileURLToPath(new URL('../src/index.css', import.meta.url)), 'utf8');
    const rule = (sel) => css.match(new RegExp(`\\[data-first-screen="leaving"\\] ${sel} \\{\\s*animation: ([^;]+);`))?.[1] ?? '';
    const share = Number(rule('#start').match(/--first-screen-ms\) \* ([\d.]+)/)?.[1]);
    const wait = Number(rule('#root').match(/--start-from\) \* (\d+)ms/)?.[1]);
    check('the page waits for most of the mark\'s fade, and not at all when no mark was on view',
        wait >= full * share * 0.6 && wait <= full * share && wait + full <= 500, `waits ${wait} ms of ${full * share}`);
    html.setAttribute('data-motion', 'reduce');
    const still = await handover(1);
    html.removeAttribute('data-motion');
    check('with motion reduced the screen simply replaces it', still === 0 && !doc.getElementById('start'), `${still} ms`);

    // The welcome (and the sign-in) is drawn before the layout, so there is
    // no `main` yet: a route still downloading there holds the start too.
    appRoot.innerHTML = '<div class="h-full" aria-busy="true" data-code-loading></div>';
    revealFirstScreen();
    await advance(FIRST_SCREEN_READS_MS + 1000);
    check('...and while the welcome\'s code is still loading, outside any main, on a slow connection too', state() === 'pending');
    appRoot.innerHTML = '<div><main><h1>Welcome</h1></main></div>';
    await advance(100);
    check('...then shown once the welcome is drawn', state() === 'leaving');
    hidden = true;
    await advance(2000);
    check('a fade that never reports its end (a hidden tab) is ended all the same', !state());

    revealFirstScreen();
    await advance(3000);
    check('...and one that gets no frame to draw in is shown all the same', !state(), String(state()));
    hidden = false;

    // A read that hangs does not keep a drawn screen from the learner.
    const hung = deferred();
    trackRead(hung.promise, 'GET', '/api/projects');
    revealFirstScreen();
    await advance(FIRST_SCREEN_READS_MS - 40);
    const waited = state() === 'pending';
    await advance(150);
    check(`a drawn screen waits ${FIRST_SCREEN_READS_MS} ms for its reads, then shows without them`, waited && state() !== 'pending');
    hung.resolve({});
    fadeEnds(appRoot);
    appRoot.innerHTML = '<main><p>Your projects</p><div aria-busy="true"><p>Drawing the picture</p></div><div class="h-24" aria-busy="true"></div></main>';
    revealFirstScreen();
    await advance(FIRST_SCREEN_READS_MS + 100);
    check('...and shows without a part that is still at work', state() !== 'pending');
    fadeEnds(appRoot);
    // Its code is here and it draws nothing yet: the header and the rail
    // around it are the way out, so they are not kept from the learner.
    appRoot.innerHTML = '<nav>Projects</nav><main><div class="h-full" aria-busy="true"></div></main>';
    revealFirstScreen();
    await advance(FIRST_SCREEN_READS_MS + 100);
    check('...and without a screen that has loaded and waits for its data', state() !== 'pending');
    fadeEnds(appRoot);

    appRoot.innerHTML = '';
    revealFirstScreen();
    await advance(FIRST_SCREEN_CAP_MS - 20);
    const early = state() === 'pending';
    await advance(40);
    check(`a start that never draws is shown at the cap (${FIRST_SCREEN_CAP_MS} ms), never kept hidden`,
        early && state() !== 'pending');
    fadeEnds(appRoot);

    // After an update the film covers the wait, so it stays until the stream's
    // cards are there. An ordinary start says the feed is being built instead.
    const building = '<div><main><div data-feed-building=""></div></main></div>';
    appRoot.innerHTML = building;
    revealFirstScreen();
    await advance(100);
    check('an ordinary start shows the feed being built', state() !== 'pending', String(state()));
    fadeEnds(appRoot);
    startScreen(1);
    let told = false;
    void revealFirstScreen({ covered: true }).then(() => { told = true; });
    await advance(FIRST_SCREEN_READS_MS + 500);
    check('after an update the film stays while the feed is being built', state() === 'pending' && !told, `${state()}, told ${told}`);
    appRoot.innerHTML = '<div><main><h1>Today</h1></main></div>';
    const steps = new Set();
    for (let i = 0; i < 30 && !told; i++) { await advance(5); steps.add(state()); }
    check('...and is told the page is whole once its cards are there', told);
    // The film's wave shows the page. A second fade under it, or the start
    // screen's mark, would be seen through the wave.
    check('...with the start screen gone and no fade of the page\'s own', !state() && !doc.getElementById('start') && !steps.has('painting') && !steps.has('leaving'), [...steps].join(', '));

    // In the phone app the mark of its start-up screen stands until there is a screen (public/theme-boot.js, index.css)
    // and the phone has drawn it: a phone that draws slowly showed an empty page between the two.
    let queue = [];
    dom.window.requestAnimationFrame = (fn) => queue.push(fn);
    const drawFrame = async () => { const due = queue; queue = []; for (const fn of due) fn(clock.now); await settle(); };
    const marked = () => html.hasAttribute('data-starting');
    const waiting = () => html.hasAttribute('data-first-screen');
    appRoot.innerHTML = '';
    startScreen(0);
    html.setAttribute('data-starting', '');
    revealFirstScreen();
    await advance(FIRST_SCREEN_CAP_MS + 400);
    check('the phone app\'s mark stays past the cap while nothing is drawn', marked() && waiting());
    appRoot.innerHTML = '<main><p aria-busy="true">Your projects</p></main>';
    await advance(40);
    const over = marked() && !waiting();
    await advance(5000);
    check('...and over the first screen, whole or not, until the phone draws, however long that takes', over && marked(), `${over} ${marked()}`);
    await drawFrame();
    await drawFrame();
    const twice = marked();
    for (let i = 0; i < 8 && marked(); i++) await drawFrame();
    check('...then goes, a few frames later, by itself', twice && !marked() && !queue.length, `${twice} ${marked()}`);
    html.setAttribute('data-starting', '');
    appRoot.innerHTML = '<main><p aria-busy="true">Your projects</p></main>';
    revealFirstScreen();
    await advance(200);
    for (let i = 0; i < 8; i++) await drawFrame();
    check('...and no number of frames takes it from a screen still loading', marked() && waiting());
    appRoot.innerHTML = '<main><p>Your projects</p></main>';
    await advance(60);
    for (let i = 0; i < 8; i++) await drawFrame();
    check('...which it leaves once that is whole, in one step, the page\'s own start screen gone with it',
        !marked() && !waiting() && !doc.getElementById('start'));

    // Behind the water of a reload the reads are waited for as well, but not a
    // model that is writing the cards.
    appRoot.innerHTML = building;
    startScreen(1);
    let whole = false;
    void revealFirstScreen({ covered: true, cards: false }).then(() => { whole = true; });
    for (let i = 0; i < 30 && !whole; i++) await advance(5);
    check('after a reload the water does not wait for a feed being built', whole && !state());
}

// What stands before the app's code is here: index.html's own drawing and
// colours, and public/theme-boot.js deciding which.
console.log('\n--- before the app\'s code ---');
{
    const src = (p) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), 'utf8');
    const page = src('index.html');
    const boot = src('public/theme-boot.js');
    /** <html> after theme-boot has run on such a load. */
    const booted = ({ dark = false, still = false, cache = {}, type = 'navigate', opened = false, installed = false, phone = false, noStorage = false } = {}) => {
        const box = new JSDOM(page, { url: 'http://app.test/', runScripts: 'outside-only' });
        const win = box.window;
        win.matchMedia = (q) => ({ matches: /dark/.test(q) ? dark : /reduce/.test(q) ? still : /display-mode: browser/.test(q) ? !installed : false });
        win.performance.getEntriesByType = (t) => (t === 'navigation' ? [{ type }] : []);
        if (phone) win.Capacitor = {};
        for (const [k, v] of Object.entries(cache)) win.localStorage.setItem(k, JSON.stringify(v));
        if (noStorage) Object.defineProperty(win, 'localStorage', { get() { throw new Error('storage is blocked'); } });
        const root = win.document.documentElement;
        if (opened) { win.eval(boot); root.removeAttribute('data-opening'); }
        win.eval(boot);
        return root;
    };
    /** Whether it has this load ease from the empty tab's colour. */
    const eases = (load) => booted(load).hasAttribute('data-opening');
    check('a fresh open eases from the empty tab\'s colour', eases() && eases({ dark: true }));
    check('...a reload, a step back and a tab the app was already open in do not (they would flash)',
        !eases({ type: 'reload' }) && !eases({ type: 'back_forward' }) && !eases({ opened: true }));
    check('...nor does an installed app, whose splash is the page\'s colour', !eases({ installed: true }));
    check('...nor does one with motion reduced, by the system or in the app',
        !eases({ still: true }) && !eases({ cache: { 'terramentor-a11y': { motion: 'reduce' } } }));
    check('...nor does the phone app, which has its own mark in place of the drawing',
        !eases({ phone: true }) && booted({ phone: true }).hasAttribute('data-starting') && !booted().hasAttribute('data-starting')
        && /html\[data-phone-app\] #start \{ display: none; \}/.test(page));
    const motion = (load) => booted(load).getAttribute('data-motion');
    check('...and the system\'s reduced motion holds where the browser blocks storage; a choice in the app wins over it',
        motion({ still: true, noStorage: true }) === 'reduce' && motion({ noStorage: true }) === 'full'
        && motion({ still: true, cache: { 'terramentor-a11y': { motion: 'full' } } }) === 'full');

    // The build puts the stylesheet last in <head>, where it holds back every
    // paint, the drawing's too.
    const { startScreenPlugin } = await import('./vite-plugin-start-screen.mjs');
    const plugin = startScreenPlugin();
    const link = '<link rel="stylesheet" crossorigin href="/assets/index-abc.css">';
    const built = plugin.transformIndexHtml.handler(page.replace('</head>', `<script type="module" crossorigin src="/assets/index-abc.js"></script>${link}</head>`));
    const at = (t) => built.indexOf(t);
    check('the built page draws the start screen before it waits for the stylesheet',
        at('id="start"') > 0 && at(link) > built.indexOf('</div>', at('id="start"')) && at(link) < at('</body>') && built.split(link).length === 2);
    let threw = false;
    try { plugin.transformIndexHtml.handler(`<head>${link}</head><body></body>`); } catch { threw = true; }
    check('...and a page without the start screen stops the build', threw);
    const { loadConfigFromFile } = await import('vite');
    const { config } = await loadConfigFromFile({ command: 'build', mode: 'production' }, fileURLToPath(new URL('../vite.config.ts', import.meta.url)));
    const order = config.plugins.flat(Infinity).map((p) => p?.name);
    check('...moved before the build id is taken from the page',
        order.includes(plugin.name) && order.indexOf(plugin.name) < order.indexOf('terramentor-build-id'), order.join(', '));

    const { window: pageWindow } = new JSDOM(page);
    const body = pageWindow.document;
    const start = body.getElementById('start');
    check('the drawing follows #root, is hidden from a screen reader and has no words',
        body.getElementById('root').nextElementSibling === start && start.getAttribute('aria-hidden') === 'true' && !start.textContent.trim());
    check('...and never takes a click', pageWindow.getComputedStyle(start).pointerEvents === 'none');
}

console.log('\n--- the other screens\' code waits for the first screen\'s answers ---');
{
    // The browser asks one server few things at once: a hundred files asked for first keep Today's card waiting behind them.
    let ran = 0;
    const feed = deferred(), status = deferred(), hung = deferred();
    trackRead(feed.promise, 'GET', '/api/feed');
    afterReads(() => { ran++; });
    await advance(500); check('not while the first screen reads', ran === 0);
    feed.resolve(); await settle(); clock.now += 400; for (const t of clock.timers) t.at = Math.max(t.at, clock.now); await advance(100); trackRead(status.promise, 'GET', '/api/ai/status');
    await advance(1000); check('...nor while the card its answer drew, however slowly, asks for the model\'s status', ran === 0);
    status.resolve(); await advance(300); check('...then once', ran === 1, `${ran} times`);
    trackRead(hung.promise, 'GET', '/api/build');
    afterReads(() => { ran++; }); const stop = afterReads(() => { ran += 10; });
    await advance(AFTER_READS_CAP_MS - 100); check('an answer that never comes holds it', ran === 1); stop();
    await advance(200); check('...no longer than the cap, and one called off never starts', ran === 2, `${ran}`);
    hung.resolve(); await settle();
}

// The harness above wires the pieces the way the app does; these pin that the
// app still does. Each line is one the fix needs, and dropping it leaves the
// pieces working and the bug back.
console.log('\n--- the app is wired to it ---');
{
    const src = (p) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), 'utf8');
    const app = src('src/App.tsx');
    check('App draws its routes from the shown location', /<Routes location=\{shown\}>/.test(app) && /const shown = useShownLocation\(\)/.test(app));
    check('...and the store and the dialog history follow it too', /useRouterStoreSync\(shown\)/.test(app));
    check('...and fetches every screen\'s code in advance', (app.match(/preloadRouteChunk\(/g) || []).length >= 8, `${(app.match(/preloadRouteChunk\(/g) || []).length} calls`);
    check('...after the first screen\'s answers', /afterReads\(preload\)/.test(app) && !/requestIdleCallback\(preload|setTimeout\(preload/.test(app));
    const api = src('src/api.ts');
    check('every request goes through the read counter, with its full address',
        /return trackRead\(sendRequest<T>\(url, options\), options\?\.method, `\$\{BASE\}\$\{url\}`\)/.test(api) && /const BASE = '\/api'/.test(api));
    check('both placeholders of a screen still downloading say so, for the start to wait on',
        /RouteFallback = \(\) => <div [^>]*data-code-loading/.test(app) && /<Suspense fallback=\{pending \?\? <div [^>]*data-code-loading/.test(src('src/components/RouteChunk.tsx')));
    check('the app starts hidden until its first screen is whole, and the film of an update and the water of a reload wait for that',
        /const film = updateMomentShowing\(\);\s*const shown = revealFirstScreen\(\{ covered: film \|\| reloadWaterShowing\(\), cards: film \}\);\s*finishUpdateMoment\(shown\);\s*finishReloadWater\(shown\);/.test(src('src/main.tsx')));
    // The page after an update draws the film before the app's stylesheet is
    // there to say which font its words are in.
    const film = new JSDOM('<!doctype html><html style="font-family: Page Font"><body></body></html>', { url: 'http://app.test/', runScripts: 'outside-only', pretendToBeVisual: true });
    film.window.matchMedia = () => ({ matches: true, addEventListener() { }, removeEventListener() { } });
    film.window.eval(src('public/update-moment.js'));
    film.window.terramentorMoment.start({ version: '2.0.0', from: '1.0.0', before: null, title: 'Installing', line: 'Your progress is safe.', simple: true });
    const next = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://app.test/', runScripts: 'outside-only', pretendToBeVisual: true });
    next.window.matchMedia = film.window.matchMedia;
    for (const [k, v] of Object.entries(film.window.sessionStorage)) next.window.sessionStorage.setItem(k, v);
    next.window.eval(src('public/update-moment.js'));
    const box = next.window.document.querySelector('[data-update-moment]');
    check('the film goes on in the font of the page it began on', /Page Font/.test(box?.style.fontFamily ?? ''), box ? box.style.fontFamily : 'no film');
    film.window.close(); next.window.close();
    check('the feed being built carries the mark the film waits on', /data-feed-building/.test(src('src/components/feed/BuildingFeed.tsx')));
    const css = src('src/index.css');
    const rule = css.match(/html\[data-first-screen="pending"\] #root \{([^}]*)\}/);
    check('...hidden by opacity alone, so a field can still take focus and a click still lands',
        !!rule && /opacity:\s*0;/.test(rule[1]) && !/visibility|pointer-events|display/.test(rule[1]), rule?.[1] ?? 'no rule');
    // Under the phone app's mark the screen is drawn from the start, behind a cover the browser does not take for solid:
    // what a solid one hides is not drawn until it goes.
    const part = (selector) => css.split(`\n${selector} {`)[1]?.split('}')[0] ?? '';
    const cover = part('html[data-starting]::before');
    const layer = (text) => Number(text.match(/z-index: (\d+)/)?.[1]);
    const guard = Number(src('public/boot-guard.js').match(/zIndex = '(\d+)'/)?.[1]);
    check('the phone app\'s first screen is drawn while its mark stands, under a cover of the page\'s colour',
        css.indexOf('\nhtml[data-starting] #root {') > rule.index && /opacity: 1;/.test(part('html[data-starting] #root'))
        && /inset: 0;/.test(cover) && /background-color: inherit;/.test(cover) && /opacity: 0\.99\d*;/.test(cover) && /pointer-events: none;/.test(cover), cover || 'no cover');
    check('...the mark over the cover, and the reload panel of a page that never starts over both',
        layer(cover) > 9999 && layer(cover) < layer(part('html[data-starting]::after')) && layer(part('html[data-starting]::after')) < guard, `${layer(cover)} ${layer(part('html[data-starting]::after'))} ${guard}`);
    check('...then painted too faint to see, and kept so until its fade begins',
        /\[data-first-screen="painting"\] #root \{\s*opacity:\s*0\.01;/.test(css)
        && /\[data-first-screen="leaving"\] #root \{\s*animation: [^;]* backwards;/.test(css)
        && /@keyframes first-screen-in \{\s*from \{ opacity: 0\.01; \}/.test(css));
    check('a first open keeps the tab\'s colour for a moment, so a slow first drawing does not skip into the ease',
        /html\[data-opening\] \{[^}]*animation: page-in [\d.]+s \.[1-9]\d*s [\w-]+ backwards;/.test(src('index.html')));
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
