import db from './database.js';
import { disabledVisualKinds, visualKindAllowed } from './ai.js';
import { firstChoice } from './aiJobs.js';
import { isUnavailable } from './embeddings.js';
import { httpStatusOf } from './failureFacts.js';

/**
 * When may a widget, an animation or a simulation be BUILT without anyone
 * pressing a button — and what stops it being built again after it failed.
 *
 * The three hard visual kinds cost a model call to draw (widgets.js compiles a
 * spec into an app, visualAuthor.js draws a scene brief), so the renderer needs
 * consent before it spends one. A reply the learner has just watched arrive
 * gives it: the tutor said "try the slider below", and a button between the
 * learner and the slider is a chore. Everything else — a message re-read from
 * history, a second device, a feed card — asks.
 *
 * That consent is not a blank cheque, and this module is the rest of it:
 *   - a kind switched off in Settings (`visual_kinds_off`), or one the model
 *     tier gate does not trust this model with (`visual_tier`), is never built
 *     unasked. The gate decides what the model is TOLD about, and a model that
 *     wrote the fence anyway has not changed what the learner chose;
 *   - a build the MODEL failed is recorded, so the unattended path offers a
 *     button next time instead of spending the same failure again on every
 *     re-render, reload and device. An endpoint that was down, busy or aborted
 *     says nothing about the spec and records nothing — one outage must not
 *     become a permanent verdict (the rule feedGen's pre-build already keeps).
 *     A failure is keyed by model too: switching models clears the way.
 *
 * A person pressing Build is never refused by any of this.
 */

const BUILD_KINDS = new Set(['widget', 'animation', 'p5']);

/** The recorded failure for this build, whatever model it was recorded under.
 *  Compiled once: the feed asks it about every undrawn brief on each pass. */
let buildFailureStmt = null;
export function buildFailure(hash) {
    if (!hash) return null;
    try {
        return (buildFailureStmt ??= db.prepare('SELECT hash, kind, model, attempts, reason, last_attempt_at FROM visual_build_failures WHERE hash = ?')).get(hash) || null;
    } catch {
        return null;
    }
}

/**
 * Name, on a build's error, the model whose answer it was (`answered`, filled
 * at the stream's first token), so `recordBuildFailure` keys the failure on
 * it. An error the call itself threw already names its model (`failedOn`).
 */
export function builtBy(err, answered) {
    if (err && typeof err === 'object' && !err.failedOn && answered?.model) {
        Object.defineProperty(err, 'builtBy', { value: answered.model, enumerable: false, configurable: true });
    }
}

/**
 * Record that the model failed this build. Returns whether anything was
 * written: an unreachable, busy or cancelled endpoint writes nothing, and nor
 * does a refused or rate-limited account (`refusedTheAccount`, `rateLimited`).
 *
 * `fromRenderer`: the failure was found by EXECUTING the build (the page's
 * probe), not by calling the model — its message is a runtime error from the
 * build's own code, and the endpoint-outage heuristic must not read "…not
 * found" in a stack message as a dead endpoint.
 */
export function recordBuildFailure({ hash, kind, error, model = null, fromRenderer = false }) {
    if (!hash || !BUILD_KINDS.has(kind)) return false;
    if (!fromRenderer && (isUnavailable(error) || refusedTheAccount(error) || rateLimited(error))) return false;
    const reason = String(error?.message || error || 'the build failed').replace(/\s+/g, ' ').slice(0, 300);
    // The model that failed: the one the call stopped on (a backup, after the
    // first choice fell over), or the one whose answer did not build.
    const who = model ?? error?.failedOn?.model ?? error?.builtBy ?? safeModel();
    try {
        db.prepare(`
            INSERT INTO visual_build_failures (hash, kind, model, attempts, reason, last_attempt_at)
            VALUES (?, ?, ?, 1, ?, ?)
            ON CONFLICT(hash) DO UPDATE SET
                kind = excluded.kind,
                attempts = CASE WHEN visual_build_failures.model IS excluded.model
                                THEN visual_build_failures.attempts + 1 ELSE 1 END,
                model = excluded.model,
                reason = excluded.reason,
                last_attempt_at = excluded.last_attempt_at
        `).run(hash, kind, who, reason, new Date().toISOString());
        return true;
    } catch {
        return false;
    }
}

/**
 * The endpoint refused the account, not the brief: a key it does not accept
 * (401) or an account out of credit (402). No model read the brief, so a
 * record would keep the brief from every unasked build (and from the feed's
 * drawing ahead, which skips any brief on record) after the key is fixed.
 * The status is read as the feed's retry test reads it (`httpStatusOf`).
 */
const ACCOUNT_REFUSALS = new Set([401, 402]);
export function refusedTheAccount(err) {
    return ACCOUNT_REFUSALS.has(httpStatusOf(err));
}

/**
 * The endpoint rate-limited the account: a 429, or its words. That is the
 * account's for now, not the brief's, so it is never recorded against one
 * either. A 429 the stream reports mid-answer carries the status but not the
 * number in its text ("Rate limit exceeded"), so the outage test's "429"
 * misses it; an error with no status at all is read for the words.
 */
