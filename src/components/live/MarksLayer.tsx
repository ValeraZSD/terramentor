import { useLayoutEffect, useRef, useState } from 'react';
import type { LiveMark, LivePoint } from './liveTypes';

/**
 * The teacher's marks over the live copy of the shared window. Positions come
 * from 0 to 1000 across the picture; `width` and `height` are the picture's
 * size on screen (not the box around it), so a mark lands where it was meant.
 *
 * One colour on any picture: a saturated pink with a dark rim reads on a white
 * page and a dark editor alike, and almost no program uses it.
 */
const INK = '#ff2d8a';
const RIM = 'rgba(15, 23, 42, 0.7)';
/** A label's fill: the same pink, darkened until white text on it clears 4.5:1 (5.3:1). */
const LABEL = '#d1145f';

/** Free space around the picture, in px, that a mark may overhang into before the frame clips it. */
export interface MarkRoom { left: number; top: number; right: number; bottom: number }

const NO_ROOM: MarkRoom = { left: 0, top: 0, right: 0, bottom: 0 };

export default function MarksLayer({ marks, width, height, room = NO_ROOM, still = false }: {
    marks: LiveMark[];
    width: number;
    height: number;
    room?: MarkRoom;
    /** In a kept record: a dot does not pulse. */
    still?: boolean;
}) {
    if (!width || !height || !marks.length) return null;
    const px = (p: LivePoint) => ({ x: (p.x / 1000) * width, y: (p.y / 1000) * height });
    // A mark at the picture's edge overhangs into the room around it and stays on its target;
    // only what would still cross the frame (and be clipped) is moved in, by the few px missing.
    const keep = (v: number, margin: number, lo: number, hi: number) => {
        const min = margin - lo, max = hi - margin;
        return min <= max ? Math.min(Math.max(v, min), max) : v;
    };
    const inX = (v: number, margin: number) => keep(v, margin, room.left, width + room.right);
    const inY = (v: number, margin: number) => keep(v, margin, room.top, height + room.bottom);
    /** A label's widest, 18rem, in px at the learner's text size. */
    const labelMax = 18 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
    /** A label's tallest: the frame and the room above and below it, less its rim and margin (4 px). */
    const labelTall = height + room.top + room.bottom - 4;
    return (
        <div className="pointer-events-none absolute inset-0" aria-hidden="true">
            <svg width={width} height={height} className="absolute inset-0 overflow-visible">
                {marks.map((m) => {
                    if (m.kind === 'ring' && m.box) {
                        const x0 = inX((m.box.left / 1000) * width - 6, 4), x1 = inX((m.box.right / 1000) * width + 6, 4);
                        const y0 = inY((m.box.top / 1000) * height - 6, 4), y1 = inY((m.box.bottom / 1000) * height + 6, 4);
                        return (
                            <g key={m.id}>
                                <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={10} fill="none" stroke={RIM} strokeWidth={7} />
                                <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={10} fill="none" stroke={INK} strokeWidth={4} />
                            </g>
                        );
                    }
                    if (m.kind === 'arrow' && m.from && m.to) {
                        const at = (p: LivePoint) => { const q = px(p); return { x: inX(q.x, 6), y: inY(q.y, 6) }; };
                        const a = at(m.from), b = at(m.to);
                        const length = Math.hypot(b.x - a.x, b.y - a.y);
                        // Ends that land together have no direction to show: the place is marked as a point.
                        if (length < 2) {
                            return (
                                <g key={m.id}>
                                    <circle cx={b.x} cy={b.y} r={15} fill="none" stroke={RIM} strokeWidth={7} />
                                    <circle cx={b.x} cy={b.y} r={15} fill="none" stroke={INK} strokeWidth={4} />
                                </g>
                            );
                        }
                        const angle = Math.atan2(b.y - a.y, b.x - a.x);
                        // A short arrow gets a head no longer than itself, so the line never runs back past its start.
                        const head = Math.min(16, length);
                        const p1 = `${b.x},${b.y}`;
                        const p2 = `${b.x - head * Math.cos(angle - 0.45)},${b.y - head * Math.sin(angle - 0.45)}`;
                        const p3 = `${b.x - head * Math.cos(angle + 0.45)},${b.y - head * Math.sin(angle + 0.45)}`;
                        // The line stops at the head's base, so its square end does not poke through the tip.
                        const end = { x: b.x - head * 0.8 * Math.cos(angle), y: b.y - head * 0.8 * Math.sin(angle) };
                        return (
                            <g key={m.id}>
                                <line x1={a.x} y1={a.y} x2={end.x} y2={end.y} stroke={RIM} strokeWidth={8} strokeLinecap="round" />
                                <polygon points={`${p1} ${p2} ${p3}`} fill={RIM} stroke={RIM} strokeWidth={4} strokeLinejoin="round" />
                                <line x1={a.x} y1={a.y} x2={end.x} y2={end.y} stroke={INK} strokeWidth={4} strokeLinecap="round" />
                                <polygon points={`${p1} ${p2} ${p3}`} fill={INK} />
                            </g>
                        );
                    }
                    if (m.kind === 'sketch' && m.strokes) {
                        // A finer pen on a small copy, or a small sketch fills up.
                        const pen = Math.min(2.5, Math.max(1.25, width / 270));
                        // One path, so where two lines cross the see-through rim is not laid twice.
                        const d = m.strokes.map(s => s.map((v, i) => `${i === 0 ? 'M' : i % 2 ? '' : 'L'}${(v / 1000) * (i % 2 ? height : width)}`).join(' ')).join(' ');
                        return (
                            <g key={m.id} fill="none" strokeLinecap="round" strokeLinejoin="round">
                                <path d={d} stroke={RIM} strokeWidth={2 * pen} />
                                <path d={d} stroke={INK} strokeWidth={pen} />
                            </g>
                        );
                    }
                    if (m.kind === 'point' && m.at) {
                        const p = px(m.at);
                        const c = { x: inX(p.x, 19), y: inY(p.y, 19) };
                        return (
                            <g key={m.id}>
                                {/* Hollow, so the thing pointed at stays visible inside it. */}
                                {!still && <circle cx={c.x} cy={c.y} r={22} fill="none" stroke={INK} strokeWidth={3} className="origin-center motion-on:animate-ping [transform-box:fill-box]" />}
                                <circle cx={c.x} cy={c.y} r={15} fill="none" stroke={RIM} strokeWidth={7} />
                                <circle cx={c.x} cy={c.y} r={15} fill="none" stroke={INK} strokeWidth={4} />
                            </g>
                        );
                    }
                    return null;
                })}
            </svg>
            {marks.filter(m => m.kind === 'label' && m.at && m.text).map((m) => {
                const p = px(m.at!);
                // Kept inside the frame: a label opens to the right, moved left by no more than it lacks there,
                // so it stays at its own thing. Never wider than the frame: a long word wraps instead.
                const across = width + room.left + room.right - 8;
                return <MarkLabel key={m.id} text={m.text!} left={(wide) => Math.max(4 - room.left, Math.min(p.x, width + room.right - 4 - wide))} top={(half) => inY(p.y, half + 2)} maxWidth={Math.max(0, Math.min(labelMax, across))} maxHeight={labelTall} />;
            })}
        </div>
    );
}

