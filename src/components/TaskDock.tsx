import { useState, useEffect, useRef, useCallback, memo } from 'react';
import { useStore } from '../store';
import { AITaskSummary } from '../types';
import { X, Check, AlertTriangle, ChevronDown, ChevronUp, ListChecks } from 'lucide-react';
import TaskFailureModal from './TaskFailureModal';
import TaskDetailModal from './TaskDetailModal';
import { KIND_LABEL, taskTitle } from '../utils/taskPlace';
import { useTranslation } from 'react-i18next';
import i18n, { k } from '../i18n';
import { useAccentVars } from '../hooks/useAccentVars';
import { motionReduced } from '../utils/accessibility';
import { uiLocale } from '../utils/locale';
import { progressLine, progressWord, storedError } from '../utils/serverText';
import { announce } from '../utils/a11y';

/**
 * A CHIP IS COLOURED BY ITS OWN PROJECT, never by the page it is floating over.
 *
 * The dock is `position: fixed` at the bottom of the screen, so it inherits
 * `--accent-rgb` from wherever it happens to sit in the tree — and that is not
 * the same place on every route. On a project's dashboard it lands inside the
 * subtree `Layout` scopes to the open project, so every chip took that
 * project's colour whoever it belonged to; on the library feed it lands outside
 * it and took the app's. The same "Preparing feed lessons" chip was therefore
 * blue on one screen and orange on the next, which is the opposite of what the
 * dot is for: the colour is the only thing on a chip that says WHICH course the
 * work is for, and it was tracking the reader instead of the work.
 *
 * So each chip scopes the accent to its own task. A task with no project (a
 * library-wide sweep) falls back to the app accent read from the STORE rather
 * than to `var(--accent-rgb)` — the variable is the ambient one, which is the
 * bug, and the store's value is the same answer on every screen.
 */
function useTaskAccent(projectColor: string | null | undefined) {
    const appAccent = useStore(s => s.accentColor);
    const color = projectColor || appAccent;
    const vars = useAccentVars(color);
    return {
        vars: vars as React.CSSProperties,
        // The DOT keeps the colour as the project wears it — it carries no text,
        // so it has no reason to be darkened for a label that is not there, and
        // the undarkened swatch is the one a reader matches against the card.
        dot: color,
    };
}

// Show at most this many chips inline; the rest collapse behind a "+N" pill so
// a long queue can't overflow the bar (or re-render dozens of chips at the
// dock's ~4 Hz snapshot rate). Three is a bar you read at a glance — five was
// a wall, and on a phone it was most of the screen's width.
const MAX_VISIBLE = 3;

/**
 * How long a FINISHED chip stays before it clears itself. Every terminal state
 * clears, a FAILURE included — it just gets longer, because it is the one a
 * reader has to decide something about. Neither is a place things live: the
 * task is still there to open, and what ran, how long it took and what went
 * wrong is in the activity log (`ai.failed` / `ai.stream_failed` carry the
 * message), so nothing is lost when the chip goes. A failed chip used to stay
 * for ever on the grounds that it was the only record; that turned a bad
 * night's generations into a bar you had to clear by hand.
 *
 * The countdown is held while the pointer is on the chip and while its failure
 * report is open, so it can't take something out from under a reader.
 */
function autoDismissMs(status: AITaskSummary['status']): number {
    return status === 'error' ? 30000 : 10000;
}

// The exit: the chip's words fade out FIRST, then the chip itself collapses to
// nothing horizontally and the row closes over it. Two stages rather than one
// fade, because a chip that shrinks while still legible reads as the text being
// squeezed — letting the words go first makes it a card closing. The collapse
// is `1fr → 0fr` on a one-column grid (no measuring, no width to guess) and the
// negative margin eats the dock's own `gap` on the way out, so the last frame
// doesn't end on a 4px jump.
/**
 * How wide a chip's label may get. 13rem on any normal screen — but a chip is
 * `shrink-0` inside a horizontal scroller, so a cap wider than the bar itself
 * clips the FIRST chip rather than the second, and a chip cut through its own
 * status badge with its ✕ off the end reads as broken text, not as "there is
 * more to the right".
 *
 * The subtrahend is the rest of the bar at its narrowest: 1.5rem of page
 * gutter, 0.5rem of bar padding, the "+N" pill and the Minimize button at 2rem
 * each, 0.5rem of gaps between them, and about 7.5rem of the chip that is not
 * the label (the dot, the gaps, the status badge and the ✕). `100vw` rather
 * than a `sm:` breakpoint because the dock is a screen-level fixed bar whose
 * one narrowing influence is the docked assistant, which publishes its width.
 */
