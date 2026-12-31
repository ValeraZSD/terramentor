// tools/sync-settings-gates.mjs — Settings → Account & sync, and a self-hosted
// server's /connect page, as a person meets them.
//
// Run:  node tools/sync-settings-gates.mjs
//
// The REAL SyncSettings.tsx and SyncConnectPage.tsx are bundled into jsdom with
// the real English texts (plural forms included); the server is a stub that
// answers each route with the state a case sets, and records what was sent.
// Each case is a fresh page, so the state hook's module-level copy starts empty.
//
// What must hold:
//   - one switch turns sync on; it opens the browser (the computer's POST), and
//     is greyed out where it cannot work (not on the computer, nothing to press);
//   - every state says where it stands in a sentence, with the one press that
//     helps there (Open the page while waiting, the switch itself cancels; two Keep buttons with
//     distinct names, Try now offline, Check for updates when this app is older,
//     Connect again when removed);
//   - a refusal at the click and a hand-over that came back empty say why;
//   - turning it off asks first, and only "Turn off" disconnects;
//   - counts read as English, "1 course", "3 courses";
//   - the kept list shows each item, Dismiss forgets it, and Restore is there
//     only where it works; elsewhere the item says why;
//   - the computers that sync are listed, removed only in the account, and a
//     server without the list shows none;
//   - the section is listed only where it can be used or has something to show;
//   - the welcome offers the sign-in only where this computer can do it, opens
//     nothing before its own button, and says an account has no courses only
//     from a course list read after the copy; an account that could not be
//     asked yet is never shown as an empty library; Today's card about an account
//     comes after a first lesson and, put away, stays away;
//   - the server's own /connect page refuses an incomplete or non-local link,
//     sends Connect to the offer and the browser on to the computer, and
//     Cancel back to the computer with access_denied.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { Script } from 'node:vm';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

let bundle = null;
try {
    bundle = (await esbuild.build({
        stdin: {
            contents: `
                import SyncSettings from './src/components/settings/SyncSettings';
                import SyncConnectPage from './src/components/SyncConnectPage';
                import DetailPanel from './src/components/DetailPanel';
                import WelcomeFlow from './src/components/welcome/WelcomeFlow';
                import AccountCard from './src/components/feed/AccountCard';
                import AiSetupCard from './src/components/feed/AiSetupCard';
                import ArrivingCourses from './src/components/feed/ArrivingCourses';
                import FeedView from './src/components/feed/FeedView';
                import ProjectsGrid from './src/components/ProjectsGrid';
                import AtlasView from './src/components/AtlasView';
                import { refreshSyncState } from './src/hooks/useSyncState';
                import { sectionShown } from './src/components/settings/sections';
                import { useStore } from './src/store';
                import { setReauthHandler } from './src/api';
                import { go } from './src/utils/syncConnectPage';
                import { MemoryRouter } from 'react-router-dom';
                import { createElement as h, act } from 'react'; import { createRoot } from 'react-dom/client';
                go.to = (u) => { window.__went = u; };
                go.reload = () => { window.__reloaded = (window.__reloaded ?? 0) + 1; };
                const mount = (el, what) => {
                    const r = createRoot(el);
                    act(() => r.render(h(MemoryRouter, null, what === 'connect' ? h(SyncConnectPage) : what === 'topic' ? h(DetailPanel) : what === 'welcome' ? h(WelcomeFlow) : what === 'account-card' ? h(AccountCard) : what === 'ai-card' ? h(AiSetupCard) : what === 'today' ? h(ArrivingCourses, null, 'Create your first course') : what === 'courses' ? h(ProjectsGrid) : what === 'feed' ? h(FeedView, { breaks: { data: null, asked: true } }) : what === 'atlas' ? h(AtlasView) : h(SyncSettings, { active: true }))));
                    return r;
                };
                window.__gate = { refreshSyncState, setReauthHandler, mount, act, sectionShown, useStore, toasts: () => useStore.getState().toasts.map(t => t.message) };`,
            resolveDir: root, loader: 'tsx',
        },
        bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
        define: { 'process.env.NODE_ENV': '"development"' },
        loader: { '.css': 'empty', '.svg': 'dataurl', '.json': 'json' },
    })).outputFiles[0].text;
} catch (e) {
    check('the Sync section and the connect page bundle', false, (e.errors || []).map(x => x.text).join('; ') || String(e.message || e));
}

// Read once, run in each page: parsing the whole app again for every one of them took most of this suite's time.
const page = bundle ? new Script(bundle, { filename: 'bundle.js' }) : null;

const settle = async (w) => { for (let i = 0; i < 8; i++) await new Promise(r => w.setTimeout(r, 0)); };

const MASTER = 'https://learn.terramentor.com';
const HOST = 'learn.terramentor.com';
// One instant for the fixtures and for every page's clock (`show`): "2 minutes
// ago" is read against the same now the fixture was written at.
const NOW = Date.parse('2026-12-21T12:00:00Z');
const counts = (courses, topics, cards, files = 0) => ({ courses, topics, cards, reviews: 0, files });
const base = { available: true, onComputer: true, mayPress: true, phase: 'off', defaultMaster: MASTER, isMaster: false,
    connection: null, handover: null, connectError: null, choice: null, firstCopy: null, lastRound: null,
    lastAttemptAt: null, retryAt: null, paused: null, offline: null, error: null, waiting: { lines: 0, inbox: 0 },
    kept: 0, files: null, clockWarning: false, storage: null, notices: [], backup: null };
const connection = { url: `${MASTER}/`, host: HOST, label: 'ana@example.org', name: 'Study PC', connectedAt: '2026-12-20T10:00:00Z' };
const on = (more) => ({ ...base, phase: 'idle', connection, lastRound: { at: NOW - 120_000, sent: 0, accepted: 0, merged: 0, refused: 0, held: 0, pulled: 0, applied: 0, waiting: 0, filesUp: 0, filesDown: 0 }, ...more });

/**
 * A fresh page. `what` is 'sync' (the Settings section) or 'connect' (the
 * server's /connect page at `url`). `routes` maps "METHOD /path" to an answer
 * `{ status, body }` or a body; a function gets the request and returns one.
 */
async function show(what, routes, url = 'http://localhost/settings#sync', layout = null) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>',
        { url, runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    if (layout) {
        // jsdom lays nothing out: every setting row measures `layout.row` wide
        // and every control `layout.control`, as SettingRow reads them.
        const isRow = (el) => /\bjustify-between\b/.test(el.className) && /\bgap-4\b/.test(el.className);
        const isControl = (el) => /\bshrink-0\b|\bw-max\b/.test(el.className) && !!el.parentElement
            && (isRow(el.parentElement) || (!!el.previousElementSibling && isRow(el.previousElementSibling)));
        Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return isRow(this) ? layout.row : 0; } });
        Object.defineProperty(w.HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return isControl(this) ? layout.control : 0; } });
    }
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    if (!w.Headers) w.Headers = Headers;
    w.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    w.IntersectionObserver = w.ResizeObserver;
    const calls = [];
    w.fetch = async (u, init = {}) => {
        const path = new URL(String(u), 'http://localhost').pathname;
        const method = String(init.method || 'GET').toUpperCase();
        let body = null;
        try { body = init.body ? JSON.parse(init.body) : null; } catch { body = init.body; }
        calls.push({ method, path, body, query: new URL(String(u), 'http://localhost').search });
        let a = routes[`${method} ${path}`];
        if (typeof a === 'function') a = await a({ method, path, body });
        if (a === undefined) return new Response(JSON.stringify({ error: 'no route' }), { status: 404, headers: { 'content-type': 'application/json' } });
        const answer = a && typeof a === 'object' && 'status' in a && 'body' in a ? a : { status: 200, body: a };
        return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
    };
    w.console.warn = () => { }; w.console.error = () => { };
    w.Date.now = () => NOW;
    page.runInContext(dom.getInternalVMContext());
    const { mount, act } = w.__gate;
    const r = mount(w.document.getElementById('root'), what);
    await act(async () => { await settle(w); });
    const q = (s) => [...w.document.querySelectorAll(s)];
    const text = () => w.document.body.textContent.replace(/\s+/g, ' ');
    const button = (name) => q('button, a').find(b => (b.getAttribute('aria-label') || b.textContent).trim() === name);
    return {
        w, calls, text, q, button,
        sw: () => w.document.querySelector('[role="switch"]'),
        dialog: () => w.document.querySelector('[role="dialog"]'),
        press: async (el) => { await act(async () => { el.click(); await settle(w); }); },
        type: async (el, value) => {
            await act(async () => {
                const set = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
                set.call(el, value);
                el.dispatchEvent(new w.Event('input', { bubbles: true }));
                await settle(w);
            });
        },
        answer: (key, a) => { routes[key] = a; },
        flush: async () => { await act(async () => { await settle(w); }); },
        sent: (method, path) => calls.filter(c => c.method === method && c.path === path),
        close: () => { act(() => r.unmount()); w.close(); },
    };
}

const STATE = 'GET /api/sync-client/state';

