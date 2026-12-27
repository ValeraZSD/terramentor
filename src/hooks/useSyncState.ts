// This computer's sync with an account, read once for the whole page.
//
// `useSyncWatch` is mounted once, in App, past the lock screen. It reads
// `GET /api/sync-client/state`, then again:
//   - every 1.5 s while something is happening (waiting for the browser,
//     looking at both libraries, the first copy, a round);
//   - every 5 s while the Sync section is on screen;
//   - every 15 s while this computer is connected (cheap: a local read);
//   - never on a copy that cannot connect (`available: false`);
//   - while no read has answered yet: after 2, 5 and 15 s, then each minute.
// It also tells the computer when the window gets focus (a round, unless one
// ran a moment ago), and when a round brought changes from the account, it
// reloads what the open screens show, so an edit made on another computer
// appears here without a restart.
//
// `useSyncState` is what a screen reads; `refreshSyncState` asks again at
// once (after a press).

import { useEffect, useState } from 'react';
import { api, EVIDENCE_CHANGED } from '../api';
import { refreshCourse, useStore } from '../store';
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
let seenChanges: number | null = null;
// A reload that failed is tried again with the next reads: at once a few
// times, then once a minute, until it is through.
const RELOAD_TRIES = 4;
const RELOAD_LATER_MS = 60_000;
let triesLeft = 0;
let reloadedAt = 0;
let reloadOwed = false;
let reloadSeq = 0;
// Reads that went unanswered in a row while the state is still unknown.
let failedReads = 0;
const UNKNOWN_RETRY_MS = [2000, 5000, 15_000, 60_000];

function publish(s: SyncState | null) {
    shared = s;
    for (const l of listeners) l(s);
}

function nextDelay(s: SyncState | null): number | null {
    // Never read yet and the last read failed: ask again, slower each time.
    // A copy that said it cannot connect (`available: false`) is not asked again.
    if (s == null) return failedReads > 0 ? UNKNOWN_RETRY_MS[Math.min(failedReads, UNKNOWN_RETRY_MS.length) - 1] : null;
    if (!s.available) return null;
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

/**
 * Rounds that brought changes: the open screens read the library again (the
 * course list, the library's settings, the open course's outline, plan and
 * dashboard, the open topic's resources). Counted by the
 * computer (`changes`), so rounds between two reads (a hidden window reads
 * nothing) still count, and the first round after this screen's first read
 * does too; the first read itself is what the screens already show.
 */
function noticeRound(s: SyncState) {
    const n = s.changes;
    if (typeof n !== 'number') return;
    const before = seenChanges;
    seenChanges = n;
    if (before != null && n !== before) triesLeft = RELOAD_TRIES;
    else if (!reloadOwed || (triesLeft <= 0 && Date.now() - reloadedAt < RELOAD_LATER_MS)) return;
    void reloadScreens();
}

async function reloadScreens() {
    const seq = ++reloadSeq;
    reloadOwed = false;
    triesLeft--;
    reloadedAt = Date.now();
    const { currentProjectId, selectedNodeId, feedHeader, feedCards, feedLoading, feedLoadError, feedScope, loadSettings, loadResources, loadProjects, loadFeed } = useStore.getState();
    const settings = loadSettings().then(read => { if (!read) throw new Error('the settings did not load'); });
    // The course list first: the open course's pace is read only when the
    // list says it has dates, and those may be what just arrived.
    const course = loadProjects({ silent: true }).then(async () => {
        if (currentProjectId) await refreshCourse();
        if (useStore.getState().projectsLoadError) throw new Error('the course list did not load');
    });
    const resources = selectedNodeId != null ? loadResources(selectedNodeId) : null;
    // Today asks for its cards once. Asked before the first courses came, it
    // would say "No active courses yet" over them, also when
    // that answer is still on its way; with cards, it is being read.
    const feed = feedCards.length === 0 && (feedHeader || feedLoading || feedLoadError)
        ? loadFeed(feedScope).then(() => { if (useStore.getState().feedLoadError) throw new Error('the feed did not load'); }) : null;
    window.dispatchEvent(new Event(EVIDENCE_CHANGED));
    const done = await Promise.allSettled([settings, course, resources, feed]);
    if (seq === reloadSeq) reloadOwed = done.some(d => d.status === 'rejected');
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
            failedReads = 0;
            noticeRound(s);
            publish(s);
        } catch {
            // Not answered (a lock, a restart): keep what is shown, ask again later.
            failedReads++;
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
