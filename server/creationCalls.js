// One outline call of a course creation, retried on timeout with longer
// allowances.
//
// A creation is dozens of `structure` calls in a row, and one timeout would end
// the run. A slow tail is usually not a dead model, and asking again cures it
// (otherwise a timed-out batched topic expansion falls back to one call per
// topic, far slower).
//
// Only a timeout is retried. A cancel is never retried; every other failure
// already has handling in ai.js and passes through. When every allowance is
// spent the error carries the attempt count.
import { generateResponse, getAISettings, OPERATION_TIMEOUTS, tagAIError } from './ai.js';
import { MAX_ROUTE } from './aiJobs.js';

// The first is the `structure` default in ai.js. Exported as a mutable array
// so a gate can shrink the allowances instead of waiting minutes per stall.
export const STRUCTURE_ALLOWANCES_MS = [120_000, 180_000, 240_000];

/**
 * The longest a working creation run goes without a sign of life (a stream
 * frame, a model call starting or ending); a run quiet for longer is stuck
 * (server/keepAwake.js lets the computer sleep again).
 * The longest quiet stretch is one outline call: every allowance above, each
 * spent on every model of the job's list (a model that errors just before its
 * allowance ends hands the call to the next, aiJobs.js fallsOver; a timeout
 * never does). An allowance covers the endpoint's own retries too (ai.js
 * generateResponse). The bound is the longest of that, a topic's link search
 * (creationStages.js linkTopic: LINK_SEARCH_CALLS at the default allowance) and
 * any single operation timeout, each on every model, plus QUIET_HEADROOM_MS for
 * non-model work (web searches, work between calls).
 */
const QUIET_HEADROOM_MS = 5 * 60_000;
const LINK_SEARCH_CALLS = 3;
export function longestCreationSilenceMs() {
    const outline = STRUCTURE_ALLOWANCES_MS.reduce((sum, ms) => sum + ms, 0);
    const linkSearch = LINK_SEARCH_CALLS * OPERATION_TIMEOUTS.default;
    return Math.max(outline, linkSearch, ...Object.values(OPERATION_TIMEOUTS)) * MAX_ROUTE + QUIET_HEADROOM_MS;
}

const isTimeout = (err) => err?.name === 'TimeoutError';
const secs = (ms) => `${Math.round(ms / 1000)}s`;

export async function structureCall(promptPair, { signal, temperature = 0.2, top_p = 0.8, label = 'structure call', answered, callId } = {}) {
    const allowances = STRUCTURE_ALLOWANCES_MS.slice();
    for (let attempt = 0; ; attempt++) {
        try {
            return await generateResponse(promptPair.user, promptPair.system, [], {
                signal, temperature, top_p, operation: 'structure', timeout: allowances[attempt], answered, callId,
            });
        } catch (err) {
            // A cancel arrives as an AbortError, and one landing between two
            // attempts is refused by generateResponse before anything is sent.
            if (!isTimeout(err)) throw err;
            if (attempt + 1 < allowances.length) {
                console.log(`[AI] ${label} timed out after ${secs(allowances[attempt])}; `
                    + `asking again with ${secs(allowances[attempt + 1])} (${attempt + 2}/${allowances.length})`);
                continue;
            }
            // The model that timed out: the courses job's, which a timeout
            // never moves off (`failedOn`, ai.js), else the one in use.
            const { provider, model } = err.failedOn || (() => { try { return getAISettings(); } catch { return {}; } })();
            const spent = Object.assign(
                new Error(`The model did not answer in time, ${allowances.length} times in a row `
                    + `(${allowances.map(secs).join(', ')})`),
                { name: 'TimeoutError' },
            );
            throw tagAIError(spent, { attempts: allowances.length, provider, model });
        }
    }
}