if (bundle) {
    // -----------------------------------------------------------------------
    section('a copy that cannot connect shows nothing');
    {
        const s = await show('sync', { [STATE]: { available: false, onComputer: true, mayPress: true } });
        check('no switch', s.sw() === null);
        check('no text', s.text().trim() === '', s.text());
        s.close();
    }

    section('off, on the computer: one switch, what it does, where to');
    {
        const routes = { [STATE]: { ...base } };
        const s = await show('sync', routes);
        const sw = s.sw();
        check('one switch, off', !!sw && sw.getAttribute('aria-checked') === 'false', sw?.outerHTML.slice(0, 120));
        check('…that can be pressed', !!sw && !sw.disabled);
        check('it is named "Sync with my account"', /Sync with my account/.test(s.text()));
        check('it is marked early access', /Early access/.test(s.text()));
        check('it says where the library goes', s.text().includes(`Your library online at ${HOST}`), s.text());
        check('it says where the copy is and when it is opened', s.text().includes('Your online copy is kept on our server in Germany. We never open it unless you ask us for help or the law requires it.'), s.text());
        check('it says a backup comes first', /a backup of this library is saved on this computer/.test(s.text()));
        // A browser that opened by itself alarmed a reader who was not told it would.
        check('it says turning it on opens the browser', /Turning it on opens your browser, to sign in or create an account\./.test(s.text()), s.text());
        check('a server of one\'s own is offered, folded', /Use a server of your own/.test(s.text()));
        check('nothing is said about the phone here', !/Turn sync on at the computer itself/.test(s.text()));

        section('…turning it on asks the computer to open the browser');
        // The computer's answer to "where is it now?" is held back a moment, as
        // a slow read would be: meanwhile the screen stays on, never off again.
        let release;
        const held = new Promise(r => { release = r; });
        routes['POST /api/sync-client/connect'] = () => {
            routes[STATE] = async () => {
                await held;
                return { ...base, phase: 'waiting', handover: { page: `${MASTER}/connect?state=abc`, host: HOST, startedAt: NOW, expiresAt: NOW + 1_800_000 } };
            };
            return { url: `${MASTER}/connect?state=abc`, opened: true };
        };
        await s.press(sw);
        for (let i = 0; i < 4 && !s.calls.some((c, n) => c.path === '/api/sync-client/state' && n > s.calls.findIndex(x => x.path === '/api/sync-client/connect')); i++) await s.flush();
        await s.flush();
        const sent = s.sent('POST', '/api/sync-client/connect');
        check('one connect, to the default server', sent.length === 1 && sent[0].body?.address === null, JSON.stringify(sent));
        check('…the connect answered, the next read is under way', s.calls.findIndex(x => x.path === '/api/sync-client/connect') < s.calls.map(c => c.path).lastIndexOf('/api/sync-client/state'));
        const between = [s.sw()?.getAttribute('aria-checked'), /Opening your browser/.test(s.text()), s.text().includes(`Your library online at ${HOST}`)].join();
        check('until the computer says where it is, the switch stays on and says what happens', between === 'true,true,false', `${between}: ${s.text()}`);
        release();
        await s.flush();
        check('…then the screen moves on to the browser step', /Finish in your browser/.test(s.text()), s.text());
        s.close();
    }

    section('a default server that is not ours: the line does not say we run it');
    {
        const s = await show('sync', { [STATE]: { ...base, defaultMaster: 'https://sync.example.org' } });
        check('it says whoever runs that server keeps it', s.text().includes('Your online copy is kept on sync.example.org, by whoever runs that server.'), s.text());
        check('…and not that we run it', !/our server|We never open/.test(s.text()), s.text());
        const input = s.q('input[type="url"]')[0];
        if (input) await s.type(input, HOST);
        check('our own address typed there: our line', s.text().includes('Your online copy is kept on our server in Germany.'), s.text());
        s.close();
    }
    {
        // Only the https site is ours: the same name over http gets the plain line.
        const s = await show('sync', { [STATE]: { ...base, defaultMaster: `http://${HOST}` } });
        check('our name over http does not get our site\'s promise', s.text().includes(`Your online copy is kept on ${HOST}, by whoever runs that server.`), s.text());
        s.close();
    }

    section('a server of one\'s own: the typed address is sent and named');
    {
        const routes = { [STATE]: { ...base }, 'POST /api/sync-client/connect': { refused: 'not_a_master' } };
        const s = await show('sync', routes);
        const input = s.q('input[type="url"]')[0];
        check('an address field is there', !!input);
        if (input) await s.type(input, 'learn.example.org');
        check('the line above names the typed server', s.text().includes('Your library online at learn.example.org'), s.text());
        check('…and so does the line on where the copy is', s.text().includes('Your online copy is kept on learn.example.org, by whoever runs that server.'), s.text());
        await s.press(s.sw());
        const sent = s.sent('POST', '/api/sync-client/connect');
        check('the typed address is sent', sent[0]?.body?.address === 'learn.example.org', JSON.stringify(sent));
        check('a refusal says why, with that server\'s name', s.text().includes('No Terramentor server answers at learn.example.org. Check the address.'), s.text());
        check('…and the switch stays off', s.sw()?.getAttribute('aria-checked') === 'false');
        const fold = s.q('details').find(d => /Use a server of your own/.test(d.textContent));
        const field = s.q('input[type="url"]')[0];
        check('…with the address still open in front of them to correct',
            fold?.open === true && field?.value === 'learn.example.org', `${fold?.open} ${field?.value}`);
        s.close();
    }

    section('an address that cannot be read: no server is named as the one that keeps the copy');
    {
        const s = await show('sync', { [STATE]: { ...base }, 'POST /api/sync-client/connect': { refused: 'bad_address' } });
        const line = /Your online copy is kept on/;
        const type = async (v) => { const input = s.q('input[type="url"]')[0]; if (input) await s.type(input, v); };
        check('with no address the line is there', line.test(s.text()), s.text());
        await type('https://[');
        check('while it cannot be read, the line is not', s.q('input[type="url"]')[0]?.value === 'https://[' && !line.test(s.text()), s.text());
        await s.press(s.sw());
        check('…nor after the press is refused', s.sent('POST', '/api/sync-client/connect').length === 1 && !line.test(s.text()), s.text());
        for (const other of ['file:///x', `ftp://${HOST}`]) {
            await type(other);
            check(`nor for ${other}, which is not a web address`, s.q('input[type="url"]')[0]?.value === other && !line.test(s.text()), s.text());
        }
        await type('https://learn.example.org');
        check('corrected: the typed server is named', s.text().includes('Your online copy is kept on learn.example.org, by whoever runs that server.'), s.text());
        await type('  ');
        check('emptied: our server again', s.text().includes('Your online copy is kept on our server in Germany.'), s.text());
        s.close();
    }

    section('refusals at the click say what to do');
    for (const [why, words] of [
        ['offline', 'This computer is offline. Connect to the internet, then try again.'],
        // Busy and down are one thing to the person: not theirs, try later.
        // Each says nothing was changed: readers feared half a connection.
        ['busy', `${HOST} cannot be reached right now, so nothing was changed. Try again in a few minutes.`],
        ['unreachable', `${HOST} cannot be reached right now, so nothing was changed. Try again in a few minutes.`],
        ['no_answer', `${HOST} cannot be reached, so nothing was changed. Check the address, and that this computer is online.`],
    ]) {
        const s = await show('sync', { [STATE]: { ...base }, 'POST /api/sync-client/connect': { refused: why } });
        await s.press(s.sw());
        check(`${why}: "${words}"`, s.text().includes(words), s.text());
        s.close();
    }

    section('a hand-over that came back without a connection says why');
    for (const [why, words] of [
        // "The sign-in link ran out" named a link nobody saw, and readers blamed themselves.
        ['expired', 'Connecting took too long, so it stopped. Nothing was changed. Turn sync on again to start over.'],
        ['busy', `${HOST} cannot be reached right now, so nothing was changed. Try again in a few minutes.`],
        ['cancelled', null],
    ]) {
        const s = await show('sync', { [STATE]: { ...base, connectError: why } });
        if (words) {
            check(`${why}: "${words}"`, s.text().includes(words), s.text());
            // Under the pitch and the server fold it was missed: it comes first.
            check(`${why}: said before anything else under the switch`, s.text().indexOf(words) < s.text().indexOf('Your library online at'), s.text());
        } else check('cancelled in the browser: nothing to say', !/too long|cannot be reached|did not accept|lost its connection/.test(s.text()), s.text());
        s.close();
    }

    section('"Connect again" on a removed computer: a connect that failed says why there too');
    {
        const WORDS = `${HOST} cannot be reached right now, so nothing was changed. Try again in a few minutes.`;
        const s = await show('sync', { [STATE]: on({ phase: 'removed' }), 'POST /api/sync-client/connect': { refused: 'unreachable' } });
        check('nothing is said before the press', !/cannot be reached/.test(s.text()), s.text());
        await s.press(s.button('Connect again'));
        check('refused at the press: said, above what happened to the changes', s.text().includes(WORDS)
            && s.text().indexOf(WORDS) < s.text().indexOf('It was removed in your account'), s.text());
        check('…and Connect again is still there', s.button('Connect again')?.disabled === false);
        s.close();
        const late = await show('sync', { [STATE]: on({ phase: 'removed', connectError: 'expired' }) });
        // The switch there is still on: "turn sync on" led to "Turn off sync?".
        check('the browser came back too late: said, naming the button that is there', late.text().includes('Connecting took too long, so it stopped. Nothing was changed. Press Connect again to start over.')
            && !late.text().includes('Turn sync on'), late.text());
        late.close();
        for (const [why, words] of [['offline', 'This computer lost its connection before it could finish. Press Connect again.'], ['refused', 'The server did not accept this computer. Press Connect again.']]) {
            const x = await show('sync', { [STATE]: on({ phase: 'removed', connectError: why }) });
            check(`…${why}: the same button`, x.text().includes(words) && !x.text().includes('Turn sync on'), x.text());
            x.close();
        }
        const own = await show('sync', { [STATE]: on({ phase: 'removed', connection: { ...connection, url: 'https://learn.example.org/', host: 'learn.example.org' } }), 'POST /api/sync-client/connect': { refused: 'unreachable' } });
        await own.press(own.button('Connect again'));
        check('a server of one\'s own that does not answer is named, not the account\'s', own.text().includes('learn.example.org cannot be reached right now') && !own.text().includes(`${HOST} cannot be reached`), own.text());
        own.close();
    }

    section('read away from the computer while its browser is open: no page to open');
    {
        // The server leaves the address out for every reader but the computer.
        const s = await show('sync', { [STATE]: { ...base, onComputer: false, phase: 'waiting', handover: { page: null, host: HOST, startedAt: NOW, expiresAt: NOW + 1_800_000 } } });
        check('it says where it is finished, not in "your browser"', !s.text().includes('Finish in your browser') && s.text().includes('Finish at the computer itself: its browser is open for the sign-in.'), s.text());
        check('…with no "Open the page", which could not work here', !s.button('Open the page') && !s.text().includes('Press Open the page'), s.text());
        s.close();
    }

    section('the account replaced from another computer, and empty so far');
    {
        const NOTE = 'It holds nothing yet. The other computer may still be sending its library.';
        const s = await show('sync', { [STATE]: { ...base, phase: 'choose', connection, choice: { question: 5, here: counts(1, 4, 1), there: counts(0, 0, 0), replaced: true, arriving: true } } });
        check('the empty side says why it may be empty', s.text().includes(NOTE), s.text());
        const said = s.q('p').find(p => p.textContent.startsWith(NOTE));
        check('…and that waiting is fine', s.text().includes('You can wait: the counts here update by themselves.'), s.text());
        check('…as a warning, not one more grey line', /text-warning/.test(said?.className ?? ''), said?.className ?? 'not found');
        s.close();
        const full = await show('sync', { [STATE]: { ...base, phase: 'choose', connection, choice: { question: 5, here: counts(1, 4, 1), there: counts(2, 4, 1), replaced: true, arriving: true } } });
        check('…one with something in it may be half here: it says that', !full.text().includes(NOTE)
            && full.text().includes('The other computer may still be sending its library.'), full.text());
        full.close();
    }

    section('the account empty, and nobody known to have replaced it');
    {
        const s = await show('sync', { [STATE]: { ...base, phase: 'choose', connection, choice: { question: 5, here: counts(1, 4, 1), there: counts(0, 0, 0), replaced: false, arriving: false } } });
        check('it says the account is empty, not that both have a library or that it was replaced', s.text().includes('The library in your account is empty')
            && !s.text().includes('both have a library') && !s.text().includes('was replaced from another computer'), s.text());
        check('…and speaks of no two libraries to combine', !s.text().includes('cannot be combined') && s.text().includes('Choose which library to keep.'), s.text());
        check('…nor that another computer may be sending', !s.text().includes('may still be sending') && !s.text().includes('You can wait'), s.text());
        s.close();
    }

    section('not on the computer: the switch is the computer\'s');
    {
        const s = await show('sync', { [STATE]: { ...base, onComputer: false, mayPress: true } });
        check('the switch is greyed out', s.sw()?.disabled === true);
        check('it says where to turn it on', /Turn sync on at the computer itself/.test(s.text()), s.text());
        check('no address field', s.q('input[type="url"]').length === 0);
        s.close();
    }

    section('waiting for the browser');
    {
        const page = `${MASTER}/connect?state=abc`;
        const routes = {
            [STATE]: { ...base, phase: 'waiting', handover: { page, host: HOST, startedAt: NOW, expiresAt: NOW + 1_800_000 } },
        };
        routes['POST /api/sync-client/cancel'] = () => (routes[STATE] = { ...base });
        const s = await show('sync', routes);
        check('the switch shows on', s.sw()?.getAttribute('aria-checked') === 'true');
        check('it says to finish in the browser', /Finish in your browser/.test(s.text()));
        check('it names the button to press there', s.text().includes(`Sign in or create an account at ${HOST}, then press Connect this computer.`), s.text());
        // "Open the page here" pointed at a word that is not a link.
        check('a browser that did not open: it names the button beside it', s.text().includes('Your browser did not open? Press Open the page.'), s.text());
        const open = s.button('Open the page');
        check('"Open the page" opens the same page, in a new tab', open?.getAttribute('href') === page && open?.getAttribute('target') === '_blank', open?.outerHTML.slice(0, 160));
        // A Cancel beside the switch was two ways to say one thing: the switch is the way back.
        check('no Cancel button beside it', !s.button('Cancel'), s.q('button, a').map(b => b.textContent.trim()).join('|'));
        check('…the switch can still be pressed', s.sw()?.disabled === false);
        await s.press(s.sw());
        check('turning the switch off stops the hand-over', s.sent('POST', '/api/sync-client/cancel').length === 1);
        check('…without asking first', s.dialog() === null);
        check('…and the switch is off again', s.sw()?.getAttribute('aria-checked') === 'false');
        s.close();
    }

    section('both full: a choice, two buttons that say which');
    {
        const routes = {
            [STATE]: { ...base, phase: 'choose', connection, choice: { question: 5, here: counts(1, 4, 1), there: counts(3, 12, 40, 2), replaced: false, arriving: false } },
            'POST /api/sync-client/choose': { ok: true },
        };
        const s = await show('sync', routes);
        check('it says both have a library', /This computer and your account both have a library/.test(s.text()));
        // "So nothing is lost" beside "the other" being replaced read as a
        // contradiction, and nobody was told the two are not combined.
        check('it says they are not combined, and the other is saved first',
            s.text().includes('They cannot be combined, so choose the one to keep. The other is replaced, and a backup of it is saved first.'), s.text());
        // A reader who wanted to think it over feared the screen would choose for them.
        check('…and that nothing changes until they choose', s.text().includes('Until you choose, nothing changes.'), s.text());
        check('counts read as English (one)', s.text().includes('1 course · 4 topics · 1 card'), s.text());
        check('counts read as English (many, files)', s.text().includes('3 courses · 12 topics · 40 cards · 2 files'), s.text());
        // Two buttons both reading "Keep this one" were a coin flip to every reader.
        const named = (name) => s.q('button').find(b => b.textContent.trim() === name);
        const mine = named("Keep this computer's library"), theirs = named("Keep the account's library");
        check('two Keep buttons that say on their face what they keep', !!mine && !!theirs, s.q('button').map(b => b.textContent.trim()).join('|'));
        check('each says where the other\'s backup goes',
            s.text().includes(`Keeping this one replaces the library in your account; a backup of that one is saved on ${HOST}.`)
            && s.text().includes("Keeping this one replaces this computer's library; a backup of that one is saved on this computer."), s.text());
        // Keeping this computer's replaces the account's: every other computer's
        // next round is refused `master_changed` and asks again (syncDriver `survey`).
        check('keeping this computer\'s says the other computers then ask too', s.text().includes('Other computers on your account then ask which one to keep.'), s.text());
        check('an account nobody is filling: no word about sending', !s.text().includes('may still be sending') && !s.text().includes('You can wait'), s.text());
        check('no "Open" link while choosing', !s.button('Open'));
        if (theirs) await s.press(theirs);
        const sent = s.sent('POST', '/api/sync-client/choose');
        check('the press sends that choice', sent.length === 1 && sent[0].body?.keep === 'account' && sent[0].body?.question === 5, JSON.stringify(sent));
        s.close();
    }

    section('the first copy shows how far it is');
    {
        const s = await show('sync', { [STATE]: { ...base, phase: 'copying', connection, firstCopy: { way: 'up', up: { left: 60, total: 100 }, down: { done: 0, total: 0 } } } });
        const bar = s.q('[role="progressbar"]')[0];
        check('a progress bar at 40 of 100', bar?.getAttribute('aria-valuenow') === '40' && bar?.getAttribute('aria-valuemax') === '100', bar?.outerHTML.slice(0, 200));
        // "40 of 100 items": nobody knew what an item was.
        check('it says what is happening, as a share', /Putting your library online/.test(s.text()) && /40% done/.test(s.text()) && !/items/.test(s.text()), s.text());
        check('it says the app can be used meanwhile', /You can keep using Terramentor meanwhile/.test(s.text()));
        // An address to open before it is all there showed half a library.
        check('no "Your library online" row while it copies', !s.text().includes('Your library online') && !s.button('Open'), s.text());
        s.close();
        const near = await show('sync', { [STATE]: { ...base, phase: 'copying', connection, firstCopy: { way: 'down', up: { left: 0, total: 0 }, down: { done: 999, total: 1000 } } } });
        check('…999 of 1000 reads 99%, never 100% while it still copies', /99% done/.test(near.text()) && !/100%/.test(near.text()), near.text());
        near.close();
    }

    section('the first copy: files after the rows, and a library that waits to be replaced');
    {
        const copy = (more, state = {}) => ({ ...base, phase: 'copying', connection, firstCopy: { way: 'down', replacing: false, files: false, up: { left: 0, total: 0 }, down: { done: 40, total: 100 }, ...more }, ...state });
        // Every row done, a gigabyte of files to go: "100% done" stood there for the whole of it.
        const files = await show('sync', { [STATE]: copy({ way: 'up', files: true, up: { left: 0, total: 100 } }) });
        const bars = files.q('[role="progressbar"]').length;
        check('files on their way: said so, turning, no share and no full bar', files.text().includes('Copying the files…') && !/% done/.test(files.text()) && bars === 0 && files.q('.animate-spin').length === 1, `${files.text()} ${bars}`);
        files.close();
        const KEEP = "This computer's library stays as it is until the whole copy is here. What you change here meanwhile goes only into its backup.";
        const r = await show('sync', { [STATE]: copy({ replacing: true }) });
        check('replacing: this library stays until then, and what a change made now is worth', r.text().includes(KEEP) && r.text().includes('40% done'), r.text());
        check('…and never the plain "keep using it"', !r.text().includes('You can keep using Terramentor meanwhile'), r.text());
        await r.press(r.sw());
        const says = r.dialog()?.textContent ?? '';
        check('…turning it off then: this library is as it was, not half a copy', says.includes("The library from your account is not here yet. This computer's library is as it was.") && !says.includes('holds only part of it'), says);
        r.close();
        // Cut short, no change made here "goes up": it is in the backup, and the screen goes on saying so.
        const FALSE = /go up|they go up|Your changes are kept|your changes wait|waiting to go up|They wait here/;
        for (const [name, more, says] of [
            ['offline', { phase: 'offline', offline: 'offline' }, ['The first copy goes on from where it stopped.', KEEP]],
            ['the server busy', { phase: 'offline', offline: 'later' }, ['The first copy goes on from where it stopped.', KEEP]],
            ['failed', { phase: 'error', error: { kind: 'failed', status: 500 } }, ['The first copy goes on from where it stopped.', KEEP]],
            ['this app older', { phase: 'paused', paused: { refused: 'update_needed', side: 'sender' } }, [`${HOST} runs a newer version. Update this app and the copy goes on.`, KEEP]],
            ['the server older', { phase: 'paused', paused: { refused: 'update_needed', side: 'receiver' } }, [`${HOST} runs an older version. The copy goes on once it is updated.`, KEEP]],
            ['refused', { phase: 'paused', paused: { refused: 'bad_value', side: null } }, [`${HOST} did not answer as expected.`, KEEP]],
            ['removed', { phase: 'removed' }, ["The library from your account is not here yet, and this computer's library is as it was. Connect again and the copy goes on."]],
        ]) {
            const s = await show('sync', { [STATE]: copy({ replacing: true }, { ...more, waiting: { lines: 6, inbox: 0 } }) });
            const t = s.text();
            check(`replacing, ${name}: what happens to this library is still said`, says.every(x => t.includes(x)), t);
            check(`…and nothing here is said to go up`, !FALSE.test(t), t);
            s.close();
        }
        // Just started again: the round that goes on with the copy has not begun.
        const again = await show('sync', { [STATE]: copy({ way: 'down', files: true }, { phase: 'idle' }) });
        check('started again with a copy not done: never "Up to date"', !again.text().includes('Up to date') && again.q('.bg-emerald-500').length === 0, again.text());
        again.close();
        const full = await show('sync', { [STATE]: copy({ way: 'up' }, { phase: 'idle', notices: ['library_full'], waiting: { lines: 6, inbox: 0 } }) });
        check('the library online full during the first copy: it can be opened to make room', full.text().includes('Your library online') && !!full.button('Open'), full.text());
        full.close();
        const plain = await show('sync', { [STATE]: copy({}) });
        check('a computer that held nothing: no such note', !plain.text().includes(KEEP), plain.text());
        plain.close();
        for (const [phase, more] of [['offline', { offline: 'offline' }], ['error', { error: { kind: 'failed', status: null } }]]) {
            const s = await show('sync', { [STATE]: copy({}, { phase, ...more }) });
            check(`cut short, ${phase}: the copy goes on from there`, s.text().includes('The first copy goes on from where it stopped.'), s.text());
            check('…and half a library is not offered to open', !s.text().includes('Your library online') && !s.button('Open'), s.text());
            s.close();
        }
    }

    section('syncing: under way');
    {
        const s = await show('sync', { [STATE]: on({ phase: 'syncing' }) });
        check('it says "Syncing…"', /Syncing…/.test(s.text()), s.text());
        s.close();
    }

    section('connected and up to date');
    {
        const routes = {
            [STATE]: on({ files: { named: 2, here: 2, waiting: 0, local: 0, localReasons: {} } }),
            'POST /api/sync-client/now': { ok: true },
        };
        routes['POST /api/sync-client/disconnect'] = () => (routes[STATE] = { ...base });
        const s = await show('sync', routes);
        check('the switch shows on', s.sw()?.getAttribute('aria-checked') === 'true');
        // The host stood three times on one card; the line that opens the library says it once.
        check('it names the account', s.text().includes('Signed in as ana@example.org') && !s.text().includes(`Signed in as ana@example.org at ${HOST}`), s.text());
        check('"Up to date", with when, in green', /Up to date/.test(s.text()) && /Last synced 2 minutes ago\./.test(s.text()) && s.q('.bg-emerald-500').length === 1, s.text());
        const open = s.button('Open');
        check('"Open" goes to the library online', open?.getAttribute('href') === `${MASTER}/`, open?.outerHTML.slice(0, 120));
        // The reason a person came: the cards on the phone. Nothing said how.
        check('it says the phone opens it too, with the same account',
            s.text().includes(`Open it in any browser, on your phone or tablet too, at ${HOST}: sign in there with the same account.`), s.text());
        // Typing an address on a phone was the step nobody wanted: a code to scan, folded.
        const fold = s.q('details').find(d => /Open it on your phone/.test(d.querySelector('summary')?.textContent ?? ''));
        check('on the computer, a fold "Open it on your phone", closed', !!fold && fold.open === false, s.q('summary').map(x => x.textContent).join('|'));
        check('…holding a code to scan, named as the phone pairing names it', !!fold?.querySelector('svg[role="img"][aria-label="Code to scan with the phone"]'), fold?.innerHTML.slice(0, 200));
        check('…and what to do with it, with the same account', fold?.textContent.includes("Point your phone's camera at this code, then sign in with the same account."), fold?.textContent);
        const now = s.button('Sync now');
        if (now) await s.press(now);
        check('"Sync now" asks for a round', s.sent('POST', '/api/sync-client/now').length === 1);

        section('…turning it off asks first');
        await s.press(s.sw());
        check('a dialog asks', /Turn off sync on this computer\?/.test(s.dialog()?.textContent ?? ''), s.dialog()?.textContent);
        check('…and says each side keeps what it holds', /This computer keeps what it holds now, and so does your account at learn\.terramentor\.com\. Anything not synced yet stays on one side only\./.test(s.dialog()?.textContent ?? ''), s.dialog()?.textContent);
        check('nothing kept: the dialog does not mention the list', !!s.dialog() && !/Kept on this computer/.test(s.dialog()?.textContent ?? ''));
        check('nothing is disconnected yet', s.sent('POST', '/api/sync-client/disconnect').length === 0);
        const keep = [...(s.dialog()?.querySelectorAll('button') ?? [])].find(b => b.textContent.trim() === 'Cancel');
        if (keep) await s.press(keep);
        check('Cancel leaves it on', s.dialog() === null && s.sent('POST', '/api/sync-client/disconnect').length === 0 && s.sw()?.getAttribute('aria-checked') === 'true');
        await s.press(s.sw());
        const off = [...(s.dialog()?.querySelectorAll('button') ?? [])].find(b => b.textContent.trim() === 'Turn off');
        if (off) await s.press(off);
        check('"Turn off" disconnects once', s.sent('POST', '/api/sync-client/disconnect').length === 1);
        check('…and the switch is off', s.sw()?.getAttribute('aria-checked') === 'false');
        s.close();
    }

    section('…turning it off with versions kept here says they go too');
    {
        // Turning sync off drops every sync table, the kept list with them
        // (server/syncChanges.js disableSync), and that list says "kept here
        // so nothing is lost": the dialog says it before the press.
        const kept = [{ id: 3, table: 'flashcards', group: null, reason: 'conflict', detail: null, keptAt: '2026-12-20T09:00:00Z', title: 'ATP', fields: [] }];
        const s = await show('sync', { [STATE]: on({ kept: 1 }), 'GET /api/sync-client/kept': { kept } });
        await s.press(s.sw());
        check('the dialog says the kept list is deleted, and what to do first',
            (s.dialog()?.textContent ?? '').includes('What is listed under Kept on this computer is deleted too. Restore or copy what you need first.'), s.dialog()?.textContent);
        s.close();
    }

    section('…turning it off before the first copy is done says which side holds only part');
    {
        // A first copy cut short leaves part of the library on the side it was
        // going to (the account was replaced, or this computer emptied, first):
        // "stays whole on both" would be false. The copy is unfinished as long
        // as firstCopy is set, in a round or after one that failed.
        const copying = (way, more = {}) => ({ ...base, phase: 'copying', connection, firstCopy: { way, up: { left: 60, total: 100 }, down: { done: 10, total: 100 } }, ...more });
        for (const [name, state, says, never] of [
            ['going up', copying('up'),
                ['Putting your library online is not finished: your account at learn.terramentor.com holds only part of it. This computer keeps the whole library.'],
                ['stays whole on this computer and in your account', 'The backup saved before the first sync']],
            ['coming down, a backup saved', copying('down', { backup: { file: 'Terramentor-before-sync.db', at: NOW } }),
                ['Copying your library to this computer is not finished: this computer holds only part of it. The whole library stays in your account at learn.terramentor.com.',
                    "The backup saved before the first sync is in this library's folder."],
                ['stays whole on this computer and in your account']],
            ['coming down, nothing to back up', copying('down'),
                ['Copying your library to this computer is not finished'],
                ['The backup saved before the first sync']],
            ['the first copy done, files held back for room', on({ files: { named: 5, here: 5, waiting: 0, local: 2, localReasons: { over_plan: 2 } } }),
                ['Anything not synced yet stays on one side only.'],
                ['stays whole on this computer and in your account']],
            ['an edit not sent yet', on({ waiting: { lines: 1, inbox: 0 } }),
                ['Anything not synced yet stays on one side only.'],
                ['stays whole on this computer and in your account']],
            ['files still to come down', on({ files: { named: 5, here: 3, waiting: 2, local: 0, localReasons: {} } }),
                ['Anything not synced yet stays on one side only.'],
                ['stays whole on this computer and in your account']],
            ['two libraries and the question still open, an edit made here', on({ phase: 'choose', waiting: { lines: 1, inbox: 0 }, choice: { question: 1, here: { courses: 1, topics: 4, cards: 1, files: 0 }, there: { courses: 3, topics: 12, cards: 40, files: 2 }, replaced: false, arriving: false } }),
                ['Anything not synced yet stays on one side only.'],
                ['stays whole on this computer and in your account', 'is not finished']],
            ['all sent but one item the account refused', on({ kept: 1, files: { named: 2, here: 2, waiting: 0, local: 0, localReasons: {} } }),
                ['Anything not synced yet stays on one side only.'],
                ['stays whole on this computer and in your account']],
            // Dismissing the kept entry of a refused new item clears the last count of it: the item is still only here.
            ['a refused item dismissed from the kept list, every count at rest', on({ kept: 0, waiting: { lines: 0, inbox: 0 }, files: { named: 2, here: 2, waiting: 0, local: 0, localReasons: {} } }),
                ['Anything not synced yet stays on one side only.'],
                ['stays whole on this computer and in your account']],
            ['a round that failed, nothing counted as waiting', on({ phase: 'offline', offline: 'offline' }),
                ['Anything not synced yet stays on one side only.'],
                ['stays whole on this computer and in your account']],
            ['after a round that failed half way', copying('up', { phase: 'error' }),
                ['Putting your library online is not finished'],
                ['stays whole on this computer and in your account']],
        ]) {
            const s = await show('sync', { [STATE]: state });
            await s.press(s.sw());
            const text = s.dialog()?.textContent ?? '';
            check(`${name}: the dialog asks`, /Turn off sync on this computer\?/.test(text), text);
            for (const line of says) check(`${name}: says "${line.slice(0, 48)}…"`, text.includes(line), text);
            for (const line of never) check(`${name}: never "${line.slice(0, 40)}…"`, !text.includes(line), text);
            s.close();
        }
    }

    section('the code for the phone: only where a phone can use it');
    {
        const phoneFold = (s) => s.q('summary').some(x => /Open it on your phone/.test(x.textContent));
        const bare = await show('sync', { [STATE]: on({ connection: { ...connection, label: null } }) });
        const fold = bare.q('details').find(d => /Open it on your phone/.test(d.textContent));
        check('no account name: the code, without "sign in"', !!fold && fold.textContent.includes("Point your phone's camera at this code.") && !fold.textContent.includes('sign in'), fold?.textContent);
        bare.close();
        // Read on the phone itself, the code is the screen it is on.
        const phone = await show('sync', { [STATE]: on({ onComputer: false }) });
        check('on another device: no code', !phoneFold(phone), phone.text());
        phone.close();
        // A server on this machine: a phone that scans 127.0.0.1 opens itself.
        const local = await show('sync', { [STATE]: on({ connection: { ...connection, url: 'http://127.0.0.1:47110/', host: '127.0.0.1:47110' } }) });
        check('a server at 127.0.0.1: no code', !phoneFold(local), local.text());
        local.close();
        const named = await show('sync', { [STATE]: on({ connection: { ...connection, url: 'http://localhost:3000/', host: 'localhost:3000' } }) });
        check('a server at localhost: no code', !phoneFold(named), named.text());
        named.close();
    }

    section('offline: no address to open');
    {
        // "Open" beside "Offline" was a press that could only fail.
        const s = await show('sync', { [STATE]: on({ phase: 'offline', offline: 'offline' }) });
        check('no "Your library online" row while offline', !s.text().includes('Your library online') && !s.button('Open'), s.text());
        s.close();
    }

    section('each trouble says what happens to the changes, with the one press that helps');
    {
        const cases = [
            ['offline', on({ phase: 'offline', offline: 'offline' }), ['Offline', 'Your changes are kept on this computer and go up when the connection is back.'], 'Try now'],
            ['the server asked to wait', on({ phase: 'offline', offline: 'later' }), [`${HOST} is busy`, 'go up when it answers again'], 'Try now'],
            // `side` is the site's word for who must update (server/syncWire.js
            // checkProtocol): 'sender' is this computer, 'receiver' the site.
            ['this app is older', on({ phase: 'paused', paused: { refused: 'update_needed', side: 'sender' } }), ['Paused until Terramentor is updated', 'Update this app'], 'Check for updates'],
            ['no side named: this app is the one it can update', on({ phase: 'paused', paused: { refused: 'update_needed', side: null } }), ['Paused until Terramentor is updated', 'Update this app'], 'Check for updates'],
            // Rounds go on being tried; Try now is for right after the server was updated.
            ['the server is older', on({ phase: 'paused', paused: { refused: 'update_needed', side: 'receiver' } }), ['Paused until Terramentor is updated', 'runs an older version'], 'Try now'],
            // Readers feared a stranger had the account: it says where it is done.
            ['removed from the account', on({ phase: 'removed' }),
                ['This computer was removed from your account', 'It was removed in your account, on the website or on another of your devices.',
                    'Nothing here was deleted, and changes made here since are kept. Connect again and they go up.'], 'Connect again'],
            // "Sync stopped" beside "Next try at": rounds go on being tried, so it never said stopped.
            ['the server answered with an error', on({ phase: 'error', error: { kind: 'failed', status: 500 }, retryAt: NOW + 60_000 }),
                ['Sync did not finish', `${HOST} answered with an error. Your changes are kept on this computer.`, 'Next try at'], 'Try now'],
            ['something failed on the way', on({ phase: 'error', error: { kind: 'failed', status: null } }),
                ['Sync did not finish', `Something went wrong on the way to ${HOST}. Your changes are kept on this computer.`], 'Try now'],
            // A refusal is not tried again on a clock: no time is promised.
            ['the server turned the changes away', on({ phase: 'paused', paused: { refused: 'bad_value', side: null }, retryAt: NOW + 60_000 }),
                ['Paused', `${HOST} did not accept this computer's changes. They wait here, and nothing is lost. If this keeps happening, update Terramentor.`], 'Try now'],
        ];
        for (const [name, state, words, press] of cases) {
            const s = await show('sync', { [STATE]: state });
            const t = s.text();
            check(`${name}: says ${words.map(x => `"${x}"`).join(' and ')}`, words.every(x => t.includes(x)), t);
            check(`${name}: offers "${press}"`, !!s.button(press));
            check(`${name}: never "Sync stopped"`, !t.includes('Sync stopped'), t);
            if (state.phase === 'paused') check(`${name}: no time for a next try`, !/Next try at/.test(t), t);
            s.close();
        }
    }

    section('changes waiting: what is said about them follows where sync stands');
    {
        // "They go up with the next sync" under "removed" was false: nothing
        // syncs until it is connected again, and the row above says so.
        for (const [phase, more] of [['offline', { offline: 'offline' }], ['error', { error: { kind: 'failed', status: 500 } }]]) {
            const s = await show('sync', { [STATE]: on({ phase, ...more, waiting: { lines: 6, inbox: 0 } }) });
            const t = s.text();
            check(`${phase}: the count is there`, t.includes('6 changes waiting to go up'), t);
            check(`${phase}: no promise of the next sync`, !/go up with the next sync/.test(t), t);
            s.close();
        }
        // Removed, the row above already says the changes are kept and go up on
        // connecting again: a count under it was a second, colder way to say so.
        const gone = await show('sync', { [STATE]: on({ phase: 'removed', waiting: { lines: 6, inbox: 0 } }) });
        check('removed: no count row under it', !gone.text().includes('changes waiting to go up') && !/go up with the next sync/.test(gone.text()), gone.text());
        gone.close();
        // A change made a moment ago is said once, on the state's own line:
        // a second row for it read as a second problem.
        const s = await show('sync', { [STATE]: on({ waiting: { lines: 2, inbox: 0 } }) });
        check('idle: the state says they go up with the next sync', s.text().includes('Last synced 2 minutes ago. 2 changes go up with the next sync.'), s.text());
        check('…and no row of its own for them', !s.text().includes('changes waiting to go up'), s.text());
        // An edit a moment ago is not a problem: grey, not green, not amber.
        check('…and the state is not "Up to date" but "not synced yet", in grey',
            s.text().includes('Some changes are not synced yet') && !s.text().includes('Up to date') && s.q('.bg-mark').length === 1, s.text());
        s.close();
        const one = await show('sync', { [STATE]: on({ waiting: { lines: 1, inbox: 0 } }) });
        check('…one change, in the singular', one.text().includes('1 change goes up with the next sync.'), one.text());
        one.close();
        const full = await show('sync', { [STATE]: on({ waiting: { lines: 4, inbox: 0 }, notices: ['library_full'] }) });
        check('the library online full: the row stays, and says they wait for room',
            full.text().includes('4 changes waiting to go up') && full.text().includes('The library online is full. They go up when there is room.') && !/go up with the next sync/.test(full.text()), full.text());
        full.close();
    }

    section('"Up to date" only when nothing stayed behind');
    {
        // Green "Up to date" over files that stay here, a wrong clock or a
        // kept version was the one complaint every reader made.
        const kept = [{ id: 3, table: 'flashcards', group: null, reason: 'conflict', detail: null, keptAt: '2026-12-20T09:00:00Z', title: 'ATP', fields: [] }];
        for (const [name, more] of [
            ['files only here', { files: { named: 5, here: 5, waiting: 0, local: 3, localReasons: { too_large: 3 } } }],
            ['the clock ahead', { clockWarning: true, waiting: { lines: 1, inbox: 0 } }],
            ['a kept version', { kept: 1 }],
            ['the library online full', { waiting: { lines: 4, inbox: 0 }, notices: ['library_full'] }],
        ]) {
            const s = await show('sync', { [STATE]: on(more), 'GET /api/sync-client/kept': { kept } });
            const t = s.text();
            check(`${name}: "Not everything could sync", never "Up to date"`, t.includes('Not everything could sync') && !t.includes('Up to date'), t);
            check(`${name}: an amber dot, not a green one`, s.q('.bg-amber-500').length >= 1 && s.q('.bg-emerald-500').length === 0);
            // "Listed below" over no list sent every reader looking for one:
            // only the kept list is a list; the other rows say it themselves.
            if (name === 'a kept version') check(`${name}: it points at the list`, t.includes('Last synced 2 minutes ago. What stayed on this computer is listed below.'), t);
            else check(`${name}: no pointer to a list that is not there`, t.includes('Last synced 2 minutes ago.') && !t.includes('listed below'), t);
            s.close();
        }
        // Text a Restore replaced is on the list, and it did sync.
        for (const [kept, keptReplaced, label] of [[1, 1, 'Up to date'], [2, 1, 'Not everything could sync']]) {
            const r = await show('sync', { [STATE]: on({ kept, keptReplaced }), 'GET /api/sync-client/kept': { kept: [] } });
            check(`${kept} on the list, ${keptReplaced} put there by a Restore: "${label}"`, r.text().includes(label) && r.text().includes('listed below') === (kept > keptReplaced), r.text());
            r.close();
        }
        // The clock is the cause of what waits: it comes first.
        const s = await show('sync', { [STATE]: on({ clockWarning: true, waiting: { lines: 3, inbox: 0 }, files: { named: 2, here: 2, waiting: 0, local: 2, localReasons: { too_large: 2 } } }) });
        const t = s.text();
        const at = ['This computer\'s clock is ahead', '2 files only on this computer', '3 changes waiting to go up'].map(x => t.indexOf(x));
        check('the clock row above the files and the changes', at.every(i => i >= 0) && at[0] < at[1] && at[1] < at[2], `${at.join(',')} ${t}`);
        s.close();
        // Files the account holds that did not come down yet (a part that
        // did not arrive this round) are not "up to date" either.
        const d = await show('sync', { [STATE]: on({ files: { named: 4, here: 2, waiting: 2, local: 0, localReasons: {} } }) });
        const dt = d.text();
        check('files still to come down: not "Up to date", and how many, once', !dt.includes('Up to date')
            && dt.split('2 files not on this computer yet').length === 2, dt);
        check('…and not as changes of this computer that did not go', !dt.includes('Some changes are not synced yet'), dt);
        d.close();
        for (const [name, more] of [['with changes to go up', { waiting: { lines: 3, inbox: 0 } }], ['with the clock wrong', { clockWarning: true }]]) {
            const b = await show('sync', { [STATE]: on({ files: { named: 4, here: 2, waiting: 2, local: 0, localReasons: {} }, ...more }) });
            check(`…${name}: a row of their own`, b.text().split('2 files not on this computer yet').length === 2, b.text());
            b.close();
        }
    }

    section('storage, files kept here, changes waiting');
    {
        const s = await show('sync', { [STATE]: on({ storage: { used: 85e6, limit: 100e6 } }) });
        check('85 of 100 MB: nearly full, and what then', /85 MB of 100 MB/.test(s.text()) && /Your account is nearly full/.test(s.text()), s.text());
        // "Storage" beside this computer's own disk read as the disk.
        check('it is named "Online storage"', s.text().includes('Online storage'), s.text());
        s.close();
        const f = await show('sync', { [STATE]: on({ storage: { used: 100e6, limit: 100e6 } }) });
        check('100 of 100 MB: full, and courses still sync', /Your account is full\. New files stay on this computer; your courses and study progress keep syncing\./.test(f.text()), f.text());
        f.close();
        const r = await show('sync', { [STATE]: on({ files: { named: 5, here: 5, waiting: 0, local: 3, localReasons: { too_large: 1, over_plan: 2 } }, waiting: { lines: 1, inbox: 0 } }) });
        const t = r.text();
        check('"3 files only on this computer"', t.includes('3 files only on this computer'), t);
        check('one reason in the singular', t.includes('1 is too large to sync'), t);
        check('one reason in the plural', t.includes('2 wait for room in your account'), t);
        check('one change waiting, in the singular', t.includes('1 change goes up with the next sync.'), t);
        r.close();
    }

    section('the backup before the first sync');
    {
        const file = 'before-sync-2026-12-21T08-58-12-417Z.db';
        const s = await show('sync', { [STATE]: on({ backup: { file: `C:\\data\\${file}`, at: NOW - 600_000 } }) });
        check('it says when and where', s.text().includes("Saved 10 minutes ago in this library's folder."), s.text());
        // Every reader called the name noise, and at a phone's width it took
        // four lines on every screen; the folder holds one before-sync file.
        check('the file\'s name is not shown', !s.text().includes('before-sync-'), s.text());
        check('…and an Open folder button beside it', !!s.button('Open folder'));
        s.close();
    }

    section('the kept list');
    {
        const kept = [
            { id: 7, table: 'flashcards', group: null, reason: 'conflict', detail: null, keptAt: '2026-12-20T09:00:00Z', title: 'Photosynthesis', fields: [{ column: 'front', text: 'What makes ATP?', now: 'Where is ATP made?' }], restore: 'ready' },
            { id: 8, table: 'nodes', group: null, reason: 'gone', detail: null, keptAt: '2026-12-20T09:05:00Z', title: null, fields: [], restore: 'no_text' },
        ];
        const routes = {
            [STATE]: on({ kept: 2 }),
            'GET /api/sync-client/kept': { kept },
            'DELETE /api/sync-client/kept/7': { ok: true },
        };
        const s = await show('sync', routes);
        check('a list headed "Kept on this computer"', /Kept on this computer/.test(s.text()));
        // "Versions your account did not take" lost every reader.
        check('it says what the list holds and what each press does',
            s.text().includes('Text that did not go online or was replaced, kept here so nothing is lost. Restore puts it back into your course, and the text it replaces moves to this list. Dismiss deletes the kept text; your courses stay as they are.'), s.text());
        check('each item says what it is and why', /Photosynthesis/.test(s.text()) && /Changed on another device at the same time/.test(s.text())
            && /Deleted on another device/.test(s.text()), s.text());
        // An item with no text of its own is headed by its kind ("Topic"); the line
        // under it repeating "Topic ·" read as a stutter in the shots.
        const meta = s.q('p').map(p => p.textContent.trim());
        check('a titled item names its kind under the title', meta.some(m => /^Card · .*2026$/.test(m)) && meta.includes('Changed on another device at the same time'), meta.join(' | '));
        check('an item with no title names its kind once', meta.some(m => m.startsWith('Deleted on another device'))
            && !meta.some(m => m.startsWith('Topic · ')), meta.join(' | '));
        check('the kept text can be read', /What makes ATP\?/.test(s.text()));
        // In the column beside the presses, the opened text left a dead strip under them.
        const opened = s.q('details').find(d => /What makes ATP/.test(d.textContent));
        check('…under the whole item, not in the column beside its presses', opened?.parentElement.parentElement?.hasAttribute('data-setting-line') && (opened.parentElement.className.includes('col-span-2') || opened.closest('.flex-col') === opened.parentElement.parentElement), opened?.parentElement.outerHTML.slice(0, 200));
        // Read in the order it is seen: beside the name the presses come first, under it the text does.
        const line = opened?.parentElement.parentElement, stacked = !!line?.querySelector('[data-under-name]');
        const presses = [...(line?.children ?? [])].find(c => /Dismiss/.test(c.textContent) && c !== opened.parentElement);
        check('…and the keyboard reaches both in the order they are seen', !!presses && !!(presses.compareDocumentPosition(opened) & 4) === !stacked, line?.outerHTML.slice(0, 300));
        check('…beside what the course holds now, in one pair', opened?.querySelectorAll('dl').length === 1 && opened.querySelectorAll('dl > div').length === 2 && opened.querySelector('dl').className.includes('auto-fit'), opened?.innerHTML.slice(0, 300));
        const cards = s.q('[data-setting-row]').filter(r => /Dismiss/.test(r.textContent));
        check('each item is a card of its own with a mark of its kind', cards.length === 2 && cards.every(r => r.parentElement.className.includes('gap-stack') && !r.parentElement.className.includes('divide-y'))
            && new Set(cards.map(r => r.querySelector('[aria-hidden] svg')?.innerHTML)).size === 2);
        check('…under the name the card editor gives it, not a column name', s.q('dt').map(d => d.textContent.trim()).join('|') === 'Kept: Question|In your course now', s.q('dt').map(d => d.textContent).join('|'));
        // A Restore replaced text nobody could see before the press.
        check('…with the text the course holds in its place under it', s.q('dd').map(d => d.textContent).join('|') === 'What makes ATP?|Where is ATP made?', s.q('dd').map(d => d.textContent).join('|'));
        check('an item with no text says so', s.text().includes('Your text is not affected, so there is nothing to put back.'), s.text());
        // Refused by the computer: the item comes back, and the screen says so.
        const dismissals = () => s.q('button').filter(b => b.textContent.trim() === 'Dismiss');
        routes['DELETE /api/sync-client/kept/8'] = { status: 500, body: { error: 'locked' } };
        await s.press(dismissals()[1]);
        check('a Dismiss that failed leaves the item and says it did not go through',
            dismissals().length === 2 && s.w.__gate.toasts().some(m => m.includes('That did not go through')), JSON.stringify(s.w.__gate.toasts()));
        const dismiss = dismissals();
        check('a Dismiss per item', dismiss.length === 2, String(dismiss.length));
        // As the computer answers once the item is forgotten.
        routes[STATE] = on({ kept: 1 });
        routes['GET /api/sync-client/kept'] = { kept: [kept[1]] };
        // The kept text may be the only copy left: it goes after a yes, not at one press.
        await s.press(dismiss[0]);
        check('Dismiss asks before it deletes text', s.w.__gate.useStore.getState().confirmDialog?.title === 'Delete the kept text?' && s.sent('DELETE', '/api/sync-client/kept/7').length === 0, String(s.w.__gate.useStore.getState().confirmDialog?.title));
        await s.w.__gate.act(async () => { s.w.__gate.useStore.getState().hideConfirm(false); await settle(s.w); });
        check('…Cancel keeps it', s.sent('DELETE', '/api/sync-client/kept/7').length === 0 && dismissals().length === 2);
        await s.press(dismissals()[0]);
        await s.w.__gate.act(async () => { s.w.__gate.useStore.getState().hideConfirm(true); await settle(s.w); });
        check('Dismiss forgets that item on the computer, named by its number and its time', s.sent('DELETE', '/api/sync-client/kept/7').length === 1
            && s.sent('DELETE', '/api/sync-client/kept/7')[0].query === '?at=2026-12-20T09%3A00%3A00Z', JSON.stringify(s.sent('DELETE', '/api/sync-client/kept/7')));
        check('…and it leaves the list', !/Photosynthesis/.test(s.text()), s.text());
        // The computer numbers kept versions again from the highest left: a
        // new one can take the number an item had when it was dismissed.
        routes['GET /api/sync-client/kept'] = { kept: [{ ...kept[0], title: 'Respiration' }, kept[1]] };
        routes[STATE] = on({ kept: 2 });
        routes['POST /api/sync-client/now'] = { ok: true };
        await s.press(s.button('Sync now'));
        check('a later version under a dismissed item\'s number is listed', /Respiration/.test(s.text()), s.text());
        s.close();
        // A list that could not be read is not an empty list.
        const failing = { [STATE]: on({ kept: 2 }), 'GET /api/sync-client/kept': { status: 500, body: { error: 'locked' } } };
        const f = await show('sync', failing);
        check('a list that did not load says so, and the section stays', /Kept on this computer/.test(f.text()) && f.text().includes('Could not load this list'), f.text());
        check('…with no word about its Dismiss, which is not there', !f.text().includes('Dismiss deletes'), f.text());
        failing['GET /api/sync-client/kept'] = { kept };
        if (f.button('Try again')) await f.press(f.button('Try again'));
        check('…Try again reads it again', /Photosynthesis/.test(f.text()) && !f.text().includes('Could not load this list'), f.text());
        check('…and explains the items now', f.text().includes('Dismiss deletes'), f.text());
        f.close();
        const e = await show('sync', { [STATE]: on({ kept: 0 }), 'GET /api/sync-client/kept': { kept: [] } });
        check('nothing kept: no list', !/Kept on this computer/.test(e.text()));
        e.close();
    }

    section('the computers that sync with the account');
    {
        const same = (label, got, want) => check(label, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
        const AT = '2026-12-21T12:00:00.000Z', DAY = 1440;
        const back = (min) => new Date(NOW - min * 60_000).toISOString();
        const pc = (id, name, min, more = {}) => ({ id, name, current: false, connectedAt: '2026-11-03T10:00:00.000Z', lastSeenAt: back(min), ...more });
        const here = pc(1, 'Study PC', 0, { current: true });
        const LIST = 'GET /api/sync-client/computers';
        const answer = (computers, more = {}) => ({ at: AT, computers, failed: false, ...more });
        const FAILED = { at: null, computers: null, failed: true };
        const rows = (s) => s.q('ul > [data-computer]').map(r => r.textContent.replace(/\s+/g, ' ').trim());
        const removal = (s) => s.q('a').find(a => a.getAttribute('href')?.endsWith('#devices'));
        const s = await show('sync', { [STATE]: on({}), [LIST]: answer([pc(2, 'Laptop', 2), here, pc(3, 'Library PC', 185), pc(4, 'Old PC', 8 * 30.5 * DAY), pc(5, 'laptop', 3 * 365.25 * DAY), pc(6, '', 5 * DAY)]) });
        same('this computer first, then each by name with when it was last active; the day it was connected where the name does not tell', rows(s).join('|'),
            'Study PCThis computer|LaptopActive now · Connected Nov 3, 2026|Library PCActive 3 hours ago|Old PCActive 8 months ago|laptopActive 3 years ago · Connected Nov 3, 2026|Unnamed computerActive 5 days ago · Connected Nov 3, 2026');
        // A lost laptop's key must not end the others: the account's own page does that, signed in.
        const link = removal(s);
        same('removing one is done in the account, one link to its page and no button here', [link?.getAttribute('href'), link?.target, /noopener/.test(link?.rel), s.q('[data-computer] button, [data-computer] a').length], [`${MASTER}/settings#devices`, '_blank', true, 0]);
        const said = s.w.document.getElementById(link?.getAttribute('aria-describedby') ?? '')?.textContent;
        same('…which says that it opens the browser', said, `Opens Devices & security at ${HOST} in your browser. The library on that computer stays there.`);
        s.close();

        const own = { connection: { ...connection, url: 'https://learn.example.org/', host: 'learn.example.org', label: null } };
        for (const [who, more, how] of [['an account', {}, 'sign in with the same account'], ['a server of one\'s own', own, 'enter learn.example.org as the server']]) {
            const x = await show('sync', { [STATE]: on(more), [LIST]: answer([here]) });
            same(`only this computer, ${who}: how another joins, and nothing to remove`, [rows(x).length, x.text().includes(how), !!removal(x)], [1, true, false]);
            x.close();
        }

        // A clock years wrong on this computer: ages are counted on the server's. A time nobody knows is left out.
        const odd = await show('sync', { [STATE]: on(own), [LIST]: { at: '2029-01-01T12:00:00.000Z', computers: [here, pc(2, 'Laptop', 0, { lastSeenAt: '2029-01-01T09:00:00.000Z' }), pc(3, 'Attic', 0, { lastSeenAt: null })], failed: false } });
        same('ages are the server\'s, never guessed', rows(odd).slice(1), ['LaptopActive 3 hours ago', 'Attic']);
        same('a server of one\'s own: the link goes there', removal(odd)?.getAttribute('href'), 'https://learn.example.org/settings#devices');
        odd.close();

        section('…calm where there is no list');
        const older = await show('sync', { [STATE]: on({}), [LIST]: { at: null, computers: null, failed: false } });
        older.w.dispatchEvent(new older.w.Event('focus'));
        await older.flush();
        same('an older server: no heading, no error, asked once', [/Computers that sync|Could not load/.test(older.text()), older.sent('GET', '/api/sync-client/computers').length], [false, 1]);
        older.close();
        for (const [phase, more] of [['off', { connection: null }], ['removed', {}], ['offline', { offline: 'offline' }], ['syncing', { offline: 'offline' }],
            ['copying', { firstCopy: { way: 'up', up: { left: 3, total: 9 }, down: { done: 0, total: 0 } } }],
            ['idle', { firstCopy: { way: 'up', up: { left: 3, total: 9 }, down: { done: 0, total: 0 } } }],
            ['choose', { choice: { question: 1, here: counts(1, 1, 1), there: counts(2, 2, 2), replaced: false, arriving: false } }]]) {
            const x = await show('sync', { [STATE]: on({ phase, ...more }), [LIST]: FAILED });
            same(`${phase}${more.offline ? ' with no connection' : more.firstCopy ? ', first copy not finished' : ''}: no list, and none asked for`, [/Computers that sync/.test(x.text()), x.sent('GET', '/api/sync-client/computers').length], [false, 0]);
            x.close();
        }
        // No room left online holds the first copy open for days: a lost computer cannot wait for that.
        const full = await show('sync', { [STATE]: on({ firstCopy: { way: 'up', up: { left: 3, total: 9 }, down: { done: 0, total: 0 } }, notices: ['library_full'] }), [LIST]: answer([here, pc(2, 'Laptop', 1)]) });
        same('the library online full during the first copy: the list, and removal', [rows(full).length, !!removal(full)], [2, true]);
        full.close();
        // The rows above already say the server answered with an error, also while it is asked again.
        for (const phase of ['error', 'syncing']) {
            const x = await show('sync', { [STATE]: on({ phase, error: { kind: 'failed', status: 500 } }), [LIST]: FAILED });
            same(`sync itself failing (${phase}): one error on the page, not two, and a lost computer can still be removed`, [/Could not load this list/.test(x.text()), !!removal(x)], [false, true]);
            x.close();
        }

        section('…a list that did not load, and one that changes while it is open');
        const routes = { [STATE]: on({}), [LIST]: FAILED };
        const f = await show('sync', routes);
        const focus = async (ms = 0) => { const at = f.w.Date.now(); f.w.Date.now = () => at + ms; f.w.dispatchEvent(new f.w.Event('focus')); await f.flush(); };
        same('it says so, and a lost computer can still be removed', [f.q('[role="status"]').some(e => e.textContent === 'Could not load this list'), !!removal(f)], [true, true]);
        routes[LIST] = answer([here, pc(2, 'Laptop', 1), pc(3, 'Library PC', 185)]);
        await f.press(f.button('Try again'));
        same('…and Try again reads it again', [rows(f).length, f.text().includes('Could not load this list')], [3, false]);
        // Removed on the account's page: gone when the person comes back, however soon.
        routes[LIST] = answer([here, pc(2, 'Laptop', 1)]);
        await focus();
        same('a flick between two windows reads nothing', rows(f).length, 3);
        removal(f).addEventListener('click', e => e.preventDefault());
        await f.press(removal(f));
        await focus();
        same('…but coming back from the account\'s page always does', rows(f).length, 2);
        routes[LIST] = FAILED;
        await focus(10 * 60_000);
        same('a later read that fails keeps the list, its ages counted on', [rows(f)[1], f.text().includes('Could not load')], ['LaptopActive 11 minutes ago', false]);
        // A server that restarts answers once with a page: that is not a server without the list.
        routes[LIST] = { at: null, computers: null, failed: false };
        await focus(20 * 60_000);
        same('one answer without a list, after there was one: the list and removal stay', [rows(f).length, !!removal(f)], [2, true]);
        routes[LIST] = answer([here, pc(2, 'Laptop', 1), pc(3, 'Library PC', 185)]);
        await focus(30 * 60_000);
        same('…and it is still asked for', rows(f).length, 3);
        f.close();
    }

    section('Restore on a kept item');
    {
        const item = (id, title, restore, more) => ({ id, table: 'nodes', group: 'row', reason: 'conflict', detail: null, keptAt: '2026-12-20T09:00:00.000Z', title, fields: [{ column: 'description', text: `text of ${title}` }], restore, ...more });
        const labels = (s, word) => s.q('button').filter(b => b.textContent.trim() === word);
        const one = 'POST /api/sync-client/kept/1/restore';
        const titled = item(1, 'Cells', 'ready');
        titled.fields.unshift({ column: 'title', text: 'Cells' });
        const routes = { [STATE]: on({ kept: 2 }), 'GET /api/sync-client/kept': { kept: [titled, item(2, 'Enzymes', 'ready')] } };
        const s = await show('sync', routes);
        check('a Restore per item, each named by its item', labels(s, 'Restore').map(b => b.getAttribute('aria-label')).join('|') === 'Restore: Cells|Restore: Enzymes');
        // Busy until the computer has answered and the list is read again.
        let answer;
        routes[one] = () => new Promise(r => { answer = r; });
        await s.press(labels(s, 'Restore')[0]);
        // One press greyed the whole list and pushed the buttons aside for a spinner.
        check('while it runs: its own two presses are held, the other item\'s are not',
            labels(s, 'Restore')[0]?.getAttribute('aria-busy') === 'true' && [...labels(s, 'Restore'), ...labels(s, 'Dismiss')].map(b => b.disabled).join() === 'true,false,true,false'
            && s.q('.animate-spin').length === 0);
        const terms = (page) => page.q('dt').map(d => d.textContent.trim()).join('|');
        check('a kept title the name already says is not said again', terms(s) === 'Description|Description', terms(s));
        {
            // Said again where it is all there is, where it would replace another, and
            // where the words are of another field.
            const f = (column, text, now) => ({ column, text, ...(now ? { now } : {}) });
            const own = await show('sync', { [STATE]: on({ kept: 5 }), 'GET /api/sync-client/kept': { kept: [
                item(1, 'Alone', 'ready', { fields: [f('title', 'Alone')] }),
                item(2, 'Renamed', 'ready', { fields: [f('title', 'Renamed', 'Old name'), f('notes', 'n')] }),
                item(3, 'Python', 'ready', { table: 'flashcards', fields: [f('front', 'Python'), f('back', 'Python')] }),
                item(4, null, 'no_text', { table: 'settings', setting: 'speech_rate', fields: [] }),
                item(5, null, 'by_hand', { table: 'settings', setting: 'user_profile', fields: [f('value', 'I am a nurse')] }),
            ] } });
            check('…but is where the reader needs it', terms(own) === 'Title|Kept: Title|In your course now|My notes|Answer|Text', terms(own));
            const row = own.q('[data-setting-row]').find(r => /Setting · /.test(r.textContent) && !/nurse/.test(r.textContent));
            check('a kept setting goes by its name, and is not told about text', !!row && !row.textContent.trim().startsWith('Setting') && !row.textContent.includes('Your text is not affected'), row?.textContent);
            const about = own.q('[data-setting-row]').find(r => /nurse/.test(r.textContent));
            check('the text about you is shown with a Copy and what to do', !!about?.textContent.includes('Copy the text if you need it.') && [...about.querySelectorAll('button')].map(b => b.textContent.trim()).join() === 'Copy,Dismiss', about?.textContent);
        }
        // Where one item has Dismiss, the next must not have Restore under the same finger.
        check('Dismiss is the last press of every item', s.q('button').filter(b => ['Restore', 'Dismiss'].includes(b.textContent.trim())).map(b => b.textContent.trim()).join() === 'Restore,Dismiss,Restore,Dismiss');
        // The count is the same after it: one item went, the text it replaced came.
        routes['GET /api/sync-client/kept'] = { kept: [item(3, 'Cells', 'ready', { reason: 'replaced' }), item(2, 'Enzymes', 'ready')] };
        await s.w.__gate.act(async () => { answer({ ok: true, table: 'nodes', made: false, replaced: true }); await settle(s.w); });
        const sent = s.sent('POST', '/api/sync-client/kept/1/restore');
        check('it was sent once, with the time that names it', sent.length === 1 && sent[0].body?.keptAt === '2026-12-20T09:00:00.000Z', JSON.stringify(sent));
        check('done: the text it replaced is on the list, though the count did not change', s.text().includes('Replaced when you restored another version'), s.text());
        check('…it says what came back', s.w.__gate.toasts().some(m => m === 'Restored “Cells”. The text it replaced is on this list now.'), JSON.stringify(s.w.__gate.toasts()));
        check('…and the presses are open again', labels(s, 'Restore').length === 2 && labels(s, 'Restore').every(b => !b.disabled));
        // The pressed row is gone, and the keyboard's place went with it to the top of the page.
        const at = s.w.document.activeElement;
        check('…and the keyboard goes on from the row that took its place, at what only opens', at?.tagName === 'SUMMARY' && s.q('[data-setting-row]').find(r => r.contains(at))?.textContent.includes('Cells'), at?.outerHTML?.slice(0, 200));
        // Failed: nothing leaves the list.
        routes['POST /api/sync-client/kept/3/restore'] = { status: 500, body: { error: 'disk full' } };
        await s.press(labels(s, 'Restore')[0]);
        check('a Restore that failed leaves the item and says so', labels(s, 'Restore').length === 2 && s.w.__gate.toasts().some(m => m.includes('That did not go through')), JSON.stringify(s.w.__gate.toasts()));
        // Dismissed in another window meanwhile.
        routes['POST /api/sync-client/kept/3/restore'] = { ok: false, why: 'not_listed' };
        routes['GET /api/sync-client/kept'] = { kept: [item(2, 'Enzymes', 'ready')] };
        await s.press(labels(s, 'Restore')[0]);
        check('an item no longer there: said, and the list is read again', s.w.__gate.toasts().some(m => m === 'This item is no longer on the list.') && labels(s, 'Restore').length === 1, JSON.stringify(s.w.__gate.toasts()));
        s.close();

        // Two presses: the first one's read of the list is overtaken by the second's, which is slow.
        {
            const slow = [];
            const r2 = { [STATE]: on({ kept: 2 }), 'GET /api/sync-client/kept': { kept: [item(1, 'Cells', 'ready'), item(2, 'Enzymes', 'ready')] },
                [one]: { ok: true, table: 'nodes', made: false, replaced: false }, 'POST /api/sync-client/kept/2/restore': { ok: true, table: 'nodes', made: false, replaced: false } };
            const d = await show('sync', r2);
            r2['GET /api/sync-client/kept'] = () => new Promise(r => { slow.push(r); });
            await d.press(labels(d, 'Restore')[0]);
            await d.press(labels(d, 'Restore')[1]);
            await d.w.__gate.act(async () => { slow[0]?.({ kept: [item(2, 'Enzymes', 'ready')] }); await settle(d.w); });
            check('two quick Restores: the first item stays held until the newest list is in', slow.length === 2 && labels(d, 'Restore').map(b => b.disabled).join() === 'true,true', `${slow.length} ${labels(d, 'Restore').map(b => b.disabled)}`);
            await d.w.__gate.act(async () => { slow.slice(1).forEach(r => r({ kept: [] })); await settle(d.w); });
            check('…then both are gone', labels(d, 'Restore').length === 0, d.text());
            d.close();
        }

        const why = {
            same: 'Your course already has this text.', deleted: 'This is in Recently deleted. Put it back from there first.',
            topic_first: 'Its topic “Membranes” is on this list too. Restore that first.',
            no_place: 'The course or topic it belongs to is gone. Copy the text if you need it.',
            clock: "Restore works again once this computer's date and time are right and it has synced.",
            by_hand: 'This cannot be put back from here. Copy the text if you need it.',
        };
        const all = { kept: [...Object.keys(why), 'clock'].map((r, i) => item(i + 1, `Item ${r}`, r, r === 'topic_first' ? { topic: 'Membranes' } : {})) };
        const n = await show('sync', { [STATE]: on({ kept: 7 }), 'GET /api/sync-client/kept': all });
        check('where it cannot work there is no Restore, and the item says why', labels(n, 'Restore').length === 0 && Object.values(why).every(x => n.text().includes(x)), n.text());
        // Told to copy the text, readers looked for the button that does it.
        check('…and where it says to copy the text, a Copy does', labels(n, 'Copy').map(b => b.getAttribute('aria-label')).join('|') === 'Copy: Item no_place|Copy: Item by_hand');
        let copied = null;
        n.w.navigator.clipboard = { writeText: async (x) => { copied = x; } };
        await n.press(labels(n, 'Copy')[0]);
        check('…the kept text, and says so', copied === 'text of Item no_place' && n.w.__gate.toasts().includes('Copied'), `${copied} ${n.w.__gate.toasts()}`);
        check('…the wrong clock, which holds every item, is said once', n.text().split(why.clock).length === 2, n.text());
        check('…nor does the list speak of one', !n.text().includes('Restore puts it back'), n.text());
        n.close();
        // "Your course already has this text" is as old as the last read: a round may have changed the course since.
        {
            const r3 = { [STATE]: on({ kept: 1, changes: 1 }), 'GET /api/sync-client/kept': { kept: [item(1, 'Cells', 'same')] }, 'POST /api/sync-client/now': { ok: true }, 'GET /api/projects': [], 'GET /api/settings': {} };
            const d = await show('sync', r3);
            await d.press(labels(d, 'Dismiss')[0]);
            check('Dismiss asks before any text goes, also where the course had it', d.w.__gate.useStore.getState().confirmDialog?.title === 'Delete the kept text?' && d.sent('DELETE', '/api/sync-client/kept/1').length === 0);
            await d.w.__gate.act(async () => { d.w.__gate.useStore.getState().hideConfirm(false); await settle(d.w); });
            r3[STATE] = on({ kept: 1, changes: 2 });
            r3['GET /api/sync-client/kept'] = { kept: [item(1, 'Cells', 'ready')] };
            await d.press(d.button('Sync now'));
            check('a round that changed the course: the list is read again, though its count is the same', labels(d, 'Restore').length === 1, d.text());
            d.close();
        }
        // A removed card of a picture and a sound has no text to show, and Dismiss loses the card all the same.
        for (const state of ['ready', 'topic_first', 'clock', 'deleted']) {
            const d = await show('sync', { [STATE]: on({ kept: 1 }), 'GET /api/sync-client/kept': { kept: [{ ...item(1, null, state), table: 'flashcards', fields: [] }] } });
            await d.press(labels(d, 'Dismiss')[0]);
            check(`Dismiss asks before a card without words goes, which Restore could bring back now or later (${state})`, d.w.__gate.useStore.getState().confirmDialog?.title === 'Delete this card?' && d.sent('DELETE', '/api/sync-client/kept/1').length === 0);
            d.close();
        }
        // The last item goes, and the list with it: the keyboard's place must not go to the top of the page.
        for (const [word, method, path, answered] of [['Restore', 'POST', '/api/sync-client/kept/1/restore', { ok: true, table: 'nodes', made: true, replaced: false }], ['Dismiss', 'DELETE', '/api/sync-client/kept/1', { ok: true }]]) {
            const r4 = { [STATE]: on({ kept: 1 }), 'GET /api/sync-client/kept': { kept: [item(1, 'Cells', 'ready', word === 'Dismiss' ? { fields: [] } : {})] } };
            const d = await show('sync', r4);
            r4[`${method} ${path}`] = () => { r4[STATE] = on({ kept: 0 }); r4['GET /api/sync-client/kept'] = { kept: [] }; return answered; };
            labels(d, word)[0].focus();
            await d.press(labels(d, word)[0]);
            await d.flush();
            const at = d.w.document.activeElement;
            check(`${word} on the last item: the list goes, the keyboard goes on from Sync now`, !d.text().includes('Kept on this computer') && at?.textContent.trim() === 'Sync now', at?.outerHTML?.slice(0, 200));
            d.close();
        }
        // A phone that reads this library: the presses are the computer's.
        const p = await show('sync', { [STATE]: { ...on({ kept: 1 }), onComputer: false, mayPress: false }, 'GET /api/sync-client/kept': { kept: [item(1, 'Cells', 'ready')] } });
        check('a device that may not press reads the text and sees no press, nor a word about one', p.text().includes('text of Cells') && labels(p, 'Restore').length + labels(p, 'Dismiss').length === 0
            && !p.text().includes('Restore puts it back') && !p.text().includes('Dismiss deletes'), p.text());
        p.close();
    }

    section('the state is read again after a first read that failed');
    {
        let reads = 0;
        const s = await show('sync', { [STATE]: () => (++reads === 1 ? { status: 503, body: { error: 'starting' } } : on({})) });
        // The hook asks again after 2 s (useSyncState `UNKNOWN_RETRY_MS`): real time, the page's own timers.
        await new Promise(r => setTimeout(r, 2600));
        await s.flush();
        check('a failed first read is followed by another, and the state shows', reads >= 2 && s.text().includes('Up to date'), `${reads} ${s.text()}`);
        s.close();
    }

    section('rounds that brought changes reload the open screens');
    {
        // Two rounds while the window read nothing: the one that brought rows,
        // then an empty one. `lastRound` names only the empty one; the
        // computer's count of rounds with changes moved.
        const routes = { [STATE]: on({ changes: 1 }), 'POST /api/sync-client/now': { ok: true }, 'GET /api/projects': [], 'GET /api/settings': {} };
        const s = await show('sync', routes);
        check('the first read reloads nothing: the screens show it already', s.sent('GET', '/api/projects').length === 0);
        routes[STATE] = on({ changes: 3, lastRound: { at: NOW - 5_000, sent: 0, accepted: 0, merged: 0, refused: 0, held: 0, pulled: 0, applied: 0, waiting: 0, filesUp: 0, filesDown: 0 } });
        await s.press(s.button('Sync now'));
        check('…a later read after rows came reloads the courses, even when the newest round was empty', s.sent('GET', '/api/projects').length === 1);
        await s.press(s.button('Sync now'));
        check('…and the same count again reloads nothing', s.sent('GET', '/api/projects').length === 1);
        // Settings travel too, and so do the open topic's resources: saving from
        // a settings screen that still shows the old value would send it back.
        s.w.__gate.useStore.setState({ selectedNodeId: 7 });
        const before = [s.sent('GET', '/api/settings').length, s.sent('GET', '/api/nodes/7/resources').length];
        routes[STATE] = on({ changes: 4 });
        await s.press(s.button('Sync now'));
        check('…rows that came read the settings and the open topic\'s resources again',
            [s.sent('GET', '/api/settings').length - before[0], s.sent('GET', '/api/nodes/7/resources').length - before[1]].join() === '1,1', JSON.stringify(s.calls.map(c => c.path)));
        s.close();
    }

    section('…the open course: its new dates, and a read that failed');
    {
        const dated = { id: 1, name: 'Physics', start_date: '2026-12-01', deadline: '2027-02-01' };
        const routes = { [STATE]: on({ changes: 1 }), 'POST /api/sync-client/now': { ok: true }, 'GET /api/projects': [dated], 'GET /api/projects/1/nodes': [], 'GET /api/projects/1/pace': {}, 'GET /api/settings': {} };
        const s = await show('sync', routes);
        const { useStore, act } = s.w.__gate;
        await act(async () => { useStore.setState({ currentProjectId: 1, projects: [{ ...dated, start_date: null, deadline: null }] }); });
        routes[STATE] = on({ changes: 2 });
        await s.press(s.button('Sync now'));
        await s.flush();
        check('dates that came with the round: the pace is read', s.sent('GET', '/api/projects/1/pace').length === 1, JSON.stringify(s.calls.map(c => c.path)));
        routes[STATE] = on({ changes: 3 });
        routes['GET /api/projects/1/nodes'] = { status: 500, body: { error: 'busy' } };
        await s.press(s.button('Sync now'));
        await s.flush();
        const failed = s.sent('GET', '/api/projects/1/nodes').length;
        routes['GET /api/projects/1/nodes'] = [];
        await s.press(s.button('Sync now'));
        await s.flush();
        check('an outline that could not be read is read again with the next look, though nothing new came', s.sent('GET', '/api/projects/1/nodes').length === failed + 1, `${failed}`);
        await s.press(s.button('Sync now'));
        await s.flush();
        check('…and once it is there, not again', s.sent('GET', '/api/projects/1/nodes').length === failed + 1);

        // The settings alone: shown stale, the next save here would send the old value back.
        const reads = (path) => s.sent('GET', path).length;
        const look = async () => { await s.press(s.button('Sync now')); await s.flush(); };
        routes['GET /api/settings'] = { status: 500, body: { error: 'busy' } };
        routes[STATE] = on({ changes: 4 });
        await look();
        let had = reads('/api/settings');
        await look();
        check('settings that could not be read are read again, though all else was', reads('/api/settings') === had + 1, `${had} -> ${reads('/api/settings')}`);
        for (let i = 0; i < 4; i++) await look();
        had = reads('/api/settings');
        await look();
        check('…after a few tries, not with every look', reads('/api/settings') === had, `${had} -> ${reads('/api/settings')}`);
        const clock = s.w.Date.now;
        s.w.Date.now = () => clock() + 61_000;
        await look();
        check('…but a minute later again', reads('/api/settings') === had + 1, `${had} -> ${reads('/api/settings')}`);
        s.w.Date.now = () => clock() + 130_000;
        routes['GET /api/settings'] = {};
        await look();
        check('…and the minute after that, when that one failed too', reads('/api/settings') === had + 2, `${had} -> ${reads('/api/settings')}`);
        s.w.Date.now = () => clock() + 260_000;
        await look();
        check('…and once they are in, no more', reads('/api/settings') === had + 2, `${had} -> ${reads('/api/settings')}`);
        s.close();
    }

    section('a refused status change belongs to the topic it was made on');
    {
        const s = await show('topic', {});
        const { useStore, act } = s.w.__gate;
        const topic = (id, status) => ({ id, project_id: 1, parent_id: null, title: `Topic ${id}`, status, is_note: 0, position: id, children: [], cards: 0 });
        let refuse = null;
        useStore.setState({ tree: [topic(7, 'not_started'), topic(8, 'completed')], currentProjectId: 1, updateNode: () => new Promise((ok) => { refuse = () => ok(false); }) });
        const open = async (id) => { await act(async () => { useStore.setState({ selectedNodeId: id }); }); await s.flush(); };
        const box = () => s.q('[role="combobox"]').find(b => /topic-status-label/.test(b.getAttribute('aria-labelledby')));
        const status = () => [...box().querySelectorAll('span')].filter(e => !e.children.length && !e.closest('[aria-hidden]')).at(-1)?.textContent.trim();
        const complete = async () => { await s.press(box()); await s.press(s.q('[role="option"]').find(o => o.textContent.trim() === 'Completed')); };
        await open(7);
        await complete();
        await open(8);
        check('fixture: the next topic is open, with its own status', status() === 'Completed' && !!refuse, status());
        await act(async () => { refuse(); }); await s.flush();
        check('refused after another topic was opened: that one keeps its status', status() === 'Completed', status());
        await open(7);
        await complete();
        await act(async () => { refuse(); }); await s.flush();
        check('refused while the topic is still open: it goes back to what is stored', status() === 'Not started', status());
        s.close();
    }

    section('a topic renamed on another computer while it is open here');
    {
        const s = await show('topic', {});
        const { useStore, act } = s.w.__gate;
        const topic = (title) => ({ id: 7, project_id: 1, parent_id: null, title, status: 'not_started', is_note: 0, position: 0, children: [], cards: 0 });
        const put = async (title) => { await act(async () => { useStore.setState({ tree: [topic(title)], selectedNodeId: 7, currentProjectId: 1 }); }); await s.flush(); };
        const writes = [];
        let saves = true;
        useStore.setState({ updateNode: async (id, u) => { writes.push(u); return saves; } });
        const name = () => s.q('button[data-row="title"]')[0];
        const field = () => s.q('input[aria-label="Topic title"]')[0];
        const leave = async () => { await act(async () => { field().dispatchEvent(new s.w.FocusEvent('focusout', { bubbles: true })); }); await s.flush(); };
        await put('Waves');
        await put('Waves and sound');
        await s.press(name());
        check('the field opens on the name as it is now', field()?.value === 'Waves and sound', field()?.value);
        await leave();
        check('…and leaving it untouched writes nothing', writes.length === 0, JSON.stringify(writes));
        await s.press(name());
        await put('Waves, sound and light');
        await leave();
        check('renamed there while the field is open and untouched here: the old name is not written back', writes.length === 0, JSON.stringify(writes));
        await s.press(name());
        await s.type(field(), 'Oscillations');
        await leave();
        check('a name typed here is written', writes.length === 1 && writes[0].title === 'Oscillations', JSON.stringify(writes));
        await put('Oscillations');
        saves = false;
        await s.press(name());
        await s.type(field(), 'Damped oscillations');
        await leave();
        await s.press(name());
        check('one that could not be saved is still in the field when it opens again', field()?.value === 'Damped oscillations', field()?.value);
        saves = true;
        await leave();
        check('…and leaving it then saves it', writes.length === 3 && writes[2].title === 'Damped oscillations', JSON.stringify(writes));
        // A slow save that fails after the field was opened again and typed in.
        await put('Damped oscillations');
        let fail;
        useStore.setState({ updateNode: () => new Promise(r => { fail = () => r(false); }) });
        await s.press(name());
        await s.type(field(), 'Beta');
        await leave();
        await s.press(name());
        await s.type(field(), 'Gamma');
        await act(async () => { fail(); });
        await s.flush();
        check('a save that fails late does not write over what was typed since', field()?.value === 'Gamma', field()?.value);
        s.close();
    }

    section('Cancel at the password question is no failure');
    {
        const refused = { status: 403, body: { error: 'Type your password again', reauthRequired: true } };
        const s = await show('sync', { [STATE]: { ...base }, 'POST /api/sync-client/connect': refused });
        s.w.__gate.setReauthHandler(async () => 'cancelled');
        await s.press(s.sw());
        check('in Settings: nothing is said to have gone wrong', s.sent('POST', '/api/sync-client/connect').length === 1 && s.w.__gate.toasts().length === 0, s.w.__gate.toasts().join('|'));
        check('…and the switch is off again', s.sw()?.getAttribute('aria-checked') === 'false');
        s.close();
        const f = await show('sync', { [STATE]: { ...base }, 'POST /api/sync-client/connect': { status: 500, body: { error: 'no' } } });
        await f.press(f.sw());
        check('…a press that did fail says so', f.w.__gate.toasts().includes('That did not go through. Try again.'), f.w.__gate.toasts().join('|'));
        f.close();
    }

    section('a phone reading without the password: the state, no presses');
    {
        const s = await show('sync', { [STATE]: on({ onComputer: false, mayPress: false }) });
        check('the state is shown', /Up to date/.test(s.text()));
        check('the switch is greyed out', s.sw()?.disabled === true);
        check('no Sync now', !s.button('Sync now'));
        // Dimmed with no reason read as broken.
        check('one line says why', s.text().includes("View only: changing sync needs this library's password, or the computer itself."), s.text());
        s.close();
        const c = await show('sync', { [STATE]: on() });
        check('…a line the computer itself never shows', !c.text().includes('View only'), c.text());
        c.close();
    }

    section('checking, after the browser came back');
    {
        // "Looking at both libraries…" was the first a reader heard of two.
        const s = await show('sync', { [STATE]: { ...base, phase: 'checking', connection } });
        check('"Checking your account…"', s.text().includes('Checking your account…') && !/both libraries/.test(s.text()), s.text());
        s.close();
    }

    section('at a phone\'s width, a row with a paragraph puts a wide button under it');
    {
        // "Paused until / Terramentor is / updated" and six lines of text in a
        // column beside "Check for updates". A row with a paragraph keeps its
        // name column at 12rem or puts the control under the whole text; a
        // name with one hint line needs only half the row.
        const paused = on({ phase: 'paused', paused: { refused: 'update_needed', side: 'receiver' } });
        const rowOf = (s, words) => s.q('[data-setting-line]').find(r => r.textContent.includes(words));
        const under = (row) => (row ? !!row.querySelector('[data-under-name]') : null);
        const narrow = await show('sync', { [STATE]: paused }, undefined, { row: 326, control: 140 });
        check('326px row, a 140px button beside a paragraph: under it', under(rowOf(narrow, 'Paused until Terramentor is updated')) === true,
            rowOf(narrow, 'Paused until Terramentor is updated')?.className);
        narrow.close();
        const idle = await show('sync', { [STATE]: on() }, undefined, { row: 326, control: 140 });
        check('…a name with one hint line beside the same button: beside it', under(rowOf(idle, 'Up to date')) === false,
            rowOf(idle, 'Up to date')?.className);
        idle.close();
        const wide = await show('sync', { [STATE]: paused }, undefined, { row: 700, control: 150 });
        check('…a 700px row: beside it', under(rowOf(wide, 'Paused until Terramentor is updated')) === false);
        wide.close();
    }

    section('this library is the server others sync with');
    {
        const s = await show('sync', { [STATE]: { ...base, isMaster: true } });
        check('it says so, and where the computers are', /Other computers sync with this library/.test(s.text()) && /Devices & security/.test(s.text()), s.text());
        check('no switch to connect it elsewhere', s.sw() === null);
        s.close();
    }

    section('the section is listed where it can be used or has something to show');
    {
        const s = await show('sync', { [STATE]: { ...base } });
        const shown = s.w.__gate.sectionShown;
        check('not before the first read', shown('sync', null) === false);
        check('not on a copy that cannot connect', shown('sync', { available: false, onComputer: true, mayPress: true }) === false);
        check('on the computer', shown('sync', { ...base }) === true);
        check('not on a phone while off', shown('sync', { ...base, onComputer: false }) === false);
        check('on a phone once connected', shown('sync', { ...base, onComputer: false, connection }) === true);
        check('other sections are not touched', shown('general', null) === true && shown('library', null) === true);
        s.close();
    }

    // -----------------------------------------------------------------------
    const RETURN = 'http://127.0.0.1:47811/api/sync-client/return';
    const STATE_ID = 'Zt3xQm8yPq2wR4sV6uK9aB';
    const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
    const link = (params) => `http://localhost/connect?${new URLSearchParams(params)}`;
    const good = { return: RETURN, state: STATE_ID, challenge: CHALLENGE, name: 'Study PC', v: '1' };
    const INFO = 'GET /api/sync/connect/info';
    const OFFER = 'POST /api/sync/connect/offer';

    section('the server\'s /connect page: a whole link from a computer on this machine');
    {
        const redirect = `${RETURN}?code=one-time&state=${STATE_ID}`;
        const routes = { [INFO]: { available: true, owner: true, name: 'home-server' }, [OFFER]: { redirect } };
        const s = await show('connect', routes, link(good));
        check('it names the computer', s.text().includes('Study PC'), s.text());
        // "…and this library will stay the same": which library? And it
        // promised a sync where two full libraries bring a choice.
        check('it says what connecting does, naming the library by its address',
            s.text().includes('Study PC will sync with the library at localhost: a change made on one shows on the other.'), s.text());
        check('…and that two full libraries bring a choice', s.text().includes('If both already hold courses, Study PC asks which one to keep.'), s.text());
        const go = s.button('Connect this computer');
        check('one primary "Connect this computer"', !!go);
        check('…that can be pressed', go?.disabled === false);
        check('and a Cancel', !!s.button('Cancel'));
        check('nothing is offered before the press', s.sent('POST', '/api/sync/connect/offer').length === 0);
        if (go) await s.press(go);
        const sent = s.sent('POST', '/api/sync/connect/offer');
        check('the press asks for a code for that computer', sent.length === 1 && sent[0].body?.return === RETURN && sent[0].body?.state === STATE_ID
            && sent[0].body?.challenge === CHALLENGE && sent[0].body?.name === 'Study PC', JSON.stringify(sent));
        check('the browser goes back to the computer with it', s.w.__went === redirect, String(s.w.__went));
        s.close();
    }

    section('…Cancel goes back to the computer, which stops waiting');
    {
        const s = await show('connect', { [INFO]: { available: true, name: 'home-server' } }, link(good));
        const cancel = s.button('Cancel');
        if (cancel) await s.press(cancel);
        const went = s.w.__went ? new URL(s.w.__went) : null;
        check('to the return address, with access_denied and the state', !!went && `${went.origin}${went.pathname}` === RETURN
            && went.searchParams.get('error') === 'access_denied' && went.searchParams.get('state') === STATE_ID, String(s.w.__went));
        check('no code was asked for', s.sent('POST', '/api/sync/connect/offer').length === 0);
        s.close();
    }

    section('…an incomplete or foreign link is not followed');
    for (const [name, params] of [
        ['no parameters', {}],
        ['no challenge', { ...good, challenge: '' }],
        // The server takes a challenge of 32 to 128 characters (server/routes/sync.js).
        ['a challenge shorter than the server takes', { ...good, challenge: 'c'.repeat(20) }],
        ['a return address on another machine', { ...good, return: 'https://attacker.example/api/sync-client/return' }],
        ['a return address with its own query', { ...good, return: `${RETURN}?x=1` }],
    ]) {
        const s = await show('connect', { [INFO]: { available: true, name: 'home-server' }, [OFFER]: { redirect: RETURN } }, link(params));
        check(`${name}: "This link is not complete"`, /This link is not complete/.test(s.text()), s.text());
        check(`${name}: no Connect button`, !s.button('Connect this computer'));
        const cancel = s.button('Cancel');
        if (cancel) await s.press(cancel);
        check(`${name}: the browser is never sent to it`, s.w.__went === undefined || !String(s.w.__went).includes('attacker'), String(s.w.__went));
        s.close();
    }

    section('…a library that syncs with another server takes no computers');
    {
        const s = await show('connect', { [INFO]: { available: false, owner: true, name: 'home-server' } }, link(good));
        // "…so it cannot take computers of its own" was jargon with no way on.
        check('it says so, and what to do instead',
            s.text().includes('This library is itself synced with another Terramentor server, so computers cannot connect to it. Connect your computer to that server instead.'), s.text());
        check('no Connect button', !s.button('Connect this computer'));
        const cancel = s.button('Cancel');
        if (cancel) await s.press(cancel);
        check('Cancel still lets the computer stop waiting', String(s.w.__went ?? '').startsWith(RETURN), String(s.w.__went));
        s.close();
    }

    section('…a page that could not ask its library says what Cancel does');
    {
        const s = await show('connect', { [INFO]: { status: 500, body: { error: 'down' } } }, link(good));
        // "This library did not answer … cancel to go back": Cancel ends the connecting.
        check('it says the page could not load, and what Cancel does',
            s.text().includes('Could not load this page') && s.text().includes('Reload it to try again. Cancel stops connecting, and Terramentor on your computer stays as it was.'), s.text());
        // "Reload it" with no button to do it: a reader on a phone-sized
        // window could not find the browser's own.
        const reload = s.button('Reload');
        check('a Reload button beside Cancel', !!reload && !!s.button('Cancel'), s.q('button').map(b => b.textContent.trim()).join('|'));
        if (reload) await s.press(reload);
        check('…that reloads the page', s.w.__reloaded === 1, String(s.w.__reloaded));
        check('…and goes nowhere else', s.w.__went === undefined, String(s.w.__went));
        s.close();
    }

    section('…an incomplete link sends them back to the button that opens it whole');
    {
        const s = await show('connect', {}, link({}));
        // "Turn sync on again": in the app the switch is still on, waiting.
        // "Open the page from there": from where? The section is named.
        check('"open this page again from Settings, under Account & sync"',
            s.text().includes('Go back to Terramentor on your computer and open this page again from Settings, under Account & sync.'), s.text());
        s.close();
    }

    section('…only the owner gives a computer the library');
    {
        // Known before the press: a red line over a button that still looked usable was a trap.
        const s = await show('connect', { [INFO]: { available: true, owner: false, name: 'home-server' } }, link(good));
        const NOTE = "Connecting a computer needs this library's password, and this browser is not signed in with it.";
        check('the password note shows before any press', s.text().includes(NOTE), s.text());
        check('…and Connect is greyed out', s.button('Connect this computer')?.disabled === true);
        check('…Cancel still works', s.button('Cancel')?.disabled === false);
        s.close();
        // The server says so at the press too (a session that ended meanwhile).
        const late = await show('connect', { [INFO]: { available: true, owner: true, name: 'home-server' }, [OFFER]: { status: 403, body: { refused: 'owner_only' } } }, link(good));
        const go = late.button('Connect this computer');
        if (go) await late.press(go);
        check('refused at the press: the same sentence', late.text().includes(NOTE), late.text());
        check('…the browser stays here', late.w.__went === undefined, String(late.w.__went));
        check('…and Connect is greyed out', late.button('Connect this computer')?.disabled === true);
        late.close();
    }
}

if (bundle) {
    const LIST = 'GET /api/projects', CONNECT = 'POST /api/sync-client/connect', CANCEL = 'POST /api/sync-client/cancel';
    const course = { id: 1, name: 'Spanish A2', status: 'active', card_count: 12 };
    const down = { way: 'down', up: { left: 0, total: 0 }, down: { done: 10, total: 100 } };
    /** The page with its settings and this state read, as the app has them. */
    const open = async (what, state, routes = {}) => {
        const s = await show(what, { [STATE]: state, 'GET /api/settings': {}, 'PUT /api/settings/welcome_done': {}, [LIST]: [], ...routes });
        const read = () => s.w.__gate.act(() => s.w.__gate.refreshSyncState(true));
        await read(); await s.flush();
        return { ...s, h1: () => s.w.document.querySelector('h1')?.textContent,
            now: async (next) => { s.answer(STATE, next); await read(); await s.flush(); } };
    };

    section('the welcome: someone with an account signs in from the first page');
    {
        const s = await open('welcome', { ...base }, { [CONNECT]: { ok: true }, [CANCEL]: { ...base } });
        check('the first page offers it, and says a new learner needs none',
            !!s.button('I already have an account') && s.text().includes('You need no account: your courses are kept on this computer.'), s.text());
        await s.press(s.button('I already have an account'));
        check('the press leads to the sign-in and opens nothing yet', s.h1() === 'Sign in to your account' && s.sent('POST', '/api/sync-client/connect').length === 0, s.h1());
        s.answer(STATE, { ...base, phase: 'waiting', handover: { host: HOST, page: `${MASTER}/connect?x=1` } });
        await s.press(s.button('Open the sign-in page'));
        check('its own button asks the computer to open the browser', s.sent('POST', '/api/sync-client/connect').length === 1);
        check('…and the page waits, with a way to find the browser page', s.text().includes('Finish in your browser') && s.button('Open the page')?.getAttribute('href') === `${MASTER}/connect?x=1`, s.text());
        await s.press(s.button('Back'));
        check('Back cancels the connecting and returns to the first page', s.sent('POST', '/api/sync-client/cancel').length === 1 && s.h1() === 'Welcome to Terramentor', s.h1());
        s.close();
        for (const [name, state] of [['in a browser on another device', { ...base, onComputer: false }], ['on a copy that cannot connect', { available: false, onComputer: true, mayPress: true }]]) {
            const no = await open('welcome', state);
            check(`not offered ${name}`, !no.button('I already have an account') && !/account/.test(no.text()) && !!no.button('Continue'), no.text());
            no.close();
        }
    }

    section('…"no courses yet" only from a course list read after the copy');
    for (const [name, list, last] of [['courses came', [course], 'Your courses are here'], ['an empty account', [], 'This account has no courses yet']]) {
        const s = await open('welcome', { ...base });
        await s.press(s.button('I already have an account'));
        await s.now({ ...base, phase: 'copying', connection, firstCopy: down });
        check(`${name}: while they are copied, they are on their way`, s.h1() === 'Your courses are on their way', s.h1());
        let answer;
        s.answer(LIST, () => new Promise(res => { answer = res; }));
        await s.now(on({}));
        check('…copied, the list still being read: nothing is said of what is there', typeof answer === 'function' && !/no courses yet|courses are here/.test(s.text()), s.text());
        answer(list); await s.flush();
        check(`…then: ${last}`, s.h1() === last && (!list.length || s.text().includes(course.name)), s.text());
        await s.now({ ...on({}), phase: 'syncing' });
        check('…and a later round does not take it back', s.h1() === last, s.h1());
        s.close();
    }
    {
        const s = await open('welcome', { ...base }, { [LIST]: { status: 500, body: { error: 'boom' } } });
        await s.press(s.button('I already have an account'));
        await s.now(on({}));
        check('a list that did not load is not an empty account', !/no courses yet/.test(s.text()) && s.text().includes('Checking your account'), s.text());
        s.close();
    }

    section('…an account that could not be asked yet');
    const early = (phase, more = {}) => ({ ...base, phase, connection, awaiting: true, ...more });
    {
        for (const [phase, more, title] of [['offline', { offline: 'offline' }, 'on their way'], ['error', { error: { kind: 'failed', status: 500 } }, 'on their way'], ['removed', {}, 'not here yet'],
            ['paused', { paused: { refused: 'update_needed', side: 'sender' } }, 'not here yet'], ['checking', {}, 'on their way'], ['idle', {}, 'on their way'], ['syncing', {}, 'on their way']]) {
            const s = await open('today', early(phase, more));
            check(`Today, ${phase}: its courses are ${title}, no first course is asked for`, s.text().includes(`Your courses are ${title}`) && !s.text().includes('Create your first course'), s.text());
            s.close();
        }
        for (const [name, state] of [['no account', { ...base }], ['an account that was asked', on({ awaiting: false })], ['a copy up', on({ awaiting: false, phase: 'copying', firstCopy: { ...down, way: 'up' } })]]) {
            const s = await open('today', state);
            check(`Today, ${name}: the first course is asked for`, s.text() === 'Create your first course', s.text());
            s.close();
        }
        for (const what of ['courses', 'atlas']) {
            const s = await open(what, early('offline', { offline: 'offline' }), { 'GET /api/atlas': { available: false, empty: true, reason: 'no_topics' } });
            await s.w.__gate.act(async () => { s.w.__gate.useStore.setState({ projects: [], projectsLoaded: true }); });
            check(`${what}, account not asked yet: no New course button`, !s.button('New course') && s.text().includes('Your courses are on their way') && !/No courses yet|Nothing to map yet/.test(s.text()), s.text());
            const asked = s.sent('GET', '/api/atlas').length;
            await s.now(on({ awaiting: false }));
            check(`${what}, account asked and empty: New course is there`, !!s.button('New course'), s.text());
            if (what === 'atlas') check('…and the atlas is read again: the courses may be here', s.sent('GET', '/api/atlas').length === asked + 1, `${asked}`);
            s.close();
        }
        {
            const s = await open('atlas', early('offline', { offline: 'offline' }), { 'GET /api/atlas': { available: false, empty: true, reason: 'no_topics' } });
            s.answer('GET /api/atlas', { status: 500, body: { error: 'boom' } });
            await s.now(on({ awaiting: false }));
            check('the atlas could not be read once the courses came: it says so, with Try again', !!s.button('Try again') && !s.text().includes('Nothing to map yet'), s.text());
            let said = '';
            s.answer('GET /api/atlas', async () => { await new Promise(r => setTimeout(r, 0)); said = s.text(); return { status: 500, body: { error: 'boom' } }; });
            await s.press(s.button('Try again'));
            check('…and while it is read again it says so', said.includes('Drawing your atlas'), said);
            check('…also after a press that failed too', !!s.button('Try again') && !s.text().includes('Nothing to map yet'), s.text());
            s.close();
        }
        {
            // The page itself, not only the card in it.
            const s = await open('feed', early('offline', { offline: 'offline' }));
            await s.w.__gate.act(async () => { s.w.__gate.useStore.setState({ loadFeed: async () => { }, projects: [], projectsLoaded: true, feedCards: [], feedHeader: {}, feedLoading: false }); });
            check('the Today page asks for no first course while they are to come', s.text().includes('Your courses are on their way') && !s.text().includes('Create your first course'), s.text());
            await s.now(on({ awaiting: false }));
            check('…and does once the account was asked', s.text().includes('Create your first course'), s.text());
            s.close();
        }
        {
            const refused = { paused: { refused: 'other', side: 'sender' } };
            const s = await open('today', early('paused', refused));
            const button = s.button('Try again');
            await s.press(button);
            await s.now(early('checking'));
            check('Today, Try again pressed: the same button, busy, while the account is asked', !!button && s.button('Try again') === button && button.getAttribute('aria-busy') === 'true' && s.text().includes('Your courses are not here yet'), s.text());
            await s.now(early('paused', refused));
            check('…and free again after the same answer', s.button('Try again')?.getAttribute('aria-busy') !== 'true', s.text());
            await s.now(early('paused', { ...refused, onComputer: false, mayPress: false }));
            check('…a device that may only look: the state, and no button it would be refused', !s.button('Try again') && s.text().includes('Your courses are not here yet'), s.text());
            s.close();
        }
        for (const [phase, more, title, way] of [['paused', { paused: { refused: 'other', side: 'sender' } }, 'Your courses are not here yet', 'Try again'], ['offline', { offline: 'offline' }, 'Your courses are on their way', 'Continue']]) {
            const s = await open('welcome', { ...base });
            await s.press(s.button('I already have an account'));
            await s.now(early(phase, more));
            for (const again of ['checking', 'syncing', 'idle']) {
                await s.now(early(again));
                check(`the welcome, ${phase}, asked again (${again}): it stays as it was`, s.h1() === title && !!s.button(way), `${s.h1()} ${s.text()}`);
            }
            if (way === 'Try again') {
                const idle = s.button(way).getAttribute('aria-busy');
                await s.press(s.button(way));
                await s.now(early('checking'));
                check('…Try again, pressed: busy until the account answers', idle !== 'true' && s.button(way)?.getAttribute('aria-busy') === 'true', s.text());
                await s.now(early(phase, more));
                check('…and free again after the same answer', s.button(way)?.getAttribute('aria-busy') !== 'true', s.text());
            }
            await s.now({ ...base });
            await s.now(early('checking'));
            check('…not over a new sign-in', s.text().includes('Checking your account') && s.h1() !== title, `${s.h1()} ${s.text()}`);
            await s.now(on({ awaiting: false }));
            check('…until the answer', s.h1() === 'This account has no courses yet', s.h1());
            s.close();
        }
        const s = await open('welcome', { ...base });
        await s.press(s.button('I already have an account'));
        await s.now(early('idle'));
        check('the welcome, restarted before the answer: checking, not empty', s.text().includes('Checking your account') && !/no courses yet/.test(s.text()) && s.sent('GET', '/api/projects').length === 0, s.text());
        await s.now(early('offline', { offline: 'offline' }));
        check('…offline: on their way, with the reason', s.h1() === 'Your courses are on their way' && s.text().includes('No internet.'), s.text());
        s.close();
    }

    section('…the first page of a computer that is signed in');
    {
        const s = await open('welcome', on({}));
        check('leads to the account, never to "you need no account"', s.h1() === 'This account has no courses yet' && !/You need no account/.test(s.text()), s.text());
        await s.press(s.button('Continue'));
        check('an empty account goes on to About you', s.h1() === 'About you', s.h1());
        await s.press(s.button('Back'));
        check('…and its Back returns to the account', s.h1() === 'This account has no courses yet', s.h1());
        s.close();
        const own = await open('welcome', { ...base });
        await own.w.__gate.act(async () => { own.w.__gate.useStore.setState({ projects: [course] }); });
        check('not offered over courses made here already', !own.button('I already have an account'), own.text());
        own.close();
    }

    section('…leaving with the account\'s courses');
    {
        const s = await open('welcome', { ...base }, { [LIST]: [course] });
        const store = () => s.w.__gate.useStore.getState();
        await s.press(s.button('I already have an account'));
        await s.now(on({ changes: 0 }));
        s.answer('GET /api/settings', { welcome_done: 'true', about_you_ask: 'false' });
        await s.now(on({ changes: 1 }));
        check('the account\'s own "welcome done" arrives and does not end this one', s.sent('GET', '/api/settings').length > 0 && store().welcome !== 'done' && s.h1() === 'Your courses are here', `${store().welcome} ${s.h1()}`);
        await s.press(s.button('Continue'));
        // The way out waits for the page to change, at most half a second.
        await s.w.__gate.act(async () => { await new Promise(r => setTimeout(r, 700)); });
        check('Continue ends it, saved', store().welcome === 'done' && s.sent('PUT', '/api/settings/welcome_done').length === 1, store().welcome);
        check('…and leaves the account\'s About you answer alone', s.sent('PUT', '/api/settings/about_you_ask').length === 0);
        s.close();
    }

    {
        // A small library is here within one read: its settings come with the first answer that says connected.
        const s = await open('welcome', { ...base, changes: 0 }, { [LIST]: [course] });
        await s.press(s.button('I already have an account'));
        s.answer('GET /api/settings', { welcome_done: 'true' });
        await s.w.__gate.act(async () => { await s.w.__gate.useStore.getState().loadSettings(); });
        check('settings read before the page knows it is connected do not end the welcome', s.w.__gate.useStore.getState().welcome !== 'done', s.w.__gate.useStore.getState().welcome);
        s.close();
        const c = await open('welcome', early('removed'));
        await c.press(c.button('Open Settings'));
        await c.w.__gate.act(async () => { await new Promise(r => setTimeout(r, 700)); });
        check('Open Settings leaves the account\'s About you answer alone', c.sent('PUT', '/api/settings/welcome_done').length === 1 && c.sent('PUT', '/api/settings/about_you_ask').length === 0, JSON.stringify(c.sent('PUT', '/api/settings/about_you_ask')));
        c.close();
    }

    section('Back that could not stop the connecting');
    {
        const s = await open('welcome', { ...base }, { [CANCEL]: { status: 500, body: { error: 'boom' } } });
        await s.press(s.button('I already have an account'));
        await s.now({ ...base, phase: 'waiting', handover: { host: HOST, page: `${MASTER}/connect?x=1` } });
        await s.press(s.button('Back'));
        check('it still leads back', s.h1() === 'Welcome to Terramentor', s.h1());
        await s.now(early('offline', { offline: 'offline' }));
        check('…and finished in the browser after all, the sign-in shows it', s.h1() === 'Your courses are on their way', s.h1());
        s.close();
    }

    section('…where the focus goes, and which server a refusal names');
    {
        const s = await open('welcome', { ...base }, { [CONNECT]: { refused: 'no_answer' } });
        await s.press(s.button('I already have an account'));
        await s.type(s.q('input[type="url"]')[0], 'https://one.example.org');
        await s.press(s.button('Open the sign-in page'));
        await s.type(s.q('input[type="url"]')[0], 'https://two.example.org');
        const told = s.q('[role="status"]').map(e => e.textContent).join(' ');
        check('the refusal names the server that was tried', (told.match(/\w+(?=\.example\.org)/g) ?? []).join() === 'one', told);
        s.button('Open the sign-in page').focus();
        await s.now({ ...base, phase: 'waiting', handover: { host: HOST, page: `${MASTER}/connect?x=1` } });
        check('its button gone, the focus is on the heading', s.w.document.activeElement?.tagName === 'H1', s.w.document.activeElement?.tagName);
        s.close();
    }

    section('Today: courses that came down show without a restart');
    {
        const s = await open('today', on({ changes: 0 }));
        let asked = 0;
        const today = (more) => s.w.__gate.useStore.setState({ loadFeed: async () => { asked++; }, feedLoading: false, ...more });
        today({ feedCards: [], feedHeader: { } });
        await s.now(on({ changes: 1 }));
        check('an empty Today asks for its cards again', asked === 1, String(asked));
        today({ feedCards: [{ id: 1 }], feedHeader: { } });
        await s.now(on({ changes: 2 }));
        check('…one being read is left alone', asked === 1, String(asked));
        // As the store does it: a load that failed resolves, and leaves its reason.
        today({ feedCards: [], feedHeader: { }, loadFeed: async () => { asked++; s.w.__gate.useStore.setState({ feedLoadError: asked === 2 ? new Error('boom') : null }); } });
        await s.now(on({ changes: 3 }));
        await s.now(on({ changes: 3 }));
        check('a feed that did not load is asked for again with the next read', asked === 3, String(asked));
        await s.now(on({ changes: 3 }));
        check('…and not once it has', asked === 3, String(asked));
        today({ feedCards: [], feedHeader: null, feedLoadError: new Error('boom') });
        await s.now(on({ changes: 4 }));
        check('…also where nothing of Today had loaded yet', asked === 4, String(asked));
        s.close();
    }

    section('Today: a model, once the account\'s courses are here');
    {
        const AI = 'GET /api/ai/status', none = { enabled: true, connected: false, available: false, provider: 'ollama', model: '', baseUrl: '' };
        const s = await open('ai-card', on({ awaiting: false }), { [AI]: none });
        await s.w.__gate.act(async () => { s.w.__gate.useStore.setState({ projects: [course] }); });
        check('one line that says the courses are ready', s.text().includes('Your courses are ready to study'), s.text());
        await s.now(early('offline', { offline: 'offline' }));
        check('…and nothing while they are still to come', s.text() === '', s.text());
        s.close();
    }

    section('Today: an account, offered once after a first lesson');
    {
        const PUT = 'PUT /api/settings/account_offer_dismissed', TITLE = 'Study on your phone too';
        const card = (rows, state = { ...base }) => open('account-card', state, { 'GET /api/settings': rows, [PUT]: {} });
        const read = { first_lesson_read_at: '2026-12-20T10:00:00.000Z' };
        const s = await card(read);
        check('it is there after a first lesson', s.text().includes(TITLE), s.text());
        await s.press(s.button('Not now'));
        check('its cross puts it away and saves that', !s.text().includes(TITLE) && s.sent('PUT', '/api/settings/account_offer_dismissed')[0]?.body?.value === 'true', JSON.stringify(s.calls.at(-1)));
        await s.w.__gate.act(async () => { await s.w.__gate.useStore.getState().toasts.at(-1).action.run(); });
        check('Undo brings it back, with the focus on it', s.text().includes(TITLE) && s.w.document.activeElement?.tagName === 'SECTION', s.w.document.activeElement?.tagName);
        s.close();
        for (const [name, rows, state] of [['put away before', { ...read, account_offer_dismissed: 'true' }], ['no lesson read yet', {}], ['already connected', read, on({})],
            ['a server that is not ours', read, { ...base, defaultMaster: 'https://sync.example.org' }]]) {
            const no = await card(rows, state);
            check(`not shown: ${name}`, !no.text().includes(TITLE), no.text());
            no.close();
        }
        for (const [name, after, there] of [['in time', 1000, true], ['late, over a lesson being read', 5000, false]]) {
            const slow = await card(read, { status: 503, body: { error: 'starting' } });
            const at = slow.w.performance.now() + after;
            slow.w.performance.now = () => at;
            await slow.now({ ...base });
            check(`the sync state known ${name}: ${there ? 'shown' : 'not shown'}`, slow.text().includes(TITLE) === there, slow.text());
            slow.close();
        }
        const waited = await card(read, { ...base, phase: 'waiting', handover: { host: HOST, page: `${MASTER}/connect?x=1` } });
        const later = waited.w.performance.now() + 5000;
        waited.w.performance.now = () => later;
        await waited.now({ ...base });
        check('a sign-in that ran out while Today is read brings no card', !waited.text().includes(TITLE), waited.text());
        waited.close();
        const failing = await open('account-card', { ...base }, { 'GET /api/settings': read, [PUT]: { status: 500, body: { error: 'boom' } } });
        await failing.press(failing.button('Not now'));
        check('a cross that could not be saved brings it back', failing.text().includes(TITLE), failing.text());
        failing.close();
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
