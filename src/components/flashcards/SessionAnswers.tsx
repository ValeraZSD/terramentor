import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ReviewRating } from '../../utils/srs';
import { cx, FOCUS_RING } from '../ui/vocabulary';
import AnsweredCardsDialog, { type ListedCard } from './AnsweredCardsDialog';
import { cardsRated, type AnsweredCard } from './answeredCards';
import { RATING_ORDER, RATING_STYLES } from './ratingStyles';

/** Four counts where four do not fit (16.25rem, with the wider gap) stand two and two, not three and one. */
const FOUR_OR_TWO = 'basis-[clamp(3.5rem,calc((16.25rem-100%)*999),calc(50%-0.375rem))]';

/**
 * The end of a run of cards: how many got each answer, and behind each count
 * those cards. Both runs end on it, the full review and one topic's.
 */
export default function SessionAnswers({ answered, cardAt, projectId, goodSays, held, onListing }: {
    answered: AnsweredCard[];
    /** The card at a place in the run. */
    cardAt: (index: number) => ListedCard;
    projectId?: number;
    /** What the Good button said in this run, when it said something else ("Knew it"). */
    goodSays?: string;
    /** An undo is on its way: it leaves this screen for the card, so no list opens over it. */
    held: () => boolean;
    /** Such a list opened or closed. */
    onListing: (open: boolean) => void;
}) {
    const { t } = useTranslation();
    const [listed, setListed] = useState<ReviewRating | null>(null);
    const list = (rating: ReviewRating | null) => { setListed(rating); onListing(rating !== null); };
    const tiles = RATING_ORDER.map(rating => ({ rating, count: cardsRated(answered, rating).length })).filter(tile => tile.count > 0);
    if (!tiles.length) return null;
    return (
        <div>
            {/* Named: a card asked again can have two answers and is counted under
                both, so these can add up to more than the cards above. */}
            <p id="session-answers" className="mb-2 text-sm text-muted">{t("Your answers")}</p>
            <div role="group" aria-labelledby="session-answers" className="flex flex-wrap justify-center gap-2 sm:gap-3">
                {tiles.map(({ rating, count }) => {
                    const config = RATING_STYLES[rating];
                    return (
                        <button key={rating} type="button" data-lists={rating} aria-haspopup="dialog" onClick={() => { if (!held()) list(rating); }}
                            className={cx('flex-1 min-w-14 max-w-24 px-1 py-3 rounded-xl border can-hover:hover:brightness-95 active:brightness-90 [touch-action:manipulation]', tiles.length === 4 && FOUR_OR_TWO, config.border, config.tint, FOCUS_RING)}>
                            <span className={`block text-2xl font-bold ${config.color}`}>{count}</span>{' '}
                            <span className={`block text-xs font-medium ${config.color} mt-1`}>{(rating === 'good' && goodSays) || t(config.label)}</span>
                        </button>
                    );
                })}
            </div>
            {listed && (
                <AnsweredCardsDialog
                    rating={listed}
                    rows={cardsRated(answered, listed).map(r => ({ card: cardAt(r.index), ratings: r.ratings }))}
                    projectId={projectId}
                    goodSays={goodSays}
                    onClose={() => list(null)}
                />
            )}
        </div>
    );
}
