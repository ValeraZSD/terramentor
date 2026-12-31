import type { ReactNode } from 'react';
import { verdictKind, VERDICT_LOOK } from './verdict';
import { useTranslation } from 'react-i18next';
import type { QuizQuestion } from '../../types';
import MathText from '../MathText';
import QuestionStem from '../QuestionStem';
import AnswerHelp from '../AnswerHelp';
import AnswerInput from './AnswerInput';
import AnswerKey from './AnswerKey';
import SpellingNote from './SpellingNote';
import SpellingOffer from './SpellingOffer';
import NumberNote from './NumberNote';
import { markedReading, useDecimalMarks } from './numberReading';
import { formatOf, answerAsText } from './formats';
import { FLAG_FLOAT, ReportLink, ReportScope } from '../ui/ReportItem';
import type { RunResult } from '../../runner/protocol';
import { questionTopic } from '../../utils/questionTopic';
import { explainRegion } from '../../utils/lessonSelection';

/**
 * One answered question, read back: the verdict, the question, what the
 * learner answered, the key when they missed it, the explanation, and the
 * offer to learn the point where it went wrong.
 *
 * The practice quiz and the mastery check each drew this by hand, two copies a
 * few classes apart; the day's ledger now opens a finished sitting and needs the
 * same row a third time, so it is drawn here once.
 */
