import {
    useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
    type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
// The flips by what they draw: carets meeting at a vertical axis mirror left
// to right, at a horizontal one upside down (lucide's older FlipHorizontal2
// and FlipVertical2 names point the other way round).
import { CaretsToAxisDashedHorizontal, CaretsToAxisDashedVertical, Copy, Redo2, RotateCw, Trash2, Undo2 } from 'lucide-react';
import { useStore } from '../../store';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { usePortalAccent } from '../../hooks/usePortalAccent';
import { useStudyClock } from '../../hooks/useStudyClock';
import { useElementHeight, useElementWidth } from '../../hooks/useElementWidth';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { motionReduced } from '../../utils/accessibility';
import { Button, IconButton } from '../ui/Button';
import { SegmentedControl } from '../ui/SegmentedControl';
import ColorField, { PROJECT_COLORS } from '../ui/ColorField';
import { cx, FOCUS_RING } from '../ui/vocabulary';
import { Chip, LABEL, SliderLine } from './patternControls';
import { PATTERN_SHAPES } from '../../utils/pagePatternShapes';
import {
    CUSTOM_SHAPE_GROUPS, CUSTOM_SHAPE_NAMES, CUSTOM_SIZE_MAX, CUSTOM_SIZE_MIN, MAX_CUSTOM_MARKS,
    DEFAULT_PATTERN_STRENGTH, MAX_PATTERN_STRENGTH, MIN_PATTERN_STRENGTH, PATTERN_STRENGTH_STEP,
    clampCustomMark, customDesignMarkup, customMarkTransform, laneVeil, narrowVeil, patternInk, storedCustomDesign,
    type CustomDesign, type CustomMark, type CustomShape,
} from '../../utils/pagePattern';
import { CORNER_ANGLES, angleAround, inPinch, resizeCursor, turnFromGrab } from '../../utils/designGesture';

/**
 * YOUR DESIGN, MADE BY HAND (Settings → Background → Your design).
 *
 * A full-screen editor in the shape picture and sticker editors share (Canva,
 * Instagram's stickers, a phone's lock screen editor): the page in the middle
 * at its real proportions, drawn exactly as it will be (the page's colour, the
 * shapes at the chosen strength, the veil over the reading column), and the
 * shapes to add beside it, or under it on a phone.
 *
 * - Add: press a shape and it lands in the emptiest spot of a margin, chosen;
 *   with a mouse it can also be dragged straight to where it should go.
 * - Pick: a press takes the shape whose drawn line is under it (the topmost),
 *   else the chosen shape if it is inside its frame, else the smallest shape
 *   whose square holds it; so a small shape inside a large one's square is
 *   still reached, and nothing past the page's edge is picked.
 * - Move: drag it. It clicks onto the page's middle, onto the line of another
 *   shape and onto another shape's mirror image across the middle (a design
 *   in both margins is usually symmetric), with a guide line while it holds.
 *   Ctrl drags freely; Alt drags a copy off it, as Figma's and Illustrator's.
 * - Size and turn: the corner handles scale it from its centre, the round
 *   handle above turns it (it clicks onto every 45°, Shift moves in 15°
 *   steps), two fingers pinch and twist it, and the panel has a slider each.
 *   Each corner's resize cursor points the way that corner is pulled, turned
 *   with the shape, and the cursor a drag starts with stays until it ends.
 * - Flip: left to right (Shift+H) or upside down (Shift+V), in the shape's own
 *   frame, so its turn stays as it was.
 * - Colour: the page's own shade (tone on tone, like the patterns) or any
 *   colour; the next shape added takes the size and colour last given, so a
 *   palette is set once.
 * - Undo and redo (Ctrl+Z, Ctrl+Shift+Z), Duplicate (Ctrl+D), Copy and Paste
 *   (Ctrl+C, Ctrl+V: each paste a step further on), Delete; the arrows nudge,
 *   [ and ] turn, + and - size.
 * - The board's stage clips what it draws: a large shape's frame, handles and
 *   hover outline never reach over the panel or the header, where they once
 *   covered the shape list and took its presses.
 *
 * Every change is the setting (`setPatternCustom`, a moment after the hand
 * stops), so there is no Save and nothing to lose: Done only closes.
 */

/** The reading column any screen keeps widest (Today's and the study
 *  dashboard's `--lane: 36rem`, index.css): what the board veils, so a shape
 *  placed in the margin here is in the margin on every screen. */
const LANE_REM = 36;
const FADE_REM = 8;
/** A new shape's size, as a share of the page's shorter side; a dot's. */
const NEW_SIZE = 0.06;
const NEW_DOT_SIZE = 0.025;
/** How close, in board pixels, a dragged shape comes before it clicks onto a line. */
const SNAP_PX = 6;
/** Changes of one kind closer together than this are one step of undo
 *  (a slider's drag, a run of arrow nudges). */
const MERGE_MS = 800;
/** How long the hand rests before the design is saved. */
const SAVE_MS = 300;

/** The size slider runs 0 to 100 over the sizes a shape may have, evenly in
 *  ratio, like the page's Size slider. */
const SIZE_SPAN = Math.log(CUSTOM_SIZE_MAX / CUSTOM_SIZE_MIN);
const sizeLevel = (size: number) => Math.round(100 * Math.log(size / CUSTOM_SIZE_MIN) / SIZE_SPAN);
const levelSize = (level: number) => CUSTOM_SIZE_MIN * Math.exp(SIZE_SPAN * level / 100);

const nameOf = (shape: CustomShape) => CUSTOM_SHAPE_NAMES[shape] ?? shape;

/** The page the design is drawn on: the settings screen's own canvas, whose
 *  size is the page's on this window. */
function pageBox(): { w: number; h: number } {
    const el = document.querySelector<HTMLElement>('[data-settings-root]') ?? document.querySelector<HTMLElement>('.page-canvas');
    const r = el?.getBoundingClientRect();
    return r && r.width > 40 && r.height > 40 ? { w: r.width, h: r.height } : { w: window.innerWidth, h: window.innerHeight };
}

/** Where a new shape goes: of sixty spots in the margins (anywhere, on a page
 *  with no margins), the one farthest from every shape already there. */
function freeSpot(marks: CustomMark[], box: { w: number; h: number }, marginPx: number): { x: number; y: number } {
    const side = Math.min(box.w, box.h);
    let best = { x: 0.5, y: 0.5 }, bestRoom = -Infinity;
    for (let i = 0; i < 60; i++) {
        let x: number;
        if (marginPx > 48) {
            const off = 24 + Math.random() * (marginPx - 48);
            x = (Math.random() < 0.5 ? off : box.w - off) / box.w;
        } else {
            x = 0.1 + Math.random() * 0.8;
        }
        const y = 0.08 + Math.random() * 0.84;
        const room = marks.reduce((least, m) =>
            Math.min(least, Math.hypot((m.x - x) * box.w, (m.y - y) * box.h) - m.size * side / 2), Infinity);
        if (room > bestRoom) { best = { x, y }; bestRoom = room; }
    }
    return best;
}

/** A shape as the panel draws it: the icon's outline in the text colour. */
function ShapeIcon({ shape, className }: { shape: CustomShape; className?: string }) {
    if (shape === 'dot') {
        return <svg viewBox="0 0 24 24" className={className} aria-hidden="true"><circle cx="12" cy="12" r="5" fill="currentColor" /></svg>;
    }
    return (
        <svg
            viewBox="0 0 24 24" className={className} aria-hidden="true"
            fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"
            dangerouslySetInnerHTML={{ __html: PATTERN_SHAPES[shape] }}
        />
    );
}

/** How far, in board pixels, a press may land from a shape's drawn line and
 *  still take it: a mouse's, a finger's. */
const LINE_REACH = 6;
const LINE_REACH_FINGER = 12;
/** The least square a shape is pressed by, past its line (`pick`'s last
 *  resort): a mouse's, a finger's. */
const SQUARE_LEAST = 28;
const SQUARE_LEAST_FINGER = 44;

/** The design as the pointer finds it: each shape's own lines widened by
 *  `reach` board pixels either side, drawn invisibly where the shape is, on
 *  top the later it was added, as the page stacks them. `pick` reads it with
 *  `elementsFromPoint`; the layer is clipped to the page, so what the page
 *  does not draw is not pressed either. */
function hitMarkup(marks: CustomMark[], short: number, reach: number): string {
    const r4 = (n: number) => Math.round(n * 10000) / 10000;
    return marks.map((m, i) => {
        const width = r4(2 * reach * 24 / Math.max(1, m.size * short));
        const box = `x="${r4((m.x - m.size / 2) * 100)}%" y="${r4((m.y - m.size / 2) * 100)}%" width="${r4(m.size * 100)}%" height="${r4(m.size * 100)}%"`;
        const body = m.shape === 'dot' ? '<circle cx="12" cy="12" r="12" fill="transparent"/>' : PATTERN_SHAPES[m.shape];
        // `painted`: a line by its stroke, a filled part (a dot, a paw's pads)
        // by its fill too; transparent paints, so it is hit and never seen.
        return `<svg ${box} viewBox="0 0 24 24" overflow="visible"><g data-hit-mark="${i}" transform="${customMarkTransform(m)}" fill="none" color="transparent" stroke="transparent" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" pointer-events="painted">${body}</g></svg>`;
    }).join('');
}

/** Whether board point `p` is inside a shape's square of side `side`, turned
 *  with it. */
function inSquare(m: CustomMark, centre: { x: number; y: number }, side: number, p: { x: number; y: number }): boolean {
    const r = -m.turn * Math.PI / 180;
    const dx = p.x - centre.x, dy = p.y - centre.y;
    const u = dx * Math.cos(r) - dy * Math.sin(r), v = dx * Math.sin(r) + dy * Math.cos(r);
    return Math.abs(u) <= side / 2 && Math.abs(v) <= side / 2;
}

type Gesture =
    | { kind: 'move'; pointer: number; i: number; grab: { x: number; y: number }; from: { x: number; y: number }; moved: boolean; key: string; copy: boolean }
    | { kind: 'scale'; pointer: number; i: number; start: CustomMark; d0: number; key: string }
    | { kind: 'turn'; pointer: number; i: number; start: CustomMark; a0: number; key: string }
    | { kind: 'pinch'; ids: [number, number]; i: number; start: CustomMark; d0: number; a0: number; key: string };

interface Guides { x: number | null; mirror: number | null; y: number | null }
const NO_GUIDES: Guides = { x: null, mirror: null, y: null };

export default function BackgroundEditor({ onClose }: { onClose: () => void }) {
    const { t } = useTranslation();
    const theme = useStore(s => s.theme);
    const tint = useStore(s => s.themeTint);
    const strength = useStore(s => s.patternStrength);
    const setPatternStrength = useStore(s => s.setPatternStrength);
    const saved = useStore(s => s.patternCustom);
    const setPatternCustom = useStore(s => s.setPatternCustom);
    const rootPx = useRootFontSize();
    // The `touch:` variant's own test (tailwind.config.js): no hover at all.
    const finger = useMediaQuery('(hover: none)');
    const titleId = useId();

    // ---- The design, its history and its saving ----------------------------
    const [design, setDesign] = useState<CustomDesign>(saved);
    const designRef = useRef(design);
    designRef.current = design;
    const past = useRef<CustomDesign[]>([]);
    const future = useRef<CustomDesign[]>([]);
    const last = useRef({ key: '', at: 0 });
    const [, setHistoryTick] = useState(0);
    const saveTimer = useRef<number>(0);
    const pending = useRef<CustomDesign | null>(null);
    // What the editor last handed the store, to tell its own write coming
    // back from a failed one put back.
    const sent = useRef(storedCustomDesign(saved));
    // Every write the editor has started, answered once each has: the store
    // puts a refused write back only when the last one on the wire answers,
    // so a newer write refused while an older one is still out is settled
    // only after that older one.
    const writes = useRef<Promise<unknown>>(Promise.resolve());
    // How many it has started (`sent` also changes when a write is put back).
    const started = useRef(0);
    const flush = useCallback(() => {
        window.clearTimeout(saveTimer.current);
        if (!pending.current) return;
        sent.current = storedCustomDesign(pending.current);
        started.current++;
        writes.current = Promise.allSettled([writes.current, setPatternCustom(pending.current)]);
        pending.current = null;
    }, [setPatternCustom]);
    const scheduleSave = (next: CustomDesign) => {
        pending.current = next;
        window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(flush, SAVE_MS);
    };
    useEffect(() => {
        // The last change is written when the page is left or hidden too (a
        // reload, a closed tab, a phone switching apps), not only on Done.
        const hidden = () => { if (document.visibilityState === 'hidden') flush(); };
        window.addEventListener('pagehide', flush);
        document.addEventListener('visibilitychange', hidden);
        return () => {
            window.removeEventListener('pagehide', flush);
            document.removeEventListener('visibilitychange', hidden);
            flush();
        };
    }, [flush]);
    // A write that failed is put back by the store, with its notice; the board
    // then shows what the page draws, not a design that was never kept. The
    // design that was not kept is one Redo away, which writes it again, and a
    // drag in hand ends: its shape may no longer be in the list.
    useEffect(() => {
        const row = storedCustomDesign(saved);
        if (row === sent.current || pending.current) return;
        sent.current = row;
        dropGesture();
        // The next change starts its own step of undo: merged into the run the
        // write cut short, it would leave Redo on a design it has moved past.
        last.current = { key: '', at: 0 };
        if (storedCustomDesign(designRef.current) !== row) {
            future.current.push(designRef.current);
            setHistoryTick(n => n + 1);
        }
        designRef.current = saved;
        setDesign(saved);
        setSelected(s => (s !== null && s < saved.marks.length ? s : null));
    }, [saved]);

    /** The design changes. `key` names a run of one change (a drag, a slider,
     *  nudges): the run is one step of undo. */
    const apply = (next: CustomDesign, key = '') => {
        const now = performance.now();
        const merge = key !== '' && key === last.current.key && (key.startsWith('g') || now - last.current.at < MERGE_MS);
        if (!merge) {
            past.current.push(designRef.current);
            if (past.current.length > 200) past.current.shift();
            future.current = [];
            setHistoryTick(n => n + 1);
        }
        last.current = { key, at: now };
        designRef.current = next;
        setDesign(next);
        scheduleSave(next);
    };
    const travel = (from: MutableRefObject<CustomDesign[]>, to: MutableRefObject<CustomDesign[]>) => {
        const back = from.current.pop();
        if (!back) return;
        dropGesture();
        to.current.push(designRef.current);
        last.current = { key: '', at: 0 };
        designRef.current = back;
        setDesign(back);
        scheduleSave(back);
        setHistoryTick(n => n + 1);
        setSelected(s => (s !== null && s < back.marks.length ? s : null));
    };
    const undo = () => travel(past, future);
    const redo = () => travel(future, past);

    // ---- Selection, and what the next shape looks like ----------------------
    const [selected, setSelected] = useState<number | null>(null);
    const mark = selected !== null ? design.marks[selected] ?? null : null;
    const nextStyle = useRef<{ size: number; colour: string | null }>({ size: NEW_SIZE, colour: null });
    const [ownColour, setOwnColour] = useState('#3b82f6');
    const [pop, setPop] = useState(0);

    const change = (i: number, patch: Partial<CustomMark>, key: string) => {
        const marks = designRef.current.marks.slice();
        if (!marks[i]) return;
        marks[i] = clampCustomMark({ ...marks[i], ...patch });
        if (patch.size !== undefined && marks[i].shape !== 'dot') nextStyle.current.size = marks[i].size;
        if (patch.colour !== undefined) nextStyle.current.colour = marks[i].colour;
        apply({ marks }, key);
    };

    // ---- The board: the page at its real proportions -------------------------
    // Measured again when the window changes (a phone turned on its side), so
    // the board keeps the page's proportions.
    const [page, setPage] = useState(pageBox);
    useEffect(() => {
        const measure = () => setPage(pageBox());
        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
    }, []);
    const shellRef = useRef<HTMLDivElement>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const boardRef = useRef<HTMLDivElement>(null);
    const shellWidth = useElementWidth(shellRef);
    const stageW = useElementWidth(stageRef);
    const stageH = useElementHeight(stageRef);
    // The panel goes beside the board where both fit, under it on a phone.
    const side = shellWidth === 0 || shellWidth >= 48 * rootPx;
    const pad = 16;
    const scale = stageW > 0 && stageH > 0 ? Math.min((stageW - 2 * pad) / page.w, (stageH - 2 * pad) / page.h) : 0;
    const bw = Math.max(0, page.w * scale), bh = Math.max(0, page.h * scale);
    const short = Math.min(bw, bh);
    const lanePage = LANE_REM * rootPx;
    const fadePage = FADE_REM * rootPx;
    // index.css: a canvas with 2rem beside the column each side veils the
    // column; a narrower one (a phone) veils the whole page evenly.
    const wide = page.w - 2 * lanePage - 4 * rootPx > 0;
    const marginPage = wide ? page.w / 2 - lanePage - fadePage / 2 : 0;

    const { ink, opacity } = patternInk(theme, tint, strength);
    const veil = wide ? laneVeil(theme, tint, strength, undefined, design) : narrowVeil(theme, tint, strength, undefined, design);
    const veilPaint = `rgb(var(--c-slate-${theme === 'dark' ? '900' : '100'}) / ${veil})`;
    const lane = lanePage * scale, fade = fadePage * scale;
    // The chosen shape is drawn over the veil, not under it, so it never
    // vanishes while it is moved across the reading column, and in full ink,
    // so the shape being placed, turned or coloured is seen at once (at the
    // page's strength a small one is a faint smudge, a colour a pale tint);
    // let go of, it goes back under the veil at the page's strength with the
    // rest, as the page will draw it.
    const markup = useMemo(
        () => customDesignMarkup(selected === null ? design : { marks: design.marks.filter((_, i) => i !== selected) }, ink, opacity, 'bge'),
        [design, ink, opacity, selected],
    );
    const heldMarkup = useMemo(() => (mark ? customDesignMarkup({ marks: [mark] }, ink, 1, 'bgh') : ''), [mark, ink]);

    // ---- Pointers on the board ---------------------------------------------
    const pointers = useRef(new Map<number, { x: number; y: number }>());
    const gesture = useRef<Gesture | null>(null);
    const gestureRun = useRef(0);
    const [guides, setGuides] = useState<Guides>(NO_GUIDES);
    const [turning, setTurning] = useState<number | null>(null);
    // The shape a mouse is over (its outline shows what a press would take),
    // and the cursor a drag holds until it ends, wherever the pointer goes.
    const [hover, setHover] = useState<number | null>(null);
    const [held, setHeld] = useState<string | null>(null);
    /** The gesture in hand ends where it is: the list it held a place in has
     *  changed (a delete, undo, redo, a write put back), and the shape now at
     *  that place is another one. Fingers still down start nothing new. */
    const dropGesture = () => {
        gesture.current = null;
        setGuides(NO_GUIDES);
        setTurning(null);
        setHeld(null);
        setHover(null);
    };

    const local = (e: { clientX: number; clientY: number }) => {
        const r = boardRef.current!.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const centre = (m: CustomMark) => ({ x: m.x * bw, y: m.y * bh });
    const squareOf = (m: CustomMark, touch: boolean) => Math.max(m.size * short, touch ? SQUARE_LEAST_FINGER : SQUARE_LEAST);

    /** The shape a press at board point `p` takes: the topmost whose drawn line
     *  is within reach (the hit layer), else the chosen one when `p` is inside
     *  its frame (a drag inside the frame moves it, as in any design tool),
     *  else the smallest whose square holds `p`. Off the page, none. */
    const pick = (p: { x: number; y: number }, client: { clientX: number; clientY: number }, touch: boolean): number | null => {
        if (p.x < 0 || p.y < 0 || p.x > bw || p.y > bh) return null;
        const marks = designRef.current.marks;
        for (const el of document.elementsFromPoint(client.clientX, client.clientY)) {
            const at = el.closest('[data-hit-mark]')?.getAttribute('data-hit-mark');
            if (at != null && marks[Number(at)]) return Number(at);
        }
        if (selected !== null && marks[selected] && inSquare(marks[selected], centre(marks[selected]), squareOf(marks[selected], touch), p)) return selected;
        let best: number | null = null, bestSide = Infinity;
        marks.forEach((m, i) => {
            const side = squareOf(m, touch);
            // The later of two the same size is drawn on top: it wins the tie.
            if (side <= bestSide && inSquare(m, centre(m), side, p)) { best = i; bestSide = side; }
        });
        return best;
    };
    const hitLayer = useMemo(
        () => (short > 0 ? hitMarkup(design.marks, short, finger ? LINE_REACH_FINGER : LINE_REACH) : ''),
        [design.marks, short, finger],
    );
    /** Each corner handle's resize cursor, turned with the chosen shape. */
    const cornerCursor = (corner: keyof typeof CORNER_ANGLES) => resizeCursor(CORNER_ANGLES[corner] + (mark?.turn ?? 0));

    const startPinch = () => {
        const i = selected;
        const m = i !== null ? designRef.current.marks[i] : null;
        if (i === null || !m || pointers.current.size !== 2) return;
        const [[ida, a], [idb, b]] = [...pointers.current.entries()];
        gesture.current = {
            kind: 'pinch', ids: [ida, idb], i, start: m, key: `g${++gestureRun.current}`,
            d0: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
            a0: Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI,
        };
        setGuides(NO_GUIDES);
    };

    const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        const p = local(e);
        pointers.current.set(e.pointerId, p);
        e.currentTarget.setPointerCapture(e.pointerId);
        if (pointers.current.size === 2) { setHeld(null); startPinch(); return; }
        if (pointers.current.size > 2) return;
        const target = e.target as Element;
        const handle = target.closest<HTMLElement>('[data-handle]');
        const key = `g${++gestureRun.current}`;
        if (handle && selected !== null && mark) {
            const c = centre(mark);
            if (handle.dataset.handle === 'scale') {
                gesture.current = { kind: 'scale', pointer: e.pointerId, i: selected, start: mark, d0: Math.max(4, Math.hypot(p.x - c.x, p.y - c.y)), key };
                setHeld(handle.style.cursor || null);
            } else {
                gesture.current = { kind: 'turn', pointer: e.pointerId, i: selected, start: mark, a0: angleAround(c, p), key };
                setTurning(mark.turn);
                setHeld('grabbing');
            }
            e.preventDefault();
            return;
        }
        const i = pick(p, e, e.pointerType === 'touch');
        if (i !== null) {
            const m = designRef.current.marks[i];
            setSelected(i);
            const c = centre(m);
            // Alt-drag copies; with the design full it moves, and says so.
            const copies = e.altKey && e.pointerType !== 'touch' && designRef.current.marks.length < MAX_CUSTOM_MARKS;
            gesture.current = {
                kind: 'move', pointer: e.pointerId, i, grab: { x: p.x - c.x, y: p.y - c.y }, from: p, moved: false, key,
                copy: copies,
            };
            setHeld(copies ? 'copy' : 'grabbing');
            // No text selection on the drag's way across the dialog; the focus
            // goes to the shape's own button by hand, so its keys (Delete,
            // the arrows) act on it next.
            e.preventDefault();
            boardRef.current?.querySelector<HTMLElement>(`[data-mark="${i}"]`)?.focus({ preventScroll: true });
            return;
        }
        setSelected(null);
        gesture.current = null;
    };

    const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
        if (!pointers.current.has(e.pointerId)) {
            // A mouse or pen with no button down: show which shape a press takes.
            if (e.pointerType !== 'touch' && boardRef.current) setHover(pick(local(e), e, false));
            return;
        }
        const p = local(e);
        pointers.current.set(e.pointerId, p);
        const g = gesture.current;
        if (!g || bw === 0) return;
        if (g.kind === 'pinch') {
            if (!inPinch(g.ids, e.pointerId)) return;
            const a = pointers.current.get(g.ids[0]), b = pointers.current.get(g.ids[1]);
            if (!a || !b) return;
            const d = Math.hypot(b.x - a.x, b.y - a.y);
            const turn = turnFromGrab(g.start.turn, g.a0, Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI, false);
            change(g.i, { size: g.start.size * d / g.d0, turn }, g.key);
            return;
        }
        if (g.pointer !== e.pointerId) return;
        const m = designRef.current.marks[g.i];
        if (!m) return;
        if (g.kind === 'move') {
            if (!g.moved && Math.hypot(p.x - g.from.x, p.y - g.from.y) < 3) return;
            if (!g.moved && g.copy && designRef.current.marks.length < MAX_CUSTOM_MARKS) {
                // Alt-drag: the copy is made where the shape is, on top, and
                // it is the copy that moves; with the move, one step of undo.
                apply({ marks: [...designRef.current.marks, { ...m }] }, g.key);
                g.i = designRef.current.marks.length - 1;
                setSelected(g.i);
            }
            g.moved = true;
            let x = (p.x - g.grab.x) / bw, y = (p.y - g.grab.y) / bh;
            let next = NO_GUIDES;
            if (!(e.ctrlKey || e.metaKey)) {
                // The page's middle, another shape's line, another shape's
                // mirror image across the middle: the nearest within reach.
                const others = designRef.current.marks.filter((_, j) => j !== g.i);
                const xs = [{ at: 0.5, mirror: null as number | null }, ...others.flatMap(o => [{ at: o.x, mirror: null }, { at: 1 - o.x, mirror: o.x }])];
                const ys = [0.5, ...others.map(o => o.y)];
                let bx = SNAP_PX, gx: { at: number; mirror: number | null } | null = null;
                for (const c of xs) { const d = Math.abs((c.at - x) * bw); if (d < bx) { bx = d; gx = c; } }
                let by = SNAP_PX, gy: number | null = null;
                for (const c of ys) { const d = Math.abs((c - y) * bh); if (d < by) { by = d; gy = c; } }
                if (gx) x = gx.at;
                if (gy !== null) y = gy;
                next = { x: gx ? gx.at : null, mirror: gx?.mirror ?? null, y: gy };
            }
            setGuides(next);
            change(g.i, { x, y }, g.key);
        } else if (g.kind === 'scale') {
            const c = centre(g.start);
            change(g.i, { size: g.start.size * Math.hypot(p.x - c.x, p.y - c.y) / g.d0 }, g.key);
        } else {
            const turn = turnFromGrab(g.start.turn, g.a0, angleAround(centre(m), p), e.shiftKey);
            const norm = ((turn % 360) + 540) % 360 - 180;
            setTurning(norm === -180 ? 180 : norm);
            change(g.i, { turn }, g.key);
        }
    };

    const onPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
        pointers.current.delete(e.pointerId);
        const g = gesture.current;
        if (g && (g.kind === 'pinch' ? inPinch(g.ids, e.pointerId) : g.pointer === e.pointerId)) {
            gesture.current = null;
            setGuides(NO_GUIDES);
            setTurning(null);
            setHeld(null);
        }
    };

    // ---- Adding --------------------------------------------------------------
    const full = design.marks.length >= MAX_CUSTOM_MARKS;
    const add = (shape: CustomShape, at?: { x: number; y: number }) => {
        const marks = designRef.current.marks;
        if (marks.length >= MAX_CUSTOM_MARKS) return;
        const spot = at ?? freeSpot(marks, page, marginPage);
        const next = clampCustomMark({
            shape, x: spot.x, y: spot.y, turn: 0,
            size: shape === 'dot' ? NEW_DOT_SIZE : nextStyle.current.size,
            colour: nextStyle.current.colour,
        });
        apply({ marks: [...marks, next] });
        setSelected(marks.length);
        setPop(n => n + 1);
    };

    // A shape dragged from the panel with a mouse or pen: a copy follows the
    // pointer and lands where it is let go over the board. A finger scrolls the
    // panel instead, and a tap adds.
    const [carry, setCarry] = useState<{ shape: CustomShape; x: number; y: number } | null>(null);
    const carryStart = useRef<{ shape: CustomShape; x: number; y: number; pointer: number } | null>(null);
    const swallowClick = useRef(false);
    const libraryDown = (shape: CustomShape) => (e: ReactPointerEvent<HTMLButtonElement>) => {
        swallowClick.current = false;
        if (e.pointerType === 'touch' || full) return;
        // A drag starts no text selection on its way across the dialog.
        e.preventDefault();
        carryStart.current = { shape, x: e.clientX, y: e.clientY, pointer: e.pointerId };
        e.currentTarget.setPointerCapture(e.pointerId);
    };
    const libraryMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
        const s = carryStart.current;
        if (!s || s.pointer !== e.pointerId) return;
        if (!carry && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 6) return;
        setCarry({ shape: s.shape, x: e.clientX, y: e.clientY });
    };
    const libraryUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
        const s = carryStart.current;
        carryStart.current = null;
        if (!s || !carry) return;
        setCarry(null);
        swallowClick.current = true;
        const r = boardRef.current?.getBoundingClientRect();
        if (r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
            add(s.shape, { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height });
        }
    };

    // ---- Duplicate, copy and paste, flip, delete -------------------------------
    /** A copy of `m` added on top, `steps` steps down and to the right of it:
     *  a step is a little more than half its size, so the copy is seen to be a
     *  copy and not drawn over the first. One whose centre would leave the
     *  page on any side (a shape may sit past the near edge too) goes where a
     *  new shape goes, the free spot farthest from every shape, so a row of
     *  pastes never piles up off the page, where no press can pick it, or on
     *  itself. A drag in hand ends: it would go on moving the first shape
     *  while the copy is the one chosen. */
    const addCopy = (m: CustomMark, steps: number) => {
        if (designRef.current.marks.length >= MAX_CUSTOM_MARKS) return;
        dropGesture();
        const step = Math.max(m.size * 0.7, 0.03) * steps;
        let x = m.x + step * short / Math.max(1, bw), y = m.y + step * short / Math.max(1, bh);
        if (x < 0 || x > 1 || y < 0 || y > 1) ({ x, y } = freeSpot(designRef.current.marks, page, marginPage));
        const copy = clampCustomMark({ ...m, x, y });
        apply({ marks: [...designRef.current.marks, copy] });
        setSelected(designRef.current.marks.length - 1);
        setPop(n => n + 1);
    };
    const duplicate = () => { if (mark) addCopy(mark, 1); };
    // What Ctrl+C took, and how many times it has been pasted since: each
    // paste lands a step further on, so a row of copies fans out.
    const clipboard = useRef<{ mark: CustomMark; pasted: number } | null>(null);
    const copyMark = () => { if (mark) clipboard.current = { mark, pasted: 0 }; };
    const paste = () => {
        const copied = clipboard.current;
        if (!copied || full) return;
        copied.pasted++;
        addCopy(copied.mark, copied.pasted);
    };
    // In the shape's own frame, before its turn: the turn stays as it was.
    const flipX = () => { if (mark && selected !== null) change(selected, { flipX: !mark.flipX }, ''); };
    const flipY = () => { if (mark && selected !== null) change(selected, { flipY: !mark.flipY }, ''); };
    const remove = () => {
        if (selected === null) return;
        dropGesture();
        apply({ marks: designRef.current.marks.filter((_, i) => i !== selected) });
        setSelected(null);
    };

    // ---- Keys -----------------------------------------------------------------
    const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
        const target = e.target as HTMLElement;
        if (target.closest('input, textarea, [contenteditable="true"]')) return;
        const mod = e.ctrlKey || e.metaKey;
        const k = e.key.toLowerCase();
        if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
        if (mod && k === 'y') { e.preventDefault(); redo(); return; }
        if (mod && k === 'v' && clipboard.current) { e.preventDefault(); paste(); return; }
        if (selected === null || !mark) return;
        if (mod && k === 'd') { e.preventDefault(); duplicate(); return; }
        if (mod && k === 'c') { e.preventDefault(); copyMark(); return; }
        // Figma's keys for the two flips.
        if (!mod && !e.altKey && e.shiftKey && k === 'h') { e.preventDefault(); flipX(); return; }
        if (!mod && !e.altKey && e.shiftKey && k === 'v') { e.preventDefault(); flipY(); return; }
        if (e.key === 'Delete' || e.key === 'Backspace') {
            // Only on the board or the dialog itself: on Done, Undo or a tile
            // it would delete a shape the person is not looking at.
            if (target !== e.currentTarget && !target.closest('[data-board]')) return;
            e.preventDefault(); remove(); return;
        }
        // The rest act on the board only, where the arrows have no other job.
        if (!target.closest('[data-board]')) return;
        const nudge = (e.shiftKey ? 10 : 2) / Math.max(1, bw);
        const nudgeY = (e.shiftKey ? 10 : 2) / Math.max(1, bh);
        const moves: Record<string, Partial<CustomMark>> = {
            ArrowLeft: { x: mark.x - nudge }, ArrowRight: { x: mark.x + nudge },
            ArrowUp: { y: mark.y - nudgeY }, ArrowDown: { y: mark.y + nudgeY },
            '[': { turn: mark.turn - 15 }, ']': { turn: mark.turn + 15 },
            '+': { size: mark.size * 1.1 }, '=': { size: mark.size * 1.1 }, '-': { size: mark.size / 1.1 },
        };
        const patch = moves[e.key];
        if (patch) { e.preventDefault(); change(selected, patch, `k${selected}${Object.keys(patch)[0]}`); }
    };

    // ---- The dialog -------------------------------------------------------------
    const dialogRef = useRef<HTMLDivElement>(null);
    // Done waits for the last change's write. One the server refuses is put
    // back by the store with its notice, and the editor stays open with that
    // change one Redo away, instead of closing on a design that was not kept.
    // A change made while Done waits is written and waited for in its turn.
    const closing = useRef(false);
    const close = async () => {
        if (closing.current) return;
        closing.current = true;
        try {
            for (;;) {
                flush();
                const mine = sent.current, count = started.current;
                await writes.current;
                if (pending.current || started.current !== count) continue;
                if (storedCustomDesign(useStore.getState().patternCustom) !== mine) return;
                break;
            }
        } finally {
            closing.current = false;
        }
        onClose();
    };
    useDialogFocus(true, dialogRef, {
        // Escape lets go of the chosen shape first, then closes.
        onEscape: () => { if (selected !== null) setSelected(null); else close(); },
        onBack: close,
    });
    // A shape let go of or deleted takes its panel, or its own button, with
    // it, and the focus that was there would fall to the page under the
    // dialog: it stays in the dialog, where the keys still work.
    // A copy made from a shape's button (Ctrl+D, Ctrl+V, Alt-drag) is the one
    // chosen, and the focus goes with it: a window coming back fires focus on
    // the button that has it again, and that would choose the first shape.
    useEffect(() => {
        const at = document.activeElement;
        if (selected !== null && at instanceof HTMLElement && at.dataset.mark !== undefined && at.dataset.mark !== String(selected)) {
            boardRef.current?.querySelector<HTMLElement>(`[data-mark="${selected}"]`)?.focus({ preventScroll: true });
        }
        const now = document.activeElement;
        if (!now || now === document.body) dialogRef.current?.focus({ preventScroll: true });
    }, [selected, design.marks.length]);
    const { anchor, accent } = usePortalAccent(true);
    useStudyClock(null, { enabled: true, layer: 'dialog' });

    // A shape just added or copied grows into place under its frame.
    const frameRef = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (pop === 0 || motionReduced()) return;
        frameRef.current?.animate(
            [{ transform: 'scale(0.6)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }],
            { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' },
        );
    }, [pop]);

    // Beside the board, the chosen shape's panel sits above the list of
    // shapes, so the list's top edge moves whenever that panel opens, closes
    // or grows: the list scrolls by the same amount, and the shapes on screen,
    // the one just pressed among them, stay where they were under the pointer.
    // Under the board one region scrolls, and the browser's scroll anchoring
    // keeps its place.
    const topRef = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const top = topRef.current, list = listRef.current;
        if (!side || !top || !list || typeof ResizeObserver === 'undefined') return;
        let last = top.offsetHeight;
        const watch = new ResizeObserver(() => {
            const h = top.offsetHeight;
            if (h !== last) list.scrollTop += h - last;
            last = h;
        });
        watch.observe(top);
        return () => watch.disconnect();
    }, [side]);

    const pageInkChip = patternInk(theme, tint, MAX_PATTERN_STRENGTH).ink;
    // A finger's handles are larger, so a small shape's frame is too: at the
    // mouse's size the four corners would close over the shape they hold.
    const frameSide = mark ? Math.max(mark.size * short, finger ? 48 : 24) + 10 : 0;
    const markCentre = mark ? centre(mark) : { x: 0, y: 0 };
    // The turn handle stands off the frame's top edge, which turns with the
    // shape; where that would put it off the board, it stands off the bottom.
    const up = mark ? { x: Math.sin(mark.turn * Math.PI / 180), y: -Math.cos(mark.turn * Math.PI / 180) } : { x: 0, y: -1 };
    const knobReach = frameSide / 2 + 40;
    const knobAt = mark ? { x: markCentre.x + up.x * knobReach, y: markCentre.y + up.y * knobReach } : null;
    const knobBelow = !!knobAt && (knobAt.x < -8 || knobAt.x > bw + 8 || knobAt.y < -8 || knobAt.y > bh + 8);
    // The angle while turning sits across the shape from the handle, where
    // the hand that turns it is not, clear of the frame's corners at any turn.
    const readoutReach = (knobBelow ? 1 : -1) * (frameSide / 2 + 28);
    const readoutAt = {
        x: Math.min(bw - 24, Math.max(24, markCentre.x + up.x * readoutReach)),
        y: Math.min(bh - 14, Math.max(14, markCentre.y + up.y * readoutReach)),
    };

    const board = (
        <div
            ref={boardRef}
            data-board=""
            // The page is drawn left to right in every language (the picture's
            // own coordinates), so the board is too.
            dir="ltr"
            role="group"
            aria-label={t("Page preview")}
            className="relative rounded-lg bg-slate-100 dark:bg-slate-900 shadow-[0_1px_3px_rgb(0_0_0/0.12),0_8px_24px_rgb(0_0_0/0.12)] ring-1 ring-black/10 dark:ring-white/10 select-none"
            style={{ width: bw, height: bh }}
        >
            {/* The page, clipped to its corners; the frame and its handles
                below are not, so a shape at an edge keeps all of them. */}
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-lg">
                {/* The shapes, drawn by the same code that draws the page. */}
                <svg className="absolute inset-0 h-full w-full" dangerouslySetInnerHTML={{ __html: markup }} />
                {/* The veil the page lays over its reading column, and a sketch of
                    the content that sits there, as a wallpaper preview shows chat. */}
                <div
                    className="absolute inset-0"
                    style={{
                        background: wide
                            ? `linear-gradient(90deg, transparent calc(50% - ${lane + fade}px), ${veilPaint} calc(50% - ${lane}px), ${veilPaint} calc(50% + ${lane}px), transparent calc(50% + ${lane + fade}px))`
                            : `linear-gradient(${veilPaint}, ${veilPaint})`,
                    }}
                />
                <div
                    className="absolute inset-y-0 flex flex-col opacity-60"
                    style={{
                        insetInlineStart: wide ? `calc(50% - ${lane * 0.9}px)` : '8%',
                        insetInlineEnd: wide ? `calc(50% - ${lane * 0.9}px)` : '8%',
                        paddingTop: bh * 0.06,
                        gap: Math.max(4, bh * 0.025),
                    }}
                >
                    <span className="h-[4%] w-2/5 rounded bg-slate-300/70 dark:bg-slate-700/70" />
                    <span className="h-[18%] rounded-md bg-white dark:bg-slate-800" />
                    <span className="h-[12%] rounded-md bg-white dark:bg-slate-800" />
                    <span className="h-[22%] rounded-md bg-white dark:bg-slate-800" />
                </div>
                {mark && (
                    <svg className="absolute inset-0 h-full w-full" dangerouslySetInnerHTML={{ __html: heldMarkup }} />
                )}
            </div>

            {guides.x !== null && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px bg-accent" style={{ left: guides.x * bw }} />}
            {guides.mirror !== null && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px border-s border-dashed border-accent" style={{ left: guides.mirror * bw }} />}
            {guides.y !== null && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 h-px bg-accent" style={{ top: guides.y * bh }} />}

            {/* One button per shape, over where it is drawn: what Tab and a
                screen reader reach. The pointer picks shapes by their drawn
                line (`pick`, the hit layer below), not by these squares: a
                large shape's square would take presses meant for a small
                shape inside it. */}
            {design.marks.map((m, i) => {
                const hit = squareOf(m, finger);
                return (
                    <button
                        key={i}
                        type="button"
                        data-mark={i}
                        aria-label={t(nameOf(m.shape))}
                        aria-pressed={selected === i}
                        onFocus={() => setSelected(i)}
                        // A screen reader's Enter presses without moving focus.
                        onClick={() => setSelected(i)}
                        className="pointer-events-none absolute rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        style={{ left: m.x * bw - hit / 2, top: m.y * bh - hit / 2, width: hit, height: hit, transform: `rotate(${m.turn}deg)` }}
                    />
                );
            })}
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-lg">
                <svg className="absolute inset-0 h-full w-full" dangerouslySetInnerHTML={{ __html: hitLayer }} />
            </div>
            {/* What a press would take, under a mouse. */}
            {hover !== null && hover !== selected && held === null && design.marks[hover] && (() => {
                const m = design.marks[hover];
                const side = squareOf(m, false);
                return (
                    <span
                        aria-hidden="true"
                        className="pointer-events-none absolute rounded-md outline-dashed outline-1 outline-slate-400 dark:outline-slate-500"
                        style={{ left: m.x * bw - side / 2, top: m.y * bh - side / 2, width: side, height: side, transform: `rotate(${m.turn}deg)` }}
                    />
                );
            })()}

            {mark && (
                <div
                    ref={frameRef}
                    aria-hidden="true"
                    className="pointer-events-none absolute"
                    style={{
                        left: markCentre.x - frameSide / 2, top: markCentre.y - frameSide / 2,
                        width: frameSide, height: frameSide, transform: `rotate(${mark.turn}deg)`,
                    }}
                >
                    <span className="absolute inset-0 rounded-sm border-[1.5px] border-accent" />
                    {([
                        ['topStart', '-top-1.5 -start-1.5'], ['topEnd', '-top-1.5 -end-1.5'],
                        ['bottomStart', '-bottom-1.5 -start-1.5'], ['bottomEnd', '-bottom-1.5 -end-1.5'],
                    ] as const).map(([corner, at]) => (
                        <span
                            key={corner}
                            data-handle="scale"
                            title={t("Drag to resize")}
                            className={cx(
                                'pointer-events-auto absolute h-3 w-3 touch:h-4 touch:w-4 rounded-sm border-2 border-accent bg-white',
                                // A target larger than the square it draws.
                                "before:absolute before:-inset-2 before:content-['']",
                                at,
                            )}
                            // Its arrows along the line this corner is pulled
                            // on, turned with the shape (the board is always
                            // left to right, so start is left).
                            style={{ cursor: cornerCursor(corner) }}
                        />
                    ))}
                    <span className={cx('absolute left-1/2 h-6 w-px -translate-x-1/2 bg-accent', knobBelow ? '-bottom-6' : '-top-6')} />
                    <span
                        data-handle="turn"
                        title={t("Drag to turn. Hold Shift for steps of 15°.")}
                        className={cx(
                            'pointer-events-auto absolute left-1/2 grid h-6 w-6 touch:h-8 touch:w-8 -translate-x-1/2 place-items-center rounded-full border-2 border-accent bg-white text-accent-fg shadow-sm cursor-grab',
                            knobBelow ? '-bottom-9 touch:-bottom-11' : '-top-9 touch:-top-11',
                            "before:absolute before:-inset-2 before:content-['']",
                        )}
                    >
                        <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                </div>
            )}
            {mark && turning !== null && (
                <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-md bg-slate-900 px-1.5 py-0.5 text-xs font-medium tabular-nums text-white shadow"
                    style={{ left: readoutAt.x, top: readoutAt.y }}
                >
                    {`${turning}°`}
                </span>
            )}

            {design.marks.length === 0 && (
                <p className="pointer-events-none absolute inset-x-0 top-1/2 mx-auto max-w-[80%] -translate-y-1/2 rounded-lg bg-white/90 px-3 py-2 text-center text-sm text-slate-700 shadow-sm dark:bg-slate-800/90 dark:text-slate-200">
                    {t("Add a shape from the list, then drag it where you like.")}
                </p>
            )}
        </div>
    );

    const selectedPanel = mark && selected !== null && (
        <section aria-label={t(nameOf(mark.shape))} className="space-y-3 border-b border-slate-200 p-4 dark:border-slate-700">
            <div className="flex items-center gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-700 dark:bg-slate-900 dark:text-slate-200">
                    <ShapeIcon shape={mark.shape} className="h-6 w-6" />
                </span>
                <h3 className="min-w-0 flex-1 truncate text-base font-semibold text-slate-900 dark:text-white">{t(nameOf(mark.shape))}</h3>
                <IconButton variant="neutral" label={t("Duplicate")} icon={<Copy className="h-4 w-4" aria-hidden="true" />} onClick={duplicate} disabled={full} aria-keyshortcuts="Control+D" />
                <IconButton variant="danger" label={t("Delete")} icon={<Trash2 className="h-4 w-4" aria-hidden="true" />} onClick={remove} />
            </div>
            <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-3">
                <span aria-hidden="true" className={LABEL}>{t("Colour")}</span>
                <SegmentedControl<'page' | 'own'>
                    label={t("Shape colour")}
                    value={mark.colour ? 'own' : 'page'}
                    onChange={v => change(selected, { colour: v === 'own' ? ownColour : null }, '')}
                    options={[
                        { value: 'page', title: t("A deeper shade of the background colour"), label: <Chip label={t("Background")} paint={pageInkChip} /> },
                        { value: 'own', label: <Chip label={t("Own colour")} paint={mark.colour ?? ownColour} /> },
                    ]}
                    block
                />
                {mark.colour && (
                    <div className="col-span-2" role="group" aria-label={t("Shape colour")}>
                        <ColorField
                            value={mark.colour}
                            onChange={hex => { setOwnColour(hex); change(selected, { colour: hex }, `c${selected}`); }}
                            colors={PROJECT_COLORS}
                        />
                    </div>
                )}
                <SliderLine
                    stacked={false}
                    name={t("Size")}
                    label={t("Shape size")}
                    min={0} max={100} step={1}
                    // A dot starts smaller than the other shapes, and goes back to that.
                    value={sizeLevel(mark.size)} fallback={sizeLevel(mark.shape === 'dot' ? NEW_DOT_SIZE : NEW_SIZE)}
                    onChange={v => change(selected, { size: levelSize(v) }, `s${selected}`)}
                    resetLabel={t("Reset shape size")}
                    glide={false}
                    room={5}
                />
                <SliderLine
                    stacked={false}
                    name={t("Turn")}
                    label={t("Shape turn")}
                    // -180 is the same turn as 180 and is kept as 180, so
                    // the track starts a degree in: its left end stays put.
                    min={-179} max={180} step={1} unit="°"
                    value={mark.turn} fallback={0}
                    onChange={v => change(selected, { turn: v }, `t${selected}`)}
                    resetLabel={t("Straighten")}
                    glide={false}
                />
                <span aria-hidden="true" className={LABEL}>{t("Flip")}</span>
                <div className="flex gap-2">
                    <IconButton
                        variant="neutral" label={t("Flip left to right")} onClick={flipX} aria-keyshortcuts="Shift+H"
                        icon={<CaretsToAxisDashedVertical className="h-4 w-4" aria-hidden="true" />}
                    />
                    <IconButton
                        variant="neutral" label={t("Flip upside down")} onClick={flipY} aria-keyshortcuts="Shift+V"
                        icon={<CaretsToAxisDashedHorizontal className="h-4 w-4" aria-hidden="true" />}
                    />
                </div>
            </div>
        </section>
    );

    const library = (
        <section aria-labelledby={`${titleId}-add`} className="p-4">
            <h3 id={`${titleId}-add`} className="text-base font-semibold text-slate-900 dark:text-white">{t("Add a shape")}</h3>
            {full && (
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{t("A design holds up to {{max}} shapes.", { max: MAX_CUSTOM_MARKS })}</p>
            )}
            {CUSTOM_SHAPE_GROUPS.map(group => (
                <div key={group.label} className="mt-3">
                    <p className="mb-1.5 text-sm text-slate-500 dark:text-slate-400">{t(group.label)}</p>
                    <div className="grid gap-1.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(2.75rem, 1fr))' }}>
                        {group.shapes.map(shape => (
                            <button
                                key={shape}
                                type="button"
                                data-shape-tile
                                disabled={full}
                                aria-label={t("Add {{shape}}", { shape: t(nameOf(shape)) })}
                                title={t(nameOf(shape))}
                                onPointerDown={libraryDown(shape)}
                                onPointerMove={libraryMove}
                                onPointerUp={libraryUp}
                                onPointerCancel={() => { carryStart.current = null; setCarry(null); }}
                                onClick={() => { if (swallowClick.current) { swallowClick.current = false; return; } add(shape); }}
                                className={cx(
                                    'grid h-11 place-items-center rounded-lg border border-slate-200 bg-white text-slate-700 transition-colors dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200',
                                    'can-hover:hover:border-slate-300 can-hover:hover:bg-slate-50 dark:can-hover:hover:border-slate-600 dark:can-hover:hover:bg-slate-700/60',
                                    'disabled:cursor-default disabled:opacity-40 [touch-action:pan-y]',
                                    FOCUS_RING,
                                )}
                            >
                                <ShapeIcon shape={shape} className="h-6 w-6" />
                            </button>
                        ))}
                    </div>
                </div>
            ))}
        </section>
    );

    const strengthLine = (
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 border-b border-slate-200 p-4 dark:border-slate-700">
            <SliderLine
                stacked={false}
                name={t("Strength")}
                label={t("Pattern strength")}
                min={MIN_PATTERN_STRENGTH} max={MAX_PATTERN_STRENGTH} step={PATTERN_STRENGTH_STEP}
                value={strength} fallback={DEFAULT_PATTERN_STRENGTH}
                onChange={v => void setPatternStrength(v)}
                resetLabel={t("Reset pattern strength to {{value}}", { value: DEFAULT_PATTERN_STRENGTH })}
            />
        </div>
    );

    // The safe-area insets are `safe-p-0` on the dialog itself (the four
    // physical edges, so a notch on either side is kept clear in RTL too).
    const shell: CSSProperties = { ...accent };

    return (
        <>
            <span ref={anchor} className="hidden" aria-hidden="true" />
            {createPortal((
                // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the editor's shortcuts belong to the whole dialog
                <div
                    ref={dialogRef}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby={titleId}
                    tabIndex={-1}
                    onKeyDown={onKeyDown}
                    className={cx(
                        'fixed inset-0 z-50 flex flex-col bg-white outline-none safe-p-0 dark:bg-slate-800',
                        // A drag's cursor (a corner's resize arrows, a grabbing
                        // hand, a copy) wherever the pointer goes until it ends,
                        // not each thing's own as it passes over them.
                        held !== null && '[&_*]:![cursor:inherit]',
                    )}
                    style={held !== null ? { ...shell, cursor: held } : shell}
                >
                    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-slate-200 px-4 dark:border-slate-700">
                        <h2 id={titleId} className="min-w-0 flex-1 truncate text-lg font-semibold text-slate-900 dark:text-white">{t("Your design")}</h2>
                        <IconButton label={t("Undo")} icon={<Undo2 className="h-5 w-5" aria-hidden="true" />} onClick={undo} disabled={past.current.length === 0} aria-keyshortcuts="Control+Z" />
                        <IconButton label={t("Redo")} icon={<Redo2 className="h-5 w-5" aria-hidden="true" />} onClick={redo} disabled={future.current.length === 0} aria-keyshortcuts="Control+Shift+Z" />
                        <Button variant="primary" onClick={close} className="ms-1">{t("Done")}</Button>
                    </header>
                    <div ref={shellRef} className={cx('flex min-h-0 flex-1', side ? 'flex-row' : 'flex-col')}>
                        {/* The stage takes the board's presses, so one around the
                            page lets go of the chosen shape, and clips what the
                            board draws past the page (a large shape's frame,
                            its handles, a hover outline): none of it ever lies
                            over the panel or the header, or takes their presses. */}
                        <div
                            ref={stageRef}
                            className={cx('relative grid min-h-0 min-w-0 flex-1 place-items-center overflow-hidden bg-slate-200/70 dark:bg-black/80 [touch-action:none]', !side && 'basis-[56%]')}
                            style={{ cursor: hover !== null ? 'grab' : undefined }}
                            onPointerDown={onPointerDown}
                            onPointerMove={onPointerMove}
                            onPointerUp={onPointerEnd}
                            onPointerCancel={onPointerEnd}
                            onPointerLeave={() => setHover(null)}
                        >
                            {scale > 0 && board}
                        </div>
                        <div
                            className={cx(
                                'min-h-0 bg-white dark:bg-slate-800',
                                side
                                    ? 'flex w-[22rem] shrink-0 flex-col border-s border-slate-200 dark:border-slate-700'
                                    : 'basis-[44%] overflow-y-auto overscroll-contain border-t border-slate-200 dark:border-slate-700',
                            )}
                        >
                            {side ? (
                                <>
                                    {/* Beside the board the chosen shape's controls stay
                                        in sight above the shapes, each part scrolling on
                                        its own: a shape added from far down the list
                                        shows its controls, and the list does not move. */}
                                    <div ref={topRef} className="max-h-[70%] shrink-0 overflow-y-auto overscroll-contain [&>*:last-child]:border-b-0">
                                        {strengthLine}
                                        {selectedPanel}
                                    </div>
                                    <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-slate-200 dark:border-slate-700">
                                        {library}
                                    </div>
                                </>
                            ) : (
                                <>
                                    {strengthLine}
                                    {selectedPanel}
                                    {library}
                                </>
                            )}
                        </div>
                    </div>
                    {carry && (
                        <span
                            aria-hidden="true"
                            className="pointer-events-none fixed z-[70] -translate-x-1/2 -translate-y-1/2 text-slate-700 drop-shadow dark:text-slate-200"
                            style={{ left: carry.x, top: carry.y, width: Math.max(24, NEW_SIZE * short), height: Math.max(24, NEW_SIZE * short) }}
                        >
                            <ShapeIcon shape={carry.shape} className="h-full w-full" />
                        </span>
                    )}
                </div>
            ), document.body)}
        </>
    );
}
