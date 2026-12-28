// tools/keyboard-gates.mjs — who owns Escape, and a menu that stays on the card.
//
// Run:  node tools/keyboard-gates.mjs          (the working tree)
//       node tools/keyboard-gates.mjs --head   (the source halves against HEAD,
//                                               to watch them fail on the pre-fix code)
//
// WHY. Escape means something in a dozen places here, each a window listener
// of its own, and two of them answering one press is a bug nobody sees until it
// happens: the atlas canvas closed its card AND left full screen on one press.
// The atlas gives the key a third meaning (a traced course → the clean map),
// so the rule is written down as a function and held here:
//   - a PAGE acts on Escape only when nothing else owns it — not while text is
//     typed, not under a modal dialog, not when someone already claimed it,
//     not when focus is outside the page (the docked assistant);
//   - the atlas takes back ONE layer per press: the card, the selection, the
//     traced course, full screen — and the surfaces register no Escape of their
//     own;
//   - a MENU claims its own Escape (so the page under it does not also act),
//     hands focus back to its button, and is placed from its measured box on
//     the button's own edge, inside the screen. "Look it up" hung from its
//     button's right edge and ran off the card's left edge on every phone.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const HEAD = process.argv.includes('--head');
const read = (p) => HEAD
    ? execFileSync('git', ['show', `HEAD:${p}`], { cwd: root, encoding: 'utf8' })
    : readFileSync(join(root, p), 'utf8');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

// ---------------------------------------------------------------------------
// Source halves first: these are the ones `--head` runs against the pre-fix
// tree, where each must fail.
section('the atlas has ONE Escape, and it takes back the traced course');

const atlasView = read('src/components/AtlasView.tsx');
const escapeBlock = /---- Escape -+([\s\S]*?)window\.removeEventListener\('keydown'/.exec(atlasView)?.[1] ?? '';
check('AtlasView registers the page’s Escape through the shared rule',
    /pageMayTakeEscape\(e,\s*rootRef\.current\)/.test(escapeBlock), 'no pageMayTakeEscape(e, rootRef.current) in an Escape block');
check('the first press closes the surface’s floating card',
    /stageRef\.current\?\.dismissCard\(\)/.test(escapeBlock));
check('the traced course is a layer, and clearing it stops the replay first',
    /layer === 'trace'\)\s*\{[^}]*?s\.stop\(\);\s*setTraceId\(null\)/.test(escapeBlock));
check('the page root the rule measures focus against is the page itself',
    /<div\s+ref=\{rootRef\}/.test(atlasView));
for (const f of ['src/components/atlas/GlobeMap.tsx']) {
    const src = read(f);
    const acts = /const acts: Record<\w+, \(\) => void> = \{([\s\S]*?)\n {8}\};/.exec(src)?.[1] ?? '';
    const name = f.split('/').pop();
    check(`${name}: the canvas registers no Escape of its own (one key, one owner)`,
        acts.length > 0 && !/\bEscape\s*:/.test(acts), acts ? 'its key table still has an Escape' : 'no key table found');
    // The keys themselves are named in `globeInput.ts`, which the table above
    // answers by action.
    const keys = read('src/components/atlas/globeInput.ts');
    check(`${name}: the map's key names hold no Escape either`, !/\bEscape\s*:/.test(keys));
    check(`${name}: it answers the page's "is a card open? close it"`,
        /dismissCard: \(\) => \{\s*if \(!hoverRef\.current && !pinnedRef\.current\) return false;/.test(src));
}

section('menus claim their own Escape');
const esb = read('src/components/ExternalSearchButton.tsx');
check('"Look it up" is a MenuPopover, not a box hung from the button’s right edge',
    /<MenuPopover\b/.test(esb) && !/className="[^"]*\babsolute right-0/.test(esb));
const dropdown = read('src/components/DropdownMenu.tsx');
// Both ⋮ menus are a `MenuPopover` on their own button now: its Escape (held
// below in jsdom), its focus return and its measured placement, not their own.
check('the tree row’s ⋮ menu is a MenuPopover anchored to its button (Escape, focus back, measured box)',
    /<MenuPopover\b[^<]*?anchorRef=\{buttonRef\}/.test(dropdown) && !/menuWidth = 144/.test(dropdown) && !/createPortal/.test(dropdown));
