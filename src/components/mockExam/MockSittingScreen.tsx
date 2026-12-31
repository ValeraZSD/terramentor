import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, FileText } from 'lucide-react';
import { api } from '../../api';
import { phoneApp } from '../../phoneApp';
import { useStore } from '../../store';
import ActionLine from '../ui/ActionLine';
import { Button, ButtonLink } from '../ui/Button';
import Stepper from '../ui/Stepper';
import ProgressBar from '../ui/ProgressBar';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { useElementWidth } from '../../hooks/useElementWidth';
import { useRootFontSize } from '../../hooks/useRootFontSize';
import { uiLocale } from '../../utils/locale';
import { Panel } from './Panel';
import { useDuration, useHiddenClock } from './mockFormat';
import { CourseMockScreen, CourseResultScreen } from './CourseMock';
import { ClockToggle, ExamFrame } from './ExamFrame';
import { PractiseWeakest } from './PractiseWeakest';
import { keepScreenOn } from '../../utils/screenAwake';
import { isCourseDetail, type CourseMockDetail, type MockDetail } from './mockExamTypes';
import { failureText } from '../../utils/failureText';
import { NTermDialog, useDutchExams } from './NTerm';
import { NO_N_TERM, usesNoNTerm, wholeNTerm } from './nTermText';

/** One mock, whichever moment it is at: writing, marking or done. */
export default function MockSittingScreen({ sittingId, onClose }: { sittingId: number; onClose: () => void }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [detail, setDetail] = useState<MockDetail | CourseMockDetail | null>(null);

    const load = useCallback(() => {
        api.getMock(sittingId).then(setDetail).catch(e => { addToast('error', failureText(e, t("Couldn't open the mock exam. Try again."))); onClose(); });
    }, [sittingId, addToast, onClose]);
    useEffect(() => { load(); }, [load]);
    // A re-read when the page shows again: a failure (a phone waking with no
    // signal) keeps the screen and its last reading; only the first load closes.
    const refresh = useCallback(() => { api.getMock(sittingId).then(setDetail).catch(() => {}); }, [sittingId]);
    // After an N-term was saved here: the old grade is still on screen, so a failure is said.
    // Only the last one counts: an earlier answer arriving late would put its older grade back.
    const lastReread = useRef(0);
    const reread = useCallback(() => {
        const mine = ++lastReread.current;
        const current = () => mine === lastReread.current;
        api.getMock(sittingId)
            .then(d => { if (current()) setDetail(d); })
            .catch(() => { if (current()) addToast('error', t("Saved, but the new grade could not be loaded. Open this mock exam again to see it.")); });
    }, [sittingId, addToast, t]);

    // While the exam itself runs it holds the whole window (ExamFrame): the
    // course mock's questions, and the past paper's clock on the desk.
    if (detail && isCourseDetail(detail) && detail.sitting.status !== 'done') {
        return <CourseMockScreen detail={detail} onChange={setDetail} onLeave={onClose} />;
    }
    if (detail && !isCourseDetail(detail) && detail.sitting.status === 'writing') {
        return <ClockScreen detail={detail} onChange={setDetail} reload={refresh} onLeave={onClose} />;
    }

    return (
        <div className="flex-1 overflow-auto">
            <div className="mx-auto w-full max-w-4xl px-4 py-6 space-y-4">
                <div>
                    <Button variant="quiet" edge size="sm" icon={<ArrowLeft className="w-4 h-4" aria-hidden="true" />} onClick={onClose}>
                        {t("Mock exams")}
                    </Button>
                </div>
                {!detail && <Panel><div className="h-40" aria-busy="true" /></Panel>}
                {detail && isCourseDetail(detail) ? (
                    <CourseResultScreen detail={detail} onDone={onClose} />
                ) : (
                    <>
                        {detail?.sitting.status === 'marking' && <MarkingScreen detail={detail} onChange={setDetail} />}
                        {detail?.sitting.status === 'done' && <ResultScreen detail={detail} reload={reread} onDone={onClose} />}
                    </>
                )}
            </div>
        </div>
    );
}

// ---- writing: the clock on the desk -------------------------------------------

/** Away from the clock this long (seconds) before it offers to take the time off: a glance at a message is not asked about. */
const AWAY_ASK = 60;

