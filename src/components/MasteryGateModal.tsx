import { useState, useRef, useEffect, useCallback } from 'react';
import { api, newAttemptId } from '../api';
import { X, ShieldCheck, AlertTriangle, Brain, Check, Info } from 'lucide-react';
import { QuizQuestion, DrawnQuestion } from '../types';
import QuestionStem from './QuestionStem';
import AnswerInput from './answer/AnswerInput';
import AnswerReviewItem from './answer/AnswerReviewItem';
import CheckRing, { ringStartOf, type RingStart } from './CheckRing';
import { formatOf, answerHint, defaultAnswer } from './answer/formats';
import { isUnchecked, askedEntry } from './UncheckedKeyNote';
import { gradeAnswer, notMarked, type GradedAnswer } from '../utils/grading';
import { useStore } from '../store';
import { aiRuntime, timeoutHint } from '../utils/aiHints';
import { failureText } from '../utils/failureText';
import { useTranslation } from 'react-i18next';
import { useNumberFormat } from '../hooks/useNumberFormat';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { useArrivalFocus } from '../hooks/useArrivalFocus';
import { focusIsLost } from '../utils/a11y';
import { useStudyClock } from '../hooks/useStudyClock';
import { Button, IconButton } from './ui/Button';
import ProgressBar from './ui/ProgressBar';
import { DialogFooter } from './ui/Dialog';
import TextLink from './ui/TextLink';
import ReportItem, { FLAG_IN_ROW, reportedLine } from './ui/ReportItem';
import { UncheckedNote } from './ConnectionLine';
import { useServerDown } from '../hooks/useServerDown';
import { gotNoAnswer, isSlowCheck } from '../utils/serverReach';
import { holdReload } from '../utils/freshness';
import { questionRef } from '../utils/itemReports';
import { useItemReports } from '../utils/itemReportStore';
import { explainRegion } from '../utils/lessonSelection';
import { questionTopic } from '../utils/questionTopic';
import { useExplainHelp } from '../hooks/useExplainHelp';
import { useAnswerClocks } from '../hooks/useAnswerClock';
import type { AnswerTiming } from '../utils/answerClock';
import QuestionsProgress, { questionsStep, useStepTitle, type QuestionsStep } from './QuestionsProgress';

/** One graded answer of the check; `run` = the test rows behind a run-graded code answer. */
/** `helped`: Explain was pressed on the question before Submit; marked and
 *  shown, and left out of the score like an answer nobody marked. */
type CheckResult = { correct: boolean; partial?: boolean; unmarked?: boolean; helped?: boolean; /** The server left its question out: its bank no longer holds it. */ uncounted?: boolean; explanation?: string; run?: GradedAnswer['run'] };

interface MasteryGateModalProps {
    isOpen: boolean;
    onClose: () => void;
    nodeId: number;
    nodeTitle: string;
    projectId: number;
    /** `written`: the server completed the topic with the pass, so the caller
     *  refreshes rather than writing the completion again. `proven`: the score
     *  still passes, after any question reported on the result screen. */
    onPassed: (written: boolean, proven: boolean) => void;
    /** Advisory mode lets the learner bypass the gate ("mark done anyway"). */
    advisory?: boolean;
    /** Complete the node without proving mastery (advisory override). */
    onMarkAnyway?: () => void;
    /** Mark the topic skipped (honestly closed, not verified). */
    onSkip?: () => void;
    /** Open this topic on the Atlas; called once the dialog is left. */
    onShowOnAtlas?: () => void;
}

