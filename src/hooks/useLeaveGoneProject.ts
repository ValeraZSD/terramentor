import { useEffect, useRef } from 'react';

type Row = { card_count?: number; list_waiting?: number };

/**
 * Close the page of a deck that had no card yet, was still waiting for its
 * words and is no longer in the list: the app took it away because no word
 * reached it. Any other project that leaves the list is left open here.
 */
export function useLeaveGoneProject(openId: number | null, row: Row | undefined, close: () => void) {
    const seen = useRef<number | null>(null);
    const inList = !!row;
    const wordless = !!row?.list_waiting && !row.card_count;
    useEffect(() => {
        if (openId == null) return;
        if (inList) seen.current = wordless ? openId : null;
        else if (seen.current === openId) {
            seen.current = null;
            close();
        }
    }, [openId, inList, wordless, close]);
}
