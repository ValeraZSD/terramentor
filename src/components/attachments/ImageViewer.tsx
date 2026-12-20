import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Download, Tag, X } from 'lucide-react';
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
import type { PhotoMark } from '../../utils/photoMarks';
import MarkedImage, { type ImageBox } from './MarkedImage';
import { albumIndex, albumOffset, nearestToCentre, swipeStep, WHEEL_STEP_PX } from './albumSwipe';

/** The marks switch while they show: the marks' own yellow (PhotoMarks' core). The
 *  `!` holds it over the outline's own colours, as `ComeBackToggle` does its amber. */
const MARKS_ON = '!border-yellow-400 !bg-yellow-400/15 !text-yellow-200';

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
 *    turns one picture a notch).
 *
 * A finger swipes to the next or the previous picture, the picture following
 * it; at the first and the last the album stops (it gives a little and springs
 * back) rather than going round. A mouse has an arrow at each side and the
 * keyboard its arrow keys, in the reading direction. ✕, Escape, Back or a tap
 * beside the picture closes it. One picture alone has no count, strip or
 * arrows.
 *
 * The same view opens a lesson's photos (`TopicPhoto.tsx`): a photo has no
 * file to download (its original is on the archive's page), and its credit
 * is the footer under it, the one place the app writes it. A photo a model
 * marked shows its marks, and one button along the top takes them off and
 * puts them back (to see what is under a mark, or to find the parts alone).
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
    /** Drawn under the picture while it is the one shown (a photo's credit). */
    footer?: ReactNode;
    /** A lesson photo's marks, drawn over it (`PhotoMarks`). */
    marks?: PhotoMark[] | null;
    /** The picture's text for a screen reader; else its name. */
    alt?: string;
}

/** A message's pictures, as the viewer shows them. */
export const attachmentPictures = (items: ChatAttachment[]): ViewerPicture[] => items.map(a => ({
    key: a.id, src: api.attachmentFileUrl(a.id), name: a.name, width: a.width, height: a.height, download: a.name,
}));

export default function ImageViewer({ items, index, box, label, albumLabel, onClose }: {
    /** The album: every picture of the message, in the order they were sent. */
    items: ViewerPicture[];
    /** Which picture is open; null while the viewer is closed. */
    index: number | null;
    /** The part an answer marked, on the picture opened (`index`). */
    box?: ImageBox | null;
    label?: string | null;
    /** What the strip of an album is called to a screen reader. */
    albumLabel?: string;
    onClose: () => void;
}) {
    if (index == null || !items[index]) return null;
    return <Viewer items={items} start={index} box={box} label={label} albumLabel={albumLabel} onClose={onClose} />;
}

/** A finger on the stage: where it went down, when, and whether the album follows it yet. */
interface Press { id: number; x: number; y: number; t: number; moved: number; following: boolean }

/** How far a finger may move before it counts as a swipe, not a tap (CSS px). */
const SWIPE_START_PX = 8;

