// server/instruments/runner.js — what the server calls to check an instrument
// and to render its items. Both run the instrument in the child process
// (checkProcess.js) through `runIsolated`: one child per request, never
// reused, with a heap ceiling and a wall clock. The QuickJS sandbox inside it
// stops a call at its own deadline; a call that outlasts that (a loop of slow
// built-in calls) is stopped by the child's wall clock, and the check run
// then fails with that reason.

import { fileURLToPath } from 'node:url';
import { runIsolated } from '../isolatedProcess.js';
import { runChecks } from './checks.js';

const CHILD = fileURLToPath(new URL('./checkProcess.js', import.meta.url));

export const RUNNER_LIMITS = Object.freeze({
    // V8's old space in the child (--max-old-space-size), not the whole
    // process: the sandbox's engine has a fixed 64 MB WebAssembly memory
    // beside it, and the canvas its own pixel buffers.
    heapMb: 256,
    checkMs: 120_000,
    renderMs: 60_000,
    replyMb: 64,
});

const messages = (what, timeoutMs) => ({
    timeout: `${what} took longer than ${Math.round(timeoutMs / 1000)} s and was stopped.`,
    outOfMemory: `${what} needed more than ${RUNNER_LIMITS.heapMb} MB of memory and was stopped.`,
    reply: `${what} returned more than ${RUNNER_LIMITS.replyMb} MB.`,
    stopped: (how) => `${what} stopped unexpectedly (${how}).`,
});

function inChild(input, what, timeoutMs) {
    return runIsolated(CHILD, input, {
        heapMb: RUNNER_LIMITS.heapMb,
        timeoutMs,
        replyMb: RUNNER_LIMITS.replyMb,
        messages: messages(what, timeoutMs),
    });
}

/**
 * Run checks 1-4 on an instrument ({ kind, code, manifest }) in the child
 * process. Resolves to the report (checks.js runChecks); a child that is
 * stopped gives a failing report, never an exception.
 */
export function checkInstrument(instrument, { baseSeed } = {}) {
    return runChecks(instrument, {
        baseSeed,
        gather: (input) => inChild({ op: 'facts', ...input }, 'The check run', RUNNER_LIMITS.checkMs),
    });
}

/**
 * Make items or briefs without drawing them (`requests` is [{ seed, knobs }]):
 * resolves to [{ seed, knobs, item, findings, logs }] or [{ seed, knobs,
 * error }] per request, with an item's picture as the SVG it wrote. For the
 * builder trying its own code and for the verifier reading briefs.
 */
export async function makeItems({ kind, code, manifest }, requests) {
    const { items } = await inChild({ op: 'make', kind, code, manifest, requests }, 'Making the items', RUNNER_LIMITS.renderMs);
    return items;
}

/**
 * Make and draw items for a learner: `requests` is [{ seed, knobs }], `theme`
 * "light" or "dark", `widthPx` the PNG's width. Resolves to [{ seed, knobs,
 * item, png }] (png is null for an item with no picture) or [{ seed, knobs,
 * error }] per request. The item's options are in the served order.
 * Rejects the whole batch, with no array, when the request itself is refused
 * (no code, an unknown theme, a width out of range, too many items) or the
 * child stops before it replies (its wall clock, its memory).
 */
export async function renderItems({ kind, code, manifest }, requests, { theme, widthPx }) {
    const { items } = await inChild({ op: 'render', kind, code, manifest, requests, theme, widthPx }, 'Drawing the items', RUNNER_LIMITS.renderMs);
    return items.map((r) => (r.png ? { ...r, png: Buffer.from(r.png.buffer, r.png.byteOffset, r.png.byteLength) } : r));
}
