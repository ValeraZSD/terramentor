// tools/phone-nav-gates.mjs — the phone's bottom bar: the app's places where the
// thumb is, on a phone only, out of the way of typing, and never over the page.
//
// Run:  node tools/phone-nav-gates.mjs                  (the working tree)
//       node tools/phone-nav-gates.mjs --base origin/main (that ref: no bar, the cases fail)
//
// WHY. A phone narrower than 640px kept the places (Today, Courses, Atlas,
// Settings) in a scrolling strip in the top bar, a reach away from the thumb and
// partly off screen. Phone apps put them in one bar at the bottom (Material's
// navigation bar for compact windows, iOS's tab bar), each with its word. What can
// go wrong with such a bar, and what this suite holds:
//   - the wrong place lit, or none (a course is under Courses);
//   - an icon with no name (a screen reader hears "button");
//   - the bar left standing over the on-screen keyboard while a field is typed in;
//   - the bar laid over the page (`fixed`), hiding the page's last row;
//   - the task dock, which floats at the bottom edge, drawn over the bar;
//   - the bar shown on a wider window, or during an exam, or the course's own
//     row of views drawn twice on a phone.
//
// The REAL PhoneNavBar.tsx and store are bundled into jsdom; Layout, Workspace
// and TaskDock are read as text for how they mount it.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const baseAt = process.argv.indexOf('--base');
const BASE = baseAt > 0 ? process.argv[baseAt + 1] : null;

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);
const read = (rel) => {
    if (!BASE) { try { return readFileSync(join(root, rel), 'utf8'); } catch { return ''; } }
    try { return execFileSync('git', ['show', `${BASE}:${rel}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch { return ''; }
};

const barSource = read('src/components/PhoneNavBar.tsx');
const layout = read('src/components/Layout.tsx');
const workspace = read('src/components/Workspace.tsx');
const dock = read('src/components/TaskDock.tsx');
const phoneHook = read('src/hooks/usePhoneNav.ts');
const general = read('src/components/settings/GeneralSettings.tsx');
const schema = read('server/settingsSchema.js');
const settingKeys = read('src/settingKeys.ts');
const store = read('src/store.ts');

section('How it is mounted');
check('the phone edge is one query, the same as Tailwind sm (a phone on its side keeps the top bar)',
    /PHONE_NAV_QUERY\s*=\s*'not all and \(min-width: 640px\)'/.test(phoneHook));
check('Layout draws the bar on a phone only, and not during an exam',
    /\{phoneNav && !examFocus && <PhoneNavBar \/>\}/.test(layout));
check('the phone header keeps the update\'s watcher without its button (progress, spoken note, after-update note)',
    /<UpdateControl noButton \/>/.test(layout) && /noButton\)/.test(read('src/components/update/UpdateControl.tsx')));
check('the top bar keeps its tabs off a phone only (no places twice)',
    layout.split('shownTabs.map').length === 2 && layout.indexOf(') : (<>') > layout.indexOf('{phoneNav ? (')
    && layout.indexOf('shownTabs.map') > layout.indexOf(') : (<>'));
{
    // The full-screen map lies over everything around the page: the header, the
    // notices under it, and on a phone the task row and the places (each
    // checked where it is drawn).
    const atlas = read('src/components/AtlasView.tsx');
    check('the atlas says when its map covers the page, only with a map drawn, and takes it back on leaving',
        /mapCovers = fullscreen && !!data\?\.available;/.test(atlas)
        && /setState\(\{ mapFullscreen: mapCovers \}\);\s*return \(\) => useStore\.setState\(\{ mapFullscreen: false \}\);\s*\}, \[mapCovers\]\)/.test(atlas));
    const notices = /<div className="contents" data-page-notices="" inert=\{mapFullscreen\}>([\s\S]*?)<\/div>/.exec(layout)?.[1] ?? '';
    check('the header and every notice under it take no Tab press then',
        /<header ref=\{headerRef\} inert=\{mapFullscreen\}/.test(layout)
        && ['ExposedBanner', 'UpdateNotice', 'AppPlacementNotice', 'HomeScreenTip'].every(n => notices.includes(`<${n} />`)), notices.trim().slice(0, 120));
}
check('the bar is in the page flow, never laid over it',
    barSource !== '' && !/\bfixed\b/.test(barSource.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')));
check('the page under the bar leaves the bottom safe area to the bar (main pads it only off a phone)',
    /phoneNav && !examFocus \? '' : 'safe-pb-0'/.test(layout));
check('on a phone the task bar is a row of the page between main and the places, not laid over either',
    /<\/main>[\s\S]*?<TaskDock \/>[\s\S]*?<PhoneNavBar \/>/.test(layout) && layout.split('<TaskDock />').length === 2
    && /className=\{phone\s[\s\S]*?cx\('relative shrink-0 [^']*', expanded && 'z-\[42\]'\)/.test(dock));
// A topic opened on a phone lies over the page and ends above the task row
// and the places, so both stay in reach. It is stacked over them at rest, so a
// dialog opened inside it covers them, and under the task row's open list.
check('...and an open topic ends above the task row and the places, and keeps the bottom safe area only when neither stands there',
    /fixed inset-0 z-\[41\] safe-p-0[\s\S]*?bottom: 'calc\(var\(--phone-nav-h, 0px\) \+ var\(--phone-task-h, 0px\)\)', paddingBottom: 'max\(0px, var\(--safe-bottom\) - var\(--phone-nav-h, 0px\) - var\(--phone-task-h, 0px\)\)'/.test(workspace));
{
    const panel = read('src/components/DetailPanel.tsx');
    check('...its header on a phone has the back arrow first, and no second way out nor a second assistant button',
        /ref=\{headerRow\}[^>]*>\s*\{phoneNav && \(\s*<IconButton data-close="back"[^\n]*label=\{t\("Go back"\)\}/.test(panel)
        && /\{phoneNav \? null : isMobile && \(closeFitsAsX/.test(panel)
        && /!editingTitle && !phoneNav && \(\s*<IconButton\s+size="sm"\s+data-assistant=""/.test(panel));
}
check('a bottom sheet menu stands on the bar and on the task row above it (Popover counts both)',
    /max\(var\(--safe-bottom\), (?:calc\()?var\(--phone-nav-h, 0px\) \+ var\(--phone-task-h, 0px\)\)?\)/.test(read('src/components/ui/Popover.tsx')));
check('a course on a phone has one row of views (the wide bar hides)',
    /examFocus \|\| phoneNav \?/.test(workspace) && /phoneNav && !examFocus && \(/.test(workspace));

if (!barSource) {
    section('PhoneNavBar.tsx is missing: nothing to mount');
    check('src/components/PhoneNavBar.tsx exists', false);
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(1);
}

const baseFiles = {
    name: 'base-files',
    setup(build) {
        if (!BASE) return;
        build.onLoad({ filter: /[\\/]src[\\/]components[\\/]PhoneNavBar\.tsx$/ }, () => ({ contents: barSource, loader: 'tsx' }));
    },
};
const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import { useStore } from './src/store';
            import PhoneNavBar from './src/components/PhoneNavBar';
            import { useTalk } from './src/components/talk/talk';
            ${BASE ? 'const TalkEdgeOverPage = () => null;' : "import { TalkEdgeOverPage } from './src/components/talk/TalkWay';"}
            ${BASE ? 'const PhoneSearch = () => null;' : "import PhoneSearch from './src/components/PhoneSearch';"}
            import { touchBottomKeep } from './src/components/ui/Popover';
            import { createElement, act } from 'react'; import { createRoot } from 'react-dom/client'; import { MemoryRouter } from 'react-router-dom';
            const mount = (el, search) => { const r = createRoot(el); act(() => r.render(search ? createElement(MemoryRouter, null, createElement(PhoneSearch)) : createElement(PhoneNavBar))); return r; };
            const mountEdge = (el) => { act(() => createRoot(el).render(createElement(TalkEdgeOverPage))); };
            window.__gate = { useStore, useTalk, mount, mountEdge, act, touchBottomKeep };`,
        resolveDir: root, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.css': 'empty', '.svg': 'dataurl' },
    plugins: [baseFiles],
})).outputFiles[0].text;

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };

