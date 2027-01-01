#!/usr/bin/env node
/**
 * tools/panel-fit-gates.mjs — a course's columns fit the room they have: the
 * sidebar, the view in the middle and a topic's panel never run past the box
 * that holds them, whatever the window, the stored widths and the assistant.
 *
 *   node tools/panel-fit-gates.mjs                 every case below, in the built app
 *   node tools/panel-fit-gates.mjs --only 1280     only the cases whose name contains "1280"
 *   node tools/panel-fit-gates.mjs --browser <p>   a Chromium-based browser (default: Edge or Chrome)
 *   node tools/panel-fit-gates.mjs --shots <dir>   also a screenshot of every case
 *   node tools/panel-fit-gates.mjs --theme dark    the same cases in the dark theme
 *
 * WHY. The topic panel was drawn at its stored width (300-600px) inside a row
 * that clips, beside the course sidebar and the view in the middle. With the
 * assistant docked, that row is the window less the assistant: at 1280 with the
 * assistant at its default 520px it is 760px, the sidebar takes 256, and a panel
 * stored at 600 had 504px to stand in. The middle view went to nothing and the
 * panel's last ~96px (its Close button, the ends of its lines, its cards) were
 * cut off. The width was capped against the WINDOW, never against the room.
 *
 * Each case sets the stored widths and the language, opens a topic on the
 * course Dashboard (or none), docks the assistant or not, and then, at
 * 1024/1100/1280/1440 x 800:
 *
 *  1. No visible control and no line of text in the app column (everything but
 *     the assistant) runs past the side of a box that clips it. A box that
 *     scrolls sideways on purpose (a tab rail) does not count, and neither does
 *     a line cut with an ellipsis on purpose (`truncate`).
 *  2. With a topic open, its Close button is inside the window and is what a
 *     pointer at its centre would press.
 *  3. With a topic open, the middle view is either at least 20rem wide or not
 *     drawn at all: never a strip.
 *
 * And on a phone (390 wide in English, 360 in German), every Settings page:
 *
 *  4. A line that holds only controls (a menu under its name, a slider and its
 *     value, buttons under a text) ends where the card's content ends. Each
 *     control used to keep the width of its own words there, so two rows of one
 *     card ended in two places, neither of them the card's edge.
 *
 * The data is the invented course from tools/docs-fixture.mjs in a scratch
 * library (the scratch server sets its library paths in its own process). No
 * model and no network. Without Edge or Chrome it is SKIPPED locally and fails
 * in CI; a CI runner that is not Windows skips it, as page-scroll-gates does.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const only = value('--only');
const shots = value('--shots');
const theme = value('--theme') ?? 'light';
if (shots) mkdirSync(shots, { recursive: true });

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? `\n${extra}` : ''}`); }
};

delete process.env.__COMPAT_LAYER;

if (process.env.CI && process.platform !== 'win32') {
    console.log(`SKIPPED: the columns are measured on Windows; this CI runner is ${process.platform}`);
    process.exit(0);
}

const { visit, findBrowser, removeScratch } = await import(pathToFileURL(join(ROOT, 'tools', 'docs-shots.mjs')).href);
const { prepare } = await import(pathToFileURL(join(ROOT, 'tools', 'docs-fixture.mjs')).href);

let browserPath;
try {
    browserPath = findBrowser(value('--browser'));
} catch {
    if (process.env.CI) { console.log('  FAIL  no Edge or Chrome to run the screens in'); console.log('0 passed, 1 failed'); process.exit(1); }
    console.log('SKIPPED: no Edge or Chrome found (pass --browser <path>)');
    process.exit(0);
}

// dist/, built from the sources being checked (as page-scroll-gates does).
function newest(path) {
    if (!existsSync(path)) return 0;
    const st = statSync(path);
    if (!st.isDirectory()) return st.mtimeMs;
    let most = 0;
    for (const name of readdirSync(path)) most = Math.max(most, newest(join(path, name)));
    return most;
}
const built = existsSync(join(ROOT, 'dist', 'index.html')) ? statSync(join(ROOT, 'dist', 'index.html')).mtimeMs : 0;
const sources = Math.max(...['src', 'public', 'index.html', 'vite.config.ts', 'tailwind.config.js', 'postcss.config.js'].map((p) => newest(join(ROOT, p))));
if (sources > built) {
    console.log(built ? 'dist/ is older than the sources: building it' : 'no dist/: building it');
    const run = spawnSync(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--logLevel', 'warn'], { cwd: ROOT, stdio: 'inherit' });
    if (run.status !== 0) { console.log('  FAIL  vite build'); console.log('0 passed, 1 failed'); process.exit(1); }
}

// ---------------------------------------------------------------------------
// What is measured in the page.
// ---------------------------------------------------------------------------

/**
 * Everything in the app column that is drawn and runs past the inline side of
 * a box that clips it. Controls by their box, text by its line boxes (a Range),
 * so a word cut in half inside a wide paragraph is caught as well as a button.
 *
 * A clipping box is one whose `overflow-x` is not `visible`. One that scrolls
 * sideways ON PURPOSE (a tab rail: its class says `overflow-x-auto` or
 * `overflow-x-scroll`) is skipped: what is past its edge is a scroll away. A
 * box that scrolls DOWN (`overflow-y-auto`) also computes `overflow-x: auto`,
 * and content past its side is just as cut for a reader, so it counts.
 */
