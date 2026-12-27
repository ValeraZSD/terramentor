// The cards that can be asked without the computer. Pictures and sounds are not
// in a download, so a card whose question is one waits until they can be shown
// (server/cardFiles.js, by which the device's own lists leave them out). This is
// for the cards a page has in hand already.
import { useEffect, useEffectEvent } from 'react';
import { asksWithFile } from '../../server/cardFiles.js';
import { useServerDown } from '../hooks/useServerDown';
import type { Flashcard } from '../types';
import { serverDown } from '../utils/serverReach';
import { coursesOpen } from './courses';
import { useCoursesOpen } from './downloads';

/** Can this card be asked now? */
export const askedNow = (card: Flashcard): boolean => !(serverDown() && coursesOpen() && asksWithFile(card));

/** The same, live. */
export function useAskedNow(): (card: Flashcard) => boolean {
    const down = useServerDown(), open = useCoursesOpen();
    return down && open ? card => !asksWithFile(card) : everyCard;
}
const everyCard = () => true;

/** Tells a run under way that the computer has gone: what it still has to ask with a picture or a sound leaves it. */
export function useCardsLeftBehind(leave: (gone: (card: Flashcard) => boolean) => void): void {
    const down = useServerDown(), open = useCoursesOpen();
    const tell = useEffectEvent(() => leave(asksWithFile));
    useEffect(() => { if (down && open) tell(); }, [down, open]);
}
