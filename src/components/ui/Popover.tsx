import { useCallback, useLayoutEffect, useRef, useState, useEffect } from 'react';
import type { CSSProperties, ReactNode, RefObject, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { usePortalAccent } from '../../hooks/usePortalAccent';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useBackClose } from '../../hooks/dialogHistory';
import { FOCUS_RING, cx } from './vocabulary';
import { isRtl } from '../../utils/direction';

/**
 * What opens from a button: a MENU (`MenuPopover`) or a small PANEL of
 * controls (`PanelPopover`). It floats, portalled to the body, anchored to the
 * button's own edge and kept on the screen, under a finger as with a mouse.
 *
 * On a phone it was a sheet from the bottom of the screen for a while: a menu
 * tapped open from the top bar then appeared at the far end of the screen from
 * the finger that opened it, and read as something else opening. A phone's own
 * menus (Android's, iOS's pull-down menus) open at their button; so do these,
 * with rows a finger can hit (`MenuItem`'s `touch:min-h-11`).
 *
 * Hand-written menus each get a different part wrong. Hanging a menu from the
 * button's RIGHT edge with `absolute end-0` runs it off a card's left edge
 * wherever the button sits at the left of the card — the answer help after "Not
 * quite", on every phone — and placing a box assumed to be 144px wide is only
 * right at 100% `ui_scale`. So placement is one pure function over
 * MEASURED boxes (`placePopover`), and the menu is one component.
 *
 * Behaviour is the WAI-ARIA menu-button pattern, kept small: the first item
 * takes focus on open, ↑/↓ (wrapping), Home and End move it, Escape closes and
 * hands focus back to the button, Tab closes, a press outside closes. It follows
 * its button while the page scrolls and closes when the button leaves the
 * screen, because a menu floating over the wrong card is worse than none.
 */

export interface Box { left: number; top: number; right: number; bottom: number }

export interface Placement {
    left: number;
    top: number;
    /** Which side of the button it opened on. */
    side: 'below' | 'above';
    /** Set when the room is narrower than the menu: the width it must fit. */
    maxWidth?: number;
    /** Set when the menu hangs from neither edge of its button: it spans the
     *  room from margin to margin, at this width. */
    width?: number;
    /** Set when no room is as tall as the menu: the height it scrolls inside. */
    maxHeight?: number;
}

/** Below this much room on its roomier side, a menu would show two rows and a
 *  scroll bar beside its button: it is laid over the button instead. */
const MIN_SIDE_ROOM = 120;
/** How far inside its bounds a floating menu keeps, by default. */
const MARGIN = 8;

/**
 * Where a menu of `size` goes against a button at `anchor`, inside `bounds`:
 * the part of the screen a menu may use (`popoverBounds()` in the app — the
 * visual viewport less the phone's covered edges). Pure, so the gate can run
 * the cases a browser would. The box it returns, at `maxWidth`/`maxHeight`
 * where those are set, lies `margin` inside `bounds`, whatever it is given.
 *
 *   - horizontally it lines up with the button's START edge (the reading
 *     direction's edge, where the eye already is); if that runs past the right
 *     edge it lines up with the button's END edge instead; and if neither fits
 *     it spans the room from margin to margin (`span`), else it is clamped
 *     inside. Clamped inside at its own width,
 *     it lined up with nothing: on a phone the "Updated" menu from an icon
 *     in the middle of the top bar stopped 40px short of the right edge,
 *     neither under its button nor across the screen. Never off it.
 *   - vertically it opens BELOW the button, and above it only when below does
 *     not fit and above does. When neither holds it (a keyboard took half the
 *     screen), it takes the roomier side and scrolls inside it; when even that
 *     is a sliver, it is laid over the button in the whole of the room.
 */
export function placePopover(
    anchor: Box,
    size: { width: number; height: number },
    bounds: Box,
    { align = 'start', gap = 4, margin = MARGIN, rtl = false, span = false, first = 'below' }: { align?: 'start' | 'end'; gap?: number; margin?: number; rtl?: boolean; span?: boolean; /** The side it takes where both hold it. */ first?: Placement['side'] } = {},
): Placement {
    const minX = bounds.left + margin, maxX = bounds.right - margin;
    const minY = bounds.top + margin, maxY = bounds.bottom - margin;
    const roomX = Math.max(0, maxX - minX);
    const roomY = Math.max(0, maxY - minY);

    const width = Math.min(size.width, roomX);
    // A button at the very edge stands a part of a pixel past the margin.
    const fitsX = (l: number) => l > minX - 1 && l + width < maxX + 1;
    // In right to left the button's start edge is its right one.
    const start = rtl ? anchor.right - width : anchor.left;
    const end = rtl ? anchor.left : anchor.right - width;
    // Only for a caller that applies `width` (MenuPopover, PanelPopover): a
    // list or card that keeps its own width would just move to the left edge.
    const fill = span && !fitsX(start) && !fitsX(end);
    let left = align === 'start'
        ? (fitsX(start) ? start : fitsX(end) ? end : start)
        : (fitsX(end) ? end : fitsX(start) ? start : end);
    left = fill ? minX : Math.max(minX, Math.min(left, maxX - width));

    // The room on each side, counted only inside the bounds: a button under
    // the status bar or the keyboard has none on that side.
    const below = anchor.bottom + gap;
    const roomBelow = Math.max(0, maxY - Math.max(below, minY));
    const roomAbove = Math.max(0, Math.min(anchor.top - gap, maxY) - minY);
    let side: Placement['side'] = 'below';
    let height = Math.min(size.height, roomY);
    let top: number;
    if (height <= roomBelow && !(first === 'above' && height <= roomAbove)) {
        top = below;
    } else if (height <= roomAbove) {
        side = 'above';
        top = anchor.top - gap - height;
    } else {
        side = roomAbove > roomBelow ? 'above' : 'below';
        const room = Math.max(roomAbove, roomBelow);
        if (room >= MIN_SIDE_ROOM) height = room;
        top = side === 'below' ? below : anchor.top - gap - height;
    }
    top = Math.max(minY, Math.min(top, maxY - height));

    return {
        left, top, side,
        ...(size.width > roomX ? { maxWidth: roomX } : {}),
        ...(fill ? { width: roomX } : {}),
        ...(height < size.height ? { maxHeight: height } : {}),
    };
}

