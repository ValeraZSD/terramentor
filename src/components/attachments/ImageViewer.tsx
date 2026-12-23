import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Download, Tag, X, ZoomIn, ZoomOut } from 'lucide-react';
import { api } from '../../api';
import type { ChatAttachment } from '../../types';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { usePortalAccent } from '../../hooks/usePortalAccent';
import { useStudyClock } from '../../hooks/useStudyClock';
import { useTapGuard } from '../../hooks/useTapGuard';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { motionReduced } from '../../utils/accessibility';
import { inlineArrow, isRtl } from '../../utils/direction';
import { Button, IconButton, IconLink } from '../ui/Button';
import { cx } from '../ui/vocabulary';
import OwnLine from '../ui/OwnLine';
import MarkedImage, { type CoverView, type ImageMark } from './MarkedImage';
import type { PhotoMark } from '../../utils/photoMarks';
import { albumIndex, albumOffset, nearestToCentre, swipeStep, WHEEL_STEP_PX } from './albumSwipe';
import {
    blackAt, closesOn, DOUBLE_TAP_MS, DOUBLE_TAP_PX, FITTED, GLIDE_MS, maxZoom, overThumb, settleZoom, tapZoom, ZOOMED_FROM, zoomAt,
    type Place, type Zoom,
} from './viewerMotion';

/** The marks switch while they show: the marks' own yellow (PhotoMarks' core). The
 *  `!` holds it over the outline's own colours, as `ComeBackToggle` does its amber. */
const MARKS_ON = '!border-yellow-400 !text-yellow-200';

/**
 * The pictures of one message, as large as the screen allows (never past their
 * own size, which would only blur a screenshot), over the app rather than in a
 * new tab: the raw file URL is the server's, not a page anyone should land on.
 * The way the chat apps open a picture, Telegram's album view most of all:
 *
 *  - along the top, which picture this is ("2 of 3"), its name, a download
 *    and ✕;
 *  - the picture, with the part an answer marked still boxed;
 *  - along the bottom, every picture of the message as a thumbnail, the one
 *    shown lit and in the middle; a press on one shows it, and scrolling the
 *    strip shows each picture as its thumbnail passes the middle, so one
 *    continuous swipe there looks through them all (a mouse wheel over it
 *    turns one picture a notch). A few that all fit stand in the middle
 *    together, with nothing to scroll.
 *
 * A finger swipes to the next or the previous picture, the picture following
 * it; at the first and the last the album stops (it gives a little and springs
 * back) rather than going round. A mouse has an arrow at each side and the
 * keyboard its arrow keys, in the reading direction. One picture alone has no
 * count, strip or arrows.
 *
 * Closing is as easy as opening: a tap or a click, on the picture or beside
 * it, a drag up or down (finger or mouse; the black fades and the page shows
 * through), ✕, Escape or Back. The picture flies out of its thumbnail and back
 * into it, and its place on the page is empty meanwhile, so it is never seen
 * twice.
 *
 * Zooming: two fingers, a double tap or double click, the mouse wheel, `+`,
 * `-` and `0`, and a button where there is a mouse. A zoomed picture has the
 * whole screen, its words and the strip out of the way, and is moved with a
 * finger, the mouse or the arrow keys.
 *
 * The same view opens a lesson's photos (`TopicPhoto.tsx`) and an answer's
 * (`ChatPhoto.tsx`): a photo has no file to download (its original is on the
 * archive's page). Its name and its credit are written under it, the one place
 * the app writes the credit. A lesson photo a model marked shows its
 * marks, and one button along the top takes them off and puts them back (to
 * see what is under a mark, or to find the parts alone).
 */
export interface ViewerPicture {
    key: string | number;
    src: string;
    /** The title along the top: a file's name, a photo's example. */
    name: string;
    width?: number | null;
    height?: number | null;
    /** Offered for download under this file name; none, no download. */
    download?: string;
    /** A photo's credit, drawn under the picture with its name while it is the one shown. */
    footer?: ReactNode;
    /** The parts an answer marked on it. */
    marks?: ImageMark[] | null;
    /** A lesson photo's marks, drawn over it (`PhotoMarks`). */
    photoMarks?: PhotoMark[] | null;
    /** A card's covered parts, as the card shows them now. */
    covers?: CoverView | null;
    /** The picture's text for a screen reader; else its name. */
    alt?: string;
}

/** A message's pictures, as the viewer shows them. */
export const attachmentPictures = (items: ChatAttachment[]): ViewerPicture[] => items.map(a => ({
    key: a.id, src: api.attachmentFileUrl(a.id), name: a.name, width: a.width, height: a.height, download: a.name,
}));

export default function ImageViewer({ items, index, albumLabel, onClose }: {
    /** The album: every picture of the message, in the order they were sent. */
    items: ViewerPicture[];
    /** Which picture is open; null while the viewer is closed. */
    index: number | null;
    /** What the strip of an album is called to a screen reader. */
    albumLabel?: string;
    onClose: () => void;
}) {
    if (index == null || !items[index]) return null;
    return <Viewer items={items} start={index} albumLabel={albumLabel} onClose={onClose} />;
}

