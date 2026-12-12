import { type MouseEvent, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import QuestionStem from '../QuestionStem';
import AnswerInput from '../answer/AnswerInput';
import { answerIsComplete } from '../answer/formats';
import { Button } from '../ui/Button';
import { Explain } from '../ui/Disclosure';
import { TextArea } from '../ui/Field';
import { cx } from '../ui/vocabulary';
import ReportItem, { ReportLink, ReportScope, reportedLine } from '../ui/ReportItem';
import { gradeLocally } from '../../utils/grading';
import { explainRegion } from '../../utils/lessonSelection';
import { gotNoAnswer } from '../../utils/serverReach';
import { useServerDown } from '../../hooks/useServerDown';
import { UncheckedNote } from '../ConnectionLine';
import { feedRowRef, questionRef } from '../../utils/itemReports';
import { useItemReports, useReportOn } from '../../utils/itemReportStore';
import { ExplainMarking, FeedLessonCard, QuizQuestion } from '../../types';
import { ArrowDown, ArrowUp, Check, CircleDashed, History, HelpCircle, Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';

type PreQuestion = NonNullable<FeedLessonCard['preQuestions']>[number];

/** One question asked before the part: no verdict and no key, the part is the answer. */
function PreQuestionItem({ item, nodeId, nodeTitle, value, onChange, disabled }: {
    item: PreQuestion;
    nodeId: number;
    nodeTitle: string;
    value: string;
    onChange: (v: string) => void;
    disabled: boolean;
}) {
    const { t } = useTranslation();
    const ref = refOf(item);
    const reported = useReportOn(ref);
    return (
        // A scope of its own: the lesson's flag and this question's are two items.
        <ReportScope>
            {/* Explain on the question's words (`SelectionExplain`), never its
                answer: it gets no verdict here, and the part below answers it. */}
            <div className="py-4 first:pt-0 border-t border-slate-200 dark:border-slate-700 first:border-t-0" data-explainable=""
                {...explainRegion(nodeId, nodeTitle, 'question', { unanswered: true })}>
                <div className="flex items-start gap-2 mb-3">
                    <div className="min-w-0 flex-1 text-base font-medium text-slate-800 dark:text-slate-100">
                        <QuestionStem content={item.question.question} nodeId={nodeId} surface="feed-question" media={item.question.media} />
                    </div>
                    {ref && <div className="-mt-1 -me-1"><ReportItem itemRef={ref} surface="feed" inStream /></div>}
                </div>
                {reported
                    ? <p className="text-sm text-slate-600 dark:text-slate-400">{reportedLine(t, reported)}</p>
                    : <AnswerInput question={item.question} value={value} onChange={onChange} disabled={disabled} result={null} />}
            </div>
        </ReportScope>
    );
}

// The feed row first, as QuestionCard does: a flag filed before the part and
// one filed on the same question after it land on one item.
const refOf = (p: PreQuestion) => feedRowRef(p.feedItemId) ?? questionRef(p.question);

const answered = (q: QuizQuestion, draft: string) => !!draft.trim() && answerIsComplete(q, draft);

/**
 * A topic the app thinks the learner may partly know (a head start) opens on
 * ONE quick-tap question of its own, asked BEFORE the part (the pretesting
 * effect: a guess first makes the reading stick). A plainly new topic gets
 * none: a quiz before the text there only discourages. No verdict and no key
 * here: the part answers it, and the same question comes back after it, where
 * it counts. Recorded once and never evidence (`server/lessonPrompts.js`).
 *
 * One button: with nothing answered it skips, with answers it goes on. Either
 * way the part opens, a failed save included: these answers count for nothing,
 * so losing one never holds the learner back.
 */
export function PreQuestions({ card, onDone }: { card: FeedLessonCard; onDone: () => void }) {
    const { t } = useTranslation();
    const items = card.preQuestions ?? [];
    const [drafts, setDrafts] = useState<string[]>(() => items.map(() => ''));
    const [busy, setBusy] = useState(false);
    // A question flagged as wrong is not an answer, whatever was typed into it.
    const flagged = useItemReports(s => s.byRef);
    const counts = (p: PreQuestion, i: number) => {
        const ref = refOf(p);
        return !(ref && flagged[ref]) && answered(p.question, drafts[i]);
    };
    const given = items.filter(counts).length;

    const finish = async () => {
        setBusy(true);
        const record = items.flatMap((p, i) => {
            const ref = refOf(p);
            if (!ref) return [];
            return [{ ref, correct: counts(p, i) ? gradeLocally(p.question, drafts[i]) : null }];
        });
        try {
            await api.recordPreQuestions(card.nodeId, { outcome: given > 0 ? 'answered' : 'skipped', items: record });
        } catch { /* not evidence: the part opens regardless */ }
        onDone();
    };

    return (
        <section aria-label={t("Before you read")}>
            <p className="flex items-center gap-1.5 text-2xs font-semibold text-accent-fg">
                <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
                {t("Before you read")}
            </p>
            <p className="mt-1 mb-4 text-sm text-slate-600 dark:text-slate-400">
                {t("You may know some of this already. Guess first: trying before you read makes the part stick.")}
            </p>
            {items.map((p, i) => (
                <PreQuestionItem
                    key={p.feedItemId ?? p.question.uuid ?? i}
                    item={p}
                    nodeId={card.nodeId}
                    nodeTitle={card.nodeTitle}
                    value={drafts[i]}
                    onChange={v => setDrafts(d => d.map((x, j) => (j === i ? v : x)))}
                    disabled={busy}
                />
            ))}
            <div className="mt-4 flex justify-end">
                <Button variant="primary" busy={busy} onClick={() => void finish()} trailing={<ArrowDown className="w-4 h-4" aria-hidden="true" />}>
                    {given > 0 ? t("Read the part") : t("Skip to the part")}
                </Button>
            </div>
        </section>
    );
}

// A marking as the block holds it: older servers sent no id and no question.
type Verdict = Pick<ExplainMarking, 'verdict' | 'reason'> & Partial<Pick<ExplainMarking, 'id' | 'question'>>;
/** A question back that was answered: `answer` null when the learner said they did not know. */
type Turn = { question: string; answer: string | null };

/**
 * After a part, the learner may put it in their own words; the model marks
 * that against the part's text and says why. A weak one points back to the
 * part. Never evidence: written with the part a scroll away, against no
 * vetted key, by whoever chose to open it. Rendered only when a model is set
 * up (`card.explainBack`); with none there is nothing to mark with.
 *
 * A weak or unclear account may come back with ONE question, as from a
 * classmate who did not follow a step, instead of the reason (which would
 * give the gap away): the learner answers it below, says "I don't know"
 * (the placement test's pair: that button until a word is typed, "Answer"
 * after), or finishes there and sees the verdict as it stands. Each answer is
 * marked with the explanation as one account, up to the server's limit.
 */
export function ExplainBack({ feedItemId, onReread, onVerdict }: {
    feedItemId: number;
    onReread: () => void;
    /** The part's own "continue" stops shouting while the verdict is weak or
     *  a question back is open (`asking`). `null` whenever this block
     *  unmounts: its verdict goes with it. */
    onVerdict?: (verdict: Verdict['verdict'] | 'asking' | null) => void;
}) {
    const { t } = useTranslation();
    const [text, setText] = useState('');
    // The exchange on the explanation last marked: the questions answered,
    // the answer being typed, and whether the learner finished early.
    const [turns, setTurns] = useState<Turn[]>([]);
    const [reply, setReply] = useState('');
    const [finished, setFinished] = useState(false);
    const replyRef = useRef<HTMLTextAreaElement>(null);
    const [busy, setBusy] = useState(false);
    // 'model': no model is set up any more, so trying again cannot help.
    // 'lost': the computer gave no answer; the note says so, not "try again".
    const [failed, setFailed] = useState<null | 'retry' | 'model' | 'lost'>(null);
    // The marker runs on the computer: greyed out, under the reason, while it
    // cannot be reached; a lost check's note goes when it answers again.
    const down = useServerDown();
    useEffect(() => { if (!down) setFailed(f => (f === 'lost' ? null : f)); }, [down]);
    const [verdict, setVerdict] = useState<Verdict | null>(null);
    // The text the verdict is about. Once marked, the check button shows only
    // when the text changes: "Check again" on the same words offered the same
    // verdict twice. "Not marked" is the exception, where the same words may
    // well be marked on a second try.
    const [checked, setChecked] = useState('');
    const edited = text.trim() !== checked;
    // A question back is open: the reply box and its two buttons stand in for
    // the verdict's next step. A rewrite of the explanation drops it, as it
    // folds any verdict.
    const question = !finished && !edited ? verdict?.question ?? null : null;
    const asking = !!question;
    const canCheck = !asking && (!verdict || verdict.verdict === 'unsure' || edited);
    const weak = verdict?.verdict === 'weak' && !asking;
    // Each verdict is a new node in the live region below, so the same words
    // marked the same way twice are still read out.
    const [round, setRound] = useState(0);
    // A check pressed from the KEYBOARD (a click with `detail` 0) leaves that
    // keyboard on nothing: the button is disabled while it marks and gone
    // after most verdicts. Focus then goes back to the text, once the box is
    // enabled again, and only if it is still lost: a learner who moved on
    // while it marked keeps their place. A tap never moves it, or a phone
    // would raise its keyboard over the verdict.
    const textRef = useRef<HTMLTextAreaElement>(null);
    const [refocus, setRefocus] = useState(false);
    // With a question back open, the box it goes to is the reply.
    useEffect(() => {
        if (busy || !refocus) return;
        setRefocus(false);
        const at = document.activeElement as HTMLButtonElement | null;
        if (!at || at === document.body || !at.isConnected || at.disabled) (asking ? replyRef : textRef).current?.focus({ preventScroll: true });
    }, [busy, refocus, asking]);
    // A verdict that lands after this block is gone (the part reported) is
    // dropped, and going reports `null`: its verdict went with it.
    const alive = useRef(true);
    const report = useRef(onVerdict);
    useEffect(() => { report.current = onVerdict; });
    useEffect(() => {
        alive.current = true;
        return () => { alive.current = false; report.current?.(null); };
    }, []);

    const heardOf = (v: Verdict) => (v.question ? 'asking' : v.verdict);
    /** One call to the marker; `then` takes its marking. A failure keeps
     *  every word typed and says why. */
    const mark = async (fromKeyboard: boolean, call: () => Promise<Verdict>, then: (v: Verdict) => void) => {
        setBusy(true);
        setFailed(null);
        try {
            const v = await call();
            if (!alive.current) return;
            then(v);
            setVerdict(v);
            setFinished(false);
            setRound(r => r + 1);
            report.current?.(heardOf(v));
        } catch (err) {
            const lost = await gotNoAnswer(err);
            if (!alive.current) return;
            setFailed(lost ? 'lost' : (err as { status?: number })?.status === 409 ? 'model' : 'retry');
        } finally {
            if (alive.current) { setBusy(false); setRefocus(fromKeyboard); }
        }
    };
    const submit = (fromKeyboard: boolean) => {
        const mine = text.trim();
        if (!mine || busy) return;
        // A new explanation is a new exchange.
        void mark(fromKeyboard, () => api.explainBack(feedItemId, mine), () => { setChecked(mine); setTurns([]); setReply(''); });
    };
    const check = (e: MouseEvent) => submit(e.detail === 0);
    /** An answer to the open question, or (`dontKnow`) the honest "I don't know". */
    const answer = (dontKnow: boolean, e: MouseEvent) => {
        const mine = reply.trim();
        const at = verdict?.id;
        if (!question || at == null || busy || (!dontKnow && !mine)) return;
        void mark(e.detail === 0,
            () => api.explainBack(feedItemId, dontKnow ? '' : mine, dontKnow ? { replyTo: at, dontKnow: true } : { replyTo: at }),
            () => { setTurns(ts => [...ts, { question: question.text, answer: dontKnow ? null : mine }]); setReply(''); });
    };
    // Finished early: the verdict as it stands, with its reason; nothing is asked.
    // From the keyboard its row goes with it: focus back to the text, as a check.
    const finish = (e: MouseEvent) => {
        setFinished(true);
        setFailed(null);
        setRefocus(e.detail === 0);
        if (verdict) report.current?.(verdict.verdict);
    };

    const look = verdict?.verdict === 'good'
        ? { icon: Check, label: t("You have the main idea"), tone: 'text-emerald-700 dark:text-emerald-300' }
        : verdict?.verdict === 'weak'
            ? { icon: CircleDashed, label: t("Not there yet"), tone: 'text-amber-700 dark:text-amber-300' }
            : { icon: Info, label: t("Not marked"), tone: 'text-slate-700 dark:text-slate-200' };
    const Icon = look.icon;

    return (
        <Explain className="mt-4" summary={t("Explain it back in your own words")}>
            <p className="mb-2">{t("Say what this part is about and why it works, as you would to a friend. Putting it in your own words is what makes it stay.")}</p>
            <TextArea
                ref={textRef}
                rows={3}
                value={text}
                maxLength={2000}
                onChange={e => { setText(e.target.value); setFailed(null); }}
                aria-label={t("Your explanation")}
                // The empty box says what to do; the check button waits for
                // the first word rather than standing there switched off.
                placeholder={t("Type your explanation, then check it")}
                disabled={busy}
            />
            {/* The questions already answered, each over its answer, so the
                next question and the final verdict read as one exchange.
                Outside the live region: they were read out when asked. */}
            {verdict && !edited && turns.length > 0 && (
                <ol className="mt-4 space-y-3 text-sm">
                    {turns.map((turn, i) => (
                        <li key={i}>
                            <p className="text-slate-600 dark:text-slate-400">{turn.question}</p>
                            <p className={cx('mt-1 ps-3 border-s-2 border-slate-300 dark:border-slate-600', turn.answer == null
                                ? 'text-slate-600 dark:text-slate-400'
                                : 'text-slate-800 dark:text-slate-100')}>
                                {turn.answer ?? t("I don't know")}
                            </p>
                        </li>
                    ))}
                </ol>
            )}
            {/* The verdict sits straight under the words it judges, and every
                button below it shares ONE row on the right, the side the
                part's own "continue" is on. Mounted from the start: a live
                region that arrives already holding its text is not reliably
                announced. */}
            <div aria-live="polite">
                {question ? (
                    // A question back: the verdict's word, not its reason (the
                    // reason names the gap the question asks about), then the
                    // question, counted. The word only over the first: it
                    // judged the explanation, and over a later question it
                    // read as a mark of the answer just given.
                    <div key={round} className="mt-4">
                        {verdict?.verdict === 'weak' && question.n === 1 && (
                            <p className={cx('flex items-center gap-1.5 text-sm font-semibold', look.tone)}>
                                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                                {look.label}
                            </p>
                        )}
                        <p className={cx('text-2xs font-semibold text-slate-600 dark:text-slate-400', question.n === 1 && 'mt-2')}>
                            {t("Question {{n}} of {{total}}", { n: question.n, total: question.of })}
                        </p>
                        <p className="mt-1 text-base font-medium text-slate-800 dark:text-slate-100">{question.text}</p>
                    </div>
                ) : verdict && !edited && (
                    <div key={round} className="mt-4">
                        <p className={cx('flex items-center gap-1.5 text-sm font-semibold', look.tone)}>
                            <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                            {look.label}
                        </p>
                        {verdict.reason
                            ? <p className="mt-1">{verdict.reason}</p>
                            : verdict.verdict === 'unsure' && (
                                <p className="mt-1">{t("The marker gave no clear verdict on this one. Compare it with the part yourself.")}</p>
                            )}
                    </div>
                )}
            </div>
            {/* Rewritten, the verdict is about words no longer in the box: it
                folds to one grey line that says so. A reason left in full
                under new words read as the mark of THEM, greyed or not (and
                greyed, it was hard to read). The folded line sits OUTSIDE the
                live region, so the first keystroke of a rewrite is not read
                out, and is not aria-hidden, so a screen reader can still find
                what the earlier words were marked. Its clock-back mark: the
                dashed circle read as something still being marked. */}
            {verdict && edited && (
                <p className="mt-4 flex items-center gap-1.5 text-sm font-semibold text-slate-500 dark:text-slate-400">
                    <History className="w-4 h-4 shrink-0" aria-hidden="true" />
                    {t("Before your edit: {{verdict}}", { verdict: look.label })}
                </p>
            )}
            {/* Weak, the next step is to rewrite: "Check again" appears,
                filled, only once the words change. Before the first check
                the button shows, off, from the start: hidden, the box
                promised a check with no control in sight, and the part's
                filled "Got it, continue" was the only thing to press. */}
            {/* Weak on unchanged words, what to do next is the instruction,
                on its own line, not a caption beside a button. Regular
                weight: bold, it outweighed the verdict and its reason. */}
            {question && (<>
                <TextArea
                    ref={replyRef}
                    className="mt-3"
                    rows={2}
                    value={reply}
                    maxLength={2000}
                    onChange={e => { setReply(e.target.value); setFailed(null); }}
                    aria-label={t("Your answer")}
                    placeholder={t("Answer in your own words")}
                    disabled={busy}
                />
                {(down || failed) && (
                    down || failed === 'lost' ? <UncheckedNote why={down ? 'down' : 'lost'} className="mt-3" /> : (
                        <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">
                            {failed === 'model'
                                ? t("No model is set up to mark this. Your text is kept.")
                                : t("It could not be marked just now. Your text is kept; try again.")}
                        </p>
                    )
                )}
                {/* Two buttons: finishing early on the left, quiet, and ONE
                    on the right, "I don't know" until a word is typed and
                    "Answer" after, as the placement test pairs them. Keyed,
                    so a keyboard press keeps its own node. */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Button key="finish" size="md" variant="quiet" className="me-auto" disabled={busy} onClick={finish}>
                        {t("Finish now")}
                    </Button>
                    {reply.trim() ? (
                        <Button key="answer" size="md" variant="primary" busy={busy} disabled={down} onClick={e => answer(false, e)}>
                            {t("Answer")}
                        </Button>
                    ) : (
                        <Button key="idk" size="md" busy={busy} disabled={down} onClick={e => answer(true, e)}>
                            {t("I don't know")}
                        </Button>
                    )}
                </div>
            </>)}
            {weak && (!canCheck || !text.trim()) && (
                <p className="mt-3 text-sm text-slate-700 dark:text-slate-200">{t("Change your words to check them again.")}</p>
            )}
            {!asking && (weak || (canCheck && (!!text.trim() || !verdict))) && (
                // "Read the part again" sits left, under the line it belongs
                // to: on the right it stacked on the part's own outlined
                // "Continue anyway", two equal buttons for opposite moves.
                <div className={cx('flex flex-wrap items-center gap-2', weak && (!canCheck || !text.trim()) ? 'mt-3 justify-start' : 'mt-4 justify-end')}>
                    {down || failed === 'lost' ? (
                        <UncheckedNote why={down ? 'down' : 'lost'} className="me-auto" />
                    ) : failed && (
                        <p role="alert" className="me-auto text-sm text-red-700 dark:text-red-300">
                            {failed === 'model'
                                ? t("No model is set up to mark this. Your text is kept.")
                                : t("It could not be marked just now. Your text is kept; try again.")}
                        </p>
                    )}
                    {/* Keyed, so each button keeps its own DOM node as the
                        row changes: unkeyed, a keyboard "Check again" whose
                        verdict came back weak left focus on the node React
                        reused for "Read the part again". */}
                    {weak && (!canCheck || !text.trim()) ? (
                        // The step is the rewrite (the line above says so); a
                        // filled "Read the part again" pulled the thumb to a
                        // scroll instead. It stays, outlined, as the way back.
                        <Button key="reread" size="md" onClick={onReread} icon={<ArrowUp className="w-4 h-4" aria-hidden="true" />}>
                            {t("Read the part again")}
                        </Button>
                    ) : weak ? (
                        // Rewritten, checking is the one step left: "Read the
                        // part again" beside it, over "Continue anyway", made
                        // a stack of three. The part is still one scroll up.
                        <Button key="check" size="md" variant="primary" busy={busy} disabled={down} onClick={check}>
                            {t("Check again")}
                        </Button>
                    ) : (
                        <Button size="md" busy={busy} disabled={!text.trim() || down} onClick={check}>
                            {verdict ? t("Check again") : t("Check my explanation")}
                        </Button>
                    )}
                </div>
            )}
            {/* Marked weak, the part itself may be what is wrong. Last, under
                the buttons: a rare side road, never between the reason and
                the next step. */}
            {/* Not under a folded verdict: it would report a mark no longer
                shown. The item's own flag stays at its top-right. */}
            {weak && !edited && <ReportLink className="mt-3" />}
        </Explain>
    );
}
