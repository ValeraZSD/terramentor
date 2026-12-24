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
 * Counted time goes to `POST /api/study-time` every half minute and when the window is left.
 * It is an answer like any other (`src/offline/answerSender.ts`): on this device first, sent
 * under its own name, which the server writes once, and kept until it has it. Each entry says
 * which topic it means by `uuid` too (`src/offline/topicNames.ts`; the outline, the feed and the
 * card lists bring them), so an older library put back does not count them on another topic.
 * That is the topic the screen claimed the clock for: by the time the minutes are handed over
 * its number can be another's.
 * A flush that only asks for today's total is not kept.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { api, newAttemptId, type StudyTimeFlushResult } from '../api';
import { giveAnswer, onAnswerSettled, sendWaiting } from '../offline/answerSender';
import { allAnswers, onAnswersChange, waitingAnswers } from '../offline/answerStore';
import { topicName } from '../offline/topicNames';
import { onFrameActivity } from '../utils/frameActivity';
import { confirmUnreachable, serverDown } from '../utils/serverReach';
import { todayStr } from '../utils/tree';
import {
    createStudyClock, sumForDay,
    type StudyEntry, type StudyLayer, type StudyTarget,
} from '../utils/studyTime';

const clock = createStudyClock();

/** How often counted time is sent while the learner studies. */
const FLUSH_EVERY_MS = 30_000;
/** The same while the server is gone: each flush is one more entry to keep. */
const KEEP_EVERY_MS = 5 * 60_000;
/** Activity events closer together than this are one action. */
const ACT_EVERY_MS = 1_000;

let installed = false;
let nextClaimId = 1;
let lastActAt = 0;

/** The flush on its way now. */
let flushing: Promise<void> | null = null;
let lastFlushAt = 0;
/** The server's own total for the learner's day, as of its last reply. */
let today: { date: string; ms: number } | null = null;
/** A screen shows today's total. */
let shown = false;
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
    learnNames();
    clock.act(now);
    changed();
}

/** A screen can claim the clock before any reply has said which topic its number is. */
const learnNames = () => clock.name((nodeId) => topicName(nodeId)?.[1]);

function leave() {
    clock.leave(Date.now());
    changed();
    void flush({ leaving: true });
}

function arrive() {
    if (here()) clock.arrive(Date.now());
}

/** Minutes as an answer: kept on this device, sent now or later. What becomes of them is heard below, whoever sends them. */
async function give(entries: StudyEntry[], keepalive: boolean): Promise<void> {
    const flushId = newAttemptId();
    try {
        await giveAnswer({ kind: 'study-time', id: flushId, method: 'POST', path: '/study-time', body: { flushId, entries }, subject: `study-time:${flushId}` }, { keepalive });
    } catch { /* refused: their topics are gone, and the minutes with them */ }
}

/** How a page learns today's total when it has counted nothing. */
async function ask(): Promise<void> {
    const deviceDay = todayStr();
    try {
        const r = await api.sendStudyTime({ flushId: newAttemptId(), entries: [] });
        today = { date: r.date, ms: r.todayMs };
        askedOn = deviceDay;
        changed();
    } catch { /* asked again by the next flush */ }
}

/** Hand over what has been counted. `leaving`: this page may not come back, so nothing is waited for. */
function flush({ leaving = false } = {}): Promise<void> {
    if (flushing && !leaving) return flushing;
    const down = serverDown();
    const since = Date.now() - lastFlushAt;
    // Below zero: the clock was put back.
    if (down && !leaving && since >= 0 && since < KEEP_EVERY_MS) return Promise.resolve();
    learnNames();
    const entries = clock.take();
    // Nothing counted, and today's total is not known, or is of the day before:
    // a page left open past midnight. Once per device date, for a server whose
    // day stays different (another time zone, a wrong clock).
    const unknown = today ? today.date !== todayStr() && askedOn !== todayStr() : shown;
    if (!entries.length && (down || leaving || !unknown)) return Promise.resolve();
    lastFlushAt = Date.now();
    const mine: Promise<void> = (entries.length ? give(entries, leaving) : ask()).finally(() => { if (flushing === mine) flushing = null; });
    flushing = mine;
    return mine;
}

onAnswerSettled(({ answer, outcome, reply }) => {
    if (answer.kind !== 'study-time' || outcome !== 'recorded') return;
    const r = reply as StudyTimeFlushResult | undefined;
    if (!r) {
        // Counted there, and its reply came apart on the way.
        if (today) today = { ...today, ms: today.ms + sumForDay(entriesOf(answer), today.date) };
    } else if (!today || r.date !== today.date) {
        today = { date: r.date, ms: r.todayMs };
    } else {
        // Two may be on their way at once, and the replies cross.
        today = { ...today, ms: Math.max(today.ms, r.todayMs) };
    }
    changed();
});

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
        clock.claim(id.current, nodeId != null && activity ? { nodeId, uuid: topicName(nodeId)?.[1], activity } : null, layer, Date.now());
    }, [enabled, nodeId, activity, layer]);
}

const entriesOf = (a: { body: Record<string, unknown> }) => (Array.isArray(a.body.entries) ? a.body.entries as StudyEntry[] : []);

/** Today's total with what the server does not have yet, or null until it has answered once. */
function liveToday(): number | null {
    if (!today) return null;
    const unanswered = allAnswers().filter(a => a.kind === 'study-time').flatMap(entriesOf);
    return today.ms + sumForDay([...clock.pending(), ...unanswered], today.date);
}

const subscribe = (l: () => void) => {
    listeners.add(l);
    const kept = onAnswersChange(l);
    return () => { listeners.delete(l); kept(); };
};

/**
 * Today's study time across the library, live. In half-minute steps, so a
 * subscriber re-renders when the shown value can change and not on every
 * scroll event.
 */
export function useStudyTimeToday(): number | null {
    useEffect(() => {
        install();
        shown = true;
        if (!today) void flush();
    }, []);
    return useSyncExternalStore(subscribe, () => {
        const ms = liveToday();
        return ms == null ? null : Math.floor(ms / 30_000) * 30_000;
    });
}

/**
 * Send what is counted now and wait for it — before reading a total from the
 * server. Twice: a send already in flight is waited for, then whatever was
 * counted while it was out goes too. Then what was counted while the computer
 * was gone, as long as a screen may be kept waiting for it.
 */
export async function flushStudyTime(): Promise<void> {
    await flush();
    await flush();
    if (!waitingAnswers().some(a => a.kind === 'study-time')) return;
    // The page may not have noticed yet that the computer is back.
    const sent = async () => { if (!serverDown() || !await confirmUnreachable()) await sendWaiting(); };
    await Promise.race([sent(), new Promise(ok => setTimeout(ok, 2_500))]);
}
