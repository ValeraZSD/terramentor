// A card rated, and a rating taken back, for every screen that rates cards.
//
// A rating is an answer like any other (`answerSender.ts`) and goes under a
// name of its own, with a connection too. The server works the card's next date
// out itself, for the moment the rating was given, and puts it in its place
// among the others (server/lateRating.js). What is worked out here is what the
// screen shows until the reply comes.
//
// A rating is taken back by that name, so it does not matter whether it had
// arrived, or whether the card was rated since on another device: this rating
// goes, and no other.
import { newAttemptId } from '../api';
import type { Flashcard } from '../types';
import { computeSrsUpdate, requeueAt, type ReviewRating, type SrsUpdate } from '../utils/srs';
import { giveAnswer } from './answerSender';
import { allAnswers, answersKnown, forgetAnswer, useWaiting, type Named, type WaitingAnswer } from './answerStore';
import { topicName } from './topicNames';

/** What Undo needs of a rating: its name, and the card before it. */
export interface GivenRating<C extends Flashcard = Flashcard> { name: string; before: C }

const subjectOf = (cardId: number) => `card:${cardId}`;
/** The request both are, and which card and topic they mean. */
const about = (card: Flashcard) => ({
    method: 'PUT' as const,
    path: `/ai/flashcards/${card.id}`,
    subject: subjectOf(card.id),
    ...(card.uuid ? { card: [card.id, card.uuid] as Named } : {}),
    ...(topicName(card.node_id) ? { node: topicName(card.node_id)! } : {}),
});

/** What a waiting rating leaves the card as (`shown` of its entry). */
type RatedState = Omit<SrsUpdate, 'rating'> & { review_count: number };

/**
 * Rate `card`. Resolves with the card after the rating (the server's, or this
 * page's own reckoning while the rating waits) and the time it comes back in
 * this session, or null for a later day. Throws what the server said when it
 * will not take the rating.
 */
export async function rateCard<C extends Flashcard>(card: C, rating: ReviewRating, retention: number): Promise<{ given: GivenRating<C>; card: C; backAt: number | null }> {
    const update = computeSrsUpdate(card, rating, new Date(), retention);
    const { rating: _, ...state } = update;
    const shown: RatedState = { ...state, review_count: (card.review_count ?? 0) + 1 };
    const name = newAttemptId();
    const sent = await giveAnswer<Partial<C>>({ ...about(card), kind: 'rating', id: name, at: Date.parse(update.last_reviewed), body: { ...update }, shown });
    return { given: { name, before: card }, card: { ...card, ...shown, ...(sent.saved ? sent.reply : null) }, backAt: requeueAt(update) };
}

/** Take a rating back. Resolves with the card as it then stands. */
export async function unrateCard<C extends Flashcard>({ name, before }: GivenRating<C>): Promise<C> {
    const sent = giveAnswer<Partial<C>>({ ...about(before), kind: 'undo', body: { undo_answer: name } });
    // The undo is written down by now. A rating it overtakes counts for
    // nothing when it arrives, so one still here has no reason to go.
    void forgetAnswer(name);
    const done = await sent;
    return { ...before, ...(done.saved ? done.reply : null) };
}

const ratingsHere = (): WaitingAnswer[] => allAnswers().filter(a => a.kind === 'rating' && a.refused === undefined);

/** The card as this device last rated it, when that is not in `card` yet; else null. */
export function ratedHere<C extends Flashcard>(card: C, ratings: readonly WaitingAnswer[]): C | null {
    const last = ratings.filter(a => a.subject === subjectOf(card.id) && (!a.card || !card.uuid || a.card[1] === card.uuid)).pop();
    const state = last?.shown as RatedState | undefined;
    return state && state.review_count > (card.review_count ?? 0) ? { ...card, ...state } : null;
}

/** Is it due now? */
export const owed = (card: Flashcard) => !card.next_review || Date.parse(card.next_review) <= Date.now();

/**
 * Cards as `load` answers, brought up to what was rated here and may not have
 * reached the server when it answered. With `due`, a card rated onto a later
 * day is left out.
 */
export async function cardsAsRated<C extends Flashcard>(load: () => Promise<C[]>, { due = false } = {}): Promise<C[]> {
    await answersKnown();
    // Before and after: one of them may arrive while the list is on its way.
    const before = ratingsHere();
    const cards = await load();
    const ratings = [...new Map([...before, ...ratingsHere()].map(a => [a.id, a])).values()];
    if (!ratings.length) return cards;
    return cards.flatMap((card) => {
        const now = ratedHere(card, ratings);
        return now ? (due && !owed(now) ? [] : [now]) : [card];
    });
}

/** Is a rating of this card (or this one rating of it) still on its way to the server? */
export const useRatingWaits = (cardId: number | undefined, name?: string): boolean =>
    useWaiting(waiting => waiting.some(a => a.kind === 'rating' && (name ? a.id === name : a.subject === subjectOf(cardId ?? -1))));
