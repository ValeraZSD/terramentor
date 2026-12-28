/**
 * What one creation run has written and done, to be read: the Outline as it is
 * written, or the Activity log (each stage with its time, the model's planning
 * notes, then every step). Opened over the islands by the Outline button.
 *
 * One switch, one scroll region: the four boxes this replaced (outline, log,
 * notes, each with its own scroll inside a dialog that scrolled too) showed the
 * outline three rows tall; a third tab for the stages alone was one more place
 * to look for what the log already told. The head (`RunStatus`) never scrolls.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../../store';
import Modal from '../Modal';
import { Button } from '../ui/Button';
import ScrollShade from '../ui/ScrollShade';
import SegmentedControl from '../ui/SegmentedControl';
import { Explain } from '../ui/Disclosure';
import { RunStatus, RunSteps } from './CreationProgress';
import { ACTIVE_ROW_ATTR, ActivityLog, LiveStructureTree, RUN_BODY_ATTR, stripMarkdown } from './CreationRunParts';
import LeftOutParts, { leftOutOf } from './LeftOutParts';
import { containsKey, openingLeaf } from './liveTree';
import { COURSE_DIALOG_SIZE, type CreationRun, isRunLive } from './creationRuns';

type View = 'outline' | 'log';

/** Keys that move a scroller: pressed inside it, the reader is reading. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

export default function RunDetails({ run, at = null, onClose }: { run: CreationRun; /** Opens at this phase and stays there; otherwise it follows the topic in hand. */ at?: number | null; onClose: () => void }) {
    const { t } = useTranslation();
    const live = isRunLive(run);
    // The topic in hand — or, once a run has failed or been stopped, the one it
    // stopped on (marked error or cancelled in the tree; the outline draws it
    // as stopped, not busy). The outline opens there: a failure opened at the
    // top of the course showed every topic ticked and the stopped one out of sight.
    const activeNodeKey = useMemo(() => {
        // `settle` has already turned the node it stopped on into error or
        // cancelled, so the search for the active one finds nothing once the run is over.
        return openingLeaf(run.tree, live)?.key ?? null;
    }, [run.tree, live]);

    // Which view: the run's own choice until the reader picks one — the log
    // while there is no outline yet (the model is planning, and its notes are
    // what there is to read), the Outline once there is one.
    const [picked, setPicked] = useState<View | null>(null);
    const hasOutline = (run.tree.length) > 0;
    const view: View = picked ?? (hasOutline ? 'outline' : 'log');

    // The outline follows the topic being written until the reader scrolls it.
    // Opened from an island, it stands at that phase instead, unless the topic
    // in hand is in it.
    const [from] = useState(() => {
        const phase = at === null ? undefined : run.tree[at];
        return phase?.depth === 0 && !(activeNodeKey && containsKey(phase, activeNodeKey)) ? phase.key : null;
    });
    const [follow, setFollow] = useState(from === null);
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
    const growth = view === 'log' ? `${run.log.length}:${run.thinking.length}` : undefined;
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
    useLayoutEffect(measureActive, [activeNodeKey, run.tree, view]);


    const summary = stripMarkdown(run.summary);
    const stored = useStore(s => s.projects.find(p => p.id === run.projectId)?.left_out);

    // Both, always, in one order: the Outline with nothing in it yet is
    // disabled, never left out — arriving in front of the log it moved the
    // log out from under the pointer.
    const views = [
        { value: 'outline' as const, label: t("Outline"), disabled: !hasOutline },
        { value: 'log' as const, label: t("Activity log") },
    ];
    const showJump = view === 'outline' && live && !follow && !!activeNodeKey && away != null;

    return (
        <Modal isOpen onClose={onClose} title={run.name} {...COURSE_DIALOG_SIZE} fill>
            <div className="shrink-0 space-y-3 border-b border-line px-6 pb-3 pt-4">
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
                {view === 'outline' && (
                    <div className="space-y-4">
                        {summary && <p className="text-body text-secondary">{summary}</p>}
                        <LiveStructureTree tree={run.tree} activeNodeKey={activeNodeKey} follow={follow} from={from} live={live} />
                        <LeftOutParts titles={run.leftOut ?? leftOutOf(stored)} className="border-t border-line pt-3" />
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
                            <Explain key={hasOutline ? 'outlined' : 'planning'} summary={t("Planning notes")} defaultOpen={!hasOutline}>
                                <p className="whitespace-pre-wrap leading-relaxed">{run.thinking.trim()}</p>
                            </Explain>
                        )}
                        {summary && !hasOutline && (
                            <section>
                                <h3 className="mb-1.5 text-help font-medium text-muted">{t("Course summary")}</h3>
                                <p className="text-body text-normal">{summary}</p>
                            </section>
                        )}
                        {run.log.length > 0 && (
                            <div className="border-t border-line pt-4">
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
                            className="pointer-events-auto bg-surface shadow-md"
                            icon={away === 'up' ? <ArrowUp className="h-4 w-4" /> : <ArrowDown className="h-4 w-4" />}
                            onClick={() => setFollow(true)}
                        >
                            {t("Current topic")}
                        </Button>
                    </div>
                )}
            </ScrollShade>
        </Modal>
    );
}