export default function MasteryGateModal({
    isOpen,
    onClose,
    nodeId,
    nodeTitle,
    projectId,
    onPassed,
    advisory = true,
    onMarkAnyway,
    onSkip,
    onShowOnAtlas,
}: MasteryGateModalProps) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const [questions, setQuestions] = useState<DrawnQuestion[]>([]);
    // How many questions the topic's bank holds, when it holds more than the
    // check asks — so the learner can see this is a draw, not the whole bank.
    const [bankSize, setBankSize] = useState(0);
    // Bumped by "Retry": the draw is redone server-side, never re-asked from
    // the answers the review screen just showed.
    const [drawSeq, setDrawSeq] = useState(0);
    const [currentQ, setCurrentQ] = useState(0);
    /** Reached by Enter in an answer box: the next one takes the caret. */
    const [typeOn, setTypeOn] = useState(false);
    const [answers, setAnswers] = useState<Record<number, string>>({});
    // Per-question correctness + explanation, so the results screen can show the
    // learner exactly which questions they missed (they can pass with a few wrong).
    const [answerResults, setAnswerResults] = useState<Record<number, CheckResult>>({});
    const [submitted, setSubmitted] = useState(false);
    // Questions Explain was pressed on before Submit (`useExplainHelp`): their
    // answers are marked and left out of the score. A new draw starts clean.
    const [helped, setHelped] = useState<ReadonlySet<number>>(() => new Set());
    // `completed`: the server finished the topic in the same write that
    // recorded this pass (server/masteryCheck.js), so nothing here has to.
    const [result, setResult] = useState<{ score: number; total: number; passed: boolean; judged: { score: number; total: number }; passThreshold: number; completed: boolean; filledOnAtlas: boolean } | null>(null);
    /** The smallest check the server judges, as the draw said (MIN_GATE_QUESTIONS). */
    const [minQ, setMinQ] = useState(4);
    const [loading, setLoading] = useState(false);
    // Grading a submitted sitting: the questions stay on screen (a prose or
    // code answer is a model call that can take many seconds), and the way out
    // is held until the server has the result, so `onPassed` is not skipped.
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // A submit that did not reach the server. Kept apart from `error`, which
    // replaces the questions with a failure screen: the answers stay on screen
    // and Submit sends the same sitting again.
    const [submitError, setSubmitError] = useState<string | null>(null);
    // The computer cannot be reached: nothing can be checked or saved, so
    // Submit is greyed out under the reason. `unreached`: one submit got no
    // verdict (`lost`: no answer, `slow`: the check timed out) or no save
    // (`unsaved`); the answers stay, unmarked, and Submit sends them again.
    const down = useServerDown();
    const [unreached, setUnreached] = useState<false | 'lost' | 'slow' | 'unsaved'>(false);
    // The computer answering again says nothing about a save that got no
    // answer: that note stays until a send settles it.
    useEffect(() => { if (!down) setUnreached(u => (u === 'unsaved' ? u : false)); }, [down]);
    // Answers given and not yet recorded live only in this dialog: an update's
    // reload waits for them (`utils/freshness.ts`), or the computer coming
    // back with a new build would wipe them.
    const answering = isOpen && !submitted && Object.keys(answers).length > 0;
    useEffect(() => (answering ? holdReload('mastery-check') : undefined), [answering]);
    const [generating, setGenerating] = useState<boolean | 'timeout'>(false);
    // Live count of characters the model has emitted while generating the quiz —
    // streamed over SSE so the loading state feels alive (as the Tutor chat does).
    const [charCount, setCharCount] = useState(0);
    // Reasoning characters so far, before the first question: over zero, the
    // dialog says the model is thinking.
    const [thinkingChars, setThinkingChars] = useState(0);
    // True while the model server is loading the model (cold swap) before the
    // first token — a reachable-but-warming state, distinct from a failure.
    const [loadingModel, setLoadingModel] = useState(false);
    // How many questions are written and ready, null until the first words of one.
    const [step, setStep] = useState<QuestionsStep | null>(null);
    const stepTitle = useStepTitle();
    const [rawOutput, setRawOutput] = useState<string | null>(null);
    const [showRawOutput, setShowRawOutput] = useState(false);
    // The topic was already completed when the check opened: this is a
    // RETAKE. The score is evidence like any other, but the topic stays
    // completed either way, so nothing here may skip it or finish it again.
    const [retake, setRetake] = useState(false);
    // The server refused: not a topic (a section, a note, a deck's stage).
    const [notTopic, setNotTopic] = useState(false);
    // Every question on offer is stamped unverified: nothing here may count as
    // the check until the verifier confirms some of them. Not a failure to
    // show raw output for; the learner comes back later.
    const [uncheckedOnly, setUncheckedOnly] = useState(false);
    // `someChecked`: a few are confirmed, too few to make a check of.
    const uncheckedMessage = (someChecked = false) => someChecked
        ? t("Too few of this topic's questions have been checked yet to count as a mastery check. The rest will be checked again in the background. Try again later.")
        : t("None of these questions could be checked yet, so they cannot count as a mastery check. They will be checked again in the background. Try again later.");
    // Completed by this check's pass: a question reported on the result screen
    // can take the score back under the bar, but the topic stays completed,
    // and a completed topic is neither skipped nor marked done again.
    const completedHere = !retake && !!result?.completed;
    const offerMarkAnyway = advisory && !!onMarkAnyway && !retake && !notTopic && !completedHere;
    const offerSkip = !!onSkip && !retake && !notTopic && !completedHere;

    // Whether the model runs on this machine or on a remote endpoint — the
    // waiting/timeout copy below differs, and guessing "local" is wrong for
    // anyone on an API endpoint or an Ollama `:cloud` model.
    // Project name — only used to disambiguate a thin topic title when the
    // review screen offers a video search ("Basics" alone is a useless query).
    const projectName = useStore(s => s.projects.find(p => p.id === projectId)?.name ?? null);
    const runtime = useStore(s => aiRuntime(s.aiProvider, s.aiModel));
    const forgiveSpelling = useStore(s => s.forgiveSpelling);
    const runtimeRef = useRef(runtime);
    runtimeRef.current = runtime;

    const lastTriggerRef = useRef<string | null>(null);
    const dialogRef = useRef<HTMLDivElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const barRef = useRef<HTMLDivElement>(null);
    const [ringStart, setRingStart] = useState<RingStart | null>(null);
    // The last send of the check on screen: the draw it answers, its answers
    // and reports, how they were graded, and its attempt id. `mayBeStored`:
    // a send of it got no answer in time, so it may be on the server; it
    // sticks, so a later refusal of the same sitting is not read as "not saved".
    const sentRef = useRef<{ questions: DrawnQuestion[]; answers: string; results: Record<number, CheckResult>; correct: number; id: string; timings: AnswerTiming[]; mayBeStored?: boolean } | null>(null);
    // A send of the check on screen got no reply: it may have landed, so
    // until a reply comes the answers stay as they were sent, and Submit
    // sends that same sitting again (an edit would be a new sitting under a
    // new id, which the server could record beside the first).
    const [awaitingReply, setAwaitingReply] = useState(false);

    useEffect(() => {
        if (!isOpen || !nodeId) {
            if (!isOpen) lastTriggerRef.current = null;
            return;
        }

        const key = `${isOpen}:${nodeId}:${drawSeq}`;
        if (lastTriggerRef.current === key) return;
        lastTriggerRef.current = key;

        setLoading(true);
        setGenerating(true);
        setError(null);
        setSubmitError(null);
        setQuestions([]);
        setCurrentQ(0);
        setTypeOn(false);
        setAnswers({});
        setAnswerResults({});
        setSubmitted(false);
        setResult(null);
        setAwaitingReply(false);
        setCharCount(0);
        setThinkingChars(0);
        setLoadingModel(false);
        // A redraw from a bank the last run wrote must not inherit that run's
        // "checking every answer" progress.
        setStep(null);
        setRawOutput(null);
        setShowRawOutput(false);
        setRetake(false);
        setNotTopic(false);
        setUncheckedOnly(false);

        let cancelled = false;
        const abort = new AbortController();

        // The "still working" copy should only kick in once the model is actually
        // loaded and generating — a cold model swap can itself take a minute, and
        // counting that time against the "should be done by now" window makes the
        // message fire while we're still just waiting for the model to warm up.
        let slowTimer: ReturnType<typeof setTimeout> | null = null;
        const armSlowTimer = () => {
            if (slowTimer) clearTimeout(slowTimer);
            setGenerating(true);
            slowTimer = setTimeout(() => {
                if (!cancelled) setGenerating('timeout');
            }, 10000);
        };
        const disarmSlowTimer = () => {
            if (slowTimer) { clearTimeout(slowTimer); slowTimer = null; }
        };
        // Covers the (normally instant) saved-quiz lookup and the case where the
        // model is already warm and starts generating with no loading_model phase.
        armSlowTimer();

        (async () => {
            try {
                // The server draws the check from every quiz row the node owns:
                // never-asked first, then least recently asked, ghosts (other
                // topics' review questions) never. Empty means no bank yet,
                // unless the draw held questions back for want of a verdict.
                const drawn = await api.drawMasteryCheck(nodeId);
                if (cancelled) return;

                let allQuestions: DrawnQuestion[] = drawn.questions;
                // Came from the server's draw (sized and ordered there), not
                // straight out of a generation.
                let fromDraw = drawn.questions.length > 0;
                setBankSize(drawn.bankSize);
                setRetake(drawn.status === 'completed');

                // The smallest check the server judges (MIN_GATE_QUESTIONS). A
                // shorter one could only come back unproven, so it is never
                // started. 4 is that constant, for a server too old to say.
                const minQuestions = (drawn as { minQuestions?: number }).minQuestions ?? 4;
                setMinQ(minQuestions);
                // A bank exists and too little of it is confirmed yet: writing
                // another one now would meet the same silent verifier. Say so
                // and leave it to the background chain, which asks again.
                // Fewer than `minQuestions`, not fewer than the check's size:
                // the size is a preference (a bank of seven unstamped
                // questions draws seven), the minimum is what makes a check.
                const heldBack = (drawn as { unverified?: number }).unverified ?? 0;
                let redrawHeldBack = 0;
                // Not while they are still being written or checked
                // (`writing`): below, the dialog rejoins that work.
                if (allQuestions.length < minQuestions && heldBack > 0 && !drawn.writing) {
                    setUncheckedOnly(true);
                    setError(uncheckedMessage(allQuestions.length > 0));
                    setLoading(false);
                    setGenerating(false);
                    return;
                }

                // No bank, or one too small to be a check with nothing held
                // back (three questions of an imported course): write one.
                if (allQuestions.length < minQuestions) {
                    fromDraw = false;
                    // A cold model swap can drop the first (silent) request before
                    // any token arrives. The server-side probe already confirmed the
                    // AI server is up, so such a zero-token cancel means the model is
                    // now warming/warm — retry once automatically rather than failing.
                    const MAX_ATTEMPTS = 2;
                    // Questions exist and are being checked: join that work only.
                    const joinOnly = heldBack > 0 && !!drawn.writing;
                    let genErr: any = null;
                    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
                        let receivedChars = 0;
                        // Tracks whether the model has moved past reasoning and started
                        // writing the actual questions — flips the "still working" clock
                        // to a fresh second countdown so it reflects this new stage
                        // rather than carrying over time spent waiting on reasoning.
                        let contentStarted = false;
                        setCharCount(0);
                        setThinkingChars(0);
                        setStep(null);
                        try {
                            // Stream generation so the loading state shows a live
                            // character count. The mastery check never includes ghost
                            // questions (it must stay a pure per-node assessment).
                            // Runs as a background task (masteryCheck labels it in the
                            // task dock): closing the modal only detaches — the
                            // generation continues, the quiz is saved server-side,
                            // and reopening the modal reattaches to the same task.
                            const generated = await api.streamGenerateQuiz(
                                nodeId, 10, 'both', false,
                                (chars) => {
                                    if (cancelled) return;
                                    receivedChars = chars;
                                    setLoadingModel(false);
                                    setCharCount(chars);
                                    if (!contentStarted && chars > 0) {
                                        // Reasoning (if any) has ended and actual question
                                        // text is now flowing — start the second timer here
                                        // instead of counting the reasoning time against it.
                                        contentStarted = true;
                                        armSlowTimer();
                                    }
                                },
                                abort.signal,
                                (chars) => { if (!cancelled) { receivedChars = chars; setLoadingModel(false); setThinkingChars(chars); } },
                                (phase, _waited, detail) => {
                                    if (cancelled) return;
                                    if (phase === 'loading_model') { setLoadingModel(true); disarmSlowTimer(); }
                                    else if (phase === 'generating' || phase === 'verifying') {
                                        setLoadingModel(false);
                                        const now = questionsStep(phase, detail);
                                        // The count replaces the clock's "still working" lines.
                                        if (now) setStep(now); else armSlowTimer();
                                    }
                                },
                                { masteryCheck: true, joinOnly },
                            );
                            if (cancelled) return;
                            if (generated && generated.questions) {
                                // Each question keeps its place in the saved row, so
                                // the submission names it and the server looks it up.
                                const savedId = typeof generated.id === 'number' ? generated.id : undefined;
                                // Another topic's review questions, in a quiz this dialog joined, are not this check's.
                                allQuestions = generated.questions.map((q: QuizQuestion, index: number) => ({ ...q, index, quizId: savedId })).filter(q => !q.isGhost);
                                // The generation saved a quiz row; draw from it so
                                // the check has the check's size and order.
                                try {
                                    const again = await api.drawMasteryCheck(nodeId);
                                    redrawHeldBack = (again as { unverified?: number }).unverified ?? 0;
                                    if (again.questions.length) { allQuestions = again.questions; fromDraw = true; setBankSize(again.bankSize); }
                                } catch { /* the generated list stands */ }
                            }
                            genErr = null;
                            break;
                        } catch (err: any) {
                            if (abort.signal.aborted) return; // user closed the modal
                            if (err?.code === 'not_writing') {
                                // It ended between the draw and the request: what it left is the check.
                                const again = await api.drawMasteryCheck(nodeId);
                                if (cancelled) return;
                                redrawHeldBack = again.unverified ?? 0;
                                allQuestions = again.questions;
                                fromDraw = true;
                                setBankSize(again.bankSize);
                                genErr = null;
                                break;
                            }
                            genErr = err;
                            const msg = err?.message || '';
                            // Retry only a zero-token drop (cold-swap casualty), not a
                            // genuine generation failure that already produced output —
                            // and never an explicit cancel from the task dock.
                            const transientDrop =
                                !err?.cancelled &&
                                receivedChars === 0 &&
                                /cancel|abort|connection to the AI server closed/i.test(msg);
                            if (attempt < MAX_ATTEMPTS && transientDrop) {
                                setLoadingModel(true);
                                disarmSlowTimer();
                                continue;
                            }
                            break;
                        }
                    }

                    if (genErr) {
                        if (!cancelled) {
                            setLoadingModel(false);
                            const raw = genErr?.rawResponse || genErr?.data?.raw_response || null;
                            setRawOutput(raw);

                            const reason = genErr?.message || t("Unknown error");
                            // The explanation is translated; the raw `reason` in
                            // brackets is not, on purpose — it is the upstream
                            // message, and a translated copy of it would not match
                            // anything the learner can search for or paste into an
                            // issue. Same split the server's failure records use.
                            if (reason.includes('No JSON array') || reason.includes('not a JSON array')) {
                                setError(t("The questions came back unreadable. Try again. ({{reason}})", { reason }));
                            } else if (reason.includes('Failed to generate')) {
                                setError(t("The questions could not be written. Check in Settings → AI & Models that the model is connected. ({{reason}})", { reason }));
                            } else if (reason.includes('context') || reason.includes('description')) {
                                setError(t("This topic has nothing to ask about yet. Add a description or some material first. ({{reason}})", { reason }));
                            } else if (reason.includes('timeout') || reason.includes('timed out')) {
                                setError(`${t(timeoutHint(runtimeRef.current))} (${reason})`);
                            } else if (/cancel|abort|connection to the AI server closed/i.test(reason)) {
                                setError(t("Writing the questions was interrupted. Give it a moment and try again. ({{reason}})", { reason }));
                            } else if (reason.includes('fetch') || reason.includes('network') || reason.includes('connect') || reason.includes('listening')) {
                                setError(t("The AI model could not be reached. Check in Settings → AI & Models that it is connected and running. ({{reason}})", { reason }));
                            } else {
                                setError(t("The questions could not be written: {{reason}}", { reason }));
                            }
                            setLoading(false);
                            setGenerating(false);
                        }
                        return;
                    }
                }

                if (cancelled) return;

                // A question no verifier confirmed is practice, never proof
                // (server/questionTrust.js). The server's draw never hands one
                // out, so the redraw after a generation comes back empty when
                // the verifier gave no verdict on any of them, and the list
                // the generation returned is then all stamped. It is not asked
                // as the check; the background chain asks the verifier again.
                const checkedOnly = allQuestions.filter(q => !isUnchecked(q));
                const waiting = checkedOnly.length < allQuestions.length || redrawHeldBack > 0;
                if (checkedOnly.length < minQuestions && waiting) {
                    setUncheckedOnly(true);
                    setError(uncheckedMessage(checkedOnly.length > 0));
                    setLoading(false);
                    setGenerating(false);
                    return;
                }
                allQuestions = checkedOnly;

                if (allQuestions.length === 0) {
                    setError(t("Could not generate questions"));
                    setLoading(false);
                    setGenerating(false);
                    return;
                }
                // Written and checked, and the answer check threw most of it
                // away: still too few to judge. Opening the check again finds
                // the small bank and writes more.
                if (allQuestions.length < minQuestions) {
                    setError(t("Too few questions passed the answer check to make a mastery check. Open the check again to have more written."));
                    setLoading(false);
                    setGenerating(false);
                    return;
                }

                // A drawn list is already the check's size and order; only a
                // generated list that could not be re-drawn is cut here.
                const drawnList = fromDraw
                    ? allQuestions
                    : [...allQuestions].sort(() => Math.random() - 0.5).slice(0, 10);
                setQuestions(drawnList);
                setLoading(false);
                setGenerating(false);
            } catch (err: any) {
                if (!cancelled) {
                    if (err?.data?.code === 'not_a_topic') setNotTopic(true);
                    setError(failureText(err, t("The questions could not be loaded.")));
                    setLoading(false);
                    setGenerating(false);
                }
            } finally {
                disarmSlowTimer();
            }
        })();

        return () => {
            cancelled = true;
            disarmSlowTimer();
            abort.abort();
            lastTriggerRef.current = null;
        };
    }, [isOpen, nodeId, drawSeq]);

    // Each question's time on screen and to answer, over every visit to it
    // (`utils/answerClock.ts`); a new draw starts new clocks.
    const clocks = useAnswerClocks<number>(isOpen && questions.length ? currentQ : null, questions);

    const handleAnswer = useCallback((questionIndex: number, answer: string) => {
        clocks.input();
        setAnswers(prev => ({ ...prev, [questionIndex]: answer }));
    }, [clocks]);

    // A question the learner reports as wrong is out of the check: not graded,
    // not scored, not recorded as asked. It stays where it was, saying
    // Reported with its Undo; the server takes it out the same way
    // (provenSitting finds it in no bank).
    const reports = useItemReports(s => s.byRef);
    const isReported = useCallback((i: number) => {
        const ref = questionRef(questions[i]);
        return !!(ref && reports[ref]);
    }, [questions, reports]);
    useEffect(() => {
        const refs = questions.map(q => questionRef(q)).filter((r): r is string => !!r);
        if (refs.length) void useItemReports.getState().load(refs);
    }, [questions]);

    const handleSubmit = useCallback(async () => {
        if (questions.length === 0) return;

        setSubmitting(true);
        setSubmitError(null);
        setUnreached(false);
        let saving = false;
        try {
            const out = new Set(questions.flatMap((_, i) => (isReported(i) ? [i] : [])));
            // One draw with one set of answers is one sitting. A send that
            // failed may still have been recorded, so Submit pressed again
            // resends exactly what was sent, under its id: never a regrade,
            // which could score differently and, under a new id, record the
            // sitting twice; under the old one, show a score the server did
            // not store. A new draw (a retake), an answer changed or a report
            // since that send is a new sitting, graded afresh.
            // Keyed on each answer as it is graded: an ordering left as served
            // and one moved and put back are the same answer.
            const answerKey = JSON.stringify([questions.map((q, i) => answers[i] || defaultAnswer(q)), [...out], [...helped]]);
            const resend = sentRef.current?.questions === questions && sentRef.current.answers === answerKey ? sentRef.current : null;
            let correct = resend ? resend.correct : 0;
            const results: Record<number, CheckResult> = resend ? resend.results : {};
            for (let i = 0; i < questions.length && !resend; i++) {
                if (out.has(i)) continue;
                const q = questions[i];
                // Every format grades the way the practice quiz and the feed
                // grade it: closed ones locally, open ones (prose, code) through
                // the checker with an honest fallback — exact string comparison
                // on the highest-stakes surface would fail a correct answer in
                // other words. An unanswered question is graded as what an
                // untouched input already answers (an ordering: the served
                // order; anything else: nothing, which is wrong).
                const userAnswer = answers[i] || defaultAnswer(q);
                const wasHelped = helped.has(i) ? { helped: true } : {};
                if (!userAnswer.trim()) { results[i] = { correct: false, explanation: q.explanation, ...wasHelped }; continue; }
                const graded = await gradeAnswer(q, userAnswer, { nodeId: q.ghostNodeId ?? nodeId });
                if (graded.correct && !helped.has(i)) correct++;
                results[i] = { correct: graded.correct, ...(graded.partial ? { partial: true } : {}), ...(notMarked(graded) ? { unmarked: true } : {}), ...wasHelped, explanation: graded.explanation, run: graded.run };
            }
            setAnswerResults(results);

            // An answer the checker gave no verdict on leaves the check the
            // way a reported question does: not scored, not counted, not
            // recorded as asked. Its row on the result says why. So does one
            // given after Explain on its question, marked all the same.
            const unmarked = new Set(questions.flatMap((_, i) => (results[i]?.unmarked ? [i] : [])));
            const helpedOut = new Set(questions.flatMap((_, i) => (results[i]?.helped && !results[i]?.unmarked ? [i] : [])));
            const left = (i: number) => out.has(i) || unmarked.has(i) || helpedOut.has(i);
            const kept = questions.filter((_, i) => !left(i));
            const total = kept.length;
            // Too few marked to make a check (below the minimum, the server
            // judges none): nothing is sent, so nothing is recorded, and the
            // answers stay for Submit to grade again.
            if (unmarked.size > 0 && total < minQ) {
                const tooFew = t("The AI model could not be reached, so only {{marked}} of {{total}} answers could be marked, and a mastery check needs at least {{min}}. Nothing was recorded.", { marked: total, total: questions.length - out.size, min: minQ });
                setSubmitError(`${tooFew} ${t("Your answers are still here: submit them again to try once more.")}`);
                return;
            }
            // Too few answered without Explain: no check either, and answering
            // again changes nothing; a new start draws new questions.
            if (helpedOut.size > 0 && total < minQ) {
                setSubmitError(t("You used Explain on {{used}} of these questions, and a mastery check needs at least {{min}} answered without it. Nothing was recorded: close the check and start it again for new questions.", { used: helpedOut.size, min: minQ }));
                return;
            }

            // Which bank entries this check asked, so the next draw asks the rest.
            // Paired with its result by position BEFORE filtering, so a list
            // mixing named and unnamed questions cannot shift the results. Each
            // is named by its uuid: the server finds it by that, since a veto
            // in the background can move the position it was drawn at.
            const asked = questions
                .flatMap((q, i) => (left(i) ? [] : [askedEntry(q, !!results[i]?.correct)]))
                .filter(a => a.quizId != null);
            if (!resend) sentRef.current = { questions, answers: answerKey, results, correct, id: newAttemptId(), timings: questions.map((_, i) => clocks.read(i)) };
            const timings = sentRef.current!.timings;
            const attemptId = sentRef.current!.id;
            // What this sitting showed and how each went, kept so it can be
            // opened again from the day's ledger (server/sittingReview.js).
            const review = questions.flatMap((q, i) => (left(i) ? [] : [{
                question: q,
                answer: answers[i] || defaultAnswer(q),
                correct: !!results[i]?.correct,
                ...(results[i]?.partial ? { partial: true } : {}),
                ...(results[i]?.explanation ? { explanation: results[i].explanation } : {}),
                timing: timings[i],
            }]));
            // The answers it leaves out, for the answer record only: given
            // after Explain, or never marked. A reported one is not sent.
            const unscored = questions.flatMap((q, i) => (out.has(i) || !(unmarked.has(i) || helpedOut.has(i)) ? [] : [{
                question: q,
                answer: answers[i] || defaultAnswer(q),
                correct: !!results[i]?.correct,
                reason: unmarked.has(i) ? 'unmarked' as const : 'helped' as const,
                timing: timings[i],
            }]));
            saving = true;
            const result = await api.submitMasteryCheck(projectId, nodeId, correct, total, kept, asked, attemptId, review, unscored);
            setAwaitingReply(false);
            setUnreached(false);

            // The server found too little checked among what was asked (fewer
            // than MIN_GATE_QUESTIONS, none at all included) and wrote no
            // evidence: not a fail, a check that did not happen. With questions
            // reported, that is what left too few, and the message says so.
            if (result.unproven) {
                setUncheckedOnly(true);
                setError(out.size > 0
                    ? t("Too few questions are left once the reported ones are taken out, so this can't count as a mastery check.")
                    : uncheckedMessage(Number(result.proven_total) > 0));
                return;
            }

            const passed = !!result.passed;
            // The score and the ring hold the questions the server counted.
            // Without the list (an answer recorded before it was sent), all sent.
            const places = questions.flatMap((q, i) => (!left(i) && askedEntry(q, false).quizId != null ? [i] : []));
            const counted = Array.isArray(result.counted) && result.counted.length === Number(result.proven_total)
                ? new Set<number>(result.counted.map((k: number) => places[k])) : null;
            if (counted) setAnswerResults(Object.fromEntries(Object.entries(results).map(([i, r]) => [i, left(Number(i)) || counted.has(Number(i)) ? r : { ...r, uncounted: true }])));

            setResult({
                score: counted ? Number(result.proven_score) || 0 : correct,
                total: counted ? counted.size : total,
                judged: Number(result.proven_total) > 0
                    ? { score: Number(result.proven_score) || 0, total: Number(result.proven_total) }
                    : { score: correct, total },
                passed,
                passThreshold: typeof result.pass_threshold === 'number' ? result.pass_threshold : 0.8,
                completed: passed && result.completed === true,
                filledOnAtlas: passed && result.filled_on_atlas === true,
            });
            // The result takes the question's place, top first, and its ring
            // grows out of the bar as it stands now.
            if (bodyRef.current) bodyRef.current.scrollTop = 0;
            setRingStart(ringStartOf(barRef.current, dialogRef.current));

            setSubmitted(true);
            // A pass is already a completed topic on the server. Leaving the
            // result (Continue, the X, Escape) still goes through onPassed,
            // which re-reads the tree and the dashboard, tells the card that
            // opened the check and looks for a finished project.
        } catch (err: unknown) {
            // A check got no answer from the computer: no verdicts are shown
            // and nothing was recorded. A save that got no answer in time
            // (none at all, or our own timeout, its body included) may be
            // stored or not: the note says it could not be confirmed, never
            // that it was not saved, and the answers WERE checked. So may a
            // save the server accepted (200) whose body came back cut short
            // and unreadable (`SyntaxError`).
            const noAnswer = await gotNoAnswer(err);
            const mayBeStored = saving && (noAnswer || (err as { timedOut?: unknown } | null)?.timedOut === true || err instanceof SyntaxError);
            if (mayBeStored && sentRef.current) sentRef.current.mayBeStored = true;
            // Such a save may have landed: the answers stay locked as sent until a
            // reply of any kind (a refusal included) settles it.
            setAwaitingReply(mayBeStored);
            // A retry the server refused after an uncertain save: the first
            // send may still be stored, so "not saved" could be false.
            if (mayBeStored || (saving && sentRef.current?.mayBeStored)) { setUnreached('unsaved'); return; }
            if (noAnswer) { setUnreached('lost'); return; }
            if (!saving && isSlowCheck(err)) { setUnreached('slow'); return; }
            const reason = err instanceof Error ? err.message : String(err);
            setSubmitError(t("Your answers were not saved ({{reason}}). They are still here — press “Submit mastery check” to send them again.", { reason }));
        } finally {
            setSubmitting(false);
        }
    }, [questions, answers, helped, nodeId, projectId, onPassed, t, isReported, minQ, clocks]);

    // Counted among the questions still in the check: a reported one is
    // neither answered nor waiting for an answer.
    const keptCount = questions.filter((_, i) => !isReported(i)).length;
    // An ordering left as served is already an answer (`defaultAnswer` grades
    // that order), so it counts here and does not hold Submit back.
    const answeredCount = questions.filter((q, i) => !isReported(i) && (answers[i] !== undefined || defaultAnswer(q) !== '')).length;
    const allAnswered = answeredCount === keptCount;
    // Every question reported: there is nothing to submit.
    const nothingLeft = questions.length > 0 && keptCount === 0;
    const currentReport = (() => {
        const ref = questions[currentQ] ? questionRef(questions[currentQ]) : null;
        return ref ? reports[ref] ?? null : null;
    })();
    // Answers the checker gave no verdict on, left out of the score.
    const unmarkedCount = Object.values(answerResults).filter(r => r.unmarked).length;
    // Answers given after Explain on their question, left out of it too.
    const helpedCount = Object.values(answerResults).filter(r => r.helped && !r.unmarked).length;
    // Reported, before Submit or on the result: left out as well.
    const reportedCount = questions.filter((_, i) => isReported(i)).length;
    // The result as it stands now: a question reported on the results screen
    // is taken out of the check on the server (re-scored, and below the
    // minimum no check at all), so the score here follows it.
    const graded = questions.flatMap((_, i) => {
        const r = answerResults[i];
        return r && !r.unmarked && !r.helped && !r.uncounted && !isReported(i) ? [i] : [];
    });
    const shownResult = (() => {
        if (!result) return null;
        if (graded.length === result.total) return { ...result, tooFew: false };
        const score = graded.filter(i => answerResults[i].correct).length;
        const total = graded.length;
        return {
            ...result, score, total,
            passed: total >= minQ && score / total >= result.passThreshold,
            tooFew: total < minQ,
        };
    })();
    // The ring's pieces: every question the score counts, in the order asked.
    const ringResults = graded.map(i => answerResults[i].correct);
    // Counted as the server judged it (it leaves out a question its bank no longer
    // holds), until a report made here changes the check.
    const moreToPass = (r: NonNullable<typeof shownResult>) => {
        const { score, total } = r.total === result?.total ? r.judged : r;
        return Math.max(1, Math.ceil(r.passThreshold * total - 1e-9) - score);
    };
    const missedAt = (i: number) => !answerResults[i].correct && !answerResults[i].unmarked;
    const answeredAt = questions.flatMap((_, i) => (i in answerResults ? [i] : []));
    const reviewOrder = [...answeredAt.filter(missedAt), ...answeredAt.filter(i => !missedAt(i))];
    // Answering questions — the phase that gets the fixed frame, so its
    // furniture (progress bar, Previous/Next) doesn't move between a short
    // true/false question and a tall multiple choice one. Loading and
    // errors stay content-sized: there's nothing to hold still.
    const questionPhase = !loading && !error && !submitted && questions.length > 0;
    // The result keeps the questions' frame and header line: it grows out of
    // the last question, so the dialog must not change size between them.
    const resultPhase = submitted && !!shownResult;

    // Every way out of a pass is the same: Continue, the X and Escape all go
    // through onPassed. A learner who closed a pass with the X found the topic
    // still offered as next (tools/check-pass-close-gates.mjs). The
    // server completes the topic with the pass itself, so onPassed is told
    // and only refreshes: a second write could undo a skip made since in
    // another tab. A retake has nothing to finish.
    const leave = submitted && !retake && (shownResult?.passed || completedHere) ? () => onPassed(completedHere, !!shownResult?.passed) : onClose;

    // ONE way past the topic, where the check stops the learner: done without it
    // where it is advice, else Skip topic (still in the topic's own menu, and
    // under the questions). Never both: a footer holds two buttons.
    const wayPast = offerMarkAnyway ? (
        <Button wrap className="me-auto self-stretch" onClick={onMarkAnyway}>
            {t("Mark done without the check")}
        </Button>
    ) : offerSkip ? (
        <Button wrap className="me-auto self-stretch" onClick={onSkip}>
            {t("Skip topic")}
        </Button>
    ) : null;

    // The shared dialog contract. Escape closes it only while nothing typed
    // would go with it: half-answered, the X is the deliberate way out.
    useDialogFocus(isOpen, dialogRef, {
        onEscape: () => { if (!submitting && (submitted || answeredCount === 0)) leave(); },
    });

    // The check, and reading its results back, is time on this topic. Waiting
    // for its questions to be drawn or written is not.
    useStudyClock(
        (questionPhase && !submitting) || (submitted && !loading) ? { nodeId, activity: 'checks' } : null,
        { enabled: isOpen, layer: 'session' },
    );

    // Enter in a one-line answer goes on to the next question, its box ready
    // to type in, and on the last one submits the check, as the footer's
    // buttons do. The result then takes the focus the answer box held, so a
    // screen reader says whether it passed.
    const answerOnEnter = () => {
        if (currentQ < questions.length - 1) { setTypeOn(true); setCurrentQ(currentQ + 1); }
        else if (allAnswered && !down && !submitting) void handleSubmit();
    };
    // Moved on by Enter to a question with nothing to type in (a choice): its
    // first option takes the focus the answer box held, as in a drill.
    const answerArea = useRef<HTMLDivElement>(null);
    useEffect(() => { setHelped(new Set()); }, [questions]);
    // Not while a sent sitting waits for its reply either: it is resent as
    // it went, under the same attempt, and help given now came after it.
    useExplainHelp(answerArea, item => {
        const i = Number(item);
        if (submitted || awaitingReply || !Number.isInteger(i) || i < 0) return;
        setHelped(h => (h.has(i) ? h : new Set(h).add(i)));
    });
    useEffect(() => {
        if (!typeOn) return;
        const id = requestAnimationFrame(() => {
            if (focusIsLost(document.activeElement)) {
                answerArea.current?.querySelector<HTMLElement>('[data-answer-option]:not([disabled]), input:not([disabled]), textarea:not([disabled])')?.focus();
            }
        });
        return () => cancelAnimationFrame(id);
    }, [typeOn, currentQ]);
    // The footer's buttons move without the keyboard's promise of a box to type in.
    const goTo = (n: number) => { setTypeOn(false); setCurrentQ(n); };
    const resultFocus = useArrivalFocus<HTMLDivElement>(submitted && shownResult && !submitting ? 'result' : '');

    if (!isOpen) return null;

    // z-[55]: above the assistant's phone overlay (z-50, later in the tree),
    // which offers this check and would otherwise cover it; below the toasts.
    return (
        <div className="fixed inset-0 z-[55] flex items-center justify-center safe-p-3 sm:safe-p-4 bg-black/60 dark:bg-black/80">
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby="mastery-check-title"
                tabIndex={-1}
                className={`bg-white dark:bg-slate-800 rounded-xl shadow-2xl w-full max-w-2xl flex flex-col overflow-hidden border border-slate-200 dark:border-slate-700 outline-none ${questionPhase || resultPhase ? 'modal-frame-stable' : 'modal-shell'}`}
            >
                <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-700 flex-shrink-0">
                    <div className="flex items-center gap-3">
                        <div className="p-2 rounded-lg bg-accent/10">
                            <ShieldCheck className="w-5 h-5 text-accent-fg" />
                        </div>
                        <div>
                            <h2 id="mastery-check-title" className="text-lg font-semibold text-slate-800 dark:text-slate-100">
                                {t("Mastery check")}
                            </h2>
                            <p className="text-sm text-slate-500 dark:text-slate-400">
                                {nodeTitle}
                            </p>
                            {(questionPhase || resultPhase) && bankSize > questions.length && (
                                <p className="text-xs text-slate-500 dark:text-slate-400">
                                    {t("{{n}} of the topic's {{bank}} questions, the ones you have not been asked first", { count: bankSize, n: questions.length, bank: num(bankSize) })}
                                </p>
                            )}
                        </div>
                    </div>
                    <IconButton size="sm" onClick={leave} disabled={submitting} label={t("Close")} tooltip={false} icon={<X className="w-5 h-5" />} />
                </div>

                {/* Progress sits in the fixed chrome, above the scroll area, so it
                    stays put while a long question scrolls underneath it. */}
                {questionPhase && (
                    <div className="flex-shrink-0 px-6 pt-4 pb-3 border-b border-slate-200 dark:border-slate-700">
                        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-slate-500 dark:text-slate-400 mb-1">
                            <span>{t("Question {{n}} of {{total}}", { n: currentQ + 1, total: questions.length })}</span>
                            <span className="ms-auto flex items-center gap-2">
                                {/* The reported ones named beside the answered count, so the
                                    two add up to the "of N" on the left. */}
                                <span>
                                    {t("{{answeredCount}}/{{length}} answered", { answeredCount, length: keptCount })}
                                    {keptCount < questions.length && <> · {t('Reported: {{n}}', { n: questions.length - keptCount })}</>}
                                </span>
                                {/* The question's flag ends the line that names it:
                                    in the stem's corner it read as part of the
                                    question. inert while grading, as the answers are. */}
                                <span inert={submitting} className={FLAG_IN_ROW}>
                                    <ReportItem
                                        key={questionRef(questions[currentQ]) ?? currentQ}
                                        itemRef={questionRef(questions[currentQ])}
                                        surface="mastery_check"
                                        shown={answers[currentQ] ? { answer: answers[currentQ] } : undefined}
                                    />
                                </span>
                            </span>
                        </div>
                        <div ref={barRef}><ProgressBar value={keptCount ? (answeredCount / keptCount) * 100 : 100} decorative /></div>
                    </div>
                )}

                {/* inert while grading: the answers sent are the ones on screen,
                    and the input and the report flag cannot change them. */}
                <div ref={bodyRef} inert={submitting} className="flex-1 min-h-0 overflow-auto px-6 py-4">
                    {loading && !submitted && (
                        <div className="flex flex-col items-center justify-center py-12">
                            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-accent-fg" />
                            <span className="mt-3 text-center text-slate-500 dark:text-slate-200">
                                {step
                                    ? stepTitle(step)
                                    : loadingModel && charCount === 0 && thinkingChars === 0
                                    ? t("Starting…")
                                    : charCount > 0
                                        ? t("Writing your questions…")
                                        : thinkingChars > 0
                                            ? (generating === 'timeout' ? t("Still thinking about the topic…") : t("Thinking about the topic…"))
                                            : (generating === 'timeout' ? t("Still working…") : t("Loading questions..."))}
                            </span>
                            {loadingModel && charCount === 0 && thinkingChars === 0 && (
                                <p className="mt-3 text-sm text-slate-500 dark:text-slate-300 max-w-sm text-center">
                                    {/* The server sends this phase for any provider while the
                                        first word is awaited; only a model on this computer
                                        has a start of its own to wait for. */}
                                    {runtime === 'local'
                                        ? t("The first start after a break can take up to a minute. You can close this and come back.")
                                        : t("This can take a little while. You can close this and come back.")}
                                </p>
                            )}
                            {step && (
                                <>
                                    <QuestionsProgress step={step} centred className="mt-4 w-full max-w-xs" />
                                    <p className="mt-3 text-sm text-slate-500 dark:text-slate-300 max-w-sm text-center text-balance">
                                        {t("Each question is checked before you see it, and one that fails is replaced. You can leave and come back.")}
                                    </p>
                                </>
                            )}
                            {/* With no thinking either, the work waits its turn behind another. */}
                            {generating === 'timeout' && !loadingModel && !step && charCount === 0 && (
                                <p className="mt-3 text-sm text-slate-500 dark:text-slate-300 max-w-sm text-center">
                                    {thinkingChars > 0
                                        ? t("Working out good questions can take a couple of minutes on a hard topic. You can close this and come back.")
                                        : t("This can take a little while. You can close this and come back.")}
                                </p>
                            )}
                        </div>
                    )}

                    {error && !submitted && (
                        <div className="flex flex-col items-center justify-center py-12 text-center px-4">
                            {uncheckedOnly
                                ? <Info className="w-10 h-10 text-slate-500 dark:text-slate-400 mb-3" aria-hidden="true" />
                                : <AlertTriangle className="w-10 h-10 text-amber-500 mb-3" />}
                            <p className="text-slate-600 dark:text-slate-300">{error}</p>

                            {rawOutput && (
                                <Button variant="quiet" size="sm" className="mt-3" onClick={() => setShowRawOutput(!showRawOutput)} aria-expanded={showRawOutput}>
                                    {showRawOutput ? t("Hide Raw Output") : t("See Raw Output")}
                                </Button>
                            )}

                            {showRawOutput && rawOutput && (
                                <div className="mt-4 w-full p-4 bg-slate-100 dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 text-start overflow-auto max-h-[30vh]">
                                    <pre className="text-xs text-slate-800 dark:text-slate-300 whitespace-pre-wrap font-mono">
                                        {rawOutput}
                                    </pre>
                                </div>
                            )}
                        </div>
                    )}

                    {questionPhase && (
                        <div>
                            {(() => {
                                const q = questions[currentQ];
                                return (
                                    // Explain on the question's words before Submit
                                    // too (`SelectionExplain`): it never answers it,
                                    // and the answer is left out of the score.
                                    <div ref={answerArea} {...(() => { const at = questionTopic(q, { nodeId, nodeTitle }); return explainRegion(at.nodeId, at.nodeTitle, 'question', { unanswered: true, uncounted: !awaitingReply, item: currentQ }); })()} data-explainable="">
                                        {/* The flag is on the counter line above. */}
                                        <div className="flow-root mb-4">
                                            <div className="text-slate-800 dark:text-slate-100 font-medium">
                                                <QuestionStem content={q.question} nodeId={nodeId} surface="mastery-check" media={q.media} mediaSize="review" />
                                            </div>
                                        </div>

                                        {/* Keyed on the question so moving on remounts the
                                            input instead of handing one question's editor the
                                            next question's value. */}
                                        {currentReport ? (
                                            <p className="text-sm text-slate-600 dark:text-slate-400">{reportedLine(t, currentReport)}</p>
                                        ) : (
                                            <>
                                                <AnswerInput
                                                    key={currentQ}
                                                    question={q}
                                                    value={answers[currentQ] || ''}
                                                    onChange={(answer) => handleAnswer(currentQ, answer)}
                                                    // Sent with no reply yet: what is on
                                                    // screen is what Submit sends again.
                                                    disabled={awaitingReply}
                                                    onSubmit={answerOnEnter}
                                                    autoFocus={typeOn}
                                                />
                                                {answerHint(q, forgiveSpelling) && (
                                                    <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{t(answerHint(q, forgiveSpelling)!)}</p>
                                                )}
                                            </>
                                        )}

                                        {/* Hitting an unfamiliar term mid-gate is the moment
                                            people leave to go and search. Say where the answer
                                            is coming from instead — the gate stays a real
                                            assessment, and nobody has to guess whether guessing
                                            is a dead end. */}
                                        {!currentReport && (
                                            <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
                                                {t("Answer your best guess — after you submit, every missed question comes with a full explanation and a video link.")}
                                            </p>
                                        )}
                                    </div>
                                );
                            })()}
                        </div>
                    )}

                    {submitted && shownResult && (() => { const result = shownResult; return (
                        <div ref={resultFocus.ref} tabIndex={-1} className="pb-2 outline-none">
                            <div className="text-center">
                                {result.tooFew ? (
                                    <>
                                        <div className="mt-4 inline-flex items-center justify-center w-16 h-16 rounded-full bg-fill mb-4">
                                            <Info className="w-8 h-8 text-secondary" aria-hidden="true" />
                                        </div>
                                        <p className="text-normal">
                                            {t("Too few questions are left once the reported ones are taken out, so this can't count as a mastery check.")}
                                        </p>
                                        {/* A report filed after a pass: the server
                                            completed the topic with the pass, and a
                                            report does not undo that. */}
                                        {(retake || completedHere) && (
                                            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                                                {t("The topic stays completed.")}
                                            </p>
                                        )}
                                    </>
                                ) : (
                                    <>
                                        <CheckRing results={ringResults} passed={result.passed} start={ringStart} dialog={dialogRef} body={bodyRef}>
                                            {!result.passed && !completedHere && (
                                                // Two short lines that fit inside the ring in every language.
                                                <p className="relative">
                                                    <span className="block text-base group-data-[wide]:text-lg font-bold leading-6 group-data-[wide]:leading-6 text-strong">{t("{{n}} more", { n: num(moreToPass(result)) })}</span>{' '}
                                                    <span className="block text-caption text-secondary">{t("to pass")}</span>
                                                </p>
                                            )}
                                        </CheckRing>
                                        <h3 className="mt-3 text-xl font-bold text-strong">
                                            {result.passed ? t("Mastery check passed") : t("Not yet mastered")}
                                        </h3>
                                        <p className="mt-1 text-body text-normal">
                                            {t("You scored {{score}}/{{total}} ({{round}}%)", { score: result.score, total: result.total, round: Math.round((result.score / result.total) * 100) })}
                                        </p>
                                        <p className="mt-0.5 text-help text-secondary">
                                            {!result.passed
                                                ? t("You need at least {{round}}% to pass this mastery check.", { round: Math.round(result.passThreshold * 100) })
                                                : retake
                                                    ? t("You proved it again. The topic stays completed.")
                                                    : result.completed
                                                        ? t("You proved it. This topic is marked completed.")
                                                        : t("You proved it. This topic will be marked completed.")}
                                        </p>
                                        {!result.passed && (retake || completedHere) && (
                                            <p className="mt-1 text-help text-secondary">
                                                {t("The topic stays completed. This score goes into its mastery estimate.")}
                                            </p>
                                        )}
                                        {/* What a first pass changed there: the topic was on the
                                            map before it. Left the way Continue leaves, so the
                                            topic is finished before the Atlas opens. */}
                                        {result.passed && result.filledOnAtlas && onShowOnAtlas && (
                                            <p className="mt-2 text-help">
                                                <TextLink name="atlas" onClick={() => { leave(); onShowOnAtlas(); }}>
                                                    {t("This topic is now filled in on your Atlas")}
                                                </TextLink>
                                            </p>
                                        )}
                                    </>
                                )}
                                {/* The score counts fewer than were answered: why, once. */}
                                {!result.tooFew && unmarkedCount > 0 && (
                                    <p className="text-help text-secondary mt-3">
                                        {t("{{count}} answers could not be marked because the AI model could not be reached, so they are left out of the score.", { count: unmarkedCount })}
                                    </p>
                                )}
                                {!result.tooFew && reportedCount > 0 && (
                                    <p className="text-help text-secondary mt-3">
                                        {t("{{count}} questions you reported as wrong are left out.", { count: reportedCount })}
                                    </p>
                                )}
                                {!result.tooFew && helpedCount > 0 && (
                                    <p className="text-help text-secondary mt-3">
                                        {t("{{count}} answers came after you used Explain on their question, so they are left out of the score.", { count: helpedCount })}
                                    </p>
                                )}
                            </div>

                            {/* Even on a pass, a few answers may be wrong — surface them
                                with the correct answer + explanation so the learner leaves
                                the mastery check having closed the gaps, not just cleared it. */}
                            {questions.length > 0 && Object.keys(answerResults).length > 0 && (() => {
                                const wrongCount = questions.filter((_, i) => answerResults[i] && !answerResults[i].correct && !answerResults[i].unmarked && !isReported(i)).length;
                                return (
                                    <div className="mt-6 text-start">
                                        <h4 className="text-help font-semibold text-strong mb-3">
                                            {t("Review Answers")}
                                            {wrongCount > 0 && (
                                                <span className="ms-2 font-normal text-secondary">
                                                    {t("· {{wrongCount}} to revisit", { wrongCount })}
                                                </span>
                                            )}
                                        </h4>
                                        <div className="space-y-3">
                                            {/* The missed ones first; within each group, the order
                                                asked. A row reported here keeps its place. A question
                                                reported before Submit was never graded and is not
                                                read back. */}
                                            {reviewOrder.map(i => ({ q: questions[i], i })).map(({ q, i }) => (
                                                <AnswerReviewItem
                                                    key={i}
                                                    question={q}
                                                    answer={answers[i] || defaultAnswer(q)}
                                                    correct={answerResults[i]?.correct ?? false}
                                                    partial={answerResults[i]?.partial}
                                                    unmarked={answerResults[i]?.unmarked}
                                                    explanation={answerResults[i]?.explanation}
                                                    run={answerResults[i]?.run}
                                                    nodeId={nodeId}
                                                    nodeTitle={nodeTitle}
                                                    projectName={projectName}
                                                    projectId={projectId}
                                                    surface="mastery-check-review"
                                                    report={(
                                                        <ReportItem
                                                            itemRef={questionRef(q)}
                                                            surface="mastery_check"
                                                            shown={{ answer: answers[i] || defaultAnswer(q), correct: !!answerResults[i]?.correct }}
                                                            listed
                                                        />
                                                    )}
                                                />
                                            ))}
                                        </div>
                                    </div>
                                );
                            })()}
                        </div>
                    ); })()}
                </div>

                {/* Every phase's way on sits in the foot, outside the scroll: a
                    result with a long "Review answers" list put Continue and
                    Retry below the window, as the questions once did Submit. */}
                {submitted && shownResult && (
                    <DialogFooter inset="px-6" className="flex-nowrap">
                        {shownResult.passed ? (
                            <Button
                                variant="primary"
                                // The same way out as the X and Escape (`leave`):
                                // a retake has nothing to finish.
                                onClick={leave}
                            >
                                {t("Continue")}
                            </Button>
                        ) : (
                            <>
                                {/* The pair of a check that could not start, below:
                                    one way past the topic and a new draw, in one row
                                    on a phone, long labels breaking inside their own
                                    button. Going back to study is the X and Escape;
                                    it is a button only where there is no way past
                                    (the topic is already completed). */}
                                {wayPast ?? (
                                    <Button variant="quiet" wrap className="me-auto self-stretch" onClick={leave}>
                                        {t("Study more")}
                                    </Button>
                                )}
                                <Button
                                    variant="primary"
                                    wrap
                                    className="self-stretch"
                                    // A fresh draw, never the same ten with their
                                    // answer keys just shown on the review screen.
                                    onClick={() => setDrawSeq(s => s + 1)}
                                >
                                    {t("Retry the mastery check")}
                                </Button>
                            </>
                        )}
                    </DialogFooter>
                )}

                {/* A check that could not start: at most two ways on, a fresh
                    try and ONE way past the topic, so a learner with no AI is
                    never stuck (done without the check where the check is
                    advice, else Skip topic). Close is the X and Escape. A node
                    that is not a topic gets no Try again: it would refuse again.
                    The way past does something, so it is an outlined button
                    beside Try again, not a quiet one: with no edge it read as a
                    caption. The pair keeps ONE row on a phone: the row does not
                    wrap, Try again keeps its width, and the way past gives up
                    width and breaks its label over two lines inside its own
                    edge ("Als klaar markeren zonder toets" does not fit beside
                    "Opnieuw proberen" at 390px). Both stretch to one height.
                    Try again is capped at 60% of the row, so at a large text
                    size it wraps too rather than push the row off the side. */}
                {error && !submitted && ((!uncheckedOnly && !notTopic) || wayPast) && (
                    <DialogFooter inset="px-6" className="flex-nowrap">
                        {wayPast}
                        {!uncheckedOnly && !notTopic && (
                            <Button variant="primary" wrap className="shrink-0 max-w-[60%] only:max-w-full self-stretch" onClick={() => setDrawSeq(s => s + 1)}>
                                {t("Try again")}
                            </Button>
                        )}
                    </DialogFooter>
                )}

                {questionPhase && (
                    <div className="flex-shrink-0 px-6 py-3 border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50">
                        {/* Navigation lives in the fixed footer rather than at the
                            end of the scrolling question, so Previous / Next are
                            always in the same spot and always reachable — on a
                            phone a four-option question would otherwise push
                            Submit below the fold. */}
                        {/* The dialog covers the line under the header, so it
                            says itself why Submit is greyed out. */}
                        {down || unreached ? <UncheckedNote why={down ? 'down' : unreached || 'lost'} many className="mb-2" /> : submitError && (
                            <p role="alert" className="mb-2 text-sm text-amber-800 dark:text-amber-200">
                                {submitError}
                            </p>
                        )}
                        {/* One row: the ways out of the check are tertiary, so
                            they take its START at the row's own size, and
                            Previous / Next hold the end. A smaller button
                            tucked under the row reads as an afterthought. */}
                        <div className="flex flex-wrap items-center gap-2">
                            {offerSkip && (
                                <Button variant="quiet" onClick={onSkip} disabled={submitting}>
                                    {t("Skip topic")}
                                </Button>
                            )}
                            {offerMarkAnyway && (
                                <Button variant="quiet" onClick={onMarkAnyway} disabled={submitting}>
                                    {t("Mark done without the check")}
                                </Button>
                            )}
                            <div className="ms-auto flex gap-2">
                                <Button onClick={() => goTo(Math.max(0, currentQ - 1))} disabled={currentQ === 0 || submitting}>
                                    {t("Previous")}
                                </Button>
                                {currentQ < questions.length - 1 ? (
                                    <Button variant="primary" onClick={() => goTo(currentQ + 1)} disabled={submitting}>
                                        {t("Next")}
                                    </Button>
                                ) : nothingLeft ? (
                                    <Button variant="primary" onClick={onClose}>
                                        {t("Close")}
                                    </Button>
                                ) : (
                                    <Button variant="primary" onClick={handleSubmit} disabled={!allAnswered || down} busy={submitting}>
                                        {submitting ? t("Checking the answer…") : t("Submit mastery check")}
                                    </Button>
                                )}
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
