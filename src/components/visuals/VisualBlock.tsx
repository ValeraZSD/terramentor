import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type CSSProperties, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import { AlertTriangle, Check, Code2, Copy, Download, Flag, Loader2, Maximize2, MessageSquareWarning, Minimize2, MoreHorizontal, Brush, Hourglass, PenLine, Wrench, X } from 'lucide-react';
import { isQuestionSurface, loadRenderer, SELF_THEMING_KINDS, VISUAL_KIND_LABELS, WIDTH_FREE_KINDS, type VisualRenderer } from './registry';
import { hasKnownGood, rendererIsBroken } from './rendererHealth';
import { isVisualBrief, isUndrawnError, type UndrawnReason, isConnectionFailure, waitsForPermission } from './resolveBrief';
import { buildSignal, buildWatchChange, NOTHING_WATCHED, type BuildWatched } from './buildWatch';
import { visualOrigin } from '../../utils/taskPlace';
import { paperUnder, readVisualPalette } from './palette';
import { stampArrivalOrder, settleArrival, ARRIVAL_STAGE_MS } from './arrival';
import ExportVisualModal from './ExportVisualModal';
import { textTwinFor, twinHasBody, type TextTwin } from './textTwin';
import { useStore, themeKeyOf } from '../../store';
import { api } from '../../api';
import { copyText } from '../../utils/clipboard';
import { repairPercent, type RepairProgress } from './repairProgress';
import { useTranslation } from 'react-i18next';
import { k } from '../../i18n';
import { Button, IconButton } from '../ui/Button';
import { Explain } from '../ui/Disclosure';
import { aiFailure } from '../../utils/failureText';
import { TextArea } from '../ui/Field';
import { cx } from '../ui/vocabulary';
import { MenuItem, MenuPopover, menuTriggerKeys } from '../ui/Popover';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useWordsFit } from '../../hooks/useWordsFit';
import { announce } from '../../utils/a11y';
import { motionReduced } from '../../utils/accessibility';
import { scrolledFromStart } from '../../utils/direction';
import { ReportedNote, ReportItemDialog } from '../ui/ReportItem';
import { useItemReports, useReportOn } from '../../utils/itemReportStore';
import { visualRef } from '../../utils/itemReports';
import PlayOverlay, { PlayLeaving } from '../ui/PlayOverlay';
import ScrollMeter from './ScrollMeter';
import { percent } from '../../utils/percent';

/** Kinds rendered inside a sandboxed iframe, whose pixels the page cannot read. */
const IFRAME_KINDS: ReadonlySet<string> = new Set(['p5', 'scene3d', 'widget']);
// Kinds whose stage holds controls (an animation's pause button, a sketch, a
// widget): `role="img"` would make every control inside it presentational,
// so these stages are a named group instead.
const INTERACTIVE_KINDS: ReadonlySet<string> = new Set(['animation', 'p5', 'scene3d', 'widget']);
// A function graph holds the fields its Values button opens, except in a
// question, where it is drawn without them (renderPlot).
const stageHoldsControls = (kind: string, surface?: string) =>
    INTERACTIVE_KINDS.has(kind) || (kind === 'plot' && !isQuestionSurface(surface));
// Kinds that move by themselves. They arrive still, on a frame, under a Play
// button (ui/PlayOverlay): one that started the moment it was drawn played its
// first loop to nobody when it was further down a lesson, and met a reader
// who scrolled to it halfway through. A graph, a diagram or a widget never
// moves on its own, so it is never held.
// A 3D scene is held only when it moves (renderScene3d): one that stands still
// is there to be turned at once.
const STILL_KINDS = new Set(['animation', 'p5', 'scene3d']);

/**
 * The text twin, for a screen reader and an agent reading the page: the
 * chart's rows as a table, the diagram's arrows as a list (see textTwin.ts).
 * Visually hidden; the stage points at it with `aria-describedby`.
 */
function TwinText({ id, twin }: { id: string; twin: TextTwin }) {
    const shown = twin.table?.rows.length ?? twin.lines?.length ?? 0;
    const total = twin.table?.total ?? shown;
    return (
        <div id={id} className="sr-only" data-text-twin>
            {twin.table ? (
                <table>
                    <thead><tr>{twin.table.columns.map(c => <th key={c} scope="col">{c}</th>)}</tr></thead>
                    <tbody>
                        {twin.table.rows.map((row, i) => <tr key={i}>{row.map((v, j) => <td key={j}>{v}</td>)}</tr>)}
                    </tbody>
                </table>
            ) : (
                <ul>{twin.lines?.map((line, i) => <li key={i}>{line}</li>)}</ul>
            )}
            {total > shown && <p>{`(${shown} of ${total})`}</p>}
        </div>
    );
}

/**
 * The toolbar buttons, sized as TARGETS rather than as text.
 *
 * They were `flex items-center gap-1.5` around a 14px icon and a `text-xs`
 * label, which measured 16px tall, so on the phone this app is actually studied
 * on the whole control was a bare 14px glyph. Every visual in every lesson
 * carries this row, so "tell the AI the picture is wrong" was the hardest thing
 * on the card to hit. Then they were a hand-written 24px class string of their
 * own. They are the vocabulary's `sm` now — 32px, 44 under a finger — and the
 * band has no padding of its own, so it is exactly one button tall.
 */
const TOOL = { size: 'sm', variant: 'quiet' } as const;

/** One thin line and one set of corners, on whatever ground it stands on. */
const FIGURE = 'rounded-xl border border-line';

/** The strip's two ends: its outer icons stand as far in as the drawing does. */
const ROW_ENDS = 'px-0.5 touch:px-0';

/** The room one icon button takes, held open in the row's hidden measure. */
const ICON_ROOM = 'w-8 touch:min-w-11 larger-ui:min-w-[var(--target-floor)] shrink-0';

/** What opens under the strip (the code, the "Fix" form): more of the same figure. */
const PANEL = 'border-t border-line';

/**
 * Width is quantised before it reaches the renderers: a visual is re-rendered
 * from scratch when it changes, so reacting to every pixel of a drag-resize (or
 * a scrollbar appearing) would thrash. 48px buckets are coarse enough to ignore
 * that and fine enough that a phone rotation always crosses one.
 */
const WIDTH_BUCKET = 48;
/**
 * The width a visual should be (re)drawn at, given the width it was last drawn
 * at. Charts now draw to exactly the width they're handed, so quantising to
 * 48px buckets (the old behaviour) threw away up to 47px of the card — visible
 * as dead space beside the chart on a phone. Hysteresis buys the same
 * re-render stability without the loss: the first measurement is used exactly,
 * growth has to clear a bucket before it's worth redrawing, and shrinkage is
 * adopted at once so a visual never sits wider than its container.
 */
const stagePad = (el: Element | null): number => (el ? parseFloat(getComputedStyle(el).paddingInlineStart) || 0 : 0);
const settleWidth = (w: number, prev: number): number => {
    if (!prev) return w;
    if (w < prev) return w <= prev - 8 ? w : prev;
    return w >= prev + WIDTH_BUCKET ? w : prev;
};

/**
 * One line of a brief to show while it is not yet drawn: what a widget makes
 * clear (`Objective:`), what a scene shows (`Shows:`), else the first sentence. Long enough to say
 * what the picture will be about, short enough to stay one line on a phone.
 */
