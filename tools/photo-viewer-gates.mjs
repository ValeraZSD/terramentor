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
//      file page); Escape, also on a credit link, closes it and gives focus
//      back to the photo; neither the press that opens it nor any press
//      inside it reaches the card around the photo (a flash card turns on
//      any press);
//   3. a drawing says "Drawing:"; a photo with no author still names its
//      licence and its page; an address that is not safe is plain text;
//   4. a lesson's photo strip opens as one album, its credit following the
//      photo shown; one file kept twice opens as two pictures.

import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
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
    'store': 'export const useStore = sel => sel({ a11y: {} }); export const themeKeyOf = (t, tint) => `${t}:${tint}`;',
    'api': 'export const api = { attachmentFileUrl: id => `/api/ai/attachments/${id}/file`, mediaInfo: async () => null };',
    'css': '',
    'math': 'export default ({ content, children }) => content ?? children ?? null;',
    'clock': 'export function useStudyClock() {}',
    'i18n': 'export const currentLocale = () => "en"; export const k = s => s; export default { language: "en" };',
};
const cacheRoot = join(repoRoot, 'node_modules', '.cache');
mkdirSync(cacheRoot, { recursive: true });
const cacheDir = mkdtempSync(join(cacheRoot, 'photo-viewer-gates-'));
process.once('exit', () => rmSync(cacheDir, { recursive: true, force: true }));
const bundle = join(cacheDir, 'photo.cjs');
await esbuild.build({
    stdin: { contents: "export * from './src/components/TopicPhoto.tsx'; export { default as CardFace } from './src/components/CardFace.tsx'; export * from './src/components/attachments/viewerMotion.ts'; export { default as MarkedImage } from './src/components/attachments/MarkedImage.tsx'; export * from './src/utils/markLayout.ts';", resolveDir: repoRoot, loader: 'ts' },
    bundle: true, format: 'cjs', platform: 'node', outfile: bundle, jsx: 'automatic', packages: 'external', logLevel: 'silent',
    plugins: [{
        name: 'stubs',
        setup(b) {
            b.onResolve({ filter: /\/MathText$/ }, () => ({ path: 'math', namespace: 'stub' }));
            b.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'stub' }));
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
// The card around the photo, turning on ANY press that reaches it, as the
// topic flash card's plate does (FlashcardView: a bare onClick, no tap guard).
// A pointerdown that reaches it counts too: a guarded plate starts a tap there.
let cardPresses = 0;
const onCard = () => { cardPresses++; };
const mount = el => act(() => root.render(React.createElement('div', { 'data-card': '', onClick: onCard, onPointerDown: onCard }, el)));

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
    ok('nothing is open before the press', !dialog());
}

section('2. the open view: the name and the credit along the bottom');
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
    ok('the author on a line of its own, the licence and the archive on the next, so no dot is left alone at a line\'s start',
        [...(credit?.querySelectorAll('p') ?? [])].map(p => p.textContent).join('|') === 'Photo: Ann Lee|CC BY-SA 3.0 · Wikimedia Commons'
        // A line too narrow for both breaks behind the dot, which stays with the licence.
        && credit?.querySelector('p:last-child')?.className === '' && credit?.querySelector('p:last-child > span.whitespace-nowrap')?.textContent === 'CC BY-SA 3.0 ·', credit?.innerHTML);
    ok('the name stands over the credit, not along the top', !!d?.querySelector('h2') && d.querySelector('h2').compareDocumentPosition(credit) === 4 && d.querySelector('h2').parentElement === credit?.parentElement, d?.innerHTML.slice(0, 400));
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
    ok('opening it did not turn the card', cardPresses === 0, String(cardPresses));
    await click(opener());
    const link = links(dialog()?.querySelector('[data-viewer-footer]'))[0];
    await act(async () => { link.focus(); });
    await key(link, 'Escape');
    ok('Escape on a credit link closes the view', !dialog());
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
    // One file kept twice in a topic (two rows): the album still tells them apart.
    const errors = [];
    const was = console.error;
    console.error = (...a) => { errors.push(a.map(String).join(' ')); };
    await mount(React.createElement(P.TopicPhotoGrid, { photos: [photo({ uuid: 'x1' }), photo({ uuid: 'x2', subject: 'Tōdai-ji, again' })] }));
    await click(host.querySelector('button[aria-haspopup="dialog"]'));
    console.error = was;
    ok('one file twice in a strip opens as two pictures, keyed apart', dialog()?.querySelectorAll('[data-album-thumb]').length === 2 && !errors.some(e => /same key/.test(e)), errors.join(' | ').slice(0, 300));
    await key(dialog(), 'Escape');
}

