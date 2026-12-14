#!/usr/bin/env node
/**
 * tools/image-viewer-gates.mjs — the picture viewer over the assistant's chat.
 *
 *   node tools/image-viewer-gates.mjs
 *
 * A message's pictures open as one album, the way Telegram opens one: which
 * picture this is ("2 of 3"), every picture of the message as a thumbnail
 * along the bottom, a swipe to the next or the one before, and stops at the
 * first and the last instead of going round. What this suite pins:
 *
 *   1. the swipe arithmetic (`src/components/attachments/albumSwipe.ts`): the
 *      album follows the finger, gives only a third past either end; a swipe
 *      turns the page past a fifth of the width or as a quick flick, and a
 *      short slow one springs back; the picture landed on is inside the album,
 *      never round it;
 *   2. the viewer, mounted from the real `MessageAttachments` in jsdom: a
 *      thumbnail opens its own picture with the count, the name and the strip
 *      (pictures only, never the message's documents); the arrow keys, Home
 *      and End move through it and stop at the ends, reversed in a right to
 *      left page; the side arrows exist only where there is a picture to go
 *      to; a press in the strip shows that picture, cut to rather than slid
 *      past the others; a finger swipe turns the page, past either end it gives
 *      and springs back, a vertical or a short move turns nothing, a mouse drag
 *      turns nothing; Download is the picture shown; a tap beside the picture
 *      and Escape close it, focus going back to the thumbnail; one picture
 *      alone has no count, strip or arrows.
 *
 * Deterministic: no server, no model, no network.
 */
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bundleTs } from './lib/bundleTs.mjs';

const require = createRequire(import.meta.url);
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

let pass = 0, fail = 0;
function ok(name, cond, detail = '') {
    if (cond) { pass++; console.log(`  ok    ${name}`); }
    else { fail++; console.log(`  FAIL  ${name}${detail ? `\n        ${String(detail).slice(0, 600)}` : ''}`); }
}

const cacheRoot = join(repoRoot, 'node_modules', '.cache');
mkdirSync(cacheRoot, { recursive: true });
const scratch = mkdtempSync(join(cacheRoot, 'image-viewer-gates-'));
process.once('exit', () => rmSync(scratch, { recursive: true, force: true }));

// ---- 1. the swipe arithmetic -------------------------------------------------------
console.log('1. the swipe arithmetic: following, giving at the ends, turning, stopping');
const swipeFile = await bundleTs('src/components/attachments/albumSwipe.ts', scratch, {
    what: 'album swipe',
    needs: ['albumOffset', 'swipeStep', 'albumIndex'],
});
const S = typeof swipeFile === 'string' ? await import(pathToFileURL(swipeFile).href) : swipeFile;
{
    // `along` > 0 is towards the end of the line: the finger pulls in the picture before.
    ok('in the middle of an album the pictures follow the finger exactly', S.albumOffset(-120, -120, 1, 3) === -120 && S.albumOffset(90, 90, 1, 3) === 90);
    ok('at the first picture a pull towards the one before gives only a third', S.albumOffset(90, 90, 0, 3) === 30);
    ok('but a pull towards the next follows the finger', S.albumOffset(-90, -90, 0, 3) === -90);
    ok('at the last picture a pull towards the next gives only a third', S.albumOffset(-90, -90, 2, 3) === -30);
    ok('in a right to left page the same reading direction decides, whatever the screen direction', S.albumOffset(90, -90, 2, 3) === 30 && S.albumOffset(-90, 90, 0, 3) === -30);
    ok('one picture alone gives a third either way', S.albumOffset(60, 60, 0, 1) === 20 && S.albumOffset(-60, -60, 0, 1) === -20);

    ok('a swipe past a fifth of the width towards the start of the line goes to the next picture', S.swipeStep(-250, 2000, 1000) === 1);
    ok('towards the end of the line, to the one before', S.swipeStep(250, 2000, 1000) === -1);
    ok('a slow swipe short of a fifth springs back', S.swipeStep(-150, 2000, 1000) === 0 && S.swipeStep(150, 2000, 1000) === 0);
    ok('a quick flick turns the page even when short', S.swipeStep(-40, 60, 1000) === 1 && S.swipeStep(40, 60, 1000) === -1);
    ok('a quick move of a few pixels is not a flick (a tap that slipped)', S.swipeStep(-12, 10, 1000) === 0);
    ok('a move that took no time at all is not a division by zero', S.swipeStep(-30, 0, 1000) === 1);

    ok('the picture landed on is inside the album: nothing before the first', S.albumIndex(-1, 3) === 0);
    ok('nothing after the last: the album stops, it never goes round', S.albumIndex(3, 3) === 2 && S.albumIndex(5, 3) === 2);
    ok('and every picture in between is reached', [0, 1, 2].every(i => S.albumIndex(i, 3) === i));
}

