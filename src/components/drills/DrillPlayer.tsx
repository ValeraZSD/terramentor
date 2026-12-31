import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import MathText from '../MathText';
import type { DrillItem, DrillMode, DrillRoundResult, DrillSpec } from '../../types';
import { useStore } from '../../store';
import { DRILL_TIME_SCALES, answersMatch, buildOptions, closedOptionSet, drillBarFill, drillItemKey, drillTimeSummary, itemSeconds, shuffle, type DrillTimeScale } from './parseDrill';
import ReportItem, { FLAG_FLOAT_SM, ReportLink, ReportScope, reportedLine } from '../ui/ReportItem';
import { cardRef, drillRef } from '../../utils/itemReports';
import { useItemReports } from '../../utils/itemReportStore';
import { Check, Info, X, Loader2, RotateCcw, Target, Timer, Trophy } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useConfirmPress } from '../../hooks/useConfirmPress';
import { usePointerVerb } from '../../utils/platform';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { Button } from '../ui/Button';
import { UncheckedNote } from '../AnswerNotes';
import { gotNoAnswer, serverDown } from '../../utils/serverReach';
import { useServerDown } from '../../hooks/useServerDown';
import { useArrivalFocus } from '../../hooks/useArrivalFocus';
import { focusIsLost } from '../../utils/a11y';
import ProgressBar from '../ui/ProgressBar';
import { SegmentedControl } from '../ui/SegmentedControl';
import CardMedia, { CardAudioProvider, parseCardMedia } from '../CardMedia';
import { explainRegion } from '../../utils/lessonSelection';
import { useExplainHelp } from '../../hooks/useExplainHelp';
import { ownDirection } from '../../utils/direction';
import { useAnswerClock } from '../../hooks/useAnswerClock';
import type { AnswerTiming } from '../../utils/answerClock';

interface Props {
    spec: DrillSpec;
    /** Reports every COMPLETED round (full or missed-only) so the container can
     *  record mastery for full rounds. */
    onRoundComplete?: (result: DrillRoundResult) => void;
    /** Closes the surface the drill is playing in. The results screen needs it:
     *  a drill that is over has to offer the way out, not just the way round
     *  again. */
    onDone?: () => void;
}

/** One graded answer within the current round. */
interface Answered { itemIndex: number; given: string; correct: boolean; timing?: AnswerTiming; }

type Phase = 'intro' | 'playing' | 'results';

/**
 * The native drill loop — the fixed, reliable half of the drill split (the model
 * only supplies the item bank, this renders the game). Three phases: intro (pick
 * mode, start) → playing (prompt → answer → feedback → advance, with an optional
 * per-item countdown) → results (score, per-item review, Again / Only missed /
 * Done). "Only the ones I missed" makes the usual study advice executable;
 * such biased rounds are played but never recorded as mastery evidence.
 */