/** A phone: no hover, so typing hides the bar. `hover` true is a tablet with a mouse.
 *  `keyboard` gives the window a visualViewport whose height says whether the
 *  on-screen keyboard is up (null: no visualViewport, a focused field is typing). */
function page({ view = 'today', hover = false, updateStatus = null, keyboard = null, wordsFit = true, packedFits = false, iconsOnly = false, search = false, pointer = false } = {}) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><input id="field"><button id="plain">x</button><div id="root"></div></body></html>',
        { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.matchMedia = (q) => ({ matches: /hover: hover/.test(q) ? hover : /pointer: fine/.test(q) ? pointer : /min-width: 640px/.test(q), addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    // jsdom lays nothing out: the bar is 64px tall here.
    Object.defineProperty(w.HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return this.matches?.('[data-phone-nav]') ? 64 : 0; } });
    // A word wider than its cell (`wordsFit` false): the largest text size.
    if (!wordsFit) {
        Object.defineProperty(w.HTMLElement.prototype, 'scrollWidth', { configurable: true, get() { return this.hasAttribute?.('data-word') ? (packedFits && this.children.length ? 40 : 100) : 0; } });
        Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return this.hasAttribute?.('data-word') ? 50 : 0; } });
    }
    let vv = null;
    if (keyboard !== null) {
        vv = new w.EventTarget();
        vv.scale = 1; vv.offsetLeft = 0; vv.offsetTop = 0; vv.width = w.innerWidth;
        vv.height = keyboard ? w.innerHeight - 300 : w.innerHeight;
        w.visualViewport = vv;
    }
    w.HTMLCanvasElement.prototype.getContext = () => null;
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.fetch = () => new Promise(() => { });
    // The bar's own settle after a focus moves is a timer; React's note about it
    // is noise here (each case reads the DOM after the timer has run).
    w.console.error = (...a) => { if (!/not wrapped in act/.test(String(a[0]))) console.error(...a); };
    w.eval(bundle);
    const { useStore, mount, act } = w.__gate;
    const went = [];
    useStore.setState({ view, updateStatus, phoneNavIconsOnly: iconsOnly, _navigate: (to) => went.push(to) });
    const el = w.document.getElementById('root');
    act(() => { mount(el, search); });
    const nav = () => w.document.querySelector('[data-phone-nav]');
    const places = () => [...(nav()?.querySelectorAll('button[data-place]') ?? [])];
    const assistant = () => nav()?.querySelector('button[data-place="assistant"]');
    const navH = () => w.document.documentElement.style.getPropertyValue('--phone-nav-h');
    const setKeyboard = (up) => { vv.height = up ? w.innerHeight - 300 : w.innerHeight; vv.dispatchEvent(new w.Event('resize')); };
    return { w, act, useStore, useTalk: w.__gate.useTalk, went, nav, places, assistant, navH, setKeyboard, touchBottomKeep: w.__gate.touchBottomKeep };
}

