import { useRef, useState } from 'react';
import { useStore } from '../../store';
import { newAttemptId } from '../../api';
import FeedCardShell from './FeedCardShell';
import InlineQuestion, { GradedAnswer } from './InlineQuestion';
import { FeedQuestionCard, FeedReaskCard, FeedRecallCard } from '../../types';
import { ArrowDown, CheckCircle2, HelpCircle, History } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import ActionLine from '../ui/ActionLine';
import { Button } from '../ui/Button';
import { Explain } from '../ui/Disclosure';
import Markdown from '../Markdown';
import ReportItem, { FLAG_FLOAT_XS, FLAG_IN_ROW, ReportScope, reportedLine } from '../ui/ReportItem';
import { feedRowRef, questionRef } from '../../utils/itemReports';
import { isolate } from '../../utils/direction';
import { useReportOn } from '../../utils/itemReportStore';
import { shownAnswer, useKeptFeedAnswer, useSavedLate } from '../../utils/keptAnswers';
import { KeptNote } from '../ConnectionLine';
import { useAnswerClock } from '../../hooks/useAnswerClock';
import type { AnswerTiming } from '../../utils/answerClock';

interface Props {
    card: FeedQuestionCard | FeedRecallCard | FeedReaskCard;
    done: boolean;
    onDone: (key: string) => void;
    /**
     * True for a topic question rendered inside its chapter (no card chrome —
     * the chapter header already names the topic). Recall questions come from a
     * *different*, decaying topic, so they stay standalone cards: the visual
     * break is the point.
     */
    inChapter?: boolean;
    /**
     * THE EYEBROW IS SAID ONCE PER RUN, not once per question.
     *
     * A topic that owns a bank is asked two questions after each lesson part,
     * and the end of a topic is questions and nothing else — so "Check your
     * understanding" came up three and four times down one card, in the
     * accent, above questions that were already obviously questions. A label
     * repeated over every member of a run stops being a label and becomes
     * texture. The hairline `ChapterSection` already draws is what separates
     * the second question from the first; the words are only needed where the
     * run STARTS, which is where the reader changes from reading to being
     * asked. False for every question whose neighbour above is one.
     */
    labelled?: boolean;
    /** The label's tick: every question in the run answered (defaults to `done`). */
    labelDone?: boolean;
}

/**
 * An inline check-understanding question (kind 'question'), a spaced-recall
 * question from a decaying topic (kind 'recall' — the Remember loop, served
 * inline instead of waiting for a practice quiz), or a missed question asked
 * once more in other words (kind 'reask'). Grading records mastery
 * evidence immediately; the reader advances when they've read the explanation.
 */
