// What the feed shows of the answers this device still has to send
// (`src/offline/answerStore.ts`): a card answered with no connection is done
// here, whatever a stream composed by the server says.
import { ratedHere, owed } from '../offline/ratings';
import { useWaiting, type WaitingAnswer } from '../offline/answerStore';
import type { FeedCard } from '../types';
import type { GradedAnswer } from './grading';

/** What a question card shows for its answer. */
export interface ShownAnswer { correct: boolean; answer: string }

/**
 * The waiting save of the feed card `key`, if there is one. A question card's
 * key names a position in its bank, which a report on the computer can shift to
 * another question: with the card's `uuid` given, a save of another question is
 * not this card's.
 */
export function keptFeedAnswer(key: string, uuid: string | undefined, from: readonly WaitingAnswer[]): WaitingAnswer | null {
    return from.find(a => a.kind === 'feed' && a.body.key === key
        && (!uuid || !a.body.uuid || a.body.uuid === uuid)) ?? null;
}

/** The waiting save of the feed card `key`, live: null once it was sent. */
export const useKeptFeedAnswer = (key: string, uuid?: string): WaitingAnswer | null =>
    useWaiting(waiting => keptFeedAnswer(key, uuid, waiting));

/** Was the save of the feed card `key` taken only after it had waited? */
export const useSavedLate = (key: string, uuid?: string): boolean =>
    useWaiting((_, saved) => !!keptFeedAnswer(key, uuid, saved));

/** What the card showed for a kept answer, only in the shape it is read in. */
export function shownAnswer<T extends ShownAnswer>(kept: WaitingAnswer | null): T | null {
    const s = kept?.shown as Partial<ShownAnswer> | null | undefined;
    return s && typeof s === 'object' && typeof s.correct === 'boolean' && typeof s.answer === 'string' ? s as T : null;
}

/** The question uuid a feed card carries, if any. */
function questionUuid(card: FeedCard): string | undefined {
    const uuid = (card as { question?: { uuid?: unknown } }).question?.uuid;
    return typeof uuid === 'string' ? uuid : undefined;
}

/**
 * A page of the stream as this device has answered it: the cards it is done
 * with and what its questions showed, a flashcard as its last rating here left
 * it, and no opening question asked twice. `answers` are the ones the server may not have counted yet.
 */
export function asAnsweredHere(cards: FeedCard[], answers: readonly WaitingAnswer[]): { cards: FeedCard[]; done: Record<string, true>; answers: Record<string, GradedAnswer> } {
    const done: Record<string, true> = {};
    const graded: Record<string, GradedAnswer> = {};
    if (!answers.length) return { cards, done, answers: graded };
    const ratings = answers.filter(a => a.kind === 'rating');
    const asked = new Set(answers.filter(a => a.kind === 'pre-questions').map(a => a.subject));
    const shown = cards.map((card) => {
        const kept = keptFeedAnswer(card.key, questionUuid(card), answers);
        if (kept) done[card.key] = true;
        const verdict = card.kind === 'question' ? shownAnswer<GradedAnswer>(kept) : null;
        if (verdict) graded[card.key] = verdict;
        if (card.kind === 'flashcard') {
            const rated = ratedHere(card.card, ratings);
            if (!rated) return card;
            if (!owed(rated)) done[card.key] = true;
            return { ...card, card: rated };
        }
        // The computer has its topic as not proven for as long as it lacks the check that was passed here.
        if (card.kind === 'checkpoint' && !(card.nodeStatus === 'completed' && card.eligible) && answers.some(a => passedHere(a, card.nodeId))) done[card.key] = true;
        return card.kind === 'lesson' && card.preQuestions && asked.has(preQuestionsSubject(card.nodeId)) ? { ...card, preQuestions: undefined } : card;
    });
    return { cards: shown, done, answers: graded };
}

const toldOfCheck = ({ kind, body, shown }: WaitingAnswer, nodeId: number) => (kind === 'check' && body.nodeId === nodeId ? (shown ?? {}) as { passed?: boolean } : null);

export const passedHere = (answer: WaitingAnswer, nodeId: number) => !!toldOfCheck(answer, nodeId)?.passed;

/** Is a check of this topic on its way whose result only the computer can say? Live. */
export const useResultToCome = (nodeId: number): boolean =>
    useWaiting(waiting => waiting.some((a) => {
        const told = a.refused === undefined ? toldOfCheck(a, nodeId) : null;
        return told !== null && told.passed === undefined;
    }));

export const preQuestionsSubject = (nodeId: number) => `pre-questions:${nodeId}`;
