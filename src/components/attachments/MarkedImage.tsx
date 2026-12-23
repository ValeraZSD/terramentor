import { CSSProperties, useLayoutEffect, useRef, useState } from 'react';
import { LABEL_PX, boundsOf, detailOf, guessedWidth, joinMarks, labelSpots, markLine, outlinePath, sizeOf, type Detail, type ImageMark, type LabelSpot, type Outline } from '../../utils/markLayout';
import type { PhotoMark } from '../../utils/photoMarks';
import PhotoMarks from '../PhotoMarks';
import CoverLayer from '../covers/CoverLayer';
import type { CardCovers } from '../../utils/covers';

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
 * The lines around the parts. Each runs AROUND its part, never over it, and
 * two that would cross are one line where they meet (`joinMarks`). They grow
 * with the picture as the viewer zooms it by `--mark-zoom`; how thick they are
 * does not. The white rims are drawn first, all of them, so none lies on
 * another part's line: a rim shows the line on a dark photo, its own colour on
 * a light one. One part alone also dims the rest of the picture; several
 * would each dim the others.
 */
function Lines({ outlines, size, line }: { outlines: Outline[]; size: { w: number; h: number }; line: number }) {
    const paths = outlines.map(o => outlinePath(o, size));
    const thick = (px: number): CSSProperties => ({ strokeWidth: `calc(${px}px / var(--mark-zoom, 1))` });
    return (
        <svg aria-hidden="true" viewBox={`0 0 ${size.w} ${size.h}`} preserveAspectRatio="none" fill="none" strokeLinejoin="round" className="absolute inset-0 h-full w-full pointer-events-none">
            {paths.length === 1 && <path data-marked-dim fillRule="evenodd" fill="rgba(15,23,42,0.16)" d={`M0 0H${size.w}V${size.h}H0Z${paths[0]}`} />}
            {paths.map((d, i) => <path key={`rim${i}`} d={d} stroke="rgba(255,255,255,0.9)" style={thick(line + 2)} />)}
            {paths.map((d, i) => <path key={i} data-marked-box d={d} className="stroke-accent" style={thick(line)} />)}
        </svg>
    );
}

/**
 * A part's name, beside its line. It stands in a box laid out larger by the
 * zoom and drawn smaller by it, so its words keep their size on the screen
 * while it stays at its line. All the names lie over all the lines, so no
 * part's line runs through the name of another. Never `visibility`: the viewer
 * empties a photo's place with that, names included.
 */
function Name({ label, outline, spot, line }: { label: string; outline: Outline; spot: LabelSpot; line: number }) {
    const [l, t, r, b] = boundsOf(outline);
    const side = (share: number) => `calc(${share * 100}% * var(--mark-zoom, 1))`;
    const beside = `calc(100% + ${line / 2 + 1}px)`;
    const level = spot.v === 'top' || spot.v === 'bottom';
    const apart = spot.h === 'before' || spot.h === 'after';
    // Counted from the line's outside.
    const place: CSSProperties = {
        ...(apart ? { [spot.h === 'before' ? 'right' : 'left']: beside } : { [spot.h]: `calc(${-line / 2}px - ${spot.slid})` }),
        ...(level ? { [spot.v]: -line / 2 } : { [spot.v === 'above' ? 'bottom' : 'top']: beside }),
    };
    return (
        <span
            aria-hidden="true"
            className="absolute forced-color-adjust-none pointer-events-none"
            style={{ left: `${l * 100}%`, top: `${t * 100}%`, width: side(r - l), height: side(b - t), transform: 'scale(calc(1 / var(--mark-zoom, 1)))', transformOrigin: '0 0' }}
        >
            <span
                dir="auto"
                className="absolute truncate rounded-md bg-accent px-1.5 py-0.5 text-xs font-medium text-white"
                style={{ maxWidth: spot.max, ...place }}
            >
                {label}
            </span>
        </span>
    );
}

/** What a card's picture has covered while it is open full screen. */
export interface CoverView { covers: CardCovers; flipped: boolean; lifted?: ReadonlySet<number> | 'all' }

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
 *
 * `photoMarks`: a lesson photo's own marks (`PhotoMarks`), drawn over it in the same frame.
 * `covers`: a card's covered parts, on the side it shows (`CoverLayer`).
 */
export default function MarkedImage({ src, width, height, marks, photoMarks, covers, maxWidth = '100%', maxHeight, alt = '', className = '', atOnce = false }: {
    src: string;
    width?: number | null;
    height?: number | null;
    marks?: ImageMark[] | null;
    photoMarks?: PhotoMark[] | null;
    covers?: CoverView | null;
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
    // Before it is painted: the lines are never seen at another size's width.
    useLayoutEffect(() => {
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
    const size = sizeOf(drawn, w && h ? h / w : 1);
    // One weight on one picture, the smallest part's.
    const line = Math.min(...(marks ?? []).map(m => markLine(m.box, size)));
    const outlines = marks?.length ? joinMarks(marks.map(m => m.box), size, line) : [];
    const spots = marks?.length ? labelSpots(marks, drawn, {
        rem: drawn?.rem, widthOf: measuredWidth, high: drawn ? labelSize() * 4 / 3 + 4 : LABEL_PX, line, outlines, detail: details.get(src),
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
                // A diagram with a clear background is drawn for a white page; on the viewer's black its labels are gone.
                className={`${covers ? 'bg-[rgb(var(--picture-page))] ' : ''}${w && h ? 'absolute inset-0 block w-full h-full' : 'block max-w-full h-auto'}`}
                style={w && h ? undefined : { maxHeight }}
            />
            {photoMarks && photoMarks.length > 0 && <PhotoMarks marks={photoMarks} />}
            {covers && <CoverLayer {...covers} />}
            {outlines.length > 0 && <Lines outlines={outlines} size={size} line={line} />}
            {marks?.map((m, i) => m.label && <Name key={i} label={m.label} outline={outlines[i]} spot={spots[i]} line={line} />)}
        </span>
    );
}