export default function DrillPlayer({ spec, onRoundComplete, onDone }: Props) {
    const { t } = useTranslation();
    const num = useNumberFormat();
    const pointerVerb = usePointerVerb();
    const bank = spec.items;
    // An item the learner reports as wrong leaves the drill: it is not dealt
    // into a round, and a round it was answered in is scored without it here
    // and on the server. A card's item is the card (`card:<id>`).
    const refOf = useCallback((item: DrillItem) => (item.cardId
        ? cardRef(item.cardId)
        : drillRef(spec.nodeId, spec.key, drillItemKey(item))), [spec.nodeId, spec.key]);
    const reports = useItemReports(s => s.byRef);
    const isOut = useCallback((i: number) => {
        const ref = bank[i] ? refOf(bank[i]) : null;
        return !!(ref && reports[ref]);
    }, [bank, refOf, reports]);
    useEffect(() => {
        const refs = bank.map(refOf).filter((r): r is string => !!r);
        if (refs.length) void useItemReports.getState().load(refs);
    }, [bank, refOf]);
    const dealable = bank.map((_, i) => i).filter(i => !isOut(i));
    const roundSize = Math.min(spec.target?.count || dealable.length, dealable.length);
    // The drill's own number, as the model wrote it; what one item actually
    // gets (`seconds`, below) also depends on the mode, the answer and the
    // learner's scale.
    const baseSeconds = spec.target?.secondsPerItem ?? null;
    const timeScale = useStore(s => s.drillTimeScale);
    const setTimeScale = useStore(s => s.setDrillTimeScale);
    const bothModes = spec.modes.includes('choice') && spec.modes.includes('type');

    const [phase, setPhase] = useState<Phase>('intro');
    const [mode, setMode] = useState<DrillMode>(spec.modes[0] ?? 'choice');
    // Indices into `bank` for this round, in play order.
    const [order, setOrder] = useState<number[]>([]);
    const [pos, setPos] = useState(0);
    const [answered, setAnswered] = useState<Answered[]>([]);
    // Whether this round is the full bank (recordable) or a missed-only retry.
    const [fullRound, setFullRound] = useState(true);
    // An item left unmarked (Skip): the round answered only part of what it
    // dealt, so it is not evidence for the topic, however the rest went.
    const [skippedOne, setSkippedOne] = useState(false);
    // Explain pressed on an item before its answer (`useExplainHelp`): the
    // round is practice, not evidence, as with a skip.
    const [helpedOne, setHelpedOne] = useState(false);
    const itemArea = useRef<HTMLDivElement>(null);
    const [startedAt, setStartedAt] = useState(0);
    // Each item's time on screen and to answer (`utils/answerClock.ts`), read
    // when it is answered and sent with the round.
    const clock = useAnswerClock(phase === 'playing' ? `${startedAt}:${pos}` : null);
    const answerTiming = useRef<AnswerTiming | null>(null);

    // Per-item interaction state.
    const [typed, setTyped] = useState('');
    const [checking, setChecking] = useState(false);
    const [feedback, setFeedback] = useState<{ correct: boolean; given: string; note?: string } | null>(null);
    const [remaining, setRemaining] = useState<number | null>(null);
    // The report dialog is up: the clock holds where it is (time spent saying
    // what is wrong with an item is not time to answer it).
    const [asking, setAsking] = useState(false);
    // A typed check got no answer from the computer: unmarked, the clock holds
    // and Check reads Try again, until a check is answered or the item changes.
    // `down`: pressed while the computer was known gone, so nothing was sent.
    // A lost or greyed check clears when the computer answers again.
    const [unreached, setUnreached] = useState<false | 'down' | 'lost' | 'slow'>(false);
    const down = useServerDown();
    useEffect(() => { if (!down) setUnreached(u => (u === 'slow' ? u : false)); }, [down]);
    // A typed check the server answered without a verdict (its model could
    // not be reached, or could not tell): a drill is practice, so nothing is
    // marked and no miss is written. The answer stays typed, the clock holds
    // and Check reads Try again (the feed's rule). Holds the line that says why.
    const [unmarked, setUnmarked] = useState<string | null>(null);
    useEffect(() => { setUnmarked(null); }, [phase, pos, order]);
    const remainingRef = useRef<number | null>(null);

    const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const tick = useRef<ReturnType<typeof setInterval> | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);
    /** Which typed check is the live one: each check and each advance moves it on. */
    const checkSeq = useRef(0);

    const clearTimers = useCallback(() => {
        if (advanceTimer.current) { clearTimeout(advanceTimer.current); advanceTimer.current = null; }
        if (tick.current) { clearInterval(tick.current); tick.current = null; }
    }, []);
    useEffect(() => clearTimers, [clearTimers]);

    const currentItem = order.length ? bank[order[pos]] : null;
    // A CLASSIFICATION drill answers every item from one small vocabulary
    // ("approaching or receding?"). There the buttons must not move between
    // questions — see closedOptionSet. Everything else keeps the per-item
    // shuffle, where a fixed order would be learnable.
    const closedSet = useMemo(() => closedOptionSet(bank), [bank]);
    // Shuffled once per ROUND, not per item and not fixed forever: stability is
    // owed inside a round, and a permanent order would be memorised across them.
    const [roundOptions, setRoundOptions] = useState<string[]>([]);
    const options = useMemo(
        () => {
            if (mode !== 'choice' || !currentItem) return [];
            if (closedSet) return roundOptions.length ? roundOptions : closedSet;
            return buildOptions(currentItem, bank);
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [currentItem, mode, pos, closedSet, roundOptions],
    );
    // A card with nothing of its kind to stand beside (its pool is empty) is
    // asked typed, never as one button holding the answer.
    const itemMode: DrillMode = mode === 'choice' && currentItem && options.length < 2 ? 'type' : mode;
    const seconds = itemSeconds(baseSeconds, itemMode, currentItem?.answer ?? '', timeScale);

    const startRound = (indices: number[], full: boolean) => {
        clearTimers();
        if (closedSet) setRoundOptions(shuffle(closedSet));
        setOrder(indices);
        setFullRound(full);
        setSkippedOne(false);
        setHelpedOne(false);
        setPos(0);
        setAnswered([]);
        setTyped('');
        setFeedback(null);
        setChecking(false);
        setAsking(false);
        setStartedAt(Date.now());
        setPhase('playing');
    };

    const begin = () => startRound(shuffle(dealable).slice(0, roundSize), true);

    const finishRound = useCallback((all: Answered[], full: boolean) => {
        clearTimers();
        setAnswered(all);
        setPhase('results');
        // Reported during the round: not part of its score, and named per item
        // so a report filed later can take one out on the server too.
        const kept = all.filter(a => !isOut(a.itemIndex));
        // Every item reported: nothing was scored, so it is not a round (the
        // launcher would show 0/0 as the last full one).
        if (kept.length) onRoundComplete?.({
            correct: kept.filter(a => a.correct).length,
            total: kept.length,
            full,
            seconds: Math.round((Date.now() - startedAt) / 1000),
            items: kept.map(a => ({ k: drillItemKey(bank[a.itemIndex]), c: a.correct })),
            responses: kept.map(a => a.given),
            timings: kept.map(a => a.timing ?? null),
        });
    }, [clearTimers, onRoundComplete, startedAt, isOut, bank]);

    /** On to the next item, or the results; `entry` is the answer, none for a
     *  reported item or one left unmarked (`skipped`). */
    const advance = useCallback((entry: Answered | null, skipped = false) => {
        // A typed check still out is for the item being left (`gradeType`).
        checkSeq.current++;
        const next = entry ? [...answered, { ...entry, ...(answerTiming.current ? { timing: answerTiming.current } : {}) }] : answered;
        answerTiming.current = null;
        const partial = skippedOne || skipped || helpedOne;
        if (skipped) setSkippedOne(true);
        if (pos + 1 >= order.length) {
            finishRound(next, fullRound && !partial);
            return;
        }
        setAnswered(next);
        setPos(pos + 1);
        setTyped('');
        setFeedback(null);
        setChecking(false);
        setAsking(false);
    }, [answered, pos, order.length, fullRound, skippedOne, helpedOne, finishRound]);
    useExplainHelp(itemArea, () => { if (phase === 'playing' && !feedback) setHelpedOne(true); });

    const currentRef = currentItem ? refOf(currentItem) : null;
    const currentOut = !!(currentRef && reports[currentRef]);
    const onAsking = (open: boolean) => {
        setAsking(open);
        if (open) {
            // A correct choice was about to move on by itself: not under the dialog.
            if (advanceTimer.current) { clearTimeout(advanceTimer.current); advanceTimer.current = null; }
            return;
        }
        // Closed without a report: that move on happens now.
        const filed = !!(currentRef && useItemReports.getState().byRef[currentRef]);
        if (!filed && feedback?.correct && itemMode === 'choice') {
            const entry = { itemIndex: order[pos], given: feedback.given, correct: true };
            advanceTimer.current = setTimeout(() => advance(entry), 650);
        }
    };

    // Record a graded answer: show feedback, then advance (auto for a correct
    // choice — keep the speed — otherwise wait for the learner to hit Next).
    const grade = useCallback((given: string, correct: boolean) => {
        if (!currentItem) return;
        answerTiming.current ??= clock.read();
        clearTimers();
        setFeedback({ correct, given, note: currentItem.note });
        if (correct && itemMode === 'choice') {
            advanceTimer.current = setTimeout(() => advance({ itemIndex: order[pos], given, correct }), 650);
        }
    }, [currentItem, itemMode, clearTimers, advance, order, pos, clock]);

    // Confirm before grading (Settings → Accessibility): the first press on an
    // option selects it, the second on the same one grades. Keyed by the item
    // on screen, so nothing stays selected into the next one.
    const pick = useConfirmPress<number>(currentItem ? `${pos}:${drillItemKey(currentItem)}` : null);
    const gradeChoice = (option: string, idx: number) => {
        if (feedback || checking || !currentItem) return;
        pick.press(idx, () => grade(option, answersMatch(option, currentItem.answer)));
    };

    const gradeType = async () => {
        const given = typed.trim();
        if (!given || feedback || checking || !currentItem) return;
        // Read at Check, not at the verdict: a model's marking is not time to answer.
        answerTiming.current = clock.read();
        if (answersMatch(given, currentItem.answer)) { grade(given, true); return; }
        // The computer is known gone: nothing is sent, the note says why, and
        // the answer stays typed (the key's own words still check here).
        if (serverDown()) { setUnreached('down'); return; }
        // Not an exact match — let the AI grader judge meaning (a drill is retrieval
        // practice, not spelling). A check the computer never answered gives no
        // verdict; a refusal from the server falls back to the local one.
        // The item can be reported and left (its Next) while the grader is
        // still out: a verdict that comes back after that belongs to the item
        // the learner left, never to the one now on screen.
        const mine = ++checkSeq.current;
        setChecking(true);
        try {
            const q = `${currentItem.context || spec.promptLabel || 'What is the answer for'}: ${currentItem.prompt}`;
            const res = await api.checkAnswer(q, currentItem.answer, given, { nodeId: spec.nodeId });
            if (checkSeq.current !== mine) return;
            setUnreached(false);
            if (res.graded === false && !res.correct) {
                setUnmarked(res.unsure && res.explanation ? res.explanation : t("The AI model could not be reached, so this answer was not marked. Try again."));
                return;
            }
            setUnmarked(null);
            grade(given, !!res.correct);
        } catch (err) {
            // No verdict from the checker (no answer from the computer, or our
            // own timeout with the computer there): none is made up; the answer
            // stays typed and the clock held until Try again (`unreached`).
            const lost = await gotNoAnswer(err);
            if (checkSeq.current !== mine) return;
            // So is a 200 whose JSON ends early: its verdict never came whole.
            if (lost || err instanceof SyntaxError) { setUnmarked(null); setUnreached('lost'); return; }
            if ((err as { timedOut?: unknown } | null)?.timedOut === true) { setUnmarked(null); setUnreached('slow'); return; }
            // The server answered with an error: no verdict, nothing marked.
            setUnreached(false);
            // Only the learner's yes to the model is missing: its own sentence.
            if ((err as { data?: { modelPermission?: boolean } } | null)?.data?.modelPermission) { setUnmarked((err as Error).message); return; }
            setUnmarked(t("The AI model could not be reached, so this answer was not marked. Try again."));
        } finally {
            if (checkSeq.current === mine) setChecking(false);
        }
    };

    const nextAfterFeedback = () => {
        if (!feedback) return;
        advance({ itemIndex: order[pos], given: feedback.given, correct: feedback.correct });
    };

    // Per-item countdown (optional). Runs while the current item is unanswered;
    // on expiry the item is auto-graded wrong (hesitation = miss) and revealed.
    //
    // An answer STOPS the clock where it is; it does not clear it. Clearing it
    // (`remaining` → null) would hand the bar to the round's progress for the
    // feedback beat, so on a press the countdown would snap to 0% on the first
    // item, lurch to 33% on the second, and the label jump back to the full
    // "5s" — a clock that seems to run faster the moment you beat it. The same
    // holds while a typed answer is with the grader: the learner has answered.
    // A new item starts its clock from the top; the report dialog closing
    // resumes it from where it held (declared first: effects run in order).
    useEffect(() => { remainingRef.current = null; setUnreached(false); }, [phase, pos, order]);
    useEffect(() => {
        if (phase !== 'playing' || !currentItem || !seconds) {
            setRemaining(null);
            return;
        }
        if (feedback || checking || asking || currentOut || unreached || unmarked) return;
        const from = remainingRef.current ?? seconds;
        setRemaining(from);
        const startedTick = Date.now();
        tick.current = setInterval(() => {
            const left = from - (Date.now() - startedTick) / 1000;
            remainingRef.current = Math.max(0, left);
            if (left <= 0) {
                if (tick.current) { clearInterval(tick.current); tick.current = null; }
                setRemaining(0);
                grade('', false); // timed out
            } else {
                setRemaining(left);
            }
        }, 100);
        return () => { if (tick.current) { clearInterval(tick.current); tick.current = null; } };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [phase, pos, feedback, checking, seconds, asking, currentOut, unreached, unmarked]);

    // Focus the input on each new type item, and back in it after a check
    // that came back with no verdict (the input was disabled while it ran).
    // Not while the report dialog is open: Enter there would act on the drill
    // behind it. Closing the dialog is not a reason to move focus either; the
    // dialog hands it back to the flag that opened it.
    useEffect(() => {
        if (phase === 'playing' && itemMode === 'type' && !feedback && !checking && !asking) inputRef.current?.focus();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [phase, itemMode, pos, feedback, checking]);

    // For a keyboard and a screen reader the round moves the way the eye
    // does. The verdict takes the focus the graded answer held (a picked
    // option is disabled, so it holds none) and is read out; the next item's
    // first option takes it from there; the results take it at the end. Only
    // when focus is lost, never out of a control the learner moved to, and not
    // while the report dialog is open.
    const verdict = useArrivalFocus<HTMLDivElement>(feedback && !currentOut ? `${pos}:${order.length}:${feedback.correct}` : '');
    const score = useArrivalFocus<HTMLDivElement>(phase === 'results' ? `results:${answered.length}` : '');
    const firstOption = useRef<HTMLButtonElement | null>(null);
    useEffect(() => {
        if (phase !== 'playing' || itemMode !== 'choice' || feedback || asking) return;
        const active = document.activeElement;
        if (focusIsLost(active)) firstOption.current?.focus({ preventScroll: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [phase, itemMode, pos, order, feedback]);

    const waitsForNext = !!feedback && !(feedback.correct && itemMode === 'choice');
    // The box that was typed in is off by now, and focus is on the verdict:
    // Enter goes on, as it checked. A held Enter does not run past the verdict.
    useEffect(() => {
        const box = verdict.ref.current;
        if (!box || !waitsForNext) return;
        const onEnter = (e: KeyboardEvent) => {
            if (e.key === 'Enter' && !e.repeat && e.target === box) { e.preventDefault(); nextAfterFeedback(); }
        };
        box.addEventListener('keydown', onEnter);
        return () => box.removeEventListener('keydown', onEnter);
    });

    // ── Intro ────────────────────────────────────────────────────────────────
    if (phase === 'intro') {
        // What the clock will give, in the mode and scale chosen right now. A
        // typed round's limit grows with each answer, so it is stated as the
        // base plus a rate per letter rather than as one number.
        const time = drillTimeSummary(baseSeconds, mode, timeScale);
        const introTime = !time ? ''
            : time === 'off' ? t("· no time limit")
            : time.perLetter
                ? t("· {{seconds}}s each, plus {{perLetter}}s per letter", { seconds: time.seconds, perLetter: time.perLetter })
                : t("· {{seconds}}s each", { seconds: time.seconds });
        return (
            <div className="text-center py-4">
                <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-accent/10 text-accent-fg">
                    <Target className="h-7 w-7" aria-hidden="true" />
                </div>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">{spec.title ? <MathText content={spec.title} /> : t("Quick practice drill")}</h3>
                {/* THE QUESTION BEING ASKED, before the first item.

                    A drill asks the SAME question of every item and prints only
                    the item — so a round that opens on "Galaxy spectral line
                    shifts to red" over two buttons leaves the learner working
                    out what is being asked while the clock runs. The prompt
                    label is the question; it belongs here, once, where there is
                    time to read it, and it stays above each item as a reminder
                    rather than as news. */}
                {spec.promptLabel && (
                    <p className="mt-2 text-base font-medium text-slate-700 dark:text-slate-200">
                        <MathText content={spec.promptLabel} />
                    </p>
                )}
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    {/* Each extra starts with its own "· ", so a space goes
                        between the pieces ("6 items · 8s each", never "items·"). */}
                    {[
                        t("{{count}} items", { count: roundSize }),
                        introTime,
                        spec.source === 'flashcards' ? t("· from your flashcards") : '',
                    ].filter(Boolean).join(' ')}
                </p>

                {(bothModes || baseSeconds) && (
                    <div className="mt-5 flex flex-col items-center gap-3">
                        {bothModes && (
                            <SegmentedControl
                                label={t("Answer mode")}
                                value={mode}
                                onChange={setMode}
                                options={(['choice', 'type'] as DrillMode[]).map(m => ({
                                    value: m,
                                    label: m === 'choice' ? t("Multiple choice") : t("Type the answer"),
                                }))}
                            />
                        )}
                        {/* THE CLOCK IS THE LEARNER'S TO SET, before it runs. A
                            learner who types slowly, or hunts for letters on an
                            unfamiliar keyboard, ran out of time on every typed
                            item; practice loses nothing by a longer limit, so it
                            can be doubled, tripled or switched off here, and the
                            choice is kept for the next drill. Only on a timed
                            drill: an untimed one has nothing to stretch. */}
                        {baseSeconds ? (
                            // The caption carries "time", so the segments stay
                            // short enough for one row on a phone in every
                            // language ("Обычное время" in all four wrapped).
                            <div className="flex flex-col items-center gap-1.5">
                                <span className="text-sm text-slate-500 dark:text-slate-400" aria-hidden="true">{t("Time per item")}</span>
                                <SegmentedControl<DrillTimeScale>
                                    label={t("Time per item")}
                                    value={timeScale}
                                    onChange={setTimeScale}
                                    options={DRILL_TIME_SCALES.map(s => ({
                                        value: s,
                                        label: s === '1' ? t("Normal")
                                            : s === 'off' ? t("Off")
                                            : t("×{{n}}", { n: Number(s) }),
                                    }))}
                                />
                            </div>
                        ) : null}
                    </div>
                )}

                <div className="mt-6">
                    {/* Every item reported: nothing is left to deal. */}
                    <Button variant="primary" onClick={begin} disabled={roundSize === 0}>
                        {t("Start drill")}
                    </Button>
                </div>
            </div>
        );
    }

    // ── Results ──────────────────────────────────────────────────────────────
    if (phase === 'results') {
        // Scored without the items reported, during the round or since.
        const kept = answered.filter(a => !isOut(a.itemIndex));
        const correct = kept.filter(a => a.correct).length;
        const total = kept.length;
        const pct = total ? Math.round((correct / total) * 100) : 0;
        const missed = kept.filter(a => !a.correct);
        const strong = pct >= 80;
        return (
            <div className="py-2">
                <div ref={score.ref} tabIndex={-1} className="text-center outline-none">
                    <div className={`mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl ${strong
                        ? 'bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300'
                        : 'bg-amber-100 text-amber-600 dark:bg-amber-900/30 dark:text-amber-300'}`}
                    >
                        <Trophy className="h-7 w-7" aria-hidden="true" />
                    </div>
                    <p className="text-3xl font-bold text-slate-900 dark:text-white tabular-nums">{correct}<span className="text-slate-500 dark:text-slate-400">/{total}</span></p>
                    <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t("{{pct}}% correct", { pct })}{!fullRound ? ` ${t("· review round (not scored)")}` : skippedOne ? ` ${t("· an answer was skipped (not scored)")}` : helpedOne ? ` ${t("· Explain was used (not scored)")}` : ''}</p>
                </div>

                <ul className="mt-5 max-h-52 overflow-y-auto space-y-1.5 pe-1">
                    {answered.map((a, i) => {
                        const item = bank[a.itemIndex];
                        const out = isOut(a.itemIndex);
                        return (
                            <li key={i} className={`relative flex items-start gap-2 rounded-lg ps-3 pe-1 py-1 text-sm ${out
                                ? 'bg-slate-50 dark:bg-slate-900/40'
                                : a.correct
                                ? 'bg-emerald-50 dark:bg-emerald-900/15'
                                : 'bg-red-50 dark:bg-red-900/15'}`}
                            >
                                {a.correct
                                    ? <Check className="mt-2 h-4 w-4 shrink-0 text-emerald-500" aria-hidden="true" />
                                    : <X className="mt-2 h-4 w-4 shrink-0 text-red-500" aria-hidden="true" />}
                                {/* The tick and the colour, in words. */}
                                <span className="sr-only">{a.correct ? t("Correct") : t("Not quite")}{' '}</span>
                                <span className="flow-root min-w-0 flex-1 py-1 text-slate-700 dark:text-slate-200">
                                    {/* The flag floats in the row's corner: as a
                                        column, its "Written by AI" mark narrowed
                                        every line of a long prompt. */}
                                    <ReportItem
                                        itemRef={refOf(item)}
                                        surface="drill"
                                        shown={{ answer: a.given || undefined, correct: a.correct }}
                                        listed
                                        className={FLAG_FLOAT_SM}
                                    />
                                    <span className="font-medium"><MathText content={item.prompt} /></span>
                                    <span className="text-slate-500 dark:text-slate-400"> → </span>
                                    <MathText content={item.answer} />
                                    {!a.correct && a.given && (
                                        <span className="text-red-500 dark:text-red-400"> {t("(your answer: {{answer}})", { answer: a.given })}</span>
                                    )}
                                </span>
                            </li>
                        );
                    })}
                </ul>

                {/* WHAT TO DO NEXT DEPENDS ON WHAT JUST HAPPENED, and there is
                    always a way out. Offering `Again` in the accent beside a
                    greyed-out `Only the 0 I missed` would make a perfect round's
                    loudest control "do that again", with closing meaning a hunt
                    for the ✕ in the title row. A round with everything right is FINISHED; the
                    round that asks to be repeated is the one with misses in it,
                    and then only the misses are worth repeating. So the primary
                    is Done when nothing was missed and the missed-only retry
                    when something was, `Again` is the quiet third either way,
                    and the disabled button is gone rather than greyed. */}
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                    {missed.length > 0 && (
                        <Button variant="primary" onClick={() => startRound(shuffle(missed.map(a => a.itemIndex)), false)}>
                            {t("Only the {{length}} I missed", { count: missed.length, length: missed.length })}
                        </Button>
                    )}
                    {onDone && (
                        <Button variant={missed.length === 0 ? 'primary' : 'quiet'} onClick={onDone}>
                            {t("Done")}
                        </Button>
                    )}
                    <Button onClick={begin}>
                        {t("Again")}
                    </Button>
                </div>
            </div>
        );
    }

    // ── Playing ──────────────────────────────────────────────────────────────
    if (!currentItem) return null;
    const barPct = drillBarFill(seconds, remaining, pos, order.length);

    // Length-adaptive layout. A drill is meant for short, atomic items (Peru→Lima),
    // where a big centred headline reads as a flashcard. But the model sometimes
    // hands us a sentence-long prompt or paragraph options; a fixed 5xl headline and
    // centred pills turn that into a wall. So shrink the prompt type as it grows and,
    // once options get long, switch them from centred pills to left-aligned, lettered
    // rows that actually read as choices.
    // Measure RENDERED length, not raw markup — `$\frac{d}{dx}e^{x}$` is 20 raw
    // chars but renders about 7 glyphs wide; counting the LaTeX would demote a
    // compact formula to the small-type layout. Strip math delimiters, reduce
    // backslash commands to ~1 glyph, and drop grouping braces before counting.
    const visibleLen = (s: string) => s
        .replace(/\$\$?/g, '')
        .replace(/\\[a-zA-Z]+/g, 'x')
        .replace(/[{}^_]/g, '')
        .length;
    const promptLen = visibleLen(currentItem.prompt);
    const promptMedia = currentItem.media ? parseCardMedia(currentItem.media).front : [];
    const promptLong = promptLen > 120;
    const promptSize =
        promptLen <= 24 ? 'text-4xl sm:text-5xl'
        : promptLen <= 60 ? 'text-3xl sm:text-4xl'
        : promptLen <= 120 ? 'text-2xl sm:text-3xl'
        : 'text-xl sm:text-2xl';
    const longOptions = options.some(o => visibleLen(o) > 28);

    return (
        // One item on screen: its flag and the line under "Not quite" open the
        // same dialog (and the flag's `onAsking` holds the clock for both).
        <ReportScope>
            {/* Explain on the item's words (`SelectionExplain`), before the
                answer too: then it never answers it, and the round is not scored. */}
            <div ref={itemArea} className="relative py-1" data-explainable=""
                {...explainRegion(spec.nodeId, spec.nodeTitle ?? '', 'question', { unanswered: !feedback, uncounted: !feedback })}>
                {/* The verdict, said: there from the first item, so the words
                    are a change a screen reader reads, emptied for the next. */}
                <p className="sr-only" role="status">
                    {feedback && !currentOut ? (feedback.correct ? t("Correct") : (feedback.given ? t("Not quite") : t("Time!"))) : ''}
                </p>
                <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
                    <span dir="ltr" className="tabular-nums">{pos + 1} / {order.length}</span>
                    {seconds && (
                        <span className="inline-flex items-center gap-1 tabular-nums">
                            <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                            {t("{{seconds}}s", { seconds: num(Math.ceil(remaining ?? seconds)) })}
                        </span>
                    )}
                </div>
                <ProgressBar value={barPct} size="sm" motion={seconds ? 'linear' : 'smooth'} decorative className="mt-1" />

                {/* The item: its label and prompt, with the flag at its top end
                    on a row of its own. Laid over the prompt, a "Written by AI"
                    beside the flag ran into a large prompt's first line. */}
                <div>
                    <div className="mt-2 flex justify-end">
                        <ReportItem
                            key={currentRef ?? pos}
                            itemRef={currentRef}
                            surface="drill"
                            shown={feedback ? { answer: feedback.given || undefined, correct: feedback.correct } : undefined}
                            hideKey={!feedback}
                            onOpenChange={onAsking}
                        />
                    </div>
                    {/* A card's own task line ("de или het?") is its question;
                        the drill's generic label only stands in when it has none. */}
                    {(currentItem.context || spec.promptLabel) && (
                        <p className={`mt-1 text-xs font-semibold text-slate-500 dark:text-slate-400 ${promptLong ? 'text-start' : 'text-center'}`}><MathText content={currentItem.context || spec.promptLabel || ''} /></p>
                    )}
                    <div data-explain-unit="" className={`mt-2 ${promptMedia.length ? 'mb-3' : 'mb-5'} font-semibold text-slate-900 dark:text-white break-words ${promptSize} ${promptLong ? 'text-start leading-snug' : 'text-center leading-tight'}`}>
                        <MathText content={currentItem.prompt} />
                    </div>
                    {/* A listening card's sound IS the question: played as the
                        item opens, as in a review, with its button to replay. */}
                    {promptMedia.length > 0 && (
                        <CardAudioProvider key={`${pos}:${currentRef ?? ''}`} items={promptMedia.filter(m => m.kind === 'audio')} autoPlay>
                            <CardMedia media={promptMedia} className="mb-5" />
                        </CardAudioProvider>
                    )}
                </div>

                {currentOut ? (
                    // Reported: out of this round. What happened, and the way on.
                    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40 p-3">
                        <div className="flex items-center justify-between gap-3">
                            <p className="text-sm text-slate-600 dark:text-slate-300">{reportedLine(t, reports[currentRef!] ?? null)}</p>
                            <Button variant="primary" onClick={() => advance(null)}>
                                {pos + 1 >= order.length ? t("See results") : t("Next")}
                            </Button>
                        </div>
                    </div>
                ) : itemMode === 'choice' ? (
                    <div className={longOptions ? 'grid grid-cols-1 gap-2' : 'grid grid-cols-1 sm:grid-cols-2 gap-2'}>
                        {options.map((option, idx) => {
                            const isAnswer = answersMatch(option, currentItem.answer);
                            const isPicked = feedback?.given === option;
                            let cls = pick.armed === idx
                                ? 'border-accent bg-accent/10'
                                : 'border-slate-200 dark:border-slate-600 hover:border-accent/60 hover:bg-accent/5';
                            if (feedback) {
                                cls = isAnswer ? 'border-emerald-400 dark:border-emerald-600 bg-emerald-50 dark:bg-emerald-900/20'
                                    : isPicked ? 'border-red-400 dark:border-red-600 bg-red-50 dark:bg-red-900/20'
                                    : 'border-slate-200 dark:border-slate-700 opacity-60';
                            }
                            return (
                                <button
                                    key={idx}
                                    ref={idx === 0 ? firstOption : undefined}
                                    type="button"
                                    data-answer-option
                                    onClick={() => gradeChoice(option, idx)}
                                    // Course text, laid out in its own direction (ChoiceInput).
                                    dir={ownDirection(option)}
                                    aria-pressed={pick.confirm && !feedback ? pick.armed === idx : undefined}
                                    disabled={!!feedback}
                                    className={`flex items-center gap-3 min-h-12 rounded-xl border-2 text-base font-medium text-slate-800 dark:text-slate-100 transition ${longOptions ? 'px-3.5 py-3 text-start' : 'px-4 py-3 justify-center text-center'} ${cls}`}
                                >
                                    {longOptions && (
                                        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-slate-100 dark:bg-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300">
                                            {String.fromCharCode(65 + idx)}
                                        </span>
                                    )}
                                    <span className="min-w-0"><MathText content={option} /></span>
                                </button>
                            );
                        })}
                        {/* The same line the questions show, there for the whole
                            mode so the options never move when it changes. It
                            stays (hidden) through the verdict, or the panel
                            under the grid jumps up as it appears. */}
                        {pick.confirm && (
                            <p data-confirm-line className={`col-span-full text-xs text-slate-600 dark:text-slate-300 ${feedback ? 'invisible' : ''}`} aria-live="polite">
                                {pick.armed !== null
                                    ? t("{{pointerVerb}} the same answer again to check it.", { pointerVerb })
                                    : t("{{pointerVerb}} an answer twice to check it.", { pointerVerb })}
                            </p>
                        )}
                    </div>
                ) : (
                    <div>
                        <input
                            ref={inputRef}
                            value={feedback ? feedback.given : typed}
                            onChange={e => { clock.input(); setTyped(e.target.value); }}
                            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); gradeType(); } }}
                            disabled={!!feedback || checking}
                            placeholder={spec.answerLabel ? t("Type the {{answerLabel}}…", { answerLabel: spec.answerLabel }) : t("Type your answer…")}
                            aria-label={t("Your answer")}
                            autoComplete="off"
                            autoCapitalize="off"
                            spellCheck={false}
                            className="w-full px-4 py-3 text-center text-lg border border-slate-200 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-accent/60"
                        />
                        {!feedback && unreached && <UncheckedNote why={unreached} brief={down} className="mt-3 justify-center" />}
                        {!feedback && !unreached && unmarked && (
                            <p role="status" className="mt-3 flex items-start justify-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                                <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                                <span><span className="font-semibold">{t("Not marked")}</span> · <MathText content={unmarked} /></span>
                            </p>
                        )}
                        {!feedback && (
                            <div className="mt-3 flex justify-center gap-2">
                                {/* No verdict (the checker out, or unsure), and it
                                    may stay that way: the item can be left
                                    unscored, as a reported one is. */}
                                {unmarked && !checking && (
                                    <Button variant="neutral" onClick={() => advance(null, true)}>
                                        {t("Skip")}
                                    </Button>
                                )}
                                <Button variant="primary" onClick={gradeType} disabled={!typed.trim()} busy={checking}>
                                    {(unreached && unreached !== 'down') || unmarked ? t("Try again") : t("Check")}
                                </Button>
                            </div>
                        )}
                    </div>
                )}

                {feedback && !currentOut && (
                    <div ref={verdict.ref} tabIndex={-1} className={`mt-4 rounded-xl border p-3 outline-none ${feedback.correct
                        ? 'bg-emerald-50 dark:bg-emerald-900/15 border-emerald-200 dark:border-emerald-800/50'
                        : 'bg-red-50 dark:bg-red-900/15 border-red-200 dark:border-red-800/50'}`}
                    >
                        <div className="flex items-center justify-between gap-3">
                            <p className={`flex items-center gap-1.5 text-sm font-semibold ${feedback.correct
                                ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}
                            >
                                {feedback.correct ? <Check className="h-4 w-4" aria-hidden="true" /> : <X className="h-4 w-4" aria-hidden="true" />}
                                {feedback.correct ? t("Correct") : (feedback.given ? t("Not quite") : t("Time!"))}
                            </p>
                            {/* Correct choices auto-advance; everything else waits for Next. */}
                            {waitsForNext && (
                                <Button variant="primary" onClick={nextAfterFeedback}>
                                    {pos + 1 >= order.length ? t("See results") : t("Next")}
                                </Button>
                            )}
                        </div>
                        {!feedback.correct && (
                            <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">
                                {t("Answer:")}{' '}<span className="font-medium"><MathText content={currentItem.answer} /></span>
                            </p>
                        )}
                        {feedback.note && (
                            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400"><MathText content={feedback.note} /></p>
                        )}
                        {/* An answer they gave, marked wrong. A timeout ("Time!")
                            judged no answer, so it asks nothing. */}
                        {!feedback.correct && !!feedback.given && <ReportLink className="mt-1" />}
                    </div>
                )}
            </div>
        </ReportScope>
    );
}
