import { CSSProperties, useEffect, useRef, useState } from 'react';

/** A box in fractions of the picture: `[x0, y0, x1, y1]`. */
export type ImageBox = [number, number, number, number];

/** A part of a picture, boxed, with the few words drawn beside the box. */
export interface ImageMark { box: ImageBox; label?: string | null }

/** The label's height above the box, gap included, in px (text-xs + padding). */
const LABEL_ROOM_PX = 26;

/** Where a box's label stands: inside its top edge or above it, from which end it hangs, how wide it may be. */
interface LabelSpot { inside: boolean; right: boolean; max: string }

/**
 * A place for each box's label. It sits on the box's top edge, or inside it
 * when the picture drawn this size has no room above the box or another box's
 * label is there already. It hangs from whichever end of the box leaves it
 * more of the picture, and is never wider than that.
 */
function labelSpots(marks: ImageMark[], drawn: { w: number; h: number } | null): LabelSpot[] {
    const taken: ImageBox[] = [];
    return marks.map(({ box, label }) => {
        if (!label || !drawn || drawn.w <= 0 || drawn.h <= 0) return { inside: box[1] < 0.08, right: box[0] > 0.5, max: '16rem' };
        const roomRight = (1 - box[0]) * drawn.w;
        const roomLeft = box[2] * drawn.w;
        const room = Math.max(0, Math.floor(Math.max(roomLeft, roomRight)) - 4);
        const right = roomLeft > roomRight;
        let inside = box[1] * drawn.h < LABEL_ROOM_PX;
        // In fractions of the picture, the width guessed from the label's length.
        const w = Math.min(256, room, label.length * 7 + 14) / drawn.w;
        const h = LABEL_ROOM_PX / drawn.h;
        const x = right ? box[2] - w : box[0];
        const place = (y: number): ImageBox => [x, y, x + w, y + h];
        const free = (b: ImageBox) => !taken.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
        if (!inside && !free(place(box[1] - h)) && free(place(box[1]))) inside = true;
        taken.push(place(inside ? box[1] : box[1] - h));
        return { inside, right, max: `min(16rem, ${room}px)` };
    });
}

/** One boxed part with its label. */
function Mark({ mark: { box, label }, spot, alone }: { mark: ImageMark; spot: LabelSpot; alone: boolean }) {
    return (
        <span
            aria-hidden="true"
            data-marked-box
            // One part alone dims the rest of the picture. Several would each
            // dim the others, so they get a dark rim that reads on any photo.
            className={`absolute rounded-md border-[3px] border-accent ${alone
                ? 'shadow-[0_0_0_9999px_rgba(15,23,42,0.16)]'
                : 'shadow-[0_0_0_1px_rgba(15,23,42,0.6),inset_0_0_0_1px_rgba(15,23,42,0.6)]'}`}
            style={{
                left: `${box[0] * 100}%`,
                top: `${box[1] * 100}%`,
                width: `${(box[2] - box[0]) * 100}%`,
                height: `${(box[3] - box[1]) * 100}%`,
            }}
        >
            {label && (
                <span
                    dir="auto"
                    className={`absolute truncate rounded-md bg-accent px-1.5 py-0.5 text-xs font-medium text-white ${spot.inside ? 'top-0' : 'bottom-full mb-1'}`}
                    style={{ maxWidth: spot.max, ...(spot.right ? { right: -3 } : { left: -3 }) }}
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
    const labelled = !!marks?.some(m => m.label);
    const [loaded, setLoaded] = useState<{ src: string; w: number; h: number } | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const frameRef = useRef<HTMLSpanElement>(null);
    const [drawn, setDrawn] = useState<{ w: number; h: number } | null>(null);
    useEffect(() => {
        const el = frameRef.current;
        if (!el || !labelled) return;
        const measure = () => setDrawn({ w: el.clientWidth, h: el.clientHeight });
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, [labelled]);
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
    const spots = marks?.length ? labelSpots(marks, drawn) : [];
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
            {marks?.map((m, i) => <Mark key={i} mark={m} spot={spots[i]} alone={marks.length === 1} />)}
        </span>
    );
}