export function briefSummary(code: string, max = 160): string {
    const lines = code.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    // A widget's request has both, and its `Shows:` is written for the builder.
    const lead = lines.find(l => /^objective\s*:/i.test(l)) || lines.find(l => /^shows\s*:/i.test(l));
    const text = (lead ? lead.replace(/^(?:shows|objective)\s*:\s*/i, '') : (lines[0] || '').replace(/^title\s*:\s*/i, '')).replace(/\s+/g, ' ');
    if (text.length <= max) return text;
    const cut = text.slice(0, max);
    return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20))}…`;
}

/**
 * Does this block need a MODEL CALL before anything can be drawn? A scene
 * brief does (the specialist draws it), and a widget always does (its spec is
 * compiled into an app). Both are treated alike: never built while the reply
 * that holds them is still being written, and built after it on the same terms
 * — that the two ever differed is why a finished answer's animation drew
 * itself and its widget sat behind a button.
 */
export function needsBuild(kind: string, code: string): boolean {
    return kind === 'widget' || isVisualBrief(kind, code);
}

interface VisualBlockProps {
    /** Canonical renderer kind from getVisualKind() (mermaid | vega | plot | smiles | math). */
    kind: string;
    /** The fence language as the author wrote it (shown in the header). */
    language: string;
    /** Raw spec text inside the fence. */
    code: string;
    /**
     * True while the surrounding message is still streaming in. Auto-repair is
     * suppressed while live (the spec isn't final yet); it kicks in once the
     * message settles.
     */
    live?: boolean;
    /**
     * Whether a failed render may silently kick off one automatic AI repair.
     * Only true for a message freshly generated in this session — a block
     * re-mounted from chat history on app reopen renders with this false, so it
     * shows the error card and the user chooses "Fix with AI" on demand instead
     * of the app self-healing behind their back.
     */
    autoRepair?: boolean;
    /**
     * Whether a renderer may start an expensive LLM BUILD on its own (only the
     * widget compiler does). Defaults to autoRepair — the chat's behaviour: the
     * tutor says "try the slider below", so the build starts as soon as the
     * reply lands. The FEED passes false: its widgets are pre-compiled in the
     * background by feedGen, so a cached build renders instantly, and anything
     * that slipped through shows a "Build widget" button rather than blocking
     * the learner mid-scroll on a model call.
     */
    autoBuild?: boolean;
    /**
     * Called once when a repair (auto or manual "Fix with AI") produces a spec
     * that differs from the source, with the original and fixed spec text. The
     * host uses it to write the fix back into the stored message so a reopened
     * chat renders the corrected spec instead of the broken original.
     */
    onRepaired?: (originalCode: string, repairedCode: string) => void;
    /**
     * Where this block is being read, and what it belongs to — recorded with a
     * feedback report so a maintainer reading the file later knows whether the
     * drawing came out of a feed lesson, the node tutor or the assistant.
     * Nothing here changes what is rendered.
     */
    surface?: string;
    nodeId?: number;
    messageId?: number;
}

/**
 * Waits for the code to stop changing before re-rendering, so a message that is
 * still streaming in doesn't hammer the renderer with half-finished specs.
 */
function useDebounced(value: string, delayMs: number): string {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        if (value === debounced) return;
        const t = setTimeout(() => setDebounced(value), delayMs);
        return () => clearTimeout(t);
    }, [value, debounced, delayMs]);
    return debounced;
}

/**
 * Shell around every visual renderer: debounces streaming input, renders into a
 * detached scratch element and only swaps it in on success (so transient parse
 * failures mid-stream keep the last good render on screen), and offers
 * view-source / copy affordances. Render errors show the message plus the raw
 * spec so the user can still read (or fix) what the AI wrote.
 */
let blockSeq = 0;

const STILL_FIXING = k("Still being fixed. It appears here when you are back online.");
const STILL_DRAWING = k("Still being drawn. It appears here when you are back online.");

/** What the renderer or the builder said, for a bug report: closed. */
function ErrorWords({ text }: { text: string }) {
    const { t } = useTranslation();
    return (
        <Explain summary={t("Technical details")} className="mt-1 max-w-prose text-start">
            <p className="break-words text-xs text-muted">{text}</p>
        </Explain>
    );
}

const VisualBlock = memo(({ kind, language, code, live = false, autoRepair = false, autoBuild = autoRepair, onRepaired, surface, nodeId, messageId }: VisualBlockProps) => {
    const { t: tr } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const wrapperRef = useRef<HTMLDivElement>(null);
    /** Where the drawing's own pause and replay stand: the row under it. */
    const controlsRef = useRef<HTMLSpanElement>(null);
    // Code and Copy stand under "…", on a phone and on a wide card alike.
    const moreRef = useRef<HTMLButtonElement>(null);
    const [moreOpen, setMoreOpen] = useState(false);
    // A row of the menu is gone the moment it is chosen: focus goes back to
    // "…" first, so it is not dropped on the page.
    const fromMenu = (act: () => void) => () => {
        setMoreOpen(false);
        moreRef.current?.focus();
        act();
    };
    // A stable id for the feedback field's label. useId would do, but this file
    // already carries a module counter for the same job in renderMermaid.
    const blockId = useRef(++blockSeq).current;
    const hasRenderedRef = useRef(false);
    /**
     * Full screen, for a widget: the height the block had in the page, kept
     * free there so nothing under it moves, or null when it is in the page.
     */
    const [fullFrom, setFullFrom] = useState<number | null>(null);
    const full = fullFrom !== null;
    // The browser's top layer, in place. A portal would move the frame, and a
    // frame that is moved starts again from nothing; a plain `fixed` is trapped
    // by any ancestor with a transform or an opacity (overlay-gates.mjs).
    useLayoutEffect(() => {
        const el = wrapperRef.current;
        if (!full || !el?.showPopover) return;
        el.popover = 'manual';
        el.showPopover();
        return () => { el.popover = null; };
    }, [full]);
    useDialogFocus(full, wrapperRef, { onEscape: (e) => { e.preventDefault(); setFullFrom(null); }, onCovered: () => setFullFrom(null) });
    // Renderers bake the palette into the SVG/canvas they produce, so the theme
    // has to be a real dependency of the render — reading the `dark` class once
    // at render time meant a visual drawn before the theme resolved (every page
    // reload, see the boot script in index.html) stayed dark-on-dark until it
    // happened to remount, and switching theme never updated one at all.
    //
    // The dependency is the THEME, not the light/dark boolean it reduces to.
    // Changing the TINT leaves `isDark` unchanged while changing every surface
    // colour under the visual — a visual drawn for stock white sat unchanged on
    // a cream page, which is the same fault the four named themes had.
    const theme = useStore(s => s.theme);
    // `mode:tint`. The mode alone stopped being enough when a theme became a
    // colour: two lavenders and a cream are all `light`, and a cache keyed on
    // that keeps the palette it was first drawn with.
    const themeKey = useStore(s => themeKeyOf(s.theme, s.pageTint));
    // The ACCENT is part of the palette too, and it is a separate setting from
    // the theme. `palette.accent` reaches real ink — a mermaid node border, and
    // now a mindmap's root node — so leaving it out of the dependency meant
    // changing the accent in Settings repainted every button on the page while
    // every diagram kept the colour it was first drawn with. Visible the moment
    // the two disagree, and invisible for as long as nobody changes it.
    const accentColor = useStore(s => s.accentColor);
    // The colour the figure stands on, which the drawing is drawn on: any other
    // would show in it as a box.
    const [paper, setPaper] = useState<string | null>(null);
    useLayoutEffect(() => setPaper(paperUnder(wrapperRef.current)), [themeKey]);
    // Read once per theme+accent, not per render: `readVisualPalette` calls
    // getComputedStyle, which forces style resolution.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const palette = useMemo(() => readVisualPalette(themeKey, paper), [themeKey, accentColor, paper]);
    // Held in a ref as well, so a self-theming kind can still be HANDED the
    // current palette at first render without the palette being a dependency
    // that tears its iframe down every time the theme changes.
    const paletteRef = useRef(palette);
    paletteRef.current = palette;
    // One dependency for "the theme changed", null for the kinds that handle
    // that themselves. `palette` derives from it, so listing that separately
    // would tear a widget's iframe down on the very switch it was built to
    // survive.
    const themeDep = SELF_THEMING_KINDS.has(kind) ? null : `${themeKey}:${accentColor}:${paper}`;
    const [renderWidth, setRenderWidth] = useState(0);
    // The same for width: a widget lays itself out, so a resize never redraws it.
    const widthDep = WIDTH_FREE_KINDS.has(kind) ? null : renderWidth;
    // A graph lays its axis numbers out in px for the interface's text size.
    const rootPx = useRootFontSize();
    const textDep = kind === 'plot' ? rootPx : null;
    const repairTriedRef = useRef(false);
    // Read live in the render effect's catch without making it an effect dep —
    // so a rendered visual doesn't re-run (flicker) when live flips false at
    // stream end; only kind/code changes trigger a re-render.
    const liveRef = useRef(live);
    liveRef.current = live;
    const autoRepairRef = useRef(autoRepair);
    autoRepairRef.current = autoRepair;
    const autoBuildRef = useRef(autoBuild);
    autoBuildRef.current = autoBuild;
    // Aborts an in-flight repair request so the Cancel button can stop it even
    // once it's running.
    const repairAbortRef = useRef<AbortController | null>(null);
    /** The background task the in-flight repair runs as (cancel goes by id). */
    const repairTaskRef = useRef<string | null>(null);
    /**
     * What to do when the page is visible again after a render or a rebuild
     * was cut off by the connection (see isConnectionFailure): re-render, or
     * re-issue the identical rebuild request, which the server dedupes onto
     * the task still running.
     */
    const resumeRef = useRef<(() => void) | null>(null);
    /**
     * `undrawn`: the block holds a scene brief that has not been drawn and
     * may not be drawn without asking (a history message, a feed card whose
     * pre-build never ran) — or is still being written (the reply is live).
     * Neither is a failure, so neither gets the error card: this state draws
     * an offer, and a live one just says what is coming.
     */
    const [status, setStatus] = useState<'pending' | 'ok' | 'error' | 'undrawn'>('pending');
    /**
     * WHY a block is undrawn, which decides what the offer says: nothing gave
     * consent (history, a feed card), the kind is switched off or not offered to
     * this model, the last build failed (and how), or a saved widget build does
     * not run. See `UndrawnReason` in resolveBrief.ts.
     */
    const [undrawn, setUndrawn] = useState<{ reason: UndrawnReason; lastError: string }>({ reason: 'consent', lastError: '' });
    /**
     * "Draw it" was pressed: for THIS source, an expensive build is consented
     * to, whatever the host's autoBuild says. Reset when the source changes.
     */
    const drawRequestedRef = useRef(false);
    /**
     * Where this block is read, sent with any build or repair it starts so the
     * task records it (the dock then says "started from the assistant" and can
     * take the reader back). Ids only.
     */
    const origin = useMemo(() => visualOrigin(surface, nodeId, messageId), [surface, nodeId, messageId]);
    const originRef = useRef(origin);
    originRef.current = origin;
    const [error, setError] = useState('');
    // The connection dropped and the work goes on elsewhere: a wait, not a fault.
    const waiting = error === tr(STILL_FIXING) || error === tr(STILL_DRAWING);
    const errorRef = useRef(error);
    errorRef.current = error;
    /**
     * The failure is the APP's: the renderer's module never arrived, or the
     * renderer cannot draw a spec known to be good (rendererHealth.ts). No
     * model call can fix that, so none is made or offered.
     */
    const [appFault, setAppFault] = useState(false);
    /** The fault is the device's: it cannot draw 3D at all, and a reload will not change that. */
    const [noWebgl, setNoWebgl] = useState(false);
    /** The last repair's answer did not draw either, so the original stayed. */
    const [fixFailed, setFixFailed] = useState(false);
    const [repairing, setRepairing] = useState(false);
    // The last progress frame of an in-flight repair (null = not yet streaming).
    // Turned into a percentage and a character count by repairProgress.ts — the
    // ramp lives there because a rebuild is up to TWO model calls, and scaling
    // both against one length parked the bar on its 99% clamp for the whole of
    // the second (much longer) one.
    const [repairProgress, setRepairProgress] = useState<RepairProgress | null>(null);
    const [repairedCode, setRepairedCode] = useState<string | null>(null);
    const [showSource, setShowSource] = useState(false);
    const [copied, setCopied] = useState(false);
    const [copiedDrawn, setCopiedDrawn] = useState(false);
    // What the renderer actually drew when that is not the source: the SVG
    // behind a scene brief, the sketch behind a p5 brief, a widget's built
    // HTML. The Source panel shows both, brief above, drawing below.
    const [drawnSpec, setDrawnSpec] = useState<string | null>(null);
    // True for the first paint of this block only — the stage's arrival
    // animation. A theme re-render swaps the picture in place without it.
    const [arriving, setArriving] = useState(false);
    // The feedback panel: open, the learner's words, and whether the report has
    // been written. Deliberately per-block state and not a modal — the thing
    // being described is on screen, and a dialog would cover it.
    const [feedbackOpen, setFeedbackOpen] = useState(false);
    const [feedbackText, setFeedbackText] = useState('');
    // Whether the model call running now is a rebuild from their note (true)
    // or a repair of a spec that failed to draw (false): the footer names it.
    const [feedbackSent, setFeedbackSent] = useState(false);
    // The Fix button: focus goes back to it when the panel it opened closes.
    const fixButtonRef = useRef<HTMLButtonElement | null>(null);
    // What the block showed before a rebuild started, put back when the
    // rebuild is cancelled or brings nothing new: a drawing that was fine
    // stays drawn, and a block that never drew keeps its error card.
    const reviseFromRef = useRef<{ controller: AbortController; status: 'pending' | 'ok' | 'error' | 'undrawn'; error: string } | null>(null);
    // A one-line result from a rebuild that produced nothing usable. Not a toast:
    // it belongs beside the drawing it is about.
    const [reviseNote, setReviseNote] = useState<string | null>(null);
    // The Save dialog (GIF for an animation, PNG otherwise), and a nonce that
    // re-runs the render when a brief's cached DRAWING changed under identical
    // words — the effect keys on the source text and would not notice.
    const [exportOpen, setExportOpen] = useState(false);
    const [renderNonce, setRenderNonce] = useState(0);
    // Live status line from a slow renderer (the widget compiler reports
    // queue position / build progress through ctx.onProgress). Takes over the
    // pending footer while present.
    const [progressMsg, setProgressMsg] = useState<string | null>(null);
    /**
     * The server's name for this block's build (widget:<hash> / visual:<hash>),
     * heard on the last lookup or build. The task list carries it too, which is
     * how a build ANOTHER device runs reaches this block (see the watch below).
     */
    const [buildKey, setBuildKey] = useState<string | null>(null);
    /** Task-list states of this build already answered by a lookup. */
    const seenSignalsRef = useRef(new Set<string>());
    /** The next render only LOOKS (the watch below): it never starts a build. */
    const lookupOnlyRef = useRef(false);
    /** Whether the last render was allowed to start a build (it then follows it itself). */
    const mayBuildRef = useRef(false);
    /**
     * The reader asked for this drawing's motion: they pressed Draw it (the
     * press is the ask, so it plays when it lands), asked for a new drawing,
     * or pressed Play. Until then a kind that moves arrives still. With motion
     * reduced a drawing arrives still whatever was pressed, unless it was Play.
     */
    const motionAskedRef = useRef(false);
    const playedRef = useRef(false);
    /** The source generation (sourceGenRef) of the picture on the stage: a Play on a picture of an older source plays that picture only. */
    const shownGenRef = useRef(0);
    /** The generation a drawing still in flight may carry when the source has since come back as the same drawing (the block's own fix, echoed): it lands as the current one. -1 for none. */
    const echoOfGenRef = useRef(-1);
    /** The revised spec this block handed its host (onRepaired), until it comes back as `code`. */
    const ownRevisionRef = useRef<string | null>(null);
    /** The drawing on the stage is held still, and this plays it. */
    const [held, setHeld] = useState(false);
    const playRef = useRef<(() => void) | null>(null);
    /**
     * The source generation (sourceGenRef) of the drawing the reader paused
     * after Play (onPaused), -1 for none: a redraw of it (a new width, a
     * theme) arrives held again. A pause on the old picture while a new
     * source is drawn stays with that picture: the new drawing is not held by it.
     */
    const pausedRef = useRef(-1);
    /** Held by the reader's pause just now: the dim eases in and the mark fades in; `focus`: the press was in the picture, so its Play takes focus. */
    const [pausedHere, setPausedHere] = useState<{ focus: boolean } | null>(null);
    /** Play was pressed with motion on: the mark fades out over the started drawing ('lifted': grown under a resting pointer). */
    const [playLeaving, setPlayLeaving] = useState<'rest' | 'lifted' | null>(null);
    const playGone = useCallback(() => setPlayLeaving(null), []);
    // Held again (a new source), or the stage gave way to an offer, a progress
    // line or an error, before the fade ended: that fade is over, and must not
    // come back over a drawing that lands later.
    useEffect(() => { if (held || status !== 'ok') setPlayLeaving(null); }, [held, status]);

    const debouncedCode = useDebounced(code, 350);
    // What we actually render: the AI-repaired spec if we have one, else the source.
    const activeCode = repairedCode ?? debouncedCode;
    /** What the learner set inside the drawing (VisualContext.keep), for this source only. */
    const keepRef = useRef<{ source: string; map: Map<string, unknown> }>({ source: '', map: new Map() });

    // New/edited source resets any prior repair attempt so it gets a fresh render.
    const sourceGenRef = useRef(0);
    useEffect(() => {
        // A repair still running was asked for the OLD source: its answer,
        // or its failure, must not land on this one (see runRepair).
        const genBefore = sourceGenRef.current;
        sourceGenRef.current += 1;
        echoOfGenRef.current = -1;
        repairTriedRef.current = false;
        drawRequestedRef.current = false;
        setFixFailed(false);
        setRepairedCode(null);
        setDrawnSpec(null);
        setBuildKey(null);
        seenSignalsRef.current.clear();
        lookupOnlyRef.current = false;   // a look queued for the old spec must not hold back the new one's build
        // A new source arrives still again; the revision this block wrote
        // itself (onRepaired, coming back as its source) is the drawing they
        // asked for, and keeps moving.
        const own = ownRevisionRef.current !== null && debouncedCode.trim() === ownRevisionRef.current;
        ownRevisionRef.current = null;
        if (!own) {
            motionAskedRef.current = false;
            playedRef.current = false;
            pausedRef.current = -1;
        } else {
            // The picture on the stage is this source's drawing already, and
            // so is one still being drawn for it under the generation before
            // (the fix's render outlives its own echo: the code it draws is
            // the same, so nothing starts it again).
            shownGenRef.current = sourceGenRef.current;
            echoOfGenRef.current = genBefore;
            // A pause on it stays on it.
            if (pausedRef.current === genBefore) pausedRef.current = sourceGenRef.current;
        }
    }, [debouncedCode]);

    /** The learner asked for the one model call a brief needs. */
    const requestDraw = () => {
        drawRequestedRef.current = true;
        motionAskedRef.current = true;
        lookupOnlyRef.current = false;
        setStatus('pending');
        setRenderNonce(n => n + 1);
    };

    // A brief written while the reply was still streaming sat in `undrawn`
    // without being looked up; the moment the reply settles it gets its render
    // (a cached drawing answers for free, a fresh message's autoBuild draws).
    // `live` is deliberately not a dependency of the render effect (see
    // liveRef), so this is the one place the settle is noticed.
    const statusRef = useRef(status);
    statusRef.current = status;
    useEffect(() => {
        if (live || statusRef.current !== 'undrawn') return;
        setStatus('pending');
        setRenderNonce(n => n + 1);
    }, [live]);

    // A build of this block's spec, run from somewhere else. A reply asked for
    // on the phone reaches the PC as text first; the PC's block looks the
    // drawing up the moment the reply settles — before the phone has even sent
    // its build — misses, and offers "Draw it". Without a second look the
    // finished drawing would arrive only with a reload. The task list says
    // when a build of this key starts, finishes or fails, and a
    // block that is not following it (undrawn, or showing a failure of a build
    // it only joined) looks once more: a running build is joined, a finished one
    // answers from the cache, a failed one is named in the offer. Lookups only —
    // the watch never spends a model call — and once per change of the list.
    // The key leaving the list is a change too (buildWatchChange): the feed's
    // task drops a drawing's key when the drawing ends and goes on.
    const watchedSignal = useStore(s => buildSignal(s.aiTasks, buildKey));
    const watchedRef = useRef<BuildWatched>(NOTHING_WATCHED);
    useEffect(() => {
        const { change, watched } = buildWatchChange(watchedRef.current, buildKey, watchedSignal);
        watchedRef.current = watched;
        if (!change || seenSignalsRef.current.has(change) || live || repairing) return;
        const following = status === 'pending' || status === 'ok' || (status === 'error' && mayBuildRef.current);
        if (following) return;
        seenSignalsRef.current.add(change);
        lookupOnlyRef.current = true;
        setStatus('pending');
        setRenderNonce(n => n + 1);
    }, [watchedSignal, buildKey, status, live, repairing]);

    /**
     * Whether `spec` draws, tried off screen before a repair's answer is
     * accepted. A renderer that throws on it says no; a build still waiting
     * for consent, or a dropped connection, is no verdict on the spec, so it
     * passes (the block's own render then deals with it as it always has).
     * Only kinds whose renderer gives a verdict on the spec alone are tried:
     * an animation's or a simulation's probe can say no because of the tab it
     * runs in (rendererHealth.ts), and a good fix must not be thrown away
     * for that.
     */
    const drawsOffscreen = async (spec: string): Promise<boolean> => {
        if (!hasKnownGood(kind)) return true;
        const probe = document.createElement('div');
        try {
            const render = await loadRenderer(kind);
            const cleanup = await render(probe, spec, {
                isDark: paletteRef.current.dark,
                palette: paletteRef.current,
                width: renderWidth || wrapperRef.current?.clientWidth || 600,
            });
            try { cleanup?.(); } catch { /* drawn is all we asked */ }
            return true;
        } catch (e) {
            return isUndrawnError(e) || isConnectionFailure(e);
        }
    };

    // Ask the model to fix a spec that failed to render, then re-render its
    // output (the effect re-runs on repairedCode). One shot per source; on a
    // repeat failure we fall through to the error card. Manual retries reset the
    // guard so the button can try again.
    const runRepair = (badCode: string, message: string, unasked = false) => {
        repairTriedRef.current = true;
        // A rebuild still running is superseded: stop listening to it, or its
        // end would clear the busy state while this repair runs on. Its task is
        // cancelled too, or the model would go on drawing a result nobody reads.
        repairAbortRef.current?.abort();
        const supersededTask = repairTaskRef.current;
        repairTaskRef.current = null;
        if (supersededTask) api.cancelTask(supersededTask).catch(() => { });
        const controller = new AbortController();
        repairAbortRef.current = controller;
        reviseFromRef.current = null;
        setFeedbackSent(false);
        setRepairing(true);
        setFixFailed(false);
        setRepairProgress({ chars: 0, thinking: 0 });
        setStatus('pending');
        let taskId: string | null = null;
        const gen = sourceGenRef.current;
        const stale = () => controller.signal.aborted || gen !== sourceGenRef.current;
        api.repairVisual(kind, badCode, message, controller.signal, p => {
            if (controller.signal.aborted) return;
            setRepairProgress(p);
        }, undefined, id => { repairTaskRef.current = id; taskId = id; }, originRef.current, unasked)
            .then(async ({ code: fixed }) => {
                if (stale()) return;
                const trimmed = (fixed || '').trim();
                // A changed spec is not a fixed one. The model once turned
                // `pow(x,2)` into `(x^2)` for a renderer that could draw
                // neither, the answer was written into the lesson, and the task
                // said done over the same error. Only an answer that DRAWS is
                // kept; otherwise (an empty answer and the same spec back
                // included) the original stays and the task is marked failed.
                const changed = !!trimmed && trimmed !== badCode.trim();
                const drew = changed && await drawsOffscreen(trimmed);
                if (stale()) return;
                if (!drew) {
                    if (taskId) api.reportRepairUnusable(taskId).catch(() => { });
                    setFixFailed(true);
                    setStatus('error');
                    setError(message);
                    return;
                }
                setRepairedCode(trimmed);
                // Persist the fix against the block's original source so a
                // reopened chat renders the corrected spec, not the broken one.
                // Coming back as the source, it is still this drawing: it keeps
                // whatever the reader had asked of it (Draw it, Play).
                if (trimmed !== code.trim()) {
                    ownRevisionRef.current = trimmed;
                    onRepaired?.(code, trimmed);
                }
            })
            .catch((e: unknown) => {
                // A user-initiated cancel lands here too; leave the error card up
                // (Fix with AI stays available) rather than overwriting state.
                if (stale()) return;
                setStatus('error');
                if (isConnectionFailure(e)) {
                    // The rebuild is a background task and runs on; the same
                    // request re-POSTed joins it (dedupe) and replays.
                    resumeRef.current = () => runRepair(badCode, message, unasked);
                    setError(tr(STILL_FIXING));
                    return;
                }
                setError(message);
            })
            .finally(() => {
                if (repairAbortRef.current === controller) { repairAbortRef.current = null; repairTaskRef.current = null; }
                if (!controller.signal.aborted) {
                    setRepairing(false);
                    setRepairProgress(null);
                }
            });
    };

    /**
     * "This drawing is wrong" — the one failure this app cannot detect itself.
     *
     * Every other quality gate here reads a spec, a question or a rendered
     * error. A visual that PARSES, RENDERS and depicts the wrong thing throws
     * nothing: the repair loop never fires, the coherence checker has already
     * passed it, and the only detector is a person who knows what they were
     * meant to be looking at. So the report is written FIRST and unconditionally
     * — it is the durable half, and it stays useful even if the rebuild that
     * follows is worse than what it replaced.
     *
     * Then the same specialist prompt that BUILDS this kind is handed the
     * current spec plus their words. `brief` matters: for ```animation and
     * ```p5 the block may hold a scene brief rather than a finished drawing, and
     * revising a brief with the SVG rules would answer with an SVG.
     */
    // The panel closes from Escape, Cancel or a send; each time focus goes back
    // to the button that opened it, not to the page.
    const closeFeedback = () => {
        setFeedbackOpen(false);
        fixButtonRef.current?.focus();
    };

    const sendFeedback = async () => {
        const text = feedbackText.trim();
        if (!text || repairing) return;
        closeFeedback();
        let feedbackId: string | null = null;
        try {
            const res = await api.reportVisual({
                kind, language, spec: activeCode, feedback: text,
                surface, nodeId, messageId, theme,
            });
            feedbackId = res.id;
        } catch {
            // The rebuild is still worth running: a report that failed to write
            // is a lost record, not a reason to refuse the thing they asked for.
        }
        setFeedbackText('');
        runRevise(activeCode, text, feedbackId);
    };

    /** The Play button's press: the renderer runs its drawing from the start. */
    const playStill = (hovered: boolean) => {
        const play = playRef.current;
        // Pressed on the picture of an older source while a new one is drawn:
        // it plays that picture, and the new one waits for its own Play.
        if (shownGenRef.current === sourceGenRef.current) {
            motionAskedRef.current = true;
            playedRef.current = true;
        }
        playRef.current = null;
        pausedRef.current = -1;
        // A first Play runs the scene from its start, so the stage shows its
        // start: a wide drawing swiped to its far end before Play would
        // otherwise run off-screen at first. At once, before it plays: a smooth
        // scroll back would still be on its way while the opening runs. Played
        // on after a pause, the view stays where the reader left it.
        const stage = containerRef.current;
        if (!pausedHere && stage && scrolledFromStart(stage) !== 0) stage.scrollTo({ left: 0, behavior: 'instant' });
        play?.();
        setHeld(false);
        setPausedHere(null);
        setPlayLeaving(motionReduced() ? null : hovered ? 'lifted' : 'rest');
        // The button had focus and is going: an animation hands it to its pause
        // button; a sketch's controls are inside its frame, so the stage takes it.
        if (stage && !stage.contains(document.activeElement) && !controlsRef.current?.contains(document.activeElement)) stage.focus({ preventScroll: true });
    };

    /**
     * Space or Enter on the stage pauses a running sketch, as a click in it
     * does: after its Play focus is here, and a key here never reaches the
     * sketch inside its frame. Asked through the doorbell renderP5 leaves on
     * the frame (as settings/sampleReveal.ts nudges one); the sketch answers
     * by the click's own rule, and its answer brings Play back with focus.
     */
    const pauseSketchByKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
        if (e.target !== e.currentTarget || held || e.repeat || (e.key !== ' ' && e.key !== 'Enter')) return;
        const frame = e.currentTarget.querySelector<HTMLIFrameElement>('iframe[data-p5-token]');
        if (!frame?.contentWindow || frame.inert) return;
        e.preventDefault();
        frame.contentWindow.postMessage({ __p5: frame.dataset.p5Token, type: 'pause' }, '*');
    };

    /**
     * A tap or click on a held drawing plays it. The Play button over it takes
     * no pointer (ui/PlayOverlay), so a finger swiping a drawing wider than
     * the stage scrolls it sideways, and a wheel or a trackpad does too; a
     * swipe never becomes a click, so only a tap gets here. Only a press that
     * went DOWN on a held drawing: the click that pauses a running one arrives
     * here held already (the renderer pauses it on the way up) and is no Play
     * (tools/plot-gesture-gates). Asked of the press, never of which part it
     * hit, so a drawing whose own style takes the pointer back still plays.
     * Not on the stage's own scrollbar (under its client height), which drags
     * the drawing: Chromium sends no click from there, a browser that does
     * must not start it. A click no pointer made (`detail` 0: a screen
     * reader's, a switch's or a script's activate) has no press and no place,
     * so it is asked of the drawing as it is now, wherever the page is
     * scrolled, and a press left by a swipe that never clicked is not read.
     * A pointer's click plays only after its own press went down here held.
     */
    const heldAtPress = useRef<boolean | null>(null);
    const notePress = () => { heldAtPress.current = held; };
    const playByPress = (e: ReactMouseEvent<HTMLDivElement>) => {
        const byPointer = e.detail > 0;
        const pressedHeld = byPointer ? heldAtPress.current === true : held;
        heldAtPress.current = null;
        const st = e.currentTarget;
        if (!held || !pressedHeld || (byPointer && e.clientY - st.getBoundingClientRect().top - st.clientTop >= st.clientHeight)) return;
        playStill(st.parentElement?.matches(':hover') === true);
    };
    // The Play button's name, and the held stage's tooltip: the button takes
    // no pointer, so a hovering mouse meets the stage.
    const stillLabel = kind === 'p5' ? tr("Play the simulation") : tr("Play the animation");

    // The rebuild itself. Shares runRepair's progress plumbing and its
    // write-back, so a revision persists exactly like a repair does — the same
    // bug ("fixed by the AI, still broken after a reload") would otherwise
    // arrive by a new route.
    const runRevise = (currentCode: string, feedback: string, feedbackId: string | null) => {
        const controller = new AbortController();
        repairAbortRef.current = controller;
        // A rebuild is asked for the source on screen now. If the block gets
        // another source while it runs, its answer (a spec, or the state to
        // go back to) belongs to the old one and is dropped, as in runRepair.
        const gen = sourceGenRef.current;
        const stale = () => controller.signal.aborted || gen !== sourceGenRef.current;
        // Read now, not from the render the press came from: the note is
        // written first, and a render may have finished in between.
        reviseFromRef.current = { controller, status: statusRef.current, error: errorRef.current };
        setFeedbackSent(true);
        setRepairing(true);
        setRepairProgress({ chars: 0, thinking: 0 });
        setStatus('pending');
        api.repairVisual(kind, currentCode, '', controller.signal, p => {
            if (controller.signal.aborted) return;
            setRepairProgress(p);
        }, { feedback, brief: isVisualBrief(kind, currentCode), feedbackId, theme }, id => { repairTaskRef.current = id; }, originRef.current)
            .then(({ code: revised, redrawn }) => {
                if (stale()) return;
                const trimmed = (revised || '').trim();
                // They asked for a new drawing and are watching for it: it
                // plays, but with motion reduced it waits for its own Play (a
                // press on the old drawing was not one on this). Set only when
                // one lands, so a rebuild cancelled or brought back unchanged
                // leaves the old drawing as it was. A pause was on the old
                // drawing too, so it does not hold this one.
                if ((trimmed && trimmed !== currentCode.trim()) || redrawn) {
                    motionAskedRef.current = true;
                    playedRef.current = false;
                    pausedRef.current = -1;
                }
                if (trimmed && trimmed !== currentCode.trim()) {
                    repairTriedRef.current = false;   // a new spec deserves its own repair budget
                    setRepairedCode(trimmed);
                    if (trimmed !== code.trim()) {
                        ownRevisionRef.current = trimmed;
                        onRepaired?.(code, trimmed);
                    }
                } else if (redrawn) {
                    // A brief-backed visual whose WORDS did not change but whose
                    // cached drawing did (the reader's note went to the drawer).
                    // The block's source is identical, so the render effect has
                    // to be told to run again. The note asked for this
                    // drawing, so one that fails may be built again, or put back.
                    drawRequestedRef.current = true;
                    repairTriedRef.current = false;
                    setStatus('pending');
                    setRenderNonce(n => n + 1);
                } else {
                    // Nothing came back, or the same spec came back. Say so
                    // rather than leaving a spinner: the drawing on screen is
                    // still the one they complained about.
                    restoreBeforeRevise(controller);
                    setReviseNote('The model returned the same drawing. Your note was saved — try describing the change more concretely.');
                }
            })
            .catch((e: unknown) => {
                if (stale()) return;
                restoreBeforeRevise(controller);
                if (isConnectionFailure(e)) {
                    resumeRef.current = () => runRevise(currentCode, feedback, feedbackId);
                    setReviseNote(tr("The connection dropped. The rebuild carries on on the server and is picked up when you come back."));
                    return;
                }
                setReviseNote(waitsForPermission(e) ? tr("Your note was saved.") : tr("The rebuild could not be reached. Your note was saved."));
            })
            .finally(() => {
                if (repairAbortRef.current === controller) { repairAbortRef.current = null; repairTaskRef.current = null; }
                if (reviseFromRef.current?.controller === controller) reviseFromRef.current = null;
                if (!controller.signal.aborted) { setRepairing(false); setRepairProgress(null); }
            });
    };

    // A rebuild that is cancelled or brings nothing new leaves the block as it
    // was: drawn if it was drawn, its error card if it had one. A block caught
    // mid-render falls back to its last drawing, or to the error card.
    const restoreBeforeRevise = (controller: AbortController) => {
        const from = reviseFromRef.current;
        if (!from || from.controller !== controller) return;
        if (from.status !== 'pending') {
            setStatus(from.status);
            setError(from.error);
        } else if (hasRenderedRef.current) {
            setStatus('ok');
            setError('');
        } else {
            setStatus('error');
            setError(from.error || 'render failed');
        }
    };

    // Stop an in-flight repair and drop back to the error card so the user can
    // retry manually (or just leave it broken). A rebuild from their note goes
    // back to what was on screen before it instead. Either is a background
    // task — closing the socket only detaches from it, so a
    // Cancel pressed here also cancels the task by id, or the model would go
    // on drawing for a block that has stopped listening.
    const cancelRepair = () => {
        const controller = repairAbortRef.current;
        controller?.abort();
        repairAbortRef.current = null;
        const taskId = repairTaskRef.current;
        repairTaskRef.current = null;
        if (taskId) api.cancelTask(taskId).catch(() => { });
        setRepairing(false);
        setRepairProgress(null);
        if (controller && reviseFromRef.current?.controller === controller) {
            restoreBeforeRevise(controller);
            reviseFromRef.current = null;
            return;
        }
        setStatus('error');
        setError(prev => prev || 'render failed');
    };

    // Abort any pending repair when the block unmounts.
    useEffect(() => () => repairAbortRef.current?.abort(), []);

    // Track the available width in buckets so a rotated phone / resized pane
    // re-renders the visual at the new size instead of keeping the one-shot
    // width it was first drawn at. Layout effect: the width is known before the
    // render effect below runs, so mounting still costs exactly one render.
    useLayoutEffect(() => {
        const el = wrapperRef.current;
        if (!el) return;
        const measure = () => {
            const w = el.clientWidth - 2 * stagePad(containerRef.current);
            if (w > 0) setRenderWidth(prev => settleWidth(w, prev));
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    useEffect(() => {
        const el = containerRef.current;
        if (!el || !activeCode.trim()) return;

        let cancelled = false;
        let cleanup: void | (() => void);
        const gen = sourceGenRef.current;
        // Lets a long-running renderer (widget compile) stop its network work
        // when the block unmounts or the source changes; a server-side build
        // task deliberately keeps running (a remount reattaches to it).
        const abort = new AbortController();

        // A brief or a widget spec still being WRITTEN is not looked up, let
        // alone built: the words change with every token, so a cache lookup per
        // debounce would be a request for nothing, and building would spend a
        // model call on a half-sentence. Say what is coming and wait for the
        // reply to settle — the [live] effect above renders it the moment it
        // does, with whatever consent the finished reply carries. (A widget
        // used to render mid-stream here, found no consent yet, mounted its own
        // button card as a SUCCESSFUL render, and so was never looked at again
        // once the reply finished: the animation beside it drew itself and the
        // widget waited for a press.)
        if (liveRef.current && needsBuild(kind, activeCode)) {
            setStatus('undrawn');
            setUndrawn({ reason: 'consent', lastError: '' });
            setError('');
            return;
        }

        // Taken before anything can reject, because the catch below needs it
        // too: a lookup that JOINED another device's build which then failed
        // is that device's failure to repair, not this block's. Cleared only
        // once this render has been answered: a theme or width change that
        // cancels it while the renderer loads starts a replacement, and a
        // dropped connection resumes it later, and either one must still only
        // look.
        const lookupOnly = lookupOnlyRef.current;

        // While re-rendering, keep showing the previous good output if we have one.
        setStatus(prev => (prev === 'ok' && hasRenderedRef.current ? 'ok' : 'pending'));

        // Set once the renderer's module has loaded: a failure before that is
        // the app's (a chunk that never arrived), never the spec's.
        let loadedRender: VisualRenderer | null = null;
        loadRenderer(kind)
            .then(async render => {
                if (cancelled) return;
                loadedRender = render;
                // The stage is display:none until a render succeeds, so its own
                // clientWidth is 0 on a first render — fall back to the measured
                // wrapper, then to the parent, then to a sane desktop default.
                const width = renderWidth
                    || el.clientWidth
                    || wrapperRef.current?.clientWidth
                    || el.parentElement?.clientWidth
                    || 600;
                const scratch = document.createElement('div');
                const autoBuildNow = autoBuildRef.current && !lookupOnly;
                const requestedNow = drawRequestedRef.current && !lookupOnly;
                mayBuildRef.current = autoBuildNow || requestedNow;
                // Arrives still unless the reader asked for it to move (see
                // motionAskedRef), or paused this source's drawing since; the
                // renderer hands back its Play.
                const arrivesStill = () => STILL_KINDS.has(kind)
                    && (pausedRef.current === sourceGenRef.current || !motionAskedRef.current || (motionReduced() && !playedRef.current));
                const still = arrivesStill();
                const heldBy: { play: ((opts?: { focus?: boolean }) => void) | null } = { play: null };
                const source = `${kind}\n${activeCode}`;
                if (keepRef.current.source !== source) keepRef.current = { source, map: new Map() };
                cleanup = await render(scratch, activeCode, {
                    still,
                    inQuestion: isQuestionSurface(surface),
                    keep: keepRef.current.map,
                    onStill: (play) => { heldBy.play = play; },
                    // Paused by the reader after Play: held again where it
                    // stopped, under the same Play, which runs it on. Only its
                    // picture on the stage can say so, a redraw under way
                    // included (a new width, a new source being drawn: the old
                    // picture shows until the swap).
                    onPaused: (resume) => {
                        if (containerRef.current !== el) return;
                        pausedRef.current = shownGenRef.current;
                        playRef.current = resume;
                        setPausedHere({ focus: el.contains(document.activeElement) || !!controlsRef.current?.contains(document.activeElement) });
                        setHeld(true);
                        // A redraw of this drawing began moving, before the
                        // pause: it is asked for again, to arrive held. A
                        // new source's drawing is left to arrive as it would.
                        if (cancelled && pausedRef.current === sourceGenRef.current) setRenderNonce(n => n + 1);
                    },
                    isDark: paletteRef.current.dark,
                    palette: paletteRef.current,
                    width,
                    pad: stagePad(el),
                    onProgress: (message) => { if (!cancelled) setProgressMsg(message); },
                    signal: abort.signal,
                    // Two consents, kept apart: the host's (a reply that just
                    // finished — the server may still decline it) and the
                    // learner's own press (never declined).
                    autoBuild: autoBuildNow,
                    requested: requestedNow,
                    origin: originRef.current,
                    // The answer names its build; what the task list says
                    // about that build right now is what this answer already
                    // reflects, so only a LATER change sends the block to look.
                    onBuildKey: (key) => {
                        if (cancelled) return;
                        const now = buildSignal(useStore.getState().aiTasks, key);
                        // Named as the watch below will name it (its round too).
                        const { change } = buildWatchChange(watchedRef.current, key, now);
                        if (change) seenSignalsRef.current.add(change);
                        setBuildKey(key);
                    },
                    onResolved: (spec) => { if (!cancelled) setDrawnSpec(spec); },
                });
                if (cancelled) {
                    if (cleanup) cleanup();
                    return;
                }
                if (lookupOnly) lookupOnlyRef.current = false;
                // Read before the swap takes the old picture's controls away.
                const strip = controlsRef.current;
                const pressed = Array.from(strip?.querySelectorAll('button') ?? []).findIndex(b => b === document.activeElement);
                const focusInStage = el.contains(document.activeElement) || pressed >= 0;
                strip?.replaceChildren(...Array.from(scratch.querySelectorAll('[data-visual-controls]')));
                // A redraw under a reader at pause or replay leaves them there.
                if (pressed >= 0) strip?.querySelectorAll('button')[pressed]?.focus({ preventScroll: true });
                el.replaceChildren(...Array.from(scratch.childNodes));
                shownGenRef.current = gen === echoOfGenRef.current ? sourceGenRef.current : gen;
                // Play goes on or off with the picture it holds, never
                // before it: until the swap the old picture is still showing.
                // Play pressed on the old picture while this one was drawn
                // (a resize, a theme change): this one plays, and takes focus
                // from the old one's controls, never from wherever the reader
                // has gone since.
                if (heldBy.play && !arrivesStill()) {
                    heldBy.play({ focus: focusInStage });
                    heldBy.play = null;
                }
                playRef.current = heldBy.play;
                // Dimmed in the same frame as the swap (index.css `.vb-held`):
                // the state's class comes a render later, and a held drawing
                // shown at full strength first would flash.
                el.classList.toggle('vb-held', heldBy.play != null);
                setHeld(heldBy.play != null);
                setPausedHere(null);
                if (!hasRenderedRef.current) {
                    // First paint: let it arrive. A diagram's parts are stamped
                    // with their own timing (arrival.ts) and the class stays on
                    // until the LAST of them has landed — taking it off early
                    // is what made the tail of a long diagram pop in.
                    const partsMs = stampArrivalOrder(el, kind);
                    setArriving(true);
                    window.setTimeout(() => {
                        setArriving(false);
                        if (containerRef.current === el) settleArrival(el);
                    }, Math.max(partsMs, ARRIVAL_STAGE_MS) + 80);
                }
                hasRenderedRef.current = true;
                setStatus('ok');
                setError('');
                setAppFault(false);
                setNoWebgl(false);
                setFixFailed(false);
                setProgressMsg(null);
            })
            .catch((e: unknown) => {
                if (cancelled) return;
                // A dropped connection is not an answer: the render resumed
                // on the page's return must still only look.
                if (lookupOnly && !isConnectionFailure(e)) lookupOnlyRef.current = false;
                setProgressMsg(null);
                // Only the verdict below may call this failure the app's.
                setAppFault(false);
                setNoWebgl(false);
                if (isUndrawnError(e)) {
                    // Nothing failed: the build is waiting for consent (or
                    // was declined unasked, and says why). No repair either —
                    // there is no fault for a repair to fix.
                    setUndrawn({ reason: e.reason, lastError: e.lastError });
                    setStatus('undrawn');
                    setError('');
                    return;
                }
                const message = e instanceof Error ? e.message : String(e);
                const render = loadedRender as VisualRenderer | null;
                if (/^NOWEBGL\b/.test(message)) {
                    // The device cannot draw 3D at all (renderScene3d.ts): no
                    // drawing can fix that, so no repair and no model call.
                    setAppFault(true);
                    setNoWebgl(true);
                    setStatus('error');
                    setError(message.replace(/^NOWEBGL:\s*/, ''));
                    return;
                }
                if (!render) {
                    // The renderer's own module never loaded: nothing the
                    // spec holds can be at fault, so no repair. The next
                    // render (a reload, a re-mount) asks for the chunk again.
                    setAppFault(true);
                    setStatus('error');
                    setError(message);
                    return;
                }
                if (isConnectionFailure(e)) {
                    // Nothing is wrong with the spec. The server keeps drawing
                    // (the authoring endpoint is a background task), so the
                    // block re-renders the moment the page is visible again:
                    // a finished drawing answers from the cache for free, and
                    // one still running is re-joined through the endpoint's
                    // dedupe and replays what it has.
                    resumeRef.current = () => {
                        repairTriedRef.current = false;
                        setStatus('pending');
                        setRenderNonce(n => n + 1);
                    };
                    setStatus('error');
                    setError(tr(STILL_DRAWING));
                    return;
                }
                // Auto-repair once, but only for a block that (a) has settled
                // (not mid-stream), (b) belongs to a message freshly generated
                // this session — so a block re-mounted from history on reopen
                // never self-heals — (c) we haven't already tried to fix, and
                // (d) did not merely look up someone else's build.
                const mayRepair = !liveRef.current && autoRepairRef.current && !repairTriedRef.current && !lookupOnly;
                setError(message);
                // (e) and whose SPEC is at fault: a renderer that cannot draw
                // a known-good spec either is broken itself (rendererHealth.ts).
                rendererIsBroken(kind, render, {
                    isDark: paletteRef.current.dark,
                    palette: paletteRef.current,
                    width: renderWidth || wrapperRef.current?.clientWidth || 600,
                }).then(broken => {
                    if (cancelled) return;
                    setAppFault(broken);
                    if (!broken && mayRepair) runRepair(activeCode, message, true);
                    else setStatus('error');
                });
            });

        return () => {
            cancelled = true;
            abort.abort();
            if (cleanup) cleanup();
        };
    }, [kind, activeCode, themeDep, widthDep, textDep, renderNonce]);

    // Resume a render the connection cut off (see isConnectionFailure) as soon
    // as the page is visible and online again. Big chat clients all do this —
    // the socket is a VIEW of the server's state, and the state is re-read on
    // foreground rather than trusted to have survived the background.
    useEffect(() => {
        const resume = () => {
            const action = resumeRef.current;
            if (!action) return;
            if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
            resumeRef.current = null;
            action();
        };
        document.addEventListener('visibilitychange', resume);
        window.addEventListener('online', resume);
        return () => {
            document.removeEventListener('visibilitychange', resume);
            window.removeEventListener('online', resume);
        };
    }, []);

    // `copyText`, not `navigator.clipboard`: the latter is undefined over plain
    // http, which is how a phone on the LAN reaches this — the tick only shows
    // when the text actually reached the clipboard.
    const handleCopy = async () => {
        if (!await copyText(code)) return;
        setCopied(true);
        announce(tr("Copied!"));
        setTimeout(() => setCopied(false), 2000);
    };
    const handleCopyDrawn = async () => {
        if (!drawnSpec) return;
        if (!await copyText(drawnSpec)) return;
        setCopiedDrawn(true);
        setTimeout(() => setCopiedDrawn(false), 2000);
    };
    // The block's source is a plain-words brief when a specialist pass drew
    // it; the finished spec then sits in `drawnSpec`. Both are shown, each
    // labelled, so "Code" never answers a request for code with prose.
    const sourceIsBrief = isVisualBrief(kind, code) || (kind === 'widget' && !!drawnSpec);
    const drawnLabel = kind === 'p5' ? tr("Sketch (p5.js)")
        : kind === 'widget' ? tr("Built widget (HTML)")
            : kind === 'scene3d' ? tr("3D model (three.js)")
                : tr("Drawing (SVG)");

    const label = tr(VISUAL_KIND_LABELS[kind] ?? kind);
    const twin = useMemo(() => textTwinFor(kind, activeCode), [kind, activeCode]);
    const twinId = `visual-twin-${blockId}`;
    const sourceVisible = showSource || status === 'error';

    // Reported, the drawing is not shown: its card is the title and the way back.
    // In a question it stays: the question is still asked, and asks about it.
    // By the source, never by a repair of it: a repair is written anew on the
    // next visit unless the host stores it, and then it is the source. A
    // redraw of the same source keeps the report it had.
    const [drawnSource, setDrawnSource] = useState<string | null>(null);
    useEffect(() => { if (status !== 'pending') setDrawnSource(status === 'ok' ? debouncedCode : null); }, [status, debouncedCode]);
    const reportable = !live && (status === 'ok' || (status === 'pending' && drawnSource === debouncedCode));
    const reportRef = useMemo(() => (reportable ? visualRef(kind, debouncedCode) : null), [reportable, kind, debouncedCode]);
    const report = useReportOn(reportRef);
    const [reportOpen, setReportOpen] = useState(false);
    const [reportedHere, setReportedHere] = useState(false);
    useEffect(() => { if (reportRef) void useItemReports.getState().load([reportRef]); }, [reportRef]);

    // Save: a GIF of an animation, a PNG of anything still, bare or on a
    // captioned card. Only once something has rendered — there is nothing to
    // save before that, and nothing to save from an iframe (p5, widget), whose
    // pixels the parent cannot read.
    const canSave = status === 'ok' && !IFRAME_KINDS.has(kind);
    // In place, but off, while a picture is being drawn: Fix does not move
    // under the finger when it is ready.
    const showSave = canSave || (status === 'pending' && !IFRAME_KINDS.has(kind));
    const showFull = full || (kind === 'widget' && (status === 'ok' || status === 'pending'));

    // What a narrow card draws of the row: the buttons with their words, else
    // the icons alone; and "Copied!" in words only where it has room too.
    const toolWords = showSave ? [tr("Fix"), tr("Save")] : [tr("Fix")];
    const hasValues = kind === 'plot' && !isQuestionSurface(surface);
    // Pause and replay, or Values, stand a little off the menu: one is the drawing's, the other the app's.
    const ownGap = (kind === 'animation' || hasValues) && <span className="w-3 shrink-0" />;
    const rowGhostRef = useRef<HTMLDivElement>(null);
    const toolsGhostRef = useRef<HTMLDivElement>(null);
    const rowFits = useWordsFit(rowGhostRef, `${tr("Copied!")}|${toolWords.join('|')}|${showFull}`);
    const toolsFit = useWordsFit(toolsGhostRef, `${toolWords.join('|')}|${showFull}`);
    const ghost = (ref: RefObject<HTMLDivElement | null>, said: string) => (
        <div ref={ref} aria-hidden="true" className="absolute inset-x-0 top-0 text-xs overflow-hidden invisible pointer-events-none">
            <div data-word="" className={cx('flex whitespace-nowrap touch:ps-1', ROW_ENDS)}>
                {/* An animation's pause and replay. */}
                {kind === 'animation' && <><span className={ICON_ROOM} /><span className={ICON_ROOM} /></>}
                {hasValues && <span className="flex shrink-0 gap-1.5 px-2.5 font-medium"><span className="shrink-0" style={{ width: 14 }} />{tr("Values")}</span>}
                {ownGap}
                {said && <span className="flex shrink-0 gap-1.5 px-2.5"><span className="shrink-0" style={{ width: 14 }} />{said}</span>}
                {/* The least room between the row's two ends. */}
                <span className="w-3 shrink-0" />
                {toolWords.map(word => <span key={word} className="flex shrink-0 gap-1.5 px-2.5 font-medium"><span className="shrink-0" style={{ width: 14 }} />{word}</span>)}
                {showFull && <span className={ICON_ROOM} />}
                <span className={ICON_ROOM} />
            </div>
        </div>
    );

    // Beside the drawing's own card, which stays mounted and hidden, so Undo
    // shows it again without drawing it again.
    const keptForQuestion = isQuestionSurface(surface);
    const reportedNote = report && <ReportedNote report={report} takeFocus={reportedHere} onUndone={() => setReportedHere(false)} />;
    const reportedCard = report && !keptForQuestion && (
        <div className={`visual-block relative my-4 flex flex-wrap items-center justify-between gap-x-3 ${FIGURE} ps-4 pe-1.5 py-1.5 text-xs`}>
            <span className="text-secondary">{label}</span>
            {reportedNote}
        </div>
    );

    return (<>
        {reportedCard}
        {full && <div aria-hidden="true" className="my-4" style={{ height: fullFrom }} />}
        {/* One figure, exactly as wide as the text: the drawing on the card's
            own ground, its buttons in a strip at the foot, one line round both
            and no box inside. `relative`: the text twin
            is `sr-only` (absolute) and must be placed against this block;
            otherwise it lands at the foot of whatever scrolls it and makes the
            page taller than the window. */}
        <div
            ref={wrapperRef}
            className={`visual-block ${reportedCard ? 'hidden' : ''} ${full ? 'visual-block-full outline-none' : `relative my-4 overflow-hidden ${FIGURE}`}`}
            style={{ '--vb-paper': palette.bg } as CSSProperties}
            {...(full ? { role: 'dialog', tabIndex: -1, 'aria-modal': true, 'aria-label': twin.title || label } : {})}
        >
            {ghost(rowGhostRef, tr("Copied!"))}
            {ghost(toolsGhostRef, '')}
            {status === 'error' && waiting && (
                <p role="status" className="flex items-center gap-2 px-4 py-2 text-sm text-secondary">
                    <Hourglass size={14} className="shrink-0" aria-hidden="true" />
                    {error}
                </p>
            )}
            {status === 'error' && !waiting && (
                <div className="bg-warning-soft px-4 py-2 text-sm text-warning">
                    <div className="flex items-start gap-2">
                        <AlertTriangle size={14} className="shrink-0 mt-0.5" aria-hidden="true" />
                        <span className="break-words flex-1">
                            {noWebgl
                                // Not the app's fault and not the drawing's: a reload
                                // would not help, the browser's own settings might.
                                ? tr("This device or browser can't draw 3D (WebGL 2 is off or missing). Turning on hardware acceleration in the browser's settings, or another browser, may help.")
                                : appFault
                                    ? tr("This couldn't be drawn. Reload the page to try again.")
                                    : fixFailed
                                        ? tr("The AI's fix did not draw either, so the original is kept.")
                                        : aiFailure(error) ?? tr("This couldn't be drawn. Press Fix with AI to redraw it.")}
                        </span>
                        {appFault && !noWebgl ? (
                            <Button size="sm" variant="quiet" onClick={() => window.location.reload()} className="shrink-0 -my-1.5">{tr("Reload")}</Button>
                        ) : !appFault && (
                            <Button
                                size="sm"
                                variant="quiet"
                                onClick={() => { repairTriedRef.current = false; runRepair(activeCode, error || 'render failed'); }}
                                disabled={repairing}
                                className="shrink-0 -my-1.5"
                                title={tr("Ask the AI to fix this spec")}
                                icon={<Wrench size={14} aria-hidden="true" />}
                            >
                                {tr("Fix with AI")}
                            </Button>
                        )}
                    </div>
                    {/* The renderer's own words, for a bug report: closed. */}
                    {!noWebgl && error && <ErrorWords text={error} />}
                </div>
            )}

            {/* An image read through its text twin: named by its kind and
                title, described by the twin below it (labels, values, steps),
                so a diagram's contents reach a screen reader as text. A stage
                holding controls is a group instead. Focusable, because a wide
                one scrolls sideways on a phone. Wrapped so a still drawing's
                Play button can cover exactly the stage. Space or Enter on it
                pauses a running sketch, as a click in it does. Held, a tap on
                it plays and a swipe scrolls it (playByPress); `group/still`
                lifts the Play mark under a hovering pointer. */}
            <div className="relative group/still">
                {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- the stage is the picture; its keys pause a sketch as a click does, a tap on it held plays as its Play button does, and Play is the control */}
                <div
                    ref={containerRef}
                    role={stageHoldsControls(kind, surface) ? 'group' : 'img'}
                    aria-label={twin.title ? `${label}: ${twin.title}` : label}
                    aria-describedby={status === 'ok' && twinHasBody(twin) ? twinId : undefined}
                    tabIndex={status === 'ok' ? 0 : -1}
                    title={held ? stillLabel : undefined}
                    onKeyDown={pauseSketchByKey}
                    onPointerDown={notePress}
                    onClick={playByPress}
                    className={`visual-block-stage peer/stage overflow-x-auto outline-none ${status === 'ok' ? '' : 'hidden'} ${arriving ? 'vb-arrive' : ''} ${held ? 'vb-held' : ''} ${held && pausedHere ? 'vb-hold-ease' : ''} ${status === 'ok' && !held && playLeaving ? 'vb-release' : ''}`}
                />
                {/* The stage's focus ring, over the drawing: on the stage itself
                    the picture, or a sketch's frame, would cover it. */}
                <span aria-hidden="true" className="pointer-events-none absolute inset-0 peer-focus-visible/stage:ring-2 ring-inset ring-focus peer-focus-visible/stage:outline outline-2 -outline-offset-2 outline-transparent" />
                {/* A drawing that moves arrives still, and this is its start
                    (STILL_KINDS), and again when the reader pauses it. Over
                    the stage only: the tools under it stay usable while it
                    is held. It takes no pointer: a press on the stage plays
                    (playByPress), so a swipe can scroll a wide one first. */}
                {status === 'ok' && held && (
                    <PlayOverlay
                        label={stillLabel}
                        onPlay={playStill}
                        arriving={arriving}
                        entering={!!pausedHere}
                        takeFocus={!!pausedHere?.focus}
                    />
                )}
                {status === 'ok' && !held && playLeaving && <PlayLeaving lifted={playLeaving === 'lifted'} onDone={playGone} />}
                {/* A drawing wider than the block says so: a phone shows no
                    scrollbar until a finger moves it. In the stage's bottom
                    padding, under the drawing, and after the mark in the
                    stack; it takes no pointer either. */}
                <ScrollMeter stageRef={containerRef} on={status === 'ok'} />
            </div>
            {status === 'ok' && twinHasBody(twin) && <TwinText id={twinId} twin={twin} />}
            {reportedNote && keptForQuestion && (
                <div className="flex justify-end py-1">{reportedNote}</div>
            )}

            {/* A brief (or a widget spec) that is not built. Not an error and
                not styled as one: while the reply is live this is the NORMAL
                state of every one, and afterwards it is an offer — one model
                call, on request. The brief's `Shows:` (a widget's `Objective:`)
                says what it will be about, so the card is not a blank with a
                button on it. Pressing it moves the block to `pending`, whose
                footer carries the build's progress — the offer does not stay on
                screen, disabled, above its own progress line. */}
            {status === 'undrawn' && (
                <div className="flex flex-col items-center gap-2 px-4 pt-6 pb-2 text-center">
                    <PenLine size={18} className="text-muted" aria-hidden="true" />
                    {briefSummary(activeCode) && (
                        <p className="max-w-prose text-sm text-body leading-snug">
                            {briefSummary(activeCode)}
                        </p>
                    )}
                    {live ? (
                        <p className="flex items-center gap-1.5 text-sm text-muted">
                            <Loader2 size={12} className="animate-spin" />
                            {kind === 'widget'
                                ? tr("Widget described — it is built once the reply finishes.")
                                : tr("Scene described — it is drawn once the reply finishes.")}
                        </p>
                    ) : (
                        <>
                            {/* What the offer says follows WHY it is an offer:
                                nothing consented, the server declined an
                                unasked build (and why), or the last attempt
                                failed — which a press may or may not fix, so
                                the learner is shown how it failed first. */}
                            <p className="max-w-prose text-sm text-muted" data-undrawn-reason={undrawn.reason}>
                                {undrawn.reason === 'failed' ? tr("This didn't work last time. Press Try again to build it once more.")
                                    : undrawn.reason === 'broken' ? tr("The saved build for this widget is broken — rebuild it?")
                                        : undrawn.reason === 'off' ? tr("Not built on its own: this kind of visual is switched off in Settings → AI & Models.")
                                            : undrawn.reason === 'tier' ? tr("Not built on its own: your model is not set to build these (Settings → AI & Models).")
                                                : undrawn.reason === 'cap' ? tr("Not built on its own: only the first few visuals of an answer are built without a press.")
                                                : undrawn.reason === 'cap-hour' ? tr("Not built on its own: enough visuals were built without a press this hour.")
                                                : kind === 'widget' ? tr("Ready to build this interactive widget.")
                                                    : tr("Ready to draw from this description.")}
                            </p>
                            {(undrawn.reason === 'broken' || undrawn.reason === 'failed') && undrawn.lastError && <ErrorWords text={undrawn.lastError} />}
                            <Button
                                variant="primary"
                                onClick={requestDraw}
                                className="mt-1"
                                title={kind === 'widget'
                                    ? tr("Your model builds this widget from its description")
                                    : tr("Your model draws it from this description")}
                                icon={<Brush size={14} aria-hidden="true" />}
                            >
                                {undrawn.reason === 'failed' ? tr("Try again")
                                    : kind === 'widget' ? (undrawn.reason === 'broken' ? tr("Rebuild widget") : tr("Build widget"))
                                        : tr("Draw it")}
                            </Button>
                        </>
                    )}
                </div>
            )}

            {status === 'pending' && (
                // Busy while drawn HERE (a few hundred ms): a screen being
                // opened waits for it rather than showing this line and then
                // the drawing in its place (utils/screenSwap.ts). Not while a
                // model writes or repairs it, which takes far longer.
                <div
                    aria-busy={!repairing && !live && !progressMsg ? true : undefined}
                    className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 px-4 pt-6 pb-2 text-sm text-muted"
                >
                    <Loader2 size={14} className="animate-spin" />
                    {repairing
                        ? <>
                            {feedbackSent ? tr("Rebuilding…") : tr("Repairing…")}
                            {repairProgress && <span className="tabular-nums"> {percent(repairPercent(repairProgress))}</span>}
                        </>
                        : progressMsg
                            ? <span className="tabular-nums">{progressMsg}</span>
                            : live
                                ? tr("Generating…")
                                : tr("Drawing…")}
                    {repairing && (
                        <Button size="sm" variant="quiet" onClick={cancelRepair} title={tr("Stop the AI fix")}>
                            {tr("Cancel")}
                        </Button>
                    )}
                </div>
            )}
            {/* The figure's foot: Fix and Save at its start, the same place under
                every drawing, and at its end what this drawing has of its own
                (pause and replay, a graph's Values) and the menu, so neither
                half stands empty. One line at every text size: icons too wide
                for it narrow, or, with larger buttons on, wrap. In full screen it
                stays in view under a widget taller than the screen: the way out
                is in it. */}
            <div
                role="group"
                aria-label={label}
                style={{ '--icons': toolWords.length + (kind === 'animation' ? 2 : 0) + Number(hasValues) + Number(showFull) + Number(!full) } as CSSProperties}
                className={cx('flex items-center justify-between text-secondary text-xs', toolsFit ? 'gap-x-3 touch:ps-1' : 'visual-block-icons', ROW_ENDS, full ? 'sticky bottom-0 bg-inherit' : 'bg-inset')}
            >
                <div className="flex items-center shrink-0">
                    {/* SAME BUTTON, FIRST IN THE ROW, EVERY VISUAL.

                        A drawing that renders and is wrong is the one failure
                        nothing in this app can detect — so the report has to be
                        one click from wherever the learner noticed it, and it
                        has to be in a position they can learn. Save is about
                        the picture too, so both stay in the row; Code and Copy
                        are about the spec and stand under "…". */}
                    <Button
                        ref={fixButtonRef}
                        {...TOOL}
                        onClick={() => { setFeedbackOpen(v => !v); setReviseNote(null); }}
                        aria-expanded={feedbackOpen}
                        title={tr("Tell the AI what is wrong with this and rebuild it")}
                        icon={<MessageSquareWarning size={14} aria-hidden="true" />}
                        className="focus-visible:ring-inset touch:min-w-11"
                    >
                        <span className={cx(!toolsFit && 'sr-only')}>{tr("Fix")}</span>
                    </Button>
                    {showSave && (
                        <Button
                            {...TOOL}
                            // Safari does not focus a pressed button, and the dialog
                            // gives focus back to whatever had it.
                            onClick={e => { e.currentTarget.focus(); setExportOpen(true); }}
                            disabled={!canSave}
                            title={kind === 'animation' ? tr("Save as GIF") : tr("Save as image")}
                            icon={<Download size={14} aria-hidden="true" />}
                            className="focus-visible:ring-inset touch:min-w-11"
                        >
                            <span className={cx(!toolsFit && 'sr-only')}>{tr("Save")}</span>
                        </Button>
                    )}
                </div>
                <div className="flex items-center shrink-0 ms-auto">
                    {/* Copied from the menu, which has shut: said here for a moment, in the free middle, so no button moves. */}
                    {copied && toolsFit && <span className="flex items-center gap-1.5 px-2.5"><Check size={14} className="text-success" aria-hidden="true" /><span className={cx(!rowFits && 'sr-only')}>{tr("Copied!")}</span></span>}
                    <span ref={controlsRef} className={cx('contents', status !== 'ok' && '!hidden')} />
                    {toolsFit && ownGap}
                    {showFull && (
                        <IconButton
                            {...TOOL}
                            onClick={() => setFullFrom(full ? null : wrapperRef.current?.offsetHeight ?? 0)}
                            disabled={!full && status !== 'ok'}
                            label={full ? tr("Leave full screen") : tr("Full screen")}
                            icon={full ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
                            className="focus-visible:ring-inset"
                        />
                    )}
                    {/* Its menu opens on the page, under a block in full screen. */}
                    {!full && <IconButton
                        ref={moreRef}
                        {...TOOL}
                        onClick={() => setMoreOpen(o => !o)}
                        onKeyDown={menuTriggerKeys(() => setMoreOpen(true))}
                        aria-haspopup="menu"
                        aria-expanded={moreOpen}
                        label={tr("More")}
                        icon={copied && !toolsFit ? <Check size={14} className="text-success" aria-hidden="true" /> : <MoreHorizontal size={14} aria-hidden="true" />}
                        className="focus-visible:ring-inset"
                    />}
                </div>
            </div>

            <MenuPopover open={moreOpen} onClose={() => setMoreOpen(false)} anchorRef={moreRef} label={tr("More")} align="end">
                {/* "Code", not "Source": an answer's own Sources line (the
                    documents it read) sits right under this block. An error
                    shows the code itself, and there is no hiding it then. */}
                {status !== 'error' && (
                    <MenuItem icon={<Code2 className="w-4 h-4" />} onSelect={fromMenu(() => setShowSource(v => !v))}>
                        {showSource ? tr("Hide code") : tr("Code")}
                    </MenuItem>
                )}
                <MenuItem icon={<Copy className="w-4 h-4" />} onSelect={fromMenu(() => { void handleCopy(); })}>
                    {/* A brief is words, and so may a widget's source be: that is no code. */}
                    {sourceIsBrief || kind === 'widget' ? tr("Copy") : tr("Copy code")}
                </MenuItem>
                {reportable && !report && (
                    <MenuItem icon={<Flag className="w-4 h-4" />} onSelect={fromMenu(() => setReportOpen(true))}>
                        {tr("Report this drawing")}
                    </MenuItem>
                )}
            </MenuPopover>
            {reportOpen && reportRef && (
                <ReportItemDialog
                    itemRef={reportRef}
                    surface={surface?.startsWith('assistant') ? 'assistant' : 'topic'}
                    writer={null}
                    visual={{ kind, code: debouncedCode, nodeId, messageId }}
                    onClose={() => setReportOpen(false)}
                    onReported={() => { setReportOpen(false); setReportedHere(true); }}
                />
            )}

            <ExportVisualModal
                open={exportOpen}
                onClose={() => setExportOpen(false)}
                kind={kind}
                code={activeCode}
                stage={containerRef.current}
                palette={palette}
                nodeId={nodeId}
            />

            {feedbackOpen && (
                <div className={cx(PANEL, 'px-4 py-3')}>
                    <label htmlFor={`vf-${blockId}`} className="block text-sm font-medium text-secondary">
                        {tr("What is wrong here?")}
                    </label>
                    <TextArea
                        id={`vf-${blockId}`}
                        value={feedbackText}
                        onChange={e => setFeedbackText(e.target.value)}
                        onKeyDown={e => {
                            // Keys that end an input method's composition belong to it.
                            if (e.nativeEvent.isComposing || e.keyCode === 229) { if (e.key === 'Escape') e.stopPropagation(); return; }
                            if (e.key === 'Escape') { e.stopPropagation(); closeFeedback(); }
                            // Ctrl/Cmd+Enter submits — the same key the notes
                            // editor and every composer in this app already use.
                            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendFeedback(); }
                        }}
                        rows={3}
                        autoFocus
                        placeholder={tr("The arrow points the wrong way — it should go from the source to the observer.")}
                        className="mt-1.5 resize-y"
                    />
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                        {/* Says exactly what happens, because two things do:
                            the note is kept whatever the rebuild produces. */}
                        <p className="text-sm text-muted">
                            {tr("Saved on this machine, then sent to your own model to redraw it.")}
                        </p>
                        <div className="flex items-center gap-2">
                            <Button variant="quiet" onClick={closeFeedback}>
                                {tr("Cancel")}
                            </Button>
                            <Button variant="primary" onClick={sendFeedback} disabled={!feedbackText.trim() || repairing}>
                                {tr("Save and rebuild")}
                            </Button>
                        </div>
                    </div>
                </div>
            )}

            {reviseNote && (
                <div className={cx(PANEL, 'flex items-start gap-2 px-4 py-2 text-sm text-secondary')}>
                    <span className="flex-1 break-words">{reviseNote}</span>
                    <IconButton size="sm" onClick={() => setReviseNote(null)} label={tr("Dismiss")} icon={<X size={14} />} className="-my-1.5" />
                </div>
            )}

            {sourceVisible && (
                <div className={PANEL}>
                    {sourceIsBrief ? (
                        <>
                            <div className="px-4 pt-2 pb-1 text-2xs font-medium text-slate-500 dark:text-slate-400">
                                {kind === 'widget' ? tr("Spec") : tr("Scene brief")}
                            </div>
                            {/* A brief is prose: set it as prose, not as code. */}
                            <div className="px-4 pb-3 text-sm leading-relaxed whitespace-pre-wrap break-words text-slate-700 dark:text-slate-200">
                                {code}
                            </div>
                            {drawnSpec ? (
                                <>
                                    <div className="flex items-center justify-between gap-3 px-4 pt-2 pb-1 border-t border-slate-200 dark:border-slate-700 text-2xs font-medium text-slate-500 dark:text-slate-400">
                                        <span>{drawnLabel}</span>
                                        <Button
                                            {...TOOL}
                                            onClick={handleCopyDrawn}
                                            className="-me-2.5"
                                            icon={copiedDrawn ? <Check size={14} className="text-green-500" aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                                        >
                                            {copiedDrawn ? tr("Copied!") : tr("Copy")}
                                        </Button>
                                    </div>
                                    <pre className="px-4 pb-3 text-xs font-mono whitespace-pre-wrap break-words text-slate-600 dark:text-slate-300 !bg-transparent m-0 max-h-96 overflow-y-auto">
                                        {drawnSpec}
                                    </pre>
                                </>
                            ) : (
                                <p className="px-4 pb-3 border-t border-slate-200 dark:border-slate-700 pt-2 text-sm text-slate-500 dark:text-slate-400">
                                    {status === 'pending'
                                        ? tr("The drawing appears here once it is made.")
                                        : tr("Not drawn yet — the code appears here once the drawing is made.")}
                                </p>
                            )}
                        </>
                    ) : (
                        <pre className="px-4 py-3 text-xs font-mono whitespace-pre-wrap break-words text-slate-600 dark:text-slate-300 !bg-transparent m-0">
                            {code}
                        </pre>
                    )}
                </div>
            )}
        </div>
    </>);
});

VisualBlock.displayName = 'VisualBlock';
export default VisualBlock;
