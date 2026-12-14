/**
 * The study clock in the browser: what it listens to, when it sends, and the live count of
 * today's time. The rule itself is `src/utils/studyTime.ts`.
 *
 * A teaching screen calls `useStudyClock` with its topic and what the learner is doing with
 * it. A dialog calls it with nothing (`Modal` does), so a ledger opened over the feed is not
 * time on the feed.
 *
 * Counts as use: a key, tap, pointer move, wheel, scroll, typing, and a video or clip PLAYING.
 * A widget or p5 sketch is a sandboxed frame whose events never reach this document, so its
 * harness posts `{type: 'active'}` and the host forwards it (`utils/frameActivity.ts`) after
 * checking the sender. Present means page visible AND window focused; focus inside our own
 * frames still counts (`document.hasFocus()`).
 *
 * Counted time goes to `POST /api/study-time` every half minute and when the window is left
 * (with `keepalive`). One request at a time; a failed one is resent under the SAME flush id,
 * which the server writes once. Nothing is kept across page loads, so a library swapped under
 * the same origin never receives another library's topics.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { api, newAttemptId } from '../api';
import { onFrameActivity } from '../utils/frameActivity';
import { todayStr } from '../utils/tree';
import {
    createStudyClock, sumForDay,
    type StudyEntry, type StudyLayer, type StudyTarget,
} from '../utils/studyTime';

const clock = createStudyClock();

/** How often counted time is sent while the learner studies. */
const FLUSH_EVERY_MS = 30_000;
/** Activity events closer together than this are one action. */
const ACT_EVERY_MS = 1_000;

type Batch = { flushId: string; entries: StudyEntry[] };

let installed = false;
let nextClaimId = 1;
let lastActAt = 0;

/** In flight right now; its entries are not in the server's `today` yet. */
let sending: { batch: Batch; done: Promise<void> } | null = null;
/** A send that failed, resent as it is before anything newer. */
let unsent: Batch | null = null;
/** The server's own total for the learner's day, as of the last answer. */
let today: { date: string; ms: number } | null = null;
/** The device date an empty flush last asked for a new day on. */
let askedOn: string | null = null;

const listeners = new Set<() => void>();
const changed = () => { for (const l of listeners) l(); };

const here = () => document.visibilityState === 'visible' && document.hasFocus();

function onActivity() {
    const now = Date.now();
    if (now - lastActAt < ACT_EVERY_MS) return;
    lastActAt = now;
    if (!clock.isPresent()) {
        if (!here()) return;
        clock.arrive(now);
    }
    clock.act(now);
    changed();
}

function leave() {
    clock.leave(Date.now());
    changed();
    void flush({ keepalive: true });
}

function arrive() {
    if (here()) clock.arrive(Date.now());
}

/**
 * Send what has been counted. `ask` sends even an empty flush, which is how a
 * page learns today's total before it has counted anything.
 */
function flush({ keepalive = false, ask = false } = {}): Promise<void> {
    if (sending) return sending.done;
    // A page left open past midnight with nothing counted would keep showing
    // yesterday's total; ask, and the answer names the new day.
    // Once per device date: a server whose day stays different (another time zone,
    // a wrong clock) would otherwise be asked on every flush. A failed ask stays
    // in `unsent`.
    const deviceDay = todayStr();
    if (today && today.date !== deviceDay && askedOn !== deviceDay) {
        ask = true;
        askedOn = deviceDay;
    }
    let batch = unsent;
    if (!batch) {
        const entries = clock.take();
        if (entries.length || ask) batch = { flushId: newAttemptId(), entries };
    }
    if (!batch) return Promise.resolve();
    unsent = null;
    const current = batch;
    const done = api.sendStudyTime(current, keepalive)
        .then(r => {
            today = { date: r.date, ms: r.todayMs };
        })
        .catch(() => {
            unsent = current;
        })
        .finally(() => {
            sending = null;
            changed();
        });
    sending = { batch: current, done };
    return done;
}

function install() {
    if (installed || typeof window === 'undefined') return;
    installed = true;
    const quiet = { capture: true, passive: true } as const;
    for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'input']) {
        window.addEventListener(type, onActivity, quiet);
    }
    // Neither bubbles; both reach a capturing listener on the document.
    document.addEventListener('scroll', onActivity, quiet);
    document.addEventListener('timeupdate', onActivity, quiet);
    // A widget's or a p5 sketch's own events, as its host reports them once
    // the message has passed the host's source and token checks
    // (utils/frameActivity.ts). Never a `message` listener here: one on
    // `window` cannot tell our frames from any other sender.
    onFrameActivity(onActivity);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') leave();
        else arrive();
    });
    // Focus moving into one of our own frames blurs the window too, and is not
    // leaving — so ask after the move has settled.
    window.addEventListener('blur', () => setTimeout(() => { if (!document.hasFocus()) leave(); }, 0));
    window.addEventListener('focus', arrive);
    window.addEventListener('pagehide', leave);
    setInterval(() => { void flush(); }, FLUSH_EVERY_MS);
    arrive();
}

/**
 * Claim the clock for whatever this screen is teaching.
 *
 * `target` null while it is on screen and teaching nothing (still loading, a
 * results page, a dialog) — it still covers what is beneath it. `enabled`
 * false takes the claim away entirely.
 */
export function useStudyClock(
    target: StudyTarget | null,
    { enabled = true, layer = 'page' }: { enabled?: boolean; layer?: StudyLayer } = {},
): void {
    const id = useRef(0);
    if (!id.current) id.current = nextClaimId++;
    const nodeId = target?.nodeId ?? null;
    const activity = target?.activity ?? null;

    useEffect(() => {
        if (!enabled) return;
        install();
        const claimId = id.current;
        return () => clock.release(claimId, Date.now());
    }, [enabled]);

    useEffect(() => {
        if (!enabled) return;
        clock.claim(id.current, nodeId != null && activity ? { nodeId, activity } : null, layer, Date.now());
    }, [enabled, nodeId, activity, layer]);
}

/** Today's total with what is counted but not yet sent, or null until the server has answered once. */
function liveToday(): number | null {
    if (!today) return null;
    const unanswered = [...clock.pending(), ...(sending?.batch.entries ?? []), ...(unsent?.entries ?? [])];
    return today.ms + sumForDay(unanswered, today.date);
}

const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => { listeners.delete(l); };
};

/**
 * Today's study time across the library, live. In half-minute steps, so a
 * subscriber re-renders when the shown value can change and not on every
 * scroll event.
 */
export function useStudyTimeToday(): number | null {
    useEffect(() => {
        install();
        if (!today) void flush({ ask: true });
    }, []);
    return useSyncExternalStore(subscribe, () => {
        const ms = liveToday();
        return ms == null ? null : Math.floor(ms / 30_000) * 30_000;
    });
}

/**
 * Send what is counted now and wait for it — before reading a total from the
 * server. Twice: a send already in flight is waited for, then whatever was
 * counted while it was out goes too.
 */
export async function flushStudyTime(): Promise<void> {
    await flush();
    await flush();
}
