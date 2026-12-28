import { useId } from 'react';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../../store';
import { useServerDown } from '../../hooks/useServerDown';
import { LessonRating as Rating } from '../../types';
import { IconButton } from '../ui/Button';
import { ReportLink } from '../ui/ReportItem';

/**
 * Was this part explained well: one tap, at the end of a part a model wrote.
 * The same thumb again takes it back, the other one changes it. A word on the
 * teaching, never a report: the "this is wrong" flag at the top of the part
 * takes a mistake out of the lesson, this leaves everything as it is.
 */
export default function LessonRating({ lessonId, rating }: { lessonId: number; rating: Rating | null }) {
    const { t } = useTranslation();
    const rateLesson = useStore(s => s.rateLesson);
    const down = useServerDown();
    const askedId = useId();
    const press = (to: Rating) => void rateLesson(lessonId, rating === to ? null : to);
    const good = rating === 'good', bad = rating === 'not_good';
    // The chosen thumb is filled, on the accent's tint: a hovered one is grey,
    // and after a refused save the two looked equally chosen.
    const icon = (on: boolean) => `h-4 w-4 ${on ? 'fill-current' : ''} ${on && !down ? 'text-accent-fg' : ''}`;
    const tint = (on: boolean) => (on && !down ? 'bg-accent/15' : undefined);
    return (
        <div>
            <div role="group" aria-labelledby={askedId} className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-2 text-sm text-secondary [@container_(min-width:30rem)]:flex-nowrap">
                <span id={askedId} className="min-w-0 flex-[1_1_8rem] [@container_(min-width:30rem)]:flex-initial">{t("Was this explained well?")}</span>
                {/* On a narrow card (the caller's container) the thumbs end at its right edge,
                    or start under the words when large text leaves no room beside them. */}
                <span className="inline-flex shrink-0 items-center gap-1 [@container_(min-width:30rem)]:-ms-2">
                    <IconButton
                        size="sm"
                        className={tint(good)}
                        label={t("Yes")}
                        aria-pressed={good}
                        disabled={down}
                        onClick={() => press('good')}
                        icon={<ThumbsUp className={icon(good)} aria-hidden="true" />}
                    />
                    <IconButton
                        size="sm"
                        className={tint(bad)}
                        label={t("No")}
                        aria-pressed={bad}
                        disabled={down}
                        onClick={() => press('not_good')}
                        icon={<ThumbsDown className={icon(bad)} aria-hidden="true" />}
                    />
                </span>
            </div>
            {/* A mistake is not told by a thumb: the part's own flag is up at
                its top, off the screen by now, and the next part's is nearer.
                The live region stands before the line comes, or it is not read out. */}
            <div aria-live="polite">{bad && <div className="mt-2"><ReportLink ask={t("Is something in it wrong?")} /></div>}</div>
        </div>
    );
}