const STEP = 24;
/** How much of what a learner reads or presses lies under `box`: points of a grid that meet words, a picture or a control. `own` is not counted. */
function covers(box: Box, own: (Element | null)[]): number {
    let n = 0;
    for (let x = box.left + STEP / 2; x < box.right; x += STEP) for (let y = box.top + STEP / 2; y < box.bottom; y += STEP) {
        const el = document.elementsFromPoint?.(x, y).find(e => !own.some(o => o?.contains(e)));
        if (el && (el.matches('button, a, input, select, textarea, img, svg, svg *, canvas') || [...el.childNodes].some(c => c.nodeType === 3 && c.textContent?.trim()))) n++;
    }
    return n;
}

/** Room for the phone's own Copy / Select all menu and its gap, by a selection. */
export const TOUCH_MENU_ROOM = 64;
/** Room for the drag handles that hang under a selection's last line. */
export const TOUCH_HANDLE_ROOM = 32;
/** The foot of the page Chrome on Android may cover with its "Touch to Search" bar. */
export const TOUCH_BOTTOM_KEEP = 88;

/**
 * Where a page's own offer goes beside a selection made with a finger.
 *
 * Three things the page cannot reach sit around such a selection: the phone's
 * Copy / Select all menu (above the selection when it fits there, else below
 * it, on Android and iOS alike), the drag handles under its last line, and on
 * Android, when the learner has Touch to Search on, Chrome's search bar laid
 * over the foot of the page. A bar pinned to the bottom of the screen sat
 * under that search bar, so on such a phone nothing of the app showed at all.
 *
 * So the offer goes under the selection, past its handles (and past the
 * system menu when that went below too); when that would land in the foot
 * `bottomKeep` keeps clear, above the selection, past the system menu; when
 * neither fits (a selection taller than the screen, or one that starts in the
 * foot itself) just above the foot, over the selected text. Centred on the
 * line it stands by, inside the bounds.
 * Pure, so the gate runs the cases a phone would.
 */
export function placeTouchOffer(
    first: Box,
    last: Box,
    size: { width: number; height: number },
    bounds: Box,
    { bottomKeep = TOUCH_BOTTOM_KEEP, margin = MARGIN }: { bottomKeep?: number; margin?: number } = {},
): { left: number; top: number; side: 'below' | 'above' | 'over' } {
    const minY = bounds.top + margin;
    const maxY = bounds.bottom - Math.max(margin, bottomKeep);
    // The system menu takes the room above the selection when there is enough.
    const menuAbove = first.top - bounds.top >= TOUCH_MENU_ROOM;
    const below = last.bottom + TOUCH_HANDLE_ROOM + (menuAbove ? 0 : TOUCH_MENU_ROOM);
    const above = first.top - (menuAbove ? TOUCH_MENU_ROOM : margin) - size.height;
    let top: number, line: Box, side: 'below' | 'above' | 'over';
    if (below + size.height <= maxY) { top = below; line = last; side = 'below'; }
    // A selection whose first line is itself in the foot: above it is still the foot.
    else if (above >= minY && above + size.height <= maxY) { top = above; line = first; side = 'above'; }
    else { top = Math.max(minY, maxY - size.height); line = last; side = 'over'; }
    const width = Math.min(size.width, Math.max(0, bounds.right - bounds.left - 2 * margin));
    const centre = (line.left + line.right) / 2;
    const left = Math.max(bounds.left + margin, Math.min(centre - width / 2, bounds.right - margin - width));
    return { left, top, side };
}

/**
 * The part of the screen a floating menu may use, in the coordinates of a
 * `position: fixed` box: the VISUAL viewport (what is on the glass after
 * pinch zoom, and above an on-screen keyboard, which shrinks it and leaves the
 * layout viewport alone), less the phone's covered edges — the status bar, the
 * home indicator, the corners held sideways. Those are `--safe-*` in
 * `index.css`, read here from computed style rather than `env()`, which script
 * cannot read; 0px on a screen without them.
 */
