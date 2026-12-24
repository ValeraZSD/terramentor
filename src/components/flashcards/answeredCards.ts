import type { ReviewRating } from '../../utils/srs';
import { RATING_ORDER } from './ratingStyles';

/** One answer given in a session: which card (its place in the queue) and what was pressed. */
export interface SessionAnswer {
    /** The name it was given under, so an undo takes back this one and no other. */
    id: string;
    index: number;
    rating: ReviewRating;
    /** "Knew it" on a card not due yet: a Good that kept the card's date. */
    keptDate?: boolean;
}

/** A card and the answers it got, in the order given. */
export interface AnsweredCard {
    index: number;
    ratings: ReviewRating[];
}

/**
 * The cards a session's answers belong to, one entry a card, the ones that went
 * worst first (as Wayground and WaniKani list a finished round): by the
 * hardest answer the card got, then as they came up.
 *
 * A card on the learning ladder is asked more than once: Again now, Good ten
 * minutes later. It is one card with two answers, not two cards. Said twice in
 * a row, an answer is still one answer to read. `leftOut` are the cards deleted
 * or reported on the way: they are not counted as reviewed, so not listed.
 */
export function answeredCards(answers: SessionAnswer[], leftOut: number[] = []): AnsweredCard[] {
    const byCard = new Map<number, ReviewRating[]>();
    for (const { index, rating } of answers) {
        if (leftOut.includes(index)) continue;
        const got = byCard.get(index);
        if (!got) byCard.set(index, [rating]);
        else if (got[got.length - 1] !== rating) got.push(rating);
    }
    return [...byCard].map(([index, ratings]) => ({ index, ratings })).sort((a, b) => worst(a) - worst(b));
}

/** The place of the hardest answer a card got: 0 is Again. */
const worst = (c: AnsweredCard) => Math.min(...c.ratings.map(r => RATING_ORDER.indexOf(r)));

/**
 * The cards that got this answer: what a tile counts, and what pressing it
 * lists. The ones that got a harder answer first come last: with them on top,
 * Good opens on a screenful of missed cards and reads as the Again list.
 */
export const cardsRated = (cards: AnsweredCard[], rating: ReviewRating) =>
    cards.filter(c => c.ratings.includes(rating)).sort((a, b) => worst(b) - worst(a));
