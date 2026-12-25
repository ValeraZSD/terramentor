import { useEffect, useState } from 'react';
import { api } from '../../api';
import type { DaysOffDraft, DaysOffPreview } from './breakData';
import { useBreaks } from './useBreaks';

/**
 * What new days off would do, asked for while `on` and again when the stored
 * ones change. `ready`: the answer on screen is for exactly these dates, so they
 * may be saved. Until then the last answer stays, for a screen to draw faded:
 * the lines under a date do not jump at every change of it.
 */
export function useDaysOffPreview({ first, last }: DaysOffDraft, on: boolean, without: number[] = []) {
    const stored = useBreaks(false).data?.breaks.map(b => b.id).join();
    const others = without.join();
    const asked = [first, last, others, stored].join('|');
    const [answer, setAnswer] = useState<{ asked: string; seen: DaysOffPreview | null; refusal: string | null } | null>(null);
    useEffect(() => {
        if (!on) return;
        let live = true;
        const say = (seen: DaysOffPreview | null, refusal: string | null) => { if (live) setAnswer({ asked, seen, refusal }); };
        api.previewDaysOff(first, last, others ? others.split(',').map(Number) : []).then(d => say(d, null), (err: Error) => say(null, err.message));
        return () => { live = false; };
    }, [on, asked, first, last, others]);
    const current = answer?.asked === asked;
    return { seen: answer?.seen ?? null, refusal: current ? answer.refusal : null, ready: current && answer.seen != null };
}