export function popoverBounds(): Box {
    const vv = window.visualViewport;
    const x = vv?.offsetLeft ?? 0, y = vv?.offsetTop ?? 0;
    const w = vv?.width ?? window.innerWidth, h = vv?.height ?? window.innerHeight;
    const css = getComputedStyle(document.documentElement);
    const inset = (side: string) => parseFloat(css.getPropertyValue(`--safe-${side}`)) || 0;
    return {
        left: x + inset('left'),
        top: y + inset('top'),
        right: x + w - inset('right'),
        bottom: y + h - inset('bottom'),
    };
}

/** What a touch offer keeps clear at the foot of the screen: Chrome's search
 *  bar, or the task dock when that stands taller. The dock publishes its height
 *  (`--task-dock-h`, set on the root while it shows) and floats 0.75rem off
 *  the bottom edge (`safe-bottom-3`); the safe area is already out of the bounds.
 *  On a phone it stands on the bottom bar (`--phone-nav-h`, which counts the
 *  safe area as its own padding) and on the task bar above that, which is part
 *  of the page there (`--phone-task-h`). */
export function touchBottomKeep(): number {
    const root = document.documentElement;
    const px = (name: string) => parseFloat(root.style.getPropertyValue(name)) || 0;
    const dock = px('--task-dock-h');
    const bar = px('--phone-nav-h') + px('--phone-task-h');
    if (dock <= 0 && bar <= 0) return TOUCH_BOTTOM_KEEP;
    const css = getComputedStyle(root);
    const rem = parseFloat(css.fontSize) || 16;
    const floor = Math.max(0, bar - (parseFloat(css.getPropertyValue('--safe-bottom')) || 0));
    return Math.max(TOUCH_BOTTOM_KEEP, floor + (dock > 0 ? dock + 0.75 * rem : 0) + MARGIN);
}

/** Calls `fn` when the visual viewport moves or resizes (a keyboard opens, a
 *  pinch zooms); the window's own events miss both. Returns the unsubscribe. */
export function followVisualViewport(fn: () => void): () => void {
    const vv = window.visualViewport;
    if (!vv) return () => { };
    vv.addEventListener('resize', fn);
    vv.addEventListener('scroll', fn);
    return () => { vv.removeEventListener('resize', fn); vv.removeEventListener('scroll', fn); };
}

/** Is the box (at `r`) wholly out of sight: off the screen, or past the edge
 *  of an element that scrolls or clips it (a dialog's body, a category's list
 *  of rows)? A menu still floating from it would act on something not shown. */
export function scrolledAway(box: HTMLElement, r: DOMRect): boolean {
    if (r.bottom < 0 || r.top > window.innerHeight) return true;
    for (let p = box.parentElement; p && p !== document.body; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (/auto|scroll|hidden|clip/.test(`${s.overflowX} ${s.overflowY}`)) {
            const b = p.getBoundingClientRect();
            if (r.bottom <= b.top || r.top >= b.bottom) return true;
        }
        // A layer over the screen is not cut by the boxes it is written in: a drill opened from a topic's text.
        if (s.position === 'fixed') return false;
    }
    return false;
}

/** How long a finger's dismissing tap may take to arrive as a click. */
const TAP_CLICK_MS = 700;

/**
 * The rest of a press that closed a floating surface from outside it.
 *
 * Under a finger the tap is spent on closing, as a native picker spends it:
 * the click it would become is eaten, so a tap beside an open menu does not
 * also press the button it landed on. A mouse press goes on to its target, as
 * it does beside a desktop menu. Only `touch` and `pen` count as a finger.
 *
 * `back` is the button the surface opened from. When focus was inside the
 * surface, it goes back there once the press is over, unless the press put it
 * somewhere itself (a field it landed on): the surface left the page with
 * focus in it, which drops focus to the page's start.
 */
export function endOutsidePress(e: PointerEvent, back?: HTMLElement | null) {
    const restore = back
        ? () => {
            const at = document.activeElement;
            if ((!at || at === document.body) && back.isConnected) back.focus({ preventScroll: true });
        }
        : () => { };
    if (e.pointerType !== 'touch' && e.pointerType !== 'pen') {
        // pointerdown and its mousedown come from one input event: by the next
        // task the mousedown has moved focus wherever it was going.
        setTimeout(restore, 0);
        return;
    }
    let timer = 0;
    const done = () => {
        window.clearTimeout(timer);
        document.removeEventListener('click', eat, true);
        document.removeEventListener('pointercancel', done, true);
        restore();
    };
    const eat = (c: MouseEvent) => { c.preventDefault(); c.stopPropagation(); done(); };
    document.addEventListener('click', eat, true);
    // A tap that turned into a scroll sends no click.
    document.addEventListener('pointercancel', done, true);
    timer = window.setTimeout(done, TAP_CLICK_MS);
}

/**
 * A floating surface's place beside its button, kept up to date while `active`:
 * measured before paint, again as the page scrolls or the window or the visual
 * viewport changes, closed when the button leaves the screen or a press lands
 * outside both. The height is measured at its full content, not at the
 * `maxHeight` a cramped moment gave it, so it grows back when room returns.
 */
