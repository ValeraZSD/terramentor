import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { arrowHead, layoutMarkLabels, stopShort, type PhotoMark, type Point, type Size } from '../utils/photoMarks';

/**
 * The marks a model placed on a lesson photo, drawn over it: each box, circle
 * or arrow with its label beside it (server/photoMarks.js places them and has
 * a second look check each). It fills the element it sits in, which must be
 * exactly the photo (`relative`, the picture's own shape): the marks are in
 * fractions of the photo.
 *
 * The colours are the photo's, never the theme's (`--photo-mark*` in index.css): a yellow core in a dark rim
 * reads on any picture (a green accent vanished into leaves), and each label
 * is white on a dark chip. The photo is not mirrored in right to left, so the
 * layer is left to right; each label reads its own way. A screen reader gets
 * the marks from the photo's text instead (`markLabels`).
 */

const CORE = 'rgb(var(--photo-mark))';
const RIM = 'rgb(var(--photo-mark-dark) / 0.8)';
const TAG = { backgroundColor: 'rgb(var(--photo-mark-dark) / 0.9)', color: 'rgb(var(--photo-mark-text))' };
const CORE_PX = 2.5;
const RIM_PX = 6;
/** How far before its point an arrow stops, in heads: the point is the middle of the part, and a head drawn up to it covers a small one. */
const TIP_GAP = 0.7;

/** A label as its tag shows it, standing alone: the first letter a capital (a
 *  model writes "pale throat"). Code, not CSS: the app keeps text-transform off
 *  (settings-vocabulary-gates); the sentence a screen reader gets keeps it as written. */
const asTag = (label: string) => {
    const [first = '', ...rest] = Array.from(label);
    return first.toLocaleUpperCase() + rest.join('');
};
const keyOf = (marks: PhotoMark[]) => marks.map(m => `${m.kind}:${m.at.join(',')}:${m.label}`).join('|');

/** One mark's shape, in px of the photo as drawn: its dark rim, then its yellow core. */
function Shape({ mark, frame }: { mark: PhotoMark; frame: Size }) {
    const inset = RIM_PX / 2;
    const x = (v: number) => Math.min(Math.max(v * frame.w, inset), frame.w - inset);
    const y = (v: number) => Math.min(Math.max(v * frame.h, inset), frame.h - inset);
    const [a, b, c, d] = mark.at;
    if (mark.kind === 'arrow') {
        const x0 = x(a), y0 = y(b);
        const head = Math.max(10, Math.min(16, Math.min(frame.w, frame.h) * 0.05));
        const { x: x1, y: y1 } = stopShort(x0, y0, x(c), y(d), head * TIP_GAP);
        const tip = arrowHead(x0, y0, x1, y1, head);
        const points = tip.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
        // The shaft stops inside the head, so its round end does not poke out past the tip.
        const len = Math.hypot(x1 - x0, y1 - y0) || 1;
        const sx = x1 - ((x1 - x0) / len) * head * 0.6, sy = y1 - ((y1 - y0) / len) * head * 0.6;
        return (
            <g data-mark-shape={mark.kind} strokeLinecap="round" strokeLinejoin="round">
                <line x1={x0} y1={y0} x2={sx} y2={sy} stroke={RIM} strokeWidth={RIM_PX} />
                <polygon points={points} fill={RIM} stroke={RIM} strokeWidth={RIM_PX - CORE_PX} />
                <line x1={x0} y1={y0} x2={sx} y2={sy} stroke={CORE} strokeWidth={CORE_PX} />
                <polygon points={points} fill={CORE} />
            </g>
        );
    }
    const left = x(Math.min(a, c)), top = y(Math.min(b, d));
    const w = Math.max(0, x(Math.max(a, c)) - left), h = Math.max(0, y(Math.max(b, d)) - top);
    const outline = (stroke: string, width: number) => mark.kind === 'circle'
        ? <ellipse cx={left + w / 2} cy={top + h / 2} rx={w / 2} ry={h / 2} fill="none" stroke={stroke} strokeWidth={width} />
        : <rect x={left} y={top} width={w} height={h} rx={4} fill="none" stroke={stroke} strokeWidth={width} />;
    return <g data-mark-shape={mark.kind}>{outline(RIM, RIM_PX)}{outline(CORE, CORE_PX)}</g>;
}