section('The places');
{
    const p = page();
    const names = p.places().map(b => b.getAttribute('data-place'));
    check('four places and then the assistant: today, projects, atlas, settings, assistant', names.join(',') === 'today,projects,atlas,settings,assistant', names.join(','));
    check('the bar is a named navigation landmark', p.nav()?.tagName === 'NAV' && !!p.nav()?.getAttribute('aria-label'));
    check('every place says its name in words (not an icon alone)',
        p.places().every(b => (b.textContent ?? '').trim().length > 1), p.places().map(b => b.textContent).join('|'));
    // The unseen copy that measures the words: a word that does not fit spills
    // out of it, and unclipped that spill made the page scroll sideways at the
    // largest text size (the bar is outside main's clip).
    const ghost = p.nav()?.querySelector(':scope > [aria-hidden="true"].invisible');
    check('the unseen copy that measures the words clips its spill (no sideways page scroll)',
        !!ghost && /\boverflow-hidden\b/.test(ghost.className)
        && /ref=\{rowGhostRef\}[^>]*className="[^"]*\boverflow-hidden\b/.test(workspace), ghost?.className ?? 'no ghost');
    check('Today is lit on Today, and only it', p.places().filter(b => b.getAttribute('aria-current') === 'page').map(b => b.dataset.place).join() === 'today');
    await p.act(async () => { p.places()[2].click(); await settle(); });
    check('a place is reached by the store\'s setView (the address changes)', p.went.length === 1 && /atlas/.test(String(p.went[0])), JSON.stringify(p.went));
}
{
    const p = page({ view: 'workspace' });
    const lit = p.places().filter(b => b.hasAttribute('aria-current'));
    check('the courses place says Courses, the word the page and its top-bar tab use',
        (p.places().find(b => b.dataset.place === 'projects')?.textContent ?? '').trim() === 'Courses',
        p.places().map(b => b.textContent).join('|'));
    check('inside a course, Courses is lit, as the place it belongs to (aria-current "true", not "page")',
        lit.length === 1 && lit[0].dataset.place === 'projects' && lit[0].getAttribute('aria-current') === 'true',
        lit.map(b => `${b.dataset.place}=${b.getAttribute('aria-current')}`).join());
}
{
    const p = page({ view: 'review' });
    check('a page that is none of the four lights none', p.places().every(b => !b.hasAttribute('aria-current')));
}
{
    const p = page({ wordsFit: false });
    const named = p.places().map(b => [...b.querySelectorAll('span')].find(s => s.textContent?.trim() && !s.querySelector('span')));
    check('a word that does not fit its cell: every place drops to its icon, its name kept for a screen reader',
        named.length === 5 && named.every(s => s?.className === 'sr-only'), named.map(s => `${s?.textContent}:${s?.className.slice(0, 20)}`).join('|'));
    const marks = p.places().map(b => b.querySelector('[data-place-mark]')?.className ?? '');
    check('...and the current place\'s mark is a full circle (equal sides, never the pill squeezed)',
        marks.every(c => /\baspect-square\b/.test(c) && /\bmax-w-11\b/.test(c) && /\brounded-full\b/.test(c) && /\bshrink-0\b/.test(c) && !/max-w-full/.test(c)), marks[0]);
}