const card = read('src/components/ProjectCard.tsx');
check('the project card’s ⋮ menu is a MenuPopover anchored to its ⋮',
    /<MenuPopover\b[^<]*?anchorRef=\{menuBtnRef\}/.test(card) && !/createPortal\(/.test(card));
{
    // `roving={false}` strips the `menuitem` role the popover's arrow keys look
    // for, so a doc that sends a MenuPopover menu's rows there would break it.
    const popoverSrc = read('src/components/ui/Popover.tsx');
    // The comment directly above `MenuItem` (a lazy `[^]*?` would start at the file's first `/**`).
    const menuItemDoc = /\/\*\*(?:(?!\*\/)[^])*\*\/\s*export function MenuItem\b/.exec(popoverSrc)?.[0] ?? '';
    check('no caller passes `roving={false}` to a menu row',
        !/<MenuItem\b(?:[^>]|=>)*\broving=\{false\}/.test(execFileSync('git', ['ls-files', 'src'], { cwd: root, encoding: 'utf8' }).split('\n').filter(f => f.endsWith('.tsx')).map(read).join('\n')));
    check('MenuItem’s doc does not send a MenuPopover menu (DropdownMenu, the project card) to `roving={false}`',
        /inside a `MenuPopover`[^]*Leave `roving` on/.test(menuItemDoc) && !/hand-placed/.test(menuItemDoc),
        menuItemDoc ? 'the comment still calls them hand-placed menus without arrow keys' : 'MenuItem doc comment not found');
}

section('a modal dialog owns Tab and Escape once, through one hook');
{
    const tryRead = (p) => { try { return read(p); } catch { return ''; } };
    const modal = read('src/components/Modal.tsx');
    const confirmDlg = read('src/components/ConfirmDialog.tsx');
    const hook = tryRead('src/hooks/useDialogFocus.ts');
    check('Modal and ConfirmDialog take Escape and Tab from useDialogFocus',
        /useDialogFocus\(/.test(modal) && /useDialogFocus\(/.test(confirmDlg));
    check('neither keeps a keydown listener of its own (two dialogs answering one press)',
        !/addEventListener\('keydown'/.test(modal) && !/addEventListener\('keydown'/.test(confirmDlg));
    check('only the topmost open dialog answers a key',
        /stack\[stack\.length - 1\] !== token\) return/.test(hook));
    check('a Tab that something already claimed (an editor) is left alone',
        /e\.key === 'Tab' && !e\.defaultPrevented/.test(hook));
}

section('Enter and Space act on the element that has them, not on the card around it');
{
    // `onActivateKey` makes a div with role="button" answer Enter and Space. A
    // project card is one, and it holds real buttons (Study, the ⋮ menu): a
    // key pressed on one of those BUBBLED to the card, which called
    // preventDefault — cancelling the button's own click — and opened the
    // card instead. The helper is pure, so the pre-fix file runs here too.
    const src = read('src/utils/a11y.ts');
    const { code } = await esbuild.transform(src, { loader: 'ts', format: 'cjs' });
    const mod = { exports: {} };
    new Function('module', 'exports', 'require', code)(mod, mod.exports, require);
    const { onActivateKey } = mod.exports;
    const card = { tag: 'card' }, study = { tag: 'Study button' };
    let calls = 0;
    const handler = onActivateKey(() => { calls++; });
    const key = (k, target) => { const e = { key: k, target, currentTarget: card, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } }; handler(e); return e; };
    let e = key('Enter', study);
    check('Enter on a button INSIDE the card does not open the card', calls === 0, `${calls} activation(s)`);
    check('and does not cancel that button\'s own click (no preventDefault)', !e.defaultPrevented);
    e = key(' ', study);
    check('Space on it is left alone too', calls === 0 && !e.defaultPrevented);
    let before = calls;
    e = key('Enter', card);
    check('Enter on the card itself still opens it', calls === before + 1 && e.defaultPrevented, `${calls - before}`);
    before = calls;
    e = key(' ', card);
    check('Space on the card itself still opens it (and does not scroll the page)', calls === before + 1 && e.defaultPrevented, `${calls - before}`);
    before = calls;
    key('a', card);
    check('another key does nothing', calls === before);
}

section('no row or card is a button with buttons inside it');
{
    // A role="button" div holding the drag handle, the chevron, Study or the ⋮
    // menu is read out as one button containing others (axe: nested-
    // interactive). The row stays a pointer target; its TITLE is the control.
    for (const [file, what] of [['src/components/Sidebar.tsx', 'sidebar row'], ['src/components/TreeItemRow.tsx', 'tree row'],
        ['src/components/projects/CompactCard.tsx', 'course card'], ['src/components/CategoryCard.tsx', 'category card']]) {
        const src = read(file);
        check(`the ${what} is not role="button"`, !/role="button"/.test(src));
        check(`…and its title is a real button that selects or opens it`,
            // `data-row="title"` is the widget marker control-gates reads.
            /<button\s+data-row="title"\s+type="button"\s+onClick=\{\(e\) => \{ e\.stopPropagation\(\); (?:selectNode\(node\.id\)|if \(!isDragging\) (?:openProject\(project\.id\)|selectNode\(node\.id\))); \}\}/.test(src)
            // The course card (projects/CompactCard.tsx, every view's card)
            // names what it opens by a prop: the caller passes openProject.
            || /<button\s+type="button"\s+onClick=\{e => \{ e\.stopPropagation\(\); onOpen\(\); \}\}[\s\S]{0,200}data-row="title"/.test(src));
    }
    // The sidebar's own arrow-key handler takes Enter for its keyboard cursor;
    // a focused title button must keep its Enter, or Enter selects nothing.
    check('the sidebar leaves Enter to a focused control',
        /case 'Enter':[\s\S]{0,400}closest\('button, a\[href\], input, textarea, select'\)\) break;/.test(read('src/components/Sidebar.tsx')));
    // The ⋮ menu's own trigger is the control; a focusable wrapper round it
    // was a second Tab stop named "Open menu" holding the real button.
    const dd = read('src/components/DropdownMenu.tsx');
    check('the ⋮ menu does not wrap its button in another button', !/role="button"/.test(dd) && !/tabIndex=\{0\}/.test(dd));
    check('…and the button itself carries the menu\'s state', /'aria-haspopup': 'menu', 'aria-expanded': isOpen/.test(dd));
}

section('an expand/collapse toggle says what it is and which way it is');
{
    const sidebar = read('src/components/Sidebar.tsx');
    const toggle = /onClick=\{\(e\) => \{ e\.stopPropagation\(\); toggleExpanded\(node\.id\); \}\}([\s\S]*?)>/.exec(sidebar)?.[1] ?? '';
    check('the sidebar row\'s chevron has a name', /aria-label=/.test(toggle), 'the button is an icon with no name');
    check('and reports its state (aria-expanded)', /aria-expanded=\{isExpanded\}/.test(toggle));
    // The workspace tree draws its own rows with the same chevron.
    const row = read('src/components/TreeItemRow.tsx');
    const rowToggle = /onClick=\{\(e\) => \{ e\.stopPropagation\(\); toggleExpanded\(node\.id\); \}\}([\s\S]*?)>/.exec(row)?.[1] ?? '';
    check('the tree row\'s chevron has a name', /aria-label=/.test(rowToggle), 'the button is an icon with no name');
    check('and reports its state', /aria-expanded=\{isExpanded\}/.test(rowToggle));
    // The category card's toggle says what it DOES in words ("Collapse (8
    // items)"). A state beside a verb that flips is announced as "Collapse,
    // expanded" — one or the other, never both.
    const card = read('src/components/CategoryCard.tsx');
    const cardToggle = /onClick=\{\(e\) => \{ e\.stopPropagation\(\); toggleExpanded\(node\.id\); \}\}([\s\S]*?)<\/button>/.exec(card)?.[1] ?? '';
    check('the category card\'s toggle is a verb or a state, not both',
        !(/aria-expanded=/.test(cardToggle) && /t\("Collapse"\)/.test(cardToggle)));
}

section('an app-wide letter key stands down when something else owns the keyboard');
{
    // `c` (Capture) and `a` (the assistant) listened on the window and checked
    // only "is a text field focused". A dialog that focuses a button first (New
    // course focuses its drop zone) took the name being typed: the `a` in it
    // opened the assistant beside the dialog, the rest of the name landed in the
    // composer and was SENT. Over a review session, `a` put focus in a composer
    // hidden under the session and Space and 1-4 stopped rating.
    check('the c / a handler asks the shared rule', /appMayTakeShortcut\(e\)/.test(read('src/components/Layout.tsx')));
    // On a Russian layout `e.key` is Cyrillic on every letter key, so a match on
    // it alone never fired there; `shortcutLetter` reads the physical key then.
    check('the c / a handler reads the letter on any layout',
        /const key = shortcutLetter\(e\)/.test(read('src/components/Layout.tsx')));
    check('a review session marks itself as owning the keyboard',
        /data-owns-keyboard/.test(read('src/components/GlobalFlashcardReview.tsx')));
}

section('Ctrl/⌘+S saves what is being typed, never the page as HTML');
{
    // The app window is a browser window, and nothing in the app took Ctrl+S:
    // a learner who pressed it out of habit after typing the learner profile
    // got the browser's "Save page as" dialog. The app takes the key ahead of
    // every surface (capture phase) and saves the focused field instead. In
    // App, not Layout: the welcome and the lock screen are drawn without Layout.
    const app = read('src/App.tsx');
    const saveBlock = /if \(!isSaveShortcut\(e\)\) return;([\s\S]*?)\};/.exec(app)?.[1] ?? '';
    check('the app-wide handler takes Ctrl/⌘+S from the browser',
        /e\.preventDefault\(\)/.test(saveBlock), 'no isSaveShortcut(e) block that calls preventDefault in App.tsx');
    check('...and saves the focused field, once per press (not on key repeat)',
        /if \(!e\.repeat\) saveFocusedField\(\)/.test(saveBlock));
    check('...ahead of every surface\'s own key handler',
        /addEventListener\('keydown', onSave, true\)/.test(app));
}

section('the navigation tree moves FOCUS with its arrow keys, and only from inside the tree');
{
    // The tree kept a keyboard cursor that nothing drew, and listened on the
    // DOCUMENT whenever focus was on the body: after a click on the page, ↓ then
    // Enter opened a topic the learner could not see being chosen, and inside a
    // review ← then Enter closed the review for another topic.
    const sidebar = read('src/components/Sidebar.tsx');
    check('no arrow or Enter is taken while focus is on the page body',
        /sidebarRef\.current\?\.contains\(document\.activeElement\)/.test(sidebar)
        && !/document\.activeElement !== document\.body/.test(sidebar));
    check('a move focuses that row\'s title, so the cursor is the focus ring',
        /focusRow\(/.test(sidebar) && /data-row-title/.test(sidebar));
}

section('Enter does not send while an input method is composing');
{
    // Japanese and Chinese are typed through an IME, where Enter CONFIRMS a
    // conversion. A handler that sends on every Enter sent the half-typed line.
    for (const [file, what] of [
        ['src/components/AssistantDrawer.tsx', 'the assistant\'s composer'], ['src/components/SearchBar.tsx', 'the search palette']]) {
        check(`${what} checks isComposing`, /nativeEvent\.isComposing/.test(read(file)));
    }
}

if (HEAD) {
    console.log(`\n${pass} passed, ${fail} failed (source halves against HEAD)`);
    process.exit(fail ? 1 : 0);
}

// ---------------------------------------------------------------------------
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const k of ['HTMLElement', 'Element', 'Node', 'MutationObserver', 'KeyboardEvent', 'PointerEvent', 'MouseEvent']) {
    if (window[k]) globalThis[k] = window[k];
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has none; a page inside a section is mounted before it is opened.
window.ResizeObserver = globalThis.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
// A mouse (a finger gets the same floating menu with taller rows, held in
// popover-gates.mjs).
window.matchMedia = (q) => ({ matches: /hover:\s*hover/.test(q), media: q, addEventListener() { }, removeEventListener() { }, addListener() { }, removeListener() { } });

const scratch = mkdtempSync(join(root, 'node_modules', '.cache', 'keyboard-gates-'));
const out = join(scratch, 'bundle.cjs');
await esbuild.build({
    stdin: {
        contents: `
            import * as React from 'react';
            import { createRoot } from 'react-dom/client';
            import * as keys from './src/utils/escapeKey';
            import { placePopover, MenuPopover, MenuItem } from './src/components/ui/Popover';
            import Stepper from './src/components/ui/Stepper';
            globalThis.__keys = keys;
            globalThis.__mountStepper = (el, props) => {
                const r = createRoot(el);
                const calls = [];
                function Host() {
                    const [value, setValue] = React.useState(props.value);
                    return React.createElement(Stepper, { ...props, value, onChange: (n) => { calls.push(n); setValue(n); } });
                }
                React.act(() => r.render(React.createElement(Host)));
                return { calls, unmount: () => React.act(() => r.unmount()) };
            };
            globalThis.__place = placePopover;
            globalThis.__mountSaveField = (el, tag) => {
                const r = createRoot(el);
                const saved = [];
                function Host() {
                    const [text, setText] = React.useState('I study at night');
                    const [focused, setFocused] = React.useState(false);
                    return React.createElement(tag, {
                        id: 'save-field', value: text, 'data-focused': String(focused),
                        onChange: (e) => setText(e.target.value),
                        onFocus: () => setFocused(true),
                        onBlur: () => { setFocused(false); saved.push(text); },
                    });
                }
                React.act(() => r.render(React.createElement(Host)));
                return { saved, unmount: () => React.act(() => r.unmount()) };
            };
            // An inline rename: leaving the box commits the name and closes it.
            globalThis.__mountRename = (el) => {
                const r = createRoot(el);
                let focuses = 0;
                function Host() {
                    const [editing, setEditing] = React.useState(true);
                    const [name, setName] = React.useState('Week 1');
                    return editing
                        ? React.createElement('input', { id: 'rename', value: name, onChange: (e) => setName(e.target.value), onFocus: () => { focuses++; }, onBlur: () => setEditing(false) })
                        : React.createElement('span', { id: 'renamed' }, name);
                }
                React.act(() => r.render(React.createElement(Host)));
                return { focuses: () => focuses, unmount: () => React.act(() => r.unmount()) };
            };
            globalThis.__act = (fn) => React.act(fn);
            globalThis.__mountMenu = (el, greyed = false) => {
                const r = createRoot(el);
                let closes = 0, chosen = 0;
                function Host({ open }) {
                    const btn = React.useRef(null);
                    return React.createElement(React.Fragment, null,
                        React.createElement('button', { ref: btn, id: 'trigger' }, 'Look it up'),
                        React.createElement(MenuPopover, { open, onClose: () => { closes++; }, anchorRef: btn, label: 'Look this up elsewhere' },
                            React.createElement(MenuItem, { href: 'https://a.example/' }, 'Search Google'),
                            React.createElement(MenuItem, { href: 'https://b.example/' }, 'Watch on YouTube'),
                            greyed && React.createElement(MenuItem, { disabled: true, onSelect: () => { chosen++; } }, 'Greyed'),
                            React.createElement(MenuItem, { disabled: greyed, onSelect: () => { chosen++; } }, 'Third')));
                }
                const render = (open) => React.act(() => r.render(React.createElement(Host, { open })));
                return { render, closes: () => closes, chosen: () => chosen, unmount: () => React.act(() => r.unmount()) };
            };`,
        resolveDir: root,
        loader: 'tsx',
    },
    bundle: true, format: 'cjs', platform: 'node', outfile: out,
    jsx: 'automatic', packages: 'external', logLevel: 'silent',
});
require(out);
// The real SearXNG field, for a save that fails after Ctrl+S: the store, the
// API and the translations stubbed, the component as it ships.
const webStubs = {
    'react-i18next': `export const useTranslation = () => ({ t: (k) => k, i18n: { language: 'en' } });`,
    'i18n': `export default { t: (k) => k, language: 'en' }; export const k = (s) => s; export const currentLocale = () => 'en';`,
    'store': `const s = { addToast: (...a) => (globalThis.__toasts ??= []).push(a) };
        export const useStore = (sel) => sel(s); useStore.getState = () => s;`,
    'api': `export const api = new Proxy({}, { get: (_, name) => (...args) => globalThis.__webApi(name, args) });`,
};
const webOut = join(scratch, 'web.cjs');
await esbuild.build({
    stdin: { contents: `export { default as WebAnswersSection } from './src/components/settings/WebAnswersSection';`, resolveDir: root, loader: 'tsx' },
    bundle: true, format: 'cjs', platform: 'node', outfile: webOut,
    jsx: 'automatic', packages: 'external', logLevel: 'silent',
    loader: { '.css': 'empty', '.svg': 'dataurl' },
    plugins: [{
        name: 'stubs',
        setup(b) {
            const to = (p) => () => ({ path: p, namespace: 'stub' });
            b.onResolve({ filter: /^react-i18next$/ }, to('react-i18next'));
            b.onResolve({ filter: /^(\.\.\/)+store$/ }, to('store'));
            b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, to('i18n'));
            b.onResolve({ filter: /^(\.\.\/)+api$/ }, to('api'));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: webStubs[a.path], loader: 'js', resolveDir: root }));
        },
    }],
});
const { WebAnswersSection } = require(webOut);
const { pageMayTakeEscape, atlasEscapeLayer, isTextEntry } = globalThis.__keys;
const place = globalThis.__place;
const doc = window.document;

