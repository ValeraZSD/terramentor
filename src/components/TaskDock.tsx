import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useId } from 'react';
import { api, withModel } from '../api';
import { useStore } from '../store';
import { AITaskSummary } from '../types';
import { X, Check, AlertTriangle, BookOpen, ChevronUp, CirclePause, CircleStop, Hourglass, Loader2, Square } from 'lucide-react';
import TaskFailure from './TaskFailure';
import { TaskDetailModal } from './overlays';
import { useCreationRuns } from './creation/creationRuns';
import { useTyping } from './PhoneNavBar';
import { KIND_LABEL, taskPlace, taskStateKey, taskTitle } from '../utils/taskPlace';
import { useTranslation } from 'react-i18next';
import i18n, { k } from '../i18n';
import { useAccentVars } from '../hooks/useAccentVars';
import { useBackClose } from '../hooks/dialogHistory';
import { usePhoneNav } from '../hooks/usePhoneNav';
import { useCourseHere, usePlaceIsHere, useStudyHere } from '../hooks/usePlaceIsHere';
import { useCourseReady } from '../hooks/useCourseReady';
import { isBeingWritten, type CourseReady } from '../utils/courseReady';
import { motionReduced } from '../utils/accessibility';
import { uiLocale } from '../utils/locale';
import { percent } from '../utils/percent';
import { progressLine, progressWord, storedError } from '../utils/serverText';
import { failureIsCalm, failureReason, isPause, notDoneKey } from '../utils/failureCause';
import { retryForTask } from './creation/creationRuns';
import { announce } from '../utils/a11y';
import { Button, IconButton } from './ui/Button';
import OwnLine from './ui/OwnLine';
import ProgressBar from './ui/ProgressBar';
import { CONTROL_SIZE_ICON, cx, FOCUS_RING } from './ui/vocabulary';

/**
 * A ROW IS COLOURED BY ITS OWN PROJECT, never by the page it is drawn on.
 *
 * The bar inherits `--accent-rgb` from wherever it happens to sit in the tree,
 * and that is not the same place on every route: inside a course it would take
 * that course's colour for every task whoever it belonged to, on the library
 * feed the app's. The colour is what says WHICH course the work is for, so it
 * has to follow the work, not the reader.
 *
 * So each row scopes the accent to its own task. A task with no project (a
 * library-wide sweep) falls back to the app accent read from the STORE rather
 * than to `var(--accent-rgb)`: the variable is the ambient one, which is the
 * bug, and the store's value is the same answer on every screen.
 */
function useTaskAccent(projectColor: string | null | undefined) {
    const appAccent = useStore(s => s.accentColor);
    const color = projectColor || appAccent;
    return useAccentVars(color) as React.CSSProperties;
}

/**
 * How long a FINISHED task stays before it clears itself. Every terminal state
 * clears, a FAILURE included; it just gets longer, because it is the one a
 * reader has to decide something about. Two wait for their ✕ instead (the
 * sweep below): a course that was not finished, and what the app's last run
 * left unfinished. Neither is a place things live: what
 * ran, how long it took and what went wrong is in the activity log
 * (`ai.failed` / `ai.stream_failed` carry the message), so nothing is lost
 * when the row goes.
 *
 * The countdown is held while the pointer is on the bar, while a row has the
 * keyboard, and while a task's record or report is open, so it can't take
 * something out from under a reader.
 */
function autoDismissMs(status: AITaskSummary['status']): number {
    return status === 'error' ? 30000 : 10000;
}

// The exit: the row's words fade out FIRST, then the row collapses to nothing
// and what is around it closes over the space. Two stages rather than one,
// because a row that shrinks while still legible reads as the text being
// squeezed. The collapse is `1fr → 0fr` on a one-row grid: no measuring.
const EXIT_FADE_MS = 140;
const EXIT_COLLAPSE_MS = 200;
const EXIT_MS = EXIT_FADE_MS + EXIT_COLLAPSE_MS;
/** How long a press on "You can study now" waits to hear that it still is so. */
const STUDY_ANSWER_MS = 1200;

/**
 * THE TASK BAR: every background AI generation (assistant turns, mastery
 * checks, flashcards, course creation), wherever you are in the app.
 *
 * On a phone it is one row of the page itself, between the page and the bar of
 * places, edge to edge: the way a music app keeps its player. Nothing is
 * covered and nothing is reserved. On a wider window it is one card that
 * floats at the foot of the page.
 *
 * One task is one row: what it is, how it is going, and where it belongs. The
 * row opens the task's record; a finished one whose result is on another page
 * also carries "Open"; ✕ clears a finished task at once and asks before it
 * stops one that is still running. Several tasks are one row that says how
 * many and how the first of them is going, and opens into the list. While it
 * says a new course can be studied, its words go to the lesson and the arrow
 * beside them opens the list. Navigating away never cancels anything:
 * generations run server-side.
 */

/** How a task is going, in a word or a number. Module-level, so it reads the
 *  language from i18next directly. */
function progressText(task: AITaskSummary): string {
    if (task.status !== 'running') return i18n.t(taskStateKey(task));
    // running
    const p = task.progress;
    if (p.percent != null) return percent(p.percent);
    return progressWord(p);
}

/** How much the model has written so far, after that word: null with a percentage,
 *  and in a step where it does not grow. Not in the row's name or an announcement. */
function progressSize(task: AITaskSummary): string | null {
    const p = task.progress;
    const n = p.content || p.thinking;
    if (task.status !== 'running' || p.percent != null || !(n > 0) || p.phase === 'loading_model' || p.phase === 'verifying') return null;
    // "12,4 тыс." takes the plural of a thousand, not of the digits it hides.
    return i18n.t("{{value}} chars", { count: Math.min(n, 1000), value: new Intl.NumberFormat(uiLocale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n) });
}

/** The state starts its line, and "starting…" is written for the middle of one. */
const startOfLine = (s: string) => s.charAt(0).toLocaleUpperCase(i18n.language) + s.slice(1);

const isActive = (t: AITaskSummary) => t.status === 'running' || t.status === 'queued';