{
    const p = page({ wordsFit: false, packedFits: true });
    check('one word too long for a fifth of the bar: cells as wide as their words, every name still shown',
        p.nav().dataset.cells === 'packed' && p.places().every(b => b.lastElementChild?.className !== 'sr-only' && /\bflex-auto\b/.test(b.className)),
        `${p.nav().dataset.cells} ${p.places()[0].className}`);
}

section('The search in the top bar');
check('on the places it is the field, one level down (a course, a section of Settings) its icon',
    /\{phoneField \? <PhoneSearch \/> : <SearchBar iconOnly bare \/>\}/.test(layout)
    && /const phoneField = isGlobalView \|\| \(view === 'settings' && !settingsSection\);/.test(layout));
for (const wordsFit of [true, false]) {
    const p = page({ search: true, wordsFit, pointer: true });
    const b = p.w.document.querySelector('[data-phone-search] button');
    const words = b?.querySelector('span');
    check(wordsFit ? 'its words show in a button as wide as its place, with no keycap'
        : 'words that do not fit are never cut: the icon alone, still named',
    b?.getAttribute('aria-label') === 'Search…' && !b.querySelector('kbd')
        && (wordsFit ? /\bw-full\b/.test(b.className) && !/\bhidden\b/.test(words.className) : words?.className === 'hidden'),
    `${b?.getAttribute('aria-label')} ${b?.className} / ${words?.className}`);
    await p.act(async () => { b?.click(); await settle(); });
    check('...and a press opens the search', !!p.w.document.querySelector('[role="dialog"] input'));
}

section('The assistant');
{
    const p = page({ view: 'projects' });
    const a = () => p.assistant();
    check('says it opens a dialog, and is never the current place',
        a()?.getAttribute('aria-haspopup') === 'dialog' && a()?.getAttribute('aria-expanded') === 'false' && !a()?.hasAttribute('aria-current'));
    await p.act(async () => { a().click(); await settle(); });
    check('a press opens it over the page, which stays where it was', p.useStore.getState().assistantOpen === true && p.went.length === 0, JSON.stringify(p.went));
    check('...and the button says so', a()?.getAttribute('aria-expanded') === 'true');
    // Its composer in focus must not take the bar away: the button that opened
    // it would be gone, and closing would drop the focus on the page's top.
    const opener = a();
    const overlay = p.w.document.createElement('div');
    overlay.setAttribute('data-assistant-overlay', '');
    overlay.innerHTML = '<textarea id="composer"></textarea>';
    p.w.document.body.append(overlay);
    await p.act(async () => { p.w.document.getElementById('composer').focus(); await settle(); });
    check('typing in it keeps the button that opened it mounted', opener.isConnected && a() === opener);
    check('AssistantDrawer.tsx marks its overlay for that', /ref=\{overlayRef\} data-assistant-overlay=""/.test(read('src/components/AssistantDrawer.tsx')));
}