// ---------------------------------------------------------------------------
section('a page acts on Escape only when nothing else owns it');

const page = doc.createElement('div'); page.id = 'page';
const canvas = doc.createElement('canvas'); canvas.tabIndex = 0; page.append(canvas);
const text = doc.createElement('input'); text.type = 'text'; page.append(text);
const search = doc.createElement('input'); search.type = 'search'; page.append(search);
const box = doc.createElement('input'); box.type = 'checkbox'; page.append(box);
const select = doc.createElement('select'); page.append(select);
const area = doc.createElement('textarea'); page.append(area);
const drawer = doc.createElement('aside'); const drawerBtn = doc.createElement('button'); drawer.append(drawerBtn);
doc.body.append(page, drawer);
const esc = (target, extra = {}) => ({ key: 'Escape', defaultPrevented: false, target, ...extra });

check('focus on the map’s canvas', pageMayTakeEscape(esc(canvas), page, doc));
check('focus nowhere (the body)', pageMayTakeEscape(esc(doc.body), page, doc));
check('focus on the course picker just used (a closed select is not typing)', pageMayTakeEscape(esc(select), page, doc));
check('a checkbox is not typing either', pageMayTakeEscape(esc(box), page, doc));
check('NOT while typing in a text field', !pageMayTakeEscape(esc(text), page, doc));
check('NOT in a search field (Escape clears it)', !pageMayTakeEscape(esc(search), page, doc));
check('NOT in a textarea', !pageMayTakeEscape(esc(area), page, doc));
check('NOT mid-composition (an IME owns the key)', !pageMayTakeEscape(esc(canvas, { isComposing: true }), page, doc));
check('NOT when something already claimed it', !pageMayTakeEscape(esc(canvas, { defaultPrevented: true }), page, doc));
check('NOT when focus is outside the page (the docked assistant beside it)', !pageMayTakeEscape(esc(drawerBtn), page, doc));
drawer.setAttribute('data-over-dialogs', '');
check('focus on what floats over every page: the key it leaves is the page’s', pageMayTakeEscape(esc(drawerBtn), page, doc));
drawer.removeAttribute('data-over-dialogs');
check('NOT another key', !pageMayTakeEscape({ key: 'Enter', defaultPrevented: false, target: canvas }, page, doc));
const dialog = doc.createElement('div'); dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true');
doc.body.append(dialog);
check('NOT under a modal dialog (it closes on the same press)', !pageMayTakeEscape(esc(canvas), page, doc));
dialog.remove();
check('contentEditable counts as typing', (() => { const d = doc.createElement('div'); d.contentEditable = 'true'; return isTextEntry(d); })()
    || /isContentEditable/.test(read('src/utils/escapeKey.ts')));