function ClockScreen({ detail, onChange, reload, onLeave }: { detail: MockDetail; onChange: (d: MockDetail) => void; reload: () => void; onLeave: () => void }) {
    const { t } = useTranslation();
    const duration = useDuration();
    const addToast = useStore(s => s.addToast);
    const showConfirm = useStore(s => s.showConfirm);
    const { sitting, paper } = detail;
    const [busy, setBusy] = useState(false);
    // The server's reading when it arrived, and when: the screen counts on
    // from there, so a reload or a second device shows the same time. Taken in
    // the render that first sees a new reading, so a Resume never counts the
    // paused minutes for a frame.
    const base = useMemo(() => ({ elapsed: sitting.elapsed, at: Date.now() }), [sitting]);
    const [, tick] = useState(0);
    useEffect(() => {
        if (!sitting.running) return;
        const id = window.setInterval(() => tick(n => n + 1), 1000);
        return () => window.clearInterval(id);
    }, [sitting.running]);
    const elapsed = base.elapsed + (sitting.running ? Math.floor((Date.now() - base.at) / 1000) : 0);
    // No time allowed: Time limits was Off when the mock started. The time
    // written is still kept (the result says it), but no clock counts down.
    const timed = sitting.timeAllowed > 0;
    const left = sitting.timeAllowed - elapsed;
    const timeUp = timed && left <= 0;
    const paused = !sitting.running && !timeUp;
    const { hidden, canHide, setHidden } = useHiddenClock(sitting.id, timed ? left : 0);

    // Time away from the screen: a call, another app, the phone put down
    // and locked. The clock keeps running, as it would in the exam room, and
    // coming back after a minute or more offers to take that time off. The
    // moment the page was hidden is kept in storage, so a tab the phone
    // killed in the background still asks when it is opened again. (A browser
    // that fires pagehide on an app switch pauses the clock instead; then
    // nothing ran while away and nothing is offered.) Two tabs on one mock
    // share the moment: the tab that comes back first asks.
    // Reading the paper in the tab (or app) "Open the paper" gave is writing
    // it, not time away: leaving that way is not asked about.
    const awayKey = `mock-away:${sitting.id}`;
    const readingPaper = useRef(false);
    const [away, setAway] = useState<number | null>(null);
    useEffect(() => {
        const store = {
            get: () => { try { return Number(localStorage.getItem(awayKey)) || 0; } catch { return 0; } },
            set: (v: number) => { try { localStorage.setItem(awayKey, String(v)); } catch { /* no storage: not asked */ } },
            drop: () => { try { localStorage.removeItem(awayKey); } catch { /* nothing kept */ } },
        };
        if (!sitting.running) { store.drop(); setAway(null); return; }
        const seen = () => {
            if (document.visibilityState === 'hidden') { if (!readingPaper.current) store.set(Date.now()); return; }
            readingPaper.current = false;
            const since = store.get();
            store.drop();
            const seconds = since > 0 ? Math.floor((Date.now() - since) / 1000) : 0;
            if (seconds >= AWAY_ASK) setAway(seconds);
        };
        seen();
        document.addEventListener('visibilitychange', seen);
        return () => document.removeEventListener('visibilitychange', seen);
    }, [sitting.running, awayKey]);
    // What is offered is what the button says: whole minutes (as the time
    // reads), never more than the clock has used, and at most the day the
    // server accepts.
    const awayOff = away == null ? 0 : Math.floor(Math.min(away, elapsed, 86_400) / 60) * 60;
    const takeOff = (seconds: number) => {
        setBusy(true);
        api.mockAway(sitting.id, seconds)
            .then(r => { setAway(null); onChange({ ...detail, sitting: r.sitting }); })
            .catch(e => addToast('error', failureText(e, t("The clock didn't change. Try again."))))
            .finally(() => setBusy(false));
    };

    // The screen stays on while the clock runs: the device is the clock on the desk.
    useEffect(() => {
        if (sitting.running) return keepScreenOn();
    }, [sitting.running]);

    // Closing the tab or the app pauses the clock (MockExamView does that for
    // every running mock). When the page shows again (a restored tab, a phone
    // woken up) the screen re-reads the server's clock.
    useEffect(() => {
        const back = () => { if (document.visibilityState === 'visible') reload(); };
        window.addEventListener('pageshow', back);
        document.addEventListener('visibilitychange', back);
        return () => {
            window.removeEventListener('pageshow', back);
            document.removeEventListener('visibilitychange', back);
        };
    }, [reload]);

    const act = async (action: 'pause' | 'resume' | 'stop') => {
        if (action === 'stop') {
            const ok = await showConfirm({
                title: t("Stop the clock?"),
                message: t("You grade your paper next; the clock cannot be started again."),
                confirmLabel: t("Stop the clock"),
                variant: 'info',
            });
            if (!ok) return;
        }
        setBusy(true);
        api.mockClock(sitting.id, action)
            .then(r => onChange({ ...detail, sitting: r.sitting }))
            .catch(e => addToast('error', failureText(e, t("The clock didn't change. Try again."))))
            .finally(() => setBusy(false));
    };

    const what = sitting.question ? t("{{paper}}, question {{q}}", { paper: paper.title, q: sitting.question }) : paper.title;

    // The card fills the screen between the exam bar and the buttons, the
    // clock centred in what is left. A short screen (a phone held sideways)
    // drops the reminder line and the spacing, so the time and the buttons
    // are all in view without scrolling. "Short" is the viewport's height,
    // not a container's: the exam frame always fills the whole window.
    return (
        <ExamFrame title={t("Mock exam")} leaveLabel={t("Back")} onLeave={onLeave}
            footer={<ClockButtons paused={paused} running={sitting.running} timeUp={timeUp} busy={busy} onAct={act} />}>
            <div className="mx-auto w-full max-w-3xl min-h-full flex flex-col px-4 py-4 [@media(max-height:30rem)]:py-2">
                <Panel className="flex-1 flex flex-col [@media(max-height:30rem)]:py-2">
                    <div className="flex flex-wrap items-start gap-3">
                        <div className="flex-1 min-w-0 [@media(max-height:30rem)]:hidden">
                            <h2 className="text-base font-semibold text-slate-900 dark:text-white">{what}</h2>
                            <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-300">{t("Write on paper. The app keeps the time.")}</p>
                        </div>
                        {paper.paperDocumentId != null && (
                            <ButtonLink size="sm" href={api.documentOriginalUrl(paper.paperDocumentId)} target="_blank" rel="noopener" onClick={() => { readingPaper.current = true; }} icon={<FileText className="w-4 h-4" aria-hidden="true" />}>
                                {t("Open the paper")}
                            </ButtonLink>
                        )}
                    </div>

                    {/* With no clock there is nothing to take the time off. */}
                    {awayOff >= AWAY_ASK && sitting.running && timed && (
                        <div role="status" className="mt-4 rounded-xl bg-slate-100 dark:bg-slate-900/60 px-4 py-3">
                            <p className="text-sm text-slate-700 dark:text-slate-200">
                                {t("You were away from this screen for {{time}}. If you stopped writing (a call, say), take that time off the clock.", { time: duration(awayOff) })}
                            </p>
                            <div className="mt-2 flex flex-wrap gap-2">
                                <Button busy={busy} onClick={() => takeOff(awayOff)}>{t("Take {{time}} off", { time: duration(awayOff) })}</Button>
                                <Button variant="quiet" onClick={() => setAway(null)}>{t("I kept writing")}</Button>
                            </div>
                        </div>
                    )}

                    {/* On a short screen the time and what goes with it sit side by side. */}
                    <div className="flex-1 flex flex-col justify-center py-8 text-center [container-type:inline-size] [@media(max-height:30rem)]:py-1 [@media(max-height:30rem)]:flex-row [@media(max-height:30rem)]:items-center [@media(max-height:30rem)]:gap-x-10" aria-live="off">
                        <div>
                            {/* Time up wins over Paused and a hidden clock: there is nothing left to resume or hide. */}
                            {timeUp ? (
                                <p className="text-3xl font-semibold text-slate-900 dark:text-white">{t("Time is up")}</p>
                            ) : !sitting.running ? (
                                <p className="text-3xl font-semibold text-slate-900 dark:text-white">{t("Paused")}</p>
                            ) : !timed ? (
                                <p className="text-3xl font-semibold text-slate-900 dark:text-white">{t("No time limit")}</p>
                            ) : hidden ? (
                                <p className="text-3xl font-semibold text-slate-500 dark:text-slate-400">{t("Clock hidden")}</p>
                            ) : (
                                <ClockLeft time={duration(left + 59)} />
                            )}
                        </div>
                        <div className="mt-3 [@media(max-height:30rem)]:mt-0 [@media(max-height:30rem)]:max-w-[50%]">
                            {timeUp ? (
                                <p role="status" className="text-sm text-slate-600 dark:text-slate-300">
                                    {t("On the real exam you would hand in now. Finish your sentence, then grade what you wrote.")}
                                </p>
                            ) : hidden ? null : timed ? (
                                // Hidden means hidden: time used and allowed would give the time left away.
                                <p className="text-sm text-slate-600 dark:text-slate-300">
                                    {t("{{used}} used of {{allowed}}", { used: duration(elapsed), allowed: duration(sitting.timeAllowed) })}
                                </p>
                            ) : (
                                <p className="text-sm text-slate-600 dark:text-slate-300">{t("This paper started with no clock.")}</p>
                            )}
                            {sitting.running && canHide && (
                                <div className="mt-3 [@media(max-height:30rem)]:mt-2">
                                    <ClockToggle hidden={hidden} onToggle={() => setHidden(!hidden)} />
                                </div>
                            )}
                        </div>
                    </div>
                </Panel>
            </div>
        </ExamFrame>
    );
}

