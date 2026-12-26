/**
 * The water a reload is done behind, from the Reload button to the page of the
 * new version. Built into one plain file, `/reload-water.js`
 * (tools/lib/reloadWater.mjs), that runs in four places:
 *
 *   - the page whose Reload is pressed (`utils/reloadWater.ts` loads it). The
 *     water wells up in the button, runs over the page, and stands there while
 *     the new version is fetched;
 *   - the page that comes after: `public/theme-boot.js` loads it before the
 *     first paint when this tab's record says water is up. Its first picture is
 *     the last one of the page before, and it runs off over the lower edge once
 *     the app behind it is whole;
 *   - a worker beside each, which draws while the page's own thread is busy.
 *
 * It only shows. What the server says, when to load the page and when to let
 * go is decided in `utils/reloadWater.ts`. The record lives in sessionStorage,
 * so another tab, or the app opened the next day, never starts in the middle.
 */
import { POUR } from '../components/welcome/water/pour';
import type { Box, Look } from '../components/welcome/water/scene';
import type { Rgb } from '../components/welcome/water/textures';
import { loadPage } from '../utils/loadPage';
import { HELD, START, turn, type Pace } from './clock';
import { Reel, WORDS, clock, saidAt, type News, type Order, type Said, type Setup } from './reel';

const SELF = '/reload-water.js';
const KEY = 'terramentor:reload-water';
/** An older record is of a reload nobody finished. */
const STALE_MS = 5 * 60_000;
/** Loads one press may take before the water gives up rather than loop. */
const MOST_LOADS = 4;
/** Under water this long before a word is said, and before there is a button. */
const STILL_MS = 3_000, LONG_MS = 10_000;
/** A line that came stays long enough to be read. */
const LINE_MS = 1_000;
/** The longest the new page may keep the water up. */
const NEW_PAGE_CAP_MS = 30_000;
/** Seconds after the press by which the page is covered. */
const COVERED = POUR.enter + .04;
/** The longest a first picture is waited for. */
const FIRST_MS = 1_500;
/** Seconds after the press before the water may go: the moment under it, with the mark in place. */
const LEAST = 1.55;

export interface Lines { still: string; long: string; again: string; label: string }
export interface Press {
    button: HTMLElement;
    lines: Lines;
    /** "Try again" on this page. */
    again: () => void;
    /** Escape on this page: nobody waits any more. */
    stop: () => void;
}
export interface ReloadFilm {
    /** From the press until the page can be seen again. */
    active: boolean;
    /** It is made and fast enough: a press can use it. */
    able: boolean;
    /** The card with the button is up (or gone): have the water made. */
    ready(on: boolean, detailedMark?: boolean): void;
    /** Resolves once the page is covered. */
    start(press: Press): Promise<void>;
    /** This page is about to load the new one. Resolves when it may: never in the middle of words coming or going. */
    carry(): Promise<void>;
    /** Off over the lower edge. Resolves when the page is free. */
    leave(): Promise<void>;
    /** Gone at once: the boot guard has something to say. */
    drop(): void;
}
interface Kept {
    v: 1; time: number; zero: number; pace: Pace; said: Said; from: Box; page: { w: number; h: number }; scale: number;
    dark: boolean; accent: Rgb; detailedMark: boolean; lines: Lines; line: 0 | 1 | 2; shown: number; since: number; font: string; dir: string; loads: number;
}

if (typeof document === 'undefined') {
    const worker = self as unknown as { onmessage: (e: { data: { canvas: OffscreenCanvas; setup: Setup } | Order }) => void; postMessage: (news: News) => void };
    let reel: Reel | null = null;
    worker.onmessage = ({ data }) => {
        try {
            if ('canvas' in data) {
                reel = new Reel(data.canvas, data.setup, (news) => worker.postMessage(news));
                if (data.setup.on) reel.run();
            } else reel?.hear(data);
        } catch (e) { worker.postMessage({ lost: String(e) }); }
    };
} else if (!window.terramentorReload) window.terramentorReload = film();