function useFloatingPlace({ active, anchorRef, surfaceRef, align, gap, clear, anchorAt, onClose }: {
    active: boolean;
    anchorRef: RefObject<HTMLElement | null>;
    surfaceRef: RefObject<HTMLElement | null>;
    align: 'start' | 'end';
    gap?: number;
    /** Opens above where that covers less than half as much, and stays on its side. */
    clear?: boolean;
    /** Where a button that moves by itself stands: placed anew when it changes. */
    anchorAt?: unknown;
    onClose: () => void;
}): Placement | null {
    const [place, setPlace] = useState<Placement | null>(null);
    const first = useRef<Placement['side'] | undefined>(undefined);
    // Read through a ref: a caller's inline `() => setOpen(false)` is a new
    // function every render, and an effect keyed on it re-ran on each one —
    // pulling focus back to the first row under the reader's arrow keys.
    const closeRef = useRef(onClose);
    closeRef.current = onClose;

    const measure = useCallback(() => {
        const btn = anchorRef.current, el = surfaceRef.current;
        if (!btn || !el) return;
        const r = btn.getBoundingClientRect();
        // The button has left the screen, or the list that scrolls it (the feed
        // scrolled it away): a menu still floating there would belong to
        // nothing on screen.
        if (scrolledAway(btn, r)) { closeRef.current(); return; }
        const bounds = popoverBounds();
        const borders = el.offsetHeight - el.clientHeight;
        // The surface's own width, not the cap the last placement put on it: a
        // capped box measured as capped would lose its cap on the next scroll,
        // grow back past the edge and be capped again, on every scroll event.
        const { maxWidth, minWidth, width: spanned } = el.style;
        el.style.maxWidth = 'none';
        el.style.minWidth = '';
        el.style.width = '';
        const width = el.offsetWidth;
        // Its height at the width it will HAVE: capped, its text wraps and it
        // grows taller than it measured uncapped.
        const roomX = Math.max(0, bounds.right - bounds.left - 2 * MARGIN);
        if (width > roomX) { el.style.maxWidth = `${roomX}px`; el.style.minWidth = '0'; }
        const height = el.scrollHeight + borders;
        el.style.maxWidth = maxWidth;
        el.style.minWidth = minWidth;
        el.style.width = spanned;
        const at = (side?: Placement['side']) => placePopover(r, { width, height }, bounds, { align, gap, rtl: isRtl(btn), span: true, first: side });
        if (clear && !first.current) {
            const [below, above] = (['below', 'above'] as const).map(side => {
                const p = at(side), w = p.width ?? Math.min(width, p.maxWidth ?? width);
                return covers({ left: p.left, top: p.top, right: p.left + w, bottom: p.top + (p.maxHeight ?? height) }, [el, btn]);
            });
            first.current = above < below / 2 ? 'above' : 'below';
        }
        setPlace(at(first.current));
    }, [anchorRef, surfaceRef, align, gap, clear]);

    // Measured before paint, so the surface never flashes at 0,0; it is
    // rendered hidden until then.
    useLayoutEffect(() => {
        if (!active) { first.current = undefined; setPlace(null); return; }
        measure();
    }, [active, measure, anchorAt]);

    useEffect(() => {
        if (!active) return;
        const onDown = (e: PointerEvent) => {
            const t = e.target as Node;
            if (surfaceRef.current?.contains(t) || anchorRef.current?.contains(t)) return;
            const held = !!surfaceRef.current?.contains(document.activeElement);
            closeRef.current();
            endOutsidePress(e, held ? anchorRef.current : null);
        };
        // Scrolling the surface's own rows moves nothing it is placed by.
        const onScroll = (e: Event) => {
            if (surfaceRef.current?.contains(e.target as Node)) return;
            measure();
        };
        document.addEventListener('pointerdown', onDown, true);
        window.addEventListener('scroll', onScroll, true);
        window.addEventListener('resize', measure);
        const unfollow = followVisualViewport(measure);
        // What it holds, not itself: at its greatest height it grows no more.
        const held = surfaceRef.current?.firstElementChild;
        const grows = typeof ResizeObserver === 'undefined' || !held ? null : new ResizeObserver(measure);
        if (held) grows?.observe(held);
        return () => {
            grows?.disconnect();
            document.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('scroll', onScroll, true);
            window.removeEventListener('resize', measure);
            unfollow();
        };
    }, [active, measure, anchorRef, surfaceRef]);

    return active ? place : null;
}

/** A portalled surface is not inside the component that rendered it on screen,
 *  but React still passes its events up to it: a press on a menu opened from a
 *  card would also be a press on the card. They stop at the surface. Keys do
 *  not: stopping one stops the real event before the document, where a
 *  dialog's `useDialogFocus` hears Escape and Tab. */
const stop = (e: SyntheticEvent) => e.stopPropagation();
const KEEP_EVENTS = { onClick: stop, onPointerDown: stop };

/** When a floating surface closes and focus fell to nothing (the chosen row
 *  unmounted with it; Safari never focused the clicked button), the button it
 *  opened from gets focus back. A surface that moved focus on (a dialog a row
 *  opened) keeps it. */
