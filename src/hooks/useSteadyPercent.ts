import { useEffect, useRef, useState } from 'react';
import { motionReduced } from '../utils/accessibility';

/**
 * A percentage that is read every so often, counted up between two readings so
 * the number and its bar move on instead of jumping. It only ever shows what
 * has been reached: it runs up TO the last reading, never past it. Anything
 * going down (a new download) is shown at once, and so is everything under
 * reduced motion.
 */
export function useSteadyPercent(target: number | null, overMs = 500): number | null {
    const at = useRef(target ?? 0);
    const [shown, setShown] = useState(target);
    useEffect(() => {
        if (target === null || target <= at.current || motionReduced()) {
            at.current = target ?? 0;
            setShown(target);
            return;
        }
        const from = at.current;
        const began = performance.now();
        let frame = requestAnimationFrame(function count(now) {
            const part = Math.min(1, Math.max(0, now - began) / overMs);
            at.current = from + (target - from) * part;
            setShown(Math.floor(at.current));
            if (part < 1) frame = requestAnimationFrame(count);
        });
        return () => cancelAnimationFrame(frame);
    }, [target, overMs]);
    return shown;
}
