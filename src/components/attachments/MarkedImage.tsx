import { CSSProperties, useEffect, useRef, useState } from 'react';

/** A box in fractions of the picture: `[x0, y0, x1, y1]`. */
export type ImageBox = [number, number, number, number];

/** A part of a picture, boxed, with the few words drawn beside the box. */
export interface ImageMark { box: ImageBox; label?: string | null }

/** The label's height above the box, gap included, in px at the usual text size (text-xs + padding). */
const LABEL_ROOM_PX = 26;

/** Where a box's label stands: above the box, under it or inside its top edge; from which end it hangs, how wide it may be. */
export interface LabelSpot { at: 'above' | 'below' | 'inside'; right: boolean; max: string }

/** How much of `a` lies on `b`, both in px. */
const shared = (a: ImageBox, b: ImageBox) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

/**
 * A place for each box's label, on a picture drawn `w` by `h` px: above the
 * box, else under it, else inside its top edge, hanging from either end. The
 * one that stays on the picture and covers the least of the boxes, of the
 * labels already placed and of what lies between the boxes (the thing whose
 * parts they are: a name on a bird's face hides the bird) or just above and
 * below them, so it points away from the rest; never wider than its room.
 * `rem` is the page's text size (16 px, times the interface scale): labels grow with it.
 */
export function labelSpots(marks: ImageMark[], size: { w: number; h: number } | null, rem = 16): LabelSpot[] {
    // Measured in the label's own terms, so its numbers hold at every text size.
    const drawn = size && { w: size.w * 16 / rem, h: size.h * 16 / rem };
    if (!drawn || drawn.w <= 0 || drawn.h <= 0) return marks.map(({ box }) => ({ at: box[1] < 0.08 ? 'inside' : 'above', right: box[0] > 0.5, max: '16rem' }));
    const boxes = marks.map(({ box }): ImageBox => [box[0] * drawn.w, box[1] * drawn.h, box[2] * drawn.w, box[3] * drawn.h]);
    const between: ImageBox = [Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])) - LABEL_ROOM_PX, Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3])) + LABEL_ROOM_PX];
    const labels: ImageBox[] = [];
    return marks.map(({ label }, i) => {
        const [x0, y0, x1, y1] = boxes[i];
        let best: { cost: number; spot: LabelSpot; place: ImageBox } | null = null;
        // The end with more room first: at an equal cost it stays.
        for (const right of x1 > drawn.w - x0 ? [true, false] : [false, true]) {
            const room = Math.max(0, Math.floor(right ? x1 : drawn.w - x0) - 4);
            // The width guessed from the label's length.
            const wants = Math.min(256, (label?.length ?? 0) * 7 + 14);
            const w = Math.min(wants, room);
            const x = right ? x1 - w : x0;
            for (const at of ['above', 'below', 'inside'] as const) {
                const y = at === 'above' ? y0 - LABEL_ROOM_PX : at === 'below' ? y1 : y0;
                if (at !== 'inside' && (y < 0 || y + LABEL_ROOM_PX > drawn.h)) continue;
                const place: ImageBox = [x, y, x + w, y + LABEL_ROOM_PX];
                const cost = boxes.reduce((sum, b) => sum + shared(place, b), 0)
                    + labels.reduce((sum, l) => sum + 4 * shared(place, l), 0)
                    + shared(place, between) / 4
                    // Words cut short cost as much as what they would have covered.
                    + (wants - w) * LABEL_ROOM_PX * 2;
                if (!best || cost < best.cost) best = { cost, spot: { at, right, max: `min(16rem, ${room / 16}rem)` }, place };
            }
        }
        if (label) labels.push(best!.place);
        return best!.spot;
    });
}

/** A part drawn smaller than this (px, its short side) gets the thinner line: the full one weighs more than what it points at. */
const SMALL_PART_PX = 48;
/** The line's width in px, for a box on a picture drawn `w` by `h`. */
export function markLine([x0, y0, x1, y1]: ImageBox, drawn: { w: number; h: number } | null): number {
    return drawn && Math.min((x1 - x0) * drawn.w, (y1 - y0) * drawn.h) < SMALL_PART_PX ? 2 : 3;
}
/** The air between a small part and its line (px): a line laid right against it crowds what it points at. */
const SMALL_PART_AIR_PX = 3;
/** Closer to the picture's edge than this share, the line has no room outside the part. */
const AT_EDGE = 0.01;

/**
 * One boxed part with its label. The line runs AROUND the part, never over it
 * (inside it only where the picture ends). The viewer zooms the picture by
 * `--mark-zoom`: the box is laid out that much larger and drawn that much
 * smaller, so its line, rim and words keep their size on the screen. Dividing
 * the widths instead made the line grow: a browser rounds a border thinner
 * than a pixel up to one, and the zoom then multiplied it.
 */
