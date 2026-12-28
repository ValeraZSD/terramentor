import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { api } from '../api';
import { X, Compass, Check, ChevronRight, AlertTriangle, Info, Loader2 } from 'lucide-react';
import ActionLine from './ui/ActionLine';
import { Button, IconButton } from './ui/Button';
import { TextArea } from './ui/Field';
import ProgressBar from './ui/ProgressBar';
import { DIALOG_BODY, DIALOG_SHELL, DialogFooter, SHEET_OVERLAY, SHEET_PANEL } from './ui/Dialog';
import { PlacementProbe, PlacementQuestion, PlacementSummary } from '../types';
import MathText from './MathText';
import QuestionStem from './QuestionStem';
import ChoiceInput from './answer/ChoiceInput';
import { useStore } from '../store';
import { useTranslation } from 'react-i18next';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useTapGuard } from '../hooks/useTapGuard';
import { scrollIntoViewWithin } from '../utils/scrollWithin';
import { failureText } from '../utils/failureText';
import { isCancelledRefusal } from '../cancelledRefusal';
import { useStudyClock } from '../hooks/useStudyClock';
import ReportItem, { ReportLink, ReportScope, reportedLine } from './ui/ReportItem';
import { probeRef } from '../utils/itemReports';
import { useReportOn } from '../utils/itemReportStore';
import OwnLine from './ui/OwnLine';
import { explainRegion } from '../utils/lessonSelection';
import { useExplainHelp } from '../hooks/useExplainHelp';
import { useAnswerClock } from '../hooks/useAnswerClock';

interface Props {
    isOpen: boolean;
    onClose: () => void;
    projectId: number;
    projectName: string;
}

/**
 * Per placement (its probe id), the questions Explain was pressed on before
 * their answer, while the app is open: closed and opened again, the window
 * resumes at the first one unanswered (a skipped one too), and its answer
 * still comes after the help.
 */
const helpedPlacement = new Map<number, Set<number>>();

/**
 * "What do you already know?" — asked once, before the feed starts teaching.
 *
 * Three rules this screen exists to keep, all of them about not lying to the
 * learner about what a probe is:
 *
 *  1. **Answering is one-way.** The verdict and the explanation appear only
 *     after the answer is committed, and a committed answer is not editable.
 *     A probe you can revise while watching the feedback measures the feedback.
 *  2. **Getting one wrong costs nothing.** There is no score, no pass mark and
 *     no streak — a wrong answer simply means the topic gets taught, which is
 *     the ordinary case and must not read as a failure. So the running counter
 *     says where the learner is ("Question 5 of 12"), never "3 correct".
 *  3. **It is undoable in full.** `Discard` reverses every head start and every
 *     evidence row. Without it, taking the probe carries a risk that skipping it
 *     does not, and the learner is quietly punished for engaging.
 *
 * Skipping a question is allowed and deliberately cheap: a probe abandoned
 * halfway still seeds what it measured, so "I don't know" is a legitimate,
 * useful answer rather than a reason to bail out of the whole thing.
 */