const CUT = `(() => {
    const assistant = document.querySelector('[role="separator"][aria-valuenow]')?.closest('aside');
    const skip = (el) => !el || (assistant && assistant.contains(el));
    const rail = (a) => typeof a.className === 'string' && /(^|\\s)(overflow-x-(auto|scroll)|overflow-auto)(\\s|$)/.test(a.className) && a.scrollWidth > a.clientWidth + 1;
    const hiddenTwin = (el) => {
        for (let a = el; a && a !== document.body; a = a.parentElement) {
            const s = getComputedStyle(a);
            if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0' || s.position === 'fixed') return true;
            if (s.position === 'absolute' && a.offsetWidth <= 1 && a.offsetHeight <= 1) return true;
            if (s.clip && s.clip !== 'auto') return true;
        }
        return false;
    };
    const name = (el) => {
        const cls = typeof el.className === 'string' ? el.className.trim().split(/\\s+/).slice(0, 4).join('.') : '';
        const text = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
        return el.tagName.toLowerCase() + (cls ? '.' + cls : '') + (text ? ' "' + text + '"' : '');
    };
    /** The first box from 'from' up to the page that clips the rect sideways, and by how much. */
    const cutBy = (from, rect) => {
        if (rect.width < 1 || rect.height < 1) return null;
        for (let a = from; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
            const s = getComputedStyle(a);
            if (s.overflowX === 'visible') continue;
            if (s.textOverflow === 'ellipsis') return null;
            if (rail(a)) return null;
            const b = a.getBoundingClientRect();
            const bl = b.left + a.clientLeft, br = bl + a.clientWidth;
            const over = Math.max(bl - rect.left, rect.right - br);
            if (over > 1.5) return { box: a, over: Math.round(over) };
        }
        return null;
    };
    const out = [];
    const seen = new Set();
    const note = (el, what, c) => {
        const key = c.box;
        if (seen.has(el)) return;
        seen.add(el);
        out.push(what + ' cut by ' + c.over + 'px at the side of ' + name(key).slice(0, 70));
    };
    const CONTROLS = 'button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="checkbox"], [role="switch"]';
    for (const el of document.querySelectorAll(CONTROLS)) {
        if (skip(el) || !el.getClientRects().length || hiddenTwin(el)) continue;
        const c = cutBy(el.parentElement, el.getBoundingClientRect());
        if (c) note(el, name(el), c);
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const el = n.parentElement;
        if (!n.data.trim() || skip(el) || !el.getClientRects().length || el.closest('svg, math, .katex-mathml, script, style') || hiddenTwin(el)) continue;
        range.selectNodeContents(n);
        for (const r of range.getClientRects()) {
            // From the text's own element: a 'truncate' line clips its own text.
            const c = cutBy(el, r);
            if (c) { note(el, 'text "' + n.data.trim().replace(/\\s+/g, ' ').slice(0, 40) + '"', c); break; }
        }
    }
    return out;
})()`;

/** The topic's Close: in the window, and what a pointer at its centre presses. */
const CLOSE = `(() => {
    const b = [...document.querySelectorAll('[data-close]')].find((e) => e.getClientRects().length);
    if (!b) return { found: false };
    const r = b.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    return { found: true, inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, pressable: !!hit && b.contains(hit), x: Math.round(x), right: Math.round(r.right), w: innerWidth };
})()`;

