// Where the talk's control stands: anywhere the learner puts it, kept as a
// share of the free room, so a turned phone, a smaller window or an on-screen
// keyboard moves it along and never off the screen.
import type { Box } from '../ui/Popover';

/** 0 to 1 across the room, from the start edge and from the top. */
export interface Spot { x: number; y: number }

/** At the end edge a little above the middle: dialogs keep their buttons in their corners and at their foot. */
export const HOME: Spot = { x: 1, y: 0.42 };
/** The control and its line go under an open menu, list, model picker or panel (`FLOAT_LAYER`), but for the control's own: they would lie
 *  on a row, and moving them away would close it. */
export const UNDER_LISTS = '[body:has([role=menu],[data-select-list],[data-model-list],[data-panel-popover]:not(#talk-float-panel))_&]:z-[109]';
const GAP = 8;

const share = (at: number, room: number, else_: number) => (room > 0 ? Math.max(0, Math.min(1, at / room)) : else_);

/** The top left corner of a control of `size` at `spot`, wholly inside `bounds`. */
export function placeAt(spot: Spot, size: number, bounds: Box, rtl: boolean): { left: number; top: number } {
    const w = Math.max(0, bounds.right - bounds.left - size - 2 * GAP), h = Math.max(0, bounds.bottom - bounds.top - size - 2 * GAP);
    return { left: bounds.left + GAP + w * (rtl ? 1 - spot.x : spot.x), top: bounds.top + GAP + h * spot.y };
}

/** The spot of a control dragged to `left`, `top`, or the nearest one on the screen. `was` stands where there is no room to choose. */
export function spotAt(left: number, top: number, size: number, bounds: Box, rtl: boolean, was: Spot): Spot {
    const x = share(left - bounds.left - GAP, bounds.right - bounds.left - size - 2 * GAP, rtl ? 1 - was.x : was.x);
    return { x: rtl ? 1 - x : x, y: share(top - bounds.top - GAP, bounds.bottom - bounds.top - size - 2 * GAP, was.y) };
}

const KEY = 'terramentor-talk-place';
/** Where it was put, for a browser that keeps nothing. */
let put: Spot | null = null;
export function savedSpot(): Spot {
    try {
        const s: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
        const { x, y } = (s ?? {}) as Partial<Spot>;
        if ([x, y].every(n => typeof n === 'number' && n >= 0 && n <= 1)) return { x: x!, y: y! };
    } catch { /* unreadable: where it began */ }
    return put ?? HOME;
}
export const saveSpot = (s: Spot) => { put = s; try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode: this page only */ } };
