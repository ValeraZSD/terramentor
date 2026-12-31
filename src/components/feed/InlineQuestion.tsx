import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useArrivalFocus } from '../../hooks/useArrivalFocus';
import QuestionStem from '../QuestionStem';
import AnswerHelp from '../AnswerHelp';
import MathText from '../MathText';
import AnswerInput from '../answer/AnswerInput';
import AnswerKey from '../answer/AnswerKey';
import SpellingNote from '../answer/SpellingNote';
import SpellingOffer from '../answer/SpellingOffer';
import { needsSettling, useDecimalMarks } from '../answer/numberReading';
import { formatOf, answerHint, defaultAnswer, answerIsComplete, answerAsText, correctVerdict } from '../answer/formats';
import { useStore } from '../../store';
import ActionLine from '../ui/ActionLine';
import { Button } from '../ui/Button';
import { gradeAnswer, GradedAnswer } from '../../utils/grading';
import { holdReload } from '../../utils/freshness';
import { QuizQuestion } from '../../types';
import { X } from 'lucide-react';
import { verdictKind, VERDICT_LOOK } from '../answer/verdict';
import { useTranslation } from 'react-i18next';
import UncheckedKeyNote, { isUnchecked } from '../UncheckedKeyNote';
import { FLAG_IN_ROW, ReportLink } from '../ui/ReportItem';
import { UncheckedNote } from '../AnswerNotes';
import { useServerDown } from '../../hooks/useServerDown';
import { isSlowCheck, isUnreached } from '../../utils/serverReach';
import { explainRegion } from '../../utils/lessonSelection';
import { useExplainHelp } from '../../hooks/useExplainHelp';

export type { GradedAnswer };

