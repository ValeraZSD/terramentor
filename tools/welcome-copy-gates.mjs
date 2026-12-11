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
//   7. A server that sets the model itself (the status says `modelFixed`) gets three
//      steps: no model step, whose every button that server refuses, and a summary
//      that sends no one to connect a model in Settings.
// Red on the pre-fix code: 1 (step 1) and 2; 5 and 6 on 88ee6ffa; 7 on c53d4ade.
// No model, no network.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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
            import { MemoryRouter } from 'react-router-dom';
            import { createElement as h, act } from 'react'; import { createRoot } from 'react-dom/client';
            const mount = (el) => {
                const root = createRoot(el);
                act(() => root.render(h(MemoryRouter, null, h(WelcomeFlow))));
                return root;
            };
            window.__gate = { useStore, mount, act };`,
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

const NAMES = ['Welcome', 'About you', 'Connect an AI model', 'set up'];
section('1. no welcome sentence frames memory as loss (every step)');
const screens = [];
for (const step of [0, 1, 2, 3]) {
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

section('7. a server that sets the model itself is not asked for one');
{
    // The server refuses every write to the provider (an extension's
    // settingRefusal) and says so in the status: the model step would be a
    // form whose every button the server turns down.
    const FIXED = { provider: 'openai', model: 'fixed-model-1', enabled: true, available: true, hasApiKey: true, baseUrl: 'https://models.example/v1', modelFixed: true };
    // `status`: the body, or a function giving `{ status, body }`, a promise of
    // one (answered later), or null (pending).
    const fixedPage = (step, status = FIXED) => {
        const w = page((url) => {
            if (url.includes('/api/ai/status')) return typeof status === 'function' ? status() : { status: 200, body: status };
            const b = reply(url);
            return b === null ? null : { status: 200, body: b };
        });
        w.sessionStorage.setItem('terramentor-welcome-step', String(step));
        const { useStore, mount, act } = w.__gate;
        useStore.setState({ appVersion: VERSION });
        const r = mount(w.document.getElementById('root'));
        const text = () => w.document.body.textContent.replace(/\s+/g, ' ');
        const press = async (label) => {
            const b = [...w.document.querySelectorAll('button')].find(x => x.textContent.trim() === label);
            if (!b) return false;
            await act(async () => { b.click(); await settle(); });
            return true;
        };
        const close = () => { act(() => r.unmount()); w.close(); };
        return { w, act, text, press, close };
    };

    const first = fixedPage(0);
    await first.act(async () => { await settle(); });
    check('the first step counts three steps', first.text().includes('1 / 3') && !first.text().includes('1 / 4'), first.text().slice(0, 200));
    check('...and says three, not four', first.text().includes('Three short steps') && !first.text().includes('Four short steps'));
    first.close();

    const about = fixedPage(1);
    await about.act(async () => { await settle(); });
    const pressed = await about.press('Continue');
    const after = about.text();
    check('Continue on About you goes past the model step', pressed && !after.includes('Connect an AI model') && after.includes('3 / 3'), after.slice(0, 240));
    check('...to a summary that names the model the server set, as connected', after.includes("You're set up") && after.includes('fixed-model-1') && !after.includes('Not connected'));
    check('...and tells no one to connect a model in Settings', !after.includes('connect it in Settings'));
    await about.press('Back');
    check('Back from the summary returns to About you', about.text().includes('About you') && about.text().includes('2 / 3'), about.text().slice(0, 200));
    about.close();

    const resumed = fixedPage(2);
    await resumed.act(async () => { await settle(); });
    check('a page reloaded on the model step lands on the summary instead', !resumed.text().includes('Connect an AI model') && resumed.text().includes('3 / 3'), resumed.text().slice(0, 200));
    resumed.close();

    const down = fixedPage(3, { ...FIXED, available: false });
    await down.act(async () => { await settle(); });
    check('a set model that does not answer is not shown as connected, and still no Settings errand', down.text().includes('Nearly there') && !down.text().includes('connect it in Settings'), down.text().slice(0, 300));
    down.close();

    // Before the status answers, nothing that depends on it is drawn.
    for (const [step, words] of [[0, ['1 / 4', '1 / 3']], [2, ['Connect an AI model']], [3, ['Nearly there', 'Not connected', "You're set up"]]]) {
        const waiting = fixedPage(step, () => null);
        await waiting.act(async () => { await settle(); });
        const seen = words.filter(x => waiting.text().includes(x));
        check(`before the status answers, step ${step + 1} shows none of: ${words.join(', ')}`, seen.length === 0, seen.join(', '));
        waiting.close();
    }
    // The status probes the model, so it can take seconds. Continue on About
    // you in that time waits for it: the next step is not known before, and
    // moving on would show an empty card.
    let answerStatus = () => { };
    const late = fixedPage(1, () => new Promise(r => { answerStatus = () => r({ status: 200, body: FIXED }); }));
    await late.act(async () => { await settle(); });
    const pressedEarly = await late.press('Continue');
    check('Continue on About you before the status answers stays on About you', pressedEarly && late.text().includes('About you'), late.text().slice(0, 240));
    await late.act(async () => { answerStatus(); await settle(); });
    check('...and goes on to the summary once the status says the server sets the model', late.text().includes("You're set up") && late.text().includes('3 / 3') && !late.text().includes('Connect an AI model'), late.text().slice(0, 240));
    late.close();
    // A status that takes longer than the welcome waits (3 s) is the usual
    // four steps, as a failed one is; if it then says the server sets the
    // model, the model step gives way to the summary.
    // The model step asks for the status too: answer every ask still open.
    const slowAsks = [];
    const answerSlow = () => slowAsks.splice(0).forEach(r => r({ status: 200, body: FIXED }));
    const slow = fixedPage(1, () => new Promise(r => { slowAsks.push(r); }));
    await slow.act(async () => { await settle(); });
    await slow.act(async () => {
        const b = [...slow.w.document.querySelectorAll('button')].find(x => x.textContent.trim() === 'Continue');
        b.click();
        await new Promise(r => setTimeout(r, 3300));
        await settle();
    });
    check('a status slower than 3 s: Continue on About you goes on to the model step', slow.text().includes('Connect an AI model') && slow.text().includes('3 / 4'), slow.text().slice(0, 240));
    await slow.act(async () => { answerSlow(); await settle(); });
    check('...and when it then says the server sets the model, the summary takes its place', slow.text().includes("You're set up") && !slow.text().includes('Connect an AI model'), slow.text().slice(0, 240));
    slow.close();
    const hidden = fixedPage(0, () => null);
    await hidden.act(async () => { await settle(); });
    const sentence = [...hidden.w.document.querySelectorAll('p')].find(p => /short steps/.test(p.textContent));
    check('before the status answers, the step-count sentence is held invisible', !!sentence && sentence.classList.contains('invisible'), sentence?.className);
    hidden.close();
    const failed = fixedPage(0, () => ({ status: 500, body: { error: 'boom' } }));
    await failed.act(async () => { await settle(); });
    check('a failed status ask is the usual four steps', failed.text().includes('1 / 4') && failed.text().includes('Four short steps'), failed.text().slice(0, 200));
    failed.close();
    const own = fixedPage(0, { ...FIXED, modelFixed: false });
    await own.act(async () => { await settle(); });
    check('a library that chooses its own model still has four steps', own.text().includes('1 / 4') && own.text().includes('Four short steps'));
    own.close();
    const ownModel = fixedPage(2, { ...FIXED, modelFixed: false });
    await ownModel.act(async () => { await settle(); });
    check('...and its model step', ownModel.text().includes('Connect an AI model'));
    ownModel.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