section('A talk going on with the assistant closed');
{
    const p = page();
    const a = () => p.assistant();
    const orb = () => p.nav().querySelector('[data-talk-orb="way"]');
    const word = () => a().querySelector('[data-talk-word] > span')?.textContent;
    const set = (s) => p.act(async () => { p.useTalk.setState(s); await settle(); });
    const classes = p.places().map(b => b.className).join('|');
    check('no talk: the assistant\'s own icon, and nothing over the bar', !orb() && !p.nav().querySelector('[data-talk-edge]'));
    const states = [
        [{ phase: 'starting' }, 'Connecting', /Starting\. Open/], [{ phase: 'live' }, 'Listening', /Listening/], [{ speaking: true }, 'Answering', /The tutor is speaking/],
        [{ speaking: false, thinking: true }, 'Thinking', /Thinking\. Open/], [{ looking: 'leaf' }, 'Searching', /Looking in your files\. Open/],
        [{ thinking: false, looking: null, mic: false }, 'Mic off', /Your microphone is off/], [{ linkUp: false }, 'Connecting', /Reconnecting\. Open/],
        [{ linkUp: true, mic: true, phase: 'paused' }, 'Paused', /Paused/],
    ];
    const wrong = [];
    for (const [s, says, name] of states) {
        await set(s);
        if (!orb() || word() !== says || !name.test(a().getAttribute('aria-label') ?? '') || !/^Assistant, .*Open the talk$/.test(a().getAttribute('aria-label'))) wrong.push(`${word()} / ${a().getAttribute('aria-label')}`);
    }
    check('each state has its word under the orb, and its sentence in the button\'s name', wrong.length === 0, wrong.join(' | '));
    check('...and no cell of the bar changes for it', p.places().map(b => b.className).join('|') === classes && a().querySelector('[data-place-mark] + span > .invisible')?.textContent === 'Assistant');
    await p.act(async () => { a().click(); await settle(); });
    check('a press leads back to the talk and never ends it', p.useStore.getState().assistantOpen === true && p.useTalk.getState().phase === 'paused');
    check('...where the bar shows no second picture of it', !orb());
}
{
    const p = page({ iconsOnly: true });
    await p.act(async () => { p.useTalk.setState({ phase: 'live' }); await settle(); });
    check('icons only: the orb alone, its state in the button\'s name', !!p.nav().querySelector('[data-talk-orb="way"]') && !p.nav().querySelector('[data-talk-word]') && /Listening/.test(p.assistant().getAttribute('aria-label')));
}

section('The wave over an open topic, which lies over the bar\'s own');
{
    const p = page();
    // jsdom lays nothing out: the bar's top is at 780, the topic ends there or above a task row of 52.
    let taskRow = 0, strokes = 0;
    const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
    p.w.HTMLElement.prototype.getBoundingClientRect = function () {
        if (!this.isConnected) return box(0, 0, 0, 0);
        if (this.matches('[data-phone-nav]')) return box(0, 780, 390, 64);
        if (this.matches('[data-talk-orb]')) return box(330, 783, 36, 36);
        return this.matches('[data-over] canvas') ? box(0, 761 - taskRow, 390, 20) : box(0, 0, 0, 0);
    };
    Object.defineProperty(p.w.HTMLCanvasElement.prototype, 'clientWidth', { configurable: true, get() { return this.closest('[data-over]') ? 390 : 0; } });
    Object.defineProperty(p.w.HTMLCanvasElement.prototype, 'clientHeight', { configurable: true, get() { return 20; } });
    const pen = new Proxy({}, { get: (_t, k) => k === 'stroke' ? () => { strokes++; } : k === 'getTransform' ? () => ({ a: 1 }) : () => ({ addColorStop() { } }), set: () => true });
    p.w.HTMLCanvasElement.prototype.getContext = () => pen;
    const over = p.w.document.createElement('div');
    over.setAttribute('data-over', '');
    p.w.document.body.append(over);
    p.w.__gate.mountEdge(over);
    const drawn = async () => {
        await p.act(async () => { p.useTalk.setState({ speaking: !p.useTalk.getState().speaking }); await new Promise(r => setTimeout(r, 120)); });
        strokes = 0;
        await p.act(async () => { await new Promise(r => setTimeout(r, 120)); p.useTalk.setState({ speaking: !p.useTalk.getState().speaking }); await new Promise(r => setTimeout(r, 120)); });
        return strokes;
    };
    check('no talk: no canvas over the topic', !over.querySelector('canvas'));
    await p.act(async () => { p.useTalk.setState({ phase: 'live' }); await settle(); });
    check('a talk with the assistant closed: it is drawn there', !!over.querySelector('canvas') && await drawn() > 0, strokes);
    await p.act(async () => { p.w.document.getElementById('field').focus(); await settle(); });
    check('...not while the keyboard has the bar\'s place', p.nav() === null && await drawn() === 0, strokes);
    await p.act(async () => { p.w.document.getElementById('plain').focus(); await settle(); await new Promise(r => setTimeout(r, 5)); await settle(); });
    check('...and again on the bar that comes back after it', p.nav() !== null && await drawn() > 0, strokes);
    taskRow = 52;
    check('with a task row between them the bar\'s own wave is in sight, and no second one is drawn', await drawn() === 0, strokes);
}