section('c and a: what the shared rule lets through');
{
    const { appMayTakeShortcut } = globalThis.__keys;
    const have = typeof appMayTakeShortcut === 'function';
    check('the rule exists', have);
    if (have) {
        const btn = doc.createElement('button'); doc.body.append(btn);
        const press = (target, extra = {}) => ({ key: 'a', defaultPrevented: false, target, ...extra });
        check('focus nowhere: the key opens what it names', appMayTakeShortcut(press(doc.body), doc));
        check('focus on a plain button: still yours', appMayTakeShortcut(press(btn), doc));
        check('NOT while typing', !appMayTakeShortcut(press(text), doc));
        check('NOT on a select (a letter picks an option there)', !appMayTakeShortcut(press(select), doc));
        check('NOT mid-composition', !appMayTakeShortcut(press(btn, { isComposing: true }), doc));
        check('NOT with a modifier held', !appMayTakeShortcut(press(btn, { ctrlKey: true }), doc)
            && !appMayTakeShortcut(press(btn, { shiftKey: true }), doc));
        const modal = doc.createElement('div'); modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true');
        doc.body.append(modal);
        check('NOT under a modal dialog', !appMayTakeShortcut(press(btn), doc));
        // The pre-fix rule: only a focused field stopped it.
        const oldRule = (t) => !/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);
        check('control: the old rule let the key through under the same dialog', oldRule(btn));
        modal.remove();
        const session = doc.createElement('div'); session.setAttribute('data-owns-keyboard', ''); doc.body.append(session);
        check('NOT over a review session', !appMayTakeShortcut(press(btn), doc));
        session.remove();
        check('and yours again once both are gone', appMayTakeShortcut(press(btn), doc));
        btn.remove();
    }
}

section('Ctrl/⌘+S: which presses are it, and the field saves as if left');
{
    const { isSaveShortcut, saveFocusedField } = globalThis.__keys;
    const have = typeof isSaveShortcut === 'function' && typeof saveFocusedField === 'function';
    check('the rule exists', have);
    if (have) {
        const s = (extra) => ({ key: 's', code: 'KeyS', ...extra });
        check('Ctrl+S and ⌘+S are it', isSaveShortcut(s({ ctrlKey: true })) && isSaveShortcut(s({ metaKey: true })));
        check('Caps Lock and a Russian layout ("ы" on the key printed S) too',
            isSaveShortcut(s({ key: 'S', ctrlKey: true })) && isSaveShortcut(s({ key: 'ы', ctrlKey: true })));
        // AltGr is reported as Ctrl+Alt, and AltGr+S types "ś" on a Polish keyboard.
        check('NOT AltGr+S (a letter on Polish and other layouts)', !isSaveShortcut(s({ ctrlKey: true, altKey: true })));
        // Ctrl+Shift+S is the browser's screenshot (Firefox) or web capture (Edge).
        check('NOT Ctrl+Shift+S nor ⌘+Shift+S', !isSaveShortcut(s({ key: 'S', ctrlKey: true, shiftKey: true }))
            && !isSaveShortcut(s({ key: 'S', metaKey: true, shiftKey: true })));
        check('NOT a plain s, nor Ctrl with another key',
            !isSaveShortcut(s({})) && !isSaveShortcut({ key: 'd', code: 'KeyD', ctrlKey: true }));

        const settle = () => new Promise((ok) => setTimeout(ok, 0));
        for (const tag of ['textarea', 'input']) {
            const host = doc.createElement('div'); doc.body.append(host);
            const m = globalThis.__mountSaveField(host, tag);
            const field = doc.getElementById('save-field');
            globalThis.__act(() => field.focus());
            field.setSelectionRange(2, 7);
            // Outside act: React then schedules as in a browser (its commit in
            // a microtask), which is the order the refocus depends on.
            globalThis.IS_REACT_ACT_ENVIRONMENT = false;
            const did = saveFocusedField(doc);
            await settle();
            check(`${tag}: the field saves, as on leaving it`, did === true && m.saved.length === 1 && m.saved[0] === 'I study at night',
                JSON.stringify({ did, saved: m.saved }));
            check(`${tag}: focus is back in it, to type on`, doc.activeElement === field && field.dataset.focused === 'true',
                `${doc.activeElement?.tagName} / ${field.dataset.focused}`);
            check(`${tag}: the selection is where it was`, field.selectionStart === 2 && field.selectionEnd === 7,
                `${field.selectionStart}-${field.selectionEnd}`);
            m.unmount(); host.remove();
        }
        const btn = doc.createElement('button'); doc.body.append(btn); btn.focus();
        check('focus on a button: nothing to save, focus stays', saveFocusedField(doc) === false && doc.activeElement === btn);
        btn.remove();
        // An inline rename closes when left; React takes it out of the page a
        // microtask after the blur, so a refocus made at once would land on a
        // box about to go (its focus handlers run again on a closing box).
        const rHost = doc.createElement('div'); doc.body.append(rHost);
        const ren = globalThis.__mountRename(rHost);
        globalThis.__act(() => doc.getElementById('rename').focus());
        const closing = saveFocusedField(doc);
        await settle();
        check('an inline rename closes as on leaving it, and is not brought back',
            closing === true && !doc.getElementById('rename') && doc.getElementById('renamed')?.textContent === 'Week 1'
            && (doc.activeElement === doc.body || doc.activeElement === null), `${doc.activeElement?.tagName}`);
        check('...and the closing box is never focused again on its way out', ren.focuses() === 1, `${ren.focuses()} focuses`);
        ren.unmount(); rHost.remove();
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    }
}