function useFocusBackOnClose(active: boolean, anchorRef: RefObject<HTMLElement | null>) {
    useEffect(() => {
        if (!active) return;
        return () => {
            const now = document.activeElement;
            if ((!now || now === document.body) && anchorRef.current?.isConnected) {
                anchorRef.current.focus({ preventScroll: true });
            }
        };
    }, [active, anchorRef]);
}

/** Focus the n-th item of a menu, wrapping at both ends. */
function focusItem(menu: HTMLElement | null, which: 'first' | 'last' | 'next' | 'prev') {
    if (!menu) return;
    const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const i = which === 'first' ? 0
        : which === 'last' ? items.length - 1
            : which === 'next' ? (at + 1) % items.length
                : (at - 1 + items.length) % items.length;
    items[i].focus();
}

/** The keys that open a closed menu from its button (Enter/Space are the
 *  button's own click). Spread onto the trigger's `onKeyDown`. */
export function menuTriggerKeys(open: () => void) {
    return (e: ReactKeyboardEvent) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(); }
    };
}

export function MenuPopover({ open, onClose, anchorRef, label, align = 'start', children }: {
    open: boolean;
    onClose: () => void;
    /** The button the menu belongs to: where it is placed, and where focus goes back. */
    anchorRef: RefObject<HTMLElement | null>;
    /** The menu's name, for a screen reader. */
    label: string;
    align?: 'start' | 'end';
    children: ReactNode;
}) {
    const menuRef = useRef<HTMLDivElement>(null);
    const place = useFloatingPlace({ active: open, anchorRef, surfaceRef: menuRef, align, onClose });
    const { anchor: accentAnchor, accent } = usePortalAccent(open);
    const closeRef = useRef(onClose);
    closeRef.current = onClose;

    // The first row takes focus once the menu is PLACED, not when it mounts:
    // until then it is `visibility: hidden`, and a hidden element refuses focus
    // — measured in Edge, focus stayed on the button, so the arrows and Escape
    // (which listened on the menu) did nothing at all.
    const placed = place != null;
    useEffect(() => {
        if (open && placed) focusItem(menuRef.current, 'first');
    }, [open, placed]);
    useFocusBackOnClose(open, anchorRef);
    useBackClose(open, () => { closeRef.current(); anchorRef.current?.focus(); });

    useEffect(() => {
        if (!open) return;
        // On the DOCUMENT, in the capture phase, while the menu is open: the
        // keys belong to the menu wherever focus is — on a row, or still on the
        // button a mouse pressed — and claiming them first means nothing
        // listening on the window (a page's own Escape, the drawer's, the
        // sheet's) also acts on the press that only meant "close this menu".
        const onKey = (e: KeyboardEvent) => {
            const menu = menuRef.current;
            const inMenu = !!menu && menu.contains(document.activeElement);
            const onButton = document.activeElement === anchorRef.current;
            if (!inMenu && !onButton && e.key !== 'Escape') return;
            const acts: Record<string, () => void> = {
                ArrowDown: () => focusItem(menu, inMenu ? 'next' : 'first'),
                ArrowUp: () => focusItem(menu, inMenu ? 'prev' : 'last'),
                Home: () => focusItem(menu, 'first'),
                End: () => focusItem(menu, 'last'),
                Escape: () => { closeRef.current(); anchorRef.current?.focus(); },
                Tab: () => { closeRef.current(); anchorRef.current?.focus(); },
            };
            const act = acts[e.key];
            if (!act) return;
            // Tab from the button itself just closes and lets focus move on.
            if (e.key === 'Tab' && !inMenu) { closeRef.current(); return; }
            e.preventDefault();
            e.stopPropagation();
            act();
        };
        document.addEventListener('keydown', onKey, true);
        return () => document.removeEventListener('keydown', onKey, true);
    }, [open, anchorRef]);

    return (
        <>
            <span ref={accentAnchor} className="hidden" aria-hidden="true" />
            {open && createPortal(
                <div
                    ref={menuRef}
                    role="menu"
                    aria-label={label}
                    {...KEEP_EVENTS}
                    style={{
                        ...accent,
                        left: place?.left ?? 0,
                        top: place?.top ?? 0,
                        maxWidth: place?.maxWidth,
                        // Hanging from neither edge of its button, it spans the room.
                        width: place?.width,
                        // A capped menu drops its 13rem floor: in CSS a
                        // min-width beats a max-width, and the box would run
                        // past the edge it was placed against.
                        minWidth: place?.maxWidth != null || place?.width != null ? 0 : undefined,
                        maxHeight: place?.maxHeight,
                        visibility: place ? 'visible' : 'hidden',
                    }}
                    // Up the surface ladder from the card it opens over, like
                    // every other floating panel here; `p-1` so a highlighted
                    // row is inset from the panel's rounded edge rather than
                    // flush against it.
                    className={cx('fixed min-w-[13rem] w-max overflow-y-auto overscroll-contain', FLOAT_LAYER, MENU_PANEL)}
                >
                    {children}
                </div>,
                document.body,
            )}
        </>
    );
}

