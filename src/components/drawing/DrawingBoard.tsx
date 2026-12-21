import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
// The page icons are renamed: a bare `File` here would hide the browser's File.
import { Eraser, File as BlankPage, FileSpreadsheet as GridPage, FileText as LinedPage, Redo2, Trash2, Undo2, X } from 'lucide-react';
import { useStore, themeKeyOf } from '../../store';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { usePortalAccent } from '../../hooks/usePortalAccent';
import { useStudyClock } from '../../hooks/useStudyClock';
import { useTapGuard } from '../../hooks/useTapGuard';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { isAppleOS, modShortcut, usePhysicalKeyboard } from '../../utils/platform';
import { shortcutLetter } from '../../utils/escapeKey';
import {
    EMPTY_HISTORY, ERASER_WIDTH, INKS, PAPERS, anyInk, commit, drawingFileName, exportRect, exportScale, inkBounds,
    isBlank, isEraserEnd, mayDraw, paperLines, redo, shownStrokes, smoothPressure, strokeSegments, undo,
    type BoardHistory, type BoardOp, type Box, type Ink, type Paper, type Stroke,
} from '../../utils/drawing';
import { ensureContrast, mixColors, parseColor, readVisualPalette, rgbToHex } from '../visuals/palette';
import { Button, IconButton } from '../ui/Button';
import { MenuItem, MenuPopover, menuTriggerKeys } from '../ui/Popover';
import SegmentedControl, { type Segment } from '../ui/SegmentedControl';
import { FILL_OVERLAY, FILL_PANEL } from '../ui/Dialog';
import { cx } from '../ui/vocabulary';

/**
 * A board to work something out by hand — with a mouse, a finger or a stylus —
 * and hand the result on as a picture (`onDone` gets a PNG `File`). The
 * assistant puts it in the message being written, like a photo
 * (`attachments/AttachMenu.tsx`); nothing here talks to the server.
 *
 * What is drawn is kept per `draftKey` until it is handed on: closing the board
 * (✕, Escape, Back, a tap beside it) never throws a drawing away, so it asks
 * nothing; opening it again finds the drawing as it was left.
 *
 * The board is the theme's page: light in the light theme, dark with light ink
 * in the dark one. The picture is that same page, as drawn: what the board
 * shows is what is sent, what the chat shows and what a download holds (a
 * picture flipped to dark ink on white looked nothing like the board it came
 * from).
 */

type Choice = Ink | 'eraser';

interface Draft { history: BoardHistory; choice: Choice; paper: Paper }

/** What is on each board, by `draftKey`, for as long as the page lives. */
const drafts = new Map<string, Draft>();

interface Colours { paper: string; line: string; ink: Record<Ink, string> }

/** The pen colours before they are fitted to the paper: blue, red and green as people write in them. */
const INK_SEED: Record<Exclude<Ink, 'ink'>, string> = { blue: '#2563eb', red: '#dc2626', green: '#16a34a' };

/** The colours for a paper and its ink: every pen at least 4.5:1 on the paper (it is writing), the lines a faint mix of the two. */
function coloursFor(paper: string, ink: string): Colours {
    const bg = parseColor(paper) ?? { r: 1, g: 1, b: 1 };
    const fit = (hex: string) => rgbToHex(ensureContrast(parseColor(hex)!, bg, 4.5));
    return {
        paper,
        line: mixColors(paper, ink, 0.16),
        ink: { ink, blue: fit(INK_SEED.blue), red: fit(INK_SEED.red), green: fit(INK_SEED.green) },
    };
}


const TOOL_ICON = 'h-4 w-4';