// ---- 2. the viewer in the page -------------------------------------------------------
console.log('\n2. the viewer, opened from a message\'s pictures in jsdom');
{
    const { JSDOM } = require('jsdom');
    const esbuild = require('esbuild');
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
    const { window } = dom;
    globalThis.window = window;
    globalThis.document = window.document;
    Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
    for (const k of ['HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
        if (window[k]) globalThis[k] = typeof window[k] === 'function' && !/^[A-Z]/.test(k) ? window[k].bind(window) : window[k];
    }
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    window.matchMedia = q => ({
        matches: /pointer:\s*fine/.test(q) || /hover:\s*hover/.test(q),
        media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    });
    window.ResizeObserver = globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    // jsdom lays nothing out: the stage is as wide as the window, 1000.
    Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return 1000; } });
    window.HTMLElement.prototype.scrollIntoView = () => {};

    const requests = [];
    window.fetch = globalThis.fetch = async (url) => { requests.push(String(url)); throw new Error('no network in this suite'); };

    const stubs = {
        'react-i18next': 'export const useTranslation = () => ({ t: (k, o) => (o ? k.replace(/\\{\\{(\\w+)\\}\\}/g, (_, n) => o[n]) : k), i18n: { language: "en" } });',
        'store': 'export const useStore = sel => sel({}); export const themeKeyOf = (t, tint) => `${t}:${tint}`;',
        'api': 'export const api = { attachmentFileUrl: id => `/api/ai/attachments/${id}/file` };',
        'clock': 'export function useStudyClock() {}',
        'i18n': 'export const currentLocale = () => "en"; export default { language: "en" };',
    };
    const stubPlugin = {
        name: 'stubs',
        setup(b) {
            b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'react-i18next', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.\/)+api$/ }, () => ({ path: 'api', namespace: 'stub' }));
            b.onResolve({ filter: /\/hooks\/useStudyClock$/ }, () => ({ path: 'clock', namespace: 'stub' }));
            b.onResolve({ filter: /^(\.\.\/)+i18n$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, a => ({ contents: stubs[a.path], loader: 'js', resolveDir: repoRoot }));
        },
    };
    const bundle = join(scratch, 'viewer.cjs');
    await esbuild.build({
        stdin: { contents: "export { default as MessageAttachments } from './src/components/attachments/MessageAttachments.tsx';", resolveDir: repoRoot, loader: 'ts' },
        bundle: true, format: 'cjs', platform: 'node', outfile: bundle, jsx: 'automatic', packages: 'external', logLevel: 'silent',
        plugins: [stubPlugin],
    });
    const React = require('react');
    const { createRoot } = require('react-dom/client');
    const { MessageAttachments } = require(bundle);
    const act = fn => React.act(fn);
    const settle = (ms = 10) => act(async () => { await new Promise(r => setTimeout(r, ms)); });

    const file = (id, name, kind = 'image') => ({
        ok: true, id, name, kind, fileType: kind === 'image' ? 'png' : 'pdf', mime: null, size: 1000,
        width: kind === 'image' ? 800 : null, height: kind === 'image' ? 600 : null, pages: null, chars: null, sent: true,
    });
    const album = [file(11, 'Drawing one.png'), file(12, 'Drawing two.png'), file(13, 'notes.pdf', 'document'), file(14, 'Photo three.jpg')];

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const mount = attachments => act(() => root.render(React.createElement(MessageAttachments, { attachments })));
    await mount(album);

    const dialog = () => document.querySelector('[role="dialog"][aria-modal="true"]');
    const title = () => { const d = dialog(); return d ? document.getElementById(d.getAttribute('aria-labelledby'))?.textContent : null; };
    const counter = () => dialog()?.querySelector('[aria-live="polite"]')?.textContent ?? null;
    const thumbs = () => [...(dialog()?.querySelectorAll('[data-album-thumb]') ?? [])];
    const lit = () => thumbs().findIndex(b => b.getAttribute('aria-current') === 'true');
    const arrow = name => [...(dialog()?.querySelectorAll('button') ?? [])].find(b => b.getAttribute('aria-label') === name);
    const track = () => dialog()?.querySelector('[data-album-track]');
    const sent = () => [...host.querySelectorAll('button[data-attachment-link]')];
    const click = async el => {
        if (!el) throw new Error('a control this suite presses is not on screen (see the FAIL above)');
        // A press focuses a button in the browser; jsdom's click() alone does not.
        await act(async () => { el.focus(); el.click(); });
        await settle();
    };
    const key = async (k, o = {}) => {
        await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o })); });
        await settle();
    };
    const pointer = (type, o) => new window.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, button: 0, buttons: 1, pointerType: 'touch', ...o });
    /** A finger down at x, moved through each of `xs` (and `ys`), up at the last; `hold` stops before the lift. */
    const swipe = async (x, xs, { ys = [], type = 'touch', hold = false } = {}) => {
        const stage = track().parentElement;
        // As on a real touch screen: the finger lands on the picture, which
        // holds it, and when the stage takes it over the picture loses it, an
        // event that bubbles through the stage (the first phone walk lost
        // every swipe to it at the first move).
        const under = track().firstElementChild;
        stage.setPointerCapture = id => { under.dispatchEvent(pointer('lostpointercapture', { pointerId: id, pointerType: type, buttons: 1 })); };
        await act(async () => {
            under.dispatchEvent(pointer('pointerdown', { clientX: x, clientY: 300, pointerType: type }));
            xs.forEach((mx, i) => stage.dispatchEvent(pointer('pointermove', { clientX: mx, clientY: ys[i] ?? 300, pointerType: type, button: -1 })));
            if (!hold) stage.dispatchEvent(pointer('pointerup', { clientX: xs.at(-1), clientY: ys.at(-1) ?? 300, pointerType: type, buttons: 0 }));
        });
        await settle();
    };
    const release = async x => {
        await act(async () => { track().parentElement.dispatchEvent(pointer('pointerup', { clientX: x, clientY: 300, buttons: 0 })); });
        await settle();
    };

    ok('the message shows its three pictures as thumbnails and its document as a card', sent().length === 3 && !!host.querySelector('a[data-attachment-link]'));
    await click(sent()[1]);
    ok('the second thumbnail opens the viewer on the second picture', !!dialog() && title() === 'Drawing two.png', title());
    ok('saying which picture it is: 2 of 3 (the document is not one of them)', counter() === '2 of 3', counter());
    ok('the count is read out as it changes', !!dialog()?.querySelector('[aria-live="polite"]'));
    ok('along the bottom, the message\'s three pictures, the one shown lit', thumbs().length === 3 && lit() === 1, `${thumbs().length} lit ${lit()}`);
    ok('the strip names each picture and is named itself', thumbs().map(b => b.getAttribute('aria-label')).join('|') === 'Drawing one.png|Drawing two.png|Photo three.jpg'
        && dialog().querySelector('[role="group"]')?.getAttribute('aria-label') === 'Photos in this message');
    ok('with a mouse, an arrow each side: there is a picture before and after', !!arrow('Previous photo') && !!arrow('Next photo'));
    ok('Download is the picture shown', dialog().querySelector('a[download]')?.getAttribute('href') === '/api/ai/attachments/12/file' && dialog().querySelector('a[download]')?.getAttribute('download') === 'Drawing two.png');

    // The keys.
    await key('ArrowRight');
    ok('ArrowRight shows the next picture', counter() === '3 of 3' && title() === 'Photo three.jpg' && lit() === 2, counter());
    ok('a one-step move slides', /transition-transform/.test(track()?.className ?? ''), track()?.className);
    ok('at the last picture there is no arrow to a next one', !arrow('Next photo') && !!arrow('Previous photo'));
    ok('and focus stays in the viewer', dialog()?.contains(document.activeElement), document.activeElement?.outerHTML?.slice(0, 80));
    await key('ArrowRight');
    ok('ArrowRight at the last picture stays there: the album stops, it does not go round to the first', counter() === '3 of 3', counter());
    await key('ArrowLeft');
    await key('ArrowLeft');
    await key('ArrowLeft');
    ok('ArrowLeft goes back to the first and stops there', counter() === '1 of 3' && !arrow('Previous photo') && !!arrow('Next photo'), counter());
    await key('End');
    ok('End shows the last picture', counter() === '3 of 3', counter());
    await key('Home');
    ok('Home the first', counter() === '1 of 3', counter());
    ok('a jump of more than one picture cuts to it instead of sliding past the others', !/transition-transform/.test(track()?.className ?? ''), track()?.className);

    // The arrows.
    await click(arrow('Next photo'));
    ok('the Next arrow shows the next picture', counter() === '2 of 3', counter());
    await click(arrow('Next photo'));
    ok('pressed to the last picture, the arrow goes and focus stays in the viewer', counter() === '3 of 3' && !arrow('Next photo') && dialog()?.contains(document.activeElement), document.activeElement?.outerHTML?.slice(0, 80));
    await click(arrow('Previous photo'));
    ok('the Previous arrow the one before', counter() === '2 of 3', counter());

    // The strip.
    await click(thumbs()[0]);
    ok('a press on a thumbnail shows its picture', counter() === '1 of 3' && lit() === 0 && title() === 'Drawing one.png', counter());

    // A finger.
    await swipe(700, [650, 500, 350]);
    ok('a finger swiped towards the start of the line, past a fifth of the width, shows the next picture', counter() === '2 of 3', counter());
    await swipe(300, [350, 500, 650]);
    ok('swiped the other way, the one before', counter() === '1 of 3', counter());
    await swipe(300, [350, 450, 600], { hold: true });
    const held = track()?.style.transform ?? '';
    ok('pulled past the first picture, the album gives only a third of the finger\'s way', /\+ 100px\)/.test(held), held);
    ok('and follows the finger with no easing while it is down', !/transition-transform/.test(track()?.className ?? ''), track()?.className);
    await release(600);
    ok('let go, it springs back to the first picture: nothing before it', counter() === '1 of 3' && /\+ 0px\)/.test(track()?.style.transform ?? ''), `${counter()} ${track()?.style.transform}`);
    ok('sliding back, not jumping', /transition-transform/.test(track()?.className ?? ''), track()?.className);
    await swipe(700, [690, 680]);
    ok('a short move springs back without turning the page', counter() === '1 of 3', counter());
    await swipe(700, [690, 400], { ys: [330, 700] });
    ok('a move more up or down than sideways turns nothing', counter() === '1 of 3', counter());
    await swipe(700, [650, 500, 300], { type: 'mouse' });
    ok('a mouse drag turns nothing (a mouse has the arrows)', counter() === '1 of 3', counter());
    await click(thumbs()[2]);
    await swipe(700, [650, 500, 300]);
    ok('at the last picture a swipe to a next one stays: the album stops there', counter() === '3 of 3', counter());

    // Right to left: the next picture is to the left.
    const rtl = document.createElement('style');
    rtl.textContent = '* { direction: rtl; }';
    document.head.append(rtl);
    await key('Escape');
    await mount(album);
    await click(sent()[0]);
    await key('ArrowLeft');
    ok('in a right to left page ArrowLeft shows the next picture', counter() === '2 of 3', counter());
    await key('ArrowRight');
    ok('and ArrowRight the one before', counter() === '1 of 3', counter());
    await swipe(300, [350, 500, 650]);
    ok('and a finger moved to the right brings in the next', counter() === '2 of 3', counter());
    rtl.remove();

    // Closing.
    await key('Escape');
    ok('Escape closes the viewer', !dialog());
    ok('and focus goes back to the thumbnail it was opened from', document.activeElement === sent()[0], document.activeElement?.outerHTML?.slice(0, 80));
    await click(sent()[2]);
    const slide = track()?.children[2];
    await act(async () => {
        slide.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, clientX: 20, clientY: 20, pointerType: 'mouse', isPrimary: true }));
        slide.dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 20, clientY: 20 }));
    });
    await settle();
    ok('a tap beside the picture closes it', !dialog());

    // One picture alone.
    await mount([file(21, 'Single.png'), file(22, 'more.pdf', 'document')]);
    await click(sent()[0]);
    ok('one picture opens with its name', title() === 'Single.png', title());
    ok('and no count, strip or arrows: there is nothing to move to', counter() === null && thumbs().length === 0 && !arrow('Next photo') && !arrow('Previous photo'));
    await swipe(700, [650, 500, 300]);
    ok('a swipe on it changes nothing and does not close it', title() === 'Single.png');
    await key('Escape');

    ok('nothing in the whole flow made a request', requests.length === 0, requests.join(' '));
    await act(async () => root.unmount());
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
