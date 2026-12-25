// The answer clock: how long an item was on screen, and how long the learner
// took to give the answer they sent. Both count visible time only, so a
// minute in another tab is not a minute spent on the question. Sent beside the
// answer as `timing: { latencyMs, shownMs }` (server/answerLog.js readTiming).
//
// `latencyMs` runs to the last change of the answer before it was sent (the
// moment it was settled); with no change seen (a tap that sends at once) it is
// the time on screen.

export interface AnswerTiming {
    latencyMs: number;
    shownMs: number;
}

export interface AnswerClock {
    /** The answer changed (typed, picked, moved). */
    input(): void;
    /** The page's visibility may have changed: call on `visibilitychange`. */
    visibility(): void;
    /** The timing to send now. */
    read(): AnswerTiming;
}

export interface AnswerClockEnv {
    now(): number;
    hidden(): boolean;
}

const browserEnv: AnswerClockEnv = {
    now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
    hidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
};

/** A clock started now (the item has just been shown). */
export function createAnswerClock(env: AnswerClockEnv = browserEnv): AnswerClock {
    let counted = 0;
    let since: number | null = env.hidden() ? null : env.now();
    let lastInput: number | null = null;
    const visible = () => counted + (since == null ? 0 : env.now() - since);
    return {
        input() { lastInput = visible(); },
        visibility() {
            if (env.hidden()) {
                if (since != null) { counted += env.now() - since; since = null; }
            } else if (since == null) {
                since = env.now();
            }
        },
        read() {
            const shownMs = Math.round(visible());
            const latencyMs = Math.min(shownMs, Math.round(lastInput ?? shownMs));
            return { latencyMs, shownMs };
        },
    };
}

export interface AnswerClocks<K> {
    /** This item is the one on screen now (a no-op when it already is). */
    show(key: K): void;
    /** The answer on screen changed. */
    input(): void;
    /** The page's visibility may have changed. */
    visibility(): void;
    /** The item's timing over every visit so far, the open one included. */
    read(key: K): AnswerTiming;
}

/**
 * Clocks for a screen that moves between items (a check's questions, a mock's
 * parts): an item's time on screen is the sum of its visits, and its time to
 * answer runs to the last change made to it, counted over those visits.
 * `earlier`: the timings so far of a round that is taken up again.
 */
export function createAnswerClocks<K>(env: AnswerClockEnv = browserEnv, earlier: readonly (readonly [K, AnswerTiming])[] = []): AnswerClocks<K> {
    const past = new Map<K, { shown: number; latency: number | null }>(
        earlier.flatMap(([key, t]) => (t.shownMs > 0 ? [[key, { shown: t.shownMs, latency: t.latencyMs }] as const] : [])));
    let open: { key: K; clock: AnswerClock; changed: boolean } | null = null;
    const before = (key: K) => past.get(key) ?? { shown: 0, latency: null };
    const close = () => {
        if (!open) return;
        const t = open.clock.read();
        const prev = before(open.key);
        past.set(open.key, { shown: prev.shown + t.shownMs, latency: open.changed ? prev.shown + t.latencyMs : prev.latency });
        open = null;
    };
    return {
        show(key) {
            if (open && Object.is(open.key, key)) return;
            close();
            open = { key, clock: createAnswerClock(env), changed: false };
        },
        input() {
            if (!open) return;
            open.changed = true;
            open.clock.input();
        },
        visibility() { open?.clock.visibility(); },
        read(key) {
            const prev = before(key);
            let shown = prev.shown;
            let latency = prev.latency;
            if (open && Object.is(open.key, key)) {
                const t = open.clock.read();
                if (open.changed) latency = shown + t.latencyMs;
                shown += t.shownMs;
            }
            return { latencyMs: Math.min(shown, latency ?? shown), shownMs: shown };
        },
    };
}
