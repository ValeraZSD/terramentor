/**
 * Where one AI project creation is, in words, and how long it has left.
 *
 * Two pieces, drawn in two places in the Outline of a run:
 *
 *  - `RunStatus`, its fixed head: what it is doing (the current
 *    stage, by name), the count and the time left, and ONE bar. It never
 *    scrolls, so the answer to "how far is it, how long is left" is on screen
 *    whatever the reader is looking at underneath.
 *  - `RunSteps`, the top of the Activity log: every stage as a labelled row with its own
 *    duration. Five icon-only circles of equal width would mislead — the first
 *    three stages take seconds between them and the fourth takes everything
 *    else (minutes to an hour) — so a stage's WEIGHT is its time, stated beside
 *    it, never an equal share of a bar.
 *
 * Time left follows the run's own measurement (server/creationEta.js) under the
 * rules of server/timeLeft.js: it runs down between frames and never rises
 * without the reason beside it. Until the run has measured enough, it says it
 * is estimating — never a made-up number, never a prediction before the start.
 */
import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Circle, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { durationParts } from '../../utils/taskPlace';
import type { CreationTrack } from '../../api';
import { lateAt, leftAt, LOW_MS, noteAt } from '../../../server/timeLeft.js';
import { plainCause } from '../../utils/failureCause';
import { storedError } from '../../utils/serverText';
import { topicsWritten } from './liveTree';
import ProgressBar from '../ui/ProgressBar';
import { type CreationRun, isRunLive } from './creationRuns';
import { shapeLine as sizeLine } from './creationLog';

type StageKey = NonNullable<CreationTrack['stage']>;
const ORDER: StageKey[] = ['queued', 'think', 'prepare', 'outline', 'build', 'done'];

/** Ticks once a second while `on`, so clocks and countdowns move between frames. */
function useNow(on: boolean): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!on) return;
        const id = window.setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(id);
    }, [on]);
    return on ? now : Date.now();
}

/** Everything both pieces read off one run, on one clock. */
export function useRunProgress(run: CreationRun) {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    const live = isRunLive(run);
    const now = useNow(live);
    const track = run.track;

    const span = (ms: number) => {
        const d = durationParts(ms);
        return t(d.key, d.params);
    };

    // A topic that is saved and still waits for its links counts as written, as in the outline.
    const written = Math.max(track?.topicsDone ?? 0, topicsWritten(run.tree));
    const queued = run.queuePosition != null || !!track?.stageTimes?.queued;
    // A short course (server/courseShape.js) is written in one call: no
    // project to set up first and no phases to plan.
    const short = run.shape === 'short';
    const stages = ORDER.filter(s => (s !== 'queued' || queued) && !(short && (s === 'prepare' || s === 'outline')));
    const current: StageKey = run.status === 'complete' ? 'done'
        : run.queuePosition != null ? 'queued'
            : (track?.stage ?? 'think');
    const failed = run.status === 'error' || run.status === 'cancelled';

    const label = (s: StageKey, done: boolean): string => {
        switch (s) {
            case 'queued': return done ? t("Waited its turn") : t("Waiting its turn");
            case 'think': return run.phase === 'sizing' ? t("Choosing the course size") : t("Understanding the request");
            case 'prepare': return t("Setting up the course");
            case 'outline':
                return done && track?.phases
                    ? t("{{n}} phases planned", { count: track.phases, n: fmt(track.phases) })
                    : t("Planning the phases");
            case 'build': return short ? t("Writing the topics")
                : track?.linksOn === false ? t("Writing sections and topics") : t("Writing topics and finding links");
            case 'done': return t("Ready to study");
        }
    };

    /**
     * "Finding links for topic 3": links are looked for one topic at a time.
     * Null while sections and topics are written, many in one call.
     */
    const topicInHand = (): string | null => {
        if (!track || track.linksOn === false) return null;
        // `topicsDone` counts the topic once its links are saved, so the frame
        // that says so still names that topic, not the one after it.
        const n = run.phase === 'finding_resources' ? track.topicsDone + 1
            : run.phase === 'resources_saved' ? track.topicsDone : 0;
        return n > 0 ? t("Finding links for topic {{n}}", { n: fmt(n) }) : null;
    };

    /** How far the run is: topics written out of how many, or the phase until that can be said. */
    const buildCount = (): string | null => {
        if (!track) return null;
        const about = track.topicsAbout;
        if (about) {
            const count = { n: fmt(written), total: fmt(Math.max(about.n, written)) };
            return about.exact ? t("Topics: {{n}} of {{total}}", count) : t("Topics: {{n}} of about {{total}}", count);
        }
        return track.phases && track.phaseIndex != null
            ? t("Phase {{n}} of {{total}}", { n: fmt(track.phaseIndex + 1), total: fmt(track.phases) }) : null;
    };

    const activeMs = track ? track.activeMs + (live && current !== 'queued' ? Math.max(0, now - run.trackAt) : 0) : 0;
    const took = activeMs > 0 && !track?.carriedOn ? t("Took {{time}}", { time: span(activeMs) }) : null;
    // Server clock → now: for a stage still running, and for the time left.
    const serverNow = track ? track.at + Math.max(0, now - run.trackAt) : now;
    const timed = live && current !== 'queued' ? track?.left ?? null : null;
    const eta = leftAt(timed, serverNow);
    const timeLeft = eta == null ? null
        : lateAt(timed, serverNow) ? t("Nearly done")
            : eta <= LOW_MS ? t("Under a minute left")
                : t("~{{duration}} left", { duration: span(Math.max(60_000, eta)) });
    // Why the time went up, for the few seconds after it did.
    const note = noteAt(timed, serverNow);
    const why = note === 'slower' ? t("The AI is slower now") : note === 'longer' ? t("More topics than planned") : null;

    // What the run made of the input, said once it has judged it.
    const shapeLine = sizeLine(run.shape, run.shapeBy, run.sizeChoice);

    return { t, fmt, live, track, span, stages, current, failed, label, topicInHand, written, buildCount, took, timeLeft, why, serverNow, short, shapeLine };
}

