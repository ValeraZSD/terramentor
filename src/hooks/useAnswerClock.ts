import { useEffect, useMemo } from 'react';
import { createAnswerClock, createAnswerClocks, type AnswerClock, type AnswerClocks, type AnswerTiming } from '../utils/answerClock';

/** Calls `onVisibility` whenever the page is hidden or shown again. */
function useVisibility(onVisibility: () => void) {
    useEffect(() => {
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, [onVisibility]);
}

/**
 * An answer clock for the item named by `key`, started afresh whenever the key
 * changes (the next question), counting visible time only.
 */
export function useAnswerClock(key: unknown): AnswerClock {
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new item is a new clock
    const clock = useMemo(() => createAnswerClock(), [key]);
    useVisibility(clock.visibility);
    return clock;
}

/**
 * Answer clocks for a screen that moves between items: `current` is the item
 * on screen (null: none), `round` names the set (a new round, new clocks),
 * `earlier` what a round taken up again had come to.
 */
export function useAnswerClocks<K>(current: K | null, round: unknown, earlier?: readonly (readonly [K, AnswerTiming])[]): AnswerClocks<K> {
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new round is new clocks
    const clocks = useMemo(() => createAnswerClocks<K>(undefined, earlier), [round]);
    useEffect(() => { if (current != null) clocks.show(current); }, [clocks, current]);
    useVisibility(clocks.visibility);
    return clocks;
}