const LABEL_MAX = 'min(13rem, calc(100vw - var(--assistant-w, 0px) - 14rem))';

const EXIT_FADE_MS = 140;
const EXIT_COLLAPSE_MS = 200;
const EXIT_MS = EXIT_FADE_MS + EXIT_COLLAPSE_MS;

/** Whether the reader has asked for less movement. Read at the moment it
 *  matters, never cached — and it has to be read in JS rather than left to a
 *  `motion-off:` class, because these transitions are inline styles (they
 *  carry per-property delays) and an inline style beats any class. */
function reducedMotion(): boolean {
    return motionReduced();
}

/**
 * Global AI task dock — the small bar pinned to the bottom of the screen that
 * shows every background AI generation (tutor turns, mastery checks, flashcards,
 * project creation) wherever you are in the app.
 *
 * Each chip: a breathing dot in the owning project's colour while running
 * (grey while queued), the task label, and live progress (percent where a
 * real total exists, else what the model is doing over how much it has written). Clicking a chip opens the
 * task's record, whose first button goes to the surface the task belongs to;
 * ✕ dismisses a finished task at once; on an active one it asks first, since
 * one slip on a small button threw away a long job. Navigating away never
 * cancels anything — generations run server-side and the queue advances on
 * its own.
 */

/** The number or word on the chip. Module-level, so it reads the language from
 *  i18next directly — these words were the dock's other English half. */
function progressText(task: AITaskSummary): string {
    // Queue position, counting the running task as #1 (so the first queued
    // chip reads #2). Falls back to a plain "queued" if position is unknown.
    if (task.status === 'queued') return task.queuePosition ? `#${task.queuePosition + 1}` : i18n.t("queued");
    if (task.status === 'done') return i18n.t("done");
    if (task.status === 'error') return i18n.t("failed");
    if (task.status === 'cancelled') return i18n.t("cancelled");
    // running
    const p = task.progress;
    if (p.percent != null) return `${p.percent}%`;
    return progressWord(p);
}

/** How much the model has written so far, under that word: null with a percentage,
 *  and in a step where it does not grow. Not in the chip's name or an announcement. */
function progressSize(task: AITaskSummary): string | null {
    const p = task.progress;
    const n = p.content || p.thinking;
    if (task.status !== 'running' || p.percent != null || !(n > 0) || p.phase === 'loading_model' || p.phase === 'verifying') return null;
    // "12,4 тыс." takes the plural of a thousand, not of the digits it hides.
    return i18n.t("{{value}} chars", { count: Math.min(n, 1000), value: new Intl.NumberFormat(uiLocale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n) });
}

/**
 * Active first (running, then queue order), finished trail at the end — and the
 * order is also what gets CLIPPED, because only the first `MAX_VISIBLE` are
 * drawn. So the two groups sort opposite ways on purpose: a queue reads
 * oldest-first (the next one to run is the one you care about), a finished
 * trail reads NEWEST-first (the result that just landed is the one you came to
 * look at). Sorting the trail oldest-first kept the stalest chips on the bar
 * and hid the one that had just finished behind the "+N" pill.
 */
function sortTasks(tasks: AITaskSummary[]): AITaskSummary[] {
    const rank = (t: AITaskSummary) =>
        t.status === 'running' ? 0 : t.status === 'queued' ? 1 : 2;
    return [...tasks].sort((a, b) => {
        const r = rank(a) - rank(b);
        if (r !== 0) return r;
        if (a.status === 'queued' && b.status === 'queued') {
            return (a.queuePosition ?? 0) - (b.queuePosition ?? 0);
        }
        // A result is ordered by when it LANDED, not when it was asked for: a
        // long generation started first can finish last, and the chip you came
        // to look at is the one that just appeared. `finishedAt` is the
        // server's own stamp and is missing only on the client's optimistic
        // "cancelled", which falls back to where it sat in the queue.
        if (rank(a) === 2) {
            const x = a.finishedAt || a.createdAt, y = b.finishedAt || b.createdAt;
            return x < y ? 1 : -1;
        }
        return a.createdAt < b.createdAt ? -1 : 1;
    });
}