/**
 * Pause and Finish writing, in the exam frame's footer: always in view,
 * whatever the screen's height or text size. Paused, the way on is Resume
 * and finishing is the quiet one, so a learner coming back does not end the
 * paper by reflex. On a narrow phone the two share the row equally.
 */
function ClockButtons({ paused, running, timeUp, busy, onAct }: {
    paused: boolean; running: boolean; timeUp: boolean; busy: boolean;
    onAct: (action: 'pause' | 'resume' | 'stop') => void;
}) {
    const { t } = useTranslation();
    const ref = useRef<HTMLDivElement>(null);
    const width = useElementWidth(ref);
    const rem = useRootFontSize();
    const share = width > 0 && width < 32 * rem ? 'flex-1 min-w-[8rem]' : '';
    return (
        <div ref={ref} className="mx-auto w-full max-w-3xl flex flex-wrap justify-end gap-2 px-4 py-2.5">
            {!timeUp && (
                <Button variant={paused ? 'primary' : 'neutral'} busy={busy} className={share} onClick={() => onAct(running ? 'pause' : 'resume')}>
                    {running ? t("Pause") : t("Resume")}
                </Button>
            )}
            <Button variant={paused ? 'neutral' : 'primary'} busy={busy} className={share} onClick={() => onAct('stop')}>{t("Finish writing")}</Button>
        </div>
    );
}

