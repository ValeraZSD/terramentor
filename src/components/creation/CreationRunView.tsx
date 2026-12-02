/**
 * The screen of ONE creation run. Opened from the task dock, the project card
 * or the header, over whatever page the reader is on — closing it never stops
 * the run (the dock keeps showing it), and a second run has a screen of its own.
 *
 * Three parts, and only one of them scrolls:
 *
 *  - the HEAD (`RunStatus`): what it is doing, how far, how long is left, one
 *    bar. Fixed, so the answer is on screen whatever is being read below it.
 *  - the BODY: one of two views — the Outline as it is written, or the
 *    Activity log (each stage with its time, the model's planning notes, then
 *    every step). One switch, one scroll region. The four boxes it replaced
 *    (outline, log, notes, each with its own `max-h` scroll, inside a dialog
 *    that scrolled too) showed the outline three rows tall in a dialog this
 *    size; a third tab for the stages alone was one more place to look for
 *    what the log already told.
 *  - the FOOT: Stop (which asks first) and Close while it runs, the way on
 *    once it has stopped. Once the topic the course's Study opens on has a
 *    written lesson, Start Studying takes Close's place, and stays as the way
 *    on when the run finishes (`runFoot`).
 *
 * The box is the New course form's own (`COURSE_DIALOG_SIZE`): Create swaps
 * what is inside it and nothing else.
 */
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { AlertCircle, ArrowDown, ArrowUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { Button } from '../ui/Button';
import ScrollShade from '../ui/ScrollShade';
import SegmentedControl from '../ui/SegmentedControl';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { useStore } from '../../store';
import { Explain } from '../ui/Disclosure';
import { cx } from '../ui/vocabulary';
import { PROBLEM_BOX, PROBLEM_REASON, PROBLEM_TONE } from './problemStyle';
import { RunStatus, RunSteps } from './CreationProgress';
import { ACTIVE_ROW_ATTR, ActivityLog, LiveStructureTree, RUN_BODY_ATTR, stripMarkdown } from './CreationRunParts';
import { openingLeaf } from './liveTree';
import { useFirstLessonWritten } from './useFirstLesson';
import { retryMayHelp } from '../../utils/failureCause';
import {
    COURSE_DIALOG_SIZE, canRetry, cancelCreationRun, closeCreationView, continueCreationRun,
    footOffersStudy, isRunLive, reopenFormFrom, retryCreationRun, runFoot, useCreationRuns, type NotAdded,
} from './creationRuns';

type View = 'outline' | 'log';

/**
 * The files and links the New course window refused, each with the reason its
 * row gave. That window is gone once Create is pressed, and with it the only
 * place that named them. Drawn as a problem (a tinted box under one red heading
 * with one mark; each reason in plain dark text), never as grey text mixed with the files that went in,
 * and always open: folded, it was read past. The heading counts it against all
 * the material (`documents` went in), so three refused of twenty reads as such.
 * It opens the scrolling body, in both views, so the head keeps its height on a
 * phone and the screen keeps one scroller.
 */
function NotAddedList({ items, added }: { items: NotAdded[] | undefined; added: number }) {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    if (!items?.length) return null;
    return (
        <section aria-labelledby="run-not-added" data-not-added className={cx('mb-4 rounded-xl border px-4 py-3', PROBLEM_BOX)}>
            <h3 id="run-not-added" className={cx('flex items-center gap-2 text-sm font-semibold', PROBLEM_TONE)}>
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                {t("Not added to the course: {{n}} of {{total}}", { n: fmt(items.length), total: fmt(items.length + added) })}
            </h3>
            {/* One warning mark, on the heading: a mark beside every item said
                the same thing again and again. The items line up under the
                heading's words. */}
            <ul className="mt-2 space-y-2 ps-6">
                {items.map(item => (
                    <li key={item.key} className="min-w-0 text-sm">
                        <span className="block break-words font-medium text-slate-800 dark:text-slate-100">{item.name}</span>
                        <span className={cx('block break-words', PROBLEM_REASON)}>{item.reason}</span>
                    </li>
                ))}
            </ul>
            {/* What happens now, before what to do later: a stranger read the red
                box as "something broke" until it said the rest went in. */}
            {/* No count of what went in: a file with no text goes in (kept in
                the Vault) though nothing is built from it. The Vault takes
                files, so a page saved as a file goes there too. */}
            <p className="mt-3 ps-6 text-sm text-slate-700 dark:text-slate-200">
                {[added > 0 ? t("Everything else is added to the course.") : '',
                    t("Files can be added later on the course's Vault tab.")].filter(Boolean).join(' ')}
            </p>
        </section>
    );
}

/** Below this the buttons stack: each then fills its row, not ragged widths. */
const ACTIONS_STACK_BELOW = 520;

/**
 * The foot's buttons, in a row while the foot is wide enough and stacked below
 * that, measured on the foot itself (never the window). Its own component so
 * the width is measured from the moment it mounts.
 */
function FootActions({ children }: { children: (stacked: boolean) => ReactNode }) {
    const ref = useRef<HTMLDivElement>(null);
    const width = useElementWidth(ref);
    const stacked = width > 0 && width < ACTIONS_STACK_BELOW;
    return (
        <div ref={ref} className="flex w-full flex-wrap items-center justify-end gap-x-4 gap-y-2">
            {children(stacked)}
        </div>
    );
}

/** Keys that move a scroller: pressed inside it, the reader is reading. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

export default function CreationRunView() {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const openProject = useStore(s => s.openProject);
    const studyProject = useStore(s => s.studyProject);
    const showConfirm = useStore(s => s.showConfirm);
    const viewing = useCreationRuns(s => s.viewing);
    const run = useCreationRuns(s => (s.viewing ? s.runs[s.viewing] : undefined));

    const live = isRunLive(run);
    // Asked only where a foot can offer Study: a course, live or finished.
    const firstLesson = useFirstLessonWritten(run?.projectId ?? null, footOffersStudy(run));
    // The topic in hand — or, once a run has failed or been stopped, the one it
    // stopped on (marked error or cancelled in the tree; the outline draws it
    // as stopped, not busy). The outline opens there: a failure opened at the
    // top of the course showed every topic ticked and the stopped one out of sight.
    const activeNodeKey = useMemo(() => {
        if (!run) return null;
        // `settle` has already turned the node it stopped on into error or
        // cancelled, so the search for the active one finds nothing once the run is over.
        return openingLeaf(run.tree, live)?.key ?? null;
    }, [run?.tree, live]);

    // Which view: the run's own choice until the reader picks one — the log
    // while there is no outline yet (the model is planning, and its notes are
    // what there is to read), the Outline once there is one.
    const [picked, setPicked] = useState<View | null>(null);
    useEffect(() => { setPicked(null); }, [viewing]);
    const hasOutline = (run?.tree.length ?? 0) > 0;
    const view: View = picked ?? (hasOutline ? 'outline' : 'log');

    // The outline follows the topic being written until the reader scrolls it.
    const [follow, setFollow] = useState(true);
    useEffect(() => { setFollow(true); }, [viewing]);
    // Only reading the OUTLINE stops it: scrolling the log, then switching back,
    // found the outline at its top and no longer following.
    const stopFollowing = () => { if (follow && view === 'outline') setFollow(false); };
    // Where that topic is while the reader is elsewhere: above the body, below
    // it, or in view (null) — the way back is offered only when it is out of
    // sight, and points at it.
    const [away, setAway] = useState<'up' | 'down' | null>(null);

    // One body, two views: a switch starts the outline at its top and the
    // log at its bottom, where its newest line is — except while the model is
    // still planning: then the stage it is on and its notes are what there is
    // to read, and the log's end left both above the fold.
    const body = () => document.querySelector<HTMLElement>(`[${RUN_BODY_ATTR}]`);
    const atEnd = useRef(false);
    useLayoutEffect(() => {
        const el = body();
        if (!el) return;
        const toEnd = view === 'log' && hasOutline;
        el.scrollTop = toEnd ? el.scrollHeight : 0;
        // A view that fits is at its end too, so notes that outgrow it are followed.
        atEnd.current = toEnd || el.scrollHeight - el.clientHeight <= 24;
    }, [view]);
    // The log grows at the bottom, and the notes above it push it down: a
    // body already at its end stays there, one scrolled up to read stays put.
    const growth = view === 'log' ? `${run?.log.length}:${run?.thinking.length}` : undefined;
    useLayoutEffect(() => {
        const el = body();
        if (el && growth !== undefined && atEnd.current) el.scrollTop = el.scrollHeight;
    }, [growth]);

    // Runs on every stream frame, so it sets state only when the answer moved:
    // a setState per frame inside the frame's commit is React error #185
    // (tools/frame-render-gates.mjs).
    const awayShown = useRef(away);
    const showAway = (next: typeof away) => {
        if (awayShown.current === next) return;
        awayShown.current = next;
        setAway(next);
    };
    const measureActive = () => {
        const el = body();
        const row = el?.querySelector<HTMLElement>(`[${ACTIVE_ROW_ATTR}]`);
        if (!el || !row) { showAway(null); return; }
        const b = el.getBoundingClientRect();
        const r = row.getBoundingClientRect();
        showAway(r.bottom <= b.top + 8 ? 'up' : r.top >= b.bottom - 8 ? 'down' : null);
    };
    // The topic moves on (or the outline grows) while the reader holds still.
    useLayoutEffect(measureActive, [activeNodeKey, run?.tree, view]);

    if (!run) return null;

    const goToProject = (id: number) => {
        closeCreationView();
        openProject(id);
    };
    // Closing never stops a live run: the course is studied while it is written.
    const startStudying = (id: number) => {
        closeCreationView();
        studyProject(id);
    };
    const retry = canRetry(run);
    const retryFirst = retryMayHelp(run.failure);
    const setUpAI = () => { closeCreationView(); navigate('/settings#ai'); };
    // What the foot holds; the head's ✕ reads the same value. A foot of Close
    // (live: "Close — creation carries on") is the one way out, so the head
    // draws no ✕ beside it.
    const foot = runFoot(run, firstLesson);
    const footCloses = foot === 'live' || foot === 'close';
    const summary = stripMarkdown(run.summary);

    // Both, always, in one order: the Outline with nothing in it yet is
    // disabled, never left out — arriving in front of the log it moved the
    // log out from under the pointer.
    const views = [
        { value: 'outline' as const, label: t("Outline"), disabled: !hasOutline },
        { value: 'log' as const, label: t("Activity log") },
    ];
    const showJump = view === 'outline' && live && !follow && !!activeNodeKey && away != null;

    const stop = async () => {
        const ok = await showConfirm({
            title: t("Stop creating this course?"),
            message: t("What is written so far stays as a course you can open. The rest is not written."),
            // Short: the title says what stops, and two words each wrapped in
            // a dialog this narrow.
            confirmLabel: t("Stop"),
            cancelLabel: t("Continue"),
            variant: 'warning',
        });
        if (ok) cancelCreationRun(run.key);
    };

    return (
        <Modal isOpen={!!viewing} onClose={closeCreationView} closeButton={!footCloses} title={run.name} {...COURSE_DIALOG_SIZE} fill>
            <div className="shrink-0 space-y-3 border-b border-slate-200 px-6 pb-3 pt-4 dark:border-slate-700">
                <RunStatus run={run} />
                <SegmentedControl<View> label={t("Show")} size="sm" block="narrow" value={view} options={views} onChange={setPicked} />
            </div>

            <ScrollShade
                frameClassName="flex min-h-0 flex-1 flex-col"
                className="list-scroll min-h-0 flex-1 px-6 py-4"
                {...{ [RUN_BODY_ATTR]: '' }}
                onWheel={stopFollowing}
                onTouchMove={stopFollowing}
                onKeyDown={e => { if (SCROLL_KEYS.has(e.key)) stopFollowing(); }}
                // A press on the scroller itself (not on a row) is its scrollbar.
                onPointerDown={e => { if (e.target === e.currentTarget) stopFollowing(); }}
                // Capture, not onScroll: that one is ScrollShade's own shading.
                onScrollCapture={e => {
                    const el = e.currentTarget;
                    atEnd.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
                    if (view === 'outline') measureActive();
                }}
                tabIndex={0}
                role="region"
                aria-label={views.find(v => v.value === view)?.label}
            >
                <NotAddedList items={run.input.notAdded} added={run.input.documents.length} />
                {view === 'outline' && (
                    <div className="space-y-4">
                        {summary && <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">{summary}</p>}
                        <LiveStructureTree tree={run.tree} activeNodeKey={activeNodeKey} follow={follow} live={live} />
                    </div>
                )}
                {view === 'log' && (
                    <div className="space-y-5">
                        <RunSteps run={run} />
                        {/* Open while the model is still planning — they are
                            what there is to read then; folded once there is an
                            outline, so the steps below are not a scroll away.
                            Keyed on that, since Explain reads defaultOpen once. */}
                        {run.thinking && (
                            <Explain key={hasOutline ? 'outlined' : 'planning'} summary={t("Model thinking")} defaultOpen={!hasOutline}>
                                <p className="whitespace-pre-wrap leading-relaxed">{run.thinking.trim()}</p>
                            </Explain>
                        )}
                        {summary && !hasOutline && (
                            <section>
                                <h3 className="mb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">{t("Project summary")}</h3>
                                <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-300">{summary}</p>
                            </section>
                        )}
                        {run.log.length > 0 && (
                            <div className="border-t border-slate-200 pt-4 dark:border-slate-700">
                                <ActivityLog entries={run.log} />
                            </div>
                        )}
                    </div>
                )}
                {/* Floats on the list's bottom edge, so offering it moves
                    nothing (a row of its own pushed the list down mid-read)
                    and it covers only the row already fading out there. */}
                {showJump && (
                    <div className="pointer-events-none sticky -bottom-4 z-10 -mb-4 flex justify-center pb-1.5 pt-3">
                        <Button
                            size="sm"
                            variant="neutral"
                            // Opaque: the outline variant is see-through, and the row under it read through the label.
                            className="pointer-events-auto bg-white shadow-md dark:bg-slate-800"
                            icon={away === 'up' ? <ArrowUp className="h-4 w-4" /> : <ArrowDown className="h-4 w-4" />}
                            onClick={() => setFollow(true)}
                        >
                            {t("Current topic")}
                        </Button>
                    </div>
                )}
            </ScrollShade>

            <div className="flex shrink-0 border-t border-slate-200 px-6 py-3 dark:border-slate-700">
                <FootActions>
                    {stacked => foot === 'live' ? (
                        // Closing is the calm answer and says so on the button;
                        // stopping hours of work names what it stops, and asks.
                        <>
                            <Button variant="danger" block={stacked} onClick={stop}>{t("Stop creating")}</Button>
                            <Button variant="neutral" block={stacked} onClick={closeCreationView}>{t("Close — creation carries on")}</Button>
                        </>
                    ) : foot === 'live-study' ? (
                        // The first lesson is written: studying is the way on,
                        // and leaving for it stops nothing. The head's ✕ closes.
                        <>
                            <Button variant="danger" block={stacked} onClick={stop}>{t("Stop creating")}</Button>
                            <Button variant="primary" block={stacked} onClick={() => startStudying(run.projectId!)}>{t("Start Studying")}</Button>
                        </>
                    ) : foot === 'continue' ? (
                        // Stopped with a course half written: finishing it is
                        // the way on, and what is there can be opened as it is.
                        <>
                            <Button variant="neutral" block={stacked} onClick={() => goToProject(run.projectId!)}>{t("Open Partial Project")}</Button>
                            <Button variant="primary" block={stacked} onClick={() => continueCreationRun(run.key)}>{t("Continue creating")}</Button>
                        </>
                    ) : foot === 'finished' ? (
                        <Button variant="primary" block={stacked} onClick={() => goToProject(run.projectId!)}>{t("Go to Project")}</Button>
                    ) : foot === 'finished-study' ? (
                        // Start Studying keeps the place it had while the run went on.
                        <>
                            <Button variant="neutral" block={stacked} onClick={() => goToProject(run.projectId!)}>{t("Go to Project")}</Button>
                            <Button variant="primary" block={stacked} onClick={() => startStudying(run.projectId!)}>{t("Start Studying")}</Button>
                        </>
                    ) : foot === 'setup' ? (
                        // A run that stopped before it made a project: send it
                        // again, fix what stopped it, or go back to the form,
                        // still holding what was typed. Whichever the failure
                        // points at goes first (`retryMayHelp`).
                        <>
                            <Button variant="neutral" block={stacked} onClick={() => { reopenFormFrom(run.key); navigate('/projects', { state: { create: true } }); }}>
                                {t("Back")}
                            </Button>
                            {retry && retryFirst ? (
                                <>
                                    <Button variant="neutral" block={stacked} onClick={setUpAI}>{t("Set up AI")}</Button>
                                    <Button variant="primary" block={stacked} onClick={() => retryCreationRun(run.key)}>{t("Try again")}</Button>
                                </>
                            ) : (
                                <>
                                    {retry && <Button variant="neutral" block={stacked} onClick={() => retryCreationRun(run.key)}>{t("Try again")}</Button>}
                                    <Button variant="primary" block={stacked} onClick={setUpAI}>{t("Set up AI")}</Button>
                                </>
                            )}
                        </>
                    ) : (
                        <Button variant="neutral" block={stacked} onClick={closeCreationView}>{t("Close")}</Button>
                    )}
                </FootActions>
            </div>
        </Modal>
    );
}