/**
 * Active first (running, then queue order), finished trail at the end. The two
 * groups sort opposite ways on purpose: a queue reads oldest-first (the next
 * one to run is the one you care about), a finished trail reads NEWEST-first
 * (the result that just landed is the one you came to look at).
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
        // long generation started first can finish last. `finishedAt` is the
        // server's own stamp and is missing only on the client's optimistic
        // "cancelled", which falls back to where it sat in the queue.
        if (rank(a) === 2) {
            const x = a.finishedAt || a.createdAt, y = b.finishedAt || b.createdAt;
            return x < y ? 1 : -1;
        }
        return a.createdAt < b.createdAt ? -1 : 1;
    });
}

/** Said where it is read, so a row here would only repeat it: lessons the app
 *  was writing ahead (nobody pressed anything, the writer tries again by
 *  itself, and the page says it in the lesson's own place), and, while AI is
 *  paused or no model is connected, the app's other work and a chat turn. A
 *  question that failed is said under it while the assistant is open. */
const saidElsewhere = (t: AITaskSummary, chatOpen: boolean): boolean => {
    if (t.status !== 'error' || !t.failure) return false;
    if (chatOpen && t.kind === 'today_chat') return true;
    const app = t.origin?.surface === 'app';
    return (app && t.kind === 'feed') || ((isPause(t.failure) || !!t.failure.noModel) && (app || t.origin?.surface === 'assistant'));
};

/** The one that is being worked on; a course being written before all else, it
 *  is what the learner is waiting for. */
const runningOf = (sorted: AITaskSummary[]) =>
    sorted.find(t => t.status === 'running' && t.kind === 'create_project') ?? sorted.find(t => t.status === 'running');

/** The one task the closed row of several speaks for: a failure (a result that
 *  landed after it must not hide it), else what is running ("Finished" over
 *  work that goes on reads as all of it finished), else what just landed, else
 *  what is next. One the last run of the app left behind waits for its ✕. */
function leadOf(sorted: AITaskSummary[]): AITaskSummary {
    return sorted.find(t => t.status === 'error' && !t.failure?.interrupted)
        ?? runningOf(sorted)
        ?? sorted.find(t => t.status === 'done')
        ?? sorted[0];
}

/** Whether the keyboard put the focus there. A row the pointer pressed gets the
 *  focus back when its record closes, and that is nobody reading it. */
function keyboardFocus(el: Element): boolean {
    try { return el.matches(':focus-visible'); } catch { return true; }
}

/**
 * A row's place in the bar, and its way out of it: one grid row, `1fr` while
 * the task is here, `0fr` while it leaves, clipped as it closes. The words go
 * first, so they are gone by the time the clipping would show.
 */
