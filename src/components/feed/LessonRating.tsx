import { useId } from 'react';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from '../../store';
import { useServerDown } from '../../hooks/useServerDown';
import { LessonRating as Rating } from '../../types';
import { IconButton } from '../ui/Button';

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
    return (
        <div role="group" aria-labelledby={askedId} className="flex items-center gap-1 text-sm text-secondary">
            <span id={askedId} className="me-1">{t("Was this explained well?")}</span>
            <IconButton
                size="sm"
                variant={good ? 'subtle' : 'quiet'}
                label={t("Yes")}
                aria-pressed={good}
                disabled={down}
                onClick={() => press('good')}
                icon={<ThumbsUp className={`h-4 w-4 ${good ? 'fill-current' : ''}`} aria-hidden="true" />}
            />
            <IconButton
                size="sm"
                variant={bad ? 'subtle' : 'quiet'}
                label={t("No")}
                aria-pressed={bad}
                disabled={down}
                onClick={() => press('not_good')}
                icon={<ThumbsDown className={`h-4 w-4 ${bad ? 'fill-current' : ''}`} aria-hidden="true" />}
            />
        </div>
    );
}