export default function QuestionCard({ card, done, onDone, inChapter = false, labelled = true, labelDone = done }: Props) {
    const { t } = useTranslation();
    const consumeFeedCard = useStore(s => s.consumeFeedCard);
    const openProjectNode = useStore(s => s.openProjectNode);
    const repairFeedVisual = useStore(s => s.repairFeedVisual);
    // An answer kept on this device while the computer was gone (its save got
    // no answer): the card shows it again on a remount, with the note, until
    // it is sent (`offline/answerStore.ts`).
    const kept = useKeptFeedAnswer(card.key, card.question.uuid);
    const savedLate = useSavedLate(card.key, card.question.uuid);
    const [graded, setGraded] = useState<GradedAnswer | null>(() => shownAnswer<GradedAnswer>(kept)
        // A practice round is left and opened again with its answers on it.
        ?? (card.kind === 'question' && card.mixed && useStore.getState().feedAnswers[card.key] || null));
    // One answer on this card is one attempt: a retry of its save sends the
    // same id, so an answer that was stored and only lost its reply counts once.
    const [attemptId] = useState(() => kept?.id ?? newAttemptId());
    // How long the question was on screen and how long the answer took, read
    // when it was given; a resend carries the same reading.
    const clock = useAnswerClock(card.key);
    const timing = useRef<AnswerTiming | null>(null);

    const isRecall = card.kind === 'recall';
    const isSecondTry = card.kind === 'reask';
    // Its place in a set that mixes topics. Which topic it is from is part of
    // the question, so the card says so only once it is answered.
    const mixed = card.kind === 'question' && card.mixed;
    const place = useStore(s => (mixed ? s.feedCards.filter(c => c.kind === 'question' && c.mixed).findIndex(c => c.key === card.key) + 1 : 0));
    const total = useStore(s => (mixed ? s.feedCards.filter(c => c.kind === 'question' && c.mixed).length : 0));

    // Half right and not marked are kept as such on the answer's row; the
    // evidence still reads `correct` alone.
    const sent = (result: GradedAnswer) => ({
        correct: result.correct, answer: result.answer, gradedBy: result.gradedBy,
        ...(result.helped ? { helped: true } : {}),
        ...(result.partial ? { partial: true } : {}),
        ...(result.unsure ? { unsure: true } : {}),
    });

    const save = (result: GradedAnswer) => consumeFeedCard(card.key, {
        kind: card.kind,
        feedItemId: card.kind === 'recall' ? null : card.feedItemId,
        nodeId: card.nodeId,
        result: sent(result),
        attemptId,
        // A bank question is named by its uuid, not only by its key's
        // position: a sibling reported from this page moves the positions.
        ...(typeof card.question?.uuid === 'string' ? { uuid: card.question.uuid } : {}),
        ...(timing.current ? { timing: timing.current } : {}),
    }, result);

    const handleGraded = (result: GradedAnswer) => {
        timing.current = clock.read();
        setGraded(result);
        void save(result);
    };

    // Shown when an answered card is not done — which is when its save failed.
    // Pressing it sends the same answer again and moves on only once it landed.
    const handleContinue = async () => {
        if (graded && await save(graded)) onDone(card.key);
    };

    // A feed row by its id; a bank question served here (saved or recall) by
    // its uuid, so the report reaches every bank and sitting that holds it.
    const reportRef = (card.kind === 'recall' ? null : feedRowRef(card.feedItemId)) ?? questionRef(card.question);
    // No ref, no flag: and no empty slot where it would sit.
    const report = reportRef && (
        <ReportItem
            itemRef={reportRef}
            surface="feed"
            inStream
            shown={graded ? { answer: graded.answer, correct: graded.correct } : undefined}
            // A reported question is done with: it counts neither way, and the
            // stream moves on rather than wait for an answer it should not get.
            onReported={() => onDone(card.key)}
        />
    );
    // The verdict above an answered question no longer counts, and an
    // unanswered one is not asked: `reportedLine` takes the input's place.
    const standing = useReportOn(reportRef);
    const reportedNote = standing && (
        <p className="text-sm text-slate-600 dark:text-slate-400">{reportedLine(t, standing)}</p>
    );

    const openTopic = () => openProjectNode(card.projectId, card.nodeId);

    // Practice from weak topics: a miss may need the topic again, not only the key.
    const overview = card.kind === 'question' ? card.overview : undefined;
    const reading = overview && (
        <Explain summary={t("Topic overview")} className="mt-3">
            <div data-ai-written={overview.writtenBy ? (overview.writtenBy.model ?? '') : undefined}>
                <Markdown content={overview.markdown} nodeId={card.nodeId} autoBuild={false} className="text-sm leading-6" />
            </div>
        </Explain>
    );

    // A kept answer is already on its way: no Continue to send it a second time.
    const continueButton = kept || (savedLate && graded) ? <KeptNote saved={!kept} className="mt-3" /> : graded && !done && (
        <ActionLine end className="mt-4">
            <Button variant="primary" onClick={() => void handleContinue()} trailing={<ArrowDown className="w-4 h-4" aria-hidden="true" />}>
                {t("Continue")}
            </Button>
        </ActionLine>
    );

    if (inChapter) {
        // No panel: the chapter's hairline already separates this from the part
        // above it, and the answer inputs are boxes of their own. A frame here
        // would be a box inside a box inside a box. The eyebrow carries the
        // "stop and think" signal, matching the lesson part's own label.
        return (
            // One item: the flag and the line under a wrong verdict.
            <ReportScope>
            <div>
                <InlineQuestion question={card.question} graded={graded} onGraded={handleGraded} nodeId={card.nodeId} nodeTitle={card.nodeTitle} projectName={card.projectName} projectId={card.projectId}
                    surface={isRecall ? 'feed-recall' : 'feed-question'} report={report} reportedNote={reportedNote} helpKey={card.key} onDraft={clock.input}
                    // The eyebrow's row carries the flag, so the stem keeps the card's width.
                    heading={labelled && (
                        <p className="flex items-center gap-1.5 text-2xs font-semibold text-accent-fg">
                            {labelDone && !kept
                                ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
                                : <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />}
                            {t("Check your understanding")}
                        </p>
                    )}
                    onRepaired={(original, repaired) => repairFeedVisual(card.key, original, repaired)} />
                {continueButton}
            </div>
            </ReportScope>
        );
    }

    // Said once per run: a recall in the round that opens the stream sits
    // under the round's own header, which already names it.
    const label = isSecondTry ? t("Second try") : isRecall && !card.review ? t("Recall") : null;
    // A reported question is no longer asked, so it is no try either.
    const pill = standing ? null : label;

    return (
        <ReportScope>
        <FeedCardShell
            projectColor={card.projectColor}
            projectName={card.projectName}
            nodeTitle={!place ? card.nodeTitle : graded ? `${t("Question {{n}}", { n: place })} · ${isolate(card.nodeTitle)}` : t("Question {{n}} of {{total}}", { n: place, total })}
            // The flag floats at the end of this small label line, as on a
            // flashcard: floated into the stem it read as part of the question.
            // Under a pill the line takes the card's full width, so the flag
            // keeps its place at the card's edge.
            // The same line before and after a report: a line that moved would
            // mount the flag anew, and Undo would lose the focus it is given.
            wideSubtitle={!!label}
            subtitle={place ? undefined : (
                <>
                    {report && <span className={`${FLAG_FLOAT_XS} flex`}>{report}</span>}
                    {isRecall
                        ? (card.kind === 'recall' && card.slipped ? t("You missed this recently: worth another try?")
                            : card.daysSince != null ? t("You proved this {{count}} days ago — still got it?", { count: card.daysSince }) : t("You proved this a while ago — still got it?"))
                        : isSecondTry ? t("You didn't get this right earlier. Here it is, asked another way.")
                            : t("Check your understanding")}
                </>
            )}
            badge={place ? report && <span className={FLAG_IN_ROW}>{report}</span> : pill ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300">
                    <History className="w-3 h-3" />
                    {pill}
                </span>
            ) : undefined}
            // A second try can end wrong, and a green tick over a second miss
            // says it is fixed: while the verdict is on screen it speaks alone.
            // So does "Reported", as on a flashcard.
            done={done && !kept && !standing && !(isSecondTry && graded)}
            onOpenNode={place && !graded ? undefined : openTopic}
        >
            <InlineQuestion question={card.question} graded={graded} onGraded={handleGraded} nodeId={card.nodeId} nodeTitle={card.nodeTitle} projectName={card.projectName} projectId={card.projectId}
                surface={isRecall ? 'feed-recall' : 'feed-question'} reportedNote={reportedNote} helpKey={card.key} reading={reading} onDraft={clock.input}
                onRepaired={(original, repaired) => repairFeedVisual(card.key, original, repaired)} />
            {continueButton}
        </FeedCardShell>
        </ReportScope>
    );
}