/**
 * A label centred on its place, moved in by what its drawn size needs (a long one wraps to several
 * lines), so all of it stays inside the frame. `left` takes its width, `top` half its height. In a frame
 * too short for every line, the label keeps the lines that fit and ends the last one in an ellipsis.
 */
function MarkLabel({ text, left, top, maxWidth, maxHeight }: { text: string; left: (wide: number) => number; top: (half: number) => number; maxWidth: number; maxHeight: number }) {
    const ref = useRef<HTMLDivElement>(null);
    const textRef = useRef<HTMLSpanElement>(null);
    // One line until it is measured; every line until the frame is measured against.
    const [half, setHalf] = useState(14);
    const [wide, setWide] = useState(0);
    const [lines, setLines] = useState<number | undefined>(undefined);
    useLayoutEffect(() => {
        const box = ref.current, words = textRef.current;
        if (!box || !words) return;
        // From the drawn style, so the learner's line spacing (up to 1.8) is counted, not text-sm's 1.25rem.
        const own = getComputedStyle(words), pad = getComputedStyle(box);
        const size = parseFloat(own.fontSize) || 14;
        const lineHeight = own.lineHeight.endsWith('px') ? parseFloat(own.lineHeight)
            : own.lineHeight === 'normal' ? 1.2 * size : (parseFloat(own.lineHeight) || 1.25) * size;
        const fit = Math.max(1, Math.floor((maxHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom)) / lineHeight));
        if (fit !== lines) setLines(fit);
        const h = box.offsetHeight;
        if (h && Math.abs(h / 2 - half) > 0.5) setHalf(h / 2);
        const w = box.offsetWidth;
        if (w && Math.abs(w - wide) > 0.5) setWide(w);
    });
    return (
        <div
            ref={ref}
            dir="auto"
            className="absolute w-max rounded-lg px-2.5 py-1 text-sm font-medium text-white shadow-lg [overflow-wrap:anywhere]"
            style={{ left: left(wide), top: top(half), maxWidth, transform: 'translate(0, -50%)', background: LABEL, boxShadow: `0 0 0 2px ${RIM}` }}
        >
            {/* Clamped inside the padding, so no line past the last kept one shows in it. */}
            <span ref={textRef} style={{ display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: lines, overflow: 'hidden' }}>{text}</span>
        </div>
    );
}
