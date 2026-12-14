// server/slowLog.js — records slow moments instead of asking someone to reproduce
// them.
//
// Two instruments, one per shape of stall:
//
//   a slow REQUEST  — one handler took a long time.
//   event-loop LAG — no single request is slow, but something between two awaits
//   held the one thread, so every request in flight stalls together.
//
// Both stay silent until something is wrong: a timestamp per request and a timer
// every half second.

// A local request answers in single-digit milliseconds, so anything over a
// second is worth a line.
const SLOW_REQUEST_MS = Number(process.env.SLOW_REQUEST_MS) || 1000;

// The lag a person can feel. Timers are imprecise (Windows schedules coarsely),
// so the floor sits clear of ordinary jitter.
const LOOP_LAG_MS = Number(process.env.LOOP_LAG_MS) || 250;

const LAG_SAMPLE_MS = 500;

function stamp() {
    return new Date().toISOString().slice(11, 23);
}

// The requests seen lately, so a stall can say what was being answered while
// the thread was gone. Method and path only, never the query (the [Slow] line
// keeps its own shape).
const RECENT_MAX = 64;
const recent = [];

/** The requests in flight at any moment of [from, to], as at most three labels. */
export function requestsDuring(from, to, list = recent) {
    const labels = [];
    for (const r of list) {
        if (r.start > to || (r.end && r.end < from)) continue;
        // A stream is open by design (the task feed, a tutor turn): it would
        // stand in every stall line and name nothing.
        if (typeof r.isStream === 'function' ? r.isStream() : r.isStream) continue;
        if (!labels.includes(r.label)) labels.push(r.label);
    }
    return labels.slice(-3);
}

/**
 * What a stall was, from the CPU the process used while it lasted. A thread
 * held by work burns CPU throughout; one held by a slow synchronous disk read
 * or paged-out memory burns almost none. Pure, for the gate.
 *
 * `cpuMs` covers the whole time since the last tick (`windowMs`) and is weighed
 * against that, not against the lag alone.
 */
export function stallKind(lagMs, cpuMs, windowMs = lagMs) {
    const span = Math.max(lagMs, windowMs);
    if (cpuMs >= span * 0.6) return 'busy';
    if (cpuMs <= span * 0.3) return 'waiting';
    return 'mixed';
}

const KIND_TEXT = {
    busy: 'computing',
    waiting: 'waiting, not computing: the disk, or memory paged out',
    mixed: 'partly computing, partly waiting',
};

/** One [Stall] line. Pure, for the gate. */
export function stallLine({ at, lagMs, cpuMs, windowMs = lagMs, during }) {
    const what = during.length ? ` during ${during.join(', ')}` : ' with no request in flight';
    return `[Stall] ${at} the event loop was blocked for ${lagMs}ms (CPU ${cpuMs} ms, ${KIND_TEXT[stallKind(lagMs, cpuMs, windowMs)]})${what}`;
}

/**
 * Express middleware: log the requests that took too long.
 *
 * Mounted first, so the time is what the CLIENT waited, including the body
 * parser, auth gate and compression.
 */
export function slowRequestLog() {
    return (req, res, next) => {
        const started = process.hrtime.bigint();
        const entry = {
            label: `${req.method} ${String(req.originalUrl || req.url).split('?')[0]}`, start: Date.now(), end: 0,
            isStream: () => String(res.getHeader('content-type') || '').includes('text/event-stream'),
        };
        recent.push(entry);
        if (recent.length > RECENT_MAX) recent.shift();
        const ended = () => { entry.end ||= Date.now(); };
        res.on('close', ended);
        res.on('finish', () => {
            ended();
            const ms = Number(process.hrtime.bigint() - started) / 1e6;
            if (ms < SLOW_REQUEST_MS) return;
            // Streams are long by design (a tutor turn, a task feed); logging
            // them would bury the line that matters.
            const type = String(res.getHeader('content-type') || '');
            if (type.includes('text/event-stream')) return;
            // The path only: a query is search text, a filter, a topic's words.
            console.warn(`[Slow] ${stamp()} ${Math.round(ms)}ms ${entry.label} -> ${res.statusCode}`);
        });
        next();
    };
}

/**
 * Watch for the event loop being blocked.
 *
 * A timer set for `LAG_SAMPLE_MS` that fires late by more than `LOOP_LAG_MS`
 * proves the loop was blocked for the difference.
 *
 * Returns the timer, unref'd so it never holds the process open on shutdown.
 */
export function startEventLoopMonitor() {
    let expected = Date.now() + LAG_SAMPLE_MS;
    // This thread's CPU, not the process's: zlib, file and crypto work on the
    // thread pool while the loop waits on a paged-out page would read as
    // "computing". (process.cpuUsage where the per-thread call is missing.)
    const usage = typeof process.threadCpuUsage === 'function' ? () => process.threadCpuUsage() : () => process.cpuUsage();
    let lastCpu = usage();
    let lastTick = Date.now();
    const timer = setInterval(() => {
        const now = Date.now();
        const lag = now - expected;
        expected = now + LAG_SAMPLE_MS;
        const at = usage();
        const cpu = { user: at.user - lastCpu.user, system: at.system - lastCpu.system };
        lastCpu = at;
        const windowMs = now - lastTick;
        lastTick = now;
        if (lag < LOOP_LAG_MS) return;
        // What was in flight names the suspect; the CPU spent says whether the
        // thread was working or waiting (stallKind).
        console.warn(stallLine({
            at: stamp(), lagMs: lag, cpuMs: Math.round((cpu.user + cpu.system) / 1000), windowMs,
            during: requestsDuring(now - lag - LAG_SAMPLE_MS, now),
        }));
    }, LAG_SAMPLE_MS);
    timer.unref();
    return timer;
}
