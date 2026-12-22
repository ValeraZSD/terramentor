import { CSSProperties, useEffect, useRef, useState } from 'react';
import { LABEL_PX, detailOf, guessedWidth, joinMarks, labelSpots, markAir, markLine, type Detail, type ImageMark, type LabelSpot, type Outline } from '../../utils/markLayout';

export type { ImageBox, ImageMark } from '../../utils/markLayout';

/** A label's letters in px at the usual interface scale; "Larger text" (index.css) makes them larger. */
const labelSize = () => 16 * (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--text-xs')) || 0.75);
let pen: CanvasRenderingContext2D | null | undefined;
/** A label's width, measured in the page's own font, at the size and spacing the learner set: capitals and wide letters take far more than the guess, and a label given too little is cut. */
function measuredWidth(label: string): number {
    if (pen === undefined) pen = document.createElement('canvas').getContext('2d');
    // The text spacing settings (index.css) reach the label too.
    const size = labelSize();
    const page = getComputedStyle(document.getElementById('root') ?? document.body);
    const spaced = (value: string) => (parseFloat(value) || 0) / (parseFloat(page.fontSize) || 16) * size;
    const air = [...label].length * spaced(page.letterSpacing) + (label.split(' ').length - 1) * spaced(page.wordSpacing);
    if (!pen) return guessedWidth(label) * size / 12 + air;
    pen.font = `500 ${size}px ${page.fontFamily}`;
    return Math.ceil(pen.measureText(label).width + air);
}

/** The detail of the pictures seen last, by address: the viewer opens one with its names where the page had them. */
const details = new Map<string, Detail | null>();
/** Read once from a small copy; a picture the page may not read (another site's) has none. */
function readDetail(img: HTMLImageElement, src: string) {
    if (details.has(src)) return;
    let detail: Detail | null = null;
    try {
        const w = 96, h = Math.max(2, Math.min(384, Math.round(w * img.naturalHeight / img.naturalWidth)));
        const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
        const pen = canvas.getContext('2d', { willReadFrequently: true });
        if (pen) { pen.drawImage(img, 0, 0, w, h); detail = detailOf(pen.getImageData(0, 0, w, h).data, w, h); }
    } catch { /* placed without it */ }
    if (details.size >= 60) details.delete(details.keys().next().value as string);
    details.set(src, detail);
}

/**
 * One boxed part with its label. The line runs AROUND the part, never over it
 * (inside it only where the picture ends, and half of a wall it shares). The viewer zooms the picture by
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
function Mark({ label, outline: { box, out }, spot, line, alone, words }: { label?: string | null; outline: Outline; spot: LabelSpot; line: number; alone: boolean; words: boolean }) {
    const air = markAir(line);
    // No air on a side with a wall or the picture's edge.
    const pad = out.map(o => (o > line ? air : 0));
    const side = (k: 0 | 1) => `calc(${(box[k + 2] - box[k]) * 100}% * var(--mark-zoom, 1) + ${out[k] + out[k + 2] - 2 * line - pad[k] - pad[k + 2]}px)`;
    const beside = `calc(100% + ${line + 1}px)`;
    const level = spot.v === 'top' || spot.v === 'bottom';
    const apart = spot.h === 'before' || spot.h === 'after';
    // Counted from the line's outside.
    const along = `calc(${-line}px - ${spot.slid})`;
    const place: CSSProperties = {
        ...(apart ? { [spot.h === 'before' ? 'right' : 'left']: beside } : { [spot.h]: along }),
        ...(level ? { [spot.v]: -line } : { [spot.v === 'above' ? 'bottom' : 'top']: beside }),
    };
    return (
        <span
            aria-hidden="true"
            {...(words ? {} : { 'data-marked-box': true })}
            className={`absolute box-content rounded-md border-solid ${words ? 'border-transparent forced-color-adjust-none pointer-events-none' : 'border-accent'}`}
            style={{
                borderWidth: line,
                padding: `${pad[1]}px ${pad[2]}px ${pad[3]}px ${pad[0]}px`,
                // The white rim shows the line on a dark photo, its own colour on a
                // light one. One part alone also dims the rest of the picture;
                // several would each dim the others.
                boxShadow: words ? undefined : `0 0 0 1px rgba(255,255,255,0.9)${alone ? ', 0 0 0 calc(9999px * var(--mark-zoom, 1)) rgba(15,23,42,0.16)' : ''}`,
                left: `${box[0] * 100}%`,
                top: `${box[1] * 100}%`,
                width: side(0),
                height: side(1),
                transform: `scale(calc(1 / var(--mark-zoom, 1))) translate(${-out[0]}px, ${-out[1]}px)`,
                transformOrigin: '0 0',
            }}
        >
            {words && label && (
                <span
                    dir="auto"
                    className="absolute truncate rounded-md bg-accent px-1.5 py-0.5 text-xs font-medium text-white"
                    style={{ maxWidth: spot.max, ...place }}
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
    // One weight on one picture, the smallest part's.
    const line = Math.min(...(marks ?? []).map(m => markLine(m.box, drawn)));
    const outlines = marks?.length ? joinMarks(marks.map(m => m.box), drawn, line) : [];
    const spots = marks?.length ? labelSpots(marks.map((m, i) => ({ ...m, box: outlines[i].box })), drawn, {
        rem: drawn?.rem, widthOf: measuredWidth, high: drawn ? labelSize() * 4 / 3 + 4 : LABEL_PX, outs: outlines.map(o => o.out), detail: details.get(src),
    }) : [];
    return (
        // A picture is not mirrored in right to left, so the box's position is
        // in the picture's own left-to-right space; the label reads its own way.
        <span ref={frameRef} data-marked-frame dir="ltr" className={`relative block overflow-hidden ${className}`} style={frame}>
            <img
                src={src}
                alt={alt}
                draggable={false}
                decoding={atOnce ? 'sync' : undefined}
                onLoad={e => {
                    if (marked) readDetail(e.currentTarget, src);
                    setLoaded({ src, w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
                }}
                onError={() => setFailed(src)}
                className={w && h ? 'absolute inset-0 block w-full h-full' : 'block max-w-full h-auto'}
                style={w && h ? undefined : { maxHeight }}
            />
            {[false, true].map(words => marks?.map((m, i) => (!words || m.label) && <Mark key={`${words}${i}`} label={m.label} outline={outlines[i]} spot={spots[i]} line={line} alone={marks.length === 1} words={words} />))}
        </span>
    );
}