const RATE_LIMIT_WORDS = /rate.?limit|too many requests/;
export function rateLimited(err) {
    if (httpStatusOf(err) === 429) return true;
    return RATE_LIMIT_WORDS.test(String(err?.message || '').toLowerCase().replace(/[a-z][a-z0-9+.-]*:\/\/\S*/g, ' '));
}

/** A build that succeeded is no longer a failure. */
export function clearBuildFailure(hash) {
    if (!hash) return;
    try { db.prepare('DELETE FROM visual_build_failures WHERE hash = ?').run(hash); } catch { /* best effort */ }
}

// Builds run as the courses job (widgets.js, visualAuthor.js): its first model
// is the one a build is asked of next, so the tier and a past failure are
// judged on it, not on the model in use.
function safeModel() {
    try { return firstChoice('courses').model || null; } catch { return null; }
}

/**
 * How many builds may start unasked: per message, and per hour across all of
 * them. The model decides how many briefs an answer holds, and each unasked
 * build is a reasoning call plus a fix pass on the learner's own key — so an
 * answer carrying twenty briefs (a model steered by a page it read, or simply
 * carried away) would otherwise be twenty of those, unpressed. Past a cap a
 * brief is offered behind its Build button like any other unbuilt one; a press
 * is never counted and never refused. The feed's drawing ahead
 * (feedGen.drawAheadStep) spends the same hour, with no message.
 *
 * A message's allowance is counted in BRIEFS: building the same brief again
 * (a re-render after a failed attempt) keeps its slot, so a failure never
 * makes the next brief of that answer wait. Every attempt still counts against
 * the hour, which is what bounds the retries.
 *
 * Kept in memory: a cap on spending, not a record of it. A restart forgets
 * the counts, which costs at most one more message's worth. A message keeps
 * its slots for as long as it is remembered (the newest MESSAGES_REMEMBERED),
 * not for an hour, since its answer can still be on screen asking.
 */
export const UNASKED_BUILDS_PER_MESSAGE = 2;
export const UNASKED_BUILDS_PER_HOUR = 12;
const HOUR_MS = 60 * 60 * 1000;
const MESSAGES_REMEMBERED = 500;
const unaskedByMessage = new Map(); // messageId -> Set of brief hashes, oldest first
let unaskedTimes = [];

/**
 * Take one unasked build for this message's brief. Returns null when it may
 * start, or why not: `cap` (the message's allowance is spent on other briefs)
 * or `cap-hour` (the hour's). Called only once the build is otherwise allowed
 * (`autoBuildVerdict`) and is about to start: a cached answer or a joined
 * build spends nothing.
 */
export function claimUnaskedBuild({ messageId = null, hash = null, now = Date.now() } = {}) {
    unaskedTimes = unaskedTimes.filter(t => now - t < HOUR_MS);
    if (unaskedTimes.length >= UNASKED_BUILDS_PER_HOUR) return 'cap-hour';
    const id = Number.isSafeInteger(messageId) && messageId > 0 ? messageId : null;
    if (id != null) {
        const briefs = unaskedByMessage.get(id) || new Set();
        const brief = hash == null ? Symbol('brief') : String(hash);
        if (!briefs.has(brief)) {
            if (briefs.size >= UNASKED_BUILDS_PER_MESSAGE) return 'cap';
            briefs.add(brief);
        }
        unaskedByMessage.set(id, briefs);
        while (unaskedByMessage.size > MESSAGES_REMEMBERED) unaskedByMessage.delete(unaskedByMessage.keys().next().value);
    }
    unaskedTimes.push(now);
    return null;
}

/** When the hour's allowance frees its next build: `now` while one is free. */
export function nextUnaskedBuildAt(now = Date.now()) {
    unaskedTimes = unaskedTimes.filter(t => now - t < HOUR_MS);
    return unaskedTimes.length >= UNASKED_BUILDS_PER_HOUR ? unaskedTimes[0] + HOUR_MS : now;
}

export function resetUnaskedBuildsForTest() {
    unaskedByMessage.clear();
    unaskedTimes = [];
}

/**
 * May this build start with nobody asking?
 *
 *   { build: true }
 *   { build: false, reason: 'off' }      the kind is switched off in Settings
 *   { build: false, reason: 'tier' }     the model gate does not offer it to this model
 *   { build: false, reason: 'failed', error }   this model already failed this build
 *
 * The reason travels to the client as a code, and the client says it in the
 * reader's language; `error` is the recorded message, shown beside the offer so
 * the learner can judge whether pressing again is worth a model call.
 */
export function autoBuildVerdict({ kind, hash, model = safeModel() }) {
    if (!BUILD_KINDS.has(kind)) return { build: false, reason: 'off' };
    if (disabledVisualKinds().has(kind)) return { build: false, reason: 'off' };
    if (!visualKindAllowed(kind, model)) return { build: false, reason: 'tier' };
    const failed = buildFailure(hash);
    if (failed && (failed.model ?? null) === (model ?? null)) {
        return { build: false, reason: 'failed', error: failed.reason || '' };
    }
    return { build: true };
}