/** Draw a stroke's pieces (all of them, or the new ones while it is being drawn). */
function paintStroke(ctx: CanvasRenderingContext2D, stroke: Stroke, colours: Colours, final: boolean, from = 0): number {
    const segs = strokeSegments(stroke, final, from);
    ctx.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over';
    const colour = stroke.tool === 'eraser' ? '#000' : colours.ink[stroke.ink];
    ctx.strokeStyle = colour;
    ctx.fillStyle = colour;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const s of segs) {
        ctx.beginPath();
        if (s.x0 === s.x1 && s.y0 === s.y1 && !s.c) {
            // A tap is a dot: a line of no length draws nothing.
            ctx.arc(s.x0, s.y0, s.width / 2, 0, Math.PI * 2);
            ctx.fill();
            continue;
        }
        ctx.lineWidth = s.width;
        ctx.moveTo(s.x0, s.y0);
        if (s.c) ctx.quadraticCurveTo(s.c[0], s.c[1], s.x1, s.y1);
        else ctx.lineTo(s.x1, s.y1);
        ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
    return segs.length;
}

/**
 * The paper, in DEVICE pixels so each line lands on whole pixels and stays
 * sharp: `rect` is the part of the page (CSS pixels from the board's corner)
 * the canvas shows, which for a picture may reach past the board's edge;
 * `scale` is its device pixels per CSS pixel.
 */
function paintPaper(ctx: CanvasRenderingContext2D, rect: Box, scale: number, paper: Paper, colours: Colours) {
    const w = ctx.canvas.width, h = ctx.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = colours.paper;
    ctx.fillRect(0, 0, w, h);
    const { rows, columns } = paperLines(paper, rect);
    const lw = Math.max(1, Math.round(scale));
    ctx.fillStyle = colours.line;
    for (const y of rows) ctx.fillRect(0, Math.round((y - rect.y0) * scale) - Math.floor(lw / 2), w, lw);
    for (const x of columns) ctx.fillRect(Math.round((x - rect.x0) * scale) - Math.floor(lw / 2), 0, lw, h);
}

/** Every stroke on the board onto a clear canvas whose transform is already set. */
function paintInk(ctx: CanvasRenderingContext2D, done: readonly BoardOp[], colours: Colours) {
    for (const s of shownStrokes(done)) paintStroke(ctx, s, colours, true);
}

/** Whether the ink canvas still shows a pen line after an eraser went over the
 *  board: its pixels read inside the pen lines' box. A canvas that cannot be
 *  read counts as inked, so the hand-on is never turned off by mistake, and so
 *  does ink past the canvas's edge (the board got smaller after it was drawn),
 *  which the picture still takes in. */
function inkLeft(canvas: HTMLCanvasElement, done: readonly BoardOp[], cssWidth: number): boolean {
    const box = inkBounds(done);
    if (!box) return false;
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof ctx.getImageData !== 'function' || !cssWidth) return true;
    const s = canvas.width / cssWidth;
    if (box.x1 * s > canvas.width || box.y1 * s > canvas.height) return true;
    const x0 = Math.max(0, Math.floor(box.x0 * s)), y0 = Math.max(0, Math.floor(box.y0 * s));
    const x1 = Math.min(canvas.width, Math.ceil(box.x1 * s)), y1 = Math.min(canvas.height, Math.ceil(box.y1 * s));
    if (x1 <= x0 || y1 <= y0) return false;
    try {
        return anyInk(ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data);
    } catch {
        return true;
    }
}

/**
 * The drawing as a PNG: framed round the drawing with its margin
 * (`exportRect`), at twice the board's resolution unless that passes 2048
 * pixels, in the board's own `colours`. The ink is drawn on a layer of its
 * own first, so the eraser takes out ink and never the paper's lines.
 */