export default function PlacementModal({ isOpen, onClose, projectId, projectName }: Props) {
    const { t } = useTranslation();
    const [probe, setProbe] = useState<PlacementProbe | null>(null);
    const [summary, setSummary] = useState<PlacementSummary | null>(null);
    const [index, setIndex] = useState(0);
    const [draft, setDraft] = useState('');
    // The option pressed, so the verdict can paint it beside the key.
    const [picked, setPicked] = useState('');
    const [phase, setPhase] = useState<'idle' | 'authoring' | 'asking' | 'done'>('idle');
    const [progress, setProgress] = useState({ written: 0, total: 0 });
    const [verdict, setVerdict] = useState<{ correct: boolean; explanation: string; correctAnswer: string } | null>(null);
    // The last answer got no verdict (the AI model could not be reached):
    // nothing was recorded, the answer stays and Answer reads Try again.
    const [unmarked, setUnmarked] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const abortRef = useRef<AbortController | null>(null);
    const addToast = useStore(s => s.addToast);
    const loadProjectData = useStore(s => s.loadProjectData);
    const currentProjectId = useStore(s => s.currentProjectId);

    const question: PlacementQuestion | undefined = probe?.questions[index];
    const total = probe?.total ?? 0;
    const asking = phase === 'asking' && !!question;
    // A question reported as wrong seeds nothing (server/itemReports.js): it
    // is not answered, and the way on is Next.
    const questionReportRef = probe && question ? probeRef(probe.id, question.index) : null;
    const questionReport = useReportOn(questionReportRef);
    const locked = !!verdict || busy || !!questionReport;
    const seeded = summary?.topicsSeeded ?? 0;
    // The bar says what the counter says: the question on screen, of how many.
    // A bar that counted answers sat empty under "Question 1 of 12" and then
    // filled while the counter stood still, and read as two different counts.
    const position = Math.min(index + 1, total);

    // The phase name is shown whole or not at all: cut to "Phase 1: Building
    // Polynomial Approx…" on a phone it said nothing and crowded the counter.
    // Measured on its own box, which keeps its room while hidden, so widening
    // the dialog brings it back.
    const phaseRef = useRef<HTMLSpanElement>(null);
    const [phaseFits, setPhaseFits] = useState(true);
    useLayoutEffect(() => {
        const el = phaseRef.current;
        if (!el) return;
        const measure = () => setPhaseFits(el.scrollWidth <= el.clientWidth + 1);
        measure();
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
        ro?.observe(el);
        window.addEventListener('resize', measure);
        // A web font arriving widens the text without resizing its box.
        let live = true;
        document.fonts?.ready.then(() => { if (live) measure(); });
        return () => { live = false; ro?.disconnect(); window.removeEventListener('resize', measure); };
    }, [asking, question?.phaseTitle]);

    // ---- start / resume ------------------------------------------------------
    const begin = useCallback(async () => {
        setError(null);
        setPhase('authoring');
        setProgress({ written: 0, total: 0 });
        const controller = new AbortController();
        abortRef.current = controller;
        try {
            const p = await api.startPlacement(
                projectId,
                (written, total) => setProgress({ written, total }),
                controller.signal,
            );
            setProbe(p);
            // Resume where the learner left off rather than at question 1.
            const next = p.questions.findIndex(q => !q.answered);
            setIndex(next === -1 ? 0 : next);
            setPhase(next === -1 && p.questions.length > 0 && p.answeredCount > 0 ? 'done' : 'asking');
        } catch (err: any) {
            if (err?.cancelled || controller.signal.aborted) { setPhase('idle'); return; }
            // "Not now" to the model question is an answer, not a failure.
            if (!isCancelledRefusal(err?.message)) setError(failureText(err, t("The placement could not be prepared.")));
            setPhase('idle');
        } finally {
            abortRef.current = null;
        }
    }, [projectId]);

    useEffect(() => {
        if (!isOpen) return;
        let cancelled = false;
        (async () => {
            try {
                const status = await api.getPlacement(projectId);
                if (cancelled) return;
                if (status.probe) {
                    setProbe(status.probe);
                    setSummary(status.summary);
                    if (status.probe.state === 'done') { setPhase('done'); return; }
                    if (status.probe.state === 'ready') {
                        const next = status.probe.questions.findIndex(q => !q.answered);
                        setIndex(next === -1 ? 0 : next);
                        setPhase(next === -1 ? 'done' : 'asking');
                        return;
                    }
                    // 'generating' or 'failed' — reattach / retry through start,
                    // which dedupes onto the run already in flight.
                    begin();
                }
            } catch (err: any) {
                if (!cancelled) setError(failureText(err, t("Could not read the placement status.")));
            }
        })();
        return () => { cancelled = true; };
    }, [isOpen, projectId, begin]);

    useEffect(() => () => abortRef.current?.abort(), []);

    const close = useCallback(() => {
        abortRef.current?.abort();
        onClose();
    }, [onClose]);

    // Dismiss on a backdrop TAP, as `Modal` does: a drag that selects text in
    // the answer box and lifts over the overlay would otherwise close the
    // dialog and discard the draft.
    const backdrop = useTapGuard(close, true);

    // `Modal`'s contract (focus in and back, Tab kept inside, topmost-only
    // Escape, the counted scroll lock) — it had only an Escape of its own.
    const dialogRef = useRef<HTMLDivElement>(null);
    useDialogFocus(isOpen, dialogRef, { onEscape: () => close() });

    // Next sits in a footer that never scrolls away, so the verdict a learner
    // just earned is brought into the body's view rather than left below it.
    const bodyRef = useRef<HTMLDivElement>(null);
    const verdictRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const el = verdictRef.current, body = bodyRef.current;
        if (!verdict || !el || !body) return;
        scrollIntoViewWithin(el, { boundary: body, block: el.offsetHeight > body.clientHeight ? 'start' : 'nearest', padding: 12 });
    }, [verdict]);

    // Each probe question is time on the topic it probes; writing the probe
    // and its summary are on screen but study nothing.
    useStudyClock(
        phase === 'asking' && question ? { nodeId: question.nodeId, activity: 'checks' } : null,
        { enabled: isOpen, layer: 'session' },
    );
    // The question's time on screen and to answer (`utils/answerClock.ts`), sent with the answer.
    const clock = useAnswerClock(phase === 'asking' && probe && question ? `${probe.id}:${question.index}` : null);

    // ---- answering -----------------------------------------------------------
    // The question Explain was pressed on before its answer (`useExplainHelp`):
    // that answer is marked and shown, and seeds nothing (`helpedPlacement`).
    // Not while an answer is being checked: it went up before the help, and
    // the panel says nothing about it not counting.
    const questionArea = useRef<HTMLDivElement>(null);
    useExplainHelp(questionArea, () => {
        if (!probe || !question || verdict || busy) return;
        const marked = helpedPlacement.get(probe.id) ?? new Set<number>();
        helpedPlacement.set(probe.id, marked.add(question.index));
    });

    async function submit(answer: string) {
        if (!probe || !question || busy) return;
        // A banner from an earlier failed save is about that save, not this one.
        setError(null);
        setBusy(true);
        try {
            const res = await api.answerPlacement(probe.id, question.index, answer, !!helpedPlacement.get(probe.id)?.has(question.index), clock.read());
            setProbe(res.probe);
            setUnmarked(!!res.ungraded);
            if (!res.ungraded) setVerdict({ correct: res.correct, explanation: res.explanation, correctAnswer: res.correctAnswer });
        } catch (err: any) {
            setPicked('');
            setError(failureText(err, t("That answer could not be recorded.")));
        } finally {
            setBusy(false);
        }
    }

    /** Move on — after an answer or past one the learner skipped. Skipping is
     *  the same motion deliberately: "I don't know" is a legitimate answer that
     *  simply seeds nothing, not a branch that needs its own bookkeeping. */
    function advance() {
        setError(null);
        setVerdict(null);
        setUnmarked(false);
        setDraft('');
        setPicked('');
        if (!probe) return;
        const next = probe.questions.findIndex((q, i) => i > index && !q.answered);
        if (next === -1) finish();
        else setIndex(next);
    }

    async function finish() {
        if (!probe) return;
        setError(null);
        setBusy(true);
        try {
            const res = await api.finishPlacement(probe.id);
            setProbe(res.probe);
            setSummary(res.summary);
            setPhase('done');
            if (currentProjectId === projectId) loadProjectData(projectId);
        } catch (err: any) {
            setError(failureText(err, t("The placement could not be closed.")));
        } finally {
            setBusy(false);
        }
    }

    async function discard() {
        setError(null);
        setBusy(true);
        try {
            const res = await api.discardPlacement(projectId);
            addToast('success', t("Placement discarded — every head start it gave has been removed."),
                res.rescheduled ? t("Its topics have their full time in your schedule again.") : undefined);
            if (currentProjectId === projectId) loadProjectData(projectId);
            close();
        } catch (err: any) {
            setError(failureText(err, t("The placement could not be discarded.")));
        } finally {
            setBusy(false);
        }
    }

    if (!isOpen) return null;

    return (
        <div className={`fixed inset-0 z-50 flex items-end sm:items-start justify-center bg-slate-900/60 backdrop-blur-sm ${SHEET_OVERLAY}`}
            {...backdrop}>
            {/* The dialog never scrolls as a whole: the header and every
                phase's footer stay put and only the body between them
                scrolls, so a long explanation cannot push "Next" below the
                window (at 1280x800 it was cut off). dvh, so a phone's
                address bar does not hide the footer either. The dialog's own
                scroll is the fallback for a window too short for even that
                (a phone on its side, a zoomed page): the body gives up its
                height first, down to 6rem so the question stays readable,
                and only then does the dialog scroll, so the footer can
                still be reached rather than clipped. The frame, body and
                footer are ui/Dialog's.
                Answering adds a verdict box, and the question must not move
                under the pointer as it appears: from `sm` up the dialog hangs
                from a fixed top (`dialog-top`) and grows downward; on a phone
                the sheet keeps one height while it asks (`sheet-stable`),
                where it used to grow upward. */}
            <div
                ref={dialogRef}
                tabIndex={-1}
                className={`w-full sm:max-w-2xl ${DIALOG_SHELL} dialog-top ${asking ? 'sheet-stable' : ''} ${SHEET_PANEL} rounded-t-2xl sm:rounded-2xl bg-white dark:bg-slate-800 shadow-xl outline-none`}
                onClick={e => e.stopPropagation()}
                role="dialog"
                aria-modal="true"
                aria-label={t("Placement for {{projectName}}", { projectName })}
            >
                <header className={`shrink-0 flex items-start gap-3 p-5 ${asking ? 'pb-3' : 'border-b border-slate-200 dark:border-slate-700'}`}>
                    <span className="mt-0.5 shrink-0 w-9 h-9 rounded-lg bg-accent/10 text-accent-fg flex items-center justify-center">
                        <Compass size={20} />
                    </span>
                    <div className="min-w-0 flex-1">
                        <h2 className="font-semibold text-slate-900 dark:text-slate-100">{t("Where should we start?")}</h2>
                        <p className="text-sm text-slate-500 dark:text-slate-400 truncate"><OwnLine>{projectName}</OwnLine></p>
                    </div>
                    <IconButton size="sm" onClick={close} label={t("Close")} tooltip={false} icon={<X size={18} />} className="-m-1" />
                </header>

                {/* Where the learner is stays put above the scrolling body, as the
                    header's last row: the scroll that brings a verdict into view
                    must not carry it away. */}
                {asking && question && (
                    <div className="shrink-0 px-5 pb-4 space-y-2 border-b border-slate-200 dark:border-slate-700">
                        <div className="flex items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
                            {/* Where the learner is, never "correct so far": a probe
                                has no score. */}
                            <span className="shrink-0">{t("Question {{n}} of {{total}}", { n: index + 1, total })}</span>
                            {question.phaseTitle && (
                                <span
                                    ref={phaseRef}
                                    className={`min-w-0 flex-1 overflow-hidden whitespace-nowrap text-end ${phaseFits ? '' : 'invisible'}`}
                                >{question.phaseTitle}</span>
                            )}
                            {/* Hidden from sight, never from a screen reader. */}
                            {question.phaseTitle && !phaseFits && (
                                <span className="sr-only">{question.phaseTitle}</span>
                            )}
                        </div>
                        <ProgressBar value={position} max={Math.max(1, total)} size="sm" decorative />
                    </div>
                )}

                <div ref={bodyRef} className={DIALOG_BODY}>
                {error && (
                    <div className="mx-5 mt-4 flex items-start gap-2 rounded-lg bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 p-3 text-sm text-amber-900 dark:text-amber-200">
                        <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                        <span>{error}</span>
                    </div>
                )}

                {/* ---- the offer ---- */}
                {phase === 'idle' && (
                    <div className="p-5 space-y-4">
                        <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                            {t("A few questions spread across this course, before any of it is taught. Topics you clearly already know start with a head start, so the feed spends its time on the rest.")}
                        </p>
                        <ul className="text-sm text-slate-500 dark:text-slate-400 space-y-1.5">
                            <li>{t("· Getting one wrong costs nothing — it just means that topic gets taught.")}</li>
                            {/* Not "you still prove every topic": under the default
                                advisory gate a topic can be marked done without the
                                check. What is true in every mode is that a head
                                start cannot pass it for you. */}
                            <li>{t("· A head start is never a pass: it can't prove a topic for you.")}</li>
                            <li>{t("· You can undo the whole thing afterwards.")}</li>
                        </ul>
                    </div>
                )}

                {/* ---- authoring ---- */}
                {phase === 'authoring' && (
                    <div className="p-8 flex flex-col items-center gap-3 text-center">
                        <Loader2 size={28} className="animate-spin text-accent" />
                        <p className="text-sm text-slate-600 dark:text-slate-300">
                            {progress.total
                                ? t("Writing question {{min}} of {{total}}…", { min: Math.min(progress.written + 1, progress.total), total: progress.total })
                                : t("Preparing the questions…")}
                        </p>
                        <p className="text-sm text-slate-500 dark:text-slate-400 max-w-sm">
                            {t("Each question is written and then solved again independently; if the two answers disagree, the question is thrown out. There's no hard timeout — it's fine to keep waiting.")}
                        </p>
                    </div>
                )}

                {/* ---- asking ---- */}
                {phase === 'asking' && question && (
                    // One question on screen: its flag and the line under a
                    // missed answer open the same dialog.
                    <ReportScope>
                        {/* More air under the header's rule than between the
                            topic and its question: the topic reads as the
                            question's label, apart from the counter. */}
                        <div ref={questionArea} className="p-5 pt-7 space-y-4" data-explainable=""
                            {...explainRegion(question.nodeId, question.nodeTitle, 'question', { unanswered: !verdict, uncounted: !verdict && !busy })}>
                            {/* The flag shares the topic's row, so the stem below
                                keeps the full width: as a column beside the
                                stem, its "Written by AI" mark narrowed every line. */}
                            <div className="space-y-2">
                                <div className="flex items-center justify-between gap-2">
                                    {/* Muted, not the accent: in the accent it read as a
                                        link, and it is only a label. */}
                                    <p className="min-w-0 text-xs font-medium text-slate-500 dark:text-slate-400">{question.nodeTitle}</p>
                                    <ReportItem
                                        key={questionReportRef ?? index}
                                        itemRef={questionReportRef}
                                        surface="placement"
                                        className="-my-1.5 touch:-my-3 larger-ui:-my-3 -me-1.5"
                                    />
                                </div>
                                {/* A block, so `space-y-2` reaches it: the stem is a
                                    span, and an inline box takes no top margin. */}
                                <div>
                                    <QuestionStem content={question.question} nodeId={question.nodeId} surface="placement" className="text-slate-900 dark:text-slate-100" />
                                </div>
                            </div>

                            {questionReport && !verdict && (
                                <p className="text-sm text-slate-600 dark:text-slate-400">{reportedLine(t, questionReport)}</p>
                            )}

                            {question.type === 'multiple_choice' ? (
                                // The quiz's own tiles: the same size, layout and
                                // verdict paint as the feed and the mastery check.
                                <ChoiceInput
                                    question={{
                                        type: 'multiple_choice',
                                        question: question.question,
                                        options: question.options,
                                        correct_answer: verdict?.correctAnswer ?? '',
                                        explanation: '',
                                    }}
                                    value={picked}
                                    onChange={v => { clock.input(); setPicked(v); }}
                                    onCommit={opt => void submit(opt)}
                                    disabled={locked}
                                    // Only the key is marked: a miss here is "we'll cover
                                    // this", never a red verdict on the learner's pick.
                                    result={verdict ? { correct: verdict.correct, answer: '' } : null}
                                />
                            ) : (
                                <div className="space-y-2">
                                    <TextArea
                                        value={draft}
                                        onChange={e => { clock.input(); setDraft(e.target.value); }}
                                        disabled={locked}
                                        rows={3}
                                        aria-label={t("Your answer")}
                                        placeholder={t("A sentence or two — or leave it and skip.")}
                                    />
                                    {unmarked && !verdict && !questionReport && (
                                        <p role="status" className="flex items-start gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                                            <Info size={16} className="mt-0.5 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                                            <span><span className="font-semibold">{t("Not marked")}</span> · {t("The AI model could not be reached, so this answer was not marked and does not count either way. Try again, or skip it.")}</span>
                                        </p>
                                    )}
                                    {!verdict && !questionReport && (
                                        <ActionLine end>
                                            <Button variant="primary" onClick={() => submit(draft)} disabled={!draft.trim()} busy={busy}>
                                                {busy ? t("Checking…") : unmarked ? t("Try again") : t("Answer")}
                                            </Button>
                                        </ActionLine>
                                    )}
                                </div>
                            )}

                            {verdict && (
                                <div ref={verdictRef} className={`rounded-lg p-3 text-sm ${verdict.correct
                                    ? 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-900 dark:text-emerald-200'
                                    : 'bg-slate-50 dark:bg-slate-900/40 text-slate-700 dark:text-slate-300'}`}>
                                    <p className="font-medium mb-1">
                                        {/* Never "wrong" — the topic simply gets taught, and this
                                            screen must not turn that into a verdict on the learner. */}
                                        {verdict.correct ? t("You already have this one.") : t("We'll cover this one.")}
                                    </p>
                                    {verdict.explanation && <MathText content={verdict.explanation} />}
                                    {/* Missed, by the key: the learner may know better. */}
                                    {!verdict.correct && <ReportLink className="mt-2" />}
                                </div>
                            )}
                        </div>
                    </ReportScope>
                )}

                {/* ---- done ---- */}
                {phase === 'done' && (
                    <div className="p-5 space-y-4">
                        <div className="flex items-start gap-3">
                            <span className="mt-0.5 w-8 h-8 rounded-full bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
                                <Check size={18} />
                            </span>
                            <div>
                                <p className="font-medium text-slate-900 dark:text-slate-100">
                                    {!summary
                                        ? t("Placement finished.")
                                        : seeded > 0
                                            ? t("{{count}} topics start with a head start.", { count: seeded })
                                            : t("No head start this time — the feed will teach these from the beginning.")}
                                </p>
                                {summary && (
                                    <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                                        {t("{{count}} questions answered.", { count: summary.answered })}
                                    </p>
                                )}
                            </div>
                        </div>
                        {/* What a head start DOES, stated only when there is one
                            (server/headStart.js): a short review, the check
                            offered first, and — when nothing in the project had
                            been closed — less of the schedule. The last clause
                            is the one promise that holds under every gate mode;
                            "every topic still goes through the check" did not,
                            because the default mode lets a topic be marked done
                            without it. */}
                        {seeded > 0 && (
                            <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                                {t("They're taught as a short review, and each one offers its mastery check first: pass it and the topic is done. A head start never counts as proof — the check asks the same of every topic.")}
                            </p>
                        )}
                        {seeded > 0 && summary?.rescheduled && (
                            <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                                {t("Your schedule now gives them less time, inside the same dates.")}
                            </p>
                        )}
                    </div>
                )}
                </div>

                {phase === 'idle' && (
                    <DialogFooter>
                        <Button variant="primary" onClick={begin}>
                            {t("Start")}
                        </Button>
                    </DialogFooter>
                )}
                {phase === 'authoring' && (
                    <DialogFooter>
                        <Button wrap onClick={close}>
                            {t("Close — it keeps going in the background")}
                        </Button>
                    </DialogFooter>
                )}
                {phase === 'asking' && question && (
                    <DialogFooter>
                        <Button variant="quiet" className="me-auto" onClick={finish} disabled={busy}>
                            {t("Finish now")}
                        </Button>
                        {verdict || questionReport ? (
                            <Button variant="primary" onClick={advance} disabled={busy} trailing={<ChevronRight size={16} aria-hidden="true" />}>
                                {t("Next")}
                            </Button>
                        ) : (
                            <Button onClick={advance} disabled={busy}>
                                {t("I don't know — skip")}
                            </Button>
                        )}
                    </DialogFooter>
                )}
                {phase === 'done' && (
                    <DialogFooter>
                        <Button onClick={discard} disabled={busy}>
                            {t("Discard")}
                        </Button>
                        <Button variant="primary" onClick={close}>
                            {t("Done")}
                        </Button>
                    </DialogFooter>
                )}
            </div>
        </div>
    );
}
