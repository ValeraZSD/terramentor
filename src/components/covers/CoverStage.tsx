import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Plus, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import { Button, IconButton } from '../ui/Button';
import { cx, FOCUS_RING } from '../ui/vocabulary';
import { hasPhysicalKeyboard } from '../../utils/platform';
import { drawnBox, fitCover, LEAST_SIDE, labelNear, moveCover, nameOfCover, partOrder, type Box, type Cover, type FoundLabel } from '../../utils/covers';
import { CoverShape } from './CoverLayer';

const ZOOM_MAX = 6;
const STEP = 0.01;
/** How far from a label a press still means it, in px. */
const REACH_PX = 14;
interface View { s: number; x: number; y: number }
const FITTED: View = { s: 1, x: 0, y: 0 };
/** By its place on the picture, not in the list: a screen reader speaks when the id it is on changes. */
const labelId = (l: FoundLabel) => `label-found-${l.at.map(v => Math.round(v * 10_000)).join('-')}`;
type Corner = 0 | 1 | 2 | 3;

/** What the pointer that is down is doing. */
type Press =
    | { does: 'draw'; id: number; from: [number, number]; px: [number, number]; mouse: boolean }
    | { does: 'move'; id: number; i: number; from: [number, number]; px: [number, number]; was: Cover; moved: boolean }
    | { does: 'size'; id: number; i: number; corner: Corner; from: [number, number]; px: [number, number]; mouse: boolean; was: Cover; moved: boolean }
    | { does: 'pan'; id: number; px: [number, number]; was: View };

/**
 * The picture being covered: drag across a part to cover it, drag a cover to
 * move it, its corners to resize it. Two fingers (or Ctrl and the wheel) zoom,
 * so a small label on a phone can be covered exactly. A corner pulled past the
 * opposite side was a new box, started beside the chosen one: it is drawn.
 *
 * Everything a drag does has a key and a button: "Add a box" puts one in the
 * middle of what is on screen, the arrow keys move the focused cover, with
 * Shift they resize it, Delete takes it off.
 *
 * A label the app found is outlined: a press on it covers it. For the keyboard
 * the outlines are one Tab stop: the arrow keys go from one to the next, Enter covers it.
 *
 * A cover shows the number its row carries: its place in the list, not the
 * number its card keeps for good. Never the name: a name printed on a cover
 * read as a label still to be covered. The chosen one is see-through, to read the label it lies on.
 */
