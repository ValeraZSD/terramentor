import { useCallback, useEffect, useState } from 'react';
import type { BreaksData, DaysOffPreview } from './breakData';

const ask = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const r = await fetch(`/api${path}`, { headers: { 'Content-Type': 'application/json' }, ...init });
    if (!r.ok) throw new Error(String(r.status));
    return r.json() as Promise<T>;
};

/** The learner's days off and the plan for coming back, with the writes on them. */
export function useBreaks(on = true) {
    const [data, setData] = useState<BreaksData | null>(null);
    const load = useCallback(() => { ask<BreaksData>('/breaks').then(setData, () => { /* the screen goes on without it */ }); }, []);
    useEffect(() => { if (on) load(); }, [on, load]);
    const preview = useCallback((first: string, last: string) => ask<DaysOffPreview>(`/breaks/preview?first=${first}&last=${last}`), []);
    const write = useCallback(async (path: string, method: string, body?: unknown) => {
        try { setData(await ask<BreaksData>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })); return true; } catch { return false; }
    }, []);
    return { data, preview, write, load };
}
