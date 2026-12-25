import { useState, type ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import type { CourseNext, LessonWrite } from '../../types';
import { lessonFailureFacts, plainCause, retryMayHelp } from '../../utils/failureCause';
import { todayStr } from '../../utils/tree';
import { oneStop, shortDay } from '../plan/verdict';
import { Button } from '../ui/Button';
import { useStreamHeading } from './streamCourse';

/** A next part whose write failed, with its topic's title. */
type FailedNext = LessonWrite & { title: string };

/**
 * Where a course's written lessons end on the home or course stream and its
 * flashcards begin (`reviews-<course>`, server/feed.js). A learner who kept
 * scrolling met card after card with nothing saying why; this line says the
 * lessons stop here and what comes next (`courseNext`):
 * - the next lesson part is being written: it lands just ahead of the reader
 *   when it is ready (`deliverAhead`), the cards meanwhile;
 * - it could not be written: why, with Try again (and Set up AI);
 * - nothing is being written: no more lessons today, the next topic and
 *   the day it is planned for, and Start it now, which opens that topic.
 * A rule across the stream like the recall round's foot, not a card: it is a
 * boundary, nothing to answer.
 */
export default function LessonsEnd({ next, onRetry, onStart }: {
    next: CourseNext | undefined;
    onRetry: () => Promise<void>;
    onStart: (nodeId: number) => void;
}) {
    const { t } = useTranslation();
    const Heading = useStreamHeading(2);
    // Inline with the title's first line, so a title that wraps on a phone
    // reads as one block between the rules instead of an icon beside it.
    const icon = 'inline-block w-4 h-4 me-1.5 align-[-0.1875em]';
    let mark: ReactNode;
    let title: string;
    let detail: ReactNode = null;
    let why: ReactNode = null;
    let actions: ReactNode = null;
    // The part to come is named from the second on: "Amplitude, part 2".
    const later = next?.state === 'writing' || next?.state === 'failed' ? (next.part ?? 1) > 1 : false;
    if (next?.state === 'writing') {
        mark = <Loader2 className={`${icon} text-accent-fg animate-spin`} aria-hidden="true" />;
        title = t("Writing your next lesson");
        detail = later
            ? t("Next: {{topic}}, part {{part}}. Until it's ready, practise with your flashcards.", { topic: next.title, part: next.part })
            : t("Next: {{topic}}. Until it's ready, practise with your flashcards.", { topic: next.title });
    } else if (next?.state === 'failed') {
        mark = <AlertCircle className={icon} aria-hidden="true" />;
        title = t("Your next lesson couldn't be written");
        detail = later
            ? t("Next: {{topic}}, part {{part}}.", { topic: next.title, part: next.part })
            : t("Next: {{topic}}.", { topic: next.title });
        // Only the learner's yes to the model is missing: nothing failed (as `LessonWriteFailed`).
        if (next.modelPermission) {
            mark = null;
            title = t("AI writes your next lesson");
        } else {
            // Why, in plain words where the cause is known.
            const cause = next.reason ? plainCause(lessonFailureFacts(next), { rawShown: false }) : null;
            why = cause ? t(cause.messageKey, cause.params) : next.reason || null;
        }
        actions = <FailureActions next={next} onRetry={onRetry} />;
    } else {
        mark = <CheckCircle2 className={icon} aria-hidden="true" />;
        // "No more", not "done": a mastery check may still wait above this line.
        title = next?.state === 'later' && next.date ? t("No more lessons today") : t("No more lessons for now");
        if (next?.state === 'later') {
            // "17 Dec", the year only when it is not this one; and one stop
            // where a short month brings its own ("17. Dez.").
            detail = next.date
                ? oneStop(t("Next: {{topic}}, planned for {{date}}.", { topic: next.title, date: shortDay(next.date, todayStr()) }))
                : t("Next: {{topic}}.", { topic: next.title });
            actions = <Button size="sm" onClick={() => onStart(next.nodeId)}>{t("Start it now")}</Button>;
        }
    }
    return (
        <div className="py-2 text-center">
            <Heading className="flex items-center gap-3 text-sm font-medium text-slate-600 dark:text-slate-300">
                <span className="h-px min-w-6 flex-1 bg-slate-300 dark:bg-slate-700" aria-hidden="true" />
                <span className="min-w-0 text-balance break-words">{mark}{title}</span>
                <span className="h-px min-w-6 flex-1 bg-slate-300 dark:bg-slate-700" aria-hidden="true" />
            </Heading>
            {detail && <p className="mt-1 px-2 text-sm text-slate-600 dark:text-slate-400 break-words">{detail}</p>}
            {why && <p className="mt-1 px-2 text-sm text-slate-600 dark:text-slate-400 break-words">{why}</p>}
            {actions && <div className="mt-3 flex flex-wrap justify-center gap-2">{actions}</div>}
        </div>
    );
}

/** Try again and Set up AI; whichever the cause points at goes last, as the primary would. */
function FailureActions({ next, onRetry }: { next: FailedNext; onRetry: () => Promise<void> }) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const [busy, setBusy] = useState(false);
    const retryFirst = retryMayHelp(lessonFailureFacts(next));
    const retry = async () => {
        setBusy(true);
        try { await onRetry(); } finally { setBusy(false); }
    };
    if (next.modelPermission) return <Button size="sm" onClick={retry} busy={busy}>{t("Write the lesson")}</Button>;
    const tryAgain = <Button key="retry" size="sm" onClick={retry} busy={busy}>{t("Try again")}</Button>;
    const setUpAI = <Button key="ai" size="sm" onClick={() => navigate('/settings#ai')}>{t("Set up AI")}</Button>;
    return <>{retryFirst ? [setUpAI, tryAgain] : [tryAgain, setUpAI]}</>;
}