/** A finger (or the mouse) on the stage: where it went down, when, what it moves by now, and how fast. */
interface Press {
    id: number; x: number; y: number; t: number;
    /** `album`: sideways, to the next picture; `close`: up or down; `pan`: a zoomed picture. */
    does: 'album' | 'close' | 'pan' | null;
    moved: number;
    /** The zoom as the press began. */
    from: Zoom;
    /** The last moves, for the speed at the lift. */
    trail: { x: number; y: number; t: number }[];
}
/** Two fingers: how far apart they were and the zoom as the pinch began. */
interface Pinch { gap: number; x: number; y: number; from: Zoom }

/** How fast the pointer moved as it was let go (px per ms), over its last tenth of a second. */
function speedOf(trail: Press['trail'], now: number): { x: number; y: number } {
    const last = trail[trail.length - 1];
    const first = trail.find(p => now - p.t <= 100);
    if (!last || !first || last === first) return { x: 0, y: 0 };
    const ms = Math.max(1, now - first.t);
    return { x: (last.x - first.x) / ms, y: (last.y - first.y) / ms };
}

/** How long a picture takes to fly out of its thumbnail, and back. */
const OPEN_MS = 240;
const SHUT_MS = 190;
/** The keys move a zoomed picture this far. */
const KEY_PAN_PX = 80;

/**
 * The page's own copy of a picture: the one in the control that opened the
 * viewer, else the first of the same file in sight. Null when none is (the
 * album's pictures past the last tile, one scrolled away).
 */
function thumbOf(src: string, dialog: Element | null, opener: Element | null): HTMLElement | null {
    const inSight = [...document.querySelectorAll('img')].filter(img => {
        if (img.getAttribute('src') !== src || dialog?.contains(img)) return false;
        const r = img.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
    });
    const img = inSight.find(i => opener?.contains(i)) ?? inSight[0];
    // A marked picture goes with its boxes.
    return img ? img.closest<HTMLElement>('[data-marked-frame]') ?? img : null;
}

/**
 * The room at each end of the strip. Half its width, so the first and the last
 * thumbnail can be scrolled to the middle; or, where all of them fit, what is
 * left over, halved. In CSS, so it follows the screen: the first term counts
 * while the thumbnails (`all`) fit, the other as soon as they do not; in rem,
 * as their classes size them, so it follows the interface scale too.
 */
function stripPadding(items: ViewerPicture[]): string {
    const wide = items.map(a => (a.width && a.height ? Math.min(96, Math.max(24, 48 * a.width / a.height)) : NaN));
    const all = Math.ceil(wide.reduce((sum, w) => sum + w, 6 * (items.length - 1))) / 16;
    return Number.isFinite(all) ? `max((100% - ${all}rem) / 2, min(50%, (100% - ${all}rem) * -9999))` : '50%';
}

/** How far a finger may move before it counts as a drag, not a tap (CSS px). */
const SWIPE_START_PX = 8;

