// The cards that can be asked without the computer. A card whose question is a
// picture or a sound waits where its file has not come to this device (media.ts;
// server/cardFiles.js, by which the device's own lists leave it out). This is for
// the cards a page has in hand already.
import { useCallback, useEffect, useRef, useState } from 'react';
import { asksWithFile, frontHere } from '../../server/cardFiles.js';
import type { ReviewQueue } from '../hooks/useReviewQueue';
import { useServerDown } from '../hooks/useServerDown';
import type { Flashcard } from '../types';
import { serverDown } from '../utils/serverReach';
import { coursesOpen, lacksFiles } from './courses';
import { useCoursesOpen, useHeld } from './downloads';
import { filesHere, lookForFiles, useFilesHere } from './media';

/** Can it be asked from what is on this device? */
const askedHere = (card: Flashcard, here: ReadonlySet<string>): boolean => !asksWithFile(card) || frontHere(card.media, hash => here.has(hash));

/** Can this card be asked now? */
export const askedNow = (card: Flashcard): boolean => !(serverDown() && coursesOpen()) || askedHere(card, filesHere());

/** Studied from the courses on this device? */
export function useOnCopy(): boolean {
    const down = useServerDown(), open = useCoursesOpen();
    return down && open;
}
/** And some of their pictures or sounds are not here: cards that ask with those wait. */
export function useFilesAway(): boolean {
    const onCopy = useOnCopy(), held = useHeld();
    return onCopy && held.some(lacksFiles);
}
const everyCard = () => true;
/** `askedNow`, live. The same function for as long as the answer is. */
export function useAskedNow(): (card: Flashcard) => boolean {
    const onCopy = useOnCopy(), here = useFilesHere();
    const fromHere = useCallback((card: Flashcard) => askedHere(card, here), [here]);
    return onCopy ? fromHere : everyCard;
}

/**
 * A run under way lets go of the cards that ask with a picture or a sound for as
 * long as the computer is gone: also of one that a ladder or an undo brings back.
 * The card on the screen as it goes stays until it is answered: its picture is there. `busy`: an
 * answer is on its way, and the queue moves once it is.
 */
export function useCardsLeftBehind(queue: ReviewQueue, cards: readonly Flashcard[], busy: boolean, left: (unanswered: number[]) => void): void {
    const away = useOnCopy(), here = useFilesHere();
    const wasHere = useRef(false), shown = useRef<{ index: number; asked: number } | null>(null);
    // Files may have come since this page last looked: it looks again before it lets a card go.
    const [looked, setLooked] = useState(false);
    useEffect(() => {
        let old = false; // The computer answered before the look did.
        setLooked(false);
        if (away) void lookForFiles().then(() => { if (!old) setLooked(true); });
        return () => { old = true; };
    }, [away]);
    useEffect(() => {
        if (!away) { wasHere.current = cards.length > 0; shown.current = null; return; }
        // Turned over, it was seen: also one that an undo brings back.
        if (wasHere.current || queue.flipped) shown.current = { index: queue.index, asked: queue.asked };
        wasHere.current = false;
        if (shown.current?.index !== queue.index || shown.current.asked !== queue.asked) shown.current = null;
        if (busy || !looked) return;
        const unanswered = queue.letGo(i => !askedHere(cards[i], here), shown.current?.index ?? null);
        if (unanswered.size) left([...unanswered]);
    });
}