function Viewer({ items, start, box, label, albumLabel, onClose }: {
    items: ViewerPicture[];
    start: number;
    box?: ImageBox | null;
    label?: string | null;
    albumLabel?: string;
    onClose: () => void;
}) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const titleId = useId();
    const dialogRef = useRef<HTMLDivElement>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const stripRef = useRef<HTMLDivElement>(null);
    useDialogFocus(true, dialogRef, { onEscape: onClose });
    const backdrop = useTapGuard(onClose, true);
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
    // One switch for the whole album: a learner who took the marks off to
    // look for the parts alone keeps them off on the next photo.
    const [marksShown, setMarksShown] = useState(true);
    const go = useCallback((next: number) => {
        setView(v => {
            const from = albumIndex(v.at, count);
            const to = albumIndex(next, count);
            return to === from ? v : { at: to, cut: Math.abs(to - from) > 1 };
        });
    }, [count]);

    // The page's reading direction, read once: the album runs that way, like the strip.
    const rtl = useMemo(() => isRtl(), []);
    /** A sideways move on screen, in the reading direction (positive towards the end of the line). */
    const along = (mx: number) => (rtl ? -mx : mx);
    /** How far the album follows a finger now; null while no finger moves it. */
    const [dx, setDx] = useState<number | null>(null);
    const press = useRef<Press | null>(null);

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
            setView(v => {
                const from = albumIndex(v.at, count);
                const to = albumIndex(from + step, count);
                return to === from ? v : { at: to, cut: false };
            });
        };
        strip.addEventListener('wheel', onWheel, { passive: false });
        return () => strip.removeEventListener('wheel', onWheel);
    }, [count]);

    // An arrow that went away at the end of the album took the focus with it: keep it in the viewer.
    useEffect(() => {
        const dialog = dialogRef.current;
        if (dialog && !dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true });
    }, [at]);

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (!many || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        const key = inlineArrow(e.key, dialogRef.current);
        const step = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
        if (step) { e.preventDefault(); go(at + step); }
        else if (e.key === 'Home') { e.preventDefault(); go(0); }
        else if (e.key === 'End') { e.preventDefault(); go(count - 1); }
    };

    // A finger (or a stylus) swipes; a mouse has the arrows. The album follows
    // the finger once it has moved further sideways than up or down.
    const onPointerDown = (e: React.PointerEvent) => {
        if (!many || e.pointerType === 'mouse' || !e.isPrimary) return;
        // A first finger again means the last one is gone, though its lift
        // never reached the stage: it no longer holds the album.
        if (press.current?.following) setDx(null);
        press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, moved: 0, following: false };
    };
    const onPointerMove = (e: React.PointerEvent) => {
        const p = press.current;
        if (!p || p.id !== e.pointerId) return;
        const mx = e.clientX - p.x, my = e.clientY - p.y;
        if (!p.following) {
            if (Math.abs(my) > SWIPE_START_PX && Math.abs(my) > Math.abs(mx)) { press.current = null; return; }
            if (Math.abs(mx) <= SWIPE_START_PX) return;
            p.following = true;
            // A cut to here is over: the next move slides.
            setView(v => (v.cut ? { ...v, cut: false } : v));
            try { stageRef.current?.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer has nothing to capture */ }
        }
        p.moved = mx;
        setDx(albumOffset(mx, along(mx), at, count));
    };
    // The finger lifted: the album turns if the swipe went far or fast enough.
    const onPointerUp = (e: React.PointerEvent) => {
        const p = press.current;
        if (!p || p.id !== e.pointerId) return;
        press.current = null;
        if (!p.following) return;
        const width = stageRef.current?.clientWidth || window.innerWidth;
        const step = swipeStep(along(p.moved), e.timeStamp - p.t, width);
        setDx(null);
        if (step) go(at + step);
    };
    // The browser took the finger (a second one began a pinch, the system
    // claimed the gesture): the album springs back and turns nothing.
    const onPointerCancel = (e: React.PointerEvent) => {
        if (press.current?.id !== e.pointerId) return;
        press.current = null;
        setDx(null);
    };
    // A touch screen holds a finger on the picture it landed on; taking it
    // over for the stage makes the picture lose it, and that event bubbles
    // here. Only the stage itself losing the finger ends the swipe, and it
    // comes after a lift, so here it is a finger taken away.
    const onLostCapture = (e: React.PointerEvent) => {
        if (e.target === e.currentTarget) onPointerCancel(e);
    };

    // The footer's height comes off the picture's, whatever it wraps to.
    const footerRef = useRef<HTMLDivElement>(null);
    const [footerHeight, setFooterHeight] = useState(0);
    useLayoutEffect(() => {
        const el = footerRef.current;
        if (!el) { setFooterHeight(0); return; }
        const measure = () => setFooterHeight(el.offsetHeight);
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, [at]);

    const offset = (rtl ? 1 : -1) * at * 100;
    // The pictures either side of the one shown are ready for a swipe; the rest wait.
    const near = (i: number) => Math.abs(i - at) <= 1;
    const maxHeight = `calc(100dvh - ${many ? '8.75rem' : '4.75rem'} - ${footerHeight}px - var(--safe-top) - var(--safe-bottom))`;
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
                    // Always on solid black, whatever the theme: `dark` gives
                    // the controls their dark-surface colours inside it. A see-
                    // through black showed the chat's white pictures behind as
                    // grey smudges above the one in view, and turned grey over
                    // the light theme.
                    // The safe-area padding keeps ✕ out from under a notch.
                    // `--side` is the room the arrows take at each side: on a
                    // screen with a mouse, and only for an album.
                    className={cx(
                        'dark fixed inset-0 z-[58] flex flex-col bg-black outline-none safe-p-0 [--side:0rem]',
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
                    <div className="flex shrink-0 items-center gap-2 ps-4 pe-2 py-2 text-white" {...backdrop}>
                        {/* For an album, read out whole as it changes: "2 of 3", then the picture's name. */}
                        <div className="min-w-0 me-auto" aria-live={many ? 'polite' : undefined} aria-atomic={many ? true : undefined}>
                            {many && (
                                <p className="text-sm font-semibold tabular-nums">
                                    {t("{{n}} of {{total}}", { n: num(at + 1), total: num(items.length) })}
                                </p>
                            )}
                            <h2 id={titleId} className={cx('truncate', many ? 'text-xs text-white/75' : 'text-sm font-medium')} title={current.name}>
                                {current.name}
                            </h2>
                        </div>
                        {/* A switch with its word: a bare tag icon told
                            nobody what it did. Pressed, it takes the marks'
                            own yellow, so it reads as the thing it shows. */}
                        {!!current.marks?.length && (
                            <Button
                                aria-pressed={marksShown}
                                title={t("Show marks on the photo")}
                                className={marksShown ? MARKS_ON : undefined}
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
                                label={t("Download")}
                                icon={<Download className="w-5 h-5" aria-hidden="true" />}
                            />
                        )}
                        <IconButton
                            label={t("Close")}
                            icon={<X className="w-5 h-5" aria-hidden="true" />}
                            onClick={onClose}
                        />
                    </div>

                    <div
                        ref={stageRef}
                        // An album keeps a sideways finger for its swipe; one
                        // picture leaves every gesture to the browser (pan a
                        // zoomed screenshot).
                        className={cx('relative min-h-0 flex-1 overflow-hidden', many && '[touch-action:pan-y_pinch-zoom]')}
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
                                        <MarkedImage
                                            src={a.src}
                                            alt={a.alt || a.name}
                                            width={a.width}
                                            height={a.height}
                                            box={i === start ? box : null}
                                            label={i === start ? label ?? undefined : undefined}
                                            marks={marksShown ? a.marks : null}
                                            maxWidth="calc(100vw - 2rem - 2 * var(--side) - var(--safe-left) - var(--safe-right))"
                                            maxHeight={maxHeight}
                                            className="rounded-lg select-none"
                                        />
                                    )}
                                </div>
                            ))}
                        </div>
                        {many && at > 0 && (
                            <IconButton
                                variant="subtle"
                                label={t("Previous photo")}
                                icon={<ChevronLeft className="h-6 w-6 rtl:-scale-x-100" aria-hidden="true" />}
                                onClick={() => go(at - 1)}
                                className="absolute start-2 top-1/2 hidden -translate-y-1/2 can-hover:inline-flex"
                            />
                        )}
                        {many && at < count - 1 && (
                            <IconButton
                                variant="subtle"
                                label={t("Next photo")}
                                icon={<ChevronRight className="h-6 w-6 rtl:-scale-x-100" aria-hidden="true" />}
                                onClick={() => go(at + 1)}
                                className="absolute end-2 top-1/2 hidden -translate-y-1/2 can-hover:inline-flex"
                            />
                        )}
                    </div>

                    {current.footer && (
                        // Its padding is backdrop, as anywhere beside the picture; its line of words is not.
                        <div ref={footerRef} data-viewer-footer className="shrink-0 px-4 pb-3 text-center text-sm leading-6 text-white/80" {...backdrop}>
                            {current.footer}
                        </div>
                    )}

                    {many && (
                        // Scrolls sideways, the lit thumbnail in the middle: half
                        // the strip's width of room at each end lets the first and
                        // the last reach it, and it settles with a thumbnail there.
                        // A tap below the thumbnails closes, as anywhere beside the picture.
                        <div
                            ref={stripRef}
                            data-album-strip
                            className="shrink-0 snap-x snap-mandatory overflow-x-auto px-4 pb-3 pt-1 [scrollbar-width:none]"
                            onScroll={onStripScroll}
                            {...stripHand}
                        >
                            <div className="flex w-max gap-1.5 px-[50%]" role="group" aria-label={albumLabel ?? t("Photos in this message")}>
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