section('5. holding the photo: a click closes, two zoom, a drag up or down closes');
{
    // jsdom lays nothing out: the fitted photo is 600 x 400 in the middle of a 1000 x 800 screen, its file 1200 wide.
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    const proto = window.HTMLElement.prototype;
    const real = proto.getBoundingClientRect;
    proto.getBoundingClientRect = function () {
        const r = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
        if (this.querySelector(':scope > [data-viewer-picture]')) return r(200, 200, 600, 400);
        if (this.tagName === 'IMG' && host.contains(this)) return r(40, 500, 150, 100);
        return real.call(this);
    };
    await mount(React.createElement(P.TopicPhotoFigure, { photo: photo() }));
    const picture = () => dialog()?.querySelector('[data-viewer-picture]');
    const stage = () => dialog()?.querySelector('[data-album-track]')?.parentElement;
    const zoomOf = () => Number(/scale\(([\d.]+)\)/.exec(picture()?.style.transform ?? '')?.[1] ?? 1);
    const moved = () => (/translate\((-?[\d.]+)px(?:, (-?[\d.]+)px)?\)/.exec(picture()?.style.transform ?? '') ?? [0, 0, 0]).slice(1).map(n => Number(n ?? 0));
    const ev = (type, o) => new window.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, pointerType: 'touch', ...o });
    const tapAt = async (x = 500, y = 400, o = {}) => act(async () => {
        picture().dispatchEvent(ev('pointerdown', { clientX: x, clientY: y, ...o }));
        picture().dispatchEvent(ev('pointerup', { clientX: x, clientY: y, ...o }));
        picture().dispatchEvent(ev('click', { clientX: x, clientY: y, ...o }));
    });
    const drag = async (points, { type = 'touch', end = 'pointerup', wait = 0 } = {}) => {
        await act(async () => {
            picture().dispatchEvent(ev('pointerdown', { clientX: points[0][0], clientY: points[0][1], pointerType: type }));
            for (const [x, y] of points.slice(1)) stage().dispatchEvent(ev('pointermove', { clientX: x, clientY: y, pointerType: type, button: -1, buttons: 1 }));
        });
        // Held still before the lift: no flick.
        if (wait) await settle(wait);
        if (end) await act(async () => { stage()?.dispatchEvent(ev(end, { clientX: points.at(-1)[0], clientY: points.at(-1)[1], pointerType: type })); });
        await settle();
    };
    const open = async () => { if (!dialog()) await click(opener()); };

    await open();
    ok('while it is open its place on the page is empty, so the photo is not seen twice', window.getComputedStyle(host.querySelector('img')).visibility === 'hidden');
    cardPresses = 0;
    await tapAt();
    ok('a tap waits a moment for a second one', !!dialog());
    await settle(P.DOUBLE_TAP_MS + 60);
    ok('then closes the view, as a tap opened it', !dialog());
    ok('without turning the card, and the photo is back in its place', cardPresses === 0 && window.getComputedStyle(host.querySelector('img')).visibility === 'visible', host.querySelector('img').closest('[data-marked-frame]')?.getAttribute('style'));

    await open();
    await tapAt(300, 300); await tapAt(305, 300);
    ok('two taps zoom in and leave the view open', zoomOf() === 2, picture()?.style.transform);
    await settle(P.DOUBLE_TAP_MS + 60);
    ok('and it stays', !!dialog() && zoomOf() === 2);
    ok('zoomed, the name, credit and strip are out of the way', dialog().querySelector('[data-viewer-footer]').parentElement.style.opacity === '0');
    await drag([[500, 400], [300, 380]], { wait: 150 });
    ok('a finger then moves the photo, and does not close it', !!dialog() && zoomOf() === 2 && moved()[0] < 0, picture()?.style.transform);
    await drag([[500, 400], [-3000, 400]], { wait: 150 });
    ok('never past its own edge', moved()[0] === -100, String(moved()));
    await tapAt(300, 300); await tapAt(300, 300);
    ok('two taps again bring it back to size', zoomOf() === 1, picture()?.style.transform);
    // The second press in time, its lift late.
    await tapAt(300, 300);
    await act(async () => { picture().dispatchEvent(ev('pointerdown', { clientX: 302, clientY: 300 })); });
    await settle(P.DOUBLE_TAP_MS + 60);
    ok('a second press held past the wait closes nothing', !!dialog());
    await act(async () => { picture().dispatchEvent(ev('pointerup', { clientX: 302, clientY: 300 })); picture().dispatchEvent(ev('click', { clientX: 302, clientY: 300 })); });
    ok('and zooms as it lifts', zoomOf() === 2, picture()?.style.transform);
    await key(dialog(), '0');
    await tapAt(300, 300);
    await act(async () => {
        picture().dispatchEvent(ev('pointerdown', { clientX: 302, clientY: 300 }));
        stage().dispatchEvent(ev('pointercancel', { clientX: 302, clientY: 300 }));
    });
    await tapAt(300, 300);
    ok('a second press the browser took away is no part of a later tap', zoomOf() === 1, picture()?.style.transform);
    await settle(P.DOUBLE_TAP_MS + 60);
    await open();
    await tapAt(300, 300, { pointerType: 'mouse' }); await tapAt(300, 300, { pointerType: 'mouse' });
    await settle(P.DOUBLE_TAP_MS + 60);
    await tapAt(300, 300, { pointerType: 'mouse' });
    await settle(P.DOUBLE_TAP_MS + 60);
    ok('a mouse click on a zoomed photo brings it back to size first', !!dialog() && zoomOf() === 1, picture()?.style.transform);

    await drag([[500, 400], [503, 430], [503, 460]], { wait: 150 });
    ok('a short drag down springs back', !!dialog() && !picture().style.transform, picture()?.style.transform);
    await drag([[500, 400], [500, 460], [500, 600]], { end: null });
    ok('dragged down, the photo follows and the black thins', moved()[1] === 200 && Number(dialog().querySelector('[data-viewer-black]').style.opacity) === 0.5, `${moved()} ${dialog().querySelector('[data-viewer-black]').style.opacity}`);
    await act(async () => { stage().dispatchEvent(ev('pointercancel', { clientX: 500, clientY: 600 })); });
    ok('a drag the browser takes away springs back', !!dialog() && !picture().style.transform);
    await drag([[500, 400], [500, 460], [500, 600]], { wait: 150 });
    ok('let go far down, it closes', !dialog());
    await open();
    await drag([[500, 400], [500, 300], [500, 200]], { type: 'mouse', wait: 150 });
    ok('dragged up with the mouse too', !dialog());

    // Two fingers.
    await open();
    await act(async () => {
        picture().dispatchEvent(ev('pointerdown', { clientX: 450, clientY: 400 }));
        picture().dispatchEvent(ev('pointerdown', { clientX: 550, clientY: 400, pointerId: 2, isPrimary: false }));
        stage().dispatchEvent(ev('pointermove', { clientX: 350, clientY: 400 }));
        stage().dispatchEvent(ev('pointermove', { clientX: 650, clientY: 400, pointerId: 2, isPrimary: false }));
    });
    ok('two fingers moved apart zoom as far as they moved', zoomOf() === 3, picture()?.style.transform);
    await act(async () => {
        stage().dispatchEvent(ev('pointerup', { clientX: 650, clientY: 400, pointerId: 2, isPrimary: false }));
        stage().dispatchEvent(ev('pointerup', { clientX: 350, clientY: 400 }));
        picture().dispatchEvent(ev('click', { clientX: 350, clientY: 400 }));
    });
    await settle(P.DOUBLE_TAP_MS + 60);
    ok('a pinch let go closes nothing', !!dialog() && zoomOf() === 3, picture()?.style.transform);
    await key(dialog(), '0');
    ok('the 0 key brings it back to size', zoomOf() === 1);
    await key(dialog(), '+');
    ok('+ zooms in', zoomOf() === 1.5, String(zoomOf()));
    await key(dialog(), '-');
    ok('- zooms out', zoomOf() === 1, String(zoomOf()));
    // A key pressed while the mouse button is down: the press began at the old zoom.
    await key(dialog(), '+');
    const mouse = { pointerType: 'mouse', buttons: 1 };
    await act(async () => { picture().dispatchEvent(ev('pointerdown', { clientX: 500, clientY: 400, ...mouse })); });
    await key(dialog(), '0');
    await act(async () => { stage().dispatchEvent(ev('pointermove', { clientX: 540, clientY: 400, button: -1, ...mouse })); });
    ok('a press held while a key brings the photo back to size does not zoom it again', zoomOf() === 1 && !!dialog(), picture()?.style.transform);
    await act(async () => { stage().dispatchEvent(ev('pointerup', { clientX: 540, clientY: 400, pointerType: 'mouse' })); picture().dispatchEvent(ev('click', { clientX: 540, clientY: 400, pointerType: 'mouse' })); });
    await settle(P.DOUBLE_TAP_MS + 60);
    ok('and letting it go is no click', !!dialog() && zoomOf() === 1);
    const button = () => [...dialog().querySelectorAll('button')].find(b => /^Zoom/.test(b.getAttribute('aria-label') ?? ''));
    await click(button());
    ok('so does the button, which then says it zooms out', zoomOf() === 2 && button().getAttribute('aria-label') === 'Zoom out', button()?.getAttribute('aria-label'));
    await click(button());
    await act(async () => { stage().dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -300, clientX: 500, clientY: 400 })); });
    ok('and the mouse wheel', zoomOf() > 1.5, String(zoomOf()));
    ok('zoomed, the credit links are out of the keyboard\'s way', !!dialog().querySelector('[data-viewer-footer]').closest('[inert]'));
    ok('and the dialog keeps its name, outside what is inert', !!title() && !document.getElementById(dialog().getAttribute('aria-labelledby')).closest('[inert]'), title());
    await key(dialog(), 'Escape');
    ok('Escape closes a zoomed photo', !dialog());

    // The button comes up where the page cannot hear it: the bare cursor moves nothing.
    await open();
    await act(async () => {
        picture().dispatchEvent(ev('pointerdown', { clientX: 500, clientY: 400, pointerType: 'mouse', buttons: 1 }));
        stage().dispatchEvent(ev('pointermove', { clientX: 500, clientY: 600, pointerType: 'mouse', button: -1, buttons: 0 }));
    });
    ok('a mouse with no button held drags nothing', !picture().style.transform, picture().style.transform);

    // A tap, then another control before the wait is over.
    await tapAt();
    await key(dialog(), '+');
    await settle(P.DOUBLE_TAP_MS + 60);
    ok('a tap is forgotten once something else is asked for', !!dialog() && zoomOf() === 1.5, picture()?.style.transform);
    await key(dialog(), 'Escape');

    // An album: the wheel over the strip turns it; a tap just before closes nothing.
    await mount(React.createElement(P.TopicPhotoGrid, { photos: [photo(), photo({ uuid: 'cc000000-0000-4000-8000-000000000009', subject: 'Second' })] }));
    await click(host.querySelector('button[aria-haspopup="dialog"]'));
    await tapAt();
    await act(async () => { dialog().querySelector('[data-album-strip]').dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 200 })); });
    await settle(P.DOUBLE_TAP_MS + 60);
    ok('a tap is forgotten once the strip turns the album', title() === 'Second', String(title()));
    const room = dialog()?.querySelector('[data-album-strip] > div')?.style.paddingInline ?? dialog()?.querySelector('[data-album-strip] > div')?.getAttribute('style');
    // 1200 x 800 at 48 px high: 72 px each, 6 between.
    ok('the strip\'s ends are reckoned from the thumbnails\' own width, in rem as their classes are', /4\.6875rem|9\.375rem/.test(room) && !/px/.test(room), room);
    // A finger holds the picture while another turns the strip: the hold was on the picture before.
    await act(async () => { picture().dispatchEvent(ev('pointerdown', { clientX: 500, clientY: 400 })); });
    await act(async () => { stage().dispatchEvent(ev('pointermove', { clientX: 500, clientY: 440 })); });
    await act(async () => { dialog().querySelector('[data-album-strip]').dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -200 })); });
    const turned = title();
    await act(async () => { stage().dispatchEvent(ev('pointermove', { clientX: 500, clientY: 700 })); stage().dispatchEvent(ev('pointerup', { clientX: 500, clientY: 700 })); });
    await settle(200);
    ok('the next picture is neither dragged nor closed by it', turned !== 'Second' && !!dialog() && title() === turned && !picture()?.style.transform, `${turned} ${title()} ${picture()?.style.transform}`);
    if (dialog()) await key(dialog(), 'Escape');

    // The arrow that had the focus goes away as the picture zooms.
    await mount(React.createElement(P.TopicPhotoGrid, { photos: [photo(), photo({ uuid: 'cc000000-0000-4000-8000-000000000009', subject: 'Second' })] }));
    await click(host.querySelector('button[aria-haspopup="dialog"]'));
    const next = [...dialog().querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Next photo');
    next.focus();
    await key(next, '+');
    ok('zoomed from an arrow, the keyboard still works', dialog().contains(document.activeElement), document.activeElement?.tagName);
    ok('and the strip is out of its way', dialog().querySelector('[data-album-strip]').hasAttribute('inert'));
    await key(dialog(), 'Escape');

    // The flight, where the browser has one (jsdom has not): asked to close
    // twice, the first closing leaves no timer to shut the next opening.
    const flights = [];
    proto.animate = function (frames) { flights.push({ el: this, frames, footer: dialog()?.style.getPropertyValue('--viewer-footer') }); return flights.at(-1).flight = {}; };
    const tall = Object.getOwnPropertyDescriptor(proto, 'offsetHeight');
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get() { return this.querySelector?.(':scope > [data-viewer-footer]') ? 90 : 0; } });
    await mount(React.createElement(P.TopicPhotoFigure, { photo: photo() }));
    await open();
    const flown = flights.find(f => f.el.hasAttribute('data-viewer-picture'));
    ok('the photo flies to where it will stand, the credit\'s room already taken', flown?.footer === '90px', JSON.stringify(flown?.footer));
    await key(dialog(), 'Escape'); await key(dialog(), 'Escape');
    ok('asked twice, it closes at once', !dialog());
    const closed = flights.filter(f => f.flight.onfinish !== undefined);
    await open();
    await settle(420);
    // The browser ends the removed picture's flight all the same, later.
    await act(async () => { for (const f of closed) f.flight.onfinish?.(); });
    ok('and the next opening stays open', closed.length > 0 && !!dialog(), `${closed.length}`);
    await key(dialog(), 'Escape'); await key(dialog(), 'Escape');
    Object.defineProperty(proto, 'offsetHeight', tall);
    delete proto.animate;
    proto.getBoundingClientRect = real;
}

