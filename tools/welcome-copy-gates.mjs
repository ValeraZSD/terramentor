// tools/welcome-copy-gates.mjs — the first screen a learner reads says what is true, and says it kindly.
//
// Run:  node tools/welcome-copy-gates.mjs                    (the working tree)
//       node tools/welcome-copy-gates.mjs --ref=origin/main  (that commit's components and store,
//                                                            to watch the cases fail on the
//                                                            pre-fix code; --head is --ref=HEAD)
//
// WHY. The first welcome step promised the app "brings back what you are starting to
// forget". The promise is that a learner keeps what they learn; words to a learner
// never say they will forget. And the store loaded the version and the update verdict
// together, so a failed update check dropped the version answer too.
//
// Held here:
//   1. The REAL WelcomeFlow, every step: no sentence frames memory as loss, and the
//      first step still says the app checks what you have really learned.
//   2. A failed update check beside a good version answer keeps the version.
//   3-6. An update read older than a toggle or a Download press, pressed before the
//      load or during it, does not undo what the press wrote.
//   7. The welcome asks nothing typed and leads to the New course form: one step
//      where the server sets the model (the status says `modelFixed`: every button
//      of a model step would be refused), two where the learner connects one. It was
//      four, with three text fields and a summary, before a course could be named.
//   8. About you is one card on Today with one field, only after a first lesson,
//      only in a library that came through this welcome, and only until it is
//      answered or put away.
// Red on the pre-fix code: 1 (step 1) and 2; 5 and 6 on 88ee6ffa; 7 on d9e6bd68.
// No model, no network.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const REF = process.argv.includes('--head') ? 'HEAD'
    : (process.argv.find(a => a.startsWith('--ref=')) ?? '').slice('--ref='.length) || null;

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 300)}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

// What counts as framing memory as loss.
const LOSS = /\b(forget\w*|forgot\w*|forgotten|fad(?:e|es|ing)|slipping|decay\w*|los(?:e|es|ing) what)\b/i;

const COMPONENTS = /[\\/]src[\\/](components[\\/]welcome[\\/](WelcomeFlow|PrivacyNote)\.tsx|store\.ts)$/;
const refFiles = {
    name: 'ref-files',
    setup(build) {
        if (!REF) return;
        build.onLoad({ filter: COMPONENTS }, (args) => {
            const rel = args.path.slice(root.length + 1).replace(/\\/g, '/');
            return { contents: execFileSync('git', ['show', `${REF}:${rel}`], { cwd: root, encoding: 'utf8' }), loader: rel.endsWith('.tsx') ? 'tsx' : 'ts' };
        });
    },
};
const bundle = (await esbuild.build({
    stdin: {
        contents: `
            import { useStore } from './src/store';
            import WelcomeFlow from './src/components/welcome/WelcomeFlow';
            import AboutYouCard from './src/components/feed/AboutYouCard';
            import { MemoryRouter, useLocation } from 'react-router-dom';
            import { createElement as h, act } from 'react'; import { createRoot } from 'react-dom/client';
            const At = () => { window.__at = useLocation(); return null; };
            const mounted = (What) => (el) => {
                const root = createRoot(el);
                act(() => root.render(h(MemoryRouter, null, h(What), h(At))));
                return root;
            };
            window.__gate = { useStore, mount: mounted(WelcomeFlow), mountCard: mounted(AboutYouCard), act };`,
        resolveDir: root, loader: 'tsx',
    },
    bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
    plugins: [refFiles],
})).outputFiles[0].text;

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };
const VERSION = { version: '0.0.0', commit: null, commitShort: null, builtAt: null, node: '24', platform: 'test', deployment: 'source', updateCommand: null, repoUrl: '' };
// What the page's requests get: an empty library with no model connected.
const reply = (url) => {
    const u = String(url);
    if (u.includes('/api/settings')) return {};
    if (u.includes('/api/ai/status')) return { provider: 'ollama', model: '', enabled: true, available: false, hasApiKey: false, baseUrl: '' };
    if (u.includes('/api/version')) return VERSION;
    return null;   // anything else stays pending, as a slow server would leave it
};

/** A fresh page with the bundle loaded; `answer(url, init)` gives each request's
 *  `{ status, body }`, or null to leave it pending. */