// ---- marking: points per part beside the worked solution ------------------------

function MarkingScreen({ detail, onChange }: { detail: MockDetail; onChange: (d: MockDetail) => void }) {
    const { t } = useTranslation();
    const duration = useDuration();
    const fmt = useNumberFormat();
    const addToast = useStore(s => s.addToast);
    const showConfirm = useStore(s => s.showConfirm);
    const { sitting, paper, result } = detail;
    const questions = useMemo(() => [...new Set(result.parts.map(p => p.question))], [result.parts]);
    const [index, setIndex] = useState(0);
    const [finishing, setFinishing] = useState(false);
    // What the steppers show: the learner's latest press, ahead of the server.
    // Writes go one at a time, in order, and only the newest answer is shown,
    // so fast presses never come back out of order.
    const [drafts, setDrafts] = useState<Record<number, number | null>>({});
    const chain = useRef<Promise<unknown>>(Promise.resolve());
    const seq = useRef(0);
    const earnedOf = (p: { id: number; earned: number | null }) => (p.id in drafts ? drafts[p.id] : p.earned);

    const q = questions[Math.min(index, questions.length - 1)];
    const parts = result.parts.filter(p => p.question === q);
    const qEarned = parts.reduce((a, p) => a + (earnedOf(p) ?? 0), 0);
    const qPoints = parts.reduce((a, p) => a + p.points, 0);
    const paperEarned = result.parts.reduce((a, p) => a + (earnedOf(p) ?? 0), 0);
    const unmarked = result.parts.filter(p => earnedOf(p) == null);
    const last = index >= questions.length - 1;

    const wrapRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(wrapRef);
    const rem = useRootFontSize();
    const solution = paper.solutionDocumentId != null ? api.documentOriginalUrl(paper.solutionDocumentId) : null;
    // The phone app's web view shows no PDF: there it stays a button.
    const side = width >= 48 * rem && solution != null && paper.solutionKind === 'pdf' && !phoneApp();

    // The newest press per part: a failed write drops its part's draft unless
    // that part was pressed again since, so the screen never shows a grade the
    // server did not keep.
    const partSeq = useRef<Record<number, number>>({});
    const mark = (partId: number, points: number | null) => {
        const mine = ++seq.current;
        partSeq.current[partId] = mine;
        setDrafts(d => ({ ...d, [partId]: points }));
        const write = chain.current.then(() => api.markMockPart(sitting.id, partId, points));
        chain.current = write.catch(() => {});
        return write
            .then(d => { if (mine === seq.current) { onChange(d); setDrafts({}); } })
            .catch(e => {
                addToast('error', failureText(e, t("That wasn't saved. Try again.")));
                if (partSeq.current[partId] === mine) setDrafts(d => { const next = { ...d }; delete next[partId]; return next; });
            });
    };

    const finish = async () => {
        // Count what the SERVER holds once every press has landed, never the
        // screen's drafts: the confirm and the grade must agree.
        setFinishing(true);
        let held: MockDetail;
        try {
            await chain.current;
            held = await api.getMock(sitting.id) as MockDetail;
        } catch (e) {
            addToast('error', failureText(e, t("The mock exam didn't finish. Your answers are saved. Try again.")));
            setFinishing(false);
            return;
        }
        onChange(held);
        setDrafts({});
        setFinishing(false);
        const ungraded = held.result.unmarked;
        const ok = ungraded > 0
            ? await showConfirm({
                title: t("{{count}} parts have no points yet", { count: ungraded }),
                message: t("They count as 0 in the grade. Give them 0 now, or go back and grade them."),
                confirmLabel: t("Give them 0"),
                cancelLabel: t("Go back"),
                variant: 'info',
            })
            : await showConfirm({
                title: t("See your result?"),
                message: t("Your points can't be changed after this."),
                confirmLabel: t("See my result"),
                variant: 'info',
            });
        if (!ok) return;
        setFinishing(true);
        try {
            // "Give them 0" and the finish are one write on the server.
            onChange(await api.finishMock(sitting.id, { fillUnmarked: ungraded > 0 }));
        } catch (e) {
            addToast('error', failureText(e, t("The mock exam didn't finish. Your answers are saved. Try again.")));
            setFinishing(false);
        }
    };

    return (
        <div ref={wrapRef} className="space-y-4">
            <div>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-white">{t("Grade your paper")}</h2>
                <p className="text-sm text-slate-600 dark:text-slate-300">
                    {sitting.timeAllowed > 0
                        ? t("{{paper}} · written in {{used}} of {{allowed}}", { paper: paper.title, used: duration(sitting.elapsed), allowed: duration(sitting.timeAllowed) })
                        : t("{{paper}} · written in {{used}}", { paper: paper.title, used: duration(sitting.elapsed) })}
                </p>
                <p className="text-sm text-slate-600 dark:text-slate-300">
                    {t("Points go in halves. Each one is saved as you set it, so you can leave and come back.")}
                </p>
            </div>
            <div className={side ? 'grid grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] gap-4 items-start' : 'space-y-4'}>
                {side && solution && (
                    <iframe title={t("Worked solution")} src={solution} className="w-full h-[70vh] rounded-2xl border border-slate-200 dark:border-slate-700 bg-white" />
                )}
                <Panel>
                    <div className="flex items-baseline justify-between gap-3">
                        <h3 className="text-base font-semibold text-slate-900 dark:text-white">{t("Question {{q}}", { q })}</h3>
                        {questions.length > 1 && (
                            <span className="text-sm tabular-nums text-slate-500 dark:text-slate-400">{t("{{n}} of {{total}}", { n: index + 1, total: questions.length })}</span>
                        )}
                    </div>
                    {!side && solution && (
                        <div className="mt-3">
                            <ButtonLink size="sm" href={solution} target="_blank" rel="noopener" icon={<FileText className="w-4 h-4" aria-hidden="true" />}>
                                {t("Open the worked solution")}
                            </ButtonLink>
                        </div>
                    )}
                    <ul className="mt-2 divide-y divide-slate-200 dark:divide-slate-700">
                        {parts.map(p => (
                            <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                                <span className="text-sm text-slate-700 dark:text-slate-200">
                                    {p.part ? `${p.part} · ` : ''}{t("{{count}} points", { count: p.points })}
                                    {earnedOf(p) == null && <span className="block text-xs text-slate-500 dark:text-slate-400">{t("no points yet")}</span>}
                                </span>
                                <Stepper value={earnedOf(p) ?? 0} min={0} max={p.points} step={0.5} onChange={v => { void mark(p.id, Math.round(v * 2) / 2); }}
                                    label={t("Points for {{part}}", { part: `${q}${p.part}` })} className="w-36" />
                            </li>
                        ))}
                    </ul>
                    <div className="mt-3 rounded-xl bg-slate-100 dark:bg-slate-900/60 px-4 py-2 flex justify-between text-sm">
                        <span className="text-slate-700 dark:text-slate-200">{t("This question")}</span>
                        <span className="font-semibold tabular-nums text-slate-900 dark:text-white">{t("{{earned}} of {{total}}", { earned: fmt(qEarned), total: fmt(qPoints) })}</span>
                    </div>
                    {sitting.question == null && (
                        <div className="px-4 py-2 flex justify-between text-sm text-slate-600 dark:text-slate-300">
                            <span>{t("Whole paper")}</span>
                            <span className="tabular-nums">{t("{{earned}} of {{total}}", { earned: fmt(paperEarned), total: fmt(result.total) })}</span>
                        </div>
                    )}
                    {last && unmarked.length > 0 && (
                        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                            {t("{{count}} parts have no points yet. They count as 0 in the grade.", { count: unmarked.length })}
                        </p>
                    )}
                    <ActionLine end className="mt-4">
                        {index > 0 && <Button onClick={() => setIndex(i => i - 1)}>{t("Previous")}</Button>}
                        {last
                            ? <Button variant="primary" busy={finishing} onClick={finish}>{t("See my result")}</Button>
                            : <Button variant="primary" onClick={() => setIndex(i => i + 1)}>{t("Next question")}</Button>}
                    </ActionLine>
                </Panel>
            </div>
        </div>
    );
}