/**
 * A small panel of controls that opens from a button (the course's icon and
 * colour, the export options): a non-menu `MenuPopover`. A dialog for focus —
 * Tab stays inside, Escape closes, focus goes back to the button — floating
 * beside the button, under a finger as with a mouse.
 */
export function PanelPopover({ id, open, onClose, anchorRef, label, describedBy, align = 'start', clear, anchorAt, layer, width, className, initialFocus, children }: {
    /** For what names the open panel from outside (`aria-owns`). */
    id?: string;
    open: boolean;
    onClose: () => void;
    anchorRef: RefObject<HTMLElement | null>;
    /** The panel's name, for a screen reader. */
    label: string;
    /** The id of the text inside that says what the panel is: read with its
     *  name as focus enters, so a panel of plain text is heard, not silent. */
    describedBy?: string;
    align?: 'start' | 'end';
    /** Opens above its button where that covers less than half as much of the page: for a button that floats over it. */
    clear?: boolean;
    /** Where a button that moves by itself stands: the panel goes along. */
    anchorAt?: unknown;
    /** In place of `FLOAT_LAYER`, for the panel of a button that stands above it. */
    layer?: string;
    /** The panel's width class (`w-72`); capped to the screen when narrower. */
    width: string;
    /** The content's own layout (`space-y-4`). */
    className?: string;
    /** A selector inside the panel for where focus starts (the chosen swatch). */
    initialFocus?: string;
    children: ReactNode;
}) {
    const panelRef = useRef<HTMLDivElement>(null);
    const startRef = useRef<HTMLElement | null>(null);
    const place = useFloatingPlace({ active: open, anchorRef, surfaceRef: panelRef, align, gap: 4, clear, anchorAt, onClose });
    const { anchor: accentAnchor, accent } = usePortalAccent(open);
    const closeRef = useRef(onClose);
    closeRef.current = onClose;

    // Layout effects run before any passive one, so this is set before
    // `useDialogFocus` reads it.
    useLayoutEffect(() => {
        startRef.current = open && initialFocus ? panelRef.current?.querySelector<HTMLElement>(initialFocus) ?? null : null;
    }, [open, initialFocus]);
    useDialogFocus(open, panelRef, {
        onEscape: e => { e.preventDefault(); closeRef.current(); },
        initialFocus: startRef,
    });
    // Declared after `useDialogFocus`, so its own hand-back runs first.
    useFocusBackOnClose(open, anchorRef);

    return (
        <>
            <span ref={accentAnchor} className="hidden" aria-hidden="true" />
            {open && createPortal(
                <div
                    ref={panelRef}
                    id={id}
                    role="dialog"
                    // The keys are the panel's while it is open (`useFlashcardKeys` stands down).
                    data-panel-popover=""
                    aria-label={label}
                    aria-describedby={describedBy}
                    // Where focus lands when nothing inside asks for it.
                    tabIndex={-1}
                    {...KEEP_EVENTS}
                    style={{
                        ...accent,
                        left: place?.left ?? 0,
                        top: place?.top ?? 0,
                        maxWidth: place?.maxWidth,
                        width: place?.width,
                        maxHeight: place?.maxHeight,
                        // Not `visibility`: hidden refuses focus, and the
                        // dialog takes it as it mounts, before it is placed.
                        opacity: place ? 1 : 0,
                    }}
                    className={cx('fixed overflow-y-auto overscroll-contain p-3 outline-none', layer ?? FLOAT_LAYER, width, MENU_SURFACE)}
                >
                    <div className={className}>{children}</div>
                </div>,
                document.body,
            )}
        </>
    );
}

/** One row of a menu: an icon and a label, padded, with the app's focus ring.
 *  A link when it has `href` (opens in a new tab), else a button.
 *
 *  Every menu in the app draws its rows with this, inside a `MenuPopover` (the
 *  project card's and `DropdownMenu`'s included), whose arrow keys, Home/End and
 *  first-row focus find a row by its `menuitem` role. Leave `roving` on there:
 *  `roving={false}` is only for a row outside a `MenuPopover`, where it stays a
 *  plain button with its own Tab stop and no menu role (a `menuitem` promises
 *  the arrow keys that only a `MenuPopover` provides). */
