// tools/settings-nav-gates.mjs — Settings is a list on a phone and a rail on a PC,
// the section is the address, and back goes where a phone user expects.
//
// Run:  node tools/settings-nav-gates.mjs                    (the working tree)
//       node tools/settings-nav-gates.mjs --base origin/main (that ref's Settings.tsx
//                                                             mounted the same way, and its
//                                                             files scanned, to watch the
//                                                             cases fail)
//
// WHY. Settings had five tabs as icon + label chips that wrapped onto two rows at
// 390px: "the design is garbage, really weird" (1 Nov 2026). Every phone settings
// app with millions of users (iOS Settings, Android Settings, WhatsApp, Telegram,
// Google's apps) does the same thing instead: a LIST of sections, each a row with
// what it holds, that opens the section as a page of its own; on a wide window the
// list sits beside the open section (Material's list-detail layout). So:
//   narrow (Settings' own width < TWO_PANE_REM) -> /settings is a list of seven rows;
//       a row PUSHES /settings#<id>, the browser/phone back returns to the list,
//       and the header's arrow goes UP to the list even from a deep link.
//   wide -> a rail beside the section, General when none is named; choosing in the
//       rail REPLACES the address (a split view, no history per click).
//   old addresses (#data, #search) land on the section that holds them now.
// Plus the four smaller items from the same answer: Devices & security holds the
// phone and password, the AI section says whether an AI is connected, the
// OpenRouter sign-in says what it costs, and the widget row sits under "Ready
// before you get there" with a name that says what it does.
//
// The REAL Settings.tsx is bundled into jsdom under a real BrowserRouter; each
// section component is a stub that shows whether it is the visible one. Width is
// Settings' own clientWidth, stubbed per case.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, dirname, join, relative } from 'node:path';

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