/**
 * The chip's place in the row, and its way out of it. One grid column: `1fr`
 * while the chip is here, `0fr` while it leaves, which is a width animation
 * with no width to measure — the inner box takes `overflow-hidden` while it
 * leaves, so the chip is CLIPPED as the column closes rather than reflowing
 * its own text.
 * The words go first (they are already gone by the time the clipping would
 * show), and the negative margin walks back the dock's `gap` so the row closes
 * the whole way instead of leaving a 4px hole where the chip was.
 */
function ChipExit({ leaving, children }: { leaving: boolean; children: React.ReactNode }) {
    const still = reducedMotion();
    const ref = useRef<HTMLDivElement | null>(null);
    // A chip on its way out is hidden from the accessibility tree and takes no
    // more clicks — but it is still in the DOM for a third of a second, and
    // leaving the keyboard inside an `aria-hidden` subtree is its own fault.
    // The focus goes where it would have gone had the chip simply vanished.
    useEffect(() => {
        if (!leaving) return;
        const active = document.activeElement as HTMLElement | null;
        if (active && ref.current?.contains(active)) active.blur();
    }, [leaving]);
    return (
        <div
            ref={ref}
            className="grid shrink-0 min-w-0"
            style={{
                gridTemplateColumns: leaving ? '0fr' : '1fr',
                marginInlineEnd: leaving ? '-0.25rem' : 0,
                transition: still ? 'none'
                    : `grid-template-columns ${EXIT_COLLAPSE_MS}ms ease ${EXIT_FADE_MS}ms,`
                        + ` margin-inline-end ${EXIT_COLLAPSE_MS}ms ease ${EXIT_FADE_MS}ms`,
            }}
            aria-hidden={leaving || undefined}
        >
            <div
                // Clipped only while it leaves: a staying chip's High Contrast
                // frame stands outside its box, and the clip cut its edges.
                className={`min-w-0 ${leaving ? 'overflow-hidden' : ''}`}
                style={{
                    opacity: leaving ? 0 : 1,
                    pointerEvents: leaving ? 'none' : undefined,
                    transition: still ? 'none' : `opacity ${EXIT_FADE_MS}ms ease`,
                }}
            >
                {children}
            </div>
        </div>
    );
}

interface TaskChipProps {
    task: AITaskSummary;
    /** Report that this chip must not be cleared yet (pointer on it, report open). */
    onHold: (id: string, held: boolean) => void;
    /** Clear a settled chip — through the dock, which plays the exit first. */
    onDismiss: (id: string) => void;
}

/** The collapsed pill's one dot: the running task's project, by the same rule
 *  the chips follow. Its own component because the pill is drawn after an early
 *  return and a hook cannot be. */
function RunningDot({ projectColor }: { projectColor?: string | null }) {
    const { dot } = useTaskAccent(projectColor);
    return (
        <span
            className="w-2.5 h-2.5 rounded-full animate-pulse"
            style={{ backgroundColor: dot }}
            aria-hidden="true"
        />
    );
}