export default function AnswerReviewItem({ question, answer, correct, partial = false, unmarked = false, refusal, explanation, run, nodeId, nodeTitle, projectName, projectId, surface, badge, report }: {
    question: QuizQuestion;
    /** What the learner answered — for an unanswered ordering, the order served. */
    answer: string;
    correct: boolean;
    /** Half right (`GradedAnswer.partial`): drawn apart from a wrong answer, scored as one. */
    partial?: boolean;
    /** No verdict came (`notMarked`): left out of the score, so neither right
     *  nor wrong, and its key is kept back for a later check. `'computer'`:
     *  given without the computer, which alone can mark it. */
    unmarked?: boolean | 'computer';
    /** Why there is no verdict, where the server said (`GradedAnswer.refusal`). */
    refusal?: string;
    /** The grader's explanation; the question's own is the fallback. */
    explanation?: string;
    /** A code answer graded by running it: the test rows behind the verdict. */
    run?: RunResult;
    nodeId: number;
    /** With a title, a wrong answer offers `AnswerHelp`. */
    nodeTitle?: string;
    projectName?: string | null;
    /** The course the question belongs to, so the video search knows it. */
    projectId?: number | null;
    surface: string;
    /** Above the question — the practice quiz marks a review question here. */
    badge?: ReactNode;
    /** The item's "This is wrong" flag, at the question's top-right. */
    report?: ReactNode;
}) {
    const { t } = useTranslation();
    const kind = unmarked ? 'unsure' : verdictKind({ correct, partial });
    // Nothing judged it: no key, no explanation, no help with a miss.
    const missed = !correct && !unmarked;
    const said = unmarked ? '' : explanation || question.explanation;
    const look = VERDICT_LOOK[kind];
    const marks = useDecimalMarks(projectId);
    const Mark = look.icon;
    // A review question from another topic is explained from that topic.
    const helpTopic = questionTopic(question, { nodeId, nodeTitle });
    return (
        // One row is one item: its flag and the line under a wrong answer open
        // the same dialog. A row with no flag (the day's ledger) has no line.
        <ReportScope>
            {/* Explain on its words (`SelectionExplain`): answered, so its key
                and feedback go with the selection. */}
            <div {...explainRegion(helpTopic.nodeId, helpTopic.nodeTitle ?? nodeTitle, 'question')} data-explainable=""
                className="p-4 bg-slate-50 dark:bg-slate-900/50 rounded-xl border border-slate-200 dark:border-slate-700">
                <div className="flex items-start gap-3">
                    <div className={`p-1 rounded-full shrink-0 ${look.badge}`}>
                        {/* Half right says so in words beside it; the icon is not read twice. */}
                        {kind === 'partial' || unmarked
                            ? <Mark className="w-4 h-4" aria-hidden="true" />
                            : <Mark className="w-4 h-4" aria-label={kind === 'correct' ? t("Correct") : t("Wrong")} />}
                    </div>
                    <div className="flex-1 min-w-0">
                        {/* The flag floats in the row's corner, so only the first
                            line makes room for it; as a column beside the stem
                            it narrowed every line. */}
                        <div className="flow-root">
                            {report && <div className={`${FLAG_FLOAT} -me-1.5`}>{report}</div>}
                            <div>
                                {badge}
                                {/* A row says right or wrong by its badge alone; half
                                    right needs its words, or it reads as either. */}
                                {unmarked && (
                                    <p className={`text-sm font-semibold mb-1 ${look.text}`}>
                                        {t("Not marked")}
                                        <span className="font-normal text-slate-600 dark:text-slate-300"> · {refusal ?? (unmarked === 'computer'
                                            ? t("This answer could not be marked without your computer, so it is left out of the score.")
                                            : t("The AI model could not be reached, so this answer is left out of the score."))}</span>
                                    </p>
                                )}
                                {kind === 'partial' && (
                                    <p className={`text-sm font-semibold mb-1 ${look.text}`}>
                                        {t("Partly right")}
                                        <span className="font-normal text-slate-600 dark:text-slate-300"> · {t("Not right yet: answer every part of the question.")}</span>
                                    </p>
                                )}
                                <div className="font-medium text-slate-700 dark:text-slate-200">
                                    <QuestionStem content={question.question} nodeId={nodeId} surface={surface} media={question.media} />
                                </div>
                            </div>
                        </div>
                        {formatOf(question).blockAnswer && answer ? (
                            // Code and an ordering read as blocks: the input, locked
                            // and painted with the verdict.
                            <div className="mt-2">
                                <p className="text-sm text-slate-500 dark:text-slate-400 mb-1">{t("Your answer:")}</p>
                                <AnswerInput question={question} value={answer} onChange={() => {}} disabled={!!unmarked} result={unmarked ? null : { correct, answer, run }} />
                            </div>
                        ) : (
                            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                                {t("Your answer:")}{' '}
                                <span className={kind === 'correct' ? 'text-emerald-600 dark:text-emerald-400' : kind === 'partial' || unmarked ? look.text : 'text-red-600 dark:text-red-400'}>
                                    {answer ? <MathText content={answer} /> : t("(no answer)")}
                                </span>
                            </p>
                        )}
                        {missed && <NumberNote reading={markedReading(question, answer, correct, marks)} />}
                        {missed && (
                            <div className="mt-1.5">
                                <AnswerKey question={question} />
                            </div>
                        )}
                        {correct && answer && <SpellingNote question={question} answer={answer} className="mt-1.5" />}
                        {/* A mock exam is graded strictly whatever the setting
                            (server/mockExams.js), so the switch is not offered there. */}
                        {missed && answer && surface !== 'mock' && <SpellingOffer question={question} answer={answer} projectId={projectId} className="mt-1.5" />}
                        {said && (
                            <p className="text-sm text-slate-600 dark:text-slate-300 mt-2 italic"><MathText content={said} /></p>
                        )}
                        {/* An answer they gave, marked wrong: they may know
                            better than the key. */}
                        {missed && !!answer && <ReportLink className="mt-2" />}
                        {/* Learn it here rather than leaving to search for the
                            term — offered on the answers that actually went wrong. */}
                        {missed && nodeTitle && (
                            <AnswerHelp
                                nodeId={helpTopic.nodeId}
                                nodeTitle={helpTopic.nodeTitle ?? nodeTitle}
                                question={question.question}
                                correctAnswer={answerAsText(question, question.correct_answer)}
                                userAnswer={answerAsText(question, answer)}
                                context={projectName}
                                projectId={projectId}
                            />
                        )}
                    </div>
                </div>
            </div>
        </ReportScope>
    );
}
