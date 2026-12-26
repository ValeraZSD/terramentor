/**
 * The way out of the welcome: water from the last button that was pressed to
 * the New course button.
 *
 * The welcome used to end in the New course dialog. Now it ends on the Courses
 * page: water covers the welcome, the page changes behind it, and once a course
 * can really be started it asks what the first one will be and gathers in the
 * button that starts it. This file decides when; `water/scene.ts` only draws.
 *
 * What it never does:
 *   - wait for itself. The scene is made ready while About you is on screen; not
 *     ready at the press, or motion switched off, and the page opens as any other;
 *   - say it without cause. The line comes only when the server says a course can
 *     be started now and the page behind is whole. Otherwise the water leaves
 *     without a word, after `WAIT_S` at the latest;
 *   - stand in the way. A tap or a key shows the finished page at once, and the
 *     button has the focus from the moment the page is there.
 */
import { api } from '../../api';
import i18n from '../../i18n';
import { useStore } from '../../store';
import { canStartCourse } from '../../utils/aiStatus';
import { motionReduced } from '../../utils/accessibility';
import { isRtl } from '../../utils/direction';
import { openedCourseLink } from '../../utils/openedCourseLink';
import { readsOpenSince } from '../../utils/screenSwap';
import { ease } from './water/ease';
import type { Box, Moment, Water } from './water/scene';

/** How long the water stands over the page for an answer, from the moment it
 *  covers it. The server asks a model provider whether it is there, which takes
 *  up to a few seconds; the welcome allows its own question of it the same 3 s.
 *  Longer, and a page someone asked for is being kept from them. */
export const WAIT_S = 3;
/** How long the page may take to show its New course button before it counts as having none. */
const NO_BUTTON_S = .8;
/** The slowest a frame may be drawn (60 a second leave 16 ms for everything). */
export const FRAME_MS = 10;
const MOST_PIXELS = 1.6e6, MOST_SCALE = 1.5;

type Scene = typeof import('./water/scene');
type Rgb = [number, number, number];

// --- what the page looks like ------------------------------------------------