function RowExit({ leaving, children }: { leaving: boolean; children: React.ReactNode }) {
    // Read at the moment it matters, never cached, and in JS rather than left
    // to a `motion-off:` class: these transitions are inline styles (they carry
    // per-property delays) and an inline style beats any class.
    const still = motionReduced();
    const ref = useRef<HTMLDivElement | null>(null);
    // A row on its way out is hidden from the accessibility tree and takes no
    // more presses, but it is still in the DOM for a third of a second, and
    // leaving the keyboard inside an `aria-hidden` subtree is its own fault. It
    // goes on to the row below, else the one above, else the summary: dropped,
    // the next Tab would start from the top of the page. Then it is shut, so
    // that Tab does not come back in; not on the element, which would drop the
    // focus before it is handed on.
    useEffect(() => {
        const el = ref.current;
        if (!leaving || !el) return;
        const active = document.activeElement as HTMLElement | null;
        if (active && el.contains(active)) {
            const bar = el.closest('[data-task-bar]');
            const rows = Array.from(bar?.querySelectorAll<HTMLElement>('[data-task-open]') ?? [])
                .filter(r => !r.closest('[aria-hidden="true"]'));
            const next = rows.find(r => el.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING)
                ?? rows[rows.length - 1]
                ?? Array.from(bar?.querySelectorAll<HTMLElement>('[data-task-summary]') ?? []).find(r => !r.closest('[aria-hidden="true"]'));
            if (next) next.focus();
            else active.blur();
        }
        el.toggleAttribute('inert', true);
        return () => { el.toggleAttribute('inert', false); };
    }, [leaving]);
    return (
        <div
            ref={ref}
            className="grid min-w-0 grid-cols-[minmax(0,1fr)]"
            style={{
                gridTemplateRows: leaving ? '0fr' : '1fr',
                transition: still ? 'none' : `grid-template-rows ${EXIT_COLLAPSE_MS}ms ease ${EXIT_FADE_MS}ms`,
            }}
            aria-hidden={leaving || undefined}
        >
            <div
                className={`min-h-0 min-w-0 ${leaving ? 'overflow-hidden' : ''}`}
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

/** It ended without a result, and nothing broke: the app was closed, or AI is paused. */
const isCalm = (task: AITaskSummary) => !!task.failure && failureIsCalm(task.failure);

/** The task's state as a shape: working, waiting, done, failed, or stopped. */
function StateIcon({ task }: { task: AITaskSummary }) {
    const shape = 'h-5 w-5 shrink-0';
    if (task.status === 'running') return <Loader2 className={`${shape} animate-spin text-accent-fg`} aria-hidden="true" />;
    if (task.status === 'queued') return <Hourglass className={`${shape} text-secondary`} aria-hidden="true" />;
    if (task.status === 'done') return <Check className={`${shape} text-success`} aria-hidden="true" />;
    if (task.status === 'error' && !isCalm(task)) return <AlertTriangle className={`${shape} text-warning`} aria-hidden="true" />;
    const Ended = task.failure && isPause(task.failure) ? CirclePause : CircleStop;
    return <Ended className={`${shape} text-secondary`} aria-hidden="true" />;
}

/** What a row's two lines say. `state` is never left out; `about` is where the
 *  task belongs, or why it failed, and is empty when the title already says it. */
function useRowWords(task: AITaskSummary) {
    const { t: tr } = useTranslation();
    const kindLabel = tr(KIND_LABEL[task.kind] ?? k("AI task"));
    const title = taskTitle(task, tr);
    const said = (words: string) => title.toLowerCase().includes(words.toLowerCase());
    const reason = task.status !== 'error' ? undefined : task.failure ? failureReason(task.failure, tr) : storedError(task);
    const state = startOfLine(progressText(task));
    // Stopped with the app, or paused: the reason is the whole of it, and it is no fault.
    if (isCalm(task) && reason) return { kindLabel, title, state: reason, about: '', own: false, reason };
    // A topic's name does not say what of it failed; a course's own name does.
    if (reason && task.failure && task.kind !== 'create_project') return { kindLabel, title, state: tr(notDoneKey(task.failure)), about: reason, own: false, reason };
    if (reason) return { kindLabel, title, state, about: reason, own: false, reason };
    if (task.projectName && !said(task.projectName)) return { kindLabel, title, state, about: task.projectName, own: true };
    return { kindLabel, title, state, about: said(kindLabel) ? '' : kindLabel, own: false };
}

/** The same two lines while the app prepares a course that was just written:
 *  what the learner can do, then what goes on by itself. No percentage and no
 *  line along the edge; how far each task has got is in the list. */
function useReadyWords(ready: CourseReady | null, { only = false, here = false, goes = false } = {}) {
    const { t: tr } = useTranslation();
    if (!ready) return null;
    const { say, lessons, projectId, projectName, work } = ready;
    // What goes on, and the course it is for where that is another one.
    const elsewhere = work.projectId != null && work.projectId !== projectId ? work.projectName : null;
    const doing = say === 'first' ? tr("Writing your first lesson") : work.kind === 'feed' ? tr("Preparing more lessons and practice") : taskTitle(work, tr);
    if (say !== 'study') return { title: doing, state: projectName ?? tr(KIND_LABEL.feed), ownState: !!projectName, about: '', own: false };
    const title = tr("You can study now");
    // On its own pages the course is all there is to say: work for others is in the list.
    if (here) return { title, state: projectName ?? '', ownState: !!projectName, about: '', own: false };
    if (lessons) return { title, state: doing, about: projectName ?? '', own: true };
    // The writer has gone on to another course, or only small jobs are left: which one is ready says more than their names.
    // Not on a row with its own Stop, which says what it stops, unless a press on the words goes to that course.
    return projectName && (!only || goes) ? { title, state: projectName, ownState: true, about: '', own: false } : { title, state: doing, about: elsewhere ?? '', own: true };
}

/** Its shape: a book to open, or work that goes on. */
function ReadyIcon({ ready }: { ready: CourseReady }) {
    const Icon = ready.say === 'study' ? BookOpen : Loader2;
    return <Icon className={cx('h-5 w-5 shrink-0 text-accent-fg', Icon === Loader2 && 'animate-spin')} aria-hidden="true" />;
}

/** The two lines, in both kinds of row. */
function RowText({ phone, title, ownTitle, state, ownState = false, about, own, wraps = false, stateId }: {
    phone: boolean; title: string; ownTitle: boolean; state: string; ownState?: boolean; about: string; own: boolean;
    /** The second line is why it failed: what to do about it is at its end, so
     *  it is read whole (up to four lines), never cut. */
    wraps?: boolean;
    /** The second line describes a button that has its own name. */
    stateId?: string;
}) {
    return (
        <span className="flex min-w-0 flex-1 flex-col items-stretch py-1.5 text-start">
            <span className={cx('truncate font-medium text-strong', phone ? 'text-body' : 'text-help')}>
                {ownTitle ? <OwnLine>{title}</OwnLine> : title}
            </span>
            {wraps ? (
                <span className={cx('line-clamp-4 break-words text-secondary', phone ? 'text-help' : 'text-caption')}>{about ? `${state} · ${about}` : state}</span>
            ) : <span id={stateId} className={cx('flex min-w-0 text-secondary tabular-nums', phone ? 'text-help' : 'text-caption')}>
                {/* The state keeps its whole width; what gives is what follows it. */}
                <span className={cx(about ? 'max-w-[85%] shrink-0 truncate' : 'min-w-0 truncate')}>{ownState ? <OwnLine>{state}</OwnLine> : state}</span>
                {about && <>
                    <span className="shrink-0 whitespace-pre" aria-hidden={stateId ? undefined : true}>{' · '}</span>
                    <span className="min-w-0 truncate">{own ? <OwnLine>{about}</OwnLine> : about}</span>
                </>}
            </span>}
        </span>
    );
}

/** How far the work has got, along the top edge of its row. Only where there is
 *  a real percentage: an empty line would claim it is at zero. The rest of the
 *  edge is the row's own border, so the line brings no track of its own. */
function RowProgress({ task }: { task: AITaskSummary }) {
    if (task.status !== 'running' || task.progress.percent == null) return null;
    return (
        <div className="absolute inset-x-0 top-0" data-task-progress="">
            <ProgressBar value={task.progress.percent} minVisible={2} size="line" flush decorative />
        </div>
    );
}

/** `first`: at the top of a card or a list that draws its own edge. */
const rowBox = (phone: boolean, first: boolean) => cx('relative flex items-center bg-surface', phone ? 'min-h-14' : 'min-h-12 [@media(pointer:coarse)]:min-h-14', !first && 'border-t border-hairline');
/** The part of a row that is one press. The ring is inside: the bar clips. */
const PRESS = `flex min-w-0 flex-1 items-center gap-3 self-stretch ps-4 pe-2 transition-colors can-hover:hover:bg-hover ${FOCUS_RING} focus-visible:ring-inset forced-colors:[&:not(:focus-visible)]:!-outline-offset-1`;

/** The arrow at its end while its words go elsewhere: the same press, and the arrow where it stood. */
const ARROW = `flex shrink-0 items-center self-stretch border-s border-hairline transition-colors can-hover:hover:bg-hover ${FOCUS_RING} focus-visible:ring-inset forced-colors:[&:not(:focus-visible)]:!-outline-offset-1`;

/** The icon and the words of a course that can be studied: the way to its lesson. */
function StudyPress({ ready, words, phone, onStudy }: {
    ready: CourseReady; words: NonNullable<ReturnType<typeof useReadyWords>>; phone: boolean; onStudy: () => void;
}) {
    const { t: tr } = useTranslation();
    const stateId = useId();
    const act = ready.projectName ? tr("Start studying {{name}}", { name: ready.projectName }) : tr("Start Studying");
    return (
        <button data-dock type="button" data-task-study="" onClick={onStudy} className={PRESS}
            aria-label={`${words.title}: ${act}`} aria-describedby={stateId}>
            <ReadyIcon ready={ready} />
            <RowText phone={phone} ownTitle={false} stateId={stateId} {...words} />
        </button>
    );
}

interface TaskRowProps {
    task: AITaskSummary;
    phone: boolean;
    first: boolean;
    /** Finished somewhere else: the row carries the way there. */
    canOpen: boolean;
    onDetails: () => void;
    onOpen: () => void;
    onStop: () => void;
    onDismiss: () => void;
    /** The keyboard is on this row, or has left it. */
    onHold: (held: boolean) => void;
    /** The only row there is, while a new course is prepared. */
    ready?: CourseReady | null;
    /** To the lesson, while that course can be studied: the row's words go there then, and an arrow opens the task. */
    onStudy?: (() => void) | null;
}

function TaskRow({ task, phone, first, canOpen, ready = null, onStudy = null, onDetails, onOpen, onStop, onDismiss, onHold }: TaskRowProps) {
    const { t: tr } = useTranslation();
    // The app's own colour while it speaks to the learner: in the course's, a red
    // course read as something gone wrong.
    const accentVars = useTaskAccent(ready ? null : task.projectColor);
    const readyWords = useReadyWords(ready, { only: true, goes: !!onStudy });
    const { kindLabel, title, state, about, own, reason } = useRowWords(task);
    const split = ready && readyWords && onStudy;
    const written = progressSize(task);
    const active = isActive(task);
    // A row that is taken away (the list closes, a second task arrives) never
    // hears the keyboard leave it, and would hold its countdown for good.
    const holdRef = useRef(onHold);
    holdRef.current = onHold;
    useEffect(() => () => holdRef.current(false), []);
    // A failure WITH its report opens the report: "why" is the only question
    // left. One without opens the record, which carries the error text.
    // One the app's own stop cut short did not fail, and is not called that.
    const interrupted = !!task.failure?.interrupted;
    const diagnosed = task.status === 'error' && !!task.failure && !interrupted;
    const place = taskPlace(task);
    const size = phone ? 'md' : 'sm';
    // The live detail line (which topic, which part of the batch) has no room
    // in the row; the record shows it, and so does the tooltip.
    const tooltip = `${kindLabel}: ${title}` +
        (task.projectName ? ` · ${task.projectName}` : '') +
        (active && progressLine(task.progress) ? `\n${progressLine(task.progress)}` : '') +
        (reason ? `\n${reason}` : '');

    return (
        <div
            data-task-row=""
            className={`${rowBox(phone, first)} pe-2`}
            // Scoped here, on the row's own root, so everything accented inside
            // it says which project this work is for. See `useTaskAccent`.
            style={accentVars}
            onFocusCapture={e => onHold(keyboardFocus(e.target))}
            onBlurCapture={() => onHold(false)}
        >
            {!ready && <RowProgress task={task} />}
            {split && <StudyPress key="study" ready={ready} words={readyWords} phone={phone} onStudy={onStudy} />}
            <button data-dock
                key="open"
                type="button"
                data-task-open=""
                title={tooltip}
                // The task's own record, never a jump: the bar is there while
                // the reader is in a half-read lesson, and a press that
                // navigated took them off that page for a glance at a number.
                onClick={onDetails}
                aria-haspopup="dialog"
                className={split ? ARROW : PRESS}
                // Its two lines are its name while they say what the learner waits for.
                aria-label={ready && !split ? undefined : diagnosed
                    ? tr("Why “{{label}}” was not finished", { label: title })
                    : tr("Open task: {{label}} ({{kindLabel}}, {{detail}})", { label: title, kindLabel, detail: interrupted ? state : progressText(task) })}
            >
                {split ? <span className={cx('mx-2 flex shrink-0 items-center justify-center', CONTROL_SIZE_ICON[size])}>
                    <ChevronUp className="h-5 w-5 text-secondary" aria-hidden="true" />
                </span> : ready && readyWords ? <>
                    <ReadyIcon ready={ready} />
                    <RowText phone={phone} ownTitle={false} {...readyWords} />
                </> : <>
                    <StateIcon task={task} />
                    <RowText phone={phone} title={title} ownTitle={!task.labelKey} state={written ? `${state} · ${written}` : state} about={about} own={own} wraps={task.status === 'error'} />
                </>}
            </button>
            {canOpen && place && (
                <Button size={size} variant="neutral" className="me-1 shrink-0" onClick={onOpen} aria-label={tr(place.openKey)} title={tr(place.openKey)}>
                    {tr("Open")}
                </Button>
            )}
            <IconButton
                size={size}
                onClick={active ? onStop : onDismiss}
                label={active ? tr("Stop {{label}}", { label: title }) : tr("Dismiss {{label}}", { label: title })}
                tooltip={false}
                title={active ? tr("Stop") : tr("Dismiss")}
                // Two acts, two shapes: a square stops the work, as in the
                // assistant; ✕ only puts a finished row away. Solid: a column of
                // empty squares read as boxes to tick.
                icon={active
                    ? <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                    : <X className={phone ? 'h-5 w-5' : 'h-4 w-4'} aria-hidden="true" />}
            />
        </div>
    );
}

/** Several tasks, as one row: how many, how the one that matters most is going,
 *  and, when that one is over, how far the work that is still going has got. */
function SummaryRow({ lead, running, ready, here, count, phone, expanded, onToggle, onStudy, onHold }: {
    lead: AITaskSummary; running: AITaskSummary | undefined; ready: CourseReady | null; count: number; phone: boolean; expanded: boolean; onToggle: () => void;
    /** To the lesson, while the course can be studied: the words go there then, and only the arrow opens the list. */
    onStudy: (() => void) | null;
    /** On the course's own pages. */
    here: boolean;
    /** The keyboard is on this row, or has left it. */
    onHold: (held: boolean) => void;
}) {
    const { t: tr } = useTranslation();
    const accentVars = useTaskAccent(ready ? null : (running ?? lead).projectColor);
    const readyWords = useReadyWords(ready, { here });
    const split = !expanded && ready && readyWords && onStudy;
    const { title, state } = useRowWords(lead);
    const list = tr("{{count}} AI tasks", { count });
    const holdRef = useRef(onHold);
    holdRef.current = onHold;
    useEffect(() => () => holdRef.current(false), []);
    const size = phone ? 'md' : 'sm';
    return (
        <div className={rowBox(phone, !phone && !expanded)} style={accentVars}
            onFocusCapture={e => onHold(keyboardFocus(e.target))}
            onBlurCapture={() => onHold(false)}
        >
            {!expanded && !ready && running && <RowProgress task={running} />}
            {split && <StudyPress key="study" ready={ready} words={readyWords} phone={phone} onStudy={onStudy} />}
            {/* One button through all of it, so the keyboard stays on it as the list opens and closes. */}
            <button data-dock
                key="list"
                type="button"
                data-task-summary=""
                onClick={onToggle}
                aria-expanded={count > 1 ? expanded : undefined}
                aria-haspopup={count > 1 ? undefined : 'dialog'}
                className={split ? ARROW : PRESS}
                aria-label={split ? list : undefined}
                title={split ? list : undefined}
            >
                {!split && <>
                {/* Open, its words stay where they were, over the rows' own. */}
                {expanded ? <span className="w-5 shrink-0" aria-hidden="true" /> : ready ? <ReadyIcon ready={ready} /> : <StateIcon task={lead} />}
                {expanded
                    // Open, the list right above says the rest.
                    ? <span className={cx('min-w-0 flex-1 truncate text-start font-medium text-strong', phone ? 'text-body' : 'text-help')}>{list}</span>
                    : readyWords ? <RowText phone={phone} ownTitle={false} {...readyWords} />
                    : <RowText phone={phone} title={list} ownTitle={false}
                        state={isCalm(lead) ? tr(taskStateKey(lead)) : state} about={title} own={!lead.labelKey} />}
                {!expanded && !ready && running && running !== lead && (
                    <span className={cx('flex shrink-0 items-center gap-1.5 text-secondary tabular-nums', phone ? 'text-help' : 'text-caption')} data-task-also="">
                        <Loader2 className="h-4 w-4 animate-spin text-accent-fg" aria-hidden="true" />
                        <span className="sr-only">{tr("Running")}</span>
                        {running.progress.percent != null && <span>{percent(running.progress.percent)}</span>}
                    </span>
                )}
                </>}
                {/* In a box of the rows' own button, so it stands in their column. */}
                <span className={cx('flex shrink-0 items-center justify-center', CONTROL_SIZE_ICON[size], split && 'mx-2')}>
                    {(split || count > 1) && <ChevronUp className={cx('h-5 w-5 text-secondary transition-transform motion-off:transition-none', expanded && 'rotate-180')} aria-hidden="true" />}
                </span>
            </button>
        </div>
    );
}

export default function TaskDock() {
    const { t: tr } = useTranslation();
    const allTasks = useStore(s => s.aiTasks);
    const chatOpen = useStore(s => s.assistantOpen);
    const aiTasks = useMemo(() => allTasks.filter(t => !saidElsewhere(t, chatOpen)), [allTasks, chatOpen]);
    const dismissAiTask = useStore(s => s.dismissAiTask);
    const cancelAiTask = useStore(s => s.cancelAiTask);
    const openAiTask = useStore(s => s.openAiTask);
    const showConfirm = useStore(s => s.showConfirm);
    const hideConfirm = useStore(s => s.hideConfirm);
    const studyProject = useStore(s => s.studyProject);
    const phone = usePhoneNav();
    const mapFullscreen = useStore(s => s.mapFullscreen);
    const typing = useTyping();
    const isHere = usePlaceIsHere();
    const courseHere = useCourseHere();
    const { ready, calm } = useCourseReady(aiTasks);
    const rising = useCreationRuns(s => s.rising);
    const barRef = useRef<HTMLDivElement | null>(null);
    const [expanded, setExpanded] = useState(false);
    // Where the bar does speak on the pages of a course just written (below), it
    // speaks of that course alone, small and in the corner. It keeps to that
    // corner until the reader leaves the course or the tasks are gone: a card
    // that moves when a job ends or fails moves from under the pointer. The
    // phone's row is in the page's flow and covers nothing.
    const speaksHere = ready?.projectId != null && courseHere === ready.projectId;
    const studyHere = useStudyHere(ready?.projectId ?? null);
    const [corner, setCorner] = useState<number | null>(null);
    const cornerNow = speaksHere ? courseHere : aiTasks.length && corner === courseHere ? corner : null;
    useLayoutEffect(() => setCorner(cornerNow), [cornerNow]);
    const inCorner = !phone && cornerNow != null;
    const folded = speaksHere && !expanded;

    // What a press opened, by task id. Held HERE and not in the row, because
    // rows come and go (the list closes, two tasks become one) and a record
    // must not vanish because the row it was opened from is drawn elsewhere.
    const [reading, setReading] = useState<{ id: string; what: 'record' | 'failure' } | null>(null);
    // The task the "Stop this task?" question is about.
    const [asking, setAsking] = useState<string | null>(null);

    const covered = !!reading || !!asking;

    // On the pages of a course just written there is no bar while all is well:
    // the page itself says what can be studied, and a card would lie over it.
    // Every other page goes on speaking of the work. There is one for as long
    // as the course or its first lesson is being written, and whenever a task
    // asks for the learner. One that stood here when all became well does not
    // vanish from under a pointer, a key or an open list; the end of the
    // writing is news, and stays as long as any finished task.
    const beingWritten = isBeingWritten(aiTasks, courseHere) || (speaksHere && ready?.say === 'first');
    const allWell = courseHere != null && calm.includes(courseHere) && !beingWritten;
    const heldOpen = expanded || covered;
    const [stood, setStood] = useState<{ on: number; news: boolean } | null>(null);
    const [parting, setParting] = useState(false);
    const stoodHere = stood?.on === courseHere ? stood : null;
    const silent = allWell && !heldOpen && !stoodHere;
    const news = stoodHere?.news === true;
    useLayoutEffect(() => {
        if (courseHere == null) setStood(null);
        else if (!allWell || heldOpen) setStood({ on: courseHere, news: beingWritten });
        // Straight on to another new course: the bar of the first has been left.
        else setStood(was => (was?.on === courseHere ? was : null));
    }, [courseHere, allWell, heldOpen, beingWritten]);
    useEffect(() => {
        if (!allWell || heldOpen || silent) return;
        let since = Date.now(), end = 0;
        const look = () => {
            if (pointerRef.current || summaryRef.current || heldRef.current.size) { since = Date.now(); return; }
            if (end || (news && Date.now() - since < autoDismissMs('done'))) return;
            setParting(true);
            end = window.setTimeout(() => setStood(null), motionReduced() ? 0 : EXIT_MS);
        };
        const timer = window.setInterval(look, 500);
        // Not at once: the keyboard may be on its way from a row that went to the one now there.
        const first = window.setTimeout(look);
        return () => { window.clearInterval(timer); window.clearTimeout(first); window.clearTimeout(end); setParting(false); };
    }, [allWell, heldOpen, silent, news]);

    // Which rows are on their way out, so they keep their place for the length
    // of the exit. The id leaves the set at the same moment the task leaves the
    // list, so a dismiss the server refuses (a "cancelled" task that is still
    // settling) comes back drawn normally rather than invisible.
    const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
    // What the countdown must leave alone: rows under the keyboard, and all of
    // them while the pointer is on the bar (a row that goes moves the next one
    // under it). Refs: nothing on screen changes when a hold starts.
    const heldRef = useRef<Set<string>>(new Set());
    const pointerRef = useRef(false);
    // The keyboard is on the row that stands for all of them.
    const summaryRef = useRef(false);
    const busyRef = useRef<string[]>([]);
    busyRef.current = [reading?.id, asking].filter((id): id is string => !!id);
    // Every id whose dismissal has been asked for. The sweep below runs every
    // second, so without this one refused dismissal would be re-sent every
    // second for as long as the row sat there.
    const askedRef = useRef<Set<string>>(new Set());

    // Start the exit. The row stops being a control on THIS frame, and the
    // store is told once the animation is over. That is a fixed third of a
    // second spent on the bar's own animation, never a wait on an answer: a
    // dropped SSE socket can make the server's confirmation a minute away.
    const beginExit = useCallback((id: string) => {
        if (askedRef.current.has(id)) return;
        askedRef.current.add(id);
        heldRef.current.delete(id);
        setLeaving(prev => new Set(prev).add(id));
        window.setTimeout(() => {
            setLeaving(prev => {
                if (!prev.has(id)) return prev;
                const next = new Set(prev);
                next.delete(id);
                return next;
            });
            dismissAiTask(id);
        }, motionReduced() ? 0 : EXIT_MS);
    }, [dismissAiTask]);

    // The countdown lives HERE rather than inside each row, because a closed
    // bar draws one row for all of them: a finished task it does not draw would
    // otherwise sit in the list until the server's own (much longer) TTL.
    // Timed from `finishedAt`, the server's own stamp, so nothing on screen
    // restarts it. A settled task with no `finishedAt` is the client's
    // optimistic "cancelled", still settling; it waits for the real one.
    const anySettled = aiTasks.some(t => !isActive(t));
    useEffect(() => {
        if (!anySettled) return;
        const sweep = () => {
            if (pointerRef.current || summaryRef.current) return;
            const now = Date.now();
            for (const task of useStore.getState().aiTasks) {
                if (isActive(task) || !task.finishedAt) continue;
                // One the last run of the app left unfinished waits for its ✕:
                // its `finishedAt` is when the app stopped, so the countdown
                // would take it away the second the bar is first seen.
                if (task.failure?.interrupted) continue;
                // So does a course that was not finished: no pop-up says it.
                if (task.status === 'error' && task.kind === 'create_project') continue;
                if (heldRef.current.has(task.id) || busyRef.current.includes(task.id) || askedRef.current.has(task.id)) continue;
                const since = Date.parse(task.finishedAt);
                if (Number.isFinite(since) && now - since >= autoDismissMs(task.status)) beginExit(task.id);
            }
        };
        const timer = window.setInterval(sweep, 1000);
        return () => window.clearInterval(timer);
    }, [anySettled, beginExit]);

    // The bar is no live region (its progress redraws would be read out), so a
    // task that lands is said once, through the page's one announcer: on the
    // step from running or queued to done or failed, in the row's own words.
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

    // Forget ids the list no longer carries, so no set grows with the session
    // (and a task id that somehow returns is treated as new).
    useEffect(() => {
        const live = new Set(aiTasks.map(t => t.id));
        for (const id of askedRef.current) if (!live.has(id)) askedRef.current.delete(id);
        for (const id of heldRef.current) if (!live.has(id)) heldRef.current.delete(id);
        for (const id of seenRef.current.keys()) if (!live.has(id)) seenRef.current.delete(id);
        if (live.size <= 1) setExpanded(false);
        setReading(r => (r && !live.has(r.id) ? null : r));
    }, [aiTasks]);

    // Stopping throws the job away, and the ✕ is a small target, so it asks;
    // the safe answer has the focus. A task that ends, or leaves the list,
    // while the question is open closes the question: nothing is left to stop.
    useEffect(() => {
        if (!asking) return;
        const now = aiTasks.find(t => t.id === asking);
        if (!now || !isActive(now)) hideConfirm(false);
    }, [asking, aiTasks, hideConfirm]);
    const stop = async (task: AITaskSummary) => {
        setAsking(task.id);
        const ok = await showConfirm({
            title: tr("Stop this task?"),
            message: tr("{{label}} stops and will not finish. You can start it again later.", { label: taskTitle(task, tr) }),
            confirmLabel: tr("Stop"),
            cancelLabel: tr("Keep going"),
            variant: 'warning',
        });
        setAsking(was => (was === task.id ? null : was));
        const now = useStore.getState().aiTasks.find(x => x.id === task.id);
        if (ok && now && isActive(now)) cancelAiTask(task.id);
    };

    // A row of the page on a phone, a floating card elsewhere. The CLOSED card's
    // height is published as `--task-dock-h`, for what must keep clear of
    // something floating over it (an open list is there for a look, and moving
    // the page for it put the map's zoom buttons over its switch); the phone's row covers nothing, so there it
    // is 0px and the row's own height is `--phone-task-h`, for what stands on
    // the bottom bars. Measured, not guessed; 0px whenever the bar is not up.
    // Typing on a phone leaves no room for it, as for the places under it: the
    // component stays, so countdowns and announcements go on.
    const shown = aiTasks.length > 0 && !(phone && typing) && !silent;
    // No bar, so no pointer on it: the element it was on never said it left.
    useEffect(() => { if (!shown) pointerRef.current = false; }, [shown]);
    useEffect(() => {
        const root = document.documentElement;
        const el = barRef.current;
        const clear = () => {
            root.style.setProperty('--task-dock-h', '0px');
            root.style.setProperty('--phone-task-h', '0px');
        };
        if (!shown || !el) { clear(); return; }
        const publish = () => {
            const list = el.querySelector<HTMLElement>('[data-task-list]')?.offsetHeight ?? 0;
            root.style.setProperty(phone ? '--phone-task-h' : '--task-dock-h', `${el.offsetHeight - (phone ? 0 : list)}px`);
        };
        clear();
        publish();
        const ro = new ResizeObserver(publish);
        ro.observe(el);
        return () => { ro.disconnect(); clear(); };
    }, [shown, phone]);

    // The open list closes on Escape, on the phone's Back, and on a phone (where
    // it lies over the page) on a press outside it.
    const listOpen = expanded && shown;
    useBackClose(listOpen && phone, () => setExpanded(false));
    useEffect(() => {
        if (!listOpen || !phone || covered) return;
        const onDown = (e: Event) => {
            if (!barRef.current?.contains(e.target as Node)) setExpanded(false);
        };
        document.addEventListener('pointerdown', onDown, true);
        return () => document.removeEventListener('pointerdown', onDown, true);
    }, [listOpen, phone, covered]);

    // Heard on the bar itself, so Escape anywhere else keeps its own meaning.
    useEffect(() => {
        const bar = barRef.current;
        if (!listOpen || covered || !bar) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            setExpanded(false);
            bar.querySelector<HTMLElement>('[data-task-summary]')?.focus();
        };
        bar.addEventListener('keydown', onKey);
        return () => bar.removeEventListener('keydown', onKey);
    }, [listOpen, covered]);

    // A row and the summary take each other's place as tasks come and go. The
    // keyboard that was on the one taken away goes on from the one now there,
    // not from the top of the page.
    // The same for a record or a question opened from a row that is gone by the
    // time it closes: the dialog has nothing to give the keyboard back to.
    const focusInRef = useRef(false);
    // …and from the words that go to the lesson to the words that do, where the other has them.
    const onStudyRef = useRef(false);
    const lentRef = useRef(false);
    useEffect(() => {
        if (covered) { lentRef.current = true; return; }
        const lost = !document.activeElement || document.activeElement === document.body;
        if (lentRef.current && lost) focusInRef.current = true;
        lentRef.current = false;
        if (!focusInRef.current || !lost) return;
        const next = (onStudyRef.current ? barRef.current?.querySelector<HTMLElement>('[data-task-study]') : null)
            ?? barRef.current?.querySelector<HTMLElement>('[data-task-summary], [data-task-open]');
        if (next) next.focus();
        else focusInRef.current = false;
    });

    // The bar's words were drawn a moment ago: the course can have gone since, or its lesson be
    // written again. So the press asks what Start Studying is offered on (`useFirstLesson`), and
    // opens the list where the answer is no. One that does not come goes by what the bar says.
    // Another press on the bar meanwhile is what the reader wants instead.
    const studyAsked = useRef<object | null>(null);
    const study = async (id: number) => {
        if (studyAsked.current) return;
        const asked = studyAsked.current = {};
        const from = window.location.href;
        const there = await Promise.race([
            api.getFirstLesson(id).then(r => r.written, () => false),
            new Promise<boolean>(done => { window.setTimeout(done, STUDY_ANSWER_MS, true); }),
        ]);
        if (studyAsked.current !== asked) return;
        studyAsked.current = null;
        // The reader has gone somewhere else meanwhile.
        if (window.location.href !== from) return;
        const now = useStore.getState();
        const left = now.aiTasks.filter(t => !saidElsewhere(t, now.assistantOpen));
        if (there) studyProject(id);
        else if (left.length > 1) setExpanded(true);
        else if (left.length) setReading({ id: left[0].id, what: 'record' });
    };
    const studyId = ready?.say === 'study' && !studyHere ? ready.projectId : null;
    const onStudy = studyId != null ? () => void study(studyId) : null;

    const readTask = reading && aiTasks.find(t => t.id === reading.id);
    const goTo = (task: AITaskSummary) => {
        if (!openAiTask(task)) return;
        setReading(null);
        setExpanded(false);
    };
    const retryOf = (task: AITaskSummary) => {
        const again = retryForTask(task);
        return again && (() => { setReading(null); setExpanded(false); withModel(again); });
    };
    // Portalled to the body by their own files, so the card's transform (which
    // would be the containing block of anything `fixed` inside it) never
    // reaches them. See tools/dock-harness/run.mjs.
    const dialogs = readTask && (reading.what === 'failure' && readTask.failure
        ? <TaskFailure failure={readTask.failure} onClose={() => setReading(null)} onOpenOrigin={() => goTo(readTask)} onRetry={retryOf(readTask)} />
        : <TaskDetailModal task={readTask} onClose={() => setReading(null)} onOpen={() => goTo(readTask)} onDismiss={beginExit} />);

    if (!shown) return <>{dialogs}</>;

    const tasks = sortTasks(aiTasks);
    const allLeaving = parting || tasks.every(t => leaving.has(t.id));
    const row = (task: AITaskSummary, first: boolean, only = false) => (
        <RowExit key={task.id} leaving={leaving.has(task.id) || (only && parting)}>
            <TaskRow
                task={task}
                phone={phone}
                first={first}
                ready={only ? ready : null}
                onStudy={only ? onStudy : null}
                // A row that says "You can study now" has its own way on: that one is not where this job's result is.
                canOpen={!(only && ready) && task.status === 'done' && !!taskPlace(task) && !isHere(taskPlace(task))}
                onDetails={() => setReading({ id: task.id, what: task.status === 'error' && task.failure ? 'failure' : 'record' })}
                onOpen={() => goTo(task)}
                onStop={() => void stop(task)}
                onDismiss={() => beginExit(task.id)}
                onHold={held => { if (held) heldRef.current.add(task.id); else heldRef.current.delete(task.id); }}
            />
        </RowExit>
    );
    const list = expanded && tasks.length > 1 && (
        <div
            data-task-list=""
            className={phone
                ? 'absolute inset-x-0 bottom-full -z-10 max-h-[50vh] overflow-y-auto overscroll-contain rounded-t-2xl border-t border-popover bg-surface'
                : 'max-h-[50vh] overflow-y-auto overscroll-contain'}
        >
            {tasks.map((task, i) => row(task, i === 0))}
        </div>
    );
    const foot = tasks.length > 1 || folded
        ? <RowExit leaving={parting}>
            <SummaryRow lead={leadOf(tasks)} running={runningOf(tasks)} ready={ready} here={speaksHere} onHold={held => { summaryRef.current = held; }} count={tasks.length} phone={phone} expanded={expanded} onStudy={onStudy}
                onToggle={() => (tasks.length > 1 ? setExpanded(v => !v) : setReading({ id: tasks[0].id, what: 'record' }))} />
        </RowExit>
        : row(tasks[0], !phone, true);

    return (
        <>
            <div
                ref={barRef}
                data-task-bar={phone ? 'row' : 'card'}
                // A labelled group, not a live region: the rows redraw their
                // progress every few seconds, and inside role="status" a screen
                // reader read each redraw out over whatever it was reading.
                // A task landing is announced once instead (the effect above).
                role="group"
                aria-label={tr("Background AI tasks")}
                // The full-screen map covers the phone's row, and what it
                // covers must not take a Tab press. The card, and an open
                // list, stand over the map.
                inert={(mapFullscreen && phone && !expanded) || (rising && !phone)}
                onFocusCapture={e => { focusInRef.current = true; onStudyRef.current = e.target.hasAttribute('data-task-study'); }}
                onBlurCapture={() => { focusInRef.current = false; }}
                onClickCapture={e => { if (!(e.target as Element).closest('[data-task-study]')) studyAsked.current = null; }}
                onPointerEnter={e => { if (e.pointerType === 'mouse') pointerRef.current = true; }}
                onPointerLeave={() => { pointerRef.current = false; }}
                className={phone
                    // In the page flow above the places. Its open list lies over the page, a topic too.
                    ? cx('relative shrink-0 bg-surface safe-px-0', expanded && 'z-[42]')
                    : cx('fixed z-40 max-w-[calc(100vw-1.5rem-var(--assistant-w,0px)-var(--safe-left)-var(--safe-right))]', !inCorner && 'left-1/2', !folded && 'w-[22rem]')}
                // Centred on the *app column*, not the viewport: `--assistant-w`
                // is the width of the docked assistant (0 when closed), and a
                // fixed element has no other way to learn that the page it
                // belongs to no longer fills the screen. The panel docks at the
                // line's end, the left in right to left, so the column's centre
                // moves the other way there (`--inline-sign`, index.css). Over a map
                // it is the map's own middle (`--task-dock-x`, MapOverlay).
                style={phone ? undefined : {
                    ...(inCorner
                        ? { insetInlineEnd: 'calc(0.75rem + var(--assistant-w, 0px) + max(var(--safe-left), var(--safe-right)))' }
                        : { transform: 'translateX(calc(-50% + var(--task-dock-x, var(--assistant-w, 0px) / -2 * var(--inline-sign, 1))))' }),
                    bottom: 'calc(0.75rem + var(--safe-bottom))',
                    // The last row takes the card with it, not an empty frame. And a
                    // course just asked for is shown by its own screen: the card
                    // would come up under the form for the blink before that covers it.
                    opacity: allLeaving || rising ? 0 : 1,
                    transition: motionReduced() ? 'none' : `opacity ${EXIT_COLLAPSE_MS}ms ease`,
                }}
            >
                {/* The list is drawn over its button and comes after it in the
                    page, so Tab goes from the button into what it opened. */}
                {phone
                    // The page under the open list is dimmed, as under any
                    // sheet: undimmed, the list's edge cut a field in half and
                    // nothing said it lay over it. The press that closes it
                    // lands here, never on the page's own controls.
                    ? <>{foot}{list}{list && <div data-task-scrim="" onClick={() => setExpanded(false)} className="absolute inset-x-0 bottom-full -z-20 h-screen bg-scrim" aria-hidden="true" />}</>
                    // Opaque: this floats over lesson prose. Clipped, so the
                    // rows and their progress lines take the card's corners.
                    : <div className="flex max-w-[22rem] flex-col-reverse overflow-hidden rounded-xl border border-popover bg-surface shadow-lg">{foot}{list}</div>}
            </div>
            {dialogs}
        </>
    );
}