async function pictureOf(done: readonly BoardOp[], paper: Paper, colours: Colours): Promise<Blob | null> {
    const ink = inkBounds(done);
    if (!ink) return null;
    // A line dragged off the board's top or left edge goes on in the history,
    // but nobody saw that part: the picture frames and shows only the ink on
    // the board's side of those edges (the board starts there whatever its size).
    const bounds = { ...ink, x0: Math.max(0, ink.x0), y0: Math.max(0, ink.y0) };
    if (bounds.x1 <= bounds.x0 || bounds.y1 <= bounds.y0) return null;
    const rect = exportRect(bounds);
    const scale = exportScale(rect);
    const w = Math.max(1, Math.round((rect.x1 - rect.x0) * scale));
    const h = Math.max(1, Math.round((rect.y1 - rect.y0) * scale));
    const page = document.createElement('canvas');
    const layer = document.createElement('canvas');
    page.width = layer.width = w;
    page.height = layer.height = h;
    const pctx = page.getContext('2d');
    const lctx = layer.getContext('2d');
    if (!pctx || !lctx) return null;
    paintPaper(pctx, rect, scale, paper, colours);
    lctx.setTransform(scale, 0, 0, scale, -rect.x0 * scale, -rect.y0 * scale);
    lctx.beginPath();
    lctx.rect(0, 0, rect.x1, rect.y1);
    lctx.clip();
    paintInk(lctx, done, colours);
    pctx.drawImage(layer, 0, 0);
    return new Promise(resolve => page.toBlob(b => resolve(b), 'image/png'));
}

interface Props {
    open: boolean;
    onClose: () => void;
    /** The finished drawing. The board has already let it go (its draft is empty). */
    onDone: (file: File) => void;
    /** Which drawing this board keeps between openings. */
    draftKey: string;
    /** The button that hands the drawing on. */
    doneLabel: string;
}

export default function DrawingBoard(props: Props) {
    return props.open ? <BoardDialog {...props} /> : null;
}

/** A stroke being drawn: its pointer, its pieces so far, where the board was when it began. */
interface Live { id: number; stroke: Stroke; drawn: number; left: number; top: number; pressure: number | null }

