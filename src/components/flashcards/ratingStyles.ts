import { RotateCcw, ThumbsDown, ThumbsUp, Zap } from 'lucide-react';
import { k } from '../../i18n';
import type { ReviewRating } from '../../utils/srs';

/**
 * The four rating buttons' look, in ONE place. Three review surfaces
 * (`FlashcardView`, `FlashcardFeedCard`, `GlobalFlashcardReview`) share it so
 * their colours cannot drift: -600 text on a -100 tint is only 2.7:1 for
 * "Good". 700-grade text on a 100-grade tint is the pair that clears AA, and a
 * surface that wants the colours reads them from here rather than re-deciding
 * them.
 */
export const RATING_ORDER: ReviewRating[] = ['again', 'hard', 'good', 'easy'];

interface RatingStyle {
    label: string;
    icon: typeof RotateCcw;
    /** Text colour, for the label and icon. */
    color: string;
    /** The fill at rest: a rating that is only shown (`RatingPill`). */
    tint: string;
    /** `tint` with its hover: a rating that is pressed. */
    bg: string;
    border: string;
    /** `bg` + `color` — what a plain button takes. */
    cls: string;
}

const style = (label: string, icon: RatingStyle['icon'], color: string, tint: string, hover: string, border: string): RatingStyle => (
    { label, icon, color, tint, bg: `${tint} ${hover}`, border, cls: `${tint} ${hover} ${color}` });

// Spelled out in full: Tailwind finds class names by scanning source text, so a
// name assembled from a hue variable would generate no CSS.
export const RATING_STYLES: Record<ReviewRating, RatingStyle> = {
    again: style(k("Again"), RotateCcw, 'text-red-700 dark:text-red-300',
        'bg-red-100 dark:bg-red-900/30', 'hover:bg-red-200 dark:hover:bg-red-900/50', 'border-red-300 dark:border-red-700'),
    hard: style(k("Hard"), ThumbsDown, 'text-orange-700 dark:text-orange-300',
        'bg-orange-100 dark:bg-orange-900/30', 'hover:bg-orange-200 dark:hover:bg-orange-900/50', 'border-orange-300 dark:border-orange-700'),
    good: style(k("Good"), ThumbsUp, 'text-emerald-700 dark:text-emerald-300',
        'bg-emerald-100 dark:bg-emerald-900/30', 'hover:bg-emerald-200 dark:hover:bg-emerald-900/50', 'border-emerald-300 dark:border-emerald-700'),
    easy: style(k("Easy"), Zap, 'text-blue-700 dark:text-blue-300',
        'bg-blue-100 dark:bg-blue-900/30', 'hover:bg-blue-200 dark:hover:bg-blue-900/50', 'border-blue-300 dark:border-blue-700'),
};