section('Names or icons alone (Settings → General)');
{
    const p = page();
    const marks = p.places().map(b => b.querySelector('[data-place-mark]')?.className ?? '');
    check('by default each name sits under its icon, the mark a pill', marks.every(c => /\bh-8\b/.test(c) && /\bw-14\b/.test(c)), marks[0]);
    const words = [...p.nav().querySelectorAll('.grid [data-word]'), ...p.places().map(b => b.lastElementChild)];
    check('a name never breaks onto a second line (a two-word name, "Hôm nay", must fit whole or go)',
        words.length === 10 && words.every(s => /\bwhitespace-nowrap\b/.test(s?.className ?? '')), words.map(s => s?.className.slice(-40)).join('|'));
    check('...and the same in a course\'s row of views, its Plan included',
        (workspace.match(/leading-tight whitespace-nowrap/g) ?? []).length >= 4, `${(workspace.match(/leading-tight whitespace-nowrap/g) ?? []).length} of 4`);
    const tall = p.places()[0].className;
    p.act(() => { p.useStore.setState({ phoneNavIconsOnly: true }); });
    const named = p.places().map(b => b.lastElementChild);
    check('icons only, chosen: every name goes to a screen reader at once, though all of them fit',
        named.every(s => s?.className === 'sr-only' && (s.textContent ?? '').trim().length > 1), named.map(s => s?.className).join('|'));
    const circles = p.places().map(b => b.querySelector('[data-place-mark]')?.className ?? '');
    check('...the mark a full circle', circles.every(c => /\baspect-square\b/.test(c) && /\bmax-w-11\b/.test(c) && !/max-w-full/.test(c)), circles[0]);
    check('...in a shorter bar (min-h-14, not min-h-16)', /\bmin-h-16\b/.test(tall) && /\bmin-h-14\b/.test(p.places()[0].className) && !/\bmin-h-16\b/.test(p.places()[0].className), p.places()[0].className);
}
{
    const p = page({ iconsOnly: true });
    check('a library that chose icons opens with them', p.places().every(b => b.lastElementChild?.className === 'sr-only'));
}
check('the choice is a setting row in General, on a phone only, written through the store',
    /phoneNav && \(\s*<SettingRow[\s\S]{0,400}setPhoneNavIconsOnly\(!on\)/.test(general), 'GeneralSettings.tsx');
check('...remembered on the device for the first paint (no names drawn, then dropped, on each start)',
    /phoneNavIconsOnly: readThemeCache\(\)\.phoneNavIconsOnly === true/.test(store)
    && /setPhoneNavIconsOnly[\s\S]{0,300}patchThemeCache\(\{ phoneNavIconsOnly: value \}\)/.test(store)
    && /patchThemeCache\(\{ phoneNavIconsOnly \}\)/.test(store), 'store.ts');
check('...a device setting the server accepts (this phone, not every copy of the library)',
    /phone_nav_icons_only: client\('ui', bool\)/.test(schema) && /device: \[[\s\S]*'phone_nav_icons_only'/.test(schema) && /'phone_nav_icons_only'/.test(settingKeys));

section('A course row\'s shorter names');
{
    const source = read('src/i18n/rowNames.ts');
    const { rowName } = source
        ? await import(`data:text/javascript;base64,${Buffer.from(esbuild.transformSync(source, { loader: 'ts', format: 'esm' }).code).toString('base64')}`)
        : { rowName: (_l, _k, full) => ({ word: full, full: null, contained: false }) };
    const KEYS = ['Study', 'Dashboard', 'Outline', 'Vault', 'Plan'];
    const rowIn = (code) => {
        const names = JSON.parse(read(`src/locales/${code}.json`));
        return KEYS.map(k => ({ ...rowName(code, k, names[k]), name: names[k] }));
    };
    // Languages whose full names leave a 390px phone's row as bare icons, and the
    // names that did not fit there: one of them back in full empties the row again.
    const SHORTENED = { fr: 'Dashboard', ar: 'Dashboard', he: 'Vault', id: 'Vault,Plan', ja: 'Dashboard,Outline', ro: 'Dashboard', sv: 'Dashboard', vi: 'Dashboard,Vault,Plan' };
    const there = (code) => !BASE || read(`src/locales/${code}.json`) !== '';   // a language newer than `--base` has no row there
    for (const code of Object.keys(SHORTENED).filter(there)) {
        const row = rowIn(code);
        const cut = row.filter(n => n.word !== n.name);
        check(`${code}: a name too long for the row has a shorter one, and the full one stays for a screen reader`,
            KEYS.filter((_, i) => row[i].word !== row[i].name).join(',') === SHORTENED[code] && cut.every(n => [...n.word].length < [...n.name].length && n.full === n.name), row.map(n => n.word).join(' | '));
        check(`${code}: five different names in the row`, new Set(row.map(n => n.word)).size === KEYS.length, row.map(n => n.word).join(' | '));
    }
    const others = readdirSync(join(root, 'src/locales')).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(c => !SHORTENED[c] && there(c));
    const changed = others.filter(c => !rowIn(c).every(n => n.word === n.name && n.full === null));
    check('every other language keeps its full names', others.length >= 15 && changed.length === 0, `${others.length} languages, changed: ${changed.join(',')}`);
    check('a word the full name already says is not read twice ("Kế hoạch" in "Lập kế hoạch"); another word is read with it',
        rowName('vi', 'Plan', 'Lập kế hoạch').contained === true && rowName('fr', 'Dashboard', 'Tableau de bord').contained === false
        && /aria-hidden=\{name\.contained \|\| undefined\}>\{name\.word\}/.test(workspace) && /name\.contained \? name\.full : `, \$\{name\.full\}`/.test(workspace));
    check('...a word that is only part of a longer one is read too ("Rencana" in "Rencanakan")',
        rowName('id', 'Plan', 'Rencanakan').contained === false);
    check('the row draws those names, Plan included, and says the full one to a screen reader in both its forms',
        /<PhoneRowName name=\{rowNames\[i\]\}/.test(workspace) && /<PhoneRowName name=\{planName\}/.test(workspace)
        && /if \(!shown\) return <span className="sr-only">\{name\.full \?\? name\.word\}/.test(workspace)
        && /\{name\.full && <span className="sr-only">/.test(workspace));
    check('the row measures the names it draws, and the wide row keeps the full ones',
        /data-word=""[^>]*>\{rowNames\[i\]\.word\}/.test(workspace) && /useWordsFit\(rowGhostRef, `\$\{rowNames\.map/.test(workspace)
        && /'sr-only sm:not-sr-only'\}>\{tab\.label\}/.test(workspace));
}

section('Out of the way of typing');
{
    const p = page();
    check('the bar publishes its height for what floats at the bottom (64px)', p.navH() === '64px', `--phone-nav-h=${p.navH()}`);
    await p.act(async () => { p.w.document.getElementById('field').focus(); await settle(); });
    check('a text field in focus on a touch screen hides the bar (the keyboard is up)', p.nav() === null);
    check('...and gives its height back (0px), so the dock drops to the edge', p.navH() === '0px', p.navH());
    await p.act(async () => { p.w.document.getElementById('plain').focus(); await settle(); await new Promise(r => setTimeout(r, 5)); await settle(); });
    check('focus on a button brings it back', p.nav() !== null);
    const before = { view: p.useStore.getState().view, selectedNodeId: p.useStore.getState().selectedNodeId };
    await p.act(async () => { p.useStore.setState({ view: 'workspace', selectedNodeId: 9 }); await settle(); });
    check('under an open topic it stays, and keeps its room', p.nav() !== null && p.navH() === '64px', p.navH());
    await p.act(async () => { p.useStore.setState(before); await settle(); });
    await p.act(async () => { p.useStore.setState({ mapFullscreen: true }); await settle(); });
    check('under the full-screen map it takes no Tab press', p.nav()?.hasAttribute('inert') === true);
    await p.act(async () => { p.useStore.setState({ mapFullscreen: false }); await settle(); });
    check('...and does again after', p.nav()?.hasAttribute('inert') === false);
}
{
    const p = page({ keyboard: false });
    await p.act(async () => { p.w.document.getElementById('field').focus(); await settle(); });
    check('a field in focus with the keyboard down keeps the bar (a hardware keyboard, or Back closed it)', p.nav() !== null);
    await p.act(async () => { p.setKeyboard(true); await settle(); });
    check('the keyboard coming up hides it', p.nav() === null && p.navH() === '0px', p.navH());
    await p.act(async () => { p.setKeyboard(false); await settle(); });
    check('Android Back (keyboard down, the field still focused) brings it back', p.nav() !== null && p.navH() === '64px', p.navH());
}
{
    // A split screen made shorter at the same width: the window, not a keyboard.
    const p = page({ keyboard: false });
    // Typed in once at full height, then left the field.
    await p.act(async () => { p.w.document.getElementById('field').focus(); await settle(); });
    await p.act(async () => { p.w.document.getElementById('plain').focus(); await settle(); await new Promise(r => setTimeout(r, 5)); await settle(); });
    await p.act(async () => {
        Object.defineProperty(p.w, 'innerHeight', { configurable: true, value: 400 });
        p.setKeyboard(false);
        p.w.dispatchEvent(new p.w.Event('resize'));
        await settle();
    });
    await p.act(async () => { p.w.document.getElementById('field').focus(); await settle(); });
    check('a window made shorter (split screen) is not read as a keyboard: a field in focus keeps the bar', p.nav() !== null);
}
{
    // A browser that shrinks the window itself for the keyboard: typing in the
    // assistant first must not make that height the one "with no keyboard".
    const p = page({ keyboard: false });
    const full = p.w.innerHeight;
    const overlay = p.w.document.createElement('div');
    overlay.setAttribute('data-assistant-overlay', '');
    overlay.innerHTML = '<textarea id="composer"></textarea>';
    p.w.document.body.append(overlay);
    await p.act(async () => {
        p.w.document.getElementById('composer').focus();
        Object.defineProperty(p.w, 'innerHeight', { configurable: true, value: full - 300 });
        p.setKeyboard(false);
        p.w.dispatchEvent(new p.w.Event('resize'));
        await settle();
    });
    check('the keyboard up for the assistant leaves the bar under it', p.nav() !== null);
    await p.act(async () => { p.w.document.getElementById('field').focus(); await settle(); });
    check('...and going straight on to a field of the page hides it, the window still short', p.nav() === null);
}
{
    const p = page({ keyboard: true });
    const ro = p.w.document.getElementById('field');
    ro.readOnly = true;
    await p.act(async () => { ro.focus(); await settle(); });
    check('a read-only field brings up no keyboard, so the bar stays', p.nav() !== null);
}
{
    const p = page({ hover: true });
    await p.act(async () => { p.w.document.getElementById('field').focus(); await settle(); });
    check('with a mouse and no on-screen keyboard, the bar stays while typing', p.nav() !== null);
}

section('What floats at the foot keeps clear of the bar');
{
    const p = page();
    const root = p.w.document.documentElement;
    root.style.setProperty('--task-dock-h', '100px');
    const withBar = p.touchBottomKeep();
    root.style.setProperty('--phone-nav-h', '0px');
    const without = p.touchBottomKeep();
    check('a touch menu over selected text keeps the bar\'s height clear on top of the dock\'s', withBar - without === 64, `${withBar} vs ${without}`);
    // The bar's height counts the home indicator, which the menu's bounds already leave out.
    root.style.setProperty('--phone-nav-h', '64px');
    root.style.setProperty('--safe-bottom', '20px');
    const withSafe = p.touchBottomKeep();
    check('...less the bottom safe area the bar pads, which the bounds already leave out', withSafe - without === 44, `${withSafe} vs ${without}`);
    root.style.setProperty('--phone-task-h', '56px');
    check('...and the row of background tasks standing on the bar', p.touchBottomKeep() - withSafe === 56, `${p.touchBottomKeep()} vs ${withSafe}`);
}

section('An update waiting');
{
    const p = page({ updateStatus: { available: true, latest: { version: '9.9.9' }, install: { supported: true } } });
    const settings = p.places().find(b => b.dataset.place === 'settings');
    check('Settings carries the mark', !!settings?.querySelector('[data-update-dot]'));
    check('...and says it in words to a screen reader', /,\s*\S/.test(settings?.querySelector('.sr-only:last-child')?.textContent ?? ''));
    const q = page();
    check('no mark with no update', !q.nav()?.querySelector('[data-update-dot]'));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