/** A file as it is in the working tree, or at BASE; '' when it does not exist there. */
const read = (rel) => {
    if (!BASE) { try { return readFileSync(join(root, rel), 'utf8'); } catch { return ''; } }
    try { return execFileSync('git', ['show', `${BASE}:${rel}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch { return ''; }
};

/** The pages inside a section, in the tree under test. */
const subPages = read('src/components/settings/SubPage.tsx') !== '';

// Every section component, old names included, becomes a stub: a <section> that is
// hidden unless it is the active one, so the gate sees which one is showing.
const stubs = {
    name: 'settings-stubs',
    setup(build) {
        build.onResolve({ filter: /^\.\/settings\/(\w+Settings|settingsSnapshot)$/ }, (args) =>
            ({ path: args.path.split('/').pop(), namespace: 'stub' }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
            loader: 'tsx', resolveDir: root,
            contents: args.path === 'settingsSnapshot'
                ? 'export const useSettingsSnapshot = () => null;'
                // Two sections carry pages inside them, through the app's own parts.
                : subPages && args.path === 'GeneralSettings' ? `
                    import { MainPage, SubPage, SubPageRow } from './src/components/settings/SubPage';
                    export default function S({ active }) { return <section data-stub="GeneralSettings" hidden={!active}>
                        <MainPage active={active}><div id="setting-theme" data-main="general">theme</div><SubPageRow to="colours" /><SubPageRow to="language" value="English" /></MainPage>
                        <SubPage id="colours" active={active}><div id="setting-background">background</div></SubPage>
                        <SubPage id="language" active={active}>languages</SubPage>
                    </section>; }`
                : `export default function S({ active }) { return <section data-stub="${args.path}" hidden={!active}>${args.path}</section>; }`,
        }));
        if (!BASE) return;
        build.onLoad({ filter: /[\\/]src[\\/]components[\\/]Settings\.tsx$/ }, () => ({ contents: read('src/components/Settings.tsx'), loader: 'tsx' }));
        // A base from before the header's arrow could be offered to a page has no
        // appBack.ts: give it one that never takes the press, so the base's own
        // Settings still mounts and each case fails on its own line.
        if (read('src/utils/appBack.ts') === '') {
            build.onResolve({ filter: /^\.\/src\/utils\/appBack$/ }, () => ({ path: 'appBack', namespace: 'stub-appback' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-appback' }, () => ({
                loader: 'ts', resolveDir: root, contents: 'export const offerAppBack = () => false; export const useAppBack = () => {};',
            }));
        }
    },
};

let bundle = null;
try {
    bundle = (await esbuild.build({
        stdin: {
            contents: `
                import Settings from './src/components/Settings';
                import { offerAppBack } from './src/utils/appBack';
                import { BrowserRouter, Routes, Route, useNavigate, useLocation } from 'react-router-dom';
                import { createElement as h, act } from 'react'; import { createRoot } from 'react-dom/client';
                function Spy() { window.__nav = useNavigate(); window.__loc = useLocation(); return null; }
                const App = () => h(BrowserRouter, null, h(Spy), h(Routes, null,
                    h(Route, { path: '/settings', element: h(Settings) }),
                    h(Route, { path: '*', element: h('div', { id: 'elsewhere' }) })));
                const mount = (el) => { const r = createRoot(el); act(() => r.render(h(App))); return r; };
                window.__gate = { mount, act, offerAppBack: typeof offerAppBack === 'function' ? offerAppBack : () => false };`,
            resolveDir: root, loader: 'tsx',
        },
        bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'silent', jsx: 'automatic',
        define: { 'process.env.NODE_ENV': '"development"' },
        loader: { '.css': 'empty', '.svg': 'dataurl' },
        plugins: [stubs],
    })).outputFiles[0].text;
} catch (e) {
    check('the Settings screen and its back-arrow hook bundle', false, (e.errors || []).map(x => x.text).join('; ') || String(e.message || e));
}

const settle = async (w) => { for (let i = 0; i < 6; i++) await new Promise(r => w.setTimeout(r, 0)); };

/** Mount at `url` with Settings `width` px wide. `before` paths are visited first. */
async function show(width, url, before = []) {
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>',
        { url: `http://localhost${before[0] ?? url}`, runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
    w.IS_REACT_ACT_ENVIRONMENT = true;
    w.MessageChannel = MessageChannel;
    w.fetch = () => new Promise(() => { });
    Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', {
        configurable: true,
        get() { return this.hasAttribute('data-settings-root') ? width : 0; },
    });
    w.console.warn = () => { }; w.console.error = () => { };
    w.eval(bundle);
    const { mount, act, offerAppBack } = w.__gate;
    const r = mount(w.document.getElementById('root'));
    await act(async () => { await settle(w); });
    // Arrive the way the app does: by navigation from somewhere else.
    for (const p of [...before.slice(1), ...(before.length ? [url] : [])]) {
        await act(async () => { w.__nav(p); await settle(w); });
    }
    const q = (s) => [...w.document.querySelectorAll(s)];
    const s = {
        w, act,
        hash: () => w.location.hash,
        path: () => w.location.pathname,
        depth: () => w.history.length,
        // The router's own position in the history; length alone cannot tell a
        // step back from a push after one.
        idx: () => w.history.state?.idx,
        focused: () => w.document.activeElement,
        type: async (hash) => {
            await act(async () => {
                w.history.pushState(null, '', `/settings${hash}`);
                w.dispatchEvent(new w.PopStateEvent('popstate', { state: null }));
                await settle(w);
            });
        },
        frame: async () => { await act(async () => { await new Promise(r => w.setTimeout(r, 60)); await settle(w); }); },
        rows: () => q('[data-row][data-section]'),
        tabs: () => q('[data-tab][data-section]'),
        subs: () => q('[data-subpage]').filter(e => !e.closest('[hidden]')).map(e => e.dataset.subpage),
        main: () => q('[data-main]').filter(e => !e.closest('[hidden]')).length === 1,
        opener: (id) => q(`[data-opens="${id}"]`).find(e => !e.closest('[hidden]')),
        scroller: () => w.document.querySelector('[data-settings-root]'),
        paneTitle: () => w.document.querySelector('[data-subpage-title]')?.textContent.trim(),
        up: () => w.document.querySelector('[data-up]'),
        visible: () => q('[data-stub]').filter(e => !e.hidden).map(e => e.dataset.stub),
        title: () => w.document.querySelector('h1')?.textContent.trim(),
        press: async (el) => { await act(async () => { el.click(); await settle(w); }); },
        back: async () => { await act(async () => { w.history.back(); await settle(w); }); },
        appBack: async () => { let took; await act(async () => { took = offerAppBack(); await settle(w); }); return took; },
        close: () => { act(() => r.unmount()); w.close(); },
    };
    return s;
}

const PHONE = 390, PC = 1200;
const SEVEN = ['general', 'accessibility', 'learning', 'ai', 'web', 'devices', 'library'];

if (bundle) {
    // -----------------------------------------------------------------------
    section('a phone opens Settings on a LIST of the seven sections');
    {
        const s = await show(PHONE, '/settings');
        const rows = s.rows();
        check('seven rows, in order', JSON.stringify(rows.map(r => r.dataset.section)) === JSON.stringify(SEVEN),
            JSON.stringify(rows.map(r => r.dataset.section)));
        check('no tab rail on a phone', s.tabs().length === 0, `${s.tabs().length} tabs`);
        check('no section is open under the list', s.visible().length === 0, JSON.stringify(s.visible()));
        const ai = rows.find(r => r.dataset.section === 'ai');
        check('a row says what the section holds, not only its name',
            !!ai && /Connect an AI/.test(ai.textContent), ai?.textContent);
        const dev = rows.find(r => r.dataset.section === 'devices');
        check('the phone and the password have a section of their own', !!dev && /password/i.test(dev.textContent), dev?.textContent);
        check('the page title is Settings', s.title() === 'Settings', s.title());
        check('the list is a named navigation landmark', rows.length > 0 && rows.every(r => r.closest('nav[aria-label]')));

        section('…a row opens its section as a page, and back returns to the list');
        const depth = s.depth();
        if (ai) await s.press(ai);
        check('the address is /settings#ai', s.path() === '/settings' && s.hash() === '#ai', `${s.path()}${s.hash()}`);
        check('it is a NEW history entry (the phone\'s back has somewhere to go)', s.depth() === depth + 1, `${depth} -> ${s.depth()}`);
        check('only that section shows', JSON.stringify(s.visible()) === '["AISettings"]', JSON.stringify(s.visible()));
        check('the list is gone', s.rows().length === 0);
        check('the title is the section\'s name', s.title() === 'AI & Models', s.title());
        check('focus moves to that title (the row pressed is gone; focus must not fall to the body)',
            s.focused()?.tagName === 'H1', s.focused()?.tagName);
        await s.back();
        check('the browser/phone back returns to the list', s.hash() === '' && s.rows().length === 7, `${s.hash()} rows=${s.rows().length}`);
        check('…with no section left open', s.visible().length === 0, JSON.stringify(s.visible()));
        check('…and focus on the row just left', s.focused()?.dataset?.section === 'ai',
            `${s.focused()?.tagName} ${s.focused()?.dataset?.section ?? ''}`);

        section('…the header arrow on a section goes UP to the list');
        const web = s.rows().find(r => r.dataset.section === 'web');
        if (web) await s.press(web);
        const d2 = s.depth();
        const i2 = s.idx();
        const took = await s.appBack();
        check('the arrow is taken by Settings', took === true);
        check('it lands on the list', s.hash() === '' && s.rows().length === 7, `${s.hash()} rows=${s.rows().length}`);
        check('by going back, not by stacking another entry', s.depth() === d2 && s.idx() === i2 - 1,
            `length ${d2} -> ${s.depth()}, index ${i2} -> ${s.idx()}`);
        const tookOnList = await s.appBack();
        check('on the list the arrow is the header\'s own (Settings does not hold it)', tookOnList === false);
        s.close();
    }

    section('a link from elsewhere straight into a section, on a phone');
    {
        const s = await show(PHONE, '/settings#devices', ['/projects']);
        check('the section opens', JSON.stringify(s.visible()) === '["DevicesSettings"]', JSON.stringify(s.visible()));
        const depth = s.depth();
        const took = await s.appBack();
        check('the arrow goes up to the list, not back out of Settings', took === true && s.path() === '/settings' && s.hash() === '' && s.rows().length === 7,
            `${s.path()}${s.hash()} rows=${s.rows().length}`);
        check('…replacing the deep link, so the history keeps no dead step', s.depth() === depth, `${depth} -> ${s.depth()}`);
        await s.back();
        check('then the phone\'s back leaves Settings for where the reader came from', s.path() === '/projects', s.path());
        s.close();
    }

    section('an address typed or bookmarked by hand');
    {
        // Typed into the bar after the page loaded: a new entry with no router
        // state, so its key is "default", the same as the first load's.
        const s = await show(PHONE, '/settings');
        await s.type('#library');
        check('#library opens Library & about', JSON.stringify(s.visible()) === '["LibrarySettings"]', JSON.stringify(s.visible()));
        await s.type('#data');
        check('an old name typed in (#data) is rewritten to #library, not only shown', s.hash() === '#library'
            && JSON.stringify(s.visible()) === '["LibrarySettings"]', `${s.hash()} ${JSON.stringify(s.visible())}`);
        s.close();
    }
    {
        // Straight after the load, so both entries carry the key "default" (the
        // rewrite above would have given the entry a fresh one).
        const s = await show(PHONE, '/settings#ai');
        const field = s.w.document.createElement('div');
        field.id = 'setting-embeddings';
        s.w.document.querySelector('[data-stub="AISettings"]')?.appendChild(field);
        await s.type('#ai/embeddings');
        await s.frame();
        check('#ai/embeddings typed in opens AI & Models and flashes that setting',
            JSON.stringify(s.visible()) === '["AISettings"]' && field.classList.contains('setting-flash'),
            `${JSON.stringify(s.visible())} flash=${field.classList.contains('setting-flash')}`);
        check('…then the setting leaves the address, which is the page it is on now (#jobs)', s.hash() === '#jobs', s.hash());
        s.close();
    }
    {
        // A row inside a closed Collapse is laid out but `inert`: the jump
        // lands on the row holding it (the model waits for a connection).
        const s = await show(PC, '/settings#ai');
        const doc = s.w.document;
        const page = doc.querySelector('[data-stub="AISettings"]');
        const holder = doc.createElement('div'); holder.id = 'setting-ai-connections';
        const shut = doc.createElement('div'); shut.setAttribute('inert', '');
        const inner = doc.createElement('div'); inner.id = 'setting-ai-model';
        shut.appendChild(inner); page?.append(holder, shut);
        await s.type('#ai/ai-model');
        await s.act(async () => { await new Promise(r => s.w.setTimeout(r, 1300)); });
        check('a row inside an inert Collapse is passed over for the row holding it',
            holder.classList.contains('setting-flash') && !inner.classList.contains('setting-flash'),
            `holder=${holder.classList.contains('setting-flash')} inner=${inner.classList.contains('setting-flash')}`);
        s.close();
    }
    {
        // Focus goes to a control that is drawn: a hidden file input ahead of
        // the buttons is skipped, and a row of links is a row of controls.
        const s = await show(PC, '/settings#library');
        const doc = s.w.document;
        const page = doc.querySelector('[data-stub="LibrarySettings"]');
        const row = doc.createElement('div'); row.id = 'setting-import-export';
        const file = doc.createElement('input'); file.type = 'file';
        file.checkVisibility = () => false;
        const exportBtn = doc.createElement('button'); exportBtn.textContent = 'Export';
        const importBtn = doc.createElement('button'); importBtn.textContent = 'Import';
        let firstFocused = null;
        for (const el of [file, exportBtn, importBtn]) el.addEventListener('focus', () => { firstFocused ??= el; });
        row.append(file, exportBtn, importBtn);
        const links = doc.createElement('div'); links.id = 'setting-source-code';
        const link = doc.createElement('a'); link.href = 'https://example.invalid/'; link.textContent = 'Source';
        links.append(link);
        page?.append(row, links);
        await s.type('#library/import-export');
        await s.frame();
        check('a jump skips a hidden control and focuses the first one drawn', firstFocused === exportBtn,
            firstFocused ? `${firstFocused.tagName} ${firstFocused.type ?? ''}` : 'nothing focused');
        await s.type('#library/source-code');
        await s.frame();
        check('a row holding only a link focuses that link', s.focused() === link, s.focused()?.tagName);
        s.close();
    }
    {
        const s = await show(PC, '/settings#ai');
        await s.type('#search');
        check('on a PC too: #search typed in is rewritten to #web', s.hash() === '#web'
            && JSON.stringify(s.visible()) === '["WebSettings"]', `${s.hash()} ${JSON.stringify(s.visible())}`);
        s.close();
    }

    // -----------------------------------------------------------------------
    section('a PC shows a rail beside the section');
    {
        const s = await show(PC, '/settings');
        const tabs = s.tabs();
        check('seven tabs, in order', JSON.stringify(tabs.map(t => t.dataset.section)) === JSON.stringify(SEVEN),
            JSON.stringify(tabs.map(t => t.dataset.section)));
        check('no phone list on a PC', s.rows().length === 0);
        check('General is open and marked current', JSON.stringify(s.visible()) === '["GeneralSettings"]'
            && tabs[0]?.getAttribute('aria-current') === 'page', JSON.stringify(s.visible()));
        const depth = s.depth();
        const web = tabs.find(t => t.dataset.section === 'web');
        if (web) await s.press(web);
        check('the rail opens Web & research at #web', s.hash() === '#web' && JSON.stringify(s.visible()) === '["WebSettings"]',
            `${s.hash()} ${JSON.stringify(s.visible())}`);
        check('…REPLACING the address (back leaves Settings, it does not replay the rail)', s.depth() === depth, `${depth} -> ${s.depth()}`);
        check('the title stays Settings', s.title() === 'Settings', s.title());
        const took = await s.appBack();
        check('the header arrow is not taken on a PC', took === false);
        s.close();
    }

    // -----------------------------------------------------------------------
    // What is long or rare is a page INSIDE its section, one row down, with an
    // address of its own (`#colours`): the same moves as list -> section, one
    // level deeper, on both shapes.
    section('a page inside a section, on a phone');
    {
        const s = await show(PHONE, '/settings');
        const press = async (el) => { if (el) await s.press(el); return !!el; };
        await press(s.rows().find(r => r.dataset.section === 'general'));
        check('the section shows its own rows, no inner page', s.main() && s.subs().length === 0, JSON.stringify(s.subs()));
        if (s.scroller()) s.scroller().scrollTop = 300;
        const depth = s.depth();
        check('a row opens the inner page', await press(s.opener('colours')) && s.hash() === '#colours', s.hash());
        check('…as a NEW history entry', s.depth() === depth + 1, `${depth} -> ${s.depth()}`);
        check('only that page shows, inside its section', JSON.stringify(s.subs()) === '["colours"]' && !s.main()
            && JSON.stringify(s.visible()) === '["GeneralSettings"]', `${JSON.stringify(s.subs())} main=${s.main()}`);
        check('the title is the page\'s name', s.title() === 'Colours and background', s.title());
        check('focus moves to that title', s.focused()?.tagName === 'H1', s.focused()?.tagName);
        check('it opens at its top', s.scroller()?.scrollTop === 0, String(s.scroller()?.scrollTop));
        await s.back();
        check('the phone\'s back returns to the section', s.hash() === '#general' && s.main() && s.subs().length === 0, s.hash());
        check('…where the reader left it', s.scroller()?.scrollTop === 300, String(s.scroller()?.scrollTop));
        check('…with focus on the row just left', s.focused()?.dataset?.opens === 'colours', s.focused()?.tagName);
        await press(s.opener('language'));
        const i = s.idx();
        const took = await s.appBack();
        check('the header arrow goes up ONE level, by going back', took === true && s.hash() === '#general' && s.idx() === i - 1, `${s.hash()} ${i} -> ${s.idx()}`);
        const took2 = await s.appBack();
        check('…and once more to the list', took2 === true && s.hash() === '' && s.rows().length === 7, s.hash());
        s.close();
    }
    section('a link straight to a page inside a section');
    {
        const s = await show(PHONE, '/settings#language', ['/projects']);
        check('the page opens', JSON.stringify(s.subs()) === '["language"]' && s.title() === 'Interface language', `${JSON.stringify(s.subs())} ${s.title()}`);
        const depth = s.depth();
        await s.appBack();
        check('the arrow goes up to its section, not out of Settings', s.path() === '/settings' && s.hash() === '#general' && s.main(), `${s.path()}${s.hash()}`);
        await s.appBack();
        check('…then to the list', s.path() === '/settings' && s.hash() === '' && s.rows().length === 7, `${s.path()}${s.hash()}`);
        check('…keeping no dead step in the history', s.depth() === depth, `${depth} -> ${s.depth()}`);
        await s.back();
        check('then back leaves Settings for where the reader came from', s.path() === '/projects', s.path());
        s.close();
    }
    {
        // A link made while the row was still on the section itself.
        const s = await show(PHONE, '/settings#general/background', ['/projects']);
        await s.frame();
        check('an old link to a row that moved opens the page it is on now', s.hash() === '#colours' && JSON.stringify(s.subs()) === '["colours"]',
            `${s.hash()} ${JSON.stringify(s.subs())}`);
        check('…and flashes the row', !!s.w.document.getElementById('setting-background')?.classList.contains('setting-flash'));
        await s.back();
        check('…in one history entry', s.path() === '/projects', s.path());
        s.close();
    }
    section('a page inside a section, on a PC');
    {
        const s = await show(PC, '/settings');
        const row = s.opener('colours');
        const depth = s.depth();
        if (row) await s.press(row);
        check('the row opens the page beside the rail', s.hash() === '#colours' && JSON.stringify(s.subs()) === '["colours"]', s.hash());
        check('…as a history entry: back returns to the section', s.depth() === depth + 1, `${depth} -> ${s.depth()}`);
        check('the rail still marks the section it is in', s.tabs().find(t => t.dataset.section === 'general')?.getAttribute('aria-current') === 'page');
        check('the page is named over the pane, and the window stays Settings', s.paneTitle() === 'Colours and background' && s.title() === 'Settings', `${s.paneTitle()} / ${s.title()}`);
        check('focus moves to the page\'s name', s.focused()?.hasAttribute('data-subpage-title') === true, s.focused()?.tagName);
        check('a button names the way up', /General/.test(s.up()?.textContent ?? ''), s.up()?.textContent);
        if (s.up()) await s.press(s.up());
        check('…and takes it', s.subs().length === 0 && s.main() && s.depth() === depth + 1, s.hash());
        check('…with focus on the row just left', s.focused()?.dataset?.opens === 'colours', s.focused()?.tagName);
        if (s.opener('language')) await s.press(s.opener('language'));
        const general = s.tabs().find(t => t.dataset.section === 'general');
        if (general) await s.press(general);
        check('the lit rail item returns to the section from its inner page', s.subs().length === 0 && s.main(), `${s.hash()} ${JSON.stringify(s.subs())}`);
        if (s.opener('language')) await s.press(s.opener('language'));
        const took = await s.appBack();
        check('the header arrow on an inner page goes up there too', took === true && s.main(), s.hash());
        s.close();
    }

    section('addresses from before the six sections');
    for (const [old, now, stub] of [['#data', '#library', 'LibrarySettings'], ['#search', '#web', 'WebSettings']]) {
        const s = await show(PC, `/settings${old}`);
        check(`${old} lands on ${now}`, s.hash() === now && JSON.stringify(s.visible()) === JSON.stringify([stub]),
            `${s.hash()} ${JSON.stringify(s.visible())}`);
        s.close();
    }
    {
        // A name every object answers to is not an old section.
        const s = await show(PC, '/settings#constructor');
        check('#constructor is no section: General shows, the address is left alone', s.hash() === '#constructor'
            && JSON.stringify(s.visible()) === '["GeneralSettings"]', `${s.hash()} ${JSON.stringify(s.visible())}`);
        s.close();
    }
}

// ---------------------------------------------------------------------------
section('the layout branches on Settings\' own width, never the viewport');
{
    const src = read('src/components/Settings.tsx');
    check('no sm:/md:/lg:/xl: breakpoint in Settings.tsx', src !== '' && !/\b(sm|md|lg|xl):/.test(src), (src.match(/\b(sm|md|lg|xl):[\w-]+/) || [])[0]);
    check('it measures its own element (useElementWidth)', /useElementWidth\(/.test(src));
    const layout = read('src/components/Layout.tsx');
    check('the header back arrow offers the press to the page first (offerAppBack)', /offerAppBack\(\)/.test(layout));
}

section('every link into Settings names a section that exists');
{
    // The two old names are rewritten; the pages inside a section have addresses too.
    const { SETTINGS_SUBPAGES = {} } = await import('../server/settingsIndex.js');
    const ids = new Set([...SEVEN, ...Object.keys(SETTINGS_SUBPAGES), 'data', 'search']);
    const clash = Object.keys(SETTINGS_SUBPAGES).filter(id => SEVEN.includes(id) || id === 'data' || id === 'search');
    check('no page inside a section takes a section\'s address', clash.length === 0, clash.join(', '));
    const files = [];
    const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) { if (f !== 'locales') walk(p); } else if (/\.(tsx?|mjs)$/.test(f)) files.push(p); } };
    walk(join(root, 'src'));
    const bad = [];
    for (const f of files) {
        const text = read(relative(root, f).replace(/\\/g, '/'));
        for (const m of text.matchAll(/\/settings#([a-z-]+)/g)) if (!ids.has(m[1])) bad.push(`${relative(root, f)}: #${m[1]}`);
    }
    check('no /settings#<x> with an unknown x', bad.length === 0, bad.join(', '));
    check('the exposed-server banner sends the reader to Devices & security',
        /navigate\(['"]\/settings#devices['"]\)/.test(read('src/components/ExposedBanner.tsx')));
}

section('the phone and the password live in Devices & security');
{
    const dev = read('src/components/settings/DevicesSettings.tsx');
    check('Devices & security renders Other devices and the password', /<OtherDevices\b/.test(dev) && /<SecuritySettings\b/.test(dev));
    const lib = read('src/components/settings/LibrarySettings.tsx');
    check('Library & about holds the version (About), not the devices', /<AboutSection\b/.test(lib) && !/<OtherDevices\b/.test(lib));
    const about = lib.match(/<SubPageRow\s+to="about"[\s\S]*?\n\s*\/>/)?.[0] ?? '';
    check('…its row says the version without being opened, above the records', /value=\{/.test(about) && lib.indexOf(about) < lib.search(/<SubPageRow\s[^>]*\bto="records"/), about);
}

section('the AI section says whether an AI is connected');
{
    const ai = read('src/components/settings/AISettings.tsx');
    const status = ai.slice(ai.indexOf('id="ai-connection-state"'));
    check('a status line beside Connections', ai.includes('id="ai-connection-state"') && /role="status"/.test(status.slice(0, 200)));
    check('it says "Not connected yet" when nothing is', /tr\("Not connected yet"\)/.test(ai));
    check('it names the provider when connected', /tr\("Connected: \{\{name\}\}", \{ name: connectionName \}\)/.test(ai));
    check('before the list is read it says nothing (no false "Not connected yet")', /SavedConnection \| null \| undefined/.test(ai));
    // A connection is listed but not yet checked (status null, or a settings
    // load that failed): "Connected" there would be a claim nobody tested.
    const statusLine = ai.slice(ai.indexOf('const connectionState ='), ai.indexOf('const aiSwitch'));
    check('the row that opens the connections says it too, so the section answers without a press', /to="connections" hint=\{connectionState/.test(ai));
    const nullAt = statusLine.search(/connectionStatus === null \? null/);
    check('before the connection is checked it says nothing, not "Connected"',
        nullAt > 0 && nullAt < statusLine.indexOf('tr("Connected: {{name}}"'));
}

section('the OpenRouter sign-in says what it costs');
{
    const dlg = read('src/components/settings/connections/AddConnectionDialog.tsx');
    check('one plain line on credit, per-model prices and free models', /OpenRouter has no subscription: you add credit on openrouter\.ai/.test(dlg) && /a few are free, with a daily limit/.test(dlg));
    // The link under the key field says it (tools/ai-key-limit-gates.mjs reads
    // where it goes); the paragraph no longer repeats it.
    check('…and how to cap spending', /limitLinkOf\(kind\)/.test(dlg) && /"Set a spending limit at \{\{site\}\}"/.test(dlg));
}

section('the widget row is a "ready before you get there" choice, named for what it does');
{
    const feed = read('src/components/settings/FeedSettingsPanel.tsx');
    const { SETTINGS_SUBPAGES } = await import('../server/settingsIndex.js');
    const ahead = feed.slice(feed.indexOf("if (page === 'ahead')"), feed.indexOf('heading={tr("How much at once")}'));
    check('the row is on the page "Ready before you get there"', SETTINGS_SUBPAGES.ahead.label === 'Ready before you get there' && ahead.includes("boolRow('feed_widgets'"));
    check('…and that page is the one Learning opens under that name', /<SubPage id="ahead"[^>]*>\s*<FeedSettingsPanel page="ahead"/.test(read('src/components/settings/LearningSettings.tsx')));
    check('its name says it builds ahead', feed.includes(`tr("Build a topic's widget ahead of time")`));
    check('the old name is gone', !feed.includes('tr("Interactive widgets in lessons")'));
}

section('SearXNG and the search keys are behind "Advanced search"');
{
    const web = read('src/components/settings/WebAnswersSection.tsx');
    const adv = web.indexOf('title={tr("Advanced search")}');
    check('an Advanced search disclosure', adv > 0);
    check('the SearXNG field is inside it', adv > 0 && web.indexOf('searxngInputRef}', adv) > adv);
    const head = adv > 0 ? web.slice(adv, web.indexOf('>', web.indexOf('flushBody', adv))) : '';
    check('folded, the row says when an engine or a key in it is set (an "In use" aside)',
        /aside=\{[^}]*searxngUrl[\s\S]*searchKeySaved[\s\S]*tr\("In use"\)/.test(head));
}

// "So many things here before we get to the actual setting on each page … we
// shouldn't name each obvious by the end of 2026 thing. Users are not dumb"
// (1 Nov 2026, with a photo of AI & Models: a title, "Every change saves
// automatically.", a caption, a two-line intro and a fold, then the first
// switch). Three strangers marked the same lines on every section. So a section
// page is its title, at most one caption and one short line, then a control.
section('a section page opens on its first control, not on prose');
{
    // Text between two anchors: what a reader passes on the way to the control.
    const between = (src, from, to) => {
        const a = src.indexOf(from);
        const b = a < 0 ? -1 : src.indexOf(to, a);
        return a < 0 || b < 0 ? null : src.slice(a, b);
    };
    const settings = read('src/components/Settings.tsx');
    check('no "Every change saves automatically." under the title', settings !== '' && !settings.includes('Every change saves automatically.'));
    const head = between(settings, '<h1', '<div className={narrow ? \'\' : \'flex items-start gap-8\'}>');
    check('…and nothing under the title at all: the header block is the h1 alone',
        head !== null && !/<p\b/.test(head.slice(head.indexOf('</h1>'))), head === null ? 'anchors not found' : '');

    // Each section's first group: the slice from its caption to its first
    // control. A caption is fine; an intro paragraph, a SettingNote or a fold is not.
    const firsts = [
        ['General', 'src/components/settings/GeneralSettings.tsx', '<SettingGroup title={tr("Appearance")}', '<ThemeCards'],
        ['Learning', 'src/components/settings/LearningSettings.tsx', '<MainPage', '<SubPageRow'],
        ['AI & Models', 'src/components/settings/AISettings.tsx', '<MainPage', 'control={aiSwitch}'],
        ['Web & research', 'src/components/settings/WebAnswersSection.tsx', '<SettingGroup title={tr("Answering with the web")}', '<Switch checked={webSearch}'],
        ['Devices & security', 'src/components/OtherDevices.tsx', '{t("Other devices")}', '<SettingRow'],
    ];
    for (const [name, file, from, to] of firsts) {
        const slice = between(read(file), from, to);
        const prose = slice === null ? ['anchors not found']
            : [
                /^<SettingGroup[^>]*\bintro=/.test(slice) && 'an intro= on the group',
                /^<SectionHeader[^>]*[^/]>/.test(slice) && 'a SectionHeader with a paragraph',
                /<SettingNote\b/.test(slice) && 'a SettingNote',
                /<Explain\b/.test(slice) && 'a fold (Explain)',
            ].filter(Boolean);
        check(`${name}: no intro, note or fold before the first control`, prose.length === 0, prose.join(', '));
    }
    // Library keeps ONE line, because the two file types really differ.
    const lib = between(read('src/components/settings/LibrarySettings.tsx'), '<SettingGroup title={tr("Backup and import")}', '<Button');
    const libText = lib === null ? null : [...lib.matchAll(/tr\("((?:[^"\\]|\\.)*)"\)/g)].map(m => m[1]).filter(s => !['Backup and import', 'Course files'].includes(s));
    check('Library & about: one short line (at most 80 characters) before Import',
        libText !== null && libText.join(' ').length <= 80, libText === null ? 'anchors not found' : `${libText.join(' ').length}: ${libText.join(' ')}`);
    // The two privacy folds are kept, beside what they are about.
    const ai = read('src/components/settings/AISettings.tsx');
    const data = ai.indexOf('tr("Where your data goes")');
    check('"Where your data goes" is kept, under the AI switch and outside its fold (readable with AI off)',
        data > ai.indexOf('control={aiSwitch}') && data < ai.indexOf('<Collapse open={aiEnabled}'));
    const web = read('src/components/settings/WebAnswersSection.tsx');
    check('"What is sent" is kept, under its switch', web.indexOf('summary={tr("What is sent")}') > web.indexOf('<Switch checked={webSearch}'));
    // AGPL §13: a network user is offered the source, so the link never goes with the prose.
    check('the "Get the source code" link stays', read('src/components/settings/AboutSection.tsx').includes('{tr("Get the source code")}'));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