export function MenuItem({ icon, children, href, onSelect, tone = 'default', roving = true, current = false, disabled = false }: {
    icon?: ReactNode;
    children: ReactNode;
    href?: string;
    onSelect?: (e: ReactMouseEvent) => void;
    /** `danger` for a row that deletes: red, like the `danger` button. */
    tone?: 'default' | 'danger';
    roving?: boolean;
    /** The page you are on, in a menu of places: accent text and a tick at the end. */
    current?: boolean;
    /** It cannot be done now, and the page says why. The arrow keys still reach it: a screen reader says it, and that it is greyed. */
    disabled?: boolean;
}) {
    const cls = cx(
        'flex w-full items-center gap-2.5 min-h-10 touch:min-h-11 px-3 py-2 rounded-lg text-start text-sm',
        disabled ? 'text-faint cursor-default' : tone === 'danger'
            ? 'text-danger can-hover:hover:bg-danger-soft focus-visible:bg-danger-soft'
            : cx(current ? 'text-accent-fg font-medium' : 'text-normal',
                'can-hover:hover:bg-highlight focus-visible:bg-highlight'),
        'transition-colors',
        FOCUS_RING,
    );
    const body = (
        <>
            {/* `text-secondary`, not `text-muted`: a menu is `bg-popover`,
                a step lighter than a card in dark, where muted is too faint. */}
            {icon && <span className={cx('shrink-0', disabled ? '[&>svg]:text-inherit' : tone === 'danger' ? '' : 'text-secondary')} aria-hidden="true">{icon}</span>}
            <span className="min-w-0 truncate">{children}</span>
            {current && <Check className="w-4 h-4 shrink-0 ms-auto" aria-hidden="true" />}
        </>
    );
    const tabIndex = roving ? -1 : undefined;
    const role = roving ? 'menuitem' : undefined;
    const ariaCurrent = current ? 'page' as const : undefined;
    return href
        ? <a role={role} tabIndex={tabIndex} aria-current={ariaCurrent} href={href} target="_blank" rel="noopener noreferrer" onClick={onSelect} className={cls}>{body}</a>
        : <button role={role} tabIndex={tabIndex} aria-current={ariaCurrent} aria-disabled={disabled || undefined} type="button" onClick={disabled ? undefined : onSelect} className={cls}>{body}</button>;
}

/** The panel of a menu: `MenuPopover` draws it, and anything hand-placed that
 *  must look like one takes the same material and inset, so a menu is one shape
 *  wherever it opens. `MENU_SURFACE` is the material alone, for a panel that scrolls
 *  INSIDE its frame (`Select`'s list). */
export const MENU_SURFACE = 'rounded-xl border border-popover bg-popover shadow-lg';
export const MENU_PANEL = `p-1 ${MENU_SURFACE}`;

/** The stacking layer of everything that floats from a button: `MenuPopover`,
 *  `PanelPopover`, `Select`'s list, the model picker. Above every dialog and
 *  sheet that can hold one of them (the mastery check `z-[55]`, the `z-[60]`
 *  dialogs, `ConfirmDialog` `z-[100]`): one opened inside them would otherwise open
 *  underneath, out of reach. Higher sit only the search (`z-[112]`), which
 *  holds none, the running talk's control and its panel (`TalkFloat`), and the
 *  desktop quit screen, as the last thing the page shows. */
export const FLOAT_LAYER = 'z-[110]';

/**
 * A surface that floats from a piece of SELECTED TEXT rather than a button
 * (Explain on a selection of course text). With a pointer it sits under the
 * selection's last line, placed by `placePopover` inside `popoverBounds()` and
 * following the page's scroll, the visual viewport and its own growth (an
 * answer that typesets late). Under a finger the OFFER (`role` toolbar) is
 * placed by `placeTouchOffer`, clear of the phone's own menu, the selection's
 * handles and Chrome's search bar at the foot of the page, and follows the
 * selection as the page scrolls; the opened panel (`role` dialog) is a bar
 * along the bottom of the screen, above the dock and the soft keyboard. Focus,
 * keys and closing stay with the caller: the offer must not take focus from
 * the selection it was made for.
 */