function Mark({ mark: { box, label }, spot, line, alone }: { mark: ImageMark; spot: LabelSpot; line: number; alone: boolean }) {
    const [inLeft, inTop, inRight, inBottom] = [box[0] < AT_EDGE, box[1] < AT_EDGE, box[2] > 1 - AT_EDGE, box[3] > 1 - AT_EDGE].map(Number);
    const air = line < 3 ? SMALL_PART_AIR_PX : 0;
    const out = line + air;
    const side = (share: number, inside: number) => `calc(${share * 100}% * var(--mark-zoom, 1) - ${inside * out}px)`;
    return (
        <span
            aria-hidden="true"
            data-marked-box
            className="absolute box-content rounded-md border-solid border-accent"
            style={{
                borderWidth: line,
                padding: air,
                // The white rim shows the line on a dark photo, its own colour on a
                // light one. One part alone also dims the rest of the picture;
                // several would each dim the others.
                boxShadow: `0 0 0 1px rgba(255,255,255,0.9)${alone ? ', 0 0 0 calc(9999px * var(--mark-zoom, 1)) rgba(15,23,42,0.16)' : ''}`,
                left: `${box[0] * 100}%`,
                top: `${box[1] * 100}%`,
                width: side(box[2] - box[0], inLeft + inRight),
                height: side(box[3] - box[1], inTop + inBottom),
                transform: `scale(calc(1 / var(--mark-zoom, 1))) translate(${(inLeft - 1) * out}px, ${(inTop - 1) * out}px)`,
                transformOrigin: '0 0',
            }}
        >
            {label && (
                <span
                    dir="auto"
                    className="absolute truncate rounded-md bg-accent px-1.5 py-0.5 text-xs font-medium text-white"
                    style={{
                        maxWidth: spot.max,
                        [spot.right ? 'right' : 'left']: -line,
                        ...(spot.at === 'inside' ? { top: 0 } : { [spot.at === 'above' ? 'bottom' : 'top']: `calc(100% + ${line + 1}px)` }),
                    }}
                >
                    {label}
                </span>
            )}
        </span>
    );
}

/**
 * A picture with parts of it boxed (`marks`), each box drawn in fractions of
 * the PICTURE. So the element a box is positioned in must be
 * exactly the picture: a frame wider or taller than it (an `<img>` capped in
 * height keeps its width and letterboxes the picture inside) puts the box
 * beside what it marks. The frame is therefore sized here, from the picture's
 * own shape, as the smallest of its natural width, the room it is given and
 * the width at which it reaches its height cap; never left to `object-contain`.
 *
 * `maxWidth` and `maxHeight` are CSS lengths. The shape comes from the stored
 * width and height until the file has loaded, then from the file.
 */
export default function MarkedImage({ src, width, height, marks, maxWidth = '100%', maxHeight, alt = '', className = '', atOnce = false }: {
    src: string;
    width?: number | null;
    height?: number | null;
    marks?: ImageMark[] | null;
    maxWidth?: string;
    maxHeight: string;
    alt?: string;
    className?: string;
    /** Drawn in the frame it appears in, never an empty one first (the page has just shown the same file). */
    atOnce?: boolean;
}) {
    const marked = !!marks?.length;
    const [loaded, setLoaded] = useState<{ src: string; w: number; h: number } | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const frameRef = useRef<HTMLSpanElement>(null);
    const [drawn, setDrawn] = useState<{ w: number; h: number; rem: number } | null>(null);
    useEffect(() => {
        const el = frameRef.current;
        if (!el || !marked) return;
        const measure = () => setDrawn({ w: el.clientWidth, h: el.clientHeight, rem: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16 });
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, [marked]);
    // The file's own shape once it has loaded: a stored size that disagrees
    // with the pixels (an orientation the server did not read) must not skew
    // the box. Both numbers come from one source, never one from each.
    const own = loaded?.src === src && loaded.w > 0 && loaded.h > 0 ? loaded : null;
    const w = own ? own.w : width;
    const h = own ? own.h : height;
    const frame: CSSProperties = w && h
        ? { width: `min(${maxWidth}, ${w}px, calc(${maxHeight} * ${w / h}))`, aspectRatio: `${w} / ${h}` }
        // Shape not known yet: the picture sizes itself until it loads.
        : { maxWidth, maxHeight };
    if (failed === src) {
        return (
            <span className={`flex items-center justify-center p-4 text-sm text-slate-500 dark:text-slate-400 ${className}`} style={{ ...frame, minHeight: '4rem' }}>
                {alt}
            </span>
        );
    }
    const spots = marks?.length ? labelSpots(marks, drawn, drawn?.rem) : [];
    // One weight on one picture, the smallest part's.
    const line = Math.min(...(marks ?? []).map(m => markLine(m.box, drawn)));
    return (
        // A picture is not mirrored in right to left, so the box's position is
        // in the picture's own left-to-right space; the label reads its own way.
        <span ref={frameRef} data-marked-frame dir="ltr" className={`relative block overflow-hidden ${className}`} style={frame}>
            <img
                src={src}
                alt={alt}
                draggable={false}
                decoding={atOnce ? 'sync' : undefined}
                onLoad={e => setLoaded({ src, w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                onError={() => setFailed(src)}
                className={w && h ? 'absolute inset-0 block w-full h-full' : 'block max-w-full h-auto'}
                style={w && h ? undefined : { maxHeight }}
            />
            {marks?.map((m, i) => <Mark key={i} mark={m} spot={spots[i]} line={line} alone={marks.length === 1} />)}
        </span>
    );
}
