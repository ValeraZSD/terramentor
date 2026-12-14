import db from './database.js';
import { sha256 } from './vaultStorage.js';
import {
    streamResponse,
    getAISettings,
    widgetCompilePrompt,
    finalizeWidgetHtml,
} from './ai.js';
import { builtBy } from './visualBuilds.js';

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

/** Cached build for a spec, or null. */
export function getCachedBuild(specHash) {
    return db.prepare('SELECT html FROM widget_builds WHERE spec_hash = ?').get(specHash) || null;
}

/**
 * Bump when a change to the compiler contract should reach builds already cached, i.e.
 * when the same spec should compile into a different widget. `widget_builds` is keyed
 * by spec and does not know the rules changed (same trap as `feed_items`,
 * docs/ARCHITECTURE.md). A bump costs one recompile per widget the learner opens.
 */
const WIDGET_CONTRACT_VERSION = 2;

export function specHashOf(spec) {
    return sha256(`v${WIDGET_CONTRACT_VERSION}\n${String(spec).trim()}`);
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

/**
 * Compile a spec into a self-contained HTML document and cache it.
 *
 * `error`/`previousHtml` drive the fix pass (the client's probe reports a
 * runtime error). The cache is overwritten on a fix, so a broken build heals.
 *
 * `emit` is optional: the chat path streams progress, the feed passes nothing.
 */
export async function compileWidget({ spec, specHash, error = '', previousHtml = '', emit = () => { }, signal }) {
    const hash = specHash || specHashOf(spec);
    let raw = '';
    let thinkingChars = 0;
    const answered = {};
    try {
        const { system, user } = widgetCompilePrompt(spec, { error, previousHtml });
        for await (const part of streamResponse(user, system, [], { signal, temperature: 0.2, think: true, job: 'courses', answered, callId: 'widget.compile' })) {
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
        db.prepare(`
            INSERT INTO widget_builds (spec_hash, spec, html, model)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(spec_hash) DO UPDATE SET
                html = excluded.html, model = excluded.model, created_at = CURRENT_TIMESTAMP
        `).run(hash, spec, html, answered.model || getAISettings().model);
        return { html, specHash: hash };
    } catch (err) {
        if (signal?.aborted) return { cancelled: true };
        console.error('Widget compile error:', err.message);
        if (err.rawResponse === undefined) err.rawResponse = raw || null;
        builtBy(err, answered);
        throw err;
    }
}