section('Ctrl/⌘+S on the SearXNG address: a save is sent once, a newer edit kept and landed last');
{
    // Ctrl+S leaves the field (the save goes out) and takes it back, and taking
    // it back clears the field's "saving, skip the blur" flag. The refused save
    // then put the saved address back and left the field: that blur saved the
    // refused address a second time, and if the second try went through, the
    // server held it while the field showed the old one. And an address typed
    // while the save was out must not be dropped when that save comes back.
    const React = require('react');
    const { createRoot } = require('react-dom/client');
    const { saveFocusedField } = globalThis.__keys;
    const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((ok) => setTimeout(ok, 0)); };
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    const type = (field, v) => React.act(async () => { setValue.call(field, v); field.dispatchEvent(new window.Event('input', { bubbles: true })); });
    // Types B, presses Ctrl+S; the first save waits for `answer('saved' | 'refused')`.
    const start = async () => {
        const puts = [];
        let answer;
        globalThis.__webApi = (name, args) => {
            if (name === 'getSearchKeys') return Promise.resolve({});
            if (name === 'setSetting') {
                puts.push(args[1]);
                return puts.length === 1
                    ? new Promise((yes, no) => { answer = (how) => (how === 'saved' ? yes({ success: true }) : no(new Error('refused'))); })
                    : Promise.resolve({ success: true });
            }
            return Promise.resolve({});
        };
        const host = doc.createElement('div'); doc.body.append(host);
        const r = createRoot(host);
        await React.act(async () => r.render(React.createElement(WebAnswersSection,
            { active: true, snapshot: { ok: true, values: { searxng_url: 'http://a.example' } } })));
        const field = doc.querySelector('input[placeholder="http://localhost:8080"]');
        if (field) {
            await React.act(async () => { field.focus(); });
            await type(field, 'http://b.example');
            globalThis.IS_REACT_ACT_ENVIRONMENT = false;
            saveFocusedField(doc);
            await settle();
        }
        const done = async () => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; await React.act(async () => r.unmount()); host.remove(); };
        return { field, puts, answer: (how) => answer?.(how), done };
    };

    const one = await start();
    check('the SearXNG field is drawn', !!one.field);
    if (one.field) {
        check('Ctrl+S sends the new address, and the field has focus back',
            one.puts.length === 1 && one.puts[0] === 'http://b.example' && doc.activeElement === one.field, JSON.stringify({ puts: one.puts, focus: doc.activeElement?.tagName }));
        one.answer('refused');
        await settle();
        check('the refused address is not sent again when the field is left', one.puts.length === 1, JSON.stringify(one.puts));
        check('...and the field shows the saved address again', one.field.value === 'http://a.example', one.field.value);
    }
    await one.done();

    for (const how of ['saved', 'refused']) {
        const m = await start();
        if (!m.field) continue;
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        await type(m.field, 'http://c.example');
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        m.answer(how);
        await settle();
        check(`typed on while the save was out (${how}): the field keeps the newer address and the focus`,
            m.field.value === 'http://c.example' && doc.activeElement === m.field && m.puts.length === 1,
            JSON.stringify({ value: m.field.value, focus: doc.activeElement?.tagName, puts: m.puts }));
        m.field.blur();
        await settle();
        check(`...and leaving the field saves it (${how})`, m.puts.length === 2 && m.puts[1] === 'http://c.example', JSON.stringify(m.puts));
        await m.done();
    }

    // Typed on AND left while the first save is out: two writes of one
    // setting. The newer one waits for the older, so it lands last.
    for (const how of ['saved', 'refused']) {
        const m = await start();
        if (!m.field) continue;
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        await type(m.field, 'http://c.example');
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        m.field.blur();
        await settle();
        check(`left with a newer address while a save is out (${how}): it waits for that save`, m.puts.length === 1, JSON.stringify(m.puts));
        m.answer(how);
        await settle();
        check(`...then goes, last`, m.puts.length === 2 && m.puts[1] === 'http://c.example', JSON.stringify(m.puts));
        await m.done();
    }

    // Settings closed and opened again while B is out and C waits behind it:
    // the new Settings is a new instance, and D typed there still goes last.
    {
        const m = await start();
        if (m.field) {
            globalThis.IS_REACT_ACT_ENVIRONMENT = true;
            await type(m.field, 'http://c.example');
            globalThis.IS_REACT_ACT_ENVIRONMENT = false;
            m.field.blur();
            await settle();
            await m.done();
            const host = doc.createElement('div'); doc.body.append(host);
            const r = createRoot(host);
            await React.act(async () => r.render(React.createElement(WebAnswersSection,
                { active: true, snapshot: { ok: true, values: { searxng_url: 'http://a.example' } } })));
            const again = doc.querySelector('input[placeholder="http://localhost:8080"]');
            await React.act(async () => { again.focus(); });
            await type(again, 'http://d.example');
            globalThis.IS_REACT_ACT_ENVIRONMENT = false;
            again.blur();
            await settle();
            check('Settings opened again while a save is out: an address typed there waits too', m.puts.length === 1, JSON.stringify(m.puts));
            m.answer('saved');
            await settle();
            check('...and lands last, after the one left waiting', m.puts.join() === 'http://b.example,http://c.example,http://d.example', JSON.stringify(m.puts));
            globalThis.IS_REACT_ACT_ENVIRONMENT = true;
            await React.act(async () => r.unmount()); host.remove();
        }
    }

    // The same, and the address typed in the new Settings is refused: the field
    // gets back what the server holds once the writes before it settled (C),
    // not the A this Settings read while they were still out.
    {
        const m = await start();
        if (m.field) {
            globalThis.IS_REACT_ACT_ENVIRONMENT = true;
            await type(m.field, 'http://c.example');
            globalThis.IS_REACT_ACT_ENVIRONMENT = false;
            m.field.blur();
            await settle();
            await m.done();
            const prev = globalThis.__webApi;
            globalThis.__webApi = (name, args) => (name === 'setSetting' && args[1] === 'http://bad.example'
                ? prev(name, args).then(() => { throw new Error('refused'); })
                : prev(name, args));
            const host = doc.createElement('div'); doc.body.append(host);
            const r = createRoot(host);
            await React.act(async () => r.render(React.createElement(WebAnswersSection,
                { active: true, snapshot: { ok: true, values: { searxng_url: 'http://a.example' } } })));
            const again = doc.querySelector('input[placeholder="http://localhost:8080"]');
            check('Settings opened again while saves are out shows the address on its way, not the one it read',
                again.value === 'http://c.example', again.value);
            await React.act(async () => { again.focus(); });
            globalThis.IS_REACT_ACT_ENVIRONMENT = false;
            again.blur();
            await settle();
            check('...leaving it unchanged sends nothing', m.puts.length === 1, JSON.stringify(m.puts));
            globalThis.IS_REACT_ACT_ENVIRONMENT = true;
            await React.act(async () => { again.focus(); });
            await type(again, 'http://bad.example');
            globalThis.IS_REACT_ACT_ENVIRONMENT = false;
            again.blur();
            await settle();
            m.answer('saved');
            await settle();
            check('...and a refused address there puts back the one the server holds',
                again.value === 'http://c.example' && m.puts.join() === 'http://b.example,http://c.example,http://bad.example',
                JSON.stringify({ value: again.value, puts: m.puts }));
            globalThis.IS_REACT_ACT_ENVIRONMENT = true;
            await React.act(async () => r.unmount()); host.remove();
        }
    }

    // Settings opened again while B is out shows B; B is then refused. That
    // Settings did not send B, and still has to show what the server holds.
    {
        const m = await start();
        if (m.field) {
            await m.done();
            const host = doc.createElement('div'); doc.body.append(host);
            const r = createRoot(host);
            await React.act(async () => r.render(React.createElement(WebAnswersSection,
                { active: true, snapshot: { ok: true, values: { searxng_url: 'http://a.example' } } })));
            const again = doc.querySelector('input[placeholder="http://localhost:8080"]');
            check('Settings opened again while B is out shows B', again.value === 'http://b.example', again.value);
            globalThis.IS_REACT_ACT_ENVIRONMENT = false;
            m.answer('refused');
            await settle();
            check('...and when B is refused, that Settings shows the saved address again', again.value === 'http://a.example', again.value);
            await React.act(async () => { again.focus(); });
            again.blur();
            await settle();
            check('...and leaving it unchanged sends nothing', m.puts.length === 1, JSON.stringify(m.puts));
            globalThis.IS_REACT_ACT_ENVIRONMENT = true;
            await React.act(async () => r.unmount()); host.remove();
        }
    }

    // The settings read is still out when the learner types B and leaves the
    // field, and B is saved before the read comes back: the read is older than
    // B and must not put A back in the field.
    {
        const puts = [];
        globalThis.__webApi = (name, args) => {
            if (name === 'setSetting') { puts.push(args[1]); return Promise.resolve({ success: true }); }
            return Promise.resolve({});
        };
        const host = doc.createElement('div'); doc.body.append(host);
        const r = createRoot(host);
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        await React.act(async () => r.render(React.createElement(WebAnswersSection, { active: true, snapshot: null })));
        const field = doc.querySelector('input[placeholder="http://localhost:8080"]');
        await React.act(async () => { field.focus(); });
        await type(field, 'http://e.example');
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        field.blur();
        await settle();
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        await React.act(async () => r.render(React.createElement(WebAnswersSection,
            { active: true, snapshot: { ok: true, values: { searxng_url: 'http://a.example' } } })));
        check('a settings read older than a saved address does not put the old one back',
            field.value === 'http://e.example' && puts.join() === 'http://e.example', JSON.stringify({ value: field.value, puts }));
        await React.act(async () => r.unmount()); host.remove();
    }

    // One Settings on its own, the API answering by `reply(address)`: a
    // promise, or undefined for "saved now".
    const open = async (snapshot, reply = () => undefined) => {
        const puts = [];
        globalThis.__webApi = (name, args) => {
            if (name !== 'setSetting') return Promise.resolve({});
            puts.push(args[1]);
            return reply(args[1], puts.length) ?? Promise.resolve({ success: true });
        };
        const host = doc.createElement('div'); doc.body.append(host);
        const r = createRoot(host);
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        await React.act(async () => r.render(React.createElement(WebAnswersSection, { active: true, snapshot })));
        const field = host.querySelector('input[placeholder="http://localhost:8080"]');
        const byDefault = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Use the default');
        const rerender = (s) => React.act(async () => r.render(React.createElement(WebAnswersSection, { active: true, snapshot: s })));
        const close = async () => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; await React.act(async () => r.unmount()); host.remove(); };
        return { field, byDefault, puts, rerender, close };
    };
    const snapA = { ok: true, values: { searxng_url: 'http://a.example' } };

    // A draft typed before the settings read comes back stays, and is saved.
    {
        const s = await open(null);
        await React.act(async () => { s.field.focus(); });
        await type(s.field, 'http://f.example');
        await s.rerender(snapA);
        check('an address typed before the settings read comes back stays in the field', s.field.value === 'http://f.example', s.field.value);
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        s.field.blur();
        await settle();
        check('...and leaving the field saves it', s.puts.join() === 'http://f.example', JSON.stringify(s.puts));
        await s.close();
    }

    // The first address sent is refused before the settings read comes back:
    // the read still fills the field with what the server holds.
    {
        const s = await open(null, () => Promise.reject(new Error('refused')));
        await React.act(async () => { s.field.focus(); });
        await type(s.field, 'http://bad.example');
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        s.field.blur();
        await settle();
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        // H, not A: what an earlier test left as saved must not pass for the read.
        await s.rerender({ ok: true, values: { searxng_url: 'http://h.example' } });
        check('a refused address before the settings read: the read still shows the saved one', s.field.value === 'http://h.example', s.field.value);
        await s.close();
    }

    // An address is saved; Settings opened again before its read comes back
    // (or with the read failed) shows an empty field. Passing through it
    // untouched must not send the empty value, which would clear the address.
    for (const [what, snapshot] of [['still loading', null], ['failed', { ok: false }]]) {
        const known = await open(snapA);
        await known.close();
        const s = await open(snapshot);
        await React.act(async () => { s.field.focus(); });
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        s.field.blur();
        await settle();
        check(`the settings read ${what}: leaving the untouched field sends nothing`, s.puts.length === 0, JSON.stringify(s.puts));
        await s.close();
    }

    // Settings shows A and sends B, which waits for its refusal. Another
    // window saves C, and Settings opened again here reads it. The refusal
    // proves only that B did not land: the field shows C, not A.
    {
        let refuse;
        const first = await open(snapA, () => new Promise((_y, no) => { refuse = () => no(new Error('refused')); }));
        await React.act(async () => { first.field.focus(); });
        await type(first.field, 'http://b.example');
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        first.field.blur();
        await settle();
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        const puts = first.puts;
        await first.close();
        const prev = globalThis.__webApi;
        const second = await open({ ok: true, values: { searxng_url: 'http://c.example' } });
        globalThis.__webApi = prev;
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        refuse();
        await settle();
        check('a refusal puts back the address read while it was out (another window saved it), not the older one',
            second.field.value === 'http://c.example' && puts.join() === 'http://b.example',
            JSON.stringify({ value: second.field.value, puts }));
        await second.close();
    }

    // Settings opened while B is out; B is refused, and only then does the
    // read come back with C (another window saved it). Nothing was saved
    // since this Settings opened, so the read is what the server holds.
    {
        const known = await open(snapA);
        await known.close();
        let refuse;
        const first = await open(snapA, () => new Promise((_y, no) => { refuse = () => no(new Error('refused')); }));
        await React.act(async () => { first.field.focus(); });
        await type(first.field, 'http://b.example');
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        first.field.blur();
        await settle();
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        await first.close();
        const prev = globalThis.__webApi;
        const second = await open(null);
        globalThis.__webApi = prev;
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        refuse();
        await settle();
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        await second.rerender({ ok: true, values: { searxng_url: 'http://c.example' } });
        check('opened while a save was out, refused before the read: the read fills the field',
            second.field.value === 'http://c.example', second.field.value);
        await second.close();
    }

    // The learner empties the field and leaves it; the read comes back while
    // that empty address is out. The emptied field is a choice: it stays empty.
    {
        const known = await open(snapA);
        await known.close();
        let save;
        const s = await open(null, () => new Promise((yes) => { save = () => yes({ success: true }); }));
        await React.act(async () => { s.field.focus(); });
        await type(s.field, 'http://x.example');
        await type(s.field, '');
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        s.field.blur();
        await settle();
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        await s.rerender(snapA);
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        save();
        await settle();
        check('an address emptied on purpose stays empty when the read comes back while it is saved',
            s.field.value === '' && s.puts.length === 1 && s.puts[0] === '', JSON.stringify({ value: s.field.value, puts: s.puts }));
        await s.close();
    }

    // No address saved yet: the learner sends one, then empties the field
    // while it is out, and the read comes back. The emptied field stays empty
    // though it matches the empty saved address.
    {
        const known = await open({ ok: true, values: { searxng_url: '' } });
        await known.close();
        let save;
        const s = await open(null, () => new Promise((yes) => { save = () => yes({ success: true }); }));
        await React.act(async () => { s.field.focus(); });
        await type(s.field, 'http://x.example');
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        s.field.blur();
        await settle();
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        await React.act(async () => { s.field.focus(); });
        await type(s.field, '');
        await s.rerender(snapA);
        check('nothing saved yet: a field emptied while a save is out stays empty when the read comes back',
            s.field.value === '', JSON.stringify({ value: s.field.value, puts: s.puts }));
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        save();
        await settle();
        await s.close();
    }

    // Settings opened while B is out; the learner empties the field before
    // the read comes back. The emptied field stays empty, and leaving it
    // sends the empty address after B.
    {
        const known = await open(snapA);
        await known.close();
        let save;
        const first = await open(snapA, () => new Promise((yes) => { save = () => yes({ success: true }); }));
        await React.act(async () => { first.field.focus(); });
        await type(first.field, 'http://b.example');
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        first.field.blur();
        await settle();
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        await first.close();
        const second = await open(null);
        await React.act(async () => { second.field.focus(); });
        await type(second.field, 'http://x.example');
        await type(second.field, '');
        await second.rerender(snapA);
        const shown = second.field.value;
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        second.field.blur();
        save();
        await settle();
        check('opened while a save was out: a field emptied before the read stays empty, and leaving it sends the empty address',
            shown === '' && second.puts.length === 1 && second.puts[0] === '', JSON.stringify({ shown, puts: second.puts }));
        await second.close();
    }

    // The same, but B is saved before the read comes back: with no save out
    // any more, the emptied field is still a choice and stays empty.
    {
        const known = await open(snapA);
        await known.close();
        let save;
        const first = await open(snapA, () => new Promise((yes) => { save = () => yes({ success: true }); }));
        await React.act(async () => { first.field.focus(); });
        await type(first.field, 'http://b.example');
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        first.field.blur();
        await settle();
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        await first.close();
        const second = await open(null);
        await React.act(async () => { second.field.focus(); });
        await type(second.field, 'http://x.example');
        await type(second.field, '');
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        save();
        await settle();
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        await second.rerender(snapA);
        const shown = second.field.value;
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        second.field.blur();
        await settle();
        check('opened while a save was out, saved before the read: a field emptied before the read stays empty, and leaving it sends the empty address',
            shown === '' && second.puts.length === 1 && second.puts[0] === '', JSON.stringify({ shown, puts: second.puts }));
        await second.close();
    }

    // No save out at all: a field emptied before the read comes back stays empty too.
    {
        const known = await open(snapA);
        await known.close();
        const s = await open(null);
        await React.act(async () => { s.field.focus(); });
        await type(s.field, 'http://x.example');
        await type(s.field, '');
        await s.rerender(snapA);
        const shown = s.field.value;
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        s.field.blur();
        await settle();
        check('a field emptied before the read comes back stays empty, and leaving it sends the empty address',
            shown === '' && s.puts.length === 1 && s.puts[0] === '', JSON.stringify({ shown, puts: s.puts }));
        await s.close();
    }

    // "Use the default" sent, Settings opened again, "Use the default" sent
    // there too; the first is refused, the second saved. The newer one stays.
    {
        let refuse;
        const first = await open(snapA, (_, n) => (n === 1 ? new Promise((_y, no) => { refuse = () => no(new Error('refused')); }) : undefined));
        await React.act(async () => { first.byDefault.click(); });
        const puts = first.puts;
        await first.close();
        const prev = globalThis.__webApi;
        const second = await open(snapA);
        globalThis.__webApi = prev;
        await React.act(async () => { second.byDefault.click(); });
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        refuse();
        await settle();
        check('an older refusal does not undo a newer "Use the default" in Settings opened again',
            second.field.value === 'http://localhost:8080' && puts.join() === 'http://localhost:8080,http://localhost:8080',
            JSON.stringify({ value: second.field.value, puts }));
        await second.close();
    }

    // Left the field, came back to it while the save was out: the save
    // coming back does not take the field away.
    {
        let answer;
        const s = await open(snapA, () => new Promise((yes) => { answer = () => yes({ success: true }); }));
        await React.act(async () => { s.field.focus(); });
        await type(s.field, 'http://g.example');
        globalThis.IS_REACT_ACT_ENVIRONMENT = false;
        s.field.blur();
        await settle();
        s.field.focus();
        await settle();
        answer();
        await settle();
        check('back in the field while its save was out: the save coming back leaves the focus there',
            doc.activeElement === s.field && s.puts.join() === 'http://g.example', JSON.stringify({ focus: doc.activeElement?.tagName, puts: s.puts }));
        await s.close();
    }
}

