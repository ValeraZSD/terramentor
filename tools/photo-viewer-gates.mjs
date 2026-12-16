#!/usr/bin/env node
// A topic photo opens full screen, and its credit lives there.
//
// A lesson, a topic's page, a photo card and photo practice show a photo with
// its example name and what to look at, and nothing more under it: the
// author, the licence and the archive's page for the file are one press away,
// along the bottom of the full-screen view (the free licences allow the credit
// "in any reasonable manner based on the medium", a link to a page that holds
// it included). The view is the chat's picture viewer, not a second one.
//
//   1. a lesson figure: the name and what to look at, no credit text and no
//      archive link; the photo is a button that opens a dialog;
//   2. the open view: the name on top; along the bottom the author, the
//      licence linked to its deed and "Wikimedia Commons" linked to the file
//      page, each opening a new tab; no download (the original is on the
//      file page); Escape closes it and gives focus back to the photo;
//   3. a drawing says "Drawing:"; a photo with no author still names its
//      licence and its page; an address that is not safe is plain text;
//   4. a lesson's photo strip opens as one album, its credit following the
//      photo shown;
//   5. a press inside the view never reaches the card around the photo (a
//      flash card turns on a press);
//   6. no other screen draws a credit, and the card and practice photos open
//      the same view.

import { mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 500)}` : ''}`); }
};
const section = title => console.log(`\n${title}`);

