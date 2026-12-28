import { useEffect, useRef } from 'react';

/**
 * Close the page of a deck that was still waiting for its words and is no
 * longer in the list: the app took it away because no word reached it. Any
 * other project that leaves the list keeps its page, which says it is gone.
 */
export function useLeaveGoneProject(openId: number | null, inList: boolean, waiting: boolean, close: () => void) {
    const seen = useRef<number | null>(null);
    useEffect(() => {
        if (openId == null) return;
        if (inList) seen.current = waiting ? openId : null;
        else if (seen.current === openId) {
            seen.current = null;
            close();
        }
    }, [openId, inList, waiting, close]);
}