function page(answer = (url) => { const b = reply(url); return b === null ? null : { status: 200, body: b }; }) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only' });
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.scrollTo = () => { };
    w.fetch = (url, init) => {
        const a = answer(String(url), init);
        const respond = (x) => new Response(JSON.stringify(x.body), { status: x.status, headers: { 'content-type': 'application/json' } });
        if (a === null) return new Promise(() => { });
        // A promise: the answer arrives when the test resolves it.
        return typeof a.then === 'function' ? a.then(respond) : Promise.resolve(respond(a));
    };
    w.eval(bundle);
    return w;
}

/** The welcome step `step` (0-based) as text. */
async function render(step) {
    const w = page();
    w.sessionStorage.setItem('terramentor-welcome-step', String(step));
    const { useStore, mount, act } = w.__gate;
    useStore.setState({ appVersion: VERSION });
    const r = mount(w.document.getElementById('root'));
    await act(async () => { await settle(); });
    const text = w.document.body.textContent.replace(/\s+/g, ' ');
    act(() => r.unmount());
    w.close();
    return text;
}

const NAMES = ['Welcome', 'Connect an AI model'];
section('1. no welcome sentence frames memory as loss (every step)');
const screens = [];
for (const step of [0, 1]) {
    const text = await render(step);
    screens.push(text);
    const m = text.match(LOSS);
    check(`step ${step + 1} (${NAMES[step]}) rendered`, text.length > 200, text.slice(0, 120));
    check(`step ${step + 1} says nothing about forgetting or fading`, !m, m && text.slice(Math.max(0, m.index - 120), m.index + 40));
}
check('the first step still says the app checks what you have really learned', screens[0].includes('checks what you have really learned'));

section('2. a failed update check does not drop the version answer');
{
    const v = page((url) => {
        if (url.includes('/api/version')) return { status: 200, body: VERSION };
        if (url.includes('/api/updates')) return { status: 500, body: { error: 'boom' } };
        return null;
    });
    await v.__gate.act(async () => { await v.__gate.useStore.getState().loadVersion().catch(() => { }); await settle(); });
    check('the version answer is kept', v.__gate.useStore.getState().appVersion?.version === VERSION.version, JSON.stringify(v.__gate.useStore.getState().appVersion));
    v.close();
}

section('3. an update answer older than a toggle does not undo it');
{
    let releaseRead;
    const v = page();
    v.fetch = (url) => {
        const u = String(url);
        const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
        if (u.includes('/api/version')) return Promise.resolve(json(VERSION));
        if (u.includes('/api/updates/auto')) return Promise.resolve(json({ enabled: false }));
        if (u.includes('/api/updates')) return new Promise((r) => { releaseRead = () => r(json({ enabled: true })); });
        return new Promise(() => { });
    };
    const { act, useStore } = v.__gate;
    let loading;
    await act(async () => { loading = useStore.getState().loadVersion(); await settle(); });
    await act(async () => { await useStore.getState().setAutoUpdateCheck(false); await settle(); });
    await act(async () => { releaseRead(); await loading; await settle(); });
    check('the switch keeps the value the toggle wrote', useStore.getState().updateStatus?.enabled === false, JSON.stringify(useStore.getState().updateStatus));
    v.close();
}

section('4. a toggle already on the wire when the load starts also wins');
{
    let releaseRead, releaseWrite;
    const v = page();
    v.fetch = (url) => {
        const u = String(url);
        const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
        if (u.includes('/api/version')) return Promise.resolve(json(VERSION));
        if (u.includes('/api/updates/auto')) return new Promise((r) => { releaseWrite = () => r(json({ enabled: false })); });
        if (u.includes('/api/updates')) return new Promise((r) => { releaseRead = () => r(json({ enabled: true })); });
        return new Promise(() => { });
    };
    const { act, useStore } = v.__gate;
    let toggling, loading;
    await act(async () => { toggling = useStore.getState().setAutoUpdateCheck(false); await settle(); });
    await act(async () => { loading = useStore.getState().loadVersion(); await settle(); });
    check('the toggle and the read are both on the wire', typeof releaseWrite === 'function' && typeof releaseRead === 'function');
    await act(async () => { releaseWrite(); await toggling; await settle(); });
    await act(async () => { releaseRead(); await loading; await settle(); });
    check('the switch keeps the value the earlier toggle wrote', useStore.getState().updateStatus?.enabled === false, JSON.stringify(useStore.getState().updateStatus));
    check('the version answer is still kept', useStore.getState().appVersion?.version === VERSION.version);
    v.close();
}

// A Download press answered with "downloading"; the read the load sent earlier says "available".
const DOWNLOADING = { enabled: true, install: { phase: 'downloading' } };
const STALE = { enabled: true, install: { phase: 'available' } };