/** The middle view's width, the panel's and the sidebar's (0 when not drawn). */
const COLUMNS = `(() => {
    const w = (el) => el && el.getClientRects().length ? Math.round(el.getBoundingClientRect().width) : 0;
    const panel = document.querySelector('[data-close]')?.closest('aside');
    const sidebar = document.querySelector('[data-course-sidebar]');
    const middle = document.querySelector('[data-workspace-center]') ?? (panel ? panel.previousElementSibling : null);
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const row = panel?.parentElement?.clientWidth ?? 0;
    // Its minimum (src/utils/workspaceFit.ts).
    return { panel: w(panel), sidebar: w(sidebar), middle: w(middle), rem, least: 20 * rem };
})()`;

/**
 * Settings: the lines of drawn controls with nothing else beside them that stop
 * short of the card's content edge, and how many such lines were read. The card
 * is the nearest box with side padding; a line is everything at the control's
 * own height. A switch, a tickbox and a link in a text are not the line's to
 * stretch, and the start may be indented under its own name.
 */
const SHORT_LINES = `(() => {
    const shown = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.opacity !== '0' && !e.closest('.sr-only, [aria-hidden="true"]'); };
    const seen = (c) => c && c !== 'transparent' && !/[,/] ?0\\)$/.test(c);
    const drawn = (e) => { const s = getComputedStyle(e); return e.type === 'range' || seen(s.backgroundColor) || (parseFloat(s.borderTopWidth) > 0 && seen(s.borderTopColor)); };
    const CONTROL = 'button, select, textarea, a[href], [role="combobox"], [role="radiogroup"], input:not([type="checkbox"], [type="radio"], [type="hidden"], [type="file"])';
    const page = document.querySelector('main');
    const cardOf = (e) => { for (let a = e.parentElement; a && a !== page; a = a.parentElement) { const s = getComputedStyle(a); if (parseFloat(s.paddingLeft) >= 8 && parseFloat(s.paddingRight) >= 8 && a.offsetWidth > 200) return a; } return null; };
    const short = new Map();
    let lines = 0;
    for (const e of page.querySelectorAll(CONTROL)) {
        if (!shown(e) || !drawn(e) || e.matches('[role="switch"], [role="radio"], [role="checkbox"]') || e.parentElement.closest('button, a, [role="radiogroup"], nav, header')) continue;
        const card = cardOf(e);
        if (!card) continue;
        const c = card.getBoundingClientRect(), s = getComputedStyle(card), r = e.getBoundingClientRect(), middle = r.top + r.height / 2;
        const start = c.left + parseFloat(s.paddingLeft), end = c.right - parseFloat(s.paddingRight);
        let from = r.left, to = r.right, words = false;
        const walk = document.createTreeWalker(card, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
            if (e.contains(n)) continue;
            const text = n.nodeType === 3;
            if (text ? !n.data.trim() || !shown(n.parentElement) : !n.matches(CONTROL + ', label, [role="switch"]') || !shown(n)) continue;
            let rects = [];
            if (text) { const g = document.createRange(); g.selectNodeContents(n); rects = [...g.getClientRects()]; } else rects = [n.getBoundingClientRect()];
            for (const q of rects) {
                // Anything at the control's height: its middle can fall between two lines of its name.
                if (q.width < 1 || q.top > r.bottom - 3 || q.bottom < r.top + 3) continue;
                from = Math.min(from, q.left); to = Math.max(to, q.right);
                if (text && !n.parentElement.closest(CONTROL)) words = true;
            }
        }
        if (words && r.left > start + 4) continue;   // beside its name: its own width is right there
        lines++;
        const before = Math.round(from - start), after = Math.round(end - to);
        if (after < -3) short.set(Math.round(middle) + ' over', '"' + (e.getAttribute('aria-label') || e.textContent || e.id || e.type).trim().replace(/\\s+/g, ' ').slice(0, 40) + '": ' + -after + 'px past the edge');
        else if (after > 10 || before > 28) short.set(Math.round(middle) + ' ' + after, '"' + (e.getAttribute('aria-label') || e.textContent || e.id || e.type).trim().replace(/\\s+/g, ' ').slice(0, 40) + '": ' + (after > 10 ? after + 'px empty after it' : before + 'px empty before it'));
    }
    return { lines, short: [...short.values()] };
})()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// The cases.
// ---------------------------------------------------------------------------

// In any language: the docked assistant is the aside holding the resize
// separator, and the `a` key opens it (its button's title is translated).
const ASSISTANT = `document.querySelector('[role="separator"][aria-valuenow]')?.closest('aside')`;

/**
 * One case: the stored widths and language, a course screen, the assistant.
 * `assistantWidth` is what a drag would have left in the browser's storage.
 */
function reachCase({ panel = 420, sidebar = 256, assistant = false, assistantWidth = null, topic = true, lang = 'en', larger = false }) {
    return async (page, ctx) => {
        await page.setting('detailPanelWidth', String(panel));
        await page.setting('sidebarWidth', String(sidebar));
        await page.setting('ui_language', lang);
        await page.setting('theme', theme);
        // "Larger text and buttons" at 160%: the sidebar then has a floor of its own (index.css).
        await page.setting('larger_ui', larger ? 'true' : 'false');
        if (larger) await page.setting('ui_scale', 160);
        await page.evaluate(`(() => { ${assistantWidth == null ? "localStorage.removeItem('assistant.width')" : `localStorage.setItem('assistant.width', '${assistantWidth}')`}; return 1; })()`);
        const path = `/project/${ctx.ids.project}/dashboard${topic ? `/${ctx.ids.study}` : ''}`;
        await page.go(path, null);
        await page.waitFor(topic ? `document.querySelector('[data-close]')` : `document.querySelector('[data-course-sidebar]')`, topic ? 'the topic panel' : 'the course sidebar');
        if (assistant) {
            await page.evaluate('document.activeElement?.blur(), 1');
            for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', text: type === 'keyDown' ? 'a' : undefined, windowsVirtualKeyCode: 65 });
            await page.waitFor(ASSISTANT, 'the docked assistant');
        }
        await sleep(1500);
    };
}

const CASES = {};
const SIZES = [1024, 1100, 1280, 1440].map((width) => ({ width, height: 800, scale: 1 }));
for (const size of SIZES) {
    const at = (name, c) => { CASES[`${size.width} ${name}`] = { size, c }; };
    for (const assistant of [false, true]) {
        const a = assistant ? 'assistant docked' : 'assistant closed';
        for (const panel of [300, 420, 600]) at(`${a}, panel ${panel}`, { assistant, panel });
        at(`${a}, no topic`, { assistant, topic: false });
    }
    at('assistant docked, panel 420, sidebar 600', { assistant: true, panel: 420, sidebar: 600 });
    at('assistant dragged to 800, panel 420', { assistant: true, panel: 420, assistantWidth: 800 });
}
// Larger text and buttons at 160%: the sidebar's floor is 17.5rem or 30% of the row.
CASES['1280 larger text, assistant docked, panel 420, sidebar 200'] = { size: SIZES[2], c: { assistant: true, panel: 420, sidebar: 200, larger: true } };
CASES['1440 larger text, assistant closed, panel 600, sidebar 200'] = { size: SIZES[3], c: { panel: 600, sidebar: 200, larger: true } };
CASES['1440 larger text, assistant docked, panel 600, sidebar 200'] = { size: SIZES[3], c: { assistant: true, panel: 600, sidebar: 200, larger: true } };
// Right to left: the panel docks at the other side; the same room rules hold.
CASES['1280 right to left, assistant docked, panel 600'] = { size: SIZES[2], c: { assistant: true, panel: 600, lang: 'ar' } };
CASES['1440 right to left, assistant closed, panel 600'] = { size: SIZES[3], c: { panel: 600, lang: 'ar' } };
// The handles. With the assistant docked at 1440 the row is 920px: the panel's
// far edge is the assistant's, not the window's, so a drag to 320 is 320; the
// sidebar stops where the middle view (20rem) and the panel (300) still fit.
CASES['1440 drag the panel to 320, assistant docked'] = { size: SIZES[3], c: { assistant: true, panel: 420 }, drag: { handle: 'panel', to: 320, expect: 320 } };
CASES['1440 drag the sidebar to 500, assistant docked'] = { size: SIZES[3], c: { assistant: true, panel: 420 }, drag: { handle: 'sidebar', to: 500, expect: 300 } };
CASES['1440 right to left, drag the panel to 500'] = { size: SIZES[3], c: { panel: 420, lang: 'ar' }, drag: { handle: 'panel', to: 500, expect: 500 } };
// The window narrows mid-drag until the middle view goes: the moves made then
// leave the width the drag had reached, and it is back when the room returns.
CASES['1440 drag the panel to 330, window narrows mid-drag'] = { size: SIZES[3], c: { assistant: true, panel: 420 }, drag: { handle: 'panel', to: 330, expect: 330, narrowTo: 1024 } };

/** The column a handle sizes, and the handle on its edge. */
const COLUMN = {
    panel: `document.querySelector('[data-close]')?.closest('aside')`,
    sidebar: `document.querySelector('[data-course-sidebar]')`,
};
/** Drag a column's handle so that the column would be `to` px wide, as a mouse does. */
async function drag(page, { handle, to, narrowTo }, size) {
    const at = await page.evaluate(`(() => {
        const col = ${COLUMN[handle]};
        const grip = col && [...col.children].find((c) => getComputedStyle(c).cursor === 'col-resize');
        if (!grip) return null;
        const g = grip.getBoundingClientRect(), r = col.getBoundingClientRect();
        const rtl = getComputedStyle(document.documentElement).direction === 'rtl';
        // The panel grows away from its far (inline-end) edge, the sidebar away from its near one.
        const target = ${JSON.stringify(handle)} === 'panel' ? (rtl ? r.left + ${to} : r.right - ${to}) : (rtl ? r.right - ${to} : r.left + ${to});
        return { x: g.left + g.width / 2, y: g.top + g.height / 2, target };
    })()`);
    if (!at) throw new Error(`no resize handle on the ${handle}`);
    const mouse = (type, x, extra = {}) => page.send('Input.dispatchMouseEvent', { type, x, y: at.y, button: 'left', ...extra });
    await mouse('mouseMoved', at.x, { button: 'none' });
    await mouse('mousePressed', at.x, { clickCount: 1 });
    for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', at.x + (at.target - at.x) * i / 8, { buttons: 1 }); await sleep(40); }
    let hidden = null;
    if (narrowTo) {
        // Still holding the button: the window narrows until the middle view is gone.
        await page.send('Emulation.setDeviceMetricsOverride', { width: narrowTo, height: size.height, deviceScaleFactor: 1, mobile: false });
        await sleep(600);
        hidden = await page.evaluate(`(document.querySelector('[data-workspace-center]')?.offsetWidth ?? -1) === 0`);
        for (let i = 1; i <= 4; i++) { await mouse('mouseMoved', at.target - 20 * i, { buttons: 1 }); await sleep(40); }
    }
    await mouse('mouseReleased', at.target, { clickCount: 1 });
    if (narrowTo) await page.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: false });
    await sleep(800);
    return { hidden };
}

const t0 = Date.now();

// Settings on a phone: every page, with whatever starts closed opened.
const PAGES = ['general', 'accessibility', 'learning', 'ai', 'web', 'devices', 'library'];
const OPEN_ALL = `document.querySelectorAll('main details:not([open]) > summary').forEach((s) => s.click()),
    [...document.querySelectorAll('main button[aria-expanded="false"]')].filter((b) => !b.getAttribute('aria-haspopup') && b.getAttribute('role') !== 'combobox').forEach((b) => b.click()), 1`;
const phone = {};
for (const [lang, width] of [['en', 390], ['de', 360]]) for (const tab of PAGES) {
    const label = `${width} settings ${tab}, ${lang}`;
    if (only && !label.includes(only)) continue;
    phone[label] = async (page) => {
        await page.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true });
        await page.setting('ui_language', lang);
        await page.setting('theme', theme);
        await page.go(`/settings#${tab}`, null);
        await page.waitFor(`document.querySelector('main [data-setting-row]')`, 'the settings rows');
        for (let i = 0; i < 2; i++) { await page.evaluate(OPEN_ALL + (tab === 'devices' ? ", document.querySelector('[data-security-row=\"password\"] [data-setting-row] button')?.click(), 1" : '')); await sleep(400); }
        if (shots) writeFileSync(join(shots, `${label.replace(/[^\w]+/g, '-')}.png`), await page.png());
        const { lines, short } = await page.evaluate(SHORT_LINES);
        check(`${label}: a line of controls ends at the card's edge (${lines} read)`, lines > 0 && !short.length, short.map((x) => `        ${x}`).join('\n'));
        await page.setting('ui_language', 'en');
    };
}
if (Object.keys(phone).length) {
    console.log('\nSettings on a phone:');
    const scratch = mkdtempSync(join(tmpdir(), 'panel-fit-gates-'));
    try {
        await visit('fixture', scratch, [{ states: Object.keys(phone) }], { width: 390, height: 844, scale: 1 }, browserPath, async () => { }, prepare, phone);
    } finally {
        removeScratch(scratch);
    }
}

