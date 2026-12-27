import { useEffect, useRef } from 'react';

/**
 * Close the page of a project that is no longer in the list: a deck the app
 * took away because no word reached it, or a course deleted on another device.
 * Only one seen here: a course just made may open before the list holds it.
 */
export function useLeaveGoneProject(openId: number | null, inList: boolean, close: () => void) {
    const seen = useRef<number | null>(null);
    useEffect(() => {
        if (openId == null) return;
        if (inList) seen.current = openId;
        else if (seen.current === openId) {
            seen.current = null;
            close();
        }
    }, [openId, inList, close]);
}