section('5. a download pressed and answered during the load keeps its answer');
{
    let releaseRead;
    const v = page();
    v.fetch = (url) => {
        const u = String(url);
        const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
        if (u.includes('/api/version')) return Promise.resolve(json(VERSION));
        if (u.includes('/api/updates/download')) return Promise.resolve(json(DOWNLOADING));
        if (u.includes('/api/updates')) return new Promise((r) => { releaseRead = () => r(json(STALE)); });
        return new Promise(() => { });
    };
    const { act, useStore } = v.__gate;
    let loading;
    await act(async () => { loading = useStore.getState().loadVersion(); await settle(); });
    await act(async () => { await useStore.getState().downloadUpdate(); await settle(); });
    check('the download answer is in before the read lands', useStore.getState().updateStatus?.install?.phase === 'downloading', JSON.stringify(useStore.getState().updateStatus));
    await act(async () => { releaseRead(); await loading; await settle(); });
    check('the older read does not undo the download', useStore.getState().updateStatus?.install?.phase === 'downloading', JSON.stringify(useStore.getState().updateStatus));
    check('the version answer is still kept', useStore.getState().appVersion?.version === VERSION.version);
    v.close();
}

section('6. a download already on the wire when the load starts keeps its answer');
{
    let releaseRead, releaseDownload;
    const v = page();
    v.fetch = (url) => {
        const u = String(url);
        const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
        if (u.includes('/api/version')) return Promise.resolve(json(VERSION));
        if (u.includes('/api/updates/download')) return new Promise((r) => { releaseDownload = () => r(json(DOWNLOADING)); });
        if (u.includes('/api/updates')) return new Promise((r) => { releaseRead = () => r(json(STALE)); });
        return new Promise(() => { });
    };
    const { act, useStore } = v.__gate;
    let pressing, loading;
    await act(async () => { pressing = useStore.getState().downloadUpdate(); await settle(); });
    await act(async () => { loading = useStore.getState().loadVersion(); await settle(); });
    check('the press and the read are both on the wire', typeof releaseDownload === 'function' && typeof releaseRead === 'function');
    await act(async () => { releaseDownload(); await pressing; await settle(); });
    await act(async () => { releaseRead(); await loading; await settle(); });
    check('the older read does not undo the earlier download', useStore.getState().updateStatus?.install?.phase === 'downloading', JSON.stringify(useStore.getState().updateStatus));
    v.close();
}

section('7. from the language straight to the New course form');
// What each status says about the model: set by the server (an extension's
// settingRefusal refuses every write to the provider, so a model step would be
// a form whose every button is turned down), the learner's own and working, or none.
const FIXED = { provider: 'openai', model: 'fixed-model-1', enabled: true, available: true, hasApiKey: true, baseUrl: 'https://models.example/v1', modelFixed: true };
const OWN = { ...FIXED, modelFixed: false };
const NONE = reply('/api/ai/status');
const FORM = { path: '/projects', state: { create: true, form: true } };
/** The welcome at `step`; `status`: the body, or a function giving
 *  `{ status, body }`, a promise of one (answered later), or null (pending).
 *  `wrote` keeps every setting the page saves. */