export default function PhotoMarks({ marks }: { marks: PhotoMark[] }) {
    const layerRef = useRef<HTMLSpanElement>(null);
    const labelRefs = useRef<(HTMLSpanElement | null)[]>([]);
    const [frame, setFrame] = useState<Size | null>(null);
    // A web font arriving late, or larger text set while the photo is open,
    // resizes the labels: they are measured and placed again.
    const [resized, setResized] = useState(0);
    const measured = useRef<Size[]>([]);
    const key = keyOf(marks);
    const [layout, setLayout] = useState<{ frame: Size; key: string; resized: number; at: Point[]; hidden: boolean[] } | null>(null);

    useLayoutEffect(() => {
        const el = layerRef.current;
        if (!el) return;
        const measure = () => setFrame(f => (f && f.w === el.clientWidth && f.h === el.clientHeight
            ? f : { w: el.clientWidth, h: el.clientHeight }));
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    useEffect(() => {
        let live = true;
        document.fonts?.ready.then(() => { if (live) setResized(n => n + 1); }, () => { });
        return () => { live = false; };
    }, []);
    useLayoutEffect(() => {
        const els = labelRefs.current.slice(0, marks.length).filter((el): el is HTMLSpanElement => !!el);
        if (!els.length) return;
        const ro = new ResizeObserver(() => {
            if (els.some((el, i) => el.offsetWidth !== measured.current[i]?.w || el.offsetHeight !== measured.current[i]?.h)) setResized(n => n + 1);
        });
        els.forEach(el => ro.observe(el));
        return () => ro.disconnect();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    // The labels are measured where they rest (the layer's top left, as wide
    // as their text and the cap), then placed.
    useLayoutEffect(() => {
        if (!frame || frame.w <= 0 || frame.h <= 0) return;
        const sizes = marks.map((_, i) => {
            const el = labelRefs.current[i];
            return { w: el?.offsetWidth ?? 0, h: el?.offsetHeight ?? 0 };
        });
        measured.current = sizes;
        // A label taller than the photo (a strip far wider than tall) would be
        // cut off: it is not shown; the photo's text still names the part.
        setLayout({ frame, key, resized, at: layoutMarkLabels(marks, frame, sizes), hidden: sizes.map(s => s.h > frame.h) });
        // `key` stands for `marks`: a new array with the same marks lays nothing out again.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [frame, key, resized]);

    const current = layout && layout.frame === frame && layout.key === key && layout.resized === resized ? layout : null;
    const placed = current?.at ?? null;
    return (
        <span ref={layerRef} data-photo-marks dir="ltr" aria-hidden="true" className="pointer-events-none absolute inset-0 block select-none">
            {frame && frame.w > 0 && frame.h > 0 && (
                <svg width={frame.w} height={frame.h} viewBox={`0 0 ${frame.w} ${frame.h}`} className="absolute inset-0 block" focusable="false">
                    {marks.map((m, i) => <Shape key={i} mark={m} frame={frame} />)}
                </svg>
            )}
            {marks.map((m, i) => (
                <span
                    key={i}
                    ref={el => { labelRefs.current[i] = el; }}
                    data-mark-label
                    dir="auto"
                    className="absolute block w-max rounded-md px-1.5 py-0.5 text-xs font-medium leading-snug [overflow-wrap:anywhere]"
                    style={{
                        ...TAG,
                        left: `${Math.round(placed?.[i]?.x ?? 0)}px`,
                        top: `${Math.round(placed?.[i]?.y ?? 0)}px`,
                        maxWidth: 'min(12rem, calc(100% - 8px))',
                        visibility: placed && !current?.hidden[i] ? undefined : 'hidden',
                    }}
                >
                    {asTag(m.label)}
                </span>
            ))}
        </span>
    );
}

/** What the marks point at, for the photo's text: their labels, in order. */
export const markLabels = (marks: PhotoMark[] | null | undefined) => (marks ?? []).map(m => m.label).filter(Boolean);