/** Two answers are the same try when only their spacing differs. */
const squash = (s: string) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * The questions Explain was pressed on before their first answer, while the
 * app is open: a card left and come back to is a new component, and its
 * answer still comes after the help. Kept by who the question is, not by its
 * object (a feed reload hands the same question down anew): its uuid (a bank
 * question's card key holds its place in the bank, which a report shifts),
 * else its card's key (`helpKey`), else its stem, options and answer with
 * their code fences left out, since a repaired drawing rewrites only the code
 * inside its fence, and two questions may share a stem around different code.
 */
const helpedQuestions = new Set<string>();
const unfenced = (s: unknown) => String(s ?? '').replace(/(```|~~~)[\s\S]*?\1/g, '');
const questionKey = (q: QuizQuestion, helpKey?: string) => q.uuid ?? helpKey
    ?? JSON.stringify([unfenced(q.question), (q.options ?? []).map(unfenced), unfenced(q.correct_answer)]);

interface Props {
    question: QuizQuestion;
    /** Already-recorded result (card re-rendered after being answered). */
    graded?: GradedAnswer | null;
    onGraded: (result: GradedAnswer) => void;
    /** Topic under test — context for a visual stem that has to repair itself. */
    nodeId?: number;
    /** Topic + project names, so a missed answer can offer "teach me this". */
    nodeTitle?: string;
    projectName?: string | null;
    projectId?: number | null;
    /** Where the stem is read, and how a repaired spec is written back. */
    surface?: string;
    onRepaired?: (originalCode: string, repairedCode: string) => void;
    /** The "This is wrong" flag, at the end of the row over the stem
     *  (`ui/ReportItem`). Left out when the caller's own label line holds
     *  it. The caller wraps a `ReportScope` round the flag and this question. */
    report?: ReactNode;
    /** A label over the stem ("Check your understanding"): the flag shares
     *  its row, and the stem below takes the full width. */
    heading?: ReactNode;
    /** Set once the question is reported: what that did, said under the
     *  stem, and in place of the input when it was never answered. */
    reportedNote?: ReactNode;
    /** Who this question is on screen (its feed card's key): an Explain press on a question with no uuid is kept by it. */
    helpKey?: string;
    /** What to read after a miss, above the help buttons. */
    reading?: ReactNode;
    /** The learner changed the answer (the answer clock's `input`). */
    onDraft?: () => void;
}

/**
 * One self-grading question, embedded in a feed card. Sibling of the mastery
 * check's per-question UI (kept separate on purpose — the check stays a
 * multi-question assessment surface): a closed format grades the moment it is chosen; an
 * open one (prose, code, an ordering) is submitted with the Check button.
 * Both go through `gradeAnswer`, which knows which formats grade locally and
 * which through the checker, so this component knows no format by name.
 */
export default function InlineQuestion({ question, graded = null, onGraded, nodeId, nodeTitle, projectName, projectId, surface, onRepaired, report, heading, reportedNote, helpKey, reading, onDraft }: Props) {
    const { t } = useTranslation();
    const [draft, setDraft] = useState('');
    const [checking, setChecking] = useState(false);
    // One more try after an answer wrong on its FORM alone (`formMiss`: a task
    // about a verb form, an ending, spelling), given while the card is on
    // screen. Finding the slip yourself, prompted, teaches more than reading
    // the corrected form. 'open': the answer is open again; 'shown': the
    // learner asked for the answer instead; 'tried': the second answer was
    // checked (`second`). The first answer is the one handed up and recorded.
    const [retry, setRetry] = useState<null | 'open' | 'shown' | 'tried'>(null);
    const [second, setSecond] = useState<GradedAnswer | null>(null);
    const result = graded;
    // Explain pressed on the question before its first answer: that answer
    // goes up `helped` and is recorded as no evidence (`helpedQuestions`). A
    // second try is not recorded, so help during it changes nothing, and
    // neither does help while an answer is being checked: it went up before.
    const regionRef = useRef<HTMLDivElement>(null);
    const questionId = questionKey(question, helpKey);
    useExplainHelp(regionRef, () => { if (!result && !checking) helpedQuestions.add(questionId); });
    const format = formatOf(question);
    const hint = answerHint(question, useStore(s => s.forgiveSpelling));

    useEffect(() => {
        if (!result) { setRetry(null); setSecond(null); }
    }, [result]);

    // The computer cannot be reached (the line under the header says so): a
    // format the checker grades is greyed out under the reason. `unreached`:
    // one check got no answer (`lost`) or timed out with the computer there
    // (`slow`), so the answer stays as typed, unmarked, and Check becomes Try
    // again. Both clear when the computer answers again.
    const down = useServerDown();
    const [unreached, setUnreached] = useState<false | 'lost' | 'slow'>(false);
    useEffect(() => { if (!down) setUnreached(false); }, [down]);
    // A code question the runner grades needs the computer too: the runner
    // page (`/runner.html`) is loaded from it on every run.
    const blocked = down && format.grading === 'ai';
    // An answer typed and not yet checked, or one whose check got no verdict,
    // lives only on this screen: an update's reload waits for it
    // (`utils/freshness.ts`), or it would be wiped when the computer is back.
    const unsettled = (!!draft.trim() && (!result || retry === 'open')) || !!unreached;
    useEffect(() => (unsettled ? holdReload('inline-question') : undefined), [unsettled]);

    /** A verdict, or null when there is none to give (no answer from the checker). */
    const check = async (answer: string): Promise<GradedAnswer | null> => {
        try {
            const res = await gradeAnswer(question, answer, { nodeId });
            setUnreached(false);
            return res;
        } catch (err) {
            if (isUnreached(err)) setUnreached('lost');
            else if (isSlowCheck(err)) setUnreached('slow');
            else throw err;
            return null;
        }
    };

    const grade = async (answer: string) => {
        if (!answer.trim() || result || checking) return;
        // Read as the answer goes, and kept when no verdict comes, for the
        // answer given again; dropped once one lands.
        const helped = helpedQuestions.has(questionId);
        setChecking(true);
        try {
            const res = await check(answer);
            if (!res) return;
            // Batched with the parent's write of `res`: the key never shows
            // before the second try is offered.
            if (res.formMiss && !res.correct) {
                setDraft(res.answer);
                setRetry('open');
            }
            helpedQuestions.delete(questionId);
            onGraded(helped ? { ...res, helped: true } : res);
        } finally {
            setChecking(false);
        }
    };

    const checkAgain = async () => {
        if (retry !== 'open' || !result || checking || !draft.trim()) return;
        // The same answer again earns the same verdict, without a second call.
        if (squash(draft) === squash(result.answer)) {
            setSecond({ ...result, formMiss: false });
            setRetry('tried');
            return;
        }
        setChecking(true);
        try {
            const res = await check(draft);
            if (!res) return;
            setSecond(res);
            setRetry('tried');
        } finally {
            setChecking(false);
        }
    };
    const open = retry === 'open' && !!result && !reportedNote;
    // The verdict on display: the second try's once it was checked.
    const final = retry === 'tried' && second ? second : result;
    const tryHint = result?.hint || t("Look again at the form and spelling of each word.");

    // An untouched ordering is already an answer (the served order counts);
    // prose and code are answers once something is typed.
    const answer = draft.trim() ? draft : defaultAnswer(question);
    const marks = useDecimalMarks(projectId);
    const submittable = answerIsComplete(question, answer) && !needsSettling(question, answer, marks);
    const submit = () => grade(answer);

    // The verdict is said once, and focus that was on the Check button (gone
    // with the verdict) lands on the verdict instead of the top of the page.
    // Only a verdict given while the card is on screen: one it mounts with
    // (a reload, a card scrolled back) neither speaks nor takes focus.
    // A second try is an arrival of its own: the open answer keeps the focus
    // it takes on mount, and the verdict on the try takes it from the gone
    // Check again button.
    const kind = verdictKind;
    const shown = result && final && !reportedNote ? (open ? 'again' : `${kind(final)}${retry ? `-${retry}` : ''}`) : '';
    const { ref: verdictRef, arrived } = useArrivalFocus<HTMLDivElement>(shown);
    const said = final ? kind(final) : '';
    const correctLine = retry === 'tried' ? t("Right this time") : t(correctVerdict(question, final?.answer ?? ''));
    const headline = said === 'correct' ? correctLine
        : said === 'partial' ? t("Partly right")
            : said === 'unsure' ? t("Not marked") : t("Not quite");
    const verdict = !arrived || !shown ? ''
        // The second try opens only on a form miss, never on a partial
        // answer, and its block reads "Not quite": the words match it.
        : open ? `${t("Not quite")}. ${tryHint}`
            : said === 'partial' ? `${headline}. ${t("Not right yet: answer every part of the question.")}`
                : headline;
    const look = final ? VERDICT_LOOK[kind(final)] : null;
    const Mark = look?.icon ?? X;

    return (
        // One item: the flag and the line under a wrong verdict open the same
        // dialog, through the `ReportScope` the caller wraps round both (the
        // flag may sit in the caller's own label line).
        <>
            {/* The flag never stands beside or inside the stem: a column
                beside it squeezed the whole question, and floated into its
                first line it read as part of the question. It shares the
                label's row; with no label (a question further down a run)
                it has that row to itself. */}
            {(heading || report) && (
                <div className="flex items-center justify-between gap-2 mb-3">
                    <div className="min-w-0">{heading}</div>
                    {report && <div className={FLAG_IN_ROW}>{report}</div>}
                </div>
            )}
            {/* Explain on selected text (`SelectionExplain`), before the
                answer too: then, and while a second try is open, it explains
                the selected words alone and never answers the question. */}
            <div ref={regionRef} {...explainRegion(nodeId, nodeTitle, 'question', { unanswered: !result || open, uncounted: !result && !checking })} data-explainable="">
                <div className="flow-root mb-3">
                    {/* `data-question-stem`: the hero film (`tools/hero/film.mjs`) finds the question by it. */}
                    <div data-question-stem="" className="text-base font-medium text-slate-800 dark:text-slate-100">
                        <QuestionStem content={question.question} nodeId={nodeId} surface={surface} onRepaired={onRepaired} media={question.media} />
                    </div>
                </div>

                {reportedNote && <div className="-mt-1 mb-3">{reportedNote}</div>}

                {isUnchecked(question) && !reportedNote && <UncheckedKeyNote className="-mt-1 mb-3" />}

                {/* Reported: nothing is asked, and an answer already given is not
                    marked against the key the learner just reported, as in a
                    sitting. Undo brings both back. */}
                {!reportedNote && (
                    <AnswerInput
                        // Remounted when it opens again, so it takes the caret.
                        key={open ? 'again' : 'first'}
                        question={question}
                        projectId={projectId}
                        value={draft}
                        onChange={(v) => { setDraft(v); onDraft?.(); }}
                        onCommit={format.commitsOnSelect ? grade : undefined}
                        onSubmit={() => { if (blocked) return; if (open) void checkAgain(); else if (submittable) void submit(); }}
                        disabled={checking}
                        result={open ? null : final}
                        // Only after the learner's own Check opened the second try.
                        // eslint-disable-next-line jsx-a11y/no-autofocus -- see above
                        autoFocus={open}
                    />
                )}

                {!format.commitsOnSelect && !result && !reportedNote && (
                    <div className="flex items-center justify-between gap-3 mt-2">
                        {blocked || unreached ? <UncheckedNote why={blocked ? 'down' : unreached || 'lost'} /> : (
                            <p className="text-sm text-slate-500 dark:text-slate-400">
                                {hint ? t(hint) : ''}
                            </p>
                        )}
                        <Button variant="primary" size="md" busy={checking} disabled={!submittable || blocked} onClick={submit} className="shrink-0">
                            {unreached && !blocked ? t("Try again") : t("Check answer")}
                        </Button>
                    </div>
                )}

                {/* The verdict is a MARGIN, not a box.
                    A filled, bordered card wraps the expected answer, the
                    explanation, and a second bordered card for "Teach me this",
                    which can itself contain a chart in a third frame: four nested
                    outlines around one wrong answer, each drawn to say "this
                    belongs together" and collectively saying nothing. One coloured
                    rule down the left carries the verdict just as loudly and leaves
                    the content room to have structure of its own. */}
                <p className="sr-only" role="status">{verdict}</p>
                {/* Wrong on form alone: where to look, never the answer. The
                    key and the explanation wait for the second try or for
                    "Show the answer". */}
                {open && (
                    <div ref={verdictRef} tabIndex={-1} className="mt-4 ps-3 sm:ps-4 border-s-2 outline-none border-red-400 dark:border-red-500">
                        <p className="flex items-center gap-1.5 text-sm font-semibold text-red-700 dark:text-red-300">
                            <X className="w-4 h-4 shrink-0" />
                            {t("Not quite")}
                        </p>
                        <p className="text-sm leading-6 text-slate-600 dark:text-slate-400 mt-1.5">
                            <MathText content={tryHint} />
                        </p>
                        {(blocked || unreached) && <UncheckedNote why={blocked ? 'down' : unreached || 'lost'} className="mt-3" />}
                        <ActionLine end className="mt-3">
                            <Button size="md" disabled={checking} onClick={() => setRetry('shown')}>
                                {t("Show the answer")}
                            </Button>
                            <Button variant="primary" size="md" busy={checking} disabled={!draft.trim() || blocked} onClick={() => void checkAgain()}>
                                {unreached && !blocked ? t("Try again") : t("Check again")}
                            </Button>
                        </ActionLine>
                    </div>
                )}
                {final && !open && !reportedNote && look && (
                    <div ref={verdictRef} tabIndex={-1} className={`mt-4 ps-3 sm:ps-4 border-s-2 outline-none ${look.rule}`}>
                        <p className={`flex items-center gap-1.5 text-sm font-semibold ${look.text}`}>
                            <Mark className="w-4 h-4 shrink-0" aria-hidden="true" />
                            {headline}
                        </p>
                        {/* Marked as any answer, and recorded as no evidence
                            (`helped`): said right under the verdict, so a
                            "Correct" does not read as progress made. */}
                        {result?.helped && (
                            <p className="text-sm text-slate-700 dark:text-slate-300 mt-1">
                                {t("You used Explain before answering, so this answer does not count toward your progress.")}
                            </p>
                        )}
                        {/* Half right reads as a step, not a failure, and still
                            says plainly that it is not a right answer. */}
                        {said === 'partial' && (
                            <p className="text-sm text-slate-700 dark:text-slate-300 mt-1">{t("Not right yet: answer every part of the question.")}</p>
                        )}
                        {!final.correct && (
                            <div className="mt-1.5">
                                <AnswerKey question={question} />
                            </div>
                        )}
                        {!final.correct && !final.unsure && <SpellingOffer question={question} answer={final.answer} projectId={projectId} className="mt-1.5" />}
                        {/* A first-try headline already says it was a slip: the note adds
                            only the spelling. "Right this time" does not, so it says both. */}
                        {final.correct && <SpellingNote question={question} answer={final.answer} headed={retry !== 'tried'} className="mt-1.5" />}
                        {/* The shown verdict's own explanation only: the first try's
                            is about the first answer, not a different second one. */}
                        {final.explanation && (
                            <p className="text-sm leading-6 text-slate-600 dark:text-slate-400 mt-1.5">
                                <MathText content={final.explanation} />
                            </p>
                        )}
                        {/* Marked wrong, the learner may know better than the key.
                            "Not marked" is no verdict, so it asks nothing. */}
                        {!final.correct && !final.unsure && <ReportLink className="mt-1.5" />}
                        {!final.correct && reading}
                        {/* Same escape hatch as the mastery check review: learn the thing
                            you just missed without leaving to go and search for it. */}
                        {!final.correct && nodeId != null && nodeTitle && (
                            <AnswerHelp
                                nodeId={nodeId}
                                nodeTitle={nodeTitle}
                                question={question.question}
                                correctAnswer={answerAsText(question, question.correct_answer)}
                                userAnswer={answerAsText(question, final.answer)}
                                context={projectName}
                                projectId={projectId}
                            />
                        )}
                    </div>
                )}
            </div>
        </>
    );
}
