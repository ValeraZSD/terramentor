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
//   7. The welcome leads to the Courses page, with no dialog on it: the language,
//      one optional About you field, and a model step only where the learner connects one (a status
//      with `modelFixed` means every button of it would be refused). What is typed
//      there is saved, and a failed save never loses it.
//   8. About you, skipped there, is one card on Today with one field, only after a
//      first lesson, only in a library that came through this welcome, and only
//      until it is answered or put away.
//   9. The water from the last button pressed to New course (entryWater.ts): it asks
//      what the first course will be only when one can be started and the page is
//      whole, waits no longer than it may, ends at a tap or a key, and is not there
//      with motion switched off or when it is not ready at the press.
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
            import * as entry from './src/components/welcome/entryWater';
            import LivingWater from './src/components/welcome/LivingWater';
            import { api } from './src/api';
            import { useShownLocation } from './src/hooks/useShownLocation';
            import { MemoryRouter, useLocation } from 'react-router-dom';
            import { createElement as h, act, useEffect } from 'react'; import { createRoot } from 'react-dom/client';
            const At = () => { window.__at = useLocation(); return null; };
            const mounted = (What) => (el) => {
                const root = createRoot(el);
                act(() => root.render(h(MemoryRouter, null, h(What), h(At))));
                return root;
            };
            // The way in: the welcome, and the Courses page of a library with none.
            const Courses = () => {
                useEffect(() => { api.getProjects().catch(() => {}); }, []);
                return h('button', { id: 'home' }, h(LivingWater, { paused: false }), 'New course');
            };
            const Way = () => {
                const at = useShownLocation().pathname, done = useStore((s) => s.welcome) === 'done';
                const locked = useStore((s) => s.authEnabled && !s.authenticated);
                if (done && at !== '/projects') window.__today = true;
                // as App.tsx: the welcome is there, at any address, until it has ended
                return locked ? null : !done ? h(WelcomeFlow) : at === '/projects' ? h(Courses) : null;
            };
            window.__gate = { entry, mountWay: mounted(Way), useStore, mount: mounted(WelcomeFlow), mountCard: mounted(AboutYouCard), act };`,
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
function page(answer = (url) => { const b = reply(url); return b === null ? null : { status: 200, body: b }; }, options = {}) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://localhost/', runScripts: 'outside-only', ...options });
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.IntersectionObserver = w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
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

const NAMES = ['Welcome', 'About you', 'Connect an AI model'];
section('1. no welcome sentence frames memory as loss (every step)');
const screens = [];
for (const step of [0, 1, 2]) {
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

section('7. language, About you, a model where one is missing, then Courses');
// What each status says about the model: set by the server (an extension's
// settingRefusal refuses every write to the provider, so a model step would be
// a form whose every button is turned down), the learner's own and working, or none.
const FIXED = { provider: 'openai', model: 'fixed-model-1', enabled: true, available: true, hasApiKey: true, baseUrl: 'https://models.example/v1', modelFixed: true };
const OWN = { ...FIXED, modelFixed: false };
const NONE = reply('/api/ai/status');
// The Courses page, with nothing asked of it: the New course dialog would cover
// the button the reader has just been brought to.
const COURSES = { path: '/projects', state: null };
/** The welcome at `step`; `status`: the body, or a function giving
 *  `{ status, body }`, a promise of one (answered later), or null (pending).
 *  `store` holds the library's settings, with every one the page saves.
 *  `firstRead`: functions that delay the first reads of them, in order. */
const welcomeAt = async (step, status, rows = {}, firstRead = null) => {
    const store = { ...rows };
    let failWrites = false;
    const w = page((url, init) => {
        if (url.includes('/api/ai/status')) return typeof status === 'function' ? status() : { status: 200, body: status };
        if (init?.method === 'PUT') {
            if (failWrites) return { status: 500, body: { error: 'boom' } };
            store[url.split('/').pop()] = JSON.parse(init.body).value;
            return { status: 200, body: {} };
        }
        if (url.includes('/api/settings')) {
            const answer = { status: 200, body: { ...store } };
            return firstRead ? firstRead.shift()?.(answer) ?? answer : answer;
        }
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
    const field = () => w.document.querySelector('textarea');
    const type = async (value) => act(async () => {
        Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value').set.call(field(), value);
        field().dispatchEvent(new w.Event('input', { bubbles: true }));
        await settle();
    });
    const at = () => ({ path: w.__at?.pathname, state: w.__at?.state ?? null });
    const close = () => { act(() => r.unmount()); w.close(); };
    return { w, act, text, button, press, field, type, at, store, failWrites: (on) => { failWrites = on; }, close };
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const boxes = (p) => p.w.document.querySelectorAll('input[type="text"], input:not([type]), textarea').length;
{
    const p = await welcomeAt(0, FIXED);
    check('a server that sets the model: two steps, nothing to type on the first', p.text().includes('1 / 2') && boxes(p) === 0, p.text().slice(0, 120));
    await p.press('Continue');
    check('...and focus is on the new step\'s heading', p.w.document.activeElement?.tagName === 'H1' && p.w.document.activeElement.textContent === 'About you');
    check('...the second is About you: one field under its question', p.text().includes('2 / 2') && boxes(p) === 1 && /What do you do/.test(p.field()?.labels?.[0]?.textContent ?? ''), p.text().slice(0, 200));
    check('...which can be skipped, and has no second way past it', !!p.button('Skip for now') && !p.button('Continue') && !p.button('Set up later'));
    await p.press('Skip for now');
    check('...and Skip opens Courses', same(p.at(), COURSES), JSON.stringify(p.at()));
    check('...with the welcome ended and Today left to ask once more', p.store.welcome_done === 'true' && p.store.about_you_ask === 'true' && !('user_profile' in p.store), JSON.stringify(p.store));
    p.close();
}
{
    const p = await welcomeAt(1, FIXED);
    await p.type('  A nurse.  ');
    check('words typed turn Skip into Continue', !!p.button('Continue') && !p.button('Skip for now'));
    p.failWrites(true);
    await p.press('Continue');
    check('a save that failed stays on the step, keeps the words and says so', p.at().path === '/' && p.field()?.value === '  A nurse.  ' && /Failed to save/.test(p.w.document.querySelector('[role="alert"]')?.textContent ?? '') && p.field().readOnly === false);
    p.failWrites(false);
    await p.press('Continue');
    check('saved, it goes on to Courses, and Today has nothing left to ask', same(p.at(), COURSES) && p.store.user_profile === 'A nurse.' && p.store.about_you_ask === 'false', JSON.stringify([p.at(), p.store]));
    p.close();
}
{
    const p = await welcomeAt(1, NONE);
    await p.type('A nurse.');
    await p.press('Continue');
    await p.press('Back');
    check('Back from the model step shows what was typed', p.field()?.value === 'A nurse.' && p.store.user_profile === 'A nurse.');
    await p.type('A night nurse.');
    await p.press('Continue');
    check('...and changed, it replaces the first words', p.store.user_profile === 'A night nurse.', JSON.stringify(p.store.user_profile));
    await p.press('Back');
    await p.type('');
    await p.press('Skip for now');
    await p.press('Skip for now');
    check('...and emptied, nothing stays behind and Today asks', p.store.user_profile === '' && p.store.about_you_ask === 'true' && p.at().path === '/', JSON.stringify(p.store));
    p.close();
}
{
    // "Connect OpenRouter" leaves the page and comes back to the model step.
    const p = await welcomeAt(2, NONE, { user_profile: 'A nurse.' });
    await p.press('Back');
    check('after a reload the field still shows what was saved', p.field()?.value === 'A nurse.');
    // Written from another tab since: added to, never replaced.
    p.store.user_profile = 'I study in the evenings.';
    await p.type('A night nurse.');
    await p.press('Continue');
    check('...and words another tab wrote meanwhile are kept', p.store.user_profile === 'I study in the evenings.\nA night nurse.', JSON.stringify(p.store.user_profile));
    await p.press('Back');
    check('...Back then shows it all', p.field()?.value === 'I study in the evenings.\nA night nurse.', p.field()?.value);
    await p.type('A day nurse.');
    await p.press('Continue');
    check('...so a change replaces all that was shown', p.store.user_profile === 'A day nurse.', JSON.stringify(p.store.user_profile));
    p.close();
}
{
    // The saved text arrives after the typing began: never shown, so never replaced.
    let late = () => { };
    const p = await welcomeAt(1, FIXED, { user_profile: 'I study in the evenings.' }, [(a) => new Promise(r => { late = () => r(a); })]);
    await p.type('A nurse.');
    await p.act(async () => { late(); await settle(); });
    check('a slow read of the settings leaves the words being typed', p.field()?.value === 'A nurse.');
    await p.press('Continue');
    check('...and they are added to the text it brought', p.store.user_profile === 'I study in the evenings.\nA nurse.', JSON.stringify(p.store.user_profile));
    p.close();
}
{
    const p = await welcomeAt(1, FIXED);
    p.store.user_profile = 'x'.repeat(2995);
    await p.type('A nurse.');
    await p.press('Continue');
    check('with no room left nothing is cut or written, and it says why', p.at().path === '/' && p.field()?.value === 'A nurse.' && p.store.user_profile.length === 2995
        && /About you is full/.test(p.w.document.querySelector('[role="alert"]')?.textContent ?? ''));
    p.close();
}
{
    const p = await welcomeAt(0, NONE);
    check('a library that chooses its own model has three steps', p.text().includes('1 / 3'), p.text().slice(0, 120));
    await p.press('Continue');
    await p.press('Skip for now');
    check('...About you goes on to the model step', p.text().includes('Connect an AI model') && p.text().includes('3 / 3') && p.at().path === '/', p.text().slice(0, 200));
    check('...which with no model offers Skip for now, never a first course', !!p.button('Skip for now') && !p.button('Create your first course'));
    await p.press('Back');
    await p.press('Back');
    check('...Back returns through About you to the language', p.text().includes('Welcome to Terramentor') && p.text().includes('1 / 3'));
    await p.press('Continue');
    await p.press('Skip for now');
    await p.press('Skip for now');
    check('...and skipping the model lands on Today', same(p.at(), { path: '/', state: null }) && p.store.welcome_done === 'true', JSON.stringify([p.at(), p.store]));
    p.close();
}
{
    // A phone's Back is the header's arrow. In the row it pushed a long label to
    // a second line, and each stood beside a hole.
    const p = await welcomeAt(0, NONE);
    const arrows = () => [...p.w.document.querySelectorAll('header button[aria-label="Back"]')];
    const line = () => [...p.w.document.querySelectorAll('.step-bar [data-action-line] button')].filter(b => !b.closest('.hidden')).map(b => b.textContent.trim());
    check('the first step has no arrow to a step before it', arrows().length === 0);
    for (const [step, label] of [['About you', 'Skip for now'], ['the model step', 'Skip for now']]) {
        await p.press(step === 'About you' ? 'Continue' : 'Skip for now');
        check(`...${step} has one Back in the header, for a phone only`, arrows().length === 1 && !!arrows()[0].closest('.sm\\:hidden'));
        check('...and its row fills with the way on alone', same(line(), [label]), JSON.stringify(line()));
    }
    const inRow = p.button('Back');
    // In the line, not beside it: the line measures itself, and a Back beside it
    // left a desktop card's under 30rem, where its buttons stretch.
    check('...the worded Back stands in that same line, from a tablet up', !!inRow?.closest('[data-action-line]') && !!inRow.closest('.hidden.sm\\:block'));
    await p.act(async () => { arrows()[0].click(); await settle(); });
    check('...and the arrow goes one step back', p.text().includes('2 / 3') && !!p.field());
    // One line each on a phone, the main one first: `wrap-reverse` puts the last on top.
    const step = readFileSync('src/components/welcome/WelcomeFlow.tsx', 'utf8');
    check('...the first step gives "I already have an account" a line of its own under Continue', p.w.document.querySelector('.step-bar [data-action-line]')?.style.flexWrap === 'wrap-reverse'
        && /style=\{ON_ITS_OWN\}[^\n]*"I already have an account"/.test(step));
    // Its floor replaced the line's `min-w-fit`, and a long label was squeezed out of its button.
    const floor = [...readFileSync('src/index.css', 'utf8').matchAll(/html\[data-larger-ui\][^{}]*\{\s*min-width: var\(--target-floor\)/g)];
    check('...and larger controls leave the line\'s buttons as wide as their words', floor.length === 1 && floor[0][0].includes('[data-action-line] > *'));
    p.close();
}
{
    const p = await welcomeAt(0, FIXED);
    await p.press('Set up later');
    check('Set up later lands on Today, which asks for About you later', same(p.at(), { path: '/', state: null }) && p.store.welcome_done === 'true' && p.store.about_you_ask === 'true', JSON.stringify([p.at(), p.store]));
    p.close();
}
{
    const p = await welcomeAt(1, NONE);
    await p.type('A nurse.');
    await p.press('Back');
    p.failWrites(true);
    await p.press('Set up later');
    check('Set up later with words that could not be saved goes back to them and says so', p.at().path === '/' && p.store.welcome_done !== 'true' && p.field()?.value === 'A nurse.'
        && /Failed to save/.test(p.w.document.querySelector('[role="alert"]')?.textContent ?? ''), p.text().slice(0, 200));
    p.failWrites(false);
    await p.press('Back');
    await p.press('Set up later');
    check('...and words typed before a Back are saved, so Today does not ask', p.store.user_profile === 'A nurse.' && p.store.about_you_ask === 'false' && p.store.welcome_done === 'true', JSON.stringify(p.store));
    p.close();
}
{
    const p = await welcomeAt(2, OWN);
    await p.press('Create your first course');
    check('with a model that answers, the model step opens Courses', same(p.at(), COURSES), JSON.stringify(p.at()));
    p.close();
}
{
    const p = await welcomeAt(2, FIXED);
    check('reloaded on the model step where the server sets the model: on to Courses', same(p.at(), COURSES) && !p.text().includes('Connect an AI model'), JSON.stringify(p.at()));
    p.close();
}
{
    // The status probes the model, so it can take seconds; the step after
    // About you is not known before it answers.
    let answer = () => { };
    const p = await welcomeAt(0, () => new Promise(r => { answer = () => r({ status: 200, body: FIXED }); }));
    check('before the status answers, no step count is drawn', !/\d \/ \d/.test(p.text()));
    await p.press('Continue');
    await p.press('Skip for now');
    check('About you left before the status answers waits there', p.at().path === '/' && !!p.field() && p.field().readOnly && p.button('Back')?.disabled === true
        && p.w.document.querySelector('header button[aria-label="Back"]')?.disabled === true);
    await p.act(async () => { answer(); await settle(); });
    check('...then opens Courses once the server is known to set the model', same(p.at(), COURSES), JSON.stringify(p.at()));
    p.close();
}
{
    // Slower than the welcome waits (3 s): the usual three steps. The model step
    // asks for the status too, so every ask still open is answered.
    const asks = [];
    const p = await welcomeAt(1, () => new Promise(r => { asks.push(r); }));
    await p.act(async () => {
        p.button('Skip for now').click();
        await new Promise(r => setTimeout(r, 3300));
        await settle();
    });
    check('a status slower than 3 s: About you goes on to the model step', p.text().includes('Connect an AI model') && p.text().includes('3 / 3'), p.text().slice(0, 200));
    await p.act(async () => { asks.splice(0).forEach(r => r({ status: 200, body: FIXED })); await settle(); });
    check('...and when it then says the server sets the model, Courses opens', same(p.at(), COURSES), JSON.stringify(p.at()));
    p.close();
}
{
    const p = await welcomeAt(0, () => ({ status: 500, body: { error: 'boom' } }));
    check('a failed status ask is the usual three steps', p.text().includes('1 / 3'));
    p.close();
}

section('8. About you, skipped in the welcome, is one card on Today after a first lesson');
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

check('Today mounts the card, and a single course\'s own feed does not', /\{!scoped &&[^{}<]*<AboutYouCard \/>\}/.test(readFileSync(resolve(root, 'src/components/feed/FeedView.tsx'), 'utf8')));

section('9. the way in: from the button pressed, through the water, to New course');
// The scene draws with WebGL, which this page has none of: a stand-in is handed
// to the real controller, and the clock and the frames are the test's own.
const LANDS = 1, TIMES = { enter: .82, rise: .12, read: 1.55, gather: 1.8, leave: 1.6 };
/** The welcome on About you with the Courses page behind it. `status`: the
 *  answer to each ask (the first is the welcome's own, the second the water's),
 *  `list`: to that page's own read; null while either is pending. `frameMs`:
 *  what one frame costs the graphics card. */
const wayIn = async ({ status = () => FIXED, reduced = false, frameMs = 1, list = () => [] } = {}) => {
    let asked = 0, clock = 0, frames = [];
    const kept = {};
    const said = (body) => (body === null ? null : body.then ? body.then(said) : { status: 200, body });
    const w = page((url, init) => {
        if (init?.method === 'PUT') kept[url.split('/').pop()] = JSON.parse(init.body).value;
        else if (url.includes('/api/settings')) return said({ ...kept });
        if (url.includes('/api/ai/status')) return said(status(++asked));
        if (/\/api\/projects$/.test(url)) return said(list());
        return said({});
    }, { pretendToBeVisual: true });
    Object.defineProperty(w.performance, 'now', { value: () => clock * 1000, configurable: true });
    w.requestAnimationFrame = (f) => { frames.push(f); return frames.length; };
    w.cancelAnimationFrame = () => { frames = []; };
    w.requestIdleCallback = (f) => { f(); return 1; };
    w.IntersectionObserver = class { observe() { } disconnect() { } };
    w.document.documentElement.setAttribute('data-motion', reduced ? 'reduce' : 'full');
    w.sessionStorage.setItem('terramentor-welcome-step', '1');
    const drawn = [];
    const Water = {
        in: (canvas) => ({
            canvas, ready: () => true, colours() { }, place() { }, resize() { }, dispose() { },
            cost: () => frameMs, landsAfter: () => LANDS, draw: (m) => drawn.push(m),
        }),
    };
    const { useStore, mountWay, act, entry } = w.__gate;
    useStore.setState({ appVersion: VERSION });
    const r = mountWay(w.document.getElementById('root'));
    await act(async () => { await settle(); });
    await act(async () => { await entry.prepareEntryWater(async () => ({ TIMES, Water })); await settle(); });
    const doc = w.document;
    // a browser that holds a picture of the old screen while the next is drawn
    doc.startViewTransition = (f) => { const done = new Promise(r => setTimeout(r, 0)).then(f); return { ready: done, finished: done, updateCallbackDone: done }; };
    const home = () => doc.getElementById('home'), over = () => doc.querySelector('[data-entry-water]');
    return {
        w, act, home, over, asked: () => asked, path: () => w.__at?.pathname, state: () => w.__at?.state ?? null,
        press: () => act(async () => { [...doc.querySelectorAll('button')].find(b => b.textContent.trim() === 'Skip for now').click(); await settle(); }),
        /** In another tab until `t`: the time goes by and no frame is drawn. */
        away: (t, then) => act(async () => { clock = t; then(); await settle(); }),
        /** Every frame up to `t` seconds after the press. */
        to: async (t) => {
            while (clock < t - 1e-9) {
                clock = Math.min(t, clock + .05);
                await act(async () => { const now = frames; frames = []; now.forEach(f => f(clock * 1000)); await settle(); });
            }
        },
        key: (key) => { const e = new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); act(() => { doc.activeElement.dispatchEvent(e); }); return e; },
        /** Enter on what has the focus, as a browser does it: a press unless it is stopped. */
        enter: (repeat) => act(async () => {
            const at = doc.activeElement;
            if (at.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true }))) at.click();
            await settle();
        }),
        up: (key = 'Enter') => act(() => { doc.activeElement.dispatchEvent(new w.KeyboardEvent('keyup', { key, bubbles: true })); }),
        asks: () => drawn.some(m => m.said >= 0), last: () => drawn[drawn.length - 1],
        seen: () => home() && home().style.opacity !== '0',
        close: () => { act(() => r.unmount()); w.close(); },
    };
};
const COVERED = TIMES.enter + TIMES.rise;
{
    const p = await wayIn();
    await p.press();
    check('the press starts the water, hidden from a screen reader; the page stays until it is covered', p.over()?.getAttribute('aria-hidden') === 'true' && p.path() === '/');
    await p.to(COVERED + .1);
    check('covered, Courses is behind it, with no dialog asked for', p.path() === '/projects' && p.state() === null, JSON.stringify([p.path(), p.state()]));
    check('...New course has the focus, and a course can be started, so it asks', p.w.document.activeElement === p.home() && p.asks());
    await p.to(COVERED + .1 + TIMES.read);
    check('read, it is let go towards the button', p.last().gone >= 0 && p.last().home !== null, JSON.stringify(p.last()));
    const early = p.key('Tab');
    check('a key before the button can be seen does nothing but end it', early.defaultPrevented && !p.over() && p.seen());
    p.close();
}
{
    const p = await wayIn();
    await p.press();
    await p.to(COVERED + TIMES.read + LANDS + .5);
    const press = p.over()?.style.pointerEvents === 'none', e = p.key('Tab');
    check('landed, a press and a key go to the page', press && !e.defaultPrevented && !p.over() && p.seen());
    p.close();
}
const LIMIT = TIMES.enter + 3;
for (const [why, how, leaves] of [
    ['an allowance that is spent', { status: (n) => (n === 1 ? FIXED : { ...FIXED, coursesNow: false }) }, COVERED + .2],
    ['an answer that never comes', { status: (n) => (n === 1 ? FIXED : null) }, LIMIT],
    ['a page that is never read to its end', { list: () => null }, LIMIT],
]) {
    const p = await wayIn(how);
    await p.press();
    await p.to(leaves + .15);
    check(`${why}: it leaves without a word, after 3 s at the latest, and uncovers the button`, !p.asks() && p.last().gone >= 0 && p.seen(), JSON.stringify(p.last()));
    p.close();
}
{
    const p = await wayIn();
    await p.press();
    await p.to(.4);
    const e = p.key('Enter');
    check('a key while it runs opens the page at once, and presses nothing there', e.defaultPrevented && !p.over() && p.path() === '/projects' && p.state() === null);
    await p.act(async () => { await settle(); });
    check('...with the focus on New course, and Today never drawn on the way', p.w.document.activeElement === p.home() && p.seen() && !p.w.__today);
    check('...and the button asks for itself whether a course can be started', p.asked() === 3, String(p.asked()));
    p.close();
}
for (const [why, how, until] of [['through the water', {}, COVERED + .2], ['with motion switched off', { reduced: true }, 0]]) {
    const p = await wayIn(how);
    let pressed = 0;
    await p.press();
    await p.to(until);
    p.home().addEventListener('click', () => pressed++);
    await p.enter(true);
    p.up('Shift');   // another key let go meanwhile
    await p.enter(true);
    check(`Enter held down on the last button, ${why}: it presses nothing on Courses`, pressed === 0 && p.w.document.activeElement === p.home() && !!p.over() === !how.reduced, JSON.stringify([pressed, !!p.over()]));
    p.up();
    if (p.over()) await p.to(COVERED + TIMES.read + LANDS + .5);
    await p.enter(false);
    check('...and let go, the next Enter presses New course', pressed === 1, String(pressed));
    p.close();
}
{
    let pressed = 0;
    const p = await wayIn();
    await p.press();
    await p.to(1.5);
    p.home().addEventListener('click', () => pressed++);
    const send = (at, type) => p.act(() => { at.dispatchEvent(new p.w.Event(type, { bubbles: true, cancelable: true })); });
    send(p.over(), 'pointerdown'); send(p.home(), 'pointerup'); send(p.home(), 'click');
    check('a tap ends it too, and presses nothing on the page under it', !p.over() && p.seen() && pressed === 0);
    await new Promise(r => setTimeout(r, 80));
    send(p.home(), 'click');
    check('...where the next press counts', pressed === 1);
    p.close();
}
{
    let answer;
    const p = await wayIn({ status: (n) => (n === 1 ? FIXED : new Promise(r => { answer = r; })) });
    await p.press();
    await p.to(COVERED + .2);
    await p.away(LIMIT + 1, () => answer(FIXED));
    await p.to(LIMIT + 1.1);
    check('answered in a hidden tab, come back to after the 3 s: it leaves without a word', !p.asks() && p.last().gone >= 0 && p.seen(), JSON.stringify(p.last()));
    p.close();
}
{
    const p = await wayIn({ status: (n) => (n === 1 ? FIXED : { ...FIXED, available: false, coursesNow: true }) });
    await p.press();
    await p.to(COVERED + .1);
    check('the main model is down and the course job has its own: it asks', p.asks());
    p.w.document.documentElement.setAttribute('data-motion', 'reduce');
    await p.to(COVERED + .2);
    check('motion switched off while it runs ends it on the finished page', !p.over() && p.seen() && p.path() === '/projects');
    p.close();
}
{
    const p = await wayIn();
    await p.press();
    await p.to(.4);
    await p.act(async () => { p.w.__gate.useStore.getState().lockApp(); await settle(); });
    const e = p.key('a');
    check('the lock screen takes the page: the water is gone, the first key is not eaten, and Courses is not opened', !p.over() && !e.defaultPrevented && p.path() === '/', JSON.stringify([!!p.over(), e.defaultPrevented, p.path()]));
    p.close();
}
{
    // the lock comes while About you still waits for the status
    let tell = () => { };
    const late = new Promise((r) => { tell = r; });
    const p = await wayIn({ status: (n) => (n === 1 ? late : FIXED) });
    await p.press();
    await p.act(async () => { p.w.__gate.useStore.getState().lockApp(); await settle(); });
    await p.act(async () => { tell(FIXED); await settle(); });
    await p.to(1);
    check('an answer that comes under the lock screen opens nothing, and the welcome is still to be finished', !p.over() && p.path() === '/' && p.w.__gate.useStore.getState().welcome !== 'done' && p.w.sessionStorage.getItem('terramentor-welcome-step') === '1',
        JSON.stringify([!!p.over(), p.path(), p.w.__gate.useStore.getState().welcome, p.w.sessionStorage.getItem('terramentor-welcome-step')]));
    p.close();
}
{
    // locked and opened again before the page the welcome leads to is there
    const p = await wayIn({ reduced: true }), later = p.w.setTimeout, { useStore } = p.w.__gate;
    let locks = 0;
    p.w.setTimeout = function (f, ms, ...a) {
        if (ms === 500 && !locks++) queueMicrotask(() => useStore.getState().lockApp());
        return later.call(this, f, ms, ...a);
    };
    await p.press();
    await p.act(async () => { useStore.setState({ authenticated: true }); await settle(); });
    await p.act(async () => { await new Promise(r => setTimeout(r, 600)); await settle(); });
    check('locked and opened again as it leaves: the welcome is still to be finished, on its step', locks > 0 && !p.home() && useStore.getState().welcome !== 'done' && p.w.sessionStorage.getItem('terramentor-welcome-step') === '1',
        JSON.stringify([locks, !!p.home(), useStore.getState().welcome, p.w.sessionStorage.getItem('terramentor-welcome-step')]));
    p.close();
}
for (const [why, how] of [['motion switched off', { reduced: true }], ['a graphics card too slow for it', { frameMs: 40 }]]) {
    const p = await wayIn(how);
    await p.press();
    check(`${why}: the page opens at the press, with the focus on New course`, !p.over() && p.path() === '/projects' && p.w.document.activeElement === p.home() && p.seen());
    p.close();
}
{
    // y up, in page heights: 0 is the page's lower edge
    const code = (await esbuild.build({ entryPoints: [resolve(root, 'src/components/welcome/water/landing.ts')], bundle: true, write: false, format: 'esm', logLevel: 'silent' })).outputFiles[0].text;
    const { shape, still } = await import(`data:text/javascript,${encodeURIComponent(code)}`), asp = 844 / 390;
    const foot = (bottom, j) => { const f = still(), h = .06; shape(f, { x: 0, y: bottom + h, w: .2, h, r: .02 }, j, asp); return f.B[1] - f.E[3]; };
    for (const [where, bottom] of [['in view', .3], ['on the lower edge', -.06], ['under the fold', -.7]]) {
        check(`New course ${where}: let go, the water still covers the page down to its lower edge`, foot(bottom, 0) < -.1, String(foot(bottom, 0)));
        const way = Array.from({ length: 33 }, (_, i) => foot(bottom, i / 41));
        check('...and its lower edge rises to the button without turning back', way.every((y, i) => !i || y >= way[i - 1] - 1e-9), way.map(y => y.toFixed(2)).join(' '));
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