const TaskChip = memo(function TaskChip({ task, onHold, onDismiss }: TaskChipProps) {
    const { t: tr } = useTranslation();
    const openAiTask = useStore(s => s.openAiTask);
    // A failed task opens its own diagnosis rather than the generation view —
    // there is no output to look at, and "why" is the only question left.
    const [showFailure, setShowFailure] = useState(false);
    // The task's own record: when it started, how far it has got, how long it
    // has left, the controls that go with those, and the way to its screen.
    // Opened by a press on any chip that is not a failure with a report.
    const [showDetail, setShowDetail] = useState(false);
    const cancelAiTask = useStore(s => s.cancelAiTask);
    const showConfirm = useStore(s => s.showConfirm);
    const hideConfirm = useStore(s => s.hideConfirm);

    const active = task.status === 'running' || task.status === 'queued';
    const failed = task.status === 'error';
    // A failure WITH its report opens the report; one without opens the record,
    // which carries the error text. A record already open when its task fails
    // stays open and shows that text; the report is the next press on the chip.
    const diagnosed = failed && !!task.failure;
    const { vars: accentVars, dot: dotColor } = useTaskAccent(task.projectColor);

    // Hovering holds the chip: the pointer is on its way to the result. So does
    // an open failure report — clearing the chip unmounts that modal, and the
    // countdown must not take the diagnosis out from under someone reading it.
    // The hold is registered with the DOCK rather than kept here, because the
    // dock is what owns the countdown: a chip clipped behind the "+N" pill is
    // not mounted at all, and a timer living in it would never fire.
    const [hovered, setHovered] = useState(false);
    // So does the question the ✕ asks on an active task.
    const [asking, setAsking] = useState(false);
    useEffect(() => {
        onHold(task.id, hovered || showFailure || showDetail || asking);
        return () => onHold(task.id, false);
    }, [hovered, showFailure, showDetail, asking, task.id, onHold]);

    const detail = progressText(task);
    const size = progressSize(task);
    const kindLabel = tr(KIND_LABEL[task.kind] ?? k("AI task"));
    const title = taskTitle(task, tr);

    // Stopping throws the job away, and the ✕ is a small target beside the
    // chip, so it asks; the safe answer has the focus. A task that ends while
    // the question is open closes the question: there is nothing left to stop.
    // The same when the chip goes because its task left the list; a chip only
    // clipped behind "+N" leaves its question open, since that task still runs.
    const askingRef = useRef(false);
    askingRef.current = asking;
    useEffect(() => {
        if (asking && !active) hideConfirm(false);
    }, [asking, active, hideConfirm]);
    useEffect(() => () => {
        if (!askingRef.current) return;
        const now = useStore.getState().aiTasks.find(x => x.id === task.id);
        if (now?.status !== 'running' && now?.status !== 'queued') useStore.getState().hideConfirm(false);
    }, [task.id]);
    const stop = async () => {
        setAsking(true);
        const ok = await showConfirm({
            title: tr("Stop this task?"),
            message: tr("{{label}} stops and will not finish. You can start it again later.", { label: title }),
            confirmLabel: tr("Stop"),
            cancelLabel: tr("Continue"),
            variant: 'warning',
        });
        setAsking(false);
        const now = useStore.getState().aiTasks.find(x => x.id === task.id);
        if (ok && (now?.status === 'running' || now?.status === 'queued')) cancelAiTask(task.id);
    };
    // The chip has room for a label and a number; the live detail line (which
    // topic, which part, how many of the batch are ready) goes in the tooltip.
    const tooltip = `${kindLabel}: ${title}` +
        (task.projectName ? ` · ${task.projectName}` : '') +
        (active && progressLine(task.progress) ? `\n${progressLine(task.progress)}` : '') +
        (task.error ? ` — ${storedError(task)}` : '') +
        `\n${tr("Tap for details")}`;

    return (
        <div
            // The chip carries a flat tint — no border, no shadow, nothing that
            // repeats the dock's own capsule — because two chips side by side
            // on a bare bar ran into each other and could not be told apart.
            // The dock is still the container; the tint only draws the seam.
            // min-h, not h: with the larger setting its buttons are 44px tall,
            // and a fixed 36px chip let the dock's rail cut them to 36.
            className={`flex items-center gap-1.5 ps-2.5 pe-0.5 min-h-9 rounded-lg bg-slate-100/80 dark:bg-slate-700/50 transition-colors
                ${task.status === 'queued' ? 'opacity-70' : ''}`}
            // Scoped here, on the chip's own root, so everything accented
            // inside it — the progress token, the focus rings — says which
            // project this work is for. See `useTaskAccent`.
            style={accentVars}
            title={tooltip}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onFocusCapture={() => setHovered(true)}
            onBlurCapture={() => setHovered(false)}
        >
            <button data-dock
                type="button"
                // The task's own record, never a jump. The dock floats over
                // whatever the reader is doing — a lesson half read, an answer
                // half typed — and a chip that navigated on press took them off
                // that page for a glance at a progress number. The record says
                // where the work is and carries the button that goes there, so
                // leaving the page is a second, deliberate press. A failure
                // opens its diagnosis instead: "why" is the only question left.
                onClick={() => (diagnosed ? setShowFailure(true) : setShowDetail(true))}
                aria-haspopup="dialog"
                className="flex items-center gap-2 min-w-0 h-9 px-1 -mx-1 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-accent"
                aria-label={diagnosed
                    ? tr("Why the {{kindLabel}} \"{{label}}\" failed", { kindLabel: kindLabel.toLowerCase(), label: title })
                    : tr("Open {{kindLabel}} task: {{label}} ({{detail}})", { kindLabel: kindLabel.toLowerCase(), label: title, detail })}
            >
                {/* Status dot: breathing project colour while running, grey while
                    queued, ✓/! once finished. */}
                {task.status === 'running' ? (
                    <span
                        className="w-2.5 h-2.5 rounded-full animate-pulse shrink-0"
                        style={{ backgroundColor: dotColor }}
                        aria-hidden="true"
                    />
                ) : task.status === 'queued' ? (
                    <span className="w-2.5 h-2.5 rounded-full bg-slate-300 dark:bg-slate-600 shrink-0" aria-hidden="true" />
                ) : task.status === 'done' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                ) : (
                    <AlertTriangle className={`w-3.5 h-3.5 shrink-0 ${task.status === 'error' ? 'text-red-500' : 'text-slate-400'}`} aria-hidden="true" />
                )}

                {/* What it IS, at the reading size; what KIND of job it is, muted
                    and smaller under it. One line at 12px made the two run
                    together, and the half that was cut short was the useful
                    half — which topic. */}
                <span className="min-w-0 flex flex-col items-start leading-tight" style={{ maxWidth: LABEL_MAX }}>
                    <span className={`text-sm font-medium truncate max-w-full ${task.status === 'queued'
                        ? 'text-slate-500 dark:text-slate-400'
                        : 'text-slate-800 dark:text-slate-100'}`}>
                        {title}
                    </span>
                    <span className="text-2xs text-slate-500 dark:text-slate-400 truncate max-w-full">
                        {kindLabel}
                    </span>
                </span>

                {/* The state, as its own tinted token: at a glance, which of
                    these is still working and which is finished. Inside the
                    chip's one button, not a second target beside it: both
                    would open the same record. Hidden from the accessibility
                    tree because the button's own name already says it. */}
                <span
                    aria-hidden="true"
                    className={`shrink-0 flex flex-col items-center px-1.5 py-0.5 rounded text-2xs leading-tight font-medium tabular-nums ${
                        task.status === 'running' ? 'bg-accent/15 text-accent-fg'
                            : task.status === 'done' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : failed ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                                    : 'bg-slate-500/10 text-slate-600 dark:text-slate-300'}`}
                >
                    <span>{detail}</span>
                    {size && <span className="font-normal">{size}</span>}
                </span>
            </button>

            <button data-dock
                type="button"
                onClick={() => (active ? stop() : onDismiss(task.id))}
                aria-label={active ? tr("Stop {{label}}", { label: title }) : tr("Dismiss {{label}}", { label: title })}
                title={active ? tr("Stop") : tr("Dismiss")}
                className="shrink-0 grid place-items-center w-7 h-7 rounded-md text-slate-400 dark:text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 transition outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
                <X className="w-3.5 h-3.5" />
            </button>

            {showFailure && task.failure && (
                <TaskFailureModal
                    failure={task.failure}
                    onClose={() => setShowFailure(false)}
                    // The way back to where it was started, as on the record:
                    // a failed build is most often fixed from the screen it
                    // came from ("Fix this", or pressing Build again there).
                    onOpenOrigin={() => { if (openAiTask(task)) setShowFailure(false); }}
                />
            )}
            {showDetail && (
                <TaskDetailModal
                    task={task}
                    onClose={() => setShowDetail(false)}
                    onDismiss={onDismiss}
                />
            )}
        </div>
    );
}, (a, b) => {
    // Re-render a chip only when a field it actually shows changes — so one
    // task's progress tick doesn't re-render every other chip in the bar.
    const x = a.task, y = b.task;
    return x.id === y.id
        && x.status === y.status
        && x.queuePosition === y.queuePosition
        // Not drawn on the chip, but the detail dialog is mounted INSIDE it and
        // counts from these — a comparator listing only what the chip PAINTS
        // freezes the dialog's clock and its time-left at whatever they were
        // when it opened.
        && x.startedAt === y.startedAt
        && x.finishedAt === y.finishedAt
        && x.progress.etaMs === y.progress.etaMs
        && x.label === y.label
        && x.projectColor === y.projectColor
        && x.error === y.error
        // Decides what a press opens (report or record) and the chip's name.
        && !!x.failure === !!y.failure
        && x.progress.percent === y.progress.percent
        && x.progress.content > 0 === y.progress.content > 0
        && x.progress.thinking > 0 === y.progress.thinking > 0
        // The count as it is written (12.4K), not every character.
        && progressSize(x) === progressSize(y)
        && x.progress.phase === y.progress.phase
        && x.progress.message === y.progress.message
        && x.progress.messageKey === y.progress.messageKey
        // The feed generator moves its origin from topic to topic as it works,
        // and the open dialog says which one — and opens it.
        && JSON.stringify(x.origin ?? null) === JSON.stringify(y.origin ?? null);
});