function Viewer({ items, start, albumLabel, onClose }: {
    items: ViewerPicture[];
    start: number;
    albumLabel?: string;
    onClose: () => void;
}) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const titleId = useId();
    const dialogRef = useRef<HTMLDivElement>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const stripRef = useRef<HTMLDivElement>(null);
    /** The fitted picture's place (never moved itself), and the picture in it, which is. */
    const placeRef = useRef<HTMLDivElement>(null);
    const pictureRef = useRef<HTMLDivElement>(null);
    // Read while rendering, before the dialog takes the focus.
    const openerRef = useRef<Element | null | undefined>(undefined);
    if (openerRef.current === undefined) openerRef.current = document.activeElement;
    const closing = useRef(false);
    const requestCloseRef = useRef<() => void>(onClose);
    const requestClose = useCallback(() => requestCloseRef.current(), []);
    useDialogFocus(true, dialogRef, { onEscape: requestClose });
    const backdrop = useTapGuard(requestClose, true);
    const { anchor, accent } = usePortalAccent(true);
    useStudyClock(null, { enabled: true, layer: 'dialog' });

    const count = items.length;
    const many = count > 1;
    // `cut`: the last move jumped more than one picture (a press in the
    // strip), so the album cuts to it instead of sliding past the others.
    const [view, setView] = useState({ at: albumIndex(start, count), cut: true });
    // Kept inside the album as it is now, should the message lose a picture while it is open.
    const at = albumIndex(view.at, count);
    const current = items[at];
    // `timer` is null once the second press is down: the wait is over, its lift decides.
    const tap = useRef<{ timer: ReturnType<typeof setTimeout> | null; x: number; y: number } | null>(null);
    /** A tap waits for its second one; anything else asked for meanwhile ends the wait. */
    const forgetTap = useCallback(() => { if (tap.current?.timer) clearTimeout(tap.current.timer); tap.current = null; }, []);
    useEffect(() => forgetTap, [forgetTap]);
    // One switch for the whole album: a learner who took the marks off to
    // look for the parts alone keeps them off on the next photo.
    const [marksShown, setMarksShown] = useState(true);
    const go = useCallback((next: number) => {
        forgetTap();
        setView(v => {
            const from = albumIndex(v.at, count);
            const to = albumIndex(next, count);
            return to === from ? v : { at: to, cut: Math.abs(to - from) > 1 };
        });
    }, [count, forgetTap]);

    // The page's reading direction, read once: the album runs that way, like the strip.
    const rtl = useMemo(() => isRtl(), []);
    /** A sideways move on screen, in the reading direction (positive towards the end of the line). */
    const along = (mx: number) => (rtl ? -mx : mx);
    /** How far the album follows a finger now; null while no finger moves it. */
    const [dx, setDx] = useState<number | null>(null);
    /** How far the picture is dragged up or down; null while it is not. */
    const [dy, setDy] = useState<number | null>(null);
    const [zoom, setZoom] = useState<Zoom>(FITTED);
    // A hand moves the picture directly; everything else glides there.
    const [held, setHeld] = useState(false);
    const zoomed = zoom.s >= ZOOMED_FROM;
    const press = useRef<Press | null>(null);
    const pinch = useRef<Pinch | null>(null);
    const fingers = useRef(new Map<number, { x: number; y: number }>());
    // The last press moved something or was a pinch: its click is not a tap.
    const dragged = useRef(false);
    /** A key or the wheel moved the picture under a held press: that press is over, or its next move would bring back the zoom it began at. */
    const dropHold = () => {
        if (!press.current && !pinch.current) return;
        press.current = null;
        pinch.current = null;
        dragged.current = true;
        setDx(null);
        setDy(null);
    };
    // Not every browser says on a click what made it.
    const byMouse = useRef(false);
    // Another picture starts at its fitted size.
    const [zoomFor, setZoomFor] = useState(at);
    if (zoomFor !== at) { setZoomFor(at); setZoom(FITTED); setDy(null); }

    const screen = () => ({ width: window.innerWidth, height: window.innerHeight });
    const fitted = (): Place => {
        const b = placeRef.current?.getBoundingClientRect();
        return b ? { left: b.left, top: b.top, width: b.width, height: b.height } : { left: 0, top: 0, width: 0, height: 0 };
    };
    const ownWidth = () => pictureRef.current?.querySelector('img')?.naturalWidth || current.width || 0;
    const most = () => maxZoom(fitted().width, ownWidth());
    /** Zoom to `s` about a point of the screen (its middle, by default), and settle there. */
    const zoomTo = (s: number, px = window.innerWidth / 2, py = window.innerHeight / 2) => {
        const fit = fitted();
        forgetTap();
        dropHold();
        setHeld(false);
        setZoom(z => settleZoom(zoomAt(z, Math.min(most(), Math.max(1, s)), px, py, fit), fit, screen()));
    };
    /** Back to its fitted size. */
    const refit = () => { forgetTap(); dropHold(); setHeld(false); setZoom(FITTED); };
    const toggleZoom = (px?: number, py?: number) => (zoomed ? refit() : zoomTo(tapZoom(fitted(), ownWidth(), screen()), px, py));

    // The footer's height comes off the picture's, whatever it wraps to. Written
    // on the dialog, and before the flight below: that measures the picture
    // where it will stand, not before the footer took its room.
    const footerRef = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const el = footerRef.current;
        const measure = () => dialogRef.current?.style.setProperty('--viewer-footer', `${el?.offsetHeight ?? 0}px`);
        measure();
        if (!el) return;
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, [at]);

    // The picture leaves its thumbnail and goes back to it. While the viewer is
    // open the thumbnail's place is empty: a page that still showed it under a
    // picture being dragged away would show it twice.
    const emptied = useRef<HTMLElement | null>(null);
    const fillPlace = () => { emptied.current?.style.removeProperty('visibility'); emptied.current = null; };
    const emptyPlace = (el: HTMLElement | null) => {
        fillPlace();
        if (el) { el.style.visibility = 'hidden'; emptied.current = el; }
    };
    /** Over its thumbnail, as the picture stands there now; null when there is nothing to fly from or to. */
    const onThumb = (el: HTMLElement | null) => {
        const fit = fitted();
        if (!el || motionReduced() || fit.width <= 0 || typeof pictureRef.current?.animate !== 'function') return null;
        const css = getComputedStyle(el);
        return overThumb(fit, el.getBoundingClientRect(), { cut: css.objectFit === 'cover', round: parseFloat(css.borderTopLeftRadius) || 0 });
    };
    /** Everything but the picture: the black, the bars, the credit, the strip. */
    const around = () => [...(dialogRef.current?.querySelectorAll<HTMLElement>('[data-viewer-around]') ?? [])];
    useLayoutEffect(() => {
        const thumb = thumbOf(current.src, dialogRef.current, openerRef.current ?? null);
        const from = onThumb(thumb);
        emptyPlace(thumb);
        if (from) {
            pictureRef.current?.animate([from, { transform: 'none', clipPath: 'inset(0px 0px round 0.5rem)' }], { duration: OPEN_MS, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
            for (const el of around()) el.animate([{ opacity: 0 }, {}], { duration: OPEN_MS, easing: 'ease-out' });
        }
        return fillPlace;
        // Once, as the viewer opens; the effect below follows the album.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // Gone sooner (asked twice): a viewer opened next must not meet the end of this one's flight.
    const flightEnd = useRef<{ flight: Animation; timer: ReturnType<typeof setTimeout> } | null>(null);
    useEffect(() => () => {
        if (!flightEnd.current) return;
        clearTimeout(flightEnd.current.timer);
        flightEnd.current.flight.onfinish = null;
    }, []);
    const placedFor = useRef(at);
    useLayoutEffect(() => {
        if (placedFor.current === at) return;
        placedFor.current = at;
        emptyPlace(thumbOf(items[at].src, dialogRef.current, null));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [at]);
    requestCloseRef.current = () => {
        forgetTap();
        // Asked again while it flies back: gone at once.
        if (closing.current) { onClose(); return; }
        closing.current = true;
        const picture = pictureRef.current;
        const to = onThumb(emptied.current);
        if (motionReduced() || typeof picture?.animate !== 'function') { onClose(); return; }
        const timing = { duration: SHUT_MS, easing: 'cubic-bezier(0.3, 0, 0.2, 1)', fill: 'forwards' as const };
        for (const el of around()) el.animate([{ opacity: 0 }], { ...timing, duration: SHUT_MS * 0.8 });
        const flight = to
            ? picture.animate([{ clipPath: 'inset(0px 0px round 0.5rem)' }, to], timing)
            // Nowhere on the page to go back to: it fades where it is.
            : picture.animate([{ opacity: 0 }], timing);
        // A background tab holds animations: the timer closes it all the same.
        let gone = false;
        const end = () => { if (!gone) { gone = true; onClose(); } };
        flight.onfinish = end;
        flightEnd.current = { flight, timer: setTimeout(end, SHUT_MS + 150) };
    };

    // Who moves the strip: a hand (finger, wheel, trackpad) or the viewer
    // gliding the lit thumbnail to the middle. Only a hand's scroll picks the
    // picture: the viewer's own glide passes the thumbnails between and must
    // not show each of them on the way.
    const stripBy = useRef<'hand' | 'viewer'>('viewer');
    // The picture a hand's scroll just picked: its thumbnail is in the middle already.
    const scrubbedTo = useRef<number | null>(null);
    const opened = useRef(false);
    const shown = useRef(at);
    useEffect(() => { shown.current = at; }, [at]);
    // The lit thumbnail sits in the middle of the strip, as in the phone galleries.
    useEffect(() => {
        if (scrubbedTo.current === at) { scrubbedTo.current = null; return; }
        scrubbedTo.current = null;
        const strip = stripRef.current;
        const thumb = strip?.querySelector<HTMLElement>('[aria-current="true"]');
        if (!strip || !thumb) return;
        // Read from the two rects, so a right-to-left strip (negative scrollLeft) needs no case of its own.
        const box = thumb.getBoundingClientRect();
        const frame = strip.getBoundingClientRect();
        const delta = box.left + box.width / 2 - (frame.left + frame.width / 2);
        const first = !opened.current;
        opened.current = true;
        if (Math.abs(delta) < 1) return;
        stripBy.current = 'viewer';
        strip.scrollBy({ left: delta, behavior: first || motionReduced() ? 'auto' : 'smooth' });
    }, [at]);
    // A hand scrolling the strip shows the picture whose thumbnail is under its middle.
    const onStripScroll = () => {
        const strip = stripRef.current;
        if (stripBy.current !== 'hand' || !strip) return;
        const frame = strip.getBoundingClientRect();
        const thumbs = [...strip.querySelectorAll<HTMLElement>('[data-album-thumb]')];
        const i = nearestToCentre(thumbs.map(b => { const r = b.getBoundingClientRect(); return r.left + r.width / 2; }), frame.left + frame.width / 2);
        // Against the last picked, not `at`: two scroll events can come before React commits the first.
        if (i < 0 || i === shown.current) return;
        shown.current = i;
        scrubbedTo.current = i;
        // A finger still down on the picture was pressing the one before.
        forgetTap(); dropHold(); setHeld(false);
        setView({ at: i, cut: true });
    };
    const takeStrip = () => { stripBy.current = 'hand'; };
    // The strip is backdrop too: a tap beside its thumbnails closes, and a finger or button on it takes the scroll.
    // Focus landing on a thumbnail (Tab) scrolls it into sight: that scroll is the viewer's, not a hand's.
    const stripHand = {
        onPointerDown: (e: React.PointerEvent) => { takeStrip(); backdrop.onPointerDown(e); },
        onTouchStart: takeStrip,
        onClick: backdrop.onClick,
        onFocus: () => { stripBy.current = 'viewer'; },
    };
    // A mouse wheel turns the strip a picture a notch: a wheel scrolls up and
    // down, and the strip runs sideways. A trackpad's sideways scroll is the
    // strip's own and goes through onStripScroll.
    useEffect(() => {
        const strip = stripRef.current;
        if (!strip) return;
        let travel = 0;
        let last = 0;
        const onWheel = (e: WheelEvent) => {
            if (e.ctrlKey) return;
            if (Math.abs(e.deltaX) >= Math.abs(e.deltaY)) { stripBy.current = 'hand'; return; }
            e.preventDefault();
            if (e.timeStamp - last > 300 || Math.sign(e.deltaY) !== Math.sign(travel)) travel = 0;
            last = e.timeStamp;
            travel += e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
            if (Math.abs(travel) < WHEEL_STEP_PX) return;
            const step = Math.sign(travel);
            travel = 0;
            forgetTap(); dropHold(); setHeld(false);
            setView(v => {
                const from = albumIndex(v.at, count);
                const to = albumIndex(from + step, count);
                return to === from ? v : { at: to, cut: false };
            });
        };
        strip.addEventListener('wheel', onWheel, { passive: false });
        return () => strip.removeEventListener('wheel', onWheel);
    }, [count, forgetTap]);

    // An arrow that went away (the album's end, a zoom), or a link or thumbnail
    // out of reach while zoomed, took the focus with it: keep it in the viewer.
    useEffect(() => {
        const dialog = dialogRef.current;
        const on = document.activeElement;
        if (dialog && (!dialog.contains(on) || on?.closest('[inert]'))) dialog.focus({ preventScroll: true });
    }, [at, zoomed]);
    // The screen turned or changed size: a zoomed picture settles on the new one.
    useEffect(() => {
        const onResize = () => { if (!press.current?.does && !pinch.current) setZoom(z => settleZoom(z, fitted(), screen())); };
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
        // Everything it reads is a ref or the window.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const by = e.key === '+' || e.key === '=' ? 1.5 : e.key === '-' || e.key === '_' ? 1 / 1.5 : 0;
        if (by) { e.preventDefault(); zoomTo(zoom.s * by); return; }
        if (e.shiftKey) return;
        if (e.key === '0') { e.preventDefault(); refit(); return; }
        // The arrow keys look around a zoomed picture, by where they point.
        const [px, py] = e.key === 'ArrowLeft' ? [1, 0] : e.key === 'ArrowRight' ? [-1, 0] : e.key === 'ArrowUp' ? [0, 1] : e.key === 'ArrowDown' ? [0, -1] : [0, 0];
        if (zoomed && (px || py)) {
            e.preventDefault();
            forgetTap();
            setHeld(false);
            dropHold();
            setZoom(z => settleZoom({ ...z, x: z.x + px * KEY_PAN_PX, y: z.y + py * KEY_PAN_PX }, fitted(), screen()));
            return;
        }
        if (!many) return;
        const key = inlineArrow(e.key, dialogRef.current);
        const step = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
        const to = step ? at + step : e.key === 'Home' ? 0 : e.key === 'End' ? count - 1 : null;
        if (to !== null) { e.preventDefault(); dropHold(); setHeld(false); go(to); }
    };

    // The wheel zooms about the pointer (a trackpad's pinch arrives as one too).
    // Not React's own `onWheel`: it cannot keep the browser from zooming the page.
    const onStageWheel = useRef<(e: WheelEvent) => void>(() => {});
    onStageWheel.current = e => {
        e.preventDefault();
        if (closing.current || press.current?.does) return;
        forgetTap();
        const px = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
        const place = fitted();
        const s = Math.min(most(), Math.max(1, zoom.s * Math.exp(-px * (e.ctrlKey ? 0.01 : 0.002))));
        if (s !== zoom.s) dropHold();
        setHeld(true);
        setZoom(z => { const next = zoomAt(z, s, e.clientX, e.clientY, place); return s <= 1 ? FITTED : s < ZOOMED_FROM ? next : settleZoom(next, place, screen()); });
    };
    useEffect(() => {
        const stage = stageRef.current;
        if (!stage) return;
        const onWheel = (e: WheelEvent) => onStageWheel.current(e);
        stage.addEventListener('wheel', onWheel, { passive: false });
        return () => stage.removeEventListener('wheel', onWheel);
    }, []);

    /** Nothing holds the picture any more: it springs to where it rests. */
    const letGo = () => {
        press.current = null;
        pinch.current = null;
        setDx(null);
        setDy(null);
        setHeld(false);
        setZoom(z => settleZoom(z, fitted(), screen()));
    };
    // One finger (or a stylus, or the mouse) moves a zoomed picture, or drags
    // the fitted one up or down to close it. Sideways a finger turns the album,
    // which follows it; a mouse has the arrows. Two fingers zoom.
    const onPointerDown = (e: React.PointerEvent) => {
        if (closing.current || (e.pointerType === 'mouse' && e.button !== 0)) return;
        byMouse.current = e.pointerType === 'mouse';
        if (e.isPrimary) {
            // A first finger again means the last one is gone, though its lift
            // never reached the stage: it no longer holds anything.
            if (press.current?.does || pinch.current) letGo();
            fingers.current.clear();
            dragged.current = false;
        }
        fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (fingers.current.size === 2) {
            const [a, b] = [...fingers.current.values()];
            pinch.current = { gap: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, from: zoom };
            press.current = null;
            dragged.current = true;
            forgetTap();
            setDx(null);
            setDy(null);
            setHeld(true);
            return;
        }
        if (!e.isPrimary) return;
        // A second press in time is a double tap however late it lifts, as on
        // the phones; one whose lift never became a tap is forgotten here.
        const first = tap.current;
        if (first && first.timer === null) tap.current = null;
        else if (first?.timer && Math.hypot(e.clientX - first.x, e.clientY - first.y) < DOUBLE_TAP_PX) { clearTimeout(first.timer); first.timer = null; }
        press.current = {
            id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, does: null, moved: 0, from: zoom,
            trail: [{ x: e.clientX, y: e.clientY, t: e.timeStamp }],
        };
    };
    const onPointerMove = (e: React.PointerEvent) => {
        if (!fingers.current.has(e.pointerId)) return;
        // The mouse button came up where this could not hear it (off the
        // picture's part of the screen): it holds nothing any more.
        if (e.pointerType === 'mouse' && !(e.buttons & 1)) { onPointerCancel(e); return; }
        fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const two = pinch.current;
        if (two) {
            const [a, b] = [...fingers.current.values()];
            if (!a || !b) return;
            const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
            // Smaller than fitted it gives a little, and springs back when let go.
            const s = Math.min(most(), Math.max(0.7, two.from.s * Math.hypot(a.x - b.x, a.y - b.y) / two.gap));
            const z = zoomAt(two.from, s, two.x, two.y, fitted());
            setZoom({ s, x: z.x + mx - two.x, y: z.y + my - two.y });
            return;
        }
        const p = press.current;
        if (!p || p.id !== e.pointerId) return;
        const mx = e.clientX - p.x, my = e.clientY - p.y;
        p.trail.push({ x: e.clientX, y: e.clientY, t: e.timeStamp });
        if (p.trail.length > 24) p.trail.shift();
        if (!p.does) {
            if (Math.hypot(mx, my) <= SWIPE_START_PX) return;
            if (p.from.s >= ZOOMED_FROM) p.does = 'pan';
            else if (Math.abs(my) > Math.abs(mx)) p.does = 'close';
            else if (many && e.pointerType !== 'mouse') p.does = 'album';
            else { press.current = null; dragged.current = true; return; }
            dragged.current = true;
            forgetTap();
            setHeld(true);
            // A cut to here is over: the next move slides.
            if (p.does === 'album') setView(v => (v.cut ? { ...v, cut: false } : v));
            try { stageRef.current?.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer has nothing to capture */ }
        }
        if (p.does === 'pan') setZoom({ s: p.from.s, x: p.from.x + mx, y: p.from.y + my });
        else if (p.does === 'close') setDy(my);
        else {
            p.moved = mx;
            setDx(albumOffset(mx, along(mx), at, count));
        }
    };
    // Let go: the album turns if the swipe went far or fast enough, the view
    // closes if the drag did, a zoomed picture glides on and settles.
    const onPointerUp = (e: React.PointerEvent) => {
        if (!fingers.current.delete(e.pointerId)) return;
        if (pinch.current) {
            letGo();
            // The finger left on the glass goes on as a hand on the zoomed picture.
            const left = [...fingers.current][0];
            if (left) {
                const z = settleZoom(zoom, fitted(), screen());
                if (z.s >= ZOOMED_FROM) press.current = { id: left[0], ...left[1], t: e.timeStamp, does: null, moved: 0, from: z, trail: [{ ...left[1], t: e.timeStamp }] };
            }
            return;
        }
        const p = press.current;
        if (!p || p.id !== e.pointerId) return;
        press.current = null;
        if (!p.does) return;
        const speed = speedOf(p.trail, e.timeStamp);
        setHeld(false);
        if (p.does === 'pan') {
            setZoom(z => settleZoom({ ...z, x: z.x + speed.x * GLIDE_MS, y: z.y + speed.y * GLIDE_MS }, fitted(), screen()));
        } else if (p.does === 'close') {
            // It flies back from where the finger left it.
            if (closesOn(e.clientY - p.y, speed.y, window.innerHeight)) requestClose();
            else setDy(null);
        } else {
            const width = stageRef.current?.clientWidth || window.innerWidth;
            const step = swipeStep(along(p.moved), e.timeStamp - p.t, width);
            setDx(null);
            if (step) go(at + step);
        }
    };
    // The browser took the finger (the system claimed the gesture): all of it
    // springs back, nothing turns or closes.
    const onPointerCancel = (e: React.PointerEvent) => {
        if (!fingers.current.delete(e.pointerId)) return;
        forgetTap();
        if (press.current?.id === e.pointerId || pinch.current) letGo();
    };
    // A touch screen holds a finger on the picture it landed on; taking it
    // over for the stage makes the picture lose it, and that event bubbles
    // here. Only the stage itself losing the finger ends the swipe, and it
    // comes after a lift, so here it is a finger taken away.
    const onLostCapture = (e: React.PointerEvent) => {
        if (e.target === e.currentTarget) onPointerCancel(e);
    };
    // A tap or a click on the picture closes the view, as one opened it. It
    // waits to see whether a second one follows, which zooms instead. A click
    // on a picture zoomed with the mouse first brings it back to size.
    const onPictureClick = (e: React.MouseEvent) => {
        if (dragged.current) { dragged.current = false; return; }
        const { clientX: x, clientY: y } = e;
        const first = tap.current;
        if (first) {
            forgetTap();
            if (Math.hypot(x - first.x, y - first.y) < DOUBLE_TAP_PX) { toggleZoom(x, y); return; }
        }
        const once = () => { tap.current = null; if (zoomed && byMouse.current) refit(); else requestClose(); };
        tap.current = { timer: setTimeout(once, DOUBLE_TAP_MS), x, y };
    };

    const offset = (rtl ? 1 : -1) * at * 100;
    const stripRoom = stripPadding(items);
    // The pictures either side of the one shown are ready for a swipe; the rest wait.
    const near = (i: number) => Math.abs(i - at) <= 1;
    // A photo's name stands under it, over its credit; a file's along the top.
    const under = !!current.footer;
    const black = dy === null ? 1 : blackAt(dy, window.innerHeight);
    // The words and controls are gone while the black still covers the page: two texts never stand on each other.
    const bars = { opacity: Math.max(0, 1 - (1 - black) * 5) };
    // A zoomed picture lies under the buttons, and it may be white.
    const overPhoto = zoomed ? 'subtle' : 'quiet';
    const aside = zoomed ? { opacity: 0, pointerEvents: 'none' as const } : bars;
    const fades = dy === null && 'transition-opacity duration-200 motion-off:transition-none';
    const maxHeight = `calc(100dvh - ${many ? '8.75rem' : '4.75rem'} - var(--viewer-footer, 0px) - var(--safe-top) - var(--safe-bottom))`;
    // A portal's events still bubble through the React tree, into the chat
    // panel's file drop; a file dragged over the viewer is not one for it.
    const noDrop = (e: React.DragEvent) => {
        e.stopPropagation();
        e.preventDefault();
        e.dataTransfer.dropEffect = 'none';
    };
    // Nor is a press in it one for the screen the viewer was opened from: a
    // flash card turns on a press anywhere on it, and a portal's click
    // bubbles there as if it landed on the card.
    const keepPress = (e: React.SyntheticEvent) => e.stopPropagation();
    return (
        <>
            <span ref={anchor} className="hidden" aria-hidden="true" />
            {createPortal((
                <div
                    ref={dialogRef}
                    tabIndex={-1}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby={titleId}
                    // On solid black, whatever the theme: `dark` gives
                    // the controls their dark-surface colours inside it. A see-
                    // through black showed the chat's white pictures behind as
                    // grey smudges above the one in view, and turned grey over
                    // the light theme. Only a drag to close thins it.
                    // The safe-area padding keeps ✕ out from under a notch.
                    // `--side` is the room the arrows take at each side: on a
                    // screen with a mouse, and only for an album.
                    className={cx(
                        'dark fixed inset-0 z-[58] flex flex-col overflow-hidden outline-none safe-p-0 [--side:0rem]',
                        many && 'can-hover:[--side:3.5rem]',
                    )}
                    style={accent}
                    onKeyDown={onKeyDown}
                    onDragEnter={noDrop}
                    onDragOver={noDrop}
                    onDragLeave={noDrop}
                    onDrop={noDrop}
                    onClick={keepPress}
                    onPointerDown={keepPress}
                >
                    <div data-viewer-around data-viewer-black className={cx('absolute inset-0 bg-black', fades)} style={{ opacity: black }} aria-hidden="true" />
                    <div
                        data-viewer-around
                        className={cx('relative z-10 flex shrink-0 items-center gap-2 ps-4 pe-2 py-2 text-white', fades, zoomed && 'pointer-events-none [&_a]:pointer-events-auto [&_button]:pointer-events-auto')}
                        style={bars}
                        {...backdrop}
                    >
                        {/* For an album, read out whole as it changes: "2 of 3", then the picture's name. */}
                        <div className={cx('min-w-0 me-auto', zoomed && 'invisible')} aria-live={many ? 'polite' : undefined} aria-atomic={many ? true : undefined}>
                            {many && (
                                <p className="text-sm font-semibold tabular-nums">
                                    {t("{{n}} of {{total}}", { n: num(at + 1), total: num(items.length) })}
                                </p>
                            )}
                            {under
                                ? many && <span className="sr-only">{current.name}</span>
                                : <h2 id={titleId} className={cx('truncate', many ? 'text-xs text-white/75' : 'text-sm font-medium')} title={current.name}><OwnLine>{current.name}</OwnLine></h2>}
                        </div>
                        {/* A switch with its word: a bare tag icon told
                            nobody what it did. Pressed, it takes the marks'
                            own yellow, so it reads as the thing it shows.
                            Over a zoomed photo, which may be white, it is dark. */}
                        {!!current.photoMarks?.length && (
                            <Button
                                aria-pressed={marksShown}
                                title={t("Show marks on the photo")}
                                className={cx(marksShown && MARKS_ON, zoomed ? '!bg-canvas/85' : marksShown && '!bg-yellow-400/15')}
                                icon={<Tag className="w-4 h-4" aria-hidden="true" />}
                                onClick={() => setMarksShown(v => !v)}
                            >
                                {t("Marks")}
                            </Button>
                        )}
                        {current.download && (
                            <IconLink
                                href={current.src}
                                download={current.download}
                                variant={overPhoto}
                                label={t("Download")}
                                icon={<Download className="w-5 h-5" aria-hidden="true" />}
                            />
                        )}
                        {/* A finger pinches or taps twice; a mouse has a button that says it can. */}
                        <IconButton
                            variant={overPhoto}
                            label={zoomed ? t("Zoom out") : t("Zoom in")}
                            icon={zoomed ? <ZoomOut className="w-5 h-5" aria-hidden="true" /> : <ZoomIn className="w-5 h-5" aria-hidden="true" />}
                            onClick={() => toggleZoom()}
                            className="hidden can-hover:inline-flex"
                        />
                        <IconButton
                            variant={overPhoto}
                            label={t("Close")}
                            icon={<X className="w-5 h-5" aria-hidden="true" />}
                            onClick={requestClose}
                        />
                    </div>

                    <div
                        ref={stageRef}
                        // Every finger here is the viewer's. Not clipped: a
                        // zoomed picture has the whole screen, under the bars.
                        className="relative min-h-0 flex-1 touch-none"
                        onPointerDown={onPointerDown}
                        onPointerMove={onPointerMove}
                        onPointerUp={onPointerUp}
                        onPointerCancel={onPointerCancel}
                        onLostPointerCapture={onLostCapture}
                    >
                        <div
                            data-album-track
                            className={cx(
                                'flex h-full',
                                dx === null && !view.cut && 'transition-transform duration-300 ease-out motion-off:transition-none',
                            )}
                            style={{ transform: `translate3d(calc(${offset}% + ${dx ?? 0}px), 0, 0)` }}
                        >
                            {items.map((a, i) => (
                                <div
                                    key={a.key}
                                    className="flex h-full w-full shrink-0 items-center justify-center px-[calc(1rem+var(--side))] pb-4"
                                    aria-hidden={i === at ? undefined : true}
                                    {...backdrop}
                                >
                                    {near(i) && (
                                        <div ref={i === at ? placeRef : undefined}>
                                            <div
                                                ref={i === at ? pictureRef : undefined}
                                                data-viewer-picture={i === at ? '' : undefined}
                                                // The keys and the buttons do all a press here does.
                                                role="presentation"
                                                onClick={onPictureClick}
                                                className={cx(
                                                    i === at && !held && 'transition-[transform,--mark-zoom] duration-200 ease-out motion-off:transition-none',
                                                    zoomed ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-out',
                                                )}
                                                style={i === at && (zoom !== FITTED || dy !== null)
                                                    ? { transform: `translate(${zoom.x}px, ${zoom.y + (dy ?? 0)}px) scale(${zoom.s})`, '--mark-zoom': zoom.s } as CSSProperties
                                                    : undefined}
                                            >
                                                <MarkedImage
                                                    src={a.src}
                                                    alt={a.alt || a.name}
                                                    width={a.width}
                                                    height={a.height}
                                                    marks={a.marks}
                                                    photoMarks={marksShown ? a.photoMarks : null}
                                                    covers={a.covers}
                                                    maxWidth="calc(100vw - 2rem - 2 * var(--side) - var(--safe-left) - var(--safe-right))"
                                                    maxHeight={maxHeight}
                                                    className="rounded-lg select-none"
                                                    atOnce={i === at}
                                                />
                                            </div>
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                        {many && !zoomed && at > 0 && (
                            <IconButton
                                variant="subtle"
                                label={t("Previous photo")}
                                icon={<ChevronLeft className="h-6 w-6 rtl:-scale-x-100" aria-hidden="true" />}
                                onClick={() => go(at - 1)}
                                className="absolute start-2 top-1/2 hidden -translate-y-1/2 can-hover:inline-flex"
                            />
                        )}
                        {many && !zoomed && at < count - 1 && (
                            <IconButton
                                variant="subtle"
                                label={t("Next photo")}
                                icon={<ChevronRight className="h-6 w-6 rtl:-scale-x-100" aria-hidden="true" />}
                                onClick={() => go(at + 1)}
                                className="absolute end-2 top-1/2 hidden -translate-y-1/2 can-hover:inline-flex"
                            />
                        )}
                    </div>

                    {under && (
                        // Its padding is backdrop, as anywhere beside the picture; its words are not.
                        // Zoomed, only the credit is inert: the dialog is named by the title, which must stay readable.
                        <div ref={footerRef} data-viewer-around className={cx('relative shrink-0 px-4 pb-3 text-center text-white', fades)} style={aside} {...backdrop}>
                            <h2 id={titleId} className="mx-auto line-clamp-2 w-fit max-w-prose text-base font-medium leading-6">{current.name}</h2>
                            <div data-viewer-footer inert={zoomed} className="mx-auto mt-0.5 w-fit max-w-full text-sm leading-6 opacity-75">{current.footer}</div>
                        </div>
                    )}

                    {many && (
                        // Scrolls sideways, the lit thumbnail in the middle: half
                        // the strip's width of room at each end lets the first and
                        // the last reach it, and it settles with a thumbnail there.
                        // Thumbnails that all fit stand in the middle together, and
                        // a swipe there then moves nothing: they are pressed.
                        // A tap below the thumbnails closes, as anywhere beside the picture.
                        <div
                            ref={stripRef}
                            data-album-strip
                            data-viewer-around
                            style={aside}
                            inert={zoomed}
                            className="relative shrink-0 snap-x snap-mandatory overflow-x-auto px-4 pb-3 pt-1 [scrollbar-width:none]"
                            onScroll={onStripScroll}
                            {...stripHand}
                        >
                            <div className="flex w-max gap-1.5" style={{ paddingInline: stripRoom }} role="group" aria-label={albumLabel ?? t("Photos in this message")}>
                                {items.map((a, i) => (
                                    <button
                                        key={a.key}
                                        type="button"
                                        data-album-thumb
                                        aria-label={a.name}
                                        aria-current={i === at ? 'true' : undefined}
                                        // A tap is not a scroll: the strip settling under the
                                        // finger must not pull back the picture under its middle.
                                        onClick={() => { stripBy.current = 'viewer'; go(i); }}
                                        // Each whole at one height, as in the chat (a drawing is
                                        // never wider than twice its height); the one in view
                                        // ringed, apart from its picture by a black gap so the ring
                                        // reads on a white page too. Dimming the others made a
                                        // drawing a grey smudge.
                                        className={cx(
                                            'block h-12 shrink-0 snap-center overflow-hidden rounded-md outline-none ring-offset-2 ring-offset-black focus-visible:ring-2 focus-visible:ring-accent',
                                            i === at && 'ring-2 ring-white',
                                        )}
                                    >
                                        <img
                                            src={a.src}
                                            alt=""
                                            loading="lazy"
                                            // Its size before it loads, so the strip is as wide as it
                                            // will be when it scrolls the lit one into sight.
                                            width={a.width ?? undefined}
                                            height={a.height ?? undefined}
                                            draggable={false}
                                            className="h-12 w-auto min-w-6 max-w-24 object-cover" />
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            ), document.body)}
        </>
    );
}