function BoardDialog({ onClose, onDone, draftKey, doneLabel }: Props) {
    const { t } = useTranslation();
    const titleId = useId();
    const overlayRef = useRef<HTMLDivElement>(null);
    const dialogRef = useRef<HTMLDivElement>(null);
    const areaRef = useRef<HTMLDivElement>(null);
    const paperRef = useRef<HTMLCanvasElement>(null);
    const inkRef = useRef<HTMLCanvasElement>(null);
    const ringRef = useRef<HTMLDivElement>(null);
    const paperButtonRef = useRef<HTMLButtonElement>(null);
    const mouse = usePhysicalKeyboard();
    const themeKey = useStore(s => themeKeyOf(s.theme, s.themeTint));
    const colours = useMemo(() => {
        const p = readVisualPalette(themeKey);
        return coloursFor(p.bg, p.fg);
    }, [themeKey]);

    const saved = drafts.get(draftKey);
    const [history, setHistory] = useState<BoardHistory>(saved?.history ?? EMPTY_HISTORY);
    const [choice, setChoice] = useState<Choice>(saved?.choice ?? 'ink');
    const [paper, setPaper] = useState<Paper>(saved?.paper ?? 'blank');
    const [paperMenu, setPaperMenu] = useState(false);
    const [busy, setBusy] = useState(false);
    const [size, setSize] = useState({ w: 0, h: 0 });

    // The latest values for the pointer and key handlers, which are bound once.
    const historyRef = useRef(history);
    const choiceRef = useRef(choice);
    choiceRef.current = choice;
    const coloursRef = useRef(colours);
    coloursRef.current = colours;
    /** The pen colour the eraser goes back to, and draws a stylus's eraser end beside. */
    const lastInk = useRef<Ink>(choice === 'eraser' ? 'ink' : choice);
    const live = useRef<Live | null>(null);
    const penSeen = useRef(false);
    /** The operations the ink canvas shows now, and at what size: a redraw is skipped when they match. */
    const painted = useRef<{ done: readonly BoardOp[]; key: string } | null>(null);

    useEffect(() => {
        drafts.set(draftKey, { history, choice, paper });
    }, [draftKey, history, choice, paper]);

    const apply = useCallback((next: BoardHistory) => {
        if (next === historyRef.current) return;
        historyRef.current = next;
        setHistory(next);
    }, []);

    useDialogFocus(true, dialogRef, { onEscape: () => onClose() });
    const backdrop = useTapGuard(onClose, true);
    const { anchor, accent } = usePortalAccent(true);
    useStudyClock(null, { enabled: true, layer: 'dialog' });

    // The panel's own width decides the head, never the window's: a title when
    // there is room for it beside the buttons, none on a phone.
    const panelWidth = useElementWidth(dialogRef);
    const rootPx = useRootFontSize();
    const wide = panelWidth >= 36 * rootPx;

    // The board's size in CSS pixels, followed through a resize or a turned phone.
    useLayoutEffect(() => {
        const el = areaRef.current;
        if (!el) return;
        const measure = () => setSize(s => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    // The paper: redrawn when its kind or the size changes.
    useLayoutEffect(() => {
        const canvas = paperRef.current;
        if (!canvas || !size.w || !size.h) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(size.w * dpr);
        canvas.height = Math.round(size.h * dpr);
        const ctx = canvas.getContext('2d');
        if (ctx) paintPaper(ctx, { x0: 0, y0: 0, x1: size.w, y1: size.h }, dpr, paper, colours);
    }, [size, paper, colours]);

    // The ink: redrawn from the operations, unless the canvas already shows
    // them (a stroke just finished is already on it, drawn as it came).
    useLayoutEffect(() => {
        const canvas = inkRef.current;
        if (!canvas || !size.w || !size.h) return;
        const dpr = window.devicePixelRatio || 1;
        const key = `${size.w}x${size.h}@${dpr}|${themeKey}`;
        if (painted.current?.done === history.done && painted.current.key === key) return;
        canvas.width = Math.round(size.w * dpr);
        canvas.height = Math.round(size.h * dpr);
        const ctx = canvas.getContext('2d');
        painted.current = { done: history.done, key };
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        paintInk(ctx, history.done, colours);
        // A stroke still being drawn when the board changed size goes back on too.
        const l = live.current;
        if (l) l.drawn = paintStroke(ctx, l.stroke, colours, false);
    }, [size, history, colours, themeKey]);

    // Every pen line can be rubbed out, and then there is nothing to send. The
    // pixels are read only when an eraser stroke is on the board, after the
    // ink above has been drawn (or was already on the canvas, drawn live).
    const [wiped, setWiped] = useState(false);
    useEffect(() => {
        const canvas = inkRef.current;
        const erased = shownStrokes(history.done).some(s => s.tool === 'eraser');
        setWiped(!!canvas && erased && !inkLeft(canvas, history.done, size.w));
    }, [history, size]);

    // Drawing. Native listeners on the canvas: the samples a fast stylus sends
    // between two frames (`getCoalescedEvents`), and `preventDefault` on a
    // touch so the page neither scrolls nor zooms under the pen.
    useEffect(() => {
        const canvas = inkRef.current;
        if (!canvas) return;
        const sizeKey = () => painted.current?.key ?? '';
        const ctxOf = () => {
            const ctx = canvas.getContext('2d');
            if (ctx) { const dpr = canvas.width / Math.max(1, canvas.clientWidth || 1); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); }
            return ctx;
        };
        const add = (l: Live, e: PointerEvent) => {
            const x = e.clientX - l.left, y = e.clientY - l.top;
            const p = l.stroke.points;
            const n = p.length;
            // Samples under a pixel apart add nothing but beading.
            if (n >= 3 && Math.hypot(x - p[n - 3], y - p[n - 2]) < 0.75) return;
            const pressure = l.stroke.pressure ? (l.pressure = smoothPressure(l.pressure, e.pressure)) : 0.5;
            p.push(x, y, pressure);
        };
        const paintNew = (l: Live, final: boolean) => {
            const ctx = ctxOf();
            if (ctx) l.drawn += paintStroke(ctx, l.stroke, coloursRef.current, final, l.drawn);
        };
        const ring = (e: PointerEvent | null) => {
            const el = ringRef.current;
            if (!el) return;
            const show = !!e && e.pointerType !== 'touch' && choiceRef.current === 'eraser';
            el.style.display = show ? 'block' : 'none';
            if (show) {
                const r = canvas.getBoundingClientRect();
                el.style.transform = `translate(${e.clientX - r.left}px, ${e.clientY - r.top}px)`;
            }
        };
        const down = (e: PointerEvent) => {
            if (!mayDraw(e, { drawing: !!live.current, penSeen: penSeen.current })) return;
            if (e.pointerType === 'pen') penSeen.current = true;
            e.preventDefault();
            try { canvas.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer has nothing to capture */ }
            const r = canvas.getBoundingClientRect();
            const chosen = choiceRef.current;
            const stroke: Stroke = {
                tool: chosen === 'eraser' || isEraserEnd(e) ? 'eraser' : 'pen',
                ink: chosen === 'eraser' ? lastInk.current : chosen,
                pressure: e.pointerType === 'pen',
                points: [],
            };
            const l: Live = { id: e.pointerId, stroke, drawn: 0, left: r.left, top: r.top, pressure: null };
            live.current = l;
            add(l, e);
        };
        const move = (e: PointerEvent) => {
            ring(e);
            const l = live.current;
            if (!l || l.id !== e.pointerId) return;
            e.preventDefault();
            const samples = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
            for (const s of samples.length ? samples : [e]) add(l, s);
            paintNew(l, false);
        };
        const end = (e: PointerEvent) => {
            const l = live.current;
            if (!l || l.id !== e.pointerId) return;
            live.current = null;
            if (e.type === 'pointerup') add(l, e);
            paintNew(l, true);
            const next = commit(historyRef.current, { kind: 'stroke', stroke: l.stroke });
            // The canvas already shows this stroke: no redraw for it.
            painted.current = { done: next.done, key: sizeKey() };
            apply(next);
        };
        const leave = () => ring(null);
        // A long press on a touch screen opens the page's menu, which a slow
        // line drawn with a finger is.
        const noMenu = (e: Event) => e.preventDefault();
        canvas.addEventListener('pointerdown', down);
        canvas.addEventListener('pointermove', move);
        canvas.addEventListener('pointerup', end);
        canvas.addEventListener('pointercancel', end);
        // Capture lost with no pointerup after it: the line ends there, or
        // the board would wait for it and ignore every pen and button.
        canvas.addEventListener('lostpointercapture', end);
        canvas.addEventListener('pointerleave', leave);
        canvas.addEventListener('contextmenu', noMenu);
        return () => {
            canvas.removeEventListener('pointerdown', down);
            canvas.removeEventListener('pointermove', move);
            canvas.removeEventListener('pointerup', end);
            canvas.removeEventListener('pointercancel', end);
            canvas.removeEventListener('lostpointercapture', end);
            canvas.removeEventListener('pointerleave', leave);
            canvas.removeEventListener('contextmenu', noMenu);
        };
    }, [apply]);

    const blank = isBlank(history.done) || wiped;
    const empty = shownStrokes(history.done).length === 0;
    const doUndo = useCallback(() => { if (!live.current) apply(undo(historyRef.current)); }, [apply]);
    const doRedo = useCallback(() => { if (!live.current) apply(redo(historyRef.current)); }, [apply]);
    const doClear = () => { if (!live.current) apply(commit(historyRef.current, { kind: 'clear' })); };

    // Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z), and ⌘ on a Mac, while focus is on the board.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!(e.ctrlKey || e.metaKey) || e.altKey || e.defaultPrevented) return;
            const dialog = dialogRef.current;
            const active = document.activeElement;
            // A menu or another dialog over the board keeps its own keys.
            if (!dialog || (active && active !== document.body && !dialog.contains(active))) return;
            // The physical key on a layout with no Latin letters: Ctrl+Z types я on a Russian one.
            const key = shortcutLetter(e);
            if (key === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); }
            else if ((key === 'z' && e.shiftKey) || key === 'y') { e.preventDefault(); doRedo(); }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [doUndo, doRedo]);

    const pick = (next: Choice) => {
        setChoice(next);
        if (next !== 'eraser') lastInk.current = next;
    };

    const finish = async () => {
        if (busy || blank) return;
        setBusy(true);
        try {
            const blob = await pictureOf(historyRef.current.done, paper, coloursRef.current);
            if (!blob) return;
            const at = new Date();
            const file = new File([blob], drawingFileName(t("Drawing"), at), { type: 'image/png', lastModified: at.getTime() });
            drafts.delete(draftKey);
            apply(EMPTY_HISTORY);
            onDone(file);
        } finally {
            setBusy(false);
        }
    };

    // A portal's events still bubble through the React tree, into the chat
    // panel's file drop; a file dragged over the board, or the dimmed page
    // round it, is not one for it. Stopped on the overlay itself, before React
    // sees it, and refused there so the browser does not open the file either.
    useEffect(() => {
        const el = overlayRef.current;
        if (!el) return;
        const noDrop = (e: DragEvent) => {
            e.stopPropagation();
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
        };
        const kinds = ['dragenter', 'dragover', 'dragleave', 'drop'] as const;
        for (const k of kinds) el.addEventListener(k, noDrop);
        return () => { for (const k of kinds) el.removeEventListener(k, noDrop); };
    }, []);

    const inkNames: Record<Ink, string> = {
        ink: t("Pen"), blue: t("Blue pen"), red: t("Red pen"), green: t("Green pen"),
    };
    const tools: Segment<Choice>[] = [
        ...INKS.map(ink => ({
            value: ink as Choice,
            title: inkNames[ink],
            label: (
                <>
                    <span aria-hidden="true" className="block h-4 w-4 rounded-full" style={{ backgroundColor: colours.ink[ink] }} />
                    <span className="sr-only">{inkNames[ink]}</span>
                </>
            ),
        })),
        {
            value: 'eraser',
            title: t("Eraser"),
            label: (
                <>
                    <Eraser className={TOOL_ICON} aria-hidden="true" />
                    <span className="sr-only">{t("Eraser")}</span>
                </>
            ),
        },
    ];
    const paperNames: Record<Paper, string> = { blank: t("Blank"), lined: t("Lined"), grid: t("Grid") };
    // Pages, never a bare square: alone in the footer a square read as a checkbox.
    const paperIcons: Record<Paper, typeof BlankPage> = { blank: BlankPage, lined: LinedPage, grid: GridPage };
    const PaperIcon = paperIcons[paper];
    // The keys a mouse user has, in the button's name; nothing on a touch screen.
    const undoLabel = mouse ? `${t("Undo")} (${modShortcut('Z')})` : t("Undo");
    const redoLabel = mouse ? `${t("Redo")} (${isAppleOS() ? '⇧⌘Z' : modShortcut('Y')})` : t("Redo");

    return (
        <>
            <span ref={anchor} className="hidden" aria-hidden="true" />
            {createPortal((
                <div ref={overlayRef} className={`fixed inset-0 z-[58] flex items-stretch justify-center sm:items-center ${FILL_OVERLAY}`} style={accent}>
                    <div className="absolute inset-0 bg-black/50" {...backdrop} aria-hidden="true" />
                    <div
                        ref={dialogRef}
                        tabIndex={-1}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby={titleId}
                        className={`board-frame relative flex w-full flex-col overflow-hidden bg-white shadow-2xl outline-none dark:bg-slate-800 sm:max-w-5xl sm:rounded-2xl ${FILL_PANEL}`}
                    >
                        <div className="flex shrink-0 items-center gap-1 py-2 ps-3 pe-2 sm:ps-5">
                            <h2 id={titleId} className={wide ? 'me-auto min-w-0 truncate text-base font-semibold text-slate-900 dark:text-white' : 'sr-only'}>
                                {t("Drawing board")}
                            </h2>
                            <div className={cx('flex items-center gap-1', !wide && 'me-auto')}>
                                <IconButton label={undoLabel} icon={<Undo2 className="h-5 w-5" aria-hidden="true" />} disabled={!history.done.length} onClick={doUndo} aria-keyshortcuts="Control+Z Meta+Z" />
                                <IconButton label={redoLabel} icon={<Redo2 className="h-5 w-5" aria-hidden="true" />} disabled={!history.undone.length} onClick={doRedo} aria-keyshortcuts="Control+Y Control+Shift+Z Meta+Shift+Z" />
                                <IconButton label={t("Clear")} icon={<Trash2 className="h-5 w-5" aria-hidden="true" />} disabled={empty} onClick={doClear} />
                            </div>
                            <span aria-hidden="true" className="mx-1 h-6 w-px shrink-0 bg-slate-200 dark:bg-slate-700" />
                            <IconButton label={t("Close")} icon={<X className="h-5 w-5" aria-hidden="true" />} onClick={onClose} />
                        </div>

                        <div ref={areaRef} className="relative min-h-0 flex-1 overflow-hidden border-y border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
                            <canvas ref={paperRef} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />
                            <canvas
                                ref={inkRef}
                                role="img"
                                aria-label={t("Drawing area")}
                                className={cx('absolute inset-0 h-full w-full touch-none select-none [-webkit-touch-callout:none]', choice === 'eraser' ? 'cursor-none' : 'cursor-crosshair')}
                            />
                            {/* Where the eraser will rub out, under a mouse or a hovering stylus. */}
                            {/* Placed by the pointer's own x and y, measured from
                                the board's left edge in either writing direction. */}
                            <div
                                ref={ringRef}
                                aria-hidden="true"
                                className="pointer-events-none absolute hidden rounded-full border border-slate-500"
                                style={{ left: -ERASER_WIDTH / 2, top: -ERASER_WIDTH / 2, width: ERASER_WIDTH, height: ERASER_WIDTH }}
                            />
                        </div>

                        <div className={cx('flex shrink-0 gap-2 px-3 py-3 sm:px-5', wide ? 'items-center' : 'flex-col')}>
                            <div className={cx('flex items-center gap-2', !wide && 'w-full')}>
                                <div className={cx(!wide && 'min-w-0 flex-1')}>
                                    <SegmentedControl label={t("Pen and eraser")} value={choice} options={tools} onChange={pick} block={!wide} />
                                </div>
                                <IconButton
                                    ref={paperButtonRef}
                                    variant="subtle"
                                    label={t("Paper: {{kind}}", { kind: paperNames[paper] })}
                                    icon={<PaperIcon className="h-5 w-5" aria-hidden="true" />}
                                    aria-haspopup="menu"
                                    aria-expanded={paperMenu}
                                    onClick={() => setPaperMenu(o => !o)}
                                    onKeyDown={menuTriggerKeys(() => setPaperMenu(true))}
                                />
                                <MenuPopover open={paperMenu} onClose={() => setPaperMenu(false)} anchorRef={paperButtonRef} label={t("Paper type")}>
                                    {PAPERS.map(kind => {
                                        const Icon = paperIcons[kind];
                                        return (
                                            <MenuItem
                                                key={kind}
                                                current={kind === paper}
                                                icon={<Icon className="h-4 w-4" />}
                                                onSelect={() => { setPaper(kind); setPaperMenu(false); paperButtonRef.current?.focus(); }}
                                            >
                                                {paperNames[kind]}
                                            </MenuItem>
                                        );
                                    })}
                                </MenuPopover>
                            </div>
                            <Button
                                variant="primary"
                                className={cx(wide && 'ms-auto')}
                                block={!wide}
                                busy={busy}
                                disabled={blank}
                                title={blank ? t("Draw something first") : undefined}
                                onClick={() => { void finish(); }}
                            >
                                {doneLabel}
                            </Button>
                        </div>
                    </div>
                </div>
            ), document.body)}
        </>
    );
}
