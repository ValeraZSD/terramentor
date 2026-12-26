import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { useStore, themeKeyOf } from '../store';
import { motionReduced } from '../utils/accessibility';
import { createRing, isDarkCard, ringHeight, ringRadius, RING_END, RING_TOP, type Box, type Rgb } from '../utils/checkRing';

/** The question's progress bar as it stood when the check was sent: what the
 *  ring grows out of. `shown`: it has, so nothing plays it again. */
export interface RingStart { bar: Box; fill: Rgb; shown: boolean }

const rgbOf = (value: string): Rgb | null => {
    const n = value.match(/[\d.]+/g)?.slice(0, 3).map(Number);
    return n?.length === 3 ? (n as Rgb) : null;
};
const remPx = () => (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16;

/** Read off the page just before the result replaces the question. */
export function ringStartOf(track: HTMLElement | null, dialog: HTMLElement | null): RingStart | null {
    const bar = track?.firstElementChild;
    if (!bar || !dialog) return null;
    const b = bar.getBoundingClientRect(), d = dialog.getBoundingClientRect();
    const fill = rgbOf(getComputedStyle(bar.firstElementChild ?? bar).backgroundColor);
    return fill && b.width ? { bar: { x: b.x - d.x, y: b.y - d.y, w: b.width, h: b.height }, fill, shown: false } : null;
}

/**
 * The result of a mastery check as a ring, one piece per question that counted
 * (`utils/checkRing.ts` draws it). A pass bends out of the question's own
 * progress bar, once; not passed, motion off, a question reported afterwards
 * and a resized window draw the finished picture. First in the dialog's
 * scrolling body, whose top padding is `RING_TOP`. The words beside it say
 * everything it shows, so it is hidden from a screen reader.
 */
export default function CheckRing({ results, passed, start, dialog, body, children }: {
    results: boolean[];
    passed: boolean;
    start: RingStart | null;
    dialog: RefObject<HTMLElement | null>;
    body: RefObject<HTMLElement | null>;
    /** What stands inside the ring. */
    children?: ReactNode;
}) {
    const host = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const themeKey = useStore(s => themeKeyOf(s.theme, s.pageTint));
    const key = results.map(Number).join('');

    useLayoutEffect(() => {
        const el = canvas.current, box = host.current, frame = dialog.current, scroller = body.current;
        const ctx = el?.getContext('2d');
        if (!el || !box || !frame || !scroller || !ctx) return;
        const scene = () => {
            const rem = remPx(), at = box.getBoundingClientRect(), d = frame.getBoundingClientRect(), s = scroller.getBoundingClientRect();
            const width = scroller.clientWidth || s.width, phone = d.width < 480 * rem, height = ringHeight(phone) * rem;
            const dpr = Math.min(3, window.devicePixelRatio || 1);
            // The words inside grow with the ring, so by the dialog's width too.
            box.toggleAttribute('data-wide', !phone);
            box.style.height = `${(2 * ringRadius(phone)) / 16}rem`;
            el.width = Math.round(width * dpr);
            el.height = Math.round(height * dpr);
            Object.assign(el.style, { left: `${s.x - at.x}px`, top: `${-RING_TOP * rem}px`, width: `${width}px`, height: `${height}px` });
            const card = rgbOf(getComputedStyle(frame).backgroundColor) ?? [255, 255, 255];
            const accent = rgbOf(getComputedStyle(box).getPropertyValue('--accent-rgb')) ?? [3, 105, 161];
            const bar = start?.bar;
            return createRing(ctx, {
                results: [...key].map(v => v === '1'), passed, phone, card, accent,
                dark: isDarkCard(card),
                fill: start?.fill ?? accent,
                width: width / rem,
                centre: (at.x - s.x + at.width / 2) / rem,
                scale: dpr * rem,
                bar: bar
                    ? { x: (d.x + bar.x - s.x) / rem, y: (d.y + bar.y - at.y) / rem + RING_TOP, w: bar.w / rem, h: bar.h / rem }
                    : { x: 24, y: 41, w: width / rem - 48, h: 8 },
            });
        };
        let ring = scene(), frameId = 0, seen = scroller.clientWidth;
        const settle = () => { cancelAnimationFrame(frameId); frameId = 0; ring.draw(RING_END); };
        if (passed && start && !start.shown && !motionReduced()) {
            let from: number | null = null;
            const step = (now: number) => {
                // The clock starts at the first frame on screen, not at the
                // press, so a slow first paint costs no part of the movement.
                from ??= now;
                const t = (now - from) / 1000;
                if (t > 0) start.shown = true;
                if (t >= RING_END) { settle(); return; }
                ring.draw(t);
                frameId = requestAnimationFrame(step);
            };
            ring.draw(0);
            frameId = requestAnimationFrame(step);
        } else {
            if (start) start.shown = true;
            settle();
        }
        if (typeof ResizeObserver === 'undefined') return () => cancelAnimationFrame(frameId);
        const watch = new ResizeObserver(() => {
            if (scroller.clientWidth === seen) return;
            seen = scroller.clientWidth;
            ring = scene();
            settle();
        });
        watch.observe(scroller);
        return () => { watch.disconnect(); cancelAnimationFrame(frameId); };
    }, [key, passed, start, dialog, body, themeKey]);

    return (
        <div ref={host} className="group relative flex items-center justify-center" style={{ height: `${(2 * ringRadius(true)) / 16}rem` }}>
            <canvas ref={canvas} aria-hidden="true" className="pointer-events-none absolute" />
            {children}
        </div>
    );
}