// ---- the page ----------------------------------------------------------------------
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const k of ['HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'MutationObserver']) if (window[k]) globalThis[k] = window[k];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
window.matchMedia = q => ({ matches: /pointer:\s*fine|hover:\s*hover/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
window.ResizeObserver = globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
window.HTMLElement.prototype.scrollIntoView = () => {};
window.fetch = globalThis.fetch = async () => { throw new Error('no network here'); };

const stubs = {
    'react-i18next': 'export const useTranslation = () => ({ t: (k, o) => (o ? k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => o[n]) : k), i18n: { language: "en" } });',
    'store': 'export const useStore = sel => sel({}); export const themeKeyOf = (t, tint) => `${t}:${tint}`;',
    'api': 'export const api = { attachmentFileUrl: id => `/api/ai/attachments/${id}/file` };',
    'clock': 'export function useStudyClock() {}',
    'i18n': 'export const currentLocale = () => "en"; export default { language: "en" };',
};
const cacheRoot = join(repoRoot, 'node_modules', '.cache');
mkdirSync(cacheRoot, { recursive: true });
const cacheDir = mkdtempSync(join(cacheRoot, 'photo-viewer-gates-'));
process.once('exit', () => rmSync(cacheDir, { recursive: true, force: true }));
const bundle = join(cacheDir, 'photo.cjs');
await esbuild.build({
    stdin: { contents: "export * from './src/components/TopicPhoto.tsx';", resolveDir: repoRoot, loader: 'ts' },
    bundle: true, format: 'cjs', platform: 'node', outfile: bundle, jsx: 'automatic', packages: 'external', logLevel: 'silent',
    plugins: [{
        name: 'stubs',
        setup(b) {
            b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.\/)+api$/ }, () => ({ path: 'api', namespace: 'stub' }));
            b.onResolve({ filter: /\/hooks\/useStudyClock$/ }, () => ({ path: 'clock', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, a => ({ contents: stubs[a.path], loader: 'js', resolveDir: repoRoot }));
        },
    }],
});
const React = require('react');
const { createRoot } = require('react-dom/client');
const P = require(bundle);
const act = fn => React.act(fn);
const settle = (ms = 10) => act(async () => { await new Promise(r => setTimeout(r, ms)); });

const hash = c => c.repeat(64);
const photo = (o = {}) => ({
    uuid: o.uuid ?? 'p1', hash: o.hash ?? hash('a'), subject: o.subject ?? 'Tōdai-ji Great Buddha Hall',
    shows: o.shows ?? 'The wide hipped roof with its curved ridge.', width: 1200, height: 800,
    author: o.author === undefined ? 'Ann Lee' : o.author,
    licence: o.licence ?? 'CC BY-SA 3.0',
    licenceUrl: o.licenceUrl ?? 'https://creativecommons.org/licenses/by-sa/3.0',
    sourceUrl: o.sourceUrl ?? 'https://commons.wikimedia.org/wiki/File:Todaiji.jpg',
    checked: true,
});

const host = document.createElement('div');
document.body.append(host);
const root = createRoot(host);
// The card around the photo, turning on a press as a flash card does: a press
// on a control of its own (the photo's button) is the control's
// (useTapGuard's ownsItsClick); any other press that reaches it turns it.
let cardPresses = 0;
const onCard = e => {
    const hit = e.target.closest?.('a[href],button');
    if (!(hit && e.currentTarget.contains(hit))) cardPresses++;
};
const mount = el => act(() => root.render(React.createElement('div', { 'data-card': '', onClick: onCard }, el)));

const dialog = () => document.querySelector('[role="dialog"][aria-modal="true"]');
const title = () => { const d = dialog(); return d ? document.getElementById(d.getAttribute('aria-labelledby'))?.textContent : null; };
const links = el => [...(el?.querySelectorAll('a[href]') ?? [])];
const opener = () => host.querySelector('button[aria-haspopup="dialog"]');
const click = async el => {
    if (!el) throw new Error('a control this suite presses is not on screen (see the FAIL above)');
    await act(async () => { el.focus(); el.click(); });
    await settle();
};
const key = async (el, k) => {
    await act(async () => { el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
    await settle();
};
const CREDIT_TEXT = /Ann Lee|CC BY|Wikimedia|Photo:|Drawing:/;

section('1. a lesson figure: the name and what to look at, and no credit');
await mount(React.createElement(P.TopicPhotoFigure, { photo: photo() }));
{
    const fig = host.querySelector('figure');
    ok('the figure names the example and says what to look at', /Tōdai-ji Great Buddha Hall/.test(fig?.textContent || '') && /hipped roof/.test(fig?.textContent || ''), fig?.textContent);
    ok('no author, licence or archive is written under the photo', !CREDIT_TEXT.test(fig?.textContent || ''), fig?.textContent);
    ok('and nothing under it links anywhere', links(fig).length === 0, links(fig).map(a => a.href).join(' '));
    const b = opener();
    ok('the photo is a button that opens a dialog', !!b && !!b.querySelector('img') && b.getAttribute('type') === 'button', host.innerHTML.slice(0, 300));
    ok('its name is the photo\'s description, as the picture\'s was', b?.querySelector('img')?.getAttribute('alt') === 'Tōdai-ji Great Buddha Hall. The wide hipped roof with its curved ridge.');
    ok('it shows it can be pressed: a zoom pointer and a focus ring', /cursor-zoom-in/.test(b?.className || '') && /focus-visible:ring/.test(b?.className || ''), b?.className);
    ok('nothing is open before the press', !dialog());
}

section('2. the open view: the name on top, the credit along the bottom');
{
    cardPresses = 0;
    await click(opener());
    const d = dialog();
    ok('a press opens a modal dialog over the app', !!d);
    ok('the press did not reach the card around the photo', cardPresses === 0, String(cardPresses));
    ok('it is named by the example', title() === 'Tōdai-ji Great Buddha Hall', title());
    const credit = d?.querySelector('[data-viewer-footer]');
    ok('the credit sits in the view\'s footer', !!credit, d?.innerHTML.slice(0, 400));
    ok('it names the author', /Ann Lee/.test(credit?.textContent || ''), credit?.textContent);
    ok('and says it is a photo', /^Photo:/.test(credit?.textContent?.trim() || ''), credit?.textContent);
    const [lic, src] = links(credit);
    ok('the licence links to its deed', lic?.textContent === 'CC BY-SA 3.0' && lic.getAttribute('href') === 'https://creativecommons.org/licenses/by-sa/3.0', lic?.outerHTML);
    ok('"Wikimedia Commons" links to the file\'s page', src?.textContent === 'Wikimedia Commons' && src.getAttribute('href') === 'https://commons.wikimedia.org/wiki/File:Todaiji.jpg', src?.outerHTML);
    ok('both open in a new tab without handing it this page', [lic, src].every(a => a?.getAttribute('target') === '_blank' && /noopener/.test(a.getAttribute('rel') || '')));
    ok('no download: the original is on the file page', !links(d).some(a => a.hasAttribute('download')), links(d).map(a => a.outerHTML).join(' '));
    ok('one photo alone has no count, strip or arrows', !d?.querySelector('[data-album-strip]') && !/ of /.test(d?.querySelector('[aria-live]')?.textContent || ''));
    cardPresses = 0;
    await click(src);
    ok('a press on a credit link does not reach the card', cardPresses === 0, String(cardPresses));
    const beside = d?.querySelector('[data-album-track] > div');
    await act(async () => { beside.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5, pointerType: 'mouse', isPrimary: true })); });
    await click(beside);
    ok('a press beside the photo closes the view, and does not reach the card either', !dialog() && cardPresses === 0, String(cardPresses));
    await click(opener());
    await key(dialog(), 'Escape');
    ok('Escape closes it', !dialog());
    ok('and the focus is back on the photo', document.activeElement === opener(), document.activeElement?.outerHTML?.slice(0, 120));
}

section('3. a drawing, a photo with no author, an address that is not safe');
{
    await mount(React.createElement(P.TopicPhotoFigure, { photo: photo({ author: null, sourceUrl: 'https://commons.wikimedia.org/wiki/File:Verkeersbord_B6.svg', subject: 'Give way' }) }));
    await click(opener());
    const credit = dialog()?.querySelector('[data-viewer-footer]');
    ok('a drawing says "Drawing:"', /^Drawing:/.test(credit?.textContent?.trim() || ''), credit?.textContent);
    ok('no author: the licence and the page are still there, and no empty part', links(credit).length === 2 && !/·\s*·|:\s*·/.test(credit?.textContent || ''), credit?.textContent);
    await key(dialog(), 'Escape');
    await mount(React.createElement(P.TopicPhotoFigure, { photo: photo({ uuid: 'p9', sourceUrl: 'javascript:alert(1)', licenceUrl: 'https://user:pw@example.com/x' }) }));
    await click(opener());
    const bad = dialog()?.querySelector('[data-viewer-footer]');
    ok('a page or deed address that is not safe (a script, a password in it) is shown as plain text, never a link', links(bad).length === 0 && /Wikimedia Commons/.test(bad?.textContent || ''), bad?.innerHTML);
    await key(dialog(), 'Escape');
    await mount(React.createElement(P.TopicPhotoFigure, { photo: photo({ hash: 'not-a-hash' }) }));
    ok('a photo with no stored file draws nothing, and nothing to press', !host.querySelector('figure') && !opener());
}

section('4. a lesson\'s photo strip opens as one album');
{
    const strip = [photo({ uuid: 'a' }), photo({ uuid: 'b', hash: hash('b'), subject: 'Byōdō-in Phoenix Hall', author: 'Bo Ma', licence: 'CC BY 4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0' })];
    await mount(React.createElement(P.TopicPhotoGrid, { photos: strip }));
    const buttons = [...host.querySelectorAll('button[aria-haspopup="dialog"]')];
    ok('each photo in the strip is its own button, and none carries a credit', buttons.length === 2 && !CREDIT_TEXT.test(host.textContent || ''), host.textContent);
    await click(buttons[1]);
    ok('the second photo opens at itself, "2 of 2"', title() === 'Byōdō-in Phoenix Hall' && /2 of 2/.test(dialog()?.textContent || ''), dialog()?.textContent?.slice(0, 200));
    ok('with its own credit', /Bo Ma/.test(dialog()?.querySelector('[data-viewer-footer]')?.textContent || ''));
    ok('the strip is labelled as photos, not as a message\'s', dialog()?.querySelector('[data-album-strip] [role="group"]')?.getAttribute('aria-label') === 'Photos');
    const prev = [...dialog().querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Previous photo');
    await click(prev);
    ok('the credit follows the photo shown', title() === 'Tōdai-ji Great Buddha Hall' && /Ann Lee/.test(dialog()?.querySelector('[data-viewer-footer]')?.textContent || ''), dialog()?.querySelector('[data-viewer-footer]')?.textContent);
    await key(dialog(), 'Escape');
}

section('5. no other screen draws a credit; cards and practice open the same view');
{
    const files = [];
    const walk = d => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(n)) files.push(p); } };
    walk(join(repoRoot, 'src'));
    const drawers = files.filter(f => /<PhotoCredit\b/.test(readFileSync(f, 'utf8'))).map(f => relative(repoRoot, f).replace(/\\/g, '/'));
    ok('the credit is drawn in one place only, the picture the viewer shows', drawers.length === 1 && drawers[0] === 'src/components/TopicPhoto.tsx', drawers.join(', '));
    const tp = readFileSync(join(repoRoot, 'src/components/TopicPhoto.tsx'), 'utf8');
    ok('and there only as the view\'s footer', /footer:\s*<PhotoCredit\b/.test(tp));
    const importers = files.filter(f => /import[^;]*\bPhotoCredit\b[^;]*from/.test(readFileSync(f, 'utf8'))).map(f => relative(repoRoot, f));
    ok('no screen imports the credit line itself', importers.length === 0, importers.join(', '));
    for (const f of ['src/components/CardMedia.tsx', 'src/components/PhotoPractice.tsx']) {
        ok(`${f} opens a credited photo in the viewer`, /<PhotoOpener\b/.test(readFileSync(join(repoRoot, f), 'utf8')));
    }
    const viewers = files.filter(f => /role="dialog"/.test(readFileSync(f, 'utf8')) && /aria-modal/.test(readFileSync(f, 'utf8')) && /<img\b|MarkedImage/.test(readFileSync(f, 'utf8')));
    ok('the photos use the chat\'s viewer, not a second full-screen picture view', viewers.map(f => relative(repoRoot, f).replace(/\\/g, '/')).every(f => f === 'src/components/attachments/ImageViewer.tsx'), viewers.join(', '));
}

await act(async () => root.unmount());
host.remove();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