section('a letter shortcut is the same letter on any keyboard layout');
{
    const { shortcutLetter } = globalThis.__keys;
    const have = typeof shortcutLetter === 'function';
    check('the rule exists', have);
    if (have) {
        check('a Latin letter is itself', shortcutLetter({ key: 'c', code: 'KeyC' }) === 'c');
        check('Caps Lock reads the same', shortcutLetter({ key: 'A', code: 'KeyA' }) === 'a');
        check('Russian layout: "с" on the key printed C is C, "ф" on A is A',
            shortcutLetter({ key: 'с', code: 'KeyC' }) === 'c' && shortcutLetter({ key: 'ф', code: 'KeyA' }) === 'a');
        check('Dvorak: the letter the layout types wins over where the key sits',
            shortcutLetter({ key: 'a', code: 'KeyA' }) === 'a' && shortcutLetter({ key: 'c', code: 'KeyI' }) === 'c');
        check('a comma on the key QWERTY prints W is not a W', shortcutLetter({ key: ',', code: 'KeyW' }) === null);
        check('a dead key then C on US-International ("ç") is not a C press, nor "á" an A',
            shortcutLetter({ key: 'ç', code: 'KeyC' }) === null && shortcutLetter({ key: 'á', code: 'KeyA' }) === null);
        check('Greek, like Russian, reads the key it sits on', shortcutLetter({ key: 'ψ', code: 'KeyC' }) === 'c');
        check('not a letter at all: nothing', shortcutLetter({ key: 'Enter', code: 'Enter' }) === null
            && shortcutLetter({ key: '1', code: 'Digit1' }) === null && shortcutLetter({ key: 'ArrowLeft' }) === null
            && shortcutLetter({ key: 'Dead', code: 'Quote' }) === null && shortcutLetter({ key: 'Process', code: 'KeyA' }) === null);
    }
    // Ctrl+K types "л" on a Russian layout: search is the row above C and A in
    // Settings → Keyboard shortcuts, and must work on the same keyboards.
    check('Ctrl/⌘+K reads the letter on any layout',
        /shortcutLetter\(e\) === 'k'/.test(read('src/components/SearchBar.tsx')));
    // The review's undo key: "я" on a Russian layout. Pressed in jsdom by
    // review-integrity-gates; this pins that the hook asks the shared rule.
    const cardKeys = read('src/hooks/useFlashcardKeys.ts');
    check('z / Ctrl+Z (review undo) reads the letter on any layout',
        /shortcutLetter\(e\) === 'z'/.test(cardKeys) && !/e\.key === 'z'/.test(cardKeys));
}

