import { CSSProperties, useEffect, useRef, useState } from 'react';

/** A box in fractions of the picture: `[x0, y0, x1, y1]`. */
export type ImageBox = [number, number, number, number];

/** A part of a picture, boxed, with the few words drawn beside the box. */
export interface ImageMark { box: ImageBox; label?: string | null }

/** The label's height above the box, gap included, in px at the usual text size (text-xs + padding). */
const LABEL_ROOM_PX = 26;

/** What hiding a whole part costs a label's place, in px of picture covered. */
const PART_HIDDEN = 1500;

/** Where a box's label stands: above the box, under it or inside its top edge; from which end it hangs, how far it is slid back past that end to stay on the picture, how wide it may be. */
export interface LabelSpot { at: 'above' | 'below' | 'inside'; right: boolean; slid: string; max: string }

/** A label's width in px at the usual text size, guessed from its letters: about 6 each, a CJK one the full 12. */
const guessedWidth = (label: string) => [...label].reduce((sum, c) => sum + (c > '\u2e7f' ? 12 : 6), 0);
let pen: CanvasRenderingContext2D | null | undefined;
/** The same, measured in the page's own font, at the size and spacing the learner set: capitals and wide letters take far more than the guess, and a label given too little is cut. */
function measuredWidth(label: string): number {
    if (pen === undefined) pen = document.createElement('canvas').getContext('2d');
    // "Larger text" and the text spacing settings (index.css) reach the label too.
    const size = 16 * (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--text-xs')) || 0.75);
    const page = getComputedStyle(document.getElementById('root') ?? document.body);
    const spaced = (value: string) => (parseFloat(value) || 0) / (parseFloat(page.fontSize) || 16) * size;
    const air = [...label].length * spaced(page.letterSpacing) + (label.split(' ').length - 1) * spaced(page.wordSpacing);
    if (!pen) return guessedWidth(label) * size / 12 + air;
    pen.font = `500 ${size}px ${page.fontFamily}`;
    return Math.ceil(pen.measureText(label).width + air);
}

/** How much of `a` lies on `b`, both in px. */
const shared = (a: ImageBox, b: ImageBox) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

/**
 * A place for each box's label, on a picture drawn `w` by `h` px: above the
 * box, else under it, else inside its top edge, hanging from either end and
 * slid along where the picture ends before its words do. The
 * one that stays on the picture and covers the least of the boxes, of the
 * labels already placed and of what lies between the boxes (the thing whose
 * parts they are: a name on a bird's face hides the bird) or just above and
 * below them, so it points away from the rest; never wider than its room.
 * `rem` is the page's text size (16 px, times the interface scale): labels grow with it.
 */
export function labelSpots(marks: ImageMark[], size: { w: number; h: number } | null, rem = 16, widthOf = guessedWidth): LabelSpot[] {
    // Measured in the label's own terms, so its numbers hold at every text size.
    const drawn = size && { w: size.w * 16 / rem, h: size.h * 16 / rem };
    if (!drawn || drawn.w <= 0 || drawn.h <= 0) return marks.map(({ box }) => ({ at: box[1] < 0.08 ? 'inside' : 'above', right: box[0] > 0.5, slid: '0rem', max: '16rem' }));
    const boxes = marks.map(({ box }): ImageBox => [box[0] * drawn.w, box[1] * drawn.h, box[2] * drawn.w, box[3] * drawn.h]);
    const between: ImageBox = [Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])) - LABEL_ROOM_PX, Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3])) + LABEL_ROOM_PX];
    // Every place each label could take, with what it covers whatever the others do.
    const choices = marks.map(({ label }, i) => {
        const [x0, y0, x1, y1] = boxes[i];
        // Its words and its padding, a pixel to spare on each side.
        const wants = Math.min(256, widthOf(label ?? '') + 14);
        const w = Math.min(wants, Math.max(0, drawn.w - 8));
        const all: { cost: number; spot: LabelSpot; place: ImageBox }[] = [];
        // The end with more room first: at an equal cost it stays.
        for (const right of x1 > drawn.w - x0 ? [true, false] : [false, true]) {
            const end = right ? x1 : drawn.w - x0;
            const slid = Math.max(0, w + 4 - end);
            const room = Math.max(0, Math.floor(end + slid) - 4);
            const x = right ? x1 + slid - w : x0 - slid;
            for (const at of ['above', 'below', 'inside'] as const) {
                const y = at === 'above' ? y0 - LABEL_ROOM_PX : at === 'below' ? y1 : y0;
                if (at !== 'inside' && (y < 0 || y + LABEL_ROOM_PX > drawn.h)) continue;
                const place: ImageBox = [x, y, x + w, y + LABEL_ROOM_PX];
                // By the share of a part it hides: a corner of a large one matters less than all of a small one.
                const cost = boxes.reduce((sum, b) => sum + PART_HIDDEN * shared(place, b) / Math.max(1, (b[2] - b[0]) * (b[3] - b[1])), 0)
                    + shared(place, between) / 4
                    // Words cut short cost as much as what they would have covered.
                    + (wants - w) * LABEL_ROOM_PX * 2;
                all.push({ cost, spot: { at, right, slid: `${slid / 16}rem`, max: `min(16rem, ${room / 16}rem)` }, place });
            }
        }
        return label ? all : all.slice(0, 1);
    });
    // Weighed together (three parts at most, six places each): one at a time,
    // the first takes the spot the next one needs. A pixel's worth is a tie.
    let best = Infinity;
    let spots: LabelSpot[] = [];
    const settle = (taken: typeof choices[number], cost: number) => {
        if (cost > best - 1) return;
        const next = choices[taken.length];
        if (!next) { best = cost; spots = taken.map(c => c.spot); return; }
        for (const c of next) {
            const over = marks[taken.length].label ? taken.reduce((sum, o, i) => sum + (marks[i].label ? 4 * shared(c.place, o.place) : 0), 0) : 0;
            settle([...taken, c], cost + (marks[taken.length].label ? c.cost + over : 0));
        }
    };
    settle([], 0);
    return spots;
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
 *
 * Drawn twice, its line and then its `words`: all the words lie over all the
 * lines, so no part's line runs through the name of another. The words' own
 * line is transparent, in forced colours too, and never `visibility`: the
 * viewer empties a photo's place with that, names included.
 */
