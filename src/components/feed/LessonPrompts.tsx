import { type MouseEvent, useEffect, useId, useRef, useState } from 'react';
import { api } from '../../api';
import QuestionStem from '../QuestionStem';
import AnswerInput from '../answer/AnswerInput';
import { answerIsComplete } from '../answer/formats';
import ActionLine from '../ui/ActionLine';
import { Button } from '../ui/Button';
import { Explain } from '../ui/Disclosure';
import { TextArea } from '../ui/Field';
import { cx } from '../ui/vocabulary';
import ReportItem, { FLAG_IN_ROW, ReportLink, ReportScope, reportedLine } from '../ui/ReportItem';
import { giveAnswer } from '../../offline/answerSender';
import { topicName } from '../../offline/topicNames';
import { gradeLocally } from '../../utils/grading';
import { preQuestionsSubject } from '../../utils/keptAnswers';
import { explainRegion } from '../../utils/lessonSelection';
import { gotNoAnswer } from '../../utils/serverReach';
import { useServerDown } from '../../hooks/useServerDown';
import { useAutoGrow } from '../../hooks/useAutoGrow';
import { scrollIntoViewWithin } from '../../utils/scrollWithin';
import { motionReduced } from '../../utils/accessibility';
import { UncheckedNote } from '../AnswerNotes';
import { feedRowRef, questionRef } from '../../utils/itemReports';
import { useItemReports, useReportOn } from '../../utils/itemReportStore';
import { ExplainMarking, FeedLessonCard, QuizQuestion } from '../../types';
import { ArrowDown, Check, CircleDashed, HelpCircle, Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';

type PreQuestion = NonNullable<FeedLessonCard['preQuestions']>[number];

/** One question asked before the part: no verdict and no key, the part is the answer. */
function PreQuestionItem({ item, nodeId, nodeTitle, projectId, value, onChange, flagAbove }: {
    item: PreQuestion;
    /** The flag is already on the "Before you read" line (the only question). */
    flagAbove: boolean;
    nodeId: number;
    nodeTitle: string;
    projectId: number;
    value: string;
    onChange: (v: string) => void;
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
                {/* The flag never sits in the stem's own lines (it read as
                    part of the question): on the label line above, or on a
                    short row of its own. */}
                {ref && !flagAbove && (
                    <div className="flex justify-end mb-3">
                        <span className={FLAG_IN_ROW}><ReportItem itemRef={ref} surface="feed" inStream /></span>
                    </div>
                )}
                <div className="flow-root mb-3">
                    <div className="text-base font-medium text-slate-800 dark:text-slate-100">
                        <QuestionStem content={item.question.question} nodeId={nodeId} surface="feed-question" media={item.question.media} />
                    </div>
                </div>
                {reported
                    ? <p className="text-sm text-slate-600 dark:text-slate-400">{reportedLine(t, reported)}</p>
                    : <AnswerInput question={item.question} projectId={projectId} value={value} onChange={onChange} result={null} />}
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
 * way the part opens at once: these answers count for nothing, so saving them
 * never holds the learner back.
 */
export function PreQuestions({ card, onDone }: { card: FeedLessonCard; onDone: () => void }) {
    const { t } = useTranslation();
    const items = card.preQuestions ?? [];
    const [drafts, setDrafts] = useState<string[]>(() => items.map(() => ''));
    // A question flagged as wrong is not an answer, whatever was typed into it.
    const flagged = useItemReports(s => s.byRef);
    const counts = (p: PreQuestion, i: number) => {
        const ref = refOf(p);
        return !(ref && flagged[ref]) && answered(p.question, drafts[i]);
    };
    const given = items.filter(counts).length;
    const loneRef = items.length === 1 ? refOf(items[0]) : null;

    const finish = () => {
        const record = items.flatMap((p, i) => {
            const ref = refOf(p);
            if (!ref) return [];
            return [{ ref, correct: counts(p, i) ? gradeLocally(p.question, drafts[i]) : null }];
        });
        giveAnswer({
            kind: 'pre-questions', method: 'POST', path: `/feed/nodes/${card.nodeId}/pre-questions`,
            subject: preQuestionsSubject(card.nodeId), node: topicName(card.nodeId) ?? undefined,
            body: { outcome: given > 0 ? 'answered' : 'skipped', items: record },
        }).catch(() => { /* not evidence */ });
        onDone();
    };

    return (
        <section aria-label={t("Before you read")}>
            <div className="flex items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-2xs font-semibold text-accent-fg">
                    <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
                    {t("Before you read")}
                </p>
                {/* One question (the usual case): its flag ends this line. A
                    scope of its own: in the lesson's, it would take the
                    lesson's place and leave with it, and "Report it" under a
                    weak explain-back would find no flag. */}
                {loneRef && <ReportScope><span className={FLAG_IN_ROW}><ReportItem itemRef={loneRef} surface="feed" inStream /></span></ReportScope>}
            </div>
            <p className="mt-1 mb-4 text-sm text-slate-600 dark:text-slate-400">
                {t("You may know some of this already. Guess first: trying before you read makes the part stick.")}
            </p>
            {items.map((p, i) => (
                <PreQuestionItem
                    key={p.feedItemId ?? p.question.uuid ?? i}
                    item={p}
                    nodeId={card.nodeId}
                    nodeTitle={card.nodeTitle}
                    projectId={card.projectId}
                    value={drafts[i]}
                    onChange={v => setDrafts(d => d.map((x, j) => (j === i ? v : x)))}
                    flagAbove={!!loneRef}
                />
            ))}
            <ActionLine end className="mt-4">
                <Button variant="primary" onClick={finish} trailing={<ArrowDown className="w-4 h-4" aria-hidden="true" />}>
                    {given > 0 ? t("Read the part") : t("Skip to the part")}
                </Button>
            </ActionLine>
        </section>
    );
}

// A marking as the block holds it: older servers sent no id and no question.
type Verdict = Pick<ExplainMarking, 'verdict' | 'reason'> & Partial<Pick<ExplainMarking, 'id' | 'question'>>;
/** A question back that was answered: `answer` null when the learner said they did not know. */
type Turn = { question: string; n?: number; of?: number; answer: string | null };

// The exchange as a chat: what the learner said sits in a grey bubble on the
// right, what the marker asked or said stays on the left as plain text.
// Defined out here, not inside the block: a component made per render is a
// new type each keystroke, and the live region would read its words again.
function Said({ text, dontKnow = false }: { text: string; dontKnow?: boolean }) {
    return (
        <p className={cx('ms-auto w-fit max-w-[85%] px-3 py-2 rounded-2xl rounded-ee-sm whitespace-pre-wrap break-words bg-slate-100 dark:bg-slate-700/70',
            dontKnow ? 'italic text-slate-600 dark:text-slate-300' : 'text-slate-900 dark:text-slate-100')}>
            {text}
        </p>
    );
}

/** A question back under its count. The count is the most there can be: the
 *  marker stops sooner once an answer shows the idea. An answered one (`past`)
 *  steps back, so the open question is the one that stands out. */
function Asked({ text, n, of, id, past = false }: { text: string; n?: number; of?: number; id?: string; past?: boolean }) {
    const { t } = useTranslation();
    return (
        <div className="space-y-1">
            {n != null && of != null && (
                <p className="text-sm text-slate-600 dark:text-slate-400">{t("Question {{n}} of {{total}}", { n, total: of })}</p>
            )}
            <p id={id} className={past ? 'text-slate-600 dark:text-slate-400' : 'font-medium text-slate-900 dark:text-white'}>{text}</p>
        </div>
    );
}

function VerdictLabel({ v }: { v: Verdict['verdict'] }) {
    const { t } = useTranslation();
    const l = v === 'good'
        ? { icon: Check, label: t("You have the main idea"), tone: 'text-emerald-700 dark:text-emerald-300' }
        : v === 'weak'
            ? { icon: CircleDashed, label: t("Not there yet"), tone: 'text-amber-700 dark:text-amber-300' }
            : { icon: Info, label: t("Not marked"), tone: 'text-slate-700 dark:text-slate-200' };
    const Icon = l.icon;
    return (
        <p className={cx('flex items-center gap-1.5 text-sm font-semibold', l.tone)}>
            <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
            {l.label}
        </p>
    );
}

/**
 * After a part, the learner may put it in their own words; the model marks
 * that against the part's text and says why. Never evidence: written with the
 * part a scroll away, against no vetted key, by whoever chose to open it.
 * Rendered only when a model is set up (`card.explainBack`).
 *
 * One exchange, one text box. The explanation, once marked, is kept as said;
 * a weak or unclear one may come back with a question, which the learner
 * answers in the same box or answers "I don't know" (the server asks no more
 * after that); the last marking is the verdict, with its reason. A verdict
 * short of good offers the box again for a new explanation, which starts a
 * new exchange.
 */
export function ExplainBack({ feedItemId, onVerdict }: {
    feedItemId: number;
    /** The part's own "continue" stops shouting while the verdict is weak or
     *  a question back is open (`asking`). `null` whenever this block
     *  unmounts: its verdict goes with it. */
    onVerdict?: (verdict: Verdict['verdict'] | 'asking' | null) => void;
}) {
    const { t } = useTranslation();
    // The one box: the explanation, then each answer, then a new explanation.
    const [draft, setDraft] = useState('');
    // The explanation as it was marked, the verdict that marking got, and the
    // questions answered since.
    const [said, setSaid] = useState<string | null>(null);
    const [turns, setTurns] = useState<Turn[]>([]);
    const [verdict, setVerdict] = useState<Verdict | null>(null);
    const [busy, setBusy] = useState(false);
    // 'model': no model is set up any more, so trying again cannot help.
    // 'lost': the computer gave no answer; the note says so, not "try again".
    const [failed, setFailed] = useState<null | 'retry' | 'model' | 'lost'>(null);
    const down = useServerDown();
    useEffect(() => { if (!down) setFailed(f => (f === 'lost' ? null : f)); }, [down]);
    const question = verdict?.question ?? null;
    const asking = !!question;
    const passed = verdict?.verdict === 'good' && !asking;
    // Each marking is a new node in the live region, so the same words marked
    // the same way twice are still read out.
    const [round, setRound] = useState(0);
    const boxRef = useAutoGrow(draft, { rem: 20 });
    // A press from the KEYBOARD (a click with `detail` 0) leaves that keyboard
    // on a button that may be gone: focus goes back to the box once it is
    // enabled again, or to the verdict when a pass took the box away, only if
    // it is still lost. A tap never moves it, or a phone would raise its
    // keyboard over the verdict.
    const [refocus, setRefocus] = useState(false);
    const verdictRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (busy || !refocus) return;
        setRefocus(false);
        const at = document.activeElement as HTMLButtonElement | null;
        if (!at || at === document.body || !at.isConnected || at.disabled) (boxRef.current ?? verdictRef.current)?.focus({ preventScroll: true });
    }, [busy, refocus, boxRef]);
    // The answer box names the question it answers, for a screen reader that
    // heard the question once, before the box took focus.
    const askedId = useId();
    const alive = useRef(true);
    const report = useRef(onVerdict);
    useEffect(() => { report.current = onVerdict; });
    useEffect(() => {
        alive.current = true;
        return () => { alive.current = false; report.current?.(null); };
    }, []);

    const heardOf = (v: Verdict) => (v.question ? 'asking' : v.verdict);
    const mark = async (fromKeyboard: boolean, call: () => Promise<Verdict>, then: (v: Verdict) => void) => {
        setBusy(true);
        setFailed(null);
        try {
            const v = await call();
            if (!alive.current) return;
            then(v);
            setVerdict(v);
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
    const check = (e: MouseEvent) => {
        const mine = draft.trim();
        if (!mine || busy) return;
        void mark(e.detail === 0, () => api.explainBack(feedItemId, mine), v => {
            // An explanation left "Not marked" stays in the box, and only
            // there (never also above as said: the same words twice), since
            // the same words may well be marked on a second try; nothing is
            // marked yet, so the line on what to write comes back too. Any
            // other verdict moves it above and empties the box.
            const unmarked = v.verdict === 'unsure' && !v.question;
            setSaid(unmarked ? null : mine); setTurns([]); setDraft(unmarked ? mine : '');
        });
    };
    const answer = (dontKnow: boolean, e: MouseEvent) => {
        const mine = draft.trim();
        const at = verdict?.id;
        if (!question || at == null || busy || (!dontKnow && !mine)) return;
        void mark(e.detail === 0,
            () => api.explainBack(feedItemId, dontKnow ? '' : mine, dontKnow ? { replyTo: at, dontKnow: true } : { replyTo: at }),
            // The answer joins the exchange above and the box empties, whatever
            // the marking: the explanation already stands above as said.
            () => { setTurns(ts => [...ts, { question: question.text, n: question.n, of: question.of, answer: dontKnow ? null : mine }]); setDraft(''); });
    };
    // After each marking the end of the block (the box and its buttons, or the
    // verdict) comes back into view if the question landing above pushed it
    // below the screen; nothing moves while it shows, or once the learner
    // folded the block away while it was marked (it has no place to show).
    const endRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const el = endRef.current;
        if (round === 0 || !el || el.closest('details:not([open])') || scrollIntoViewWithin(el, { boundary: document.body, block: 'nearest', behavior: 'smooth', padding: 16 })) return;
        const over = el.getBoundingClientRect().bottom + 16 - window.innerHeight;
        if (over > 0) window.scrollBy({ top: over, behavior: motionReduced() ? 'auto' : 'smooth' });
    }, [round]);

    const phase = !verdict ? 'write' : asking ? 'ask' : passed ? 'done' : 'again';
    const failure = (down || failed) && (
        down || failed === 'lost' ? <UncheckedNote why={down ? 'down' : 'lost'} className="mt-3" /> : (
            <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">
                {failed === 'model'
                    ? t("No model is set up to mark this. Your text is kept.")
                    : t("It could not be marked just now. Your text is kept; try again.")}
            </p>
        )
    );

    return (
        <Explain className="mt-4" summary={t("Explain it back in your own words")}>
            {/* What to do, until it is done: then the explanation stands in its place. */}
            {said == null
                ? <p>{t("Say what this part is about and why it works, as you would to a friend. Putting it in your own words is what makes it stay.")}</p>
                : <div className="mt-2"><Said text={said} /></div>}
            {/* The answered questions, each with its answer: a list, so a
                screen reader keeps each pair together. */}
            {turns.length > 0 && (
                <ol>
                    {turns.map((turn, i) => (
                        <li key={i} className="mt-4 space-y-3">
                            <Asked text={turn.question} n={turn.n} of={turn.of} past />
                            <Said text={turn.answer ?? t("I don't know")} dontKnow={turn.answer == null} />
                        </li>
                    ))}
                </ol>
            )}
            {/* The newest thing the marker said: mounted from the start, so it
                is read out when it arrives. */}
            <div aria-live="polite">
                {question ? (
                    <div key={round} className="mt-4">
                        <Asked text={question.text} n={question.n} of={question.of} id={askedId} />
                    </div>
                ) : verdict && (
                    <div key={round} ref={verdictRef} tabIndex={-1} className="mt-4 space-y-1 outline-none">
                        <VerdictLabel v={verdict.verdict} />
                        {verdict.reason
                            ? <p>{verdict.reason}</p>
                            : verdict.verdict === 'unsure' && <p>{t("The marker gave no clear verdict on this one. Compare it with the part yourself.")}</p>}
                    </div>
                )}
            </div>
            {phase !== 'done' && (<>
                <TextArea
                    ref={boxRef}
                    className="mt-4 resize-none"
                    rows={phase === 'ask' ? 2 : 3}
                    value={draft}
                    maxLength={2000}
                    onChange={e => { setDraft(e.target.value); setFailed(null); }}
                    aria-label={phase === 'ask' ? t("Your answer") : t("Your explanation")}
                    aria-describedby={phase === 'ask' ? askedId : undefined}
                    placeholder={phase === 'ask' ? t("Answer in your own words")
                        : phase === 'again' ? t("Explain it again in your own words")
                            : t("Type your explanation, then check it")}
                    disabled={busy}
                />
                {failure}
                <ActionLine end className="mt-3">
                    {phase === 'ask' ? (<>
                        <Button key="idk" size="md" disabled={busy || down} onClick={e => answer(true, e)}>
                            {t("I don't know")}
                        </Button>
                        <Button key="answer" size="md" variant="primary" busy={busy} disabled={!draft.trim() || down} onClick={e => answer(false, e)}>
                            {t("Answer")}
                        </Button>
                    </>) : (
                        <Button key="check" size="md" variant={phase === 'again' ? 'primary' : 'neutral'} busy={busy} disabled={!draft.trim() || down} onClick={check}>
                            {phase === 'again' ? t("Check again") : t("Check my explanation")}
                        </Button>
                    )}
                </ActionLine>
            </>)}
            {/* Marked weak on what the learner wrote, the part itself may be
                what is wrong: a rare side road, last. Not after "I don't know",
                where the learner said so first. The item's own flag stays at
                its top-right. */}
            {phase === 'again' && verdict?.verdict === 'weak' && turns[turns.length - 1]?.answer !== null && <ReportLink className="mt-3" />}
            <div ref={endRef} />
        </Explain>
    );
}