section('one press, one layer: the selection, then the trace, then full screen');
check('everything open: the selection goes first',
    atlasEscapeLayer({ selected: true, traced: true, fullscreen: true }) === 'selection');
check('a traced course with nothing selected: the trace goes (the clean map)',
    atlasEscapeLayer({ selected: false, traced: true, fullscreen: true }) === 'trace');
check('full screen is last', atlasEscapeLayer({ selected: false, traced: false, fullscreen: true }) === 'fullscreen');
check('nothing open: Escape is left alone (not claimed)', atlasEscapeLayer({ selected: false, traced: false, fullscreen: false }) === null);
check('an open phone sheet folds before the trace goes',
    atlasEscapeLayer({ selected: false, sheet: true, traced: true, fullscreen: false }) === 'sheet');
check('...but after the selection', atlasEscapeLayer({ selected: true, sheet: true, traced: true, fullscreen: false }) === 'selection');
check('a folded sheet is no layer', atlasEscapeLayer({ selected: false, sheet: false, traced: false, fullscreen: false }) === null);

section('Escape in the atlas search field, which the page leaves to the field');
const { searchFieldEscape } = globalThis.__keys;
check('text in the field: Escape clears it first, even with the sheet open',
    searchFieldEscape({ key: 'Escape', query: 'wave', sheet: true }) === 'clear');
check('an empty field on an open phone sheet: Escape folds the sheet (focusing the field opened it)',
    searchFieldEscape({ key: 'Escape', query: '', sheet: true }) === 'fold');
check('an empty field with no sheet (the computer’s column): not claimed',
    searchFieldEscape({ key: 'Escape', query: '', sheet: false }) === null);
