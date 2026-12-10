import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { EXPLAIN_HELP_EVENT } from '../utils/lessonSelection';

/**
 * Hears Explain pressed on an unanswered item inside `ref` (`explainRegion`
 * with `unanswered`): `onHelp` gets the region's `item`, or '' when it names
 * none. The answer that item then gets was helped, and the surface that
 * records it leaves it out of the evidence, the way it leaves out an answer
 * nobody marked. Explain itself never waits for this.
 */
export function useExplainHelp(ref: RefObject<HTMLElement | null>, onHelp: (item: string) => void) {
    const latest = useRef(onHelp);
    latest.current = onHelp;
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const heard = (e: Event) => {
            const at = e.target instanceof HTMLElement ? e.target : null;
            latest.current(at?.getAttribute('data-explain-item') ?? '');
        };
        el.addEventListener(EXPLAIN_HELP_EVENT, heard);
        return () => el.removeEventListener(EXPLAIN_HELP_EVENT, heard);
    });
}
