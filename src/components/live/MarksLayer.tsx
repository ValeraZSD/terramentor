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

export default function MarksLayer({ marks, width, height, room = NO_ROOM }: { marks: LiveMark[]; width: number; height: number; room?: MarkRoom }) {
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
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    /** A label's widest, 18rem, in px at the learner's text size. */
    const labelMax = 18 * rem;
    /** The most text-sm lines (1.25rem) a label holds inside its py-1 (0.5rem) and the frame, rim and
     *  margin (4 px) included. */
    const labelLines = Math.max(1, Math.floor((height + room.top + room.bottom - 4 - 0.5 * rem) / (1.25 * rem)));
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
                    if (m.kind === 'point' && m.at) {
                        const p = px(m.at);
                        const c = { x: inX(p.x, 19), y: inY(p.y, 19) };
                        return (
                            <g key={m.id}>
                                {/* Hollow, so the thing pointed at stays visible inside it. */}
                                <circle cx={c.x} cy={c.y} r={22} fill="none" stroke={INK} strokeWidth={3} className="origin-center motion-on:animate-ping [transform-box:fill-box]" />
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
                // Kept inside the frame: a label opens to the right unless it would not fit there and the
                // left has more room, and it is never wider than the room on its side, so a long word
                // wraps instead of being cut off by the frame.
                const toRight = width + room.right - p.x - 4, toLeft = p.x + room.left - 4;
                const openLeft = toRight < labelMax && toLeft > toRight;
                const maxWidth = Math.max(0, Math.min(labelMax, openLeft ? toLeft : toRight));
                return <MarkLabel key={m.id} text={m.text!} x={p.x} top={(half) => inY(p.y, half + 2)} maxWidth={maxWidth} lines={labelLines} openLeft={openLeft} />;
            })}
        </div>
    );
}

/**
 * A label centred on its place, moved in by what its drawn height needs (a long one wraps to several
 * lines), so its top and bottom stay inside the frame too. `top` takes half that height. In a frame
 * too short for every line, the label keeps the lines that fit and ends the last one in an ellipsis.
 */
function MarkLabel({ text, x, top, maxWidth, lines, openLeft }: { text: string; x: number; top: (half: number) => number; maxWidth: number; lines: number; openLeft: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    // One line until it is measured.
    const [half, setHalf] = useState(14);
    useLayoutEffect(() => {
        const h = ref.current?.offsetHeight;
        if (h && Math.abs(h / 2 - half) > 0.5) setHalf(h / 2);
    });
    return (
        <div
            ref={ref}
            className="absolute w-max rounded-lg px-2.5 py-1 text-sm font-medium text-white shadow-lg [overflow-wrap:anywhere]"
            style={{ left: x, top: top(half), maxWidth, transform: openLeft ? 'translate(-100%, -50%)' : 'translate(0, -50%)', background: LABEL, boxShadow: `0 0 0 2px ${RIM}` }}
        >
            {/* Clamped inside the padding, so no line past the last kept one shows in it. */}
            <span style={{ display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: lines, overflow: 'hidden' }}>{text}</span>
        </div>
    );
}