/**
 * The Outline's fixed head: what, how far, how long, one bar — nothing more.
 * The topic in hand is the highlighted row of the Outline and the running line
 * of the Activity log, so it is not said a third time here, and how long the
 * run has gone on is in the log's steps: on a phone each extra line here was
 * a line less of the list.
 */
export function RunStatus({ run }: { run: CreationRun }) {
    const { t, fmt, track, current, label, topicInHand, written, buildCount, took, timeLeft, why, short, shapeLine } = useRunProgress(run);

    const building = isRunLive(run) && current === 'build' && !short;
    let headline: string;
    let right: string | null = null;
    let detail: string | null = null;
    let bar: number | null = null;
    // A failure in words, from the server's record of it only: an error made
    // here ("Failed to fetch" when the app's own server went away) would read
    // as the model's endpoint being down. The raw message stays beside it,
    // small, for anyone who has to report it.
    const cause = run.status === 'error' && run.failure ? plainCause(run.failure) : null;
    if (run.status === 'complete' && short) {
        headline = t("Short course ready");
        right = took;
        // What the write made, not the tree now: a reattached page rebuilds
        // the tree from the course, which the learner may have added to.
        const written = run.topicsWritten ?? run.tree.length;
        detail = written > 0 ? t("{{n}} topics written", { count: written, n: fmt(written) }) : null;
    } else if (run.status === 'complete') {
        headline = t("Course fully created!");
        right = took;
        if (written > 0) {
            detail = [
                t("{{n}} topics written", { count: written, n: fmt(written) }),
                ...(run.totalResources > 0 ? [t("{{count}} links found", { count: run.totalResources })] : []),
            ].join(' · ');
        }
    } else if (run.status === 'cancelled') {
        headline = t("Creation stopped");
        // How much of the course exists and that it is kept, in one sentence,
        // as after an error: "partial content saved" over "47 topics written"
        // read as a list, and "saved" alone left the reader counting ticks.
        detail = run.projectId == null ? null : written > 0
            ? t("{{n}} topics were written before it stopped, and all of them are saved.", { count: written, n: fmt(written) })
            : t("What was written before it stopped is saved.");
    } else if (run.status === 'error') {
        headline = run.failure?.noModel ? t("No AI model connected") : t("An error occurred");
    } else if (current === 'queued') {
        headline = t("Waiting for another course to be written");
        detail = run.queuePosition != null ? t("Place in line: {{n}}", { n: fmt(run.queuePosition) }) : null;
    } else {
        // The stage by name is the headline: "running for 3 min" said how long,
        // never what — and "what" is the first thing a reader wants.
        const linking = building ? topicInHand() : null;
        headline = linking ?? (building ? t("Writing sections and topics") : label(current, false));
        // A short course is one call: no estimate to wait for.
        right = timeLeft ?? (short ? null : t("Estimating time left…"));
        // The same line through both headlines, so nothing below it moves when
        // they change; the reason for more time stands in its place for a while.
        detail = why ?? (building ? buildCount() : shapeLine);
        bar = current === 'build' ? track?.share ?? null : null;
    }

    const headTone = run.status === 'complete' ? 'text-emerald-700 dark:text-emerald-300'
        : run.status === 'error' ? 'text-red-700 dark:text-red-300'
            : run.status === 'cancelled' ? 'text-amber-800 dark:text-amber-200'
                : 'text-slate-900 dark:text-white';
    const Icon = run.status === 'complete' ? CheckCircle2 : run.status === 'error' || run.status === 'cancelled' ? AlertCircle : Loader2;
    const iconTone = run.status === 'complete' ? 'text-emerald-500'
        : run.status === 'error' ? 'text-red-500'
            : run.status === 'cancelled' ? 'text-amber-500'
                : 'text-accent-fg animate-spin';

    return (
        <section aria-live="off">
            <div className="flex items-start gap-3">
                <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${iconTone}`} aria-hidden="true" />
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                        <p className={`text-base font-semibold ${headTone}`}>{headline}</p>
                        {right && !building && <p className="text-sm font-medium tabular-nums text-accent-fg">{right}</p>}
                    </div>
                    {/* While a course is written its headline changes length every
                        few seconds: the time stays off that row, or on a phone it
                        wraps under one headline and not the other. */}
                    {(detail || building) && (
                        <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 text-sm tabular-nums text-slate-600 dark:text-slate-300">
                            {detail && <p>{detail}</p>}
                            {building && right && <p className="font-medium text-accent-fg">{right}</p>}
                        </div>
                    )}
                    {/* No model: the headline says it and "Set up AI" is the way
                        on, so the sentence under it would only say it again. */}
                    {run.status === 'error' && run.error && !run.failure?.noModel && (cause ? (
                        <>
                            <p className="mt-1 text-sm text-slate-700 dark:text-slate-200">{t(cause.messageKey, cause.params)}</p>
                            {/* A final refusal's sentence IS the message: its English copy under it would say it twice. */}
                            {!run.failure?.final && <p className="mt-1 break-words text-xs text-slate-500 dark:text-slate-400">{storedError(run)}</p>}
                        </>
                    ) : (
                        <p className="mt-1 break-words text-sm text-red-700 dark:text-red-300">{storedError(run)}</p>
                    ))}
                    {run.status === 'error' && run.projectId != null && (
                        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{written > 0
                            // One sentence that says how much and that it is kept;
                            // two ("…is saved. 19 topics written.") read as a list.
                            ? t("{{n}} topics were written before it stopped, and all of them are saved.", { count: written, n: fmt(written) })
                            : t("What was written before it stopped is saved.")}</p>
                    )}
                </div>
            </div>
            {bar != null && (
                <ProgressBar value={Math.round(bar * 100)} minVisible={2} label={t("Topics written")} className="mt-3" />
            )}
        </section>
    );
}

/** The top of the Activity log: every stage, labelled, with its own duration. */
export function RunSteps({ run }: { run: CreationRun }) {
    const { t, live, track, span, stages, current, failed, label, serverNow } = useRunProgress(run);
    const currentIdx = stages.indexOf(current);

    return (
        <ol className="space-y-2.5" aria-label={t("Steps")}>
            {stages.map((s, i) => {
                const isDone = run.status === 'complete' || i < currentIdx;
                const isCurrent = i === currentIdx && run.status !== 'complete';
                const stopped = isCurrent && failed;
                const times = track?.stageTimes?.[s];
                // The finish line is a moment, not a stage with a duration.
                const took = isDone && s !== 'done' && times && times.end != null ? times.end - times.start : null;
                const running = isCurrent && live && times ? Math.max(0, serverNow - times.start) : null;
                return (
                    <li key={s} className="flex items-start gap-3" aria-current={isCurrent ? 'step' : undefined}>
                        <span className="mt-0.5 shrink-0" aria-hidden="true">
                            {stopped ? (
                                <AlertCircle className={`w-4 h-4 ${run.status === 'error' ? 'text-red-500' : 'text-amber-500'}`} />
                            ) : isDone ? (
                                <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                            ) : isCurrent ? (
                                <Loader2 className="w-4 h-4 text-accent-fg animate-spin" />
                            ) : (
                                <Circle className="w-4 h-4 text-slate-300 dark:text-slate-600" />
                            )}
                        </span>
                        <div className="flex min-w-0 flex-1 items-baseline justify-between gap-3">
                            <span className={`text-sm ${isCurrent ? 'font-medium text-slate-900 dark:text-white'
                                : isDone ? 'text-slate-700 dark:text-slate-300'
                                    : 'text-slate-500 dark:text-slate-400'}`}>
                                {label(s, isDone)}
                            </span>
                            {(took != null || running != null) && (
                                <span className="shrink-0 text-xs tabular-nums text-slate-500 dark:text-slate-400">
                                    {span(took ?? running ?? 0)}
                                </span>
                            )}
                        </div>
                    </li>
                );
            })}
        </ol>
    );
}
