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
import { useEffect, useState } from 'react';
import { newAttemptId } from '../api';
import type { Flashcard } from '../types';
import { computeSrsUpdate, isCardGone, requeueAt, SRS_STATE_FIELDS, type ReviewRating, type SrsUpdate } from '../utils/srs';
import { giveAnswer, onAnswerSettled } from './answerSender';
import { allAnswers, answersKnown, forgetAnswer, isStored, useWaiting, waitingAnswers, type Named, type WaitingAnswer } from './answerStore';
import { sameSource } from './fromDevice';
import { topicName } from './topicNames';

/** What Undo needs of a rating: its name, and the card before it. */
export interface GivenRating<C extends Flashcard = Flashcard> { name: string; before: C }

/** Taken back on this page: a list of the ratings made before that still has them. */
const takenBack = new Set<string>();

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
    const now = { ...card, ...shown, ...(sent.saved ? sent.reply : null) };
    return { given: { name, before: card }, card: now, backAt: requeueAt(now) };
}

/**
 * Take a rating back. Resolves with what changes on the card: the server's
 * reply, or the schedule it had before. Its text may have been edited since.
 * Throws what the server said when it will not.
 */
export async function unrateCard<C extends Flashcard>({ name, before }: GivenRating<C>): Promise<Partial<C>> {
    takenBack.add(name);
    const sent = giveAnswer<Partial<C>>({ ...about(before), kind: 'undo', body: { undo_answer: name } });
    // The undo is on its way by now. A rating it overtakes counts for nothing
    // when it arrives, so one still here has no reason to go. That holds too
    // where this device stored the rating and has no room for the undo: sent by
    // the next page, the rating would stand. (One the server has, its reply
    // lost, stands if the undo is lost: keeping it here would not change that.)
    void forgetAnswer(name);
    const done = await sent;
    const schedule = Object.fromEntries(SRS_STATE_FIELDS.map(f => [f, before[f as keyof C]])) as Partial<C>;
    return { ...schedule, ...(done.saved ? done.reply : null) };
}

const ratingsHere = (): WaitingAnswer[] => allAnswers().filter(a => a.kind === 'rating' && a.refused === undefined);

/**
 * The card as this device last rated it, when that is not in `card` yet; else
 * null. It is not when the card has fewer reviews, or had its last one before
 * this rating by the server's clock: another device may have rated it since
 * this one read it, and then the counts say nothing.
 */
export function ratedHere<C extends Flashcard>(card: C, ratings: readonly WaitingAnswer[]): C | null {
    const last = ratings.filter(a => a.subject === subjectOf(card.id) && !takenBack.has(a.id) && (!a.card || !card.uuid || a.card[1] === card.uuid)).pop();
    const state = last?.shown as RatedState | undefined;
    if (!last || !state) return null;
    const newer = state.review_count > (card.review_count ?? 0)
        || (last.at ?? NaN) + (last.offset ?? 0) > Date.parse(card.last_reviewed ?? '');
    return newer ? { ...card, ...state } : null;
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
    return sameSource(cards, cards.flatMap((card) => {
        const now = ratedHere(card, ratings);
        return now ? (due && !owed(now) ? [] : [now]) : [card];
    }));
}

/**
 * Does a rating of this card wait to be sent, or was one saved after it had
 * waited? With `name` the rating of that name: a stream can hold a card twice.
 */
export const useCardWaits = (cardId: number, name?: string): 'rating' | 'saved' | null =>
    useWaiting((waiting, saved) => {
        const ofCard = (a: WaitingAnswer) => a.kind === 'rating' && (name ? a.id === name : a.subject === subjectOf(cardId));
        return waiting.some(ofCard) ? 'rating' : saved.some(ofCard) ? 'saved' : null;
    });
/**
 * Which of these ratings, by name, wait to be sent? The taking back of one is no
 * news to a learner who is asked the card again, unless the page has to stay
 * open for it. `saved`: none waits any more, all were taken, and the learner has
 * rated no card and taken nothing back since.
 */
export const useRatingsWait = (names: readonly string[]): 'ratings' | 'undo' | 'saved' | null =>
    useWaiting((waiting, saved) => {
        if (waiting.some(a => names.includes(a.id))) return 'ratings';
        const undos = waiting.filter(a => undoes(a, names));
        if (undos.length) return undos.some(a => !isStored(a.id)) ? 'undo' : null;
        if (!saved.some(a => a.latest && names.includes(a.id))) return null;
        // One that was refused is still held. One just pressed has no name here until it is answered or waits.
        const onItsWay = (a: WaitingAnswer) => (a.kind === 'rating' || a.kind === 'undo') && a.refused === undefined && !waiting.includes(a);
        return allAnswers().some(a => names.includes(a.id) || onItsWay(a)) ? null : 'saved';
    });
/** What the server said only once it was reached. `gone`: it no longer has the card. */
interface RefusedLate { cardId: number; name: string; gone: boolean }
/**
 * The server will not have a rating given in this session, or its taking back,
 * and could only say so once that reached it: the card was deleted on another
 * device, or reported there. `heard` does what the session does when that is
 * known at once. Not while the session is `busy`: a rating on its way moves the
 * queue on from what it was when it was given, and a list on its way is of
 * other cards.
 */
export function useRefusedMeanwhile(busy: boolean, heard: (refused: RefusedLate) => void): void {
    const [refused, setRefused] = useState<RefusedLate[]>([]);
    useEffect(() => onAnswerSettled(({ answer, outcome, watched, error }) => {
        // The screen that waits for the reply does this itself.
        if (outcome !== 'refused' || watched || (answer.kind !== 'rating' && answer.kind !== 'undo')) return;
        setRefused(all => [...all, { cardId: Number(answer.subject.slice(subjectOf(0).length - 1)), name: answer.id, gone: isCardGone(error) }]);
    }), []);
    useEffect(() => {
        if (busy || !refused.length) return;
        setRefused(all => all.slice(1));
        heard(refused[0]);
    });
}
const undoes = (a: WaitingAnswer, names: readonly string[]) => a.kind === 'undo' && names.includes(String(a.body.undo_answer));
/** Of these ratings the ones there is still something to say of (`useRatingsWait`) when a session starts another round. */
export const stillWaiting = (names: string[]): string[] =>
    names.filter(name => waitingAnswers().some(a => a.id === name || undoes(a, [name])));