// ---- the result ------------------------------------------------------------------

function ResultScreen({ detail, reload, onDone }: { detail: MockDetail; reload: () => void; onDone: () => void }) {
    const { t } = useTranslation();
    const duration = useDuration();
    const fmt = useNumberFormat();
    const { sitting, paper, result } = detail;
    const date = useMemo(() => new Intl.DateTimeFormat(uiLocale(), { day: 'numeric', month: 'short' }).format(new Date(sitting.startedAt)), [sitting.startedAt]);
    const graded = result.grade != null;
    // With an N-term the grade comes from one of three lines: say the one that gave it.
    const nTermLine = () => {
        const rule = result.gradeRule ?? { kind: 'main', factor: 9 };
        const said = { total: fmt(result.total), factor: fmt(rule.factor), nTerm: fmt(paper.nTerm ?? NO_N_TERM, { decimals: 1 }) };
        if (rule.kind === 'low') return t("grade = {{earned}} / {{total}} × {{factor}} + 1. With N-term {{nTerm}}, low scores have their own official formula, so that no points gives exactly 1.", { ...said, earned: fmt(result.earned) });
        if (rule.kind === 'high') return t("grade = 10 − {{lost}} / {{total}} × {{factor}} (points lost: {{lost}}). With N-term {{nTerm}}, high scores have their own official formula, so that full marks give exactly 10.", { ...said, lost: fmt(result.total - result.earned) });
        return t("grade = {{earned}} / {{total}} × {{factor}} + {{nTerm}}, the official formula with N-term {{nTerm}}.", { ...said, earned: fmt(result.earned) });
    };
    // Where the N-term is asked for, a grade without one says what it was worked
    // out with: a central exam prints no formula, and its grade can still change.
    const noNTerm = usesNoNTerm(paper, useDutchExams(paper.projectId)) && graded;
    const [addingNTerm, setAddingNTerm] = useState(false);
    // The button that adds it goes once it is there: the keyboard lands on the heading, above the new grade.
    const heading = useRef<HTMLHeadingElement>(null);
    const shownNTerm = useRef(paper.nTerm);
    useEffect(() => {
        if (shownNTerm.current === paper.nTerm) return;
        shownNTerm.current = paper.nTerm;
        heading.current?.focus();
    }, [paper.nTerm]);
    const one = fmt(NO_N_TERM, { decimals: 1 });
    const span = paper.gradeMax != null && paper.gradeMin != null ? fmt(paper.gradeMax - paper.gradeMin) : '';

    // How the number was reached: beside it, or under what is said first when no N-term was entered.
    const workedOut = (
        <p className="max-w-sm text-sm text-slate-600 dark:text-slate-300">
            {result.gradeRule || noNTerm ? wholeNTerm(nTermLine()) : t("grade = {{earned}} / {{total}} × {{span}} + {{min}}, the formula printed on the paper.", { earned: fmt(result.earned), total: fmt(result.total), span, min: fmt(paper.gradeMin!) })}
            {(result.gradeRule || noNTerm) && ` ${t("Rounded to one decimal.")}`}
            {result.passPoints != null && ` ${t("Pass at {{pass}}, which is {{points}} points.", { count: result.passPoints, pass: fmt(paper.passGrade!, { decimals: 1 }), points: fmt(result.passPoints) })}`}
        </p>
    );

    return (
        <div className="space-y-4">
            <div>
                <h2 ref={heading} tabIndex={-1} className="focus:outline-none text-lg font-semibold text-slate-900 dark:text-white">
                    {sitting.question ? t("{{paper}}, question {{q}}, {{date}}", { paper: paper.title, q: sitting.question, date }) : t("{{paper}}, {{date}}", { paper: paper.title, date })}
                </h2>
                <p className="text-sm text-slate-600 dark:text-slate-300">
                    {sitting.timeAllowed > 0
                        ? t("Written on paper in {{used}} of {{allowed}} · graded by you against the worked solution", { used: duration(sitting.elapsed), allowed: duration(sitting.timeAllowed) })
                        : t("Written on paper in {{used}} · graded by you against the worked solution", { used: duration(sitting.elapsed) })}
                </p>
            </div>
            <Panel>
                {graded ? (
                    <div className="flex flex-wrap items-end justify-between gap-4">
                        <div>
                            <p className="text-sm text-slate-600 dark:text-slate-300">{noNTerm ? wholeNTerm(t("Grade with N-term {{one}}", { one })) : t("Grade")}</p>
                            <p className="text-5xl font-semibold tabular-nums text-slate-900 dark:text-white">{fmt(result.grade!, { decimals: 1 })}</p>
                            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{t("{{earned}} of {{total}} points", { count: result.total, earned: fmt(result.earned), total: fmt(result.total) })}</p>
                        </div>
                        {!noNTerm && workedOut}
                    </div>
                ) : (
                    <div>
                        <p className="text-5xl font-semibold tabular-nums text-slate-900 dark:text-white">{t("{{earned}} of {{total}}", { earned: fmt(result.earned), total: fmt(result.total) })}</p>
                        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                            {sitting.question ? t("points on this question. One question has no grade: the paper's formula is for the whole paper.") : t("points")}
                        </p>
                    </div>
                )}
                {noNTerm && (<>
                    <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                        <p className="min-w-[min(100%,14rem)] flex-1 text-sm text-body">
                            {wholeNTerm(t("No N-term is entered, so {{one}} is used. A central exam's grade and pass line stay provisional until you add it.", { one }))}
                        </p>
                        <Button size="sm" onClick={() => setAddingNTerm(true)}>{wholeNTerm(t("Add the N-term"))}</Button>
                    </div>
                    <div className="mt-4">{workedOut}</div>
                </>)}
                {addingNTerm && (
                    <NTermDialog paper={paper} onClose={() => setAddingNTerm(false)} onSaved={() => { setAddingNTerm(false); reload(); }} />
                )}
                {result.passed != null && result.passPoints != null && (
                    <p className="mt-4 text-sm text-slate-700 dark:text-slate-200">
                        {result.earned === result.passPoints
                            ? t("That is exactly the pass line.")
                            : result.passed
                            ? t("That is {{points}} points above the pass line.", { count: result.earned - result.passPoints, points: fmt(result.earned - result.passPoints) })
                            : t("That is {{points}} points short of the pass line.", { count: result.passPoints - result.earned, points: fmt(result.passPoints - result.earned) })}
                        {' '}{t("One paper, graded by you: a guide, not a forecast.")}
                    </p>
                )}
                {result.unmarked > 0 && (
                    <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{t("{{count}} parts were not graded and count as 0.", { count: result.unmarked })}</p>
                )}
            </Panel>
            <Panel>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">{t("Where the points went")}</h3>
                <p className="text-sm text-slate-600 dark:text-slate-300">{t("Most points lost first")}</p>
                <ul className="mt-2 divide-y divide-slate-200 dark:divide-slate-700">
                    {result.questions.map(q => (
                        <li key={q.question} className="py-3">
                            <div className="flex items-baseline gap-x-4">
                                <span className="w-24 shrink-0 text-sm font-medium text-slate-900 dark:text-white">{t("Question {{q}}", { q: q.question })}</span>
                                <span className="flex-1 min-w-0 text-sm text-slate-600 dark:text-slate-300">{q.topics.map(x => x.title).join(' · ')}</span>
                                <span className="shrink-0 text-end text-sm tabular-nums text-slate-700 dark:text-slate-200">{t("{{earned}} of {{total}}", { earned: fmt(q.earned), total: fmt(q.points) })}</span>
                            </div>
                            <ProgressBar value={q.earned} max={q.points} size="sm" className="mt-2" label={t("Question {{q}}", { q: q.question })} />
                        </li>
                    ))}
                </ul>
                {result.weakest && (
                    <PractiseWeakest projectId={paper.projectId} nodeId={result.weakest.id}
                        line={t("Most points lost: {{topic}}, {{lost}} of {{points}}.", {
                            topic: result.weakest.title, lost: fmt(result.weakest.lost), points: fmt(result.weakest.points),
                        })} />
                )}
            </Panel>
            <ActionLine end>
                {paper.solutionDocumentId != null && (
                    <ButtonLink href={api.documentOriginalUrl(paper.solutionDocumentId)} target="_blank" rel="noopener" >
                        {t("See the worked solution")}
                    </ButtonLink>
                )}
                {/* Practising the weakest topic is the way on when there is one; Done is then the quiet way out. */}
                <Button variant={result.weakest ? 'neutral' : 'primary'} onClick={onDone}>{t("Done")}</Button>
            </ActionLine>
        </div>
    );
}

/** The running clock: "Time left" on its own line, the time centred under it on one unbroken
 *  line sized to the card, so on a phone the hours never wrap away from the minutes, in any
 *  language. Font sizes in rem, so the interface scale still reaches it: up to 4.5rem where the
 *  card is wide (a tablet, a desk). On a short screen (a phone held sideways) it also follows the
 *  height left over once the bars, which grow with the interface scale, have taken theirs. */
function ClockLeft({ time }: { time: string }) {
    const { t } = useTranslation();
    return (
        <>
            <p className="text-lg font-medium text-slate-600 dark:text-slate-300 [@media(max-height:30rem)]:text-base">{t("Time left")}</p>
            <p className="mt-1 whitespace-nowrap font-semibold tabular-nums text-slate-900 dark:text-white text-[clamp(1.875rem,12cqi,4.5rem)] [@media(max-height:30rem)]:text-[clamp(1.875rem,min(12cqi,calc(40vh-4rem)),4.5rem)] [@media(max-height:30rem)]:leading-none">{time}</p>
        </>
    );
}