function film(): ReloadFilm {
    const root = document.documentElement;

    /** One canvas and who draws on it. */
    interface Sheet { canvas: HTMLCanvasElement; send: (order: Order) => void; end: () => void; hear: (news: News) => void }
    /** Made and waiting for a press. */
    let spare: (Sheet & { detailedMark: boolean }) | null = null;
    /** On screen: two only while a worker takes over from the page's own thread. */
    let sheets: Sheet[] = [];

    let kept: Kept | null = null;
    let box: HTMLElement | null = null, words: HTMLElement | null = null, line: HTMLElement | null = null, action: HTMLButtonElement | null = null;
    let again: () => void = () => { }, stop: () => void = () => { };
    let held: HTMLElement | null = null, watch: MutationObserver | null = null, tick = 0;
    /** Words are on their way in or out until this resolves. */
    let saying: Promise<void> = Promise.resolve();
    /** Resolves once one sheet draws and nothing is about to change hands. */
    let settled: Promise<void> = Promise.resolve();
    /** The page that was asked for from here, while anybody waits for it. */
    let coming: AbortController | null = null;
    let leaving: Promise<void> | null = null, gone: () => void = () => { };

    /** The second of the film. Nothing drawn yet: where the next page takes it up (`resume`). */
    const now = () => (kept!.zero ? (clock() - kept!.zero) / 1000 : COVERED);
    const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

    // --- the record ---------------------------------------------------------------

    const forget = () => { try { sessionStorage.removeItem(KEY); } catch { /* nothing kept */ } };
    const save = () => {
        // left before a drop was drawn: the next page has nothing to go on with
        if (!kept || leaving || !(kept.zero || kept.loads)) return;
        kept.time = Date.now();
        try { sessionStorage.setItem(KEY, JSON.stringify(kept)); } catch { /* the water ends with this page */ }
    };
    function read(): Kept | null {
        try {
            const r = JSON.parse(sessionStorage.getItem(KEY) || 'null') as Kept | null;
            return r && r.v === 1 && Math.abs(Date.now() - r.time) < STALE_MS && r.loads <= MOST_LOADS ? r : null;
        } catch { return null; }
    }

    // --- the canvases -------------------------------------------------------------

    function canvas(): HTMLCanvasElement {
        const c = document.createElement('canvas');
        c.setAttribute('aria-hidden', 'true');
        c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
        return c;
    }
    let threads: boolean | null = null;
    function threaded(): boolean {
        const probe = () => {
            const gl = new OffscreenCanvas(1, 1).getContext('webgl');
            gl?.getExtension('WEBGL_lose_context')?.loseContext();
            return !!gl;
        };
        try { return threads ??= typeof Worker === 'function' && !!HTMLCanvasElement.prototype.transferControlToOffscreen && probe(); } catch { return threads = false; }
    }
    /** Drawn by a worker where the browser has that, else here. */
    function sheet(setup: Setup, thread = threaded()): Sheet & { reel?: Reel } {
        const c = canvas();
        if (thread) {
            const worker = new Worker(SELF), off = c.transferControlToOffscreen();
            const made: Sheet = { canvas: c, hear: () => { }, send: (order) => worker.postMessage(order), end: () => worker.terminate() };
            worker.onmessage = (e: MessageEvent<News>) => made.hear(e.data);
            worker.onerror = () => made.hear({ lost: 'the worker' });
            worker.postMessage({ canvas: off, setup }, [off]);
            return made;
        }
        const made: Sheet & { reel?: Reel } = { canvas: c, hear: () => { }, send: (order) => made.reel!.hear(order), end: () => made.reel!.end() };
        made.reel = new Reel(c, setup, (news) => made.hear(news));
        return made;
    }
    const send = (order: Order) => sheets.forEach((s) => s.send(order));

    function look(detailedMark: boolean): Look {
        const [r = 0, g = 0, b = 0] = getComputedStyle(root).getPropertyValue('--accent-rgb').trim().split(/[\s,]+/).map(Number);
        return { page: { w: window.innerWidth, h: window.innerHeight }, dark: root.classList.contains('dark'), accent: [r / 255, g / 255, b / 255], pours: { detailedMark } };
    }

    // --- what lies over the page ----------------------------------------------------

    /** The colour of the water, plain: under it, and all there is when it cannot be drawn any more. */
    function sea(): string {
        const c = (k: number) => `rgb(${kept!.accent.map((v) => Math.round(v * 255 * k)).join(',')})`;
        return `linear-gradient(to bottom,${c(.62)},${c(.2)})`;
    }

    /** Everything else on the page: out of reach, and silent to a screen reader. */
    function others(off: boolean) {
        for (const el of Array.from(document.body?.children ?? []) as HTMLElement[]) {
            if (el.tagName === 'SCRIPT') continue;
            if (off && !el.inert) { el.inert = true; el.setAttribute('data-water-inert', ''); }
            else if (!off && el.hasAttribute('data-water-inert')) { el.inert = false; el.removeAttribute('data-water-inert'); }
        }
    }
    function key(e: KeyboardEvent) {
        // The page's own shortcuts and its dialogs' Escape: none of them now.
        e.stopImmediatePropagation();
        if (e.key === 'Tab' && action?.hidden !== false) e.preventDefault();
        if (e.key === 'Escape' && !e.repeat) stop();
    }
    function resized() {
        if (!kept) return;
        kept.page = { w: window.innerWidth, h: window.innerHeight };
        send({ size: kept.page });
        place();
    }

    function lay() {
        box = document.createElement('div');
        box.dataset.reloadWater = '';
        box.tabIndex = -1;
        for (const [name, value] of [['role', 'dialog'], ['aria-modal', 'true'], ['aria-label', kept!.lines.label]]) box.setAttribute(name, value);
        box.dir = kept!.dir;
        // One under the boot guard's own panel, over everything of the app's.
        box.style.cssText = 'position:fixed;inset:0;z-index:2147483646;overflow:hidden;outline:none;touch-action:none;user-select:none;color:#fff';
        // By name: the next page shows this before its stylesheet is there.
        box.style.fontFamily = kept!.font;
        words = document.createElement('div');
        words.setAttribute('role', 'status');
        words.style.cssText = 'position:absolute;left:0;right:0;box-sizing:border-box;padding:0 max(1.5rem,env(safe-area-inset-left));text-align:center;opacity:0';
        line = document.createElement('p');
        line.style.cssText = 'margin:0 auto;max-width:36rem;font-size:clamp(1.1875rem,1.05rem + .6vw,1.5rem);line-height:1.4;font-weight:500;text-wrap:balance';
        words.append(line);
        action = document.createElement('button');
        action.type = 'button';
        action.hidden = true;
        action.style.cssText = 'position:absolute;left:50%;transform:translateX(-50%);min-height:2.75rem;padding:.5rem 1.25rem;font:inherit;font-size:1.0625rem;font-weight:500;color:inherit;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.75);border-radius:.5rem;cursor:pointer;opacity:0;outline-offset:3px';
        const seen = () => { action!.style.outline = action!.matches(':focus-visible') ? '2px solid #fff' : 'none'; };
        action.addEventListener('focus', seen);
        action.addEventListener('blur', seen);
        action.addEventListener('click', () => { if (!leaving) again(); });
        box.append(words, action);
        // Beside the body, not in it: on the new page this runs before there is
        // one, and the app never sees a stranger among its own.
        root.append(box);
        window.addEventListener('keydown', key, true);
        window.addEventListener('resize', resized);
        window.addEventListener('pagehide', save);
        others(true);
        // A part of the app that mounts under the water is as far out of reach.
        watch = new MutationObserver(() => others(true));
        const see = () => { if (watch && document.body) { watch.observe(document.body, { childList: true }); others(true); } };
        if (document.body) see(); else document.addEventListener('DOMContentLoaded', see);
    }

    // --- the words ------------------------------------------------------------------

    /** The line stands under the mark, where the scene keeps the water dark for it. */
    function place() {
        if (!words || !line || !action) return;
        const { w, h } = kept!.page, asp = w / h, mark = Math.min(.1, asp * .2);
        const middle = (1 - (.56 - mark - .06 - .012 / asp)) * h, tall = line.offsetHeight;
        const top = Math.min(middle - Math.min(tall, 40) / 2, h - tall - (action.hidden ? 16 : action.offsetHeight + 32));
        words.style.top = `${top}px`;
        action.style.top = `${top + tall + 16}px`;
    }
    const fade = (el: HTMLElement, to: 0 | 1) => { el.style.transition = `opacity ${to ? WORDS.in : WORDS.out}s ease`; el.style.opacity = String(to); };

    /** The water runs this fast from now on. */
    function run(to: number, over: number) {
        if (!kept || kept.pace.to === to) return;
        kept.pace = turn(kept.pace, now(), to, over);
        send({ pace: kept.pace });
    }
    function dark(on: boolean) {
        const t = now();
        if (kept!.said.on === on) return;
        kept!.said = { on, t, was: saidAt(kept!.said, t) };
        send({ said: kept!.said });
    }
    /** 0: nothing to say. 1: still at it. 2: longer than usual, and something to press. */
    function say(which: 0 | 1 | 2) { if (kept && kept.line !== which) saying = change(which); }
    async function change(which: 0 | 1 | 2, already = false) {
        if (!kept || !line || !action || !words) return;
        const was = kept.line;
        kept.line = which;
        if (was && !already) { fade(words, 0); fade(action, 0); if (!which) dark(false); await pause(WORDS.out * 1000); }
        if (!kept || kept.line !== which || leaving) return;
        const focused = document.activeElement === action;
        line.textContent = which === 2 ? kept.lines.long : which ? kept.lines.still : '';
        action.textContent = kept.lines.again;
        action.hidden = which !== 2;
        if (focused && action.hidden) box?.focus({ preventScroll: true });
        if (!which) return;
        place();
        dark(true);
        if (already) { words.style.opacity = action.style.opacity = '1'; return; }
        kept.shown = Date.now();
        fade(words, 1);
        if (which === 2) fade(action, 1);
        await pause(WORDS.in * 1000);
    }
    /** Try again: the wait begins anew, under the same water. */
    function anew() {
        kept!.since = Date.now();
        kept!.loads = 0;
        run(1, .5);
        say(0);
    }
    /** What the time under water asks for. */
    function watchTheTime() {
        clearInterval(tick);
        tick = window.setInterval(() => {
            if (!kept || leaving) return;
            const waited = Date.now() - kept.since;
            if (kept.line < 2 && waited >= LONG_MS) say(2);
            else if (kept.line < 1 && waited >= STILL_MS) say(1);
        }, 100);
    }

    // --- its end ----------------------------------------------------------------------

    /** The page has the keys and the pointer again. */
    function release() {
        // Once: while the water runs off, the focus is already the reader's.
        if (box?.getAttribute('aria-hidden') === 'true') return;
        watch?.disconnect();
        watch = null;
        window.removeEventListener('keydown', key, true);
        window.removeEventListener('resize', resized);
        window.removeEventListener('pagehide', save);
        clearInterval(tick);
        others(false);
        if (box) { box.style.pointerEvents = 'none'; box.removeAttribute('aria-modal'); box.removeAttribute('role'); box.setAttribute('aria-hidden', 'true'); }
        if (held?.isConnected && held !== document.body) held.focus({ preventScroll: true });
        // The page after: what its screen gave the focus to was out of reach then.
        else document.querySelector<HTMLElement>('[data-first-focus]')?.focus({ preventScroll: true });
        held = null;
    }
    function clear() {
        if (!api.active) return;
        release();
        sheets.forEach((s) => s.end());
        sheets = [];
        box?.remove();
        box = words = line = action = null;
        kept = null;
        leaving = null;
        api.active = false;
        gone();
        gone = () => { };
    }
    /** The water cannot be drawn any more: its plain colour stays, and goes in one fade. */
    function lost(which: Sheet, why: string) {
        console.warn('[reload] the water stopped:', why);
        which.end();
        which.canvas.remove();
        sheets = sheets.filter((s) => s !== which);
        if (sheets.length || !box) return;
        box.style.background = sea();
        if (leaving) dissolve();
    }
    function dissolve() {
        if (!box) return;
        box.style.transition = 'opacity .3s ease';
        box.style.opacity = '0';
        setTimeout(clear, 320);
    }

    const api: ReloadFilm = {
        active: false,
        able: false,

        ready(on, detailedMark = true) {
            if (api.active) return;
            if (on && spare?.detailedMark === detailedMark) return;
            spare?.end();
            spare = null;
            api.able = false;
            if (!on) return;
            try {
                const mine = Object.assign(sheet({ look: look(detailedMark), ratio: window.devicePixelRatio || 1 }), { detailedMark });
                spare = mine;
                mine.hear = (news) => {
                    if (spare !== mine) return;
                    if ('able' in news) { api.able = true; scale = news.able; }
                    if ('lost' in news) { mine.end(); spare = null; api.able = false; }
                };
            } catch { spare = null; }
        },

        start({ button, lines, again: pressedAgain, stop: givenUp }) {
            const mine = spare;
            if (api.active || !api.able || !mine) return Promise.resolve();
            spare = null;
            api.able = false;
            api.active = true;
            const { left, top, width, height } = button.getBoundingClientRect(), css = getComputedStyle(button), seen = look(mine.detailedMark);
            const from: Box = { x: left, y: top, w: width, h: height, r: parseFloat(css.borderTopLeftRadius) || 0 };
            kept = {
                v: 1, time: Date.now(), zero: 0, pace: START, said: { on: false, t: 0, was: 0 }, from, page: seen.page, scale,
                dark: seen.dark, accent: seen.accent, detailedMark: mine.detailedMark, lines, line: 0, shown: 0, since: Date.now(),
                font: getComputedStyle(document.body).fontFamily, dir: getComputedStyle(root).direction, loads: 0,
            };
            again = () => { anew(); pressedAgain(); };
            stop = givenUp;
            held = button;
            lay();
            box!.prepend(mine.canvas);
            sheets = [mine];
            // the words of the button go under the water that comes up round them
            const label = button.cloneNode(true) as HTMLElement;
            label.removeAttribute('id');
            label.setAttribute('aria-hidden', 'true');
            label.tabIndex = -1;
            label.style.cssText = `position:absolute;margin:0;pointer-events:none;background:none;border-color:transparent;box-shadow:none;outline:none;transition:opacity .11s ease-in-out;left:${left}px;top:${top}px;width:${width}px;height:${height}px`;
            box!.append(label);
            box!.focus({ preventScroll: true });
            return settled = new Promise<void>((covered) => {
                const over = (ms: number) => setTimeout(() => {
                    if (!kept) { covered(); return; }
                    if (sheets.length) box!.style.background = sea();
                    label.remove();
                    kept.since = Date.now();
                    watchTheTime();
                    covered();
                }, ms);
                const plain = (why: string) => { clearTimeout(never); mine.hear = () => { }; lost(mine, why); over(0); };
                const never = setTimeout(() => plain('no first picture'), FIRST_MS);
                mine.hear = (news) => {
                    if ('drawn' in news) {
                        clearTimeout(never);
                        if (!kept) return;
                        kept.zero = news.drawn;
                        label.style.opacity = '0';
                        over(COVERED * 1000 - (clock() - news.drawn));
                    } else if ('lost' in news && !kept?.zero) plain(news.lost);
                    else heard(mine, news);
                };
                mine.send({ go: from, look: seen });
            });
        },

        async carry() {
            await saying;
            if (!api.active || !kept || leaving) return;
            kept.loads++;
            run(HELD, .15);
            save();
        },

        leave() {
            if (!api.active) return Promise.resolve();
            // asked for and still on its way: it must not come later, over a page in use
            if (coming && !coming.signal.aborted) { coming.abort(); window.stop(); }
            return leaving ??= (async () => {
                const free = new Promise<void>((r) => { gone = r; });
                forget();
                await settled;
                await saying;
                if (!kept) return;
                await pause(kept.zero ? (LEAST - now()) * 1000 : 0);
                // Nobody is looking: it leaves when they are.
                while (document.visibilityState === 'hidden') await new Promise((r) => document.addEventListener('visibilitychange', r, { once: true }));
                if (kept?.line && words && action) {
                    await pause(kept.shown + LINE_MS + WORDS.in * 1000 - Date.now());
                    if (!kept) return;
                    fade(words, 0);
                    fade(action, 0);
                    dark(false);
                    await pause(WORDS.out * 1000);
                }
                if (!kept || !box) return;
                run(1, .5);
                if (action) action.hidden = true;
                release();
                if (!sheets.length) dissolve();
                else {
                    const mine = kept;
                    send({ leave: true });
                    // water that stalls on its way never keeps the page covered
                    setTimeout(() => { if (kept === mine) clear(); }, POUR.leave * 1000 + 2_000);
                }
                await free;
            })();
        },

        drop() { coming?.abort(); forget(); clear(); },
    };
    let scale = 1;

    function heard(which: Sheet, news: News) {
        if ('leaving' in news) { if (box) box.style.background = 'none'; }
        else if ('gone' in news) clear();
        else if ('scale' in news) { if (kept) kept.scale = news.scale; }
        else if ('lost' in news) lost(which, news.lost);
    }

    /** The page after: the water is up before anything else is. */
    function resume(from: Kept) {
        kept = from;
        // the page before drew nothing and stood plain
        kept.zero ||= clock() - COVERED * 1000;
        api.active = true;
        // Only from a server that is there, or the page would end on the browser's error page.
        let press = 0, asked = Date.now();
        again = () => {
            const mine = ++press;
            asked = Date.now();
            anew();
            void fetch('/api/build', { cache: 'no-store', credentials: 'include' }).then(async (res) => {
                if (res.status >= 500 || mine !== press) return;
                await api.carry();
                if (!kept || leaving || mine !== press) return;
                coming?.abort();
                loadPage((coming = new AbortController()).signal);
            }).catch(() => { /* not there: the button comes again */ });
        };
        stop = () => { void api.leave(); };
        lay();
        box!.style.background = sea();
        kept.page = { w: window.innerWidth, h: window.innerHeight };
        const { line: which, dark: night, accent, detailedMark, page } = kept;
        const setup = (): Setup => ({
            look: { page, dark: night, accent, pours: { detailedMark } }, ratio: window.devicePixelRatio || 1,
            on: { zero: kept!.zero, from: kept!.from, pace: kept!.pace, said: kept!.said, scale: kept!.scale },
        });
        // The browser keeps the page before on view until this one paints, and
        // a worker takes a moment to start: the first picture is drawn here.
        let here: ReturnType<typeof sheet> | null = null;
        try {
            here = sheet(setup(), false);
            if (!here.reel!.now()) throw new Error('no picture');
            here.hear = (news) => heard(here!, news);
            box!.prepend(here.canvas);
            sheets = [here];
        } catch (e) { here?.end(); here = null; console.warn('[reload] no water on this page:', e); }
        run(1, .5);
        here?.reel!.run();
        if (which) saying = change(which, true);
        watchTheTime();
        if (here && threaded()) settled = new Promise<void>((done) => {
            const own = here!;
            try {
                const beside = sheet(setup());
                const never = setTimeout(() => { sheets = sheets.filter((s) => s !== beside); beside.end(); beside.canvas.remove(); done(); }, FIRST_MS * 2);
                beside.hear = (news) => {
                    if ('drawn' in news) {
                        clearTimeout(never);
                        // both show the same water: the page's own goes once this one is surely on view
                        // (unless it was lost meanwhile: then the page's own stays)
                        setTimeout(() => {
                            if (sheets.includes(beside)) { sheets = sheets.filter((s) => s !== own); own.end(); own.canvas.remove(); }
                            done();
                        }, 200);
                    } else { if ('lost' in news) { clearTimeout(never); done(); } heard(beside, news); }
                };
                own.canvas.after(beside.canvas);
                sheets.push(beside);
            } catch { done(); }
        });
        box!.focus({ preventScroll: true });
        // Whatever happens to the app behind it, the water does not stay.
        // Counted while someone is looking: in another tab it covers nothing.
        // Try again gives it the whole time anew.
        const cap = (ms: number) => setTimeout(() => {
            if (kept !== from) return;
            const rest = asked + NEW_PAGE_CAP_MS - Date.now();
            if (document.visibilityState === 'hidden') cap(NEW_PAGE_CAP_MS); else if (rest > 0) cap(rest); else void api.leave();
        }, ms);
        cap(NEW_PAGE_CAP_MS);
    }

    const from = read();
    if (from) { try { resume(from); } catch (e) { console.warn('[reload]', e); api.drop(); } } else forget();
    return api;
}

declare global { interface Window { terramentorReload?: ReloadFilm } }