const welcomeAt = async (step, status) => {
    const wrote = {};
    const w = page((url, init) => {
        if (url.includes('/api/ai/status')) return typeof status === 'function' ? status() : { status: 200, body: status };
        if (init?.method === 'PUT') { wrote[url.split('/').pop()] = JSON.parse(init.body).value; return { status: 200, body: {} }; }
        const b = reply(url);
        return b === null ? null : { status: 200, body: b };
    });
    if (step) w.sessionStorage.setItem('terramentor-welcome-step', String(step));
    const { useStore, mount, act } = w.__gate;
    useStore.setState({ appVersion: VERSION });
    const r = mount(w.document.getElementById('root'));
    await act(async () => { await settle(); });
    const text = () => w.document.body.textContent.replace(/\s+/g, ' ');
    const button = (label) => [...w.document.querySelectorAll('button')].find(x => x.textContent.trim() === label);
    const press = async (label) => {
        const b = button(label);
        if (!b) return false;
        await act(async () => { b.click(); await settle(); });
        return true;
    };
    const at = () => ({ path: w.__at?.pathname, state: w.__at?.state ?? null });
    const close = () => { act(() => r.unmount()); w.close(); };
    return { w, act, text, button, press, at, wrote, close };
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
{
    const p = await welcomeAt(0, FIXED);
    check('a server that sets the model: one step, so no step count', !/\d \/ \d/.test(p.text()), p.text().slice(0, 120));
    check('...asking for nothing typed', p.w.document.querySelectorAll('input[type="text"], input:not([type]), textarea').length === 0);
    await p.press('Continue');
    check('...and Continue opens the New course form itself', same(p.at(), FORM), JSON.stringify(p.at()));
    check('...with the welcome ended and About you left for Today to ask', p.wrote.welcome_done === 'true' && p.wrote.about_you_ask === 'true', JSON.stringify(p.wrote));
    p.close();
}
{
    const p = await welcomeAt(0, NONE);
    check('a library that chooses its own model has two steps', p.text().includes('1 / 2'), p.text().slice(0, 120));
    await p.press('Continue');
    check('...Continue goes to the model step', p.text().includes('Connect an AI model') && p.text().includes('2 / 2') && p.at().path === '/', p.text().slice(0, 200));
    check('...which with no model offers Skip for now, never the course form', !!p.button('Skip for now') && !p.button('Create your first course'));
    await p.press('Back');
    check('...Back returns to the language', p.text().includes('Welcome to Terramentor') && p.text().includes('1 / 2'));
    await p.press('Continue');
    await p.press('Skip for now');
    check('...and Skip for now lands on Today', same(p.at(), { path: '/', state: null }) && p.wrote.welcome_done === 'true', JSON.stringify([p.at(), p.wrote]));
    p.close();
}
{
    const p = await welcomeAt(1, OWN);
    await p.press('Create your first course');
    check('with a model that answers, the model step opens the New course form', same(p.at(), FORM), JSON.stringify(p.at()));
    p.close();
}
{
    const p = await welcomeAt(1, FIXED);
    check('reloaded on the model step where the server sets the model: on to the form', same(p.at(), FORM) && !p.text().includes('Connect an AI model'), JSON.stringify(p.at()));
    p.close();
}
{
    // The status probes the model, so it can take seconds; the next step is
    // not known before it answers.
    let answer = () => { };
    const p = await welcomeAt(0, () => new Promise(r => { answer = () => r({ status: 200, body: FIXED }); }));
    check('before the status answers, no step count is drawn', !/\d \/ \d/.test(p.text()));
    await p.press('Continue');
    check('Continue pressed before the status answers waits on the first step', p.at().path === '/' && p.text().includes('Welcome to Terramentor'));
    await p.act(async () => { answer(); await settle(); });
    check('...then opens the form once the server is known to set the model', same(p.at(), FORM), JSON.stringify(p.at()));
    p.close();
}
{
    let answer = () => { };
    const p = await welcomeAt(0, () => new Promise(r => { answer = () => r({ status: 200, body: FIXED }); }));
    await p.press('Continue');
    await p.press('Set up later');
    await p.act(async () => { answer(); await settle(); });
    check('Set up later pressed while Continue waits stays on Today', same(p.at(), { path: '/', state: null }) && p.wrote.welcome_done === 'true', JSON.stringify(p.at()));
    p.close();
}
{
    // Slower than the welcome waits (3 s): the usual two steps. The model step
    // asks for the status too, so every ask still open is answered.
    const asks = [];
    const p = await welcomeAt(0, () => new Promise(r => { asks.push(r); }));
    await p.act(async () => {
        p.button('Continue').click();
        await new Promise(r => setTimeout(r, 3300));
        await settle();
    });
    check('a status slower than 3 s: Continue goes on to the model step', p.text().includes('Connect an AI model') && p.text().includes('2 / 2'), p.text().slice(0, 200));
    await p.act(async () => { asks.splice(0).forEach(r => r({ status: 200, body: FIXED })); await settle(); });
    check('...and when it then says the server sets the model, the form opens', same(p.at(), FORM), JSON.stringify(p.at()));
    p.close();
}
{
    const p = await welcomeAt(0, () => ({ status: 500, body: { error: 'boom' } }));
    check('a failed status ask is the usual two steps', p.text().includes('1 / 2'));
    p.close();
}

section('8. About you is one card on Today, after a first lesson');
/** The card in a library whose settings are `rows`, with every write kept. */
const cardWith = async (rows, status = FIXED) => {
    const store = { ...rows };
    let failWrites = false;
    let held = null;
    const w = page((url, init) => {
        if (url.includes('/api/ai/status')) return typeof status === 'function' ? status() : { status: 200, body: status };
        if (init?.method === 'PUT') {
            const late = (answer) => held ? held.then(() => answer) : answer;
            if (failWrites) return late({ status: 500, body: { error: 'boom' } });
            store[url.split('/').pop()] = JSON.parse(init.body).value;
            return late({ status: 200, body: {} });
        }
        if (url.includes('/api/settings')) return { status: 200, body: { ...store } };
        return null;
    });
    const { useStore, mountCard, act } = w.__gate;
    let r = mountCard(w.document.getElementById('root'));
    await act(async () => { await settle(); });
    // Today left (Settings, a look-back) and opened again, in the same page.
    const comeBack = async () => {
        act(() => r.unmount());
        r = mountCard(w.document.getElementById('root'));
        await act(async () => { await settle(); });
    };
    const field = () => w.document.querySelector('textarea');
    const button = (label) => [...w.document.querySelectorAll('button')].find(x => x.textContent.trim() === label || x.getAttribute('aria-label') === label);
    const press = async (label) => { const b = button(label); if (!b) return false; await act(async () => { b.click(); await settle(); }); return true; };
    const type = async (value) => act(async () => {
        Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value').set.call(field(), value);
        field().dispatchEvent(new w.Event('input', { bubbles: true }));
        await settle();
    });
    return {
        w, act, store, field, button, press, type, comeBack, useStore,
        shown: () => !!w.document.querySelector('section'),
        toasts: () => useStore.getState().toasts,
        failWrites: (on) => { failWrites = on; },
        // Every write from now on is answered only once the returned function is called.
        holdWrites: () => { let open; held = new Promise(r => { open = r; }); return () => { held = null; open(); }; },
        close: () => { act(() => r.unmount()); w.close(); },
    };
};
const ASKED = { about_you_ask: 'true', first_lesson_read_at: '2026-01-01T00:00:00.000Z' };
for (const [why, rows, status] of [
    ['before a lesson has been read', { about_you_ask: 'true' }],
    ['in a library from before Today asked', { first_lesson_read_at: ASKED.first_lesson_read_at }],
    ['once answered or put away', { ...ASKED, about_you_ask: 'false' }],
    ['when something is written already', { ...ASKED, user_profile: 'A nurse.' }],
    ['with no model to read it', ASKED, NONE],
    ['while the status has not answered', ASKED, () => null],
]) {
    const c = await cardWith(rows, status);
    check(`not shown ${why}`, !c.shown());
    c.close();
}
{
    // Answers later than 3 s, whichever of them was slow: not over a lesson being read.
    let answer = () => { };
    const c = await cardWith(ASKED, () => new Promise(r => { answer = () => r({ status: 200, body: FIXED }); }));
    const real = c.w.performance.now.bind(c.w.performance);
    c.w.performance.now = () => real() + 3100;
    await c.act(async () => { answer(); await settle(); });
    check('not shown when the answers come later than 3 s', !c.shown());
    c.close();
}
{
    const c = await cardWith(ASKED);
    check('shown after the first lesson, closed: no field yet', c.shown() && !c.field());
    await c.press('Add');
    check('Add opens one field, and the cursor is in it', c.w.document.querySelectorAll('textarea, input').length === 1 && c.w.document.activeElement === c.field());
    check('...under its question, and Save off while it is empty', /What do you do/.test(c.field()?.labels?.[0]?.textContent ?? '') && c.button('Save')?.disabled === true);
    await c.type('  Second-year nursing student  ');
    c.failWrites(true);
    await c.press('Save');
    check('a save that failed keeps the words and says so', c.field()?.value.includes('nursing') && c.toasts().some(x => x.type === 'error') && !c.store.user_profile);
    c.failWrites(false);
    c.store.user_profile = 'x'.repeat(2990);
    await c.press('Save');
    check('Save never cuts: with no room left the words stay and nothing is written', c.field()?.value.includes('nursing') && c.store.user_profile === 'x'.repeat(2990) && c.toasts().some(x => /About you is full/.test(x.title ?? x.message ?? JSON.stringify(x))));
    await c.comeBack();
    check('...and are still there after the trip to Settings the message asks for', c.field()?.value.includes('nursing') === true);
    // Written from another tab since Today opened: added to, never replaced.
    c.store.user_profile = 'I study in the evenings.';
    await c.press('Save');
    check('Save adds to what another tab wrote', c.store.user_profile === 'I study in the evenings.\nSecond-year nursing student', JSON.stringify(c.store.user_profile));
    check('...closes the question and the card', c.store.about_you_ask === 'false' && !c.shown());
    // The question open again (another device's welcome) with the text saved: no draft may be left to show.
    c.store.about_you_ask = 'true';
    await c.comeBack();
    check('...and leaves no draft behind to ask with again', !c.shown());
    c.close();
}
{
    const c = await cardWith(ASKED);
    await c.press('Add');
    await c.type('A nurse.');
    c.store.user_profile = 'I study in the evenings.\nA nurse.';
    await c.press('Save');
    check('words already saved elsewhere are not added twice', c.store.user_profile === 'I study in the evenings.\nA nurse.' && !c.shown(), JSON.stringify(c.store.user_profile));
    c.close();
}
{
    const c = await cardWith(ASKED);
    await c.press('Add');
    await c.type('nurse');
    c.store.user_profile = 'A nurse. \nI study in the evenings.';
    await c.press('Save');
    check('...but words that are only part of a saved line are', c.store.user_profile === 'A nurse. \nI study in the evenings.\nnurse', JSON.stringify(c.store.user_profile));
    c.close();
}
{
    // Saved already on a full profile, with other spaces and capitals: nothing to add, so no "full".
    const full = `a NURSE. \n${'x'.repeat(3100)}`;
    const c = await cardWith(ASKED);
    await c.press('Add');
    await c.type('A nurse.');
    c.store.user_profile = full;
    await c.press('Save');
    check('words saved already never meet "About you is full"', c.store.user_profile === full && !c.shown() && !c.toasts().some(x => x.type === 'error'));
    c.close();
}
{
    const c = await cardWith(ASKED);
    const seen = [];
    c.w.HTMLElement.prototype.scrollIntoView = function (how) { seen.push({ el: this, how }); };
    await c.press('Add');
    check('Add brings Save into view, over the task dock', seen.length === 1 && seen[0].el.contains(c.button('Save')) && !seen[0].el.contains(c.field())
        && seen[0].how?.block === 'nearest' && /--task-dock-h/.test(seen[0].el.style.scrollMarginBottom), String(seen[0]?.el.style.scrollMarginBottom));
    await c.type('A nurse.');
    const answer = c.holdWrites();
    await c.press('Save');
    check('the field holds still while it saves', c.field()?.readOnly === true);
    await c.comeBack();
    check('...and a card that comes back with a draft moves nothing', !!c.field() && seen.length === 1 && c.w.document.activeElement !== c.field());
    check('...and still waits for the save before it', c.field()?.readOnly === true && c.field()?.value === 'A nurse.' && c.button('Not now')?.disabled === true);
    await c.act(async () => { answer(); await settle(); });
    check('the save says Saved', c.toasts().some(x => x.type === 'success' && (x.title ?? x.message) === 'Saved'), JSON.stringify(c.toasts()));
    check('...and closes the card that came back', !c.shown() && c.store.user_profile === 'A nurse.' && c.store.about_you_ask === 'false', JSON.stringify([c.shown(), c.store]));
    c.close();
}
{
    // A slow save that fails after its card has gone frees the one that came back.
    const c = await cardWith(ASKED);
    await c.press('Add');
    await c.type('A nurse.');
    c.failWrites(true);
    const answer = c.holdWrites();
    await c.press('Save');
    await c.comeBack();
    const waited = c.field()?.readOnly === true;
    await c.act(async () => { answer(); await settle(); });
    check('a slow save that fails gives the words back to the card that came back', waited && c.field()?.readOnly === false
        && c.field().value === 'A nurse.' && c.button('Save')?.disabled === false && !c.store.user_profile, JSON.stringify([waited, c.field()?.readOnly, c.field()?.value]));
    c.close();
}
{
    const c = await cardWith(ASKED);
    await c.press('Add');
    await c.type('Half a line');
    await c.press('Not now');
    check('Not now puts it away for good', !c.shown() && c.store.about_you_ask === 'false' && !c.store.user_profile);
    const undo = c.toasts().find(x => x.action)?.action;
    await c.act(async () => { await undo?.run(); await settle(); });
    check('...and Undo brings it back with the words typed', c.shown() && c.field()?.value === 'Half a line' && c.store.about_you_ask === 'true');
    c.close();
}

check('Today mounts the card, and a single course\'s own feed does not', /\{!scoped && <AboutYouCard \/>\}/.test(readFileSync(resolve(root, 'src/components/feed/FeedView.tsx'), 'utf8')));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
