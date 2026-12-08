// One outline call of a course creation, given a second and a third chance when
// the model does not answer in time.
//
// A creation is a few dozen `structure` calls in a row, and one that timed out
// would end the whole run: the phases and topics already written would be
// marked unfinished and the learner shown "Request timeout after 120s". A call
// that runs long is usually a slow TAIL, not a dead model, and the cure for a
// tail is asking again; without it a batched topic expansion that timed out
// falls back to one call per topic, which is far slower.
//
// So a timeout, and only a timeout, is retried, each time with a longer
// allowance: a call that was merely slow gets the room it needed, and a stalled
// one is cut and re-sent. A cancel is the learner's answer and is never
// retried; every other failure (a refusal, an empty reply, a dropped
// connection) already has its own handling in ai.js and passes through.
// When every allowance is spent the error says so, with the attempts on it, so
// the failure record reads "3 attempts" rather than one timeout.
import { generateResponse, getAISettings, OPERATION_TIMEOUTS, tagAIError } from './ai.js';
import { MAX_ROUTE } from './aiJobs.js';

// The first is the `structure` default in ai.js. Exported as a mutable array
// so a gate can shrink the allowances instead of waiting minutes per stall.
export const STRUCTURE_ALLOWANCES_MS = [120_000, 180_000, 240_000];

/**
 * The longest a working creation run goes without a sign of life (a frame on
 * its stream, a model call starting or ending), so a run quiet for longer is
 * stuck (server/keepAwake.js lets the computer sleep again). That stretch is
 * one outline call: every allowance above, and each allowance can be spent on
 * every model of the job's list, since a model that answers an error just
 * before its allowance runs out hands the call to the next (aiJobs.js
 * fallsOver; a timeout never does). 9 min on 5 models: 45 min. The next
 * longest stretch, a topic's link search (creationStages.js linkTopic: at most
 * three calls at the default 2 min, on every model, around one parallel round
 * of web searches), is about 30 min; and no single call is allowed longer than
 * its operation's timeout on every model, which the bound also covers.
 */
export function longestCreationSilenceMs() {
    const outline = STRUCTURE_ALLOWANCES_MS.reduce((sum, ms) => sum + ms, 0);
    return Math.max(outline, ...Object.values(OPERATION_TIMEOUTS)) * MAX_ROUTE;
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
