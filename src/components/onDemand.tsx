import { useEffect, useSyncExternalStore } from 'react';

/**
 * Code the first screen can do without, fetched by its own import and held once
 * it is here.
 *
 * Not `React.lazy`: a lazy suspends even when its module has already arrived,
 * so the first opening after a preload still draws one empty frame. Here the
 * module is state: once it has loaded, whatever uses it draws at once.
 *
 * Two ways to ask. `preload` is ahead of need (an idle moment after the first
 * screen): a failure is forgotten, and the first real use asks again. `need` is
 * somebody waiting: its failure is kept in `error` for the screen that waits.
 */
type State<M> = { code: M | null; error: Error | null };

export interface OnDemand<M> {
    get: () => State<M>;
    subscribe: (heard: () => void) => () => void;
    preload: () => Promise<void>;
    need: () => Promise<void>;
    /** Drop a failure that has been reported, so the next use tries again. */
    forget: () => void;
}

export function onDemand<M>(load: () => Promise<M>): OnDemand<M> {
    let state: State<M> = { code: null, error: null };
    let request: Promise<void> | null = null;
    let awaited = false;
    const heard = new Set<() => void>();
    const set = (next: State<M>) => { state = next; for (const fn of heard) fn(); };
    const start = () => {
        if (state.code) return Promise.resolve();
        request ??= load()
            .then(
                (code) => set({ code, error: null }),
                (e: unknown) => { if (awaited) set({ code: null, error: e instanceof Error ? e : new Error(String(e)) }); },
            )
            .finally(() => { request = null; awaited = false; });
        return request;
    };
    return {
        get: () => state,
        subscribe: (fn) => { heard.add(fn); return () => { heard.delete(fn); }; },
        preload: start,
        need: () => { awaited = true; return start(); },
        forget: () => { if (state.error) set({ code: null, error: null }); },
    };
}

/** What has arrived so far; asks for it while `wanted`. */
export function useOnDemand<M>(source: OnDemand<M>, wanted: boolean): State<M> {
    const state = useSyncExternalStore(source.subscribe, source.get, source.get);
    const missing = wanted && !state.code && !state.error;
    useEffect(() => { if (missing) void source.need(); }, [missing, source]);
    return state;
}
