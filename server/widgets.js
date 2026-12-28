import db from './database.js';
import { sha256 } from './vaultStorage.js';
import {
    streamResponse,
    getAISettings,
    finalizeWidgetHtml,
    visionAvailability,
} from './ai.js';
import { widgetCompilePrompt } from './visualContract.js';
import { builtBy } from './visualBuilds.js';
import { chainFor } from './aiJobs.js';
import { isStageBuild } from './widgetStage.js';

/**
 * The "construction crew" half of the two-pass visual split: the tutor or a feed lesson
 * emits a short spec in a ```widget fence, and this module turns it into a runnable,
 * sandboxed HTML app in a separate LLM pass. Both callers share it:
 *   - server/routes/visuals.js — POST /api/ai/widget/compile, on demand (chat path).
 *   - server/feedGen.js — pre-compiling in the background (feed path).
 *
 * Builds are cached in `widget_builds` by spec hash, so the second caller pays nothing
 * and the client's cacheOnly probe renders with zero LLM calls.
 */

const buildAt = (hash) => db.prepare('SELECT html FROM widget_builds WHERE spec_hash = ?').get(hash) || null;

/**
 * Cached build for a spec, or null. A build made under the contract before
 * still shows (the page draws it in the older frame): a learner's library is
 * never rebuilt, or billed, because the builder got better. "Improve" on the
 * widget is how one of them moves on.
 */
export function getCachedBuild(spec) {
    return buildAt(specHashOf(spec)) || buildAt(specHashOf(spec, WIDGET_CONTRACT_VERSION - 1));
}

/**
 * Bump when the same spec should compile into a different widget from now on.
 * `widget_builds` is keyed by spec and does not know the rules changed (same trap as
 * `feed_items`, docs/ARCHITECTURE.md). The version before is still read
 * (`getCachedBuild`), so a bump reaches new builds only.
 */
const WIDGET_CONTRACT_VERSION = 3;

export function specHashOf(spec, version = WIDGET_CONTRACT_VERSION) {
    return sha256(`v${version}\n${String(spec).trim()}`);
}

/**
 * Every ```widget spec in a markdown document, in order, for feedGen's pre-build.
 * Tolerates the lazy fence variants (extra spaces, uppercase) a local model
 * emits.
 */
export function extractWidgetSpecs(markdown) {
    const specs = [];
    const re = /^[ \t]*```[ \t]*widget[ \t]*\r?\n([\s\S]*?)^[ \t]*```[ \t]*$/gim;
    for (const m of String(markdown || '').matchAll(re)) {
        const spec = m[1].trim();
        if (spec) specs.push(spec);
    }
    return specs;
}

function storeBuild(hash, spec, html, model) {
    db.prepare(`
        INSERT INTO widget_builds (spec_hash, spec, html, model)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(spec_hash) DO UPDATE SET
            html = excluded.html, model = excluded.model, created_at = CURRENT_TIMESTAMP
    `).run(hash, spec, html, model);
}

/**
 * The version a better one was made from, kept under a name of its own. A build
 * is stored when it is finished and tried out only by a page: one left in
 * between must find, on its next visit, the widget that ran.
 */
export function buildBefore(spec) {
    return buildAt(beforeHash(spec))?.html || '';
}
const beforeHash = (spec) => `${specHashOf(spec)}:before`;

/**
 * Put back the build the page is keeping: a new version that does not run, or
 * that the learner liked less, was stored when it finished. A build made for
 * the older frame returns to its own row by dropping the newer one.
 * `over` is the build the page means to replace: when another device has stored
 * a different one since, that one stays.
 */
export function keepBuild(spec, html, over = '') {
    if (over && getCachedBuild(spec)?.html !== over) return false;
    if (!isStageBuild(html)) {
        db.prepare('DELETE FROM widget_builds WHERE spec_hash = ?').run(specHashOf(spec));
        return !!getCachedBuild(spec);
    }
    storeBuild(specHashOf(spec), String(spec).trim(), finalizeWidgetHtml(html), null);
    return true;
}

/** A page sent back to be improved, if it is a build of today's frame that passes the checks; else ''. */
function sound(html) {
    try { return isStageBuild(html) ? finalizeWidgetHtml(html) : ''; } catch { return ''; }
}

/** Whether every model a build may go to sees: a backup that does not would refuse the picture, and the build with it. */
async function buildersSee(signal) {
    try {
        for (const m of chainFor('courses')) {
            if (!m.enabled || !m.model || !['yes', 'listed'].includes(await visionAvailability(m.model, m, { signal }))) return false;
        }
        return true;
    } catch { return false; }
}

/**
 * Compile a spec into a self-contained HTML document and cache it.
 *
 * `error`/`previousHtml` drive the fix pass (the client's probe reports a
 * runtime error). The cache is overwritten on a fix, so a broken build heals.
 * `improve` asks for a better version of `previousHtml`, with the learner's
 * `note` and, for a model that sees, a `picture` of it as it opens.
 *
 * `emit` is optional: the chat path streams progress, the feed passes nothing.
 */
export async function compileWidget({ spec, specHash, error = '', previousHtml = '', improve = false, note = '', picture = null, emit = () => { }, signal }) {
    const hash = specHash || specHashOf(spec);
    let raw = '';
    let thinkingChars = 0;
    const answered = {};
    try {
        const seen = !!picture && await buildersSee(signal);
        const { system, user } = widgetCompilePrompt(spec, { error, previousHtml, improve, note, seen });
        // A first build is a piece of design and gets room for it; a repair is a correction.
        const temperature = error ? 0.3 : 1;
        for await (const part of streamResponse(user, system, [], { signal, temperature, ...(seen ? { images: [picture] } : {}), think: true, job: 'courses', answered, callId: 'widget.compile' })) {
            if (part && part.type === 'content' && part.content) {
                raw += part.content;
                emit({ progress: raw.length });
            } else if (part && part.type === 'thinking' && part.content) {
                thinkingChars += part.content.length;
                emit({ thinking: thinkingChars });
            }
        }
        if (signal?.aborted) return { cancelled: true };
        const html = finalizeWidgetHtml(raw);
        // Not when a page sent back a build that failed there: that is the one stored now.
        // A better version is made from the page that was on screen, which another device may have replaced since.
        const was = (improve && sound(previousHtml)) || (error && previousHtml && !improve ? '' : getCachedBuild(spec)?.html);
        if (was) storeBuild(beforeHash(spec), spec, was, null);
        storeBuild(hash, spec, html, answered.model || getAISettings().model);
        return { html, before: buildBefore(spec), specHash: hash };
    } catch (err) {
        if (signal?.aborted) return { cancelled: true };
        console.error('Widget compile error:', err.message);
        if (err.rawResponse === undefined) err.rawResponse = raw || null;
        builtBy(err, answered);
        throw err;
    }
}
