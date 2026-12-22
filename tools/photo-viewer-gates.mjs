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
    stdin: { contents: "export * from './src/components/TopicPhoto.tsx'; export { default as CardFace } from './src/components/CardFace.tsx'; export * from './src/components/attachments/viewerMotion.ts'; export { default as MarkedImage, labelSpots, markLine } from './src/components/attachments/MarkedImage.tsx';", resolveDir: repoRoot, loader: 'ts' },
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
    ok('while it is open its place on the page is empty, so the photo is not seen twice', host.querySelector('img').style.visibility === 'hidden');
    cardPresses = 0;
    await tapAt();
    ok('a tap waits a moment for a second one', !!dialog());
    await settle(P.DOUBLE_TAP_MS + 60);
    ok('then closes the view, as a tap opened it', !dialog());
    ok('without turning the card, and the photo is back in its place', cardPresses === 0 && host.querySelector('img').style.visibility === '', host.querySelector('img').getAttribute('style'));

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
    const rects = P.labelSpots(parts, { w, h }).map((s, i) => {
        const [x0, y0, x1, y1] = parts[i].box.map((v, k) => v * (k % 2 ? h : w));
        const lw = parts[i].label.length * 7, y = s.at === 'above' ? y0 - 24 : s.at === 'below' ? y1 + 2 : y0;
        return s.right ? [x1 - lw, y, x1, y + 22] : [x0, y, x0 + lw, y + 22];
    });
    const meet = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
    const boxes = parts.map(p => p.box.map((v, k) => v * (k % 2 ? h : w)));
    ok('labels of parts close together cover neither another part nor each other',
        rects.every((r, i) => boxes.every((b, j) => i === j || !meet(r, b)) && rects.every((o, j) => i === j || !meet(r, o))), JSON.stringify(rects.map(r => r.map(Math.round))));
    ok('and none leaves the photo', rects.every(r => r[0] >= 0 && r[1] >= 0 && r[2] <= w && r[3] <= h), JSON.stringify(rects.map(r => r.map(Math.round))));
    // The bird's face is left of the nape and above the shoulder: a longer name hung over it.
    const long = P.labelSpots([{ box: [0.54, 0.185, 0.59, 0.31], label: 'black nape' }, { box: [0.482, 0.3, 0.537, 0.57], label: 'white shoulder patch' }, { box: [0.388, 0.515, 0.46, 0.725], label: 'red under tail' }], { w, h });
    ok('nor lies on what is between the parts', long[1].at === 'below' && !long[1].right, JSON.stringify(long));
    ok('the outer ones point away from the rest', long[0].at === 'above' && !long[0].right && long[2].right, JSON.stringify(long));
    // Larger text: the same picture has room for less, and the words are told so in rem.
    const roomIn = (rem) => parseFloat(P.labelSpots([{ box: [0.5, 0.4, 0.6, 0.6], label: 'x' }], { w: 300, h: 200 }, rem)[0].max.split(',')[1]) * rem;
    ok('at a larger interface a label still ends on the picture', roomIn(16) <= 180 && roomIn(24) <= 180 && P.labelSpots([{ box: [0.5, 0.16, 0.6, 0.6], label: 'x' }], { w: 300, h: 200 }, 24)[0].at === 'below', `${roomIn(16)} ${roomIn(24)}`);
    // A narrow phone at 150%: a name longer than the room beside its box slides along, whole.
    const slidden = P.labelSpots([{ box: [0.54, 0.185, 0.59, 0.31], label: 'black nape' }, { box: [0.482, 0.3, 0.537, 0.57], label: 'white shoulder patch' }, { box: [0.388, 0.515, 0.46, 0.725], label: 'red under tail' }], { w: 351, h: 234 }, 24);
    ok('a long name slides along rather than being cut or covering another part', parseFloat(slidden[1].slid) > 0 && parseFloat(slidden[1].max.split(',')[1]) >= 134 / 16 && slidden[1].at === 'below', JSON.stringify(slidden));
    // The page measures its words: capitals take twice the guess, and get it.
    const caps = P.labelSpots([{ box: [0.45, 0.4, 0.55, 0.6], label: 'MAXIMUM SPEED' }], { w: 160, h: 200 }, 16, () => 100)[0];
    ok('a label is given the width its words measure', parseFloat(caps.max.split(',')[1]) * 16 >= 114, JSON.stringify(caps));
    // A pixel more or less of picture moves no name.
    const sizes = [341, 342, 345, 351, 357].map(px => P.labelSpots([{ box: [0.54, 0.185, 0.59, 0.31], label: 'black nape' }, { box: [0.482, 0.3, 0.537, 0.57], label: 'white shoulder patch' }, { box: [0.388, 0.515, 0.46, 0.725], label: 'red under tail' }], { w: px, h: px * 2 / 3 }, 24).map(s => s.at + s.right).join(' '));
    ok('names keep their places at nearly the same size', new Set(sizes).size === 1, JSON.stringify(sizes));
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
    ok('a box stands at its share of the photo, with its words', count(one) === 1 && /left:10%;top:20%;width:calc\((?:20|19\.9+\d*)% \* var\(--mark-zoom, 1\) - 0px\)/.test(one) && one.includes('red patch'), one);
    ok('one part dims the rest; several do not dim each other', /9999px/.test(one) && !/9999px/.test(draw([{ box: [0, 0, 0.2, 0.2] }, { box: [0.5, 0.5, 0.7, 0.7] }])));
    // The line is outside the part, so it hides none of it; only at the photo's edge has it no room there.
    ok('the line runs around the part', /translate\(-3px, -3px\)/.test(one) && /box-content/.test(one), one);
    ok('at the photo\'s edge it stays on the photo', /translate\(0px, -3px\)/.test(draw([{ box: [0, 0.5, 0.2, 0.7] }])) && /- 3px\)/.test(draw([{ box: [0, 0.5, 0.2, 0.7] }])), draw([{ box: [0, 0.5, 0.2, 0.7] }]));
    ok('no width in it is divided by the zoom: a browser draws none thinner than a pixel', !/px \/ var\(--mark-zoom/.test(one), one);
    ok('a tiny part gets the thinner line', P.markLine([0.5, 0.5, 0.55, 0.6], { w: 358, h: 236 }) === 2 && P.markLine([0.1, 0.1, 0.6, 0.6], { w: 358, h: 236 }) === 3 && P.markLine([0.1, 0.1, 0.6, 0.6], null) === 3);
    // A wide photo in a 600px frame: 5% of it is a small part, 40% is not.
    const mixed = draw([{ box: [0.5, 0.5, 0.55, 0.6] }, { box: [0.1, 0.1, 0.5, 0.5] }]);
    const drawnMixed = [...mixed.matchAll(/border-width:(\d)px;padding:(\d)/g)].map(m => m[1] + '/' + m[2]);
    ok('one picture has one line weight', drawnMixed.length === 2 && drawnMixed[0] === drawnMixed[1], JSON.stringify(drawnMixed));
    ok('the line has a white rim, seen on a dark photo', /box-shadow:0 0 0 1px rgba\(255, ?255, ?255/.test(one), one);
    const crossed = draw([{ box: [0.1, 0.2, 0.3, 0.6], label: 'first' }, { box: [0.3, 0.2, 0.5, 0.6], label: 'second' }]);
    ok('every name lies over every line: none runs through another part\'s name', count(crossed) === 2 && crossed.lastIndexOf('data-marked-box') < crossed.indexOf('>first<') && crossed.indexOf('>first<') < crossed.indexOf('>second<'), crossed);
    ok('a name hides with its photo: nothing in the frame sets its own visibility', !/class="[^"]*\b(?:in)?visible\b/.test(crossed) && !/visibility/.test(crossed), crossed);
    ok('no parts, no box', count(draw(undefined)) === 0 && count(draw([])) === 0);
}

await act(async () => root.unmount());
host.remove();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
