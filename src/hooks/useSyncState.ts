// This computer's sync with an account, read once for the whole page.
//
// `useSyncWatch` is mounted once, in App, past the lock screen. It reads
// `GET /api/sync-client/state`, then again:
//   - every 1.5 s while something is happening (waiting for the browser,
//     looking at both libraries, the first copy, a round);
//   - every 5 s while the Sync section is on screen;
//   - every 15 s while this computer is connected (cheap: a local read);
//   - never on a copy that cannot connect (`available: false`).
// It also tells the computer when the window gets focus (a round, unless one
// ran a moment ago), and when a round brought changes from the account, it
// reloads what the open screens show, so an edit made on another computer
// appears here without a restart.
//
// `useSyncState` is what a screen reads; `refreshSyncState` asks again at
// once (after a press).

import { useEffect, useState } from 'react';
import { api, EVIDENCE_CHANGED } from '../api';
import { useStore } from '../store';
import type { SyncPhase, SyncState } from '../types';

const BUSY: ReadonlySet<SyncPhase> = new Set(['waiting', 'checking', 'copying', 'syncing']);
const BUSY_MS = 1500;
const WATCHED_MS = 5000;
const CONNECTED_MS = 15_000;

let shared: SyncState | null = null;
const listeners = new Set<(s: SyncState | null) => void>();
let watchers = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let reading: Promise<void> | null = null;
let started = false;
let lastRoundAt: number | null = null;

function publish(s: SyncState | null) {
    shared = s;
    for (const l of listeners) l(s);
}

function nextDelay(s: SyncState | null): number | null {
    if (!s?.available) return null;
    if (s.phase && BUSY.has(s.phase)) return BUSY_MS;
    if (watchers > 0) return WATCHED_MS;
    return s.connection ? CONNECTED_MS : null;
}

function schedule() {
    if (timer) clearTimeout(timer);
    timer = null;
    const delay = nextDelay(shared);
    if (delay != null && document.visibilityState !== 'hidden') timer = setTimeout(() => void refreshSyncState(), delay);
}

/** A round that brought changes: the open screens read the library again. */
function noticeRound(s: SyncState) {
    const at = s.lastRound?.at ?? null;
    if (at == null || at === lastRoundAt) return;
    const first = lastRoundAt == null;
    lastRoundAt = at;
    if (first || !s.lastRound?.applied) return;
    const store = useStore.getState();
    void store.loadProjects({ silent: true });
    if (store.currentProjectId) void store.refreshNodes();
    window.dispatchEvent(new Event(EVIDENCE_CHANGED));
}

/**
 * Read the state now (once at a time), publish it, and plan the next read.
 * `fresh`: after a press, a read that started before it may say the state
 * before it; wait for that one, then read again.
 */
export function refreshSyncState(fresh = false): Promise<void> {
    if (reading) return fresh ? reading.then(() => refreshSyncState()) : reading;
    reading = (async () => {
        try {
            const s = await api.getSyncState();
            noticeRound(s);
            publish(s);
        } catch {
            // Not answered (a lock, a restart): keep what is shown, ask again later.
        } finally {
            reading = null;
            schedule();
        }
    })();
    return reading;
}

function onFocus() {
    const s = shared;
    if (!s?.available || !s.connection || !s.mayPress) return;
    void api.syncFocus().catch(() => { /* the next read says how it went */ });
    void refreshSyncState();
}

function onVisible() {
    if (document.visibilityState === 'visible') void refreshSyncState();
}

/** Mounted once, in App: the first read, and the focus nudge. `enabled` once past the lock screen. */
export function useSyncWatch(enabled: boolean) {
    useEffect(() => {
        if (!enabled || started) return;
        started = true;
        void refreshSyncState();
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onVisible);
    }, [enabled]);
}

/**
 * The state, `null` until the first read. `watching` while the Sync section is
 * on screen, which reads it more often.
 */
export function useSyncState(watching = false): SyncState | null {
    const [state, setState] = useState<SyncState | null>(shared);
    useEffect(() => {
        listeners.add(setState);
        if (shared !== state) setState(shared);
        return () => { listeners.delete(setState); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    useEffect(() => {
        if (!watching) return;
        watchers++;
        void refreshSyncState();
        return () => { watchers--; schedule(); };
    }, [watching]);
    return state;
}

/** Publish an answer a press already brought back (`disconnect`, `cancel`). */
export function takeSyncState(s: SyncState) {
    noticeRound(s);
    publish(s);
    schedule();
}