function Mark({ mark: { box, label }, spot, line, alone, words }: { mark: ImageMark; spot: LabelSpot; line: number; alone: boolean; words: boolean }) {
    const [inLeft, inTop, inRight, inBottom] = [box[0] < AT_EDGE, box[1] < AT_EDGE, box[2] > 1 - AT_EDGE, box[3] > 1 - AT_EDGE].map(Number);
    const air = line < 3 ? SMALL_PART_AIR_PX : 0;
    const out = line + air;
    const side = (share: number, inside: number) => `calc(${share * 100}% * var(--mark-zoom, 1) - ${inside * out}px)`;
    return (
        <span
            aria-hidden="true"
            {...(words ? {} : { 'data-marked-box': true })}
            className={`absolute box-content rounded-md border-solid ${words ? 'border-transparent forced-color-adjust-none pointer-events-none' : 'border-accent'}`}
            style={{
                borderWidth: line,
                padding: air,
                // The white rim shows the line on a dark photo, its own colour on a
                // light one. One part alone also dims the rest of the picture;
                // several would each dim the others.
                boxShadow: words ? undefined : `0 0 0 1px rgba(255,255,255,0.9)${alone ? ', 0 0 0 calc(9999px * var(--mark-zoom, 1)) rgba(15,23,42,0.16)' : ''}`,
                left: `${box[0] * 100}%`,
                top: `${box[1] * 100}%`,
                width: side(box[2] - box[0], inLeft + inRight),
                height: side(box[3] - box[1], inTop + inBottom),
                transform: `scale(calc(1 / var(--mark-zoom, 1))) translate(${(inLeft - 1) * out}px, ${(inTop - 1) * out}px)`,
                transformOrigin: '0 0',
            }}
        >
            {words && label && (
                <span
                    dir="auto"
                    className="absolute truncate rounded-md bg-accent px-1.5 py-0.5 text-xs font-medium text-white"
                    style={{
                        maxWidth: spot.max,
                        // Flush with the line's outside; one slid along counts from the part itself.
                        [spot.right ? 'right' : 'left']: parseFloat(spot.slid) > 0 ? `calc(${air}px - ${spot.slid})` : -line,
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
    const spots = marks?.length ? labelSpots(marks, drawn, drawn?.rem, measuredWidth) : [];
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
            {[false, true].map(words => marks?.map((m, i) => (!words || m.label) && <Mark key={`${words}${i}`} mark={m} spot={spots[i]} line={line} alone={marks.length === 1} words={words} />))}
        </span>
    );
}