export default function TaskDock() {
    const { t: tr } = useTranslation();
    const aiTasks = useStore(s => s.aiTasks);
    const [collapsed, setCollapsed] = useState(false);
    // Centred on the *app column*, not the viewport: `--assistant-w` is the width
    // of the docked assistant panel (0 when closed), and a fixed element has no
    // other way to learn that the page it belongs to no longer fills the screen.
    // The panel docks at the line's end, the left in right to left, so the
    // column's centre moves the other way there (`--inline-sign`, index.css).
    // Over the phone's bottom bar, which keeps clear of the home indicator
    // itself (`--phone-nav-h`, 0px where there is none).
    const DOCK_CENTRE = {
        transform: 'translateX(calc(-50% - var(--assistant-w, 0px) / 2 * var(--inline-sign, 1)))',
        bottom: 'calc(0.75rem + max(var(--safe-bottom), var(--phone-nav-h, 0px)))',
    } as const;
    // When there are more than MAX_VISIBLE tasks, the overflow hides behind a
    // "+N" pill; clicking it reveals the full list (and clicking again re-hides).
    const [showAll, setShowAll] = useState(false);
    const dockRef = useRef<HTMLDivElement | null>(null);
    const dismissAiTask = useStore(s => s.dismissAiTask);

    // Which chips are on their way out, so they keep their place in the row for
    // the length of the exit. The id leaves the set at the same moment the task
    // leaves the list, so a dismiss the server refuses (a "cancelled" chip whose
    // task is still settling) comes back drawn normally rather than invisible.
    const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
    // Chips the reader is holding: the pointer is on one, or its failure report
    // is open. A ref, not state — nothing on screen changes when a hold starts,
    // and the countdown is the only thing that reads it.
    const holdsRef = useRef<Set<string>>(new Set());
    const holdTask = useCallback((id: string, held: boolean) => {
        if (held) holdsRef.current.add(id);
        else holdsRef.current.delete(id);
    }, []);
    // Every id whose dismissal has been asked for. The sweep below runs every
    // second, so without this one refused dismissal would be re-sent every
    // second for as long as the chip sat there.
    const askedRef = useRef<Set<string>>(new Set());

    // Start the exit. The chip stops being a control on THIS frame — it fades,
    // it goes aria-hidden, it takes no more clicks — and the store is told once
    // the animation is over. That is a fixed third of a second the dock spends
    // on its own animation, never a wait on an answer: the whole point of the
    // local-first dismiss is that a dropped SSE socket can make the server's
    // confirmation a minute away, and nothing here is timed by it.
    const beginExit = useCallback((id: string) => {
        if (askedRef.current.has(id)) return;
        askedRef.current.add(id);
        holdsRef.current.delete(id);
        setLeaving(prev => new Set(prev).add(id));
        window.setTimeout(() => {
            setLeaving(prev => {
                if (!prev.has(id)) return prev;
                const next = new Set(prev);
                next.delete(id);
                return next;
            });
            dismissAiTask(id);
        }, reducedMotion() ? 0 : EXIT_MS);
    }, [dismissAiTask]);

    // The countdown lives HERE rather than inside each chip, because only the
    // first MAX_VISIBLE chips are mounted: a finished one clipped behind the
    // "+N" pill would otherwise sit in the list until the server's own (much
    // longer) TTL dropped it, and then reappear the moment the queue drained.
    // Timed from `finishedAt` — the server's own stamp — so a chip that was
    // clipped, revealed, re-sorted or re-mounted doesn't start its wait again.
    // A settled task with no `finishedAt` is the client's optimistic
    // "cancelled", still settling server-side; it waits for the real one.
    const anySettled = aiTasks.some(t => t.status !== 'running' && t.status !== 'queued');
    useEffect(() => {
        if (!anySettled) return;
        const sweep = () => {
            const now = Date.now();
            for (const task of useStore.getState().aiTasks) {
                if (task.status === 'running' || task.status === 'queued') continue;
                if (!task.finishedAt) continue;
                // One the last run of the app left unfinished waits for its ✕:
                // its `finishedAt` is when the app stopped, so the countdown
                // would take it away the second the dock is first seen.
                if (task.failure?.interrupted) continue;
                if (holdsRef.current.has(task.id) || askedRef.current.has(task.id)) continue;
                const since = Date.parse(task.finishedAt);
                if (Number.isFinite(since) && now - since >= autoDismissMs(task.status)) beginExit(task.id);
            }
        };
        const timer = window.setInterval(sweep, 1000);
        return () => window.clearInterval(timer);
    }, [anySettled, beginExit]);

    // The bar is no live region (its progress redraws would be read out), so a
    // task that lands is said once, through the page's one announcer: on the
    // step from running or queued to done or failed, in the chip's own words.
    // A task first seen already settled (a reload) was never watched landing
    // and is not said; a cancel is the learner's own act and is not said.
    const seenRef = useRef<Map<string, AITaskSummary['status']>>(new Map());
    useEffect(() => {
        const landed: string[] = [];
        for (const task of aiTasks) {
            const was = seenRef.current.get(task.id);
            seenRef.current.set(task.id, task.status);
            if ((was === 'running' || was === 'queued') && (task.status === 'done' || task.status === 'error')) {
                landed.push(`${taskTitle(task, tr)}: ${progressText(task)}`);
            }
        }
        if (landed.length > 0) announce(landed.join('. '));
    }, [aiTasks, tr]);

    // Forget ids the list no longer carries, so no set grows with the
    // session (and a task id that somehow returns is treated as new).
    useEffect(() => {
        const live = new Set(aiTasks.map(t => t.id));
        for (const id of askedRef.current) if (!live.has(id)) askedRef.current.delete(id);
        for (const id of holdsRef.current) if (!live.has(id)) holdsRef.current.delete(id);
        for (const id of seenRef.current.keys()) if (!live.has(id)) seenRef.current.delete(id);
    }, [aiTasks]);

    // The dock floats over everything (fixed, bottom-centre). On a phone that
    // puts it right on top of the tutor's chat box, swallowing taps meant for
    // the input. Publish the dock's real height to `--task-dock-h` so a
    // bottom-anchored input can reserve exactly that much room — measured, not
    // guessed, so it stays correct as chips wrap or the bar collapses. 0px
    // whenever the dock isn't on screen.
    useEffect(() => {
        const root = document.documentElement;
        const el = dockRef.current;
        if (!el) {
            root.style.setProperty('--task-dock-h', '0px');
            return;
        }
        const publish = () => root.style.setProperty('--task-dock-h', `${el.offsetHeight}px`);
        publish();
        const ro = new ResizeObserver(publish);
        ro.observe(el);
        return () => {
            ro.disconnect();
            root.style.setProperty('--task-dock-h', '0px');
        };
    }, [collapsed, aiTasks.length]);

    if (aiTasks.length === 0) return null;

    const tasks = sortTasks(aiTasks);
    const activeCount = tasks.filter(t => t.status === 'running' || t.status === 'queued').length;
    const running = tasks.find(t => t.status === 'running');
    const visible = showAll ? tasks : tasks.slice(0, MAX_VISIBLE);
    const overflow = tasks.length - visible.length;

    if (collapsed) {
        return (
            // `w-max` for the same reason as the open bar below: a left-50%
            // fixed box otherwise gets only the half-screen to its right, and
            // this pill's label is a translated sentence.
            <div ref={dockRef} className="fixed safe-bottom-3 left-1/2 z-40 w-max" style={DOCK_CENTRE}>
                <button data-dock
                    type="button"
                    onClick={() => setCollapsed(false)}
                    aria-label={tr("Show AI tasks ({{length}})", { length: aiTasks.length })}
                    className="flex items-center gap-2 px-3 h-9 rounded-xl bg-white dark:bg-slate-800 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-lg shadow-slate-900/10 dark:shadow-black/40 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                    {running ? (
                        <RunningDot projectColor={running.projectColor} />
                    ) : (
                        <ListChecks className="w-3.5 h-3.5 text-accent-fg" aria-hidden="true" />
                    )}
                    {activeCount > 0
                        ? tr("{{count}} AI tasks", { count: activeCount })
                        : tr("{{length}} finished", { length: aiTasks.length })}
                    <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
            </div>
        );
    }

    return (
        <div
            ref={dockRef}
            // `w-max` is load-bearing, not tidying. A `fixed` box with `left:
            // 50%` and no `right` shrink-to-fits into the space from its left
            // edge to the edge of the screen — half the screen — and the
            // `translateX(-50%)` that centres it happens afterwards, in paint,
            // where it cannot give layout the width back. So the bar was capped
            // at 50vw (measured: 720 / 640 / 450px of bar for a 738px row at
            // 1440 / 1280 / 900px of screen), the `max-w-` below never applied,
            // and the third chip, the "+N" pill and the minimize button sat off
            // the end of a horizontal scroller nobody scrolls. `width:
            // max-content` is not clamped by the available space, so the cap is
            // the only thing that limits it — which is what it was written for.
            className="fixed safe-bottom-3 left-1/2 z-40 w-max max-w-[calc(100vw-1.5rem-var(--assistant-w,0px)-var(--safe-left)-var(--safe-right))]"
            style={DOCK_CENTRE}
            // A labelled group, not a live region: the chips redraw their
            // progress every few seconds, and inside role="status" a screen
            // reader read each of those redraws out over whatever it was reading.
            // A task landing is announced once instead (the effect above).
            role="group"
            aria-label={tr("Background AI tasks")}
        >
            {/* Opaque, not /95: this floats over lesson prose, and body text
                showing through a status bar is why it read as part of the page.
                `rounded-xl` rather than a capsule, because it holds rows. */}
            <div className="flex items-center gap-1 p-1 rounded-xl bg-white dark:bg-slate-800 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-lg shadow-slate-900/10 dark:shadow-black/40">
                {/* Only the CHIPS scroll. Three of them are about 740px and a
                    phone is 390: with the whole bar as one scroller, the "+N"
                    pill and Minimize sat off the right-hand end of it, and a
                    control you have to discover a sideways swipe to reach is a
                    control that is not there. They are pinned outside it now,
                    and the row of chips takes whatever is left (`min-w-0`, or a
                    flex item refuses to shrink below its content).

                    `rail-scroll` because the scroller is ALWAYS live on a phone
                    — three chips is 740px against 390 — and a platform that
                    paints its scrollbar over the content (Android does) draws a
                    grey bar across the bottom of the chips, inside a rounded
                    floating bar 40px tall. The header's tab rail hides its own
                    for the same reason; this strip is the only one that did
                    not. What is off the end is still reachable by swipe, and
                    the "+N" pill beside it is what says there is more. */}
                <div className="rail-scroll flex items-center gap-1 min-w-0 overflow-x-auto">
                    {visible.map(task => (
                        <ChipExit key={task.id} leaving={leaving.has(task.id)}>
                            <TaskChip task={task} onHold={holdTask} onDismiss={beginExit} />
                        </ChipExit>
                    ))}
                </div>
                {overflow > 0 && (
                    <button data-dock
                        type="button"
                        onClick={() => setShowAll(true)}
                        aria-label={tr("Show {{count}} more AI tasks", { count: overflow })}
                        // "Queued" only when every hidden task is: past three,
                        // the hidden ones are usually finished results.
                        title={tasks.slice(visible.length).every(t => t.status === 'queued')
                            ? tr("{{overflow}} more queued", { overflow })
                            : tr("Show {{count}} more AI tasks", { count: overflow })}
                        className="shrink-0 flex items-center justify-center min-w-[2rem] h-8 px-2 rounded-lg bg-slate-100 dark:bg-slate-700 text-xs font-semibold tabular-nums text-slate-600 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-600 transition outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                        +{overflow}
                    </button>
                )}
                {showAll && tasks.length > MAX_VISIBLE && (
                    <button data-dock
                        type="button"
                        onClick={() => setShowAll(false)}
                        aria-label={tr("Show fewer AI tasks")}
                        title={tr("Show fewer")}
                        className="shrink-0 flex items-center justify-center w-8 h-8 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 transition outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                        <ChevronDown className="w-4 h-4 rotate-90" />
                    </button>
                )}
                <button data-dock
                    type="button"
                    onClick={() => setCollapsed(true)}
                    aria-label={tr("Minimize AI task bar")}
                    title={tr("Minimize")}
                    className="shrink-0 flex items-center justify-center w-8 h-8 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-700 transition outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                    <ChevronDown className="w-4 h-4" />
                </button>
            </div>
        </div>
    );
}
