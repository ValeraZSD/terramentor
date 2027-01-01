import { Dumbbell, PenLine } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../../store';
import { Button } from '../ui/Button';
import ActionLine from '../ui/ActionLine';
import TextLink from '../ui/TextLink';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useServerDown } from '../../hooks/useServerDown';
import type { FeedRevisitCard } from '../../types';
import { failureReason, lessonFailureFacts } from '../../utils/failureCause';
import { LessonFailureActions } from './LessonPending';

/**
 * Under a finished or skipped topic's kept lesson: practise from the topic's
 * own questions, or have the lesson written again.
 *
 * Practice draws five questions at a time from what the topic already has,
 * never a new one. Writing is the only press here that calls a model: with
 * parts kept it writes a new version, each part taking the old one's place
 * once it exists; with none kept it writes the lesson the Overview above
 * stands in for.
 */
export default function RevisitCard({ card }: { card: FeedRevisitCard }) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const practiseTopic = useStore(s => s.practiseTopic);
    const writeTopicLesson = useStore(s => s.writeTopicLesson);
    // The topic's questions already drawn onto the page by Practice.
    const drawn = useStore(s => s.feedCards.filter(c => c.kind === 'question' && c.nodeId === card.nodeId && c.practice).length);
    const morePractice = card.practice > drawn;
    const down = useServerDown();
    const away = down || !!card.needsComputer;
    const writeLabel = card.saved > 0 ? t("Write a new version") : t("Write the lesson");

    return (
        <div className="space-y-3">
            {card.saved === 0 && !card.writing && (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                    {t("No lesson is saved for this topic.")}
                </p>
            )}
            {/* The topic edited since the lesson was written: the reason to press, said before the presses. */}
            {card.changed && !card.writing && (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                    {t("This topic was edited after this lesson was written.")}
                </p>
            )}
            <ActionLine>
                {morePractice && (
                    <Button icon={<Dumbbell className="w-4 h-4" aria-hidden="true" />} onClick={() => practiseTopic(card.nodeId)}>
                        {drawn > 0 ? t("More practice") : t("Practise this topic")}
                    </Button>
                )}
                {/* Stays in place, busy, while it writes: the card does not jump. */}
                <Button
                    icon={<PenLine className="w-4 h-4" aria-hidden="true" />}
                    busy={card.writing}
                    disabled={!card.canWrite || away}
                    onClick={() => void writeTopicLesson(card.nodeId)}
                >
                    {writeLabel}
                </Button>
            </ActionLine>
            {card.writing ? (
                <p role="status" className="text-sm text-slate-600 dark:text-slate-300">
                    {card.saved > 0
                        ? t("Writing a new version. The one above stays until each new part is ready.")
                        : t("Writing the lesson")}
                </p>
            ) : card.failed ? (
                <>
                    <p role="status" className="text-sm text-slate-600 dark:text-slate-300">
                        {t("This topic's lesson couldn't be written.")}{card.write?.reason ? ` ${failureReason(lessonFailureFacts(card.write), t)}` : ''}
                    </p>
                    {/* The press to try again is the one above. */}
                    {card.write && <div className="flex flex-wrap gap-2 empty:hidden"><LessonFailureActions write={card.write} filled={false} /></div>}
                </>
            ) : away ? (
                <p className="text-sm text-secondary">
                    {t("A lesson can be written once your computer can be reached.")}
                </p>
            ) : !card.canWrite && (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                    <TextLink name="ai-settings" onClick={() => navigate('/settings#ai')}>{t("Connect an AI model in Settings to write a lesson.")}</TextLink>
                </p>
            )}
        </div>
    );
}