for (const size of SIZES) {
    const mine = Object.entries(CASES).filter(([label, s]) => s.size === size && (!only || label.includes(only)));
    if (!mine.length) continue;
    console.log(`\n${size.width}x${size.height}:`);
    const run = {};
    for (const [label, s] of mine) {
        run[label] = async (page, ctx) => {
            await page.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: false });
            try {
                await reachCase(s.c)(page, ctx);
                if (s.drag) {
                    const { hidden } = await drag(page, s.drag, size);
                    if (s.drag.narrowTo) {
                        check(`${label}: at ${s.drag.narrowTo} the middle view is not drawn`, hidden === true);
                        const saved = await page.evaluate(`fetch('/api/settings').then((r) => r.json()).then((x) => Number(x.detailPanelWidth))`);
                        check(`${label}: the stored panel width is the ${s.drag.expect} the drag reached (${saved})`, Math.abs(saved - s.drag.expect) <= 2);
                    }
                    const got = await page.evaluate(`Math.round((${COLUMN[s.drag.handle]})?.getBoundingClientRect().width ?? -1)`);
                    check(`${label}: the ${s.drag.handle} is drawn ${s.drag.expect}px wide (${got})`, Math.abs(got - s.drag.expect) <= 2);
                }
                if (shots) writeFileSync(join(shots, `${label.replace(/[^\w]+/g, '-')}.png`), await page.png());
                const cut = await page.evaluate(CUT);
                check(`${label}: nothing in the app column is cut at the side of a box`, !cut.length,
                    cut.slice(0, 8).map((x) => `        ${x}`).join('\n') + (cut.length > 8 ? `\n        ... and ${cut.length - 8} more` : ''));
                if (s.c.topic !== false) {
                    const close = await page.evaluate(CLOSE);
                    check(`${label}: the topic's Close is in the window and pressable`, close.found && close.inside && close.pressable,
                        `        ${JSON.stringify(close)}`);
                    const col = await page.evaluate(COLUMNS);
                    check(`${label}: the middle view is at least 20rem = ${col.least}px, or not drawn (${col.middle}px; panel ${col.panel}, sidebar ${col.sidebar})`,
                        col.middle === 0 || col.middle >= col.least - 1);
                    // With room for all three at their stored widths, nothing gives way.
                    const stored = { panel: s.c.panel ?? 420, sidebar: s.c.sidebar ?? 256 };
                    if (!s.c.assistant && !s.c.larger && !s.drag && size.width - stored.sidebar - 20 * col.rem >= stored.panel) {
                        check(`${label}: with room to spare the panel and sidebar keep their stored widths (${col.panel}, ${col.sidebar})`,
                            Math.abs(col.panel - stored.panel) <= 1 && Math.abs(col.sidebar - stored.sidebar) <= 1);
                    }
                }
                if (!s.drag) {
                    // Opening the assistant, or a narrow room, never rewrites the learner's widths.
                    const saved = await page.evaluate(`fetch('/api/settings').then((r) => r.json()).then((x) => [x.detailPanelWidth, x.sidebarWidth])`);
                    check(`${label}: the stored widths are untouched (${saved.join(', ')})`,
                        Number(saved[0]) === (s.c.panel ?? 420) && Number(saved[1]) === (s.c.sidebar ?? 256));
                }
            } catch (err) {
                check(`${label}: reached and measured`, false, `        ${err.message.split('\n')[0]}`);
            } finally {
                await page.setting('ui_language', 'en').catch(() => { });
                await page.setting('larger_ui', 'false').catch(() => { });
            }
        };
    }
    const scratch = mkdtempSync(join(tmpdir(), 'panel-fit-gates-'));
    try {
        await visit('fixture', scratch, [{ states: Object.keys(run) }], size, browserPath, async () => { }, prepare, run);
    } finally {
        removeScratch(scratch);
    }
}

console.log(`\n${Math.round((Date.now() - t0) / 1000)} s`);
console.log(`\npanel-fit gates: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