check('mid-composition: the IME owns it', searchFieldEscape({ key: 'Escape', isComposing: true, query: 'w', sheet: true }) === null);
check('another key: nothing', searchFieldEscape({ key: 'Enter', query: '', sheet: true }) === null);
// The wiring: the field hands its keydown to this decision, and a fold sends
// focus to the handle (the control that opens the sheet again).
{
    const view = read('src/components/AtlasView.tsx');
    check('the atlas search field answers its own Escape through searchFieldEscape',
        /onKeyDown=\{[^}]*searchFieldEscape\(/.test(view.replace(/\s+/g, ' ')));
}

// ---------------------------------------------------------------------------
section('a menu is placed on its button’s edge, inside the screen');

// The room a menu may use, as `popoverBounds()` gives it: a plain screen here
// (no insets, no keyboard); popover-gates.mjs holds the phone's covered edges.
const phone = { left: 0, top: 0, right: 390, bottom: 844 };
const desk = { left: 0, top: 0, right: 1440, bottom: 900 };
const menu = { width: 208, height: 96 };
// The answer help's "Look it up", measured: at the left of a feed card on a phone.
const leftBtn = { left: 132, top: 500, right: 262, bottom: 544 };
let p = place(leftBtn, menu, phone);
check('opens on the button’s LEFT edge when it fits', p.left === 132 && p.top === 548 && p.side === 'below', JSON.stringify(p));
// The pre-fix anchoring (`absolute right-0`) put its left edge at right − width.
check('control: the old right-edge anchoring ran off the card for a button near the left',
    leftBtn.right - menu.width < 132 && 24 + 60 - menu.width < 0);
const nearLeft = { left: 24, top: 500, right: 84, bottom: 544 };
check('a button at the screen’s left edge still gets a menu inside the screen',
    place(nearLeft, menu, phone).left >= 8);
const nearRight = { left: 300, top: 500, right: 370, bottom: 544 };
p = place(nearRight, menu, phone);
check('near the right edge it lines up with the button’s RIGHT edge instead',
    p.left === 370 - 208, JSON.stringify(p));
check('and never past the screen', p.left + 208 <= 390 - 8);
p = place({ left: 600, top: 820, right: 700, bottom: 860 }, menu, desk);
check('no room below: it opens ABOVE the button', p.side === 'above' && p.top === 820 - 4 - 96, JSON.stringify(p));
p = place({ left: 10, top: 10, right: 50, bottom: 50 }, { width: 500, height: 96 }, phone);
check('wider than the screen: clamped and told the width it must fit',
    p.left === 8 && p.maxWidth === 390 - 16, JSON.stringify(p));
p = place({ left: 1300, top: 100, right: 1340, bottom: 140 }, menu, desk, { align: 'end' });
check('the icon form (end of a header row) lines up with the END edge', p.left === 1340 - 208, JSON.stringify(p));

// ---------------------------------------------------------------------------
section('the menu’s keyboard: first row on open, arrows, Escape hands focus back');

const host = doc.getElementById('root');
{
    const g = globalThis.__mountMenu(host, true);
    g.render(true);
    await globalThis.__act(async () => { await new Promise(r => setTimeout(r, 0)); });
    const rows = [...doc.querySelectorAll('[role="menuitem"]')];
    for (const k of ['End', 'ArrowUp']) globalThis.__act(() => { doc.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
    check('a row that cannot be chosen now is reached by the arrows, so a screen reader can say it', rows.length === 4 && doc.activeElement === rows[2] && rows[2].getAttribute('aria-disabled') === 'true', doc.activeElement?.textContent);
    for (const row of rows.slice(2)) globalThis.__act(() => { row.click(); });
    check('…and does nothing when it is pressed', g.chosen() === 0 && g.closes() === 0, `${g.chosen()} chosen, ${g.closes()} close(s)`);
    g.unmount();
}
const m = globalThis.__mountMenu(host);
m.render(true);
await globalThis.__act(async () => { await new Promise(r => setTimeout(r, 0)); });
const menuEl = doc.querySelector('[role="menu"]');
check('it is portalled to the body, out of the card it was written in', menuEl?.parentElement === doc.body);
const items = [...doc.querySelectorAll('[role="menuitem"]')];
check('three rows, each a menuitem', items.length === 3);
check('the first row has focus on open', doc.activeElement === items[0], doc.activeElement?.textContent);
const key = (k) => globalThis.__act(() => { doc.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
key('ArrowDown'); check('↓ moves to the next row', doc.activeElement === items[1]);
key('ArrowDown'); key('ArrowDown'); check('↓ past the last row wraps to the first', doc.activeElement === items[0]);
key('ArrowUp'); check('↑ from the first wraps to the last', doc.activeElement === items[2]);
key('Home'); check('Home goes to the first', doc.activeElement === items[0]);
key('End'); check('End goes to the last', doc.activeElement === items[2]);
let windowSaw = 0;
const spy = (e) => { if (e.key === 'Escape') windowSaw++; };
window.addEventListener('keydown', spy);
key('Escape');
window.removeEventListener('keydown', spy);
check('Escape asks the menu to close', m.closes() === 1, `${m.closes()} close(s)`);
check('and hands focus back to its button', doc.activeElement?.id === 'trigger', doc.activeElement?.tagName);
check('and is not heard by a page listening on the window', windowSaw === 0, `${windowSaw} window listener(s) saw it`);
// A mouse opens the menu and focus STAYS on the button (in Edge the first row
// refused focus while the menu was still hidden for measuring, and the keys,
// which listened on the menu, did nothing). The keys must work from there.
doc.getElementById('trigger').focus();
key('ArrowDown');
check('↓ with focus still on the button moves into the menu', doc.activeElement === items[0], doc.activeElement?.textContent);
doc.getElementById('trigger').focus();
key('Escape');
check('Escape with focus on the button closes the menu too', m.closes() === 2, `${m.closes()} close(s)`);
check('the first row is focused only once the menu is placed (hidden refuses focus)',
    /if \(open && placed\) focusItem\(menuRef\.current, 'first'\)/.test(read('src/components/ui/Popover.tsx')));
m.render(false);
check('closed, it leaves nothing in the body', !doc.querySelector('[role="menu"]'));
m.unmount();

section('a stepper’s number field can be cleared and typed in; it clamps on leaving or Enter');
{
    // Under a minimum of 5, typing 45 passes through "4". Clamping every
    // keystroke turned that 4 into 5 and the next digit made 55.
    const sHost = doc.createElement('div'); doc.body.append(sHost);
    const s = globalThis.__mountStepper(sHost, { value: 30, min: 5, max: 120, step: 5, label: 'Minutes allowed' });
    const field = sHost.querySelector('input');
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    const type = (text) => globalThis.__act(() => { setValue.call(field, text); field.dispatchEvent(new window.Event('input', { bubbles: true })); });
    const leave = () => globalThis.__act(() => { field.focus(); field.blur(); });
    const enter = () => globalThis.__act(() => { field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    const press = (name) => globalThis.__act(() => { sHost.querySelector(`button[aria-label*="${name}"]`).click(); });

    type('');
    check('clearing the field leaves it empty (not rewritten to the minimum)', field.value === '', JSON.stringify(field.value));
    check('…and tells the parent nothing yet', s.calls.length === 0, JSON.stringify(s.calls));
    leave();
    check('leaving it empty puts the last value back', field.value === '30' && s.calls.length === 0, `${field.value} / ${JSON.stringify(s.calls)}`);

    type(''); type('4');
    check('a digit below the minimum stays as typed while the field is being edited', field.value === '4', field.value);
    type(field.value + '5');
    check('…so the next digit makes 45, not 55', field.value === '45' && s.calls.at(-1) === 45, `${field.value} / ${JSON.stringify(s.calls)}`);
    leave();
    check('leaving the field keeps the 45', field.value === '45' && s.calls.at(-1) === 45, `${field.value} / ${JSON.stringify(s.calls)}`);

    type('4'); leave();
    check('leaving it on a number below the minimum clamps to the minimum', field.value === '5' && s.calls.at(-1) === 5, `${field.value} / ${JSON.stringify(s.calls)}`);
    type('500');
    check('a number above the maximum is not passed on while typing', s.calls.at(-1) === 5 && field.value === '500', `${field.value} / ${JSON.stringify(s.calls)}`);
    enter();
    check('Enter clamps it to the maximum', field.value === '120' && s.calls.at(-1) === 120, `${field.value} / ${JSON.stringify(s.calls)}`);
    type('');
    press('Less');
    check('an arrow replaces what was typed with the stepped value', field.value === '115' && s.calls.at(-1) === 115, `${field.value} / ${JSON.stringify(s.calls)}`);
    s.unmount();
    sHost.remove();
}

console.log(`\n${pass} passed, ${fail} failed`);
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* swept later */ }
process.exit(fail ? 1 : 0);