export default function CoverStage({ src, w, h, shapes, labels, looking, chosen, canUndo, onChoose, onLabel, onAdd, onStart, onShape, onShaped, onRemove, onUndo, onName, still, className }: {
    src: string;
    w: number;
    h: number;
    shapes: Cover[];
    /** The labels found on the picture that no cover lies on yet. */
    labels: FoundLabel[];
    /** They are being looked for, and nothing else on the screen says so. */
    looking: boolean;
    /** The chosen cover's place in `shapes`. */
    chosen: number | null;
    canUndo: boolean;
    onChoose: (i: number | null) => void;
    onLabel: (label: FoundLabel, typing: boolean) => void;
    /** `typing`: drawn with a mouse, so the name can be typed at once; on touch the keyboard would cover the picture. */
    onAdd: (at: Box, typing: boolean, drawn: boolean) => void;
    /** Before a cover is moved or resized: the moment Undo comes back to. */
    onStart: () => void;
    onShape: (i: number, shape: Cover) => void;
    /** A cover was stretched and let go: it may lie over others now. Answers the place of the one it became with them. */
    onShaped: (i: number) => number | null;
    onRemove: (i: number) => void;
    onUndo: () => void;
    /** Enter or a letter on a cover: its name's field takes the focus now, its text selected. */
    onName: (i: number) => void;
    /** A save is on its way: nothing is drawn or moved until it is answered. */
    still?: boolean;
    className?: string;
}) {
    const { t } = useTranslation();
    const stage = useRef<HTMLDivElement>(null);
    const frame = useRef<HTMLDivElement>(null);
    const [room, setRoom] = useState({ w: 0, h: 0 });
    const [view, setView] = useState<View>(FITTED);
    const [drawing, setDrawing] = useState<Box | null>(null);
    const press = useRef<Press | null>(null);
    const fingers = useRef(new Map<number, [number, number]>());
    /** The place in `shapes` of a box made or joined with a key, which takes the focus once it is drawn. */
    const focusNew = useRef<{ at: number; fromLabels: boolean } | null>(null);
    /** Shift and an arrow key stretched a cover, and the key is still down. */
    const stretching = useRef(false);
    const pinch = useRef<{ gap: number; mid: [number, number]; was: View } | null>(null);

    useLayoutEffect(() => {
        const el = stage.current;
        if (!el) return;
        const measure = () => setRoom({ w: el.clientWidth, h: el.clientHeight });
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    const fit = Math.max(0, Math.min((room.w - 24) / w, (room.h - 24) / h, 3));
    const fw = w * fit, fh = h * fit;

    /** Kept so some of the picture's middle never leaves the stage. */
    const settle = useCallback((v: View): View => {
        const s = Math.min(ZOOM_MAX, Math.max(1, v.s));
        if (s === 1) return FITTED;
        const mx = fw * s / 2, my = fh * s / 2;
        return { s, x: Math.min(mx, Math.max(-mx, v.x)), y: Math.min(my, Math.max(-my, v.y)) };
    }, [fw, fh]);
    /** Zoom about a point given from the stage's middle: what is under it stays under it. */
    const zoomAbout = useCallback((s: number, px: number, py: number) => setView(v => {
        const next = Math.min(ZOOM_MAX, Math.max(1, s)), k = next / v.s;
        return settle({ s: next, x: px - (px - v.x) * k, y: py - (py - v.y) * k });
    }), [settle]);

    const fromMiddle = (cx: number, cy: number): [number, number] => {
        const r = stage.current!.getBoundingClientRect();
        return [cx - r.left - r.width / 2, cy - r.top - r.height / 2];
    };
    /** Where on the picture, in fractions of it. */
    const at = (e: { clientX: number; clientY: number }): [number, number] => {
        const r = frame.current!.getBoundingClientRect();
        return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
    };

    // The wheel: not a React handler, which is passive and could not keep the page from zooming.
    useEffect(() => {
        const el = stage.current;
        if (!el) return;
        const onWheel = (e: WheelEvent) => {
            if (e.ctrlKey || e.metaKey) {
                e.preventDefault();
                const [px, py] = fromMiddle(e.clientX, e.clientY);
                zoomAbout(view.s * Math.exp(-e.deltaY / 300), px, py);
            } else if (view.s > 1) {
                e.preventDefault();
                setView(v => settle({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
            }
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, [view.s, zoomAbout, settle]);

    const down = (e: ReactPointerEvent) => {
        const target = e.target as HTMLElement;
        if (e.pointerType === 'touch') {
            fingers.current.set(e.pointerId, [e.clientX, e.clientY]);
            if (fingers.current.size === 2) {
                // The first finger was not drawing after all: put back what it moved.
                const p = press.current;
                if (p && (p.does === 'move' || p.does === 'size') && p.moved) onShape(p.i, p.was);
                press.current = null;
                setDrawing(null);
                const [a, b] = [...fingers.current.values()];
                pinch.current = { gap: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, mid: fromMiddle((a[0] + b[0]) / 2, (a[1] + b[1]) / 2), was: view };
                return;
            }
        }
        if (press.current || pinch.current) return;
        if (e.button === 1) {
            e.preventDefault();
            press.current = { does: 'pan', id: e.pointerId, px: [e.clientX, e.clientY], was: view };
        } else if (e.button !== 0) return;
        else {
            const corner = target.closest<HTMLElement>('[data-corner]');
            const cover = target.closest<HTMLElement>('[data-cover-at]');
            if (corner && chosen != null) press.current = { does: 'size', id: e.pointerId, i: chosen, corner: Number(corner.dataset.corner) as Corner, from: at(e), px: [e.clientX, e.clientY], mouse: e.pointerType === 'mouse', was: shapes[chosen], moved: false };
            else if (cover) {
                const i = Number(cover.dataset.coverAt);
                onChoose(i);
                press.current = { does: 'move', id: e.pointerId, i, from: at(e), px: [e.clientX, e.clientY], was: shapes[i], moved: false };
            } else press.current = { does: 'draw', id: e.pointerId, from: at(e), px: [e.clientX, e.clientY], mouse: e.pointerType === 'mouse' };
        }
        stage.current?.setPointerCapture(e.pointerId);
    };
    const move = (e: ReactPointerEvent) => {
        if (fingers.current.has(e.pointerId)) fingers.current.set(e.pointerId, [e.clientX, e.clientY]);
        if (pinch.current) {
            const [a, b] = [...fingers.current.values()];
            if (!a || !b) return;
            const { gap, mid, was } = pinch.current;
            const s = Math.min(ZOOM_MAX, Math.max(1, was.s * Math.hypot(a[0] - b[0], a[1] - b[1]) / gap)), k = s / was.s;
            const now = fromMiddle((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
            setView(settle({ s, x: now[0] - (mid[0] - was.x) * k, y: now[1] - (mid[1] - was.y) * k }));
            return;
        }
        const p = press.current;
        if (!p || p.id !== e.pointerId) return;
        const [x, y] = at(e);
        if (p.does === 'pan') setView(settle({ ...p.was, x: p.was.x + e.clientX - p.px[0], y: p.was.y + e.clientY - p.px[1] }));
        else if (p.does === 'draw') setDrawing(drawnBox([p.from[0], p.from[1], x, y], fw * view.s, fh * view.s));
        else if (p.does === 'move') {
            // A press on a cover chooses it; only a real drag moves it.
            if (!p.moved && Math.hypot(e.clientX - p.px[0], e.clientY - p.px[1]) < 4) return;
            if (!p.moved) { p.moved = true; onStart(); }
            onShape(p.i, moveCover(p.was, x - p.from[0], y - p.from[1]));
        } else {
            if (!p.moved && Math.hypot(e.clientX - p.px[0], e.clientY - p.px[1]) < 4) return;
            const [a, b, c, d] = p.was.at;
            if ((p.corner % 2 ? x < a : x > c) || (p.corner > 1 ? y < b : y > d)) {
                if (p.moved) onShape(p.i, p.was);
                press.current = { does: 'draw', id: p.id, from: p.from, px: p.px, mouse: p.mouse };
                setDrawing(drawnBox([p.from[0], p.from[1], x, y], fw * view.s, fh * view.s));
                return;
            }
            if (!p.moved) { p.moved = true; onStart(); }
            onShape(p.i, fitCover(p.was, [p.corner % 2 ? a : Math.min(x, c - LEAST_SIDE), p.corner > 1 ? b : Math.min(y, d - LEAST_SIDE), p.corner % 2 ? Math.max(x, a + LEAST_SIDE) : c, p.corner > 1 ? Math.max(y, b + LEAST_SIDE) : d]));
        }
    };
    const up = (e: ReactPointerEvent) => {
        fingers.current.delete(e.pointerId);
        if (pinch.current) {
            if (fingers.current.size === 0) pinch.current = null;
            return;
        }
        const p = press.current;
        if (!p || p.id !== e.pointerId) return;
        press.current = null;
        if (p.does === 'size' && p.moved && e.type !== 'pointercancel') onShaped(p.i);
        // A corner's reach goes past the corner: a press there that drags nothing may be for the label under it.
        const onCorner = p.does === 'size' && !p.moved;
        if (p.does !== 'draw' && !onCorner) return;
        setDrawing(null);
        if (e.type === 'pointercancel') return;
        const [x, y] = at(e);
        const box = onCorner ? null : drawnBox([p.from[0], p.from[1], x, y], fw * view.s, fh * view.s);
        if (box) return onAdd(box, p.mouse, true);
        const label = labelNear(labels, x, y, [REACH_PX / (fw * view.s), REACH_PX / (fh * view.s)]);
        if (label) onLabel(label, p.mouse); else if (!onCorner) onChoose(null);
    };

    /** The button's box, about a word's size. A mouse goes on to its name; a key stays with the box, to move it. */
    const addInView = (e: MouseEvent) => {
        const s = stage.current!.getBoundingClientRect();
        const [cx, cy] = at({ clientX: s.left + s.width / 2, clientY: s.top + s.height / 2 });
        const half = (px: number, side: number) => Math.min(0.45, Math.max(LEAST_SIDE / 2, px / (side * view.s)));
        const hw = half(40, fw), hh = half(12, fh);
        const x = Math.min(1 - hw, Math.max(hw, cx)), y = Math.min(1 - hh, Math.max(hh, cy));
        const byKey = e.detail === 0;
        if (byKey) focusNew.current = { at: shapes.length, fromLabels: false };
        onAdd([x - hw, y - hh, x + hw, y + hh], !byKey && hasPhysicalKeyboard(), false);
    };
    useEffect(() => {
        const to = focusNew.current;
        if (!to || !shapes[to.at]) return;
        focusNew.current = null;
        // The outlines keep the focus while a label is left to cover.
        if (!to.fromLabels || !labels.length) frame.current?.querySelector<HTMLElement>(`[data-cover-at="${to.at}"]`)?.focus();
    }, [shapes, labels]);

    /** The outlined label the arrow keys are on, while the outlines have the focus. */
    const [on, setOn] = useState(0);
    const [among, setAmong] = useState(false);
    const onLabelNow = Math.min(on, labels.length - 1);
    const labelKeys = (e: KeyboardEvent) => {
        // Ctrl+Enter saves the dialog: a label covered by the same press would be lost with it.
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const to = { ArrowRight: onLabelNow + 1, ArrowDown: onLabelNow + 1, ArrowLeft: onLabelNow - 1, ArrowUp: onLabelNow - 1, Home: 0, End: labels.length - 1 }[e.key];
        if (to != null) { e.preventDefault(); setAmong(true); setOn(Math.min(labels.length - 1, Math.max(0, to))); }
        else if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            // A key held down covers one label, not all of them; after a press with the mouse, the first shows which.
            if (e.repeat) return;
            if (!among) return setAmong(true);
            // The outlines go with the last label, and one press covers all that say the same: the cover it became takes the focus.
            focusNew.current = { at: shapes.length, fromLabels: true };
            onLabel(labels[onLabelNow], false);
        }
    };

    const keys = (i: number) => (e: KeyboardEvent) => {
        const c = shapes[i];
        const dx = e.key === 'ArrowLeft' ? -STEP : e.key === 'ArrowRight' ? STEP : 0;
        const dy = e.key === 'ArrowUp' ? -STEP : e.key === 'ArrowDown' ? STEP : 0;
        if (dx || dy) {
            e.preventDefault();
            if (!e.repeat) onStart();
            stretching.current = e.shiftKey;
            onShape(i, e.shiftKey
                ? fitCover(c, [c.at[0], c.at[1], Math.max(c.at[0] + STEP, c.at[2] + dx), Math.max(c.at[1] + STEP, c.at[3] + dy)])
                : moveCover(c, dx, dy));
        } else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); onRemove(i); }
        else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onName(i); }
        // Not prevented: the letter (or the accent or composition it starts) goes into the name's field.
        else if ((e.key.length === 1 || e.key === 'Dead' || e.key === 'Process') && !e.ctrlKey && !e.metaKey && !e.altKey) onName(i);
    };

    /** Shift or the arrow let go ends a stretch, as letting go of a corner does. */
    const keysUp = (i: number) => (e: KeyboardEvent) => {
        if (!stretching.current || !(e.key === 'Shift' || e.key.startsWith('Arrow'))) return;
        stretching.current = false;
        const place = onShaped(i);
        if (place !== null) focusNew.current = { at: place, fromLabels: false };
    };

    const box = drawing;
    const order = partOrder(shapes);
    const pct = (v: number) => `${v * 100}%`;
    return (
        <div data-while-saving inert={still} className={cx('flex min-h-0 min-w-0 flex-col', className)}>
            <div
                ref={stage}
                dir="ltr"
                data-cover-stage
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={up}
                className="relative min-h-0 flex-1 cursor-crosshair touch-none select-none overflow-hidden bg-sunken"
            >
                {fit > 0 && (
                    <div
                        ref={frame}
                        className="absolute bg-[rgb(var(--picture-page))]"
                        style={{ width: fw, height: fh, left: (room.w - fw) / 2, top: (room.h - fh) / 2, transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}
                    >
                        <img src={src} alt="" draggable={false} className="pointer-events-none block h-full w-full" />
                        {labels.length > 0 && (
                            <div
                                role="listbox"
                                tabIndex={0}
                                data-labels-found
                                aria-label={t("Labels found on the picture")}
                                aria-describedby="label-keys"
                                aria-activedescendant={labelId(labels[onLabelNow])}
                                onFocus={() => { if (!press.current) { setAmong(true); onChoose(null); } }}
                                onBlur={() => setAmong(false)}
                                onKeyDown={labelKeys}
                                // A press covers a label; only a key marks where the arrows are.
                                className="pointer-events-none absolute inset-0 outline-none"
                            >
                                {labels.map(({ name, at: [x0, y0, x1, y1] }, i) => (
                                    <span key={i} id={labelId(labels[i])} role="option" aria-selected={i === onLabelNow} aria-label={name || t("Label {{number}}", { number: i + 1 })} data-label-found
                                        className={cx('pointer-events-auto absolute cursor-pointer rounded-sm can-hover:hover:bg-accent/25', among && i === onLabelNow && 'bg-accent/25')}
                                        style={{ left: pct(x0), top: pct(y0), width: pct(x1 - x0), height: pct(y1 - y0), outline: `calc(${among && i === onLabelNow ? '3px' : '1.5px'} / ${view.s}) ${among && i === onLabelNow ? 'solid' : 'dashed'} rgb(var(--accent-rgb))`, outlineOffset: `calc(2px / ${view.s})` }} />
                                ))}
                            </div>
                        )}
                        <svg aria-hidden="true" viewBox={`0 0 1000 ${1000 * h / w}`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full forced-color-adjust-none">
                            {shapes.map((s, i) => (
                                <CoverShape key={i} shape={s} w={1000} h={1000 * h / w} vectorEffect="non-scaling-stroke"
                                    fill={i === chosen ? 'rgb(var(--accent-rgb) / 0.18)' : 'rgb(var(--cover))'}
                                    stroke={i === chosen ? 'rgb(var(--accent-rgb))' : 'rgb(var(--cover-edge))'}
                                    style={{ strokeWidth: `calc(${i === chosen ? 2 : 1}px / ${view.s})` }} />
                            ))}
                        </svg>
                        {shapes.map((s, i) => {
                            const [x0, y0, x1, y1] = s.at;
                            const pw = (x1 - x0) * fw * view.s, ph = (y1 - y0) * fh * view.s;
                            const name = nameOfCover(shapes, s.n);
                            const number = order.get(s.n)!;
                            return (
                                <div
                                    key={i}
                                    role="button"
                                    tabIndex={0}
                                    data-cover-at={i}
                                    aria-pressed={i === chosen}
                                    aria-label={name ? t("Cover {{number}}: {{name}}", { number, name }) : t("Cover {{number}}", { number })}
                                    aria-describedby="cover-keys"
                                    onFocus={() => { if (!press.current) onChoose(i); }}
                                    onKeyDown={keys(i)}
                                    onKeyUp={keysUp(i)}
                                    className={cx('absolute flex cursor-move items-center justify-center rounded', FOCUS_RING)}
                                    style={{ left: pct(x0), top: pct(y0), width: pct(x1 - x0), height: pct(y1 - y0), transform: s.angle ? `rotate(${s.angle}deg)` : undefined }}
                                >
                                    {i !== chosen && ph >= 5 && (
                                        <span className="flex shrink-0 items-center justify-center text-center text-xs font-semibold leading-[14px] text-[rgb(var(--photo-mark-dark))]"
                                            style={{ width: pw, transform: `scale(${1 / view.s})` }}>
                                            {number}
                                        </span>
                                    )}
                                </div>
                            );
                        })}
                        {chosen != null && shapes[chosen] && !shapes[chosen].angle && ([0, 1, 2, 3] as Corner[]).map(c => {
                            const [x0, y0, x1, y1] = shapes[chosen].at;
                            // A finger's reach around a corner, less on a small cover: the next label is a line away.
                            const reach = Math.round(Math.min(14, Math.max(6, Math.min((x1 - x0) * fw, (y1 - y0) * fh) * view.s / 2)));
                            return (
                                <span
                                    key={c}
                                    data-corner={c}
                                    aria-hidden="true"
                                    className={cx('absolute h-3 w-3 rounded-full border-2 border-accent bg-[rgb(var(--picture-page))] before:absolute before:-inset-1.5 before:content-[\'\'] touch:before:[inset:var(--reach)]', c === 0 || c === 3 ? 'cursor-nwse-resize' : 'cursor-nesw-resize')}
                                    // Just outside the corner: on a cover the size of a word the four would leave nothing to hold it by.
                                    style={{ ['--reach' as string]: `${-reach}px`, left: pct(c % 2 ? x1 : x0), top: pct(c > 1 ? y1 : y0), transform: `translate(${c % 2 ? '-25%' : '-75%'}, ${c > 1 ? '-25%' : '-75%'}) scale(${1 / view.s})`, transformOrigin: `${c % 2 ? '25%' : '75%'} ${c > 1 ? '25%' : '75%'}` }}
                                />
                            );
                        })}
                        {box && <span aria-hidden="true" className="absolute rounded border-2 border-accent bg-accent/20" style={{ left: pct(box[0]), top: pct(box[1]), width: pct(box[2] - box[0]), height: pct(box[3] - box[1]) }} />}
                    </div>
                )}
            </div>
            <p id="cover-keys" className="sr-only">{t("Arrow keys move the cover. Shift and an arrow key resize it. Delete removes it. Enter goes to its name.")}</p>
            {labels.length > 0 && <p id="label-keys" className="sr-only">{t("Arrow keys go from label to label. Enter covers one.")}</p>}
            <div className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-2 [@media(max-height:30rem)]:py-1">
                <Button size="sm" onClick={addInView} icon={<Plus className="h-4 w-4" />}>{t("Add a box")}</Button>
                <IconButton size="sm" onClick={onUndo} disabled={!canUndo} label={t("Undo")} icon={<Undo2 className="h-4 w-4" />} />
                <span className="flex min-w-0 flex-1 items-center justify-center gap-1.5 text-center text-xs text-muted">
                    {looking && (
                        <span role="status" className="flex items-center gap-1.5">
                            <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                            <span className="max-sm:sr-only">{t("Looking for labels…")}</span>
                        </span>
                    )}
                    {!looking && view.s > 1 && <span className="hidden touch:inline">{t("Two fingers move the picture")}</span>}
                </span>
                <IconButton size="sm" onClick={() => zoomAbout(view.s / 1.5, 0, 0)} disabled={view.s <= 1} label={t("Zoom out")} icon={<ZoomOut className="h-4 w-4" />} />
                <IconButton size="sm" onClick={() => zoomAbout(view.s * 1.5, 0, 0)} disabled={view.s >= ZOOM_MAX} label={t("Zoom in")} icon={<ZoomIn className="h-4 w-4" />} />
            </div>
        </div>
    );
}