section('...and a flash card\'s photo opens under the answer\'s name');
{
    const media = {
        front: [{ hash: hash('d'), kind: 'image', prompt: true }],
        back: [{ hash: hash('d'), kind: 'image', credit: { author: 'Ann Lee', licence: 'CC BY-SA 3.0', licenceUrl: null, sourceUrl: null } }],
    };
    const face = flipped => React.createElement(P.CardFace, { front: '', back: '**Great tit**', extra: '', flipped, media });
    await mount(face(false));
    ok('the question side opens nothing: the credit would give the answer', !!host.querySelector('img') && !opener());
    await mount(face(true));
    await click(opener());
    ok('the answer side opens the photo named by the answer, without its markup', title() === 'Great tit', title());
    await key(dialog(), 'Escape');
}

section('6. the arithmetic of it');
{
    // Three parts close together on a phone-wide photo (357 x 238): no label lies on another part or another label.
    const parts = [
        { box: [0.535, 0.165, 0.588, 0.305], label: 'black nape' },
        { box: [0.482, 0.3, 0.538, 0.57], label: 'shoulder patch' },
        { box: [0.388, 0.51, 0.462, 0.725], label: 'red under tail' },
    ];
    const w = 357, h = 238;
    /** What stands on the picture, in px: the parts, their lines' outsides and their names. Worked out here from what is drawn, not with the module's own sums. */
    const laid = (marks, w, h, rem = 16) => {
        const line = Math.min(...marks.map(m => P.markLine(m.box, { w, h })));
        const outlines = P.joinMarks(marks.map(m => m.box), { w, h }, line);
        const spots = P.labelSpots(marks, { w, h }, { rem, line, outlines });
        const shapes = outlines.map(o => o.map(([x, y]) => [x * w, y * h]));
        const outer = shapes.map(o => [0, 1].map(k => Math.min(...o.map(p => p[k])) - line / 2).concat([0, 1].map(k => Math.max(...o.map(p => p[k])) + line / 2)));
        const names = spots.map((s, i) => {
            const [l, t, r, b] = outer[i], slid = parseFloat(s.slid) * rem;
            const wide = Math.min((marks[i].label.length * 6 + 12) * rem / 16, 16 * rem, parseFloat(s.max.split(',')[1]) * rem), high = 20 * rem / 16;
            const x = s.h === 'before' ? l - 1 - wide : s.h === 'after' ? r + 1 : s.h === 'left' ? l - slid : r + slid - wide;
            const y = s.v === 'above' ? t - 1 - high : s.v === 'below' ? b + 1 : s.v === 'top' ? t : b - high;
            return [x, y, x + wide, y + high];
        });
        return { line, shapes, outer, names, spots };
    };
    /** How deep a point lies inside a shape, in px: below 0 outside it. */
    const depth = ([x, y], shape) => Math.min(...shape.map(([ax, ay], i) => { const [bx, by] = shape[(i + 1) % shape.length]; return ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / Math.max(1e-9, Math.hypot(bx - ax, by - ay)); }));
    /** The points of a grid over a box: looked at one by one, whatever the module's own sums say. */
    const points = ([l, t, r, b], step) => { const along = (from, to) => { const n = Math.max(3, Math.ceil((to - from) / step)); return Array.from({ length: n + 1 }, (_, i) => from + (to - from) * i / n); }; return along(t, b).flatMap(y => along(l, r).map(x => [x, y])); };
    /** How far one shape reaches into the other at most, in px. */
    const into = (a, b, step = 4) => { const box = [0, 1].map(k => Math.min(...a.map(p => p[k]))).concat([0, 1].map(k => Math.max(...a.map(p => p[k])))); return Math.max(...[...points(box, step), ...a].map(p => Math.min(depth(p, a), depth(p, b)))); };
    /** A name lies on a part's line or in it. */
    const onPart = (name, shape, line) => points(name, 3).some(p => depth(p, shape) > -line / 2 + 0.6);
    const rects = laid(parts, w, h).names;
    const meet = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
    const boxes = parts.map(p => p.box.map((v, k) => v * (k % 2 ? h : w)));
    ok('labels of parts close together cover neither another part nor each other',
        rects.every((r, i) => boxes.every((b, j) => i === j || !meet(r, b)) && rects.every((o, j) => i === j || !meet(r, o))), JSON.stringify(rects.map(r => r.map(Math.round))));
    ok('and none leaves the photo', rects.every(r => r[0] >= 0 && r[1] >= 0 && r[2] <= w && r[3] <= h), JSON.stringify(rects.map(r => r.map(Math.round))));
    // The bird's face is left of the nape and above the shoulder: a longer name hung over it.
    const long = [{ box: [0.54, 0.185, 0.59, 0.31], label: 'black nape' }, { box: [0.482, 0.3, 0.537, 0.57], label: 'white shoulder patch' }, { box: [0.388, 0.515, 0.46, 0.725], label: 'red under tail' }];
    const between = [0.388 * w, 0.185 * h, 0.59 * w, 0.725 * h];
    ok('nor lies on what is between the parts, more than at a corner', laid(long, w, h).names.every(n => Math.max(0, Math.min(n[2], between[2]) - Math.max(n[0], between[0])) * Math.max(0, Math.min(n[3], between[3]) - Math.max(n[1], between[1])) < 0.2 * (n[2] - n[0]) * (n[3] - n[1])), JSON.stringify(laid(long, w, h).names));
    const [nape, , tail] = laid(long, w, h).names;
    ok('the outer ones point away from the rest', nape[0] >= 0.58 * w && tail[2] <= 0.39 * w, JSON.stringify([nape, tail]));
    // Larger text: the same picture has room for less, and the words are told so in rem.
    const roomIn = (rem) => parseFloat(P.labelSpots([{ box: [0.5, 0.4, 0.6, 0.6], label: 'x' }], { w: 300, h: 200 }, { rem })[0].max.split(',')[1]) * rem;
    ok('at a larger interface a label still ends on the picture', roomIn(16) <= 180 && roomIn(24) <= 180 && P.labelSpots([{ box: [0.5, 0.16, 0.6, 0.6], label: 'x' }], { w: 300, h: 200 }, { rem: 24 })[0].v !== 'above', `${roomIn(16)} ${roomIn(24)}`);
    // A narrow phone at 150%: a name longer than the room beside its box slides along, whole.
    const slidden = P.labelSpots([{ box: [0.54, 0.185, 0.59, 0.31], label: 'black nape' }, { box: [0.482, 0.3, 0.537, 0.57], label: 'white shoulder patch' }, { box: [0.388, 0.515, 0.46, 0.725], label: 'red under tail' }], { w: 351, h: 234 }, { rem: 24 });
    ok('a long name slides along rather than being cut or covering another part', parseFloat(slidden[1].slid) > 0 && parseFloat(slidden[1].max.split(',')[1]) >= 134 / 16 && slidden[1].v === 'below', JSON.stringify(slidden));
    // The page measures its words: capitals take twice the guess, and get it.
    const caps = P.labelSpots([{ box: [0.45, 0.4, 0.55, 0.6], label: 'MAXIMUM SPEED' }], { w: 160, h: 200 }, { widthOf: () => 100 })[0];
    ok('a label is given the width its words measure', parseFloat(caps.max.split(',')[1]) * 16 >= 114, JSON.stringify(caps));
    // A pixel more or less of picture moves no name.
    const sizes = [341, 342, 345, 351, 357].map(px => P.labelSpots([{ box: [0.54, 0.185, 0.59, 0.31], label: 'black nape' }, { box: [0.482, 0.3, 0.537, 0.57], label: 'white shoulder patch' }, { box: [0.388, 0.515, 0.46, 0.725], label: 'red under tail' }], { w: px, h: px * 2 / 3 }, { rem: 24 }).map(s => s.v + s.h).join(' '));
    ok('names keep their places at nearly the same size', new Set(sizes).size === 1, JSON.stringify(sizes));
    // Boxes that would cross meet at one wall; the photo is the woodpecker's, as a phone shows it.
    const bird = long;
    const close = (a, b) => Math.abs(a - b) < 0.01;
    for (const [bw, bh, rem] of [[351, 234, 16], [357, 238, 16], [351, 234, 24], [284, 189, 24], [720, 480, 16]]) {
        const { line, shapes, names } = laid(bird, bw, bh, rem);
        const deep = [[0, 1], [0, 2], [1, 2]].map(([i, j]) => into(shapes[i], shapes[j], 1));
        ok(`three parts close together, ${bw} px wide at ${rem}: none runs into another`, deep.every(d => d < 0.3), JSON.stringify(deep));
        ok('…no name lies on another name', names.every((n, i) => names.every((o, j) => i === j || !meet(n, o))), JSON.stringify(names));
        // At 150% on a phone the longest name is over half the photo's width: it has no place clear of every line.
        if (rem === 16) ok('…nor on another part\'s line', names.every((n, i) => shapes.every((o, j) => i === j || !onPart(n, o, line))), JSON.stringify({ names, shapes }));
    }
    // In px on a picture 400 by 400, each shape's corners.
    const join = boxes => P.joinMarks(boxes, { w: 400, h: 400 }, 3).map(o => o.map(p => p.map(v => v * 400)));
    const has = (shape, x, y) => shape.some(p => close(p[0], x) && close(p[1], y));
    const spans = shape => [0, 1].map(k => Math.min(...shape.map(p => p[k]))).concat([0, 1].map(k => Math.max(...shape.map(p => p[k]))));
    const isBox = (shape, box) => shape.length === 4 && spans(shape).every((v, k) => close(v, box[k]));
    // The line runs 1.5 px outside the part, so its outside ends 3 px from it.
    const [upper, lower] = join([[0.1, 0.1, 0.5, 0.5], [0.4, 0.4, 0.8, 0.9]]);
    ok('two boxes that cross at a corner are parted between the points where they cross', [upper, lower].every(s => s.length === 5 && has(s, 201.5, 158.5) && has(s, 158.5, 201.5)), JSON.stringify([upper, lower]));
    ok('…so each gives up a corner and keeps its full size', [[38.5, 38.5, 201.5, 201.5], [158.5, 158.5, 321.5, 361.5]].every((b, i) => spans([upper, lower][i]).every((v, k) => close(v, b[k]))), JSON.stringify([spans(upper), spans(lower)]));
    const [left, right] = join([[0.1, 0.1, 0.5, 0.5], [0.4, 0.1, 0.6, 0.5]]);
    ok('side by side they share one straight wall, the larger giving up more', close(spans(left)[2], spans(right)[0]) && left.length === 4 && right.length === 4 && 201.5 - spans(left)[2] > spans(right)[0] - 158.5, JSON.stringify([left, right]));
    const apart = [[0.1, 0.1, 0.3, 0.3], [0.5, 0.5, 0.7, 0.7]];
    ok('boxes that do not meet are drawn whole, around their parts', join(apart).every((o, i) => isBox(o, apart[i].map((v, k) => v * 400 + (k < 2 ? -1.5 : 1.5)))));
    const [near, next] = join([[0.1, 0.1, 0.3, 0.3], [0.305, 0.1, 0.5, 0.3]]);
    ok('two whose lines would touch share one midway', close(spans(near)[2], 121) && close(spans(next)[0], 121), JSON.stringify([near, next]));
    // Parts that do not overlap lose nothing to each other, however thin and close.
    const around = (marked, w, h) => { const line = Math.min(...marked.map(b => P.markLine(b, { w, h }))); const shapes = P.joinMarks(marked, { w, h }, line).map(o => o.map(([x, y]) => [x * w, y * h])); return { line, shapes, out: marked.map(([l, t, r, b], i) => Math.max(...[[l, t], [r, t], [r, b], [l, b]].map(([x, y]) => -depth([x * w, y * h], shapes[i])))) }; };
    const strips = around([[0.35, 0.05, 0.55, 0.1], [0.8, 0.2, 0.9, 0.25], [0.3, 0, 0.9, 0.05]], 402, 129);
    ok('a line never runs through a part that overlaps no other', strips.out.every(d => d <= 2.6), JSON.stringify(strips));
    const stacked = around([[0.1, 0.3333, 0.85, 0.3733], [0.1, 0.3767, 0.2, 0.4167]], 400, 300);
    ok('two strips one over the other are parted by a level line', stacked.shapes.every(s => s.length === 4) && stacked.out.every(d => d <= 1), JSON.stringify(stacked));
    const three = around([[0.5297, 0.2261, 0.9899, 0.3091], [0.6883, 0.2662, 0.7462, 0.3522], [0.7156, 0.2956, 1, 0.3963]], 767.5, 770.7);
    const lies = spans(three.shapes[2])[1] - spans(three.shapes[0])[3];
    ok('no two lines run side by side as one smudge', lies < 0.05 || lies >= three.line + 1.99, JSON.stringify({ lies, three }));
    const wall = around([[0, 0.22, 1, 0.818], [0, 0.338, 1, 1], [0.302, 0.265, 0.608, 0.581]], 582, 443);
    const walls = wall.shapes.map(spans);
    ok('a line two boxes share stays one when a third comes near it', close(walls[0][3], walls[1][1]) && walls[1][1] - walls[2][3] >= wall.line + 1.99, JSON.stringify(wall));
    const kept = around([[0.478, 0.072, 0.708, 0.76], [0.085, 0.174, 0.663, 0.622], [0.486, 0.129, 0.576, 0.331]], 764, 1027);
    ok('two boxes are parted beside a small part of one, not through it', kept.out[2] <= 2.6, JSON.stringify(kept));
    const twice = join([[0.4, 0.1, 0.5, 0.7], [0.2, 0.35, 0.9, 0.45], [0.4, 0.1, 0.5, 0.7]]);
    ok('one part marked twice has one line', JSON.stringify(twice[0]) === JSON.stringify(twice[2]), JSON.stringify(twice));
    const [whole, part] = join([[0.1, 0.1, 0.8, 0.8], [0.3, 0.3, 0.5, 0.5]]);
    ok('a part of a part stays inside it, both whole', isBox(whole, [38.5, 38.5, 321.5, 321.5]) && isBox(part, [118.5, 118.5, 201.5, 201.5]));
    const [round, flush] = join([[0.1, 0.1, 0.8, 0.8], [0.105, 0.3, 0.5, 0.5]]);
    ok('…and where their lines would run side by side they run as one', close(spans(flush)[0], spans(round)[0]) && close(spans(flush)[2], 201.5), JSON.stringify([round, flush]));
    ok('at the photo\'s edge the line stays on the photo', close(spans(join([[0, 0.5, 0.2, 1]])[0])[0], 1.5) && close(spans(join([[0, 0.5, 0.2, 1]])[0])[3], 398.5));
    // Drawn: on the line between the corners, rounded at each, the cut ones softer.
    const drawnPath = P.outlinePath(upper.map(p => p.map(v => v / 400)), { w: 400, h: 400 });
    const curves = [...drawnPath.matchAll(/[ML]([\d.]+) ([\d.]+)Q([\d.]+) ([\d.]+)/g)].map(m => m.slice(1).map(Number)).map(([x, y, u, v]) => Math.hypot(x - u, y - v));
    ok('every corner is rounded, those of a cut more', curves.length === 5 && drawnPath.endsWith('Z') && curves.filter(d => close(d, 7)).length === 3 && curves.filter(d => d > 12).length === 2, drawnPath);
    const nestedIn = laid([{ box: [0.36, 0.15, 0.62, 0.85], label: 'the whole bird' }, { box: [0.53, 0.185, 0.59, 0.31], label: 'black nape' }], 357, 238);
    ok('the name of a part of a part does not lie on that part', !onPart(nestedIn.names[1], nestedIn.shapes[1], nestedIn.line) && !meet(nestedIn.names[1], nestedIn.names[0]), JSON.stringify(nestedIn));
    // A picture plain but for its middle: the name stands on the plain part, not over what is shown.
    const dots = Uint8ClampedArray.from({ length: 96 * 64 * 4 }, (_, i) => { const x = (i >> 2) % 96, y = Math.floor((i >> 2) / 96); return i % 4 === 3 ? 255 : x > 48 && y > 20 && y < 44 && (x + y) % 2 ? 0 : 200; });
    const detail = P.detailOf(dots, 96, 64);
    ok('the detail of a picture is where its pixels differ', detail([0.6, 0.4, 0.9, 0.6]) > 2 && detail([0, 0, 0.4, 1]) === 0 && P.detailOf(new Uint8ClampedArray(96 * 64 * 4), 96, 64) === null);
    const sideOf = d => P.labelSpots([{ box: [0.48, 0.4, 0.56, 0.6], label: 'red crown' }], { w: 360, h: 240 }, { detail: d })[0];
    ok('a name stands where the picture shows least', sideOf(detail).h === 'before' || sideOf(detail).h === 'right', JSON.stringify([sideOf(null), sideOf(detail)]));
    // Any three boxes on any picture: a fixed run of made-up ones.
    let at = 7;
    const chance = () => { at = at + 0x6D2B79F5 | 0; let t = Math.imul(at ^ at >>> 15, 1 | at); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const size = b => (b[2] - b[0]) * (b[3] - b[1]);
    const common = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
    const bad = { cut: [], nested: [], boxes: [], names: [], off: [], gone: [] };
    let crossing = 0;
    for (let n = 0; n < 3000; n++) {
        const w = 300 + chance() * 600, h = w * (0.55 + chance() * 0.8), rem = chance() < 0.25 ? 24 : 16, cx = 0.2 + chance() * 0.6, cy = 0.2 + chance() * 0.6;
        const marks = Array.from({ length: 1 + Math.floor(chance() * 3) }, () => {
            const bw = 0.03 + chance() * chance() * 0.5, bh = 0.03 + chance() * chance() * 0.5;
            const x = Math.max(0, Math.min(1 - bw, cx + (chance() - 0.5) * 0.5 - bw / 2)), y = Math.max(0, Math.min(1 - bh, cy + (chance() - 0.5) * 0.5 - bh / 2));
            return { box: [x, y, x + bw, y + bh], label: 'x'.repeat(3 + Math.floor(chance() * 18)) };
        });
        const { line, shapes, names } = laid(marks, w, h, rem);
        for (const s of shapes) if (s.length < 3 || !(s.reduce((sum, [x, y], i) => sum + x * s[(i + 1) % s.length][1] - y * s[(i + 1) % s.length][0], 0) / 2 > 60)) bad.gone.push({ marks, w, h });
        for (let i = 0; i < marks.length; i++) {
            const [l, t, r, b] = marks[i].box;
            if (marks.every((o, j) => i === j || !common(o.box, marks[i].box)) && [[l, t], [r, t], [r, b], [l, b]].some(([x, y]) => depth([x * w, y * h], shapes[i]) < -3)) bad.cut.push({ marks, w, h });
            const m = names[i];
            if (m[0] < -1 || m[1] < -1 || m[2] > w + 1 || m[3] > h + 1) bad.off.push({ marks, w, h, rem });
            for (let j = i + 1; j < marks.length; j++) {
                // Beside a name over half as wide as the picture there may be no room for the rest.
                if (meet(m, names[j]) && names.every(o => o[2] - o[0] < w / 2)) bad.names.push({ marks, w, h, rem });
                const a = marks[i].box, b = marks[j].box, both = common(a, b);
                if (both >= 0.85 * Math.min(size(a), size(b))) {
                    // A part of a part: inside its box, or beside it where a third one's wall runs between.
                    const small = size(a) < size(b) ? i : j, large = small === i ? j : i;
                    if (into(shapes[small], shapes[large]) > 0.5 && shapes[small].some(p => depth(p, shapes[large]) < -0.5)) bad.nested.push({ marks, w, h });
                    continue;
                }
                if (both > 0) crossing++;
                if (into(shapes[i], shapes[j]) > 0.5) bad.boxes.push({ marks, w, h });
            }
        }
    }
    ok('of three thousand made-up pictures none has a box running into another', crossing > 500 && !bad.boxes.length, `${crossing} crossed as marked; ${bad.boxes.length} ${JSON.stringify(bad.boxes[0])}`);
    ok('…none a line through a part that overlaps no other', !bad.cut.length, `${bad.cut.length} ${JSON.stringify(bad.cut[0])}`);
    ok('…none a part with nothing left of it', !bad.gone.length, `${bad.gone.length} ${JSON.stringify(bad.gone[0])}`);
    ok('…none a part of a part sticking out of it', !bad.nested.length, `${bad.nested.length} ${JSON.stringify(bad.nested[0])}`);
    ok('…none a name on another name', !bad.names.length, `${bad.names.length} ${JSON.stringify(bad.names[0])}`);
    ok('…and none a name off the picture', !bad.off.length, `${bad.off.length} ${JSON.stringify(bad.off[0])}`);
    const fit = { left: 200, top: 200, width: 600, height: 400 };
    const z = P.zoomAt({ s: 1, x: 0, y: 0 }, 2, 300, 300, fit);
    // The part at (300, 300) is 200 left of and 100 above the centre; twice as large it would be 400 and 200 away.
    ok('the point zoomed at stays where it is', 500 + z.x - 400 === 300 && 400 + z.y - 200 === 300, JSON.stringify(z));
    const wide = { width: 1000, height: 800 };
    ok('a small file still zooms, a large one to its own pixels', P.tapZoom(fit, 300, wide) === 2 && P.tapZoom(fit, 1800, wide) === 3 && P.maxZoom(600, 6000) === 12);
    const phone = { width: 390, height: 844 }, across = { width: 358, height: 239 };
    ok('on a phone a wide photo fills the screen, where its pixels nearly reach', Math.abs(P.tapZoom(across, 960, phone) * 239 - 844) < 1 && Math.abs(P.tapZoom(across, 640, phone) - 640 * 1.5 / 358) < 0.01, `${P.tapZoom(across, 960, phone)} ${P.tapZoom(across, 640, phone)}`);
    ok('a flick closes however short; one turned back does not, however far', P.closesOn(40, 1, 800) && P.closesOn(-40, -1, 800) && !P.closesOn(300, -1, 800) && !P.closesOn(10, 1, 800));
    const over = P.overThumb(fit, { left: 0, top: 0, width: 100, height: 100 }, { cut: true, round: 10 });
    // 400 high fills the 100 px tile at a quarter; the tile then shows 400 of the 600 across.
    ok('it flies from a square tile as the tile shows it: filled, and cut at the sides', over.transform === 'translate(-450px, -350px) scale(0.25)' && over.clipPath === 'inset(0px 100px round 40px)', JSON.stringify(over));
}

section('7. boxed parts');
{
    const { renderToStaticMarkup } = require('react-dom/server');
    const draw = marks => renderToStaticMarkup(React.createElement(P.MarkedImage, { src: '/x', width: 600, height: 400, maxHeight: '18rem', marks }));
    const count = html => (html.match(/data-marked-box/g) || []).length;
    const one = draw([{ box: [0.1, 0.2, 0.3, 0.6], label: 'red patch' }]);
    // 600 by 400 is drawn at 360 by 240 until measured: the part is 36 to 108 by 48 to 144, its line 1.5 px outside.
    const corners = html => [...html.matchAll(/data-marked-box="true" d="([^"]+)"/g)].map(m => [...m[1].matchAll(/Q([\d.]+) ([\d.]+)/g)].map(q => [Number(q[1]), Number(q[2])]));
    ok('a box stands at its share of the photo, with its words', count(one) === 1 && /viewBox="0 0 360 240"/.test(one) && JSON.stringify(corners(one)) === '[[[34.5,46.5],[109.5,46.5],[109.5,145.5],[34.5,145.5]]]' && one.includes('red patch'), one);
    ok('one part dims the rest; several do not dim each other', /data-marked-dim/.test(one) && !/data-marked-dim/.test(draw([{ box: [0, 0, 0.2, 0.2] }, { box: [0.5, 0.5, 0.7, 0.7] }])));
    ok('the line keeps its width on the screen at every zoom', /stroke-width:calc\(3px \/ var\(--mark-zoom, 1\)\)/.test(one), one);
    ok('a tiny part gets the thinner line', P.markLine([0.5, 0.5, 0.55, 0.6], { w: 358, h: 236 }) === 2 && P.markLine([0.1, 0.1, 0.6, 0.6], { w: 358, h: 236 }) === 3 && P.markLine([0.1, 0.1, 0.6, 0.6], null) === 3);
    // A wide photo in a 600px frame: 5% of it is a small part, 40% is not.
    const mixed = draw([{ box: [0.5, 0.5, 0.55, 0.6] }, { box: [0.1, 0.1, 0.5, 0.5] }]);
    const drawnMixed = [...mixed.matchAll(/data-marked-box[^>]*stroke-width:calc\((\d)px/g)].map(m => m[1]);
    ok('one picture has one line weight', drawnMixed.length === 2 && drawnMixed[0] === '2' && drawnMixed[1] === '2', JSON.stringify(drawnMixed));
    ok('the line has a white rim, seen on a dark photo, under every line', /stroke="rgba\(255,255,255,0\.9\)" style="stroke-width:calc\(5px/.test(one) && mixed.lastIndexOf('rgba(255,255,255') < mixed.indexOf('data-marked-box'), mixed);
    const crossed = draw([{ box: [0.1, 0.2, 0.3, 0.6], label: 'first' }, { box: [0.3, 0.2, 0.5, 0.6], label: 'second' }]);
    ok('every name lies over every line: none runs through another part\'s name', count(crossed) === 2 && crossed.lastIndexOf('data-marked-box') < crossed.indexOf('>first<') && crossed.indexOf('>first<') < crossed.indexOf('>second<'), crossed);
    ok('a name hides with its photo: nothing in the frame sets its own visibility', !/class="[^"]*\b(?:in)?visible\b/.test(crossed) && !/visibility/.test(crossed), crossed);
    ok('no parts, no box', count(draw(undefined)) === 0 && count(draw([])) === 0);
}

await act(async () => root.unmount());
host.remove();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