export function SelectionSurface({ open, rangeRef, surfaceRef, touch, framed, label, role, className, onPointerDown, onMouseDown, children }: {
    open: boolean;
    /** The selection it floats from, cloned when it was made. */
    rangeRef: RefObject<Range | null>;
    surfaceRef: RefObject<HTMLDivElement | null>;
    touch: boolean;
    /** The menu surface's border; off for a lone control carrying its own edge and shadow. */
    framed: boolean;
    label: string;
    role: 'toolbar' | 'dialog';
    /** Width and the like. */
    className?: string;
    onPointerDown?: (e: ReactPointerEvent) => void;
    onMouseDown?: (e: ReactMouseEvent) => void;
    children: ReactNode;
}) {
    const [place, setPlace] = useState<{ left: number; top: number; maxHeight?: number; away: boolean } | null>(null);
    const { anchor: accentAnchor, accent: mountAccent } = usePortalAccent(open);
    // The accent of the selected text itself: mounted once in the layout, the
    // surface would otherwise wear the app's accent beside a feed card dressed
    // in its course's colour. Read every render (the selection moves between
    // cards); a string, so an unchanged colour sets no state.
    const [textAccent, setTextAccent] = useState('');
    useLayoutEffect(() => {
        if (!open) return;
        const at = rangeRef.current?.startContainer;
        const el = at ? (at.nodeType === 1 ? at as Element : at.parentElement) : null;
        const cs = el?.isConnected ? getComputedStyle(el) : null;
        setTextAccent(cs ? `${cs.getPropertyValue('--accent-rgb').trim()}|${cs.getPropertyValue('--accent-fg-rgb').trim()}` : '');
    });
    const [textRgb = '', textFg = ''] = textAccent.split('|');
    const accent = textRgb || textFg ? ({ '--accent-rgb': textRgb, '--accent-fg-rgb': textFg } as CSSProperties) : mountAccent;
    // Under a finger an opened panel is a sheet along the bottom; the offer
    // stands by the selection, as it does under a pointer.
    const sheet = touch && role === 'dialog';
    const measure = useCallback(() => {
        const box = surfaceRef.current, range = rangeRef.current;
        if (sheet || !box || !range) return;
        // The selected text left the page (its card was dealt away, the topic
        // changed): the range has collapsed onto where it was cut out, whose
        // rectangle reads as the screen's corner. An offer goes with it; an
        // opened panel stays where it stood.
        if (range.collapsed) {
            setPlace(was => (was && !was.away ? { ...was, away: true } : was));
            return;
        }
        const rects = range.getClientRects();
        const r = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
        const first = rects.length ? rects[0] : r;
        const bounds = popoverBounds();
        const edges = (b: DOMRect) => ({ left: b.left, top: b.top, right: b.right, bottom: b.bottom });
        // The full height, not the capped one: a cap measured as the size
        // would never let the panel grow back.
        const size = { width: box.offsetWidth, height: box.scrollHeight };
        const p: { left: number; top: number; maxHeight?: number } = touch
            ? placeTouchOffer(edges(first), edges(r), size, bounds, { bottomKeep: touchBottomKeep() })
            : placePopover(edges(r), size, bounds, { gap: 8, rtl: isRtl(box) });
        // Scrolled out of sight, the selection takes its offer with it rather
        // than leaving it pinned to the screen's edge over other text: off the
        // screen, or past the edge of a box that scrolls it (a topic's notes
        // scroll inside their own frame).
        const at = range.startContainer;
        const home = at.nodeType === 1 ? at as HTMLElement : at.parentElement;
        const away = r.bottom < bounds.top || first.top > bounds.bottom
            || (!!home && scrolledAway(home, { top: first.top, bottom: r.bottom } as DOMRect));
        setPlace(was => (was && was.left === p.left && was.top === p.top && was.maxHeight === p.maxHeight && was.away === away
            ? was : { left: p.left, top: p.top, maxHeight: p.maxHeight, away }));
    }, [rangeRef, surfaceRef, touch, sheet]);
    // Under a finger: how far the soft keyboard covers the bottom of the
    // layout viewport (where the layout does not shrink for it), so the bar
    // and its card field sit above the keyboard, not behind it. Under 80 px it
    // is a browser toolbar sliding, not a keyboard: the bar keeps its usual
    // place over the dock and the safe area.
    const [lift, setLift] = useState(0);
    useEffect(() => {
        if (!open || !touch) return;
        const follow = () => {
            const vv = window.visualViewport;
            const covered = vv ? Math.round(window.innerHeight - vv.height - vv.offsetTop) : 0;
            setLift(covered >= 80 ? covered : 0);
        };
        follow();
        const unfollow = followVisualViewport(follow);
        return () => { unfollow(); setLift(0); };
    }, [open, touch]);
    // Every render: what it holds changes its size (offer, answer, card line).
    useLayoutEffect(() => { if (open) measure(); });
    useEffect(() => {
        if (!open || sheet) return;
        window.addEventListener('scroll', measure, true);
        window.addEventListener('resize', measure);
        const unfollow = followVisualViewport(measure);
        const grows = typeof ResizeObserver === 'undefined' || !surfaceRef.current ? null : new ResizeObserver(() => measure());
        if (grows && surfaceRef.current) grows.observe(surfaceRef.current);
        return () => {
            window.removeEventListener('scroll', measure, true);
            window.removeEventListener('resize', measure);
            unfollow();
            grows?.disconnect();
        };
    }, [open, sheet, measure, surfaceRef]);
    if (!open) return <span ref={accentAnchor} className="hidden" aria-hidden="true" />;
    const style = sheet
        ?{ ...accent, bottom: lift > 0 ? `calc(0.75rem + ${lift}px)` : 'calc(0.75rem + var(--task-dock-h, 0px) + max(var(--safe-bottom), var(--phone-nav-h, 0px) + var(--phone-task-h, 0px)))' }
        : {
            ...accent,
            left: place?.left ?? -9999,
            top: place?.top ?? -9999,
            ...(place?.maxHeight != null ? { maxHeight: place.maxHeight, overflowY: 'auto' as const } : {}),
            ...(place?.away && role === 'toolbar' ? { visibility: 'hidden' as const } : {}),
        };
    return <>
        <span ref={accentAnchor} className="hidden" aria-hidden="true" />
        {createPortal(
        <div
            ref={surfaceRef}
            role={role}
            aria-label={label}
            tabIndex={-1}
            data-selection-explain=""
            className={cx(
                sheet ? 'fixed inset-x-3 mx-auto max-w-md' : 'fixed max-w-[min(24rem,calc(100vw-1rem))]',
                FLOAT_LAYER,
                framed ? MENU_SURFACE : 'rounded-lg',
                'outline-none',
                className,
            )}
            style={style}
            // Not controls: they keep the page's selection while a button
            // here is pressed, like `KEEP_EVENTS` (the panel's role is above).
            {...{ onPointerDown, onMouseDown }}
        >
            {children}
        </div>,
        document.body,
        )}
    </>;
}