const rgb = (colour: string): { is: Rgb; seen: boolean } => {
    const [r = 0, g = 0, b = 0, a = 1] = (colour.match(/[\d.]+/g) ?? []).map(Number);
    return { is: [r / 255, g / 255, b / 255], seen: a > .5 };
};
/** The accent as buttons wear it (`--accent-rgb`, three numbers). */
export const pageAccent = (): Rgb => rgb(getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb')).is;
export const pageDark = (): boolean => document.documentElement.classList.contains('dark');
export function boxOf(el: Element): Box {
    const { left, top, width, height } = el.getBoundingClientRect();
    return { x: left, y: top, w: width, h: height, r: parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0 };
}

// --- made ready before the press ----------------------------------------------

/** The system draws every control in its own colours: no water at all. */
export const forcedColours = () => window.matchMedia('(forced-colors: active)');
/** The system or the learner asks for a page without moving pictures. */
const stillOnly = () => motionReduced() || forcedColours().matches;

interface Made { water: Water; scene: Scene; scale: number; able: boolean; key: string; page: { w: number; h: number } }
let made: Made | null = null;
let making = 0;

/** Have the water ready for the press: its code, its shader and its first frame. */
export async function prepareEntryWater(load: () => Promise<Scene> = () => import('./water/scene')): Promise<void> {
    if (film) return;
    const text = i18n.t("What will you learn first?"), lang = i18n.language;
    const page = { w: window.innerWidth, h: window.innerHeight }, key = [text, page.w, page.h].join('|');
    if (made?.key === key) return;
    putEntryWaterAway();
    if (stillOnly()) return;
    const mine = making;
    const scene = await load().catch(() => null);
    if (!scene || mine !== making || stillOnly()) return;
    const font = getComputedStyle(document.body).fontFamily || 'sans-serif';
    const detailedMark = useStore.getState().appIcon.style === 'full';
    const canvas = document.createElement('canvas');
    const water = scene.Water.in(canvas, { page, dark: pageDark(), accent: pageAccent(), line: { text, font, lang, rtl: isRtl(), detailedMark } });
    if (!water) return;
    const next: Made = { water, scene, scale: 1, able: false, key, page };
    made = next;
    const later = (then: () => void) => (window.requestIdleCallback ? window.requestIdleCallback(then, { timeout: 500 }) : setTimeout(then, 100));
    let tries = 0;
    const look = () => {
        if (made !== next) return;
        if (!water.ready()) {
            // a shader this graphics card never gets ready
            if (++tries > 200) { putEntryWaterAway(); return; }
            setTimeout(() => later(look), 60);
            return;
        }
        // Measured on the picture it will draw, waited for: a graphics card too
        // slow for the whole page draws fewer pixels, or there is no water.
        const full = Math.min(window.devicePixelRatio || 1, MOST_SCALE, Math.sqrt(MOST_PIXELS / (page.w * page.h)));
        const over: Moment = { t: 1.5, gone: -1, said: .5, from: { x: page.w / 2, y: page.h / 2, w: 90, h: 44, r: 8 }, home: null };
        for (const scale of [full, full * .6]) {
            water.place({ x: 0, y: 0, ...page }, scale);
            if (water.cost(over) > FRAME_MS) continue;
            next.scale = scale; next.able = true;
            return;
        }
        putEntryWaterAway();
    };
    later(look);
}

/** The welcome is left another way: give the graphics memory back. */
export function putEntryWaterAway(): void {
    making++;
    if (film) return;
    made?.water.dispose();
    made = null;
}

// --- the film -----------------------------------------------------------------

/** What the button is given when the water has reached it. */
export interface Arrived { water: Water; scale: number; from: Box; t: number; gone: number }
interface Home { button: HTMLElement; take: (arrived: Arrived | null) => void }

let film: { home(home: Home | null): void } | null = null;
/** The page after the welcome puts the focus on its button, film or no film. Not
 *  a page opened later: a library that has courses shows no such button. */
const FOCUS_MS = 8000;
let focusUntil = 0;

/** The New course button of an empty library is on the page. While the water is
 *  on its way there it stays unseen, and `take` is called at the end: with the
 *  water, or with null when there was none. False: nothing is on its way. */
export function entryHome(home: Home): { coming: boolean; gone: () => void } {
    if (performance.now() < focusUntil) { focusUntil = 0; home.button.focus({ preventScroll: true }); }
    film?.home(home);
    return { coming: film !== null, gone: () => film?.home(null) };
}

/** Enter still down from the press goes on pressing whatever has the focus, and
 *  that is New course by then: nothing, until the key is let go. */
function keepHeldEnter(): void {
    const over = () => { window.removeEventListener('keydown', held, true); window.removeEventListener('keyup', up, true); };
    const up = (e: KeyboardEvent) => { if (e.key === 'Enter') over(); };
    const held = (e: KeyboardEvent) => {
        if (!e.repeat) over();
        else if (e.key === 'Enter') e.preventDefault();
    };
    window.addEventListener('keydown', held, true);
    window.addEventListener('keyup', up, true);
}

/** Leave the welcome by `button`; `open` shows the Courses page. */
export function enterThroughWater(button: HTMLElement | null, open: () => void): void {
    focusUntil = performance.now() + FOCUS_MS;
    keepHeldEnter();
    const ready = made;
    // Made for a window of another width: the line was set for that one.
    if (film || !button || !ready?.able || ready.page.w !== window.innerWidth || !ready.water.ready() || stillOnly() || document.visibilityState !== 'visible' || openedCourseLink() !== null) {
        putEntryWaterAway();
        open();
        return;
    }
    made = null;
    if (ready.page.h !== window.innerHeight) ready.water.resize(window.innerHeight);
    play(ready.water, ready.scene, ready.scale, button, open);
}

function labelOf(button: HTMLElement): HTMLElement {
    const label = button.cloneNode(true) as HTMLElement;
    label.querySelector('[data-living-water]')?.remove();
    label.removeAttribute('id');
    label.setAttribute('aria-hidden', 'true');
    label.tabIndex = -1;
    return label;
}
/** Only the words and the icon of a button, over the water. */
function lay(label: HTMLElement, box: Box, opacity: number): void {
    label.style.cssText = `position:absolute;margin:0;visibility:visible;pointer-events:none;background:none;border-color:transparent;box-shadow:none;outline:none;transition:none;left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;opacity:${opacity}`;
}

/** The rest of a tap that ended the film: its click belongs to the water, not
 *  to whatever stands at that place on the page under it. */
function keepClick(): void {
    const keep = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
    const lifted = () => { setTimeout(() => window.removeEventListener('click', keep, true), 50); };
    window.addEventListener('click', keep, true);
    for (const last of ['pointerup', 'pointercancel']) window.addEventListener(last, lifted, { capture: true, once: true });
}

function play(water: Water, { TIMES }: Scene, scale: number, button: HTMLElement, open: () => void): void {
    const from = boxOf(button), plain = !rgb(getComputedStyle(button).backgroundColor).seen, width = window.innerWidth;
    let height = window.innerHeight;
    const over = document.createElement('div');
    over.dataset.entryWater = '';
    over.setAttribute('aria-hidden', 'true');
    over.style.cssText = 'position:fixed;inset:0;z-index:2147483000;overflow:hidden;touch-action:none;user-select:none';
    water.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    const pressed = plain ? null : labelOf(button);
    over.append(water.canvas);
    if (pressed) { lay(pressed, from, 1); over.append(pressed); }

    const fill = () => water.place({ x: 0, y: 0, w: width, h: height }, scale);
    water.colours(pageAccent(), pageDark());
    fill();
    (document.activeElement as HTMLElement | null)?.blur?.();   // a phone's keyboard goes

    let home: Home | null = null, label: HTMLElement | null = null;
    let opened = false, answer: boolean | null = null, saidAt = -1, goneAt = -1, landed = Infinity, ended = false;
    // The button can be seen again: a key and a press are the page's.
    let free = false;
    api.getAIStatus().then((s) => { answer = canStartCourse(s); }, () => { answer = false; });
    const began = performance.now();
    const now = () => (performance.now() - began) / 1000;

    const show = () => {
        if (opened) return;
        opened = true;
        open();
    };
    const end = () => {
        if (ended) return;
        ended = true;
        cancelAnimationFrame(frame);
        window.removeEventListener('keydown', key, true);
        window.removeEventListener('resize', resized);
        unlock();
        over.removeEventListener('wheel', still);
        show();
        film = null;
        const t = now(), to = home;
        to?.button.removeEventListener('click', end, true);
        if (to && answer === true && water.ready()) {
            // skipped, or left without a word: the button has its water, at rest
            to.take({ water, scale, from, t, gone: goneAt < 0 || saidAt < 0 ? 60 : t - goneAt });
        } else {
            to?.take(null);
            water.dispose();
        }
        if (to) to.button.style.opacity = '';
        over.remove();
    };
    const key = (e: KeyboardEvent) => {
        // the key that pressed the button, still down; or one half of a shortcut
        if (e.repeat || ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
        if (!free && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); e.stopPropagation(); }
        end();
    };
    const resized = () => {
        if (window.innerWidth !== width) { end(); return; }
        height = window.innerHeight;
        water.resize(height);
        fill();
    };
    const still = (e: Event) => e.preventDefault();
    // The lock screen takes the page: this goes, and opens nothing behind it.
    const unlock = useStore.subscribe((s) => {
        if (!s.authEnabled || s.authenticated) return;
        opened = true; focusUntil = 0;
        film?.home(null);
        end();
    });

    film = {
        home(next) {
            home?.button.removeEventListener('click', end, true);
            home = next;
            label?.remove();
            label = null;
            if (!next) return;
            // the water is leaving without going there: it uncovers a plain button
            if (goneAt >= 0 && saidAt < 0) return;
            next.button.style.opacity = '0';
            // pressed through a screen reader, or once the page can be seen again
            next.button.addEventListener('click', end, true);
        },
    };

    const draw = () => {
        const t = now();
        // ...or motion was switched off since the press
        if (!water.ready() || stillOnly()) { end(); return; }
        if (t >= TIMES.enter + .02) show();
        if (goneAt < 0 && t >= TIMES.enter + TIMES.rise) {
            const read = readsOpenSince(0) === 0, late = t >= TIMES.enter + WAIT_S;
            // a page that stays without the button has courses already
            const whole = read && (home !== null || t >= TIMES.enter + NO_BUTTON_S);
            if (saidAt >= 0) { if (t >= saidAt + TIMES.read) goneAt = t; }
            else if (answer === true && home && read && !late) saidAt = t;
            else if (late || (answer !== null && whole)) { goneAt = t; if (home) home.button.style.opacity = ''; }
        }
        const gone = goneAt < 0 ? -1 : t - goneAt, into = saidAt >= 0 && home ? boxOf(home.button) : null;
        if (gone >= (into ? landed + .9 : TIMES.leave)) { end(); return; }
        if (pressed) pressed.style.opacity = String(1 - ease(0, .11, t));
        if (gone >= 0 && into && home) {
            landed = water.landsAfter();
            if (!label) over.append(label = labelOf(home.button));
            const seen = ease(.03, .27, gone - landed);
            lay(label, into, seen);
            // the page is there again: a press goes to the page
            if (seen >= 1) { free = true; over.style.pointerEvents = 'none'; }
        }
        water.draw({ t, gone, said: saidAt < 0 ? -1 : t - saidAt, from, home: into });
        frame = requestAnimationFrame(draw);
    };
    let frame = 0;
    document.body.append(over);
    window.addEventListener('keydown', key, true);
    window.addEventListener('resize', resized);
    over.addEventListener('wheel', still, { passive: false });
    over.addEventListener('pointerdown', (e) => { e.preventDefault(); end(); keepClick(); });
    draw();
}
