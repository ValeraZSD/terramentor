// The cards that can be asked without the computer. Pictures and sounds are not
// in a download, so a card whose question is one waits until they can be shown
// (server/cardFiles.js, by which the device's own lists leave them out). This is
// for the cards a page has in hand already.
import { useEffect, useRef } from 'react';
import { asksWithFile } from '../../server/cardFiles.js';
import type { ReviewQueue } from '../hooks/useReviewQueue';
import { useServerDown } from '../hooks/useServerDown';
import type { Flashcard } from '../types';
import { serverDown } from '../utils/serverReach';
import { coursesOpen } from './courses';
import { useCoursesOpen } from './downloads';

/** Can this card be asked now? */
export const askedNow = (card: Flashcard): boolean => !(serverDown() && coursesOpen() && asksWithFile(card));

/** Studied from the courses on this device, without their pictures and sounds? */
export function useFilesAway(): boolean {
    const down = useServerDown(), open = useCoursesOpen();
    return down && open;
}
const everyCard = () => true;
const inWords = (card: Flashcard) => !asksWithFile(card);
/** `askedNow`, live. The same function for as long as the answer is. */
export const useAskedNow = (): (card: Flashcard) => boolean => (useFilesAway() ? inWords : everyCard);

/**
 * A run under way lets go of the cards that ask with a picture or a sound for as
 * long as the computer is gone: also of one that a ladder or an undo brings back.
 * The card on the screen as it goes stays until it is answered: its picture is there. `busy`: an
 * answer is on its way, and the queue moves once it is.
 */
export function useCardsLeftBehind(queue: ReviewQueue, cards: readonly Flashcard[], busy: boolean, left: (unanswered: number[]) => void): void {
    const away = useFilesAway();
    const wasHere = useRef(false), shown = useRef<{ index: number; asked: number } | null>(null);
    useEffect(() => {
        if (!away) { wasHere.current = cards.length > 0; shown.current = null; return; }
        // Turned over, it was seen: also one that an undo brings back.
        if (wasHere.current || queue.flipped) shown.current = { index: queue.index, asked: queue.asked };
        wasHere.current = false;
        if (shown.current?.index !== queue.index || shown.current.asked !== queue.asked) shown.current = null;
        if (busy) return;
        const unanswered = queue.letGo(i => asksWithFile(cards[i]), shown.current?.index ?? null);
        if (unanswered.size) left([...unanswered]);
    });
}
