import type { VisualContext } from './registry';
import { api } from '../../api';
import i18n from '../../i18n';
import { num } from '../../utils/numberFormat';
import { isSceneCode } from './scene3dSpec';

/**
 * Turn a SCENE BRIEF into a finished spec, or pass a finished spec straight
 * through.
 *
 * The client half of the specialist pass (server/visualAuthor.js). ```animation
 * and ```p5 are the two kinds a conversational model gets wrong while it is
 * also writing a teaching reply, so the model may now describe the scene in
 * plain words and a second call — carrying the full rendering rules for that
 * one kind — draws it.
 *
 * WHICH ONE IT IS, IS DECIDED BY LOOKING. There is no flag and no version
 * marker: an `<svg` or a `function setup(` is unambiguous, so every animation
 * already sitting in `feed_items` or in an old chat message still renders
 * directly and costs nothing. The mirror of this test lives in
 * `isVisualBrief` (server/visualAuthor.js) — the pre-generator has to agree
 * with the renderer about what needs building, or the feed would pre-build
 * nothing and every card would ask the learner to press a button.
 *
 * The ambiguous case is treated as a brief on purpose: a wrong call that way
 * costs one model call, while the other way would send a finished scene to be
 * rewritten from scratch.
 */

/** Kinds the specialist pass authors. Mirrors VISUAL_BRIEF_KINDS on the server. */
const BRIEF_KINDS: ReadonlySet<string> = new Set(['animation', 'p5', 'scene3d']);

export function isVisualBrief(kind: string, code: string): boolean {
    const text = code.trim();
    if (!text || !BRIEF_KINDS.has(kind)) return false;
    if (kind === 'animation') return !/<svg[\s>]/i.test(text);
    if (kind === 'p5') return !/\bfunction\s+(setup|draw)\s*\(/.test(text);
    if (kind === 'scene3d') return !isSceneCode(text);
    return false;
}

/** Map authoring-task lifecycle events onto the shell's one-line status footer. */
function progressReporter(onProgress?: (message: string) => void, onBuildKey?: (key: string) => void) {
    return (evt: { status?: string; queuePosition?: number | null; thinking?: number; progress?: number; buildKey?: string }) => {
        if (evt.buildKey) onBuildKey?.(evt.buildKey);
        if (!onProgress) return;
        if (evt.status === 'queued') {
            onProgress(evt.queuePosition
                ? i18n.t("Drawing queued (#{{position}}) — starts when the current AI task finishes…", { position: evt.queuePosition + 1 })
                : i18n.t("Drawing queued — starts when the current AI task finishes…"));
        } else if (evt.status === 'running') {
            onProgress(i18n.t("Drawing…"));
        }
        if (typeof evt.thinking === 'number') onProgress(i18n.t("Planning the scene… {{chars}} chars of reasoning", { count: evt.thinking, chars: num(evt.thinking) }));
        if (typeof evt.progress === 'number') onProgress(i18n.t("Drawing… {{chars}} chars", { count: evt.progress, chars: num(evt.progress) }));
    };
}

/**
 * A brief that has NOT been drawn and may not be drawn without asking.
 *
 * Not a failure: nothing is wrong with the block, it is simply a description
 * waiting for its one model call. Thrown as an ordinary Error it draws as an
 * amber "Couldn't render this animation" — an error card over the most normal
 * state a brief can be in (every brief passes through it while the reply is
 * still streaming) — so the shell tells this apart from a real render failure
 * by the class, and shows an offer instead of a warning.
 */
/**
 * Why a build is waiting for a press rather than running.
 *   consent  nothing was allowed to start it (history, a feed card, a second device)
 *   off      the kind is switched off in Settings, so it is not built unasked
 *   tier     the model gate does not offer this kind to this model
 *   failed   this model already failed this build — `lastError` says how
 *   broken   a saved build exists but does not run (widgets only)
 *   cap      the answer already spent its unasked builds on other visuals
 *   cap-hour the hour did (both server/visualBuilds.js `claimUnaskedBuild`)
 */
export type UndrawnReason = 'consent' | 'off' | 'tier' | 'failed' | 'broken' | 'cap' | 'cap-hour';

export class VisualUndrawnError extends Error {
    readonly undrawn = true;
    readonly reason: UndrawnReason;
    readonly lastError: string;
    constructor(kind: string, reason: UndrawnReason = 'consent', lastError = '') {
        super(kind === 'widget'
            ? 'this interactive widget has not been built yet.'
            : `this ${kind === 'p5' ? 'simulation' : kind === 'scene3d' ? '3D model' : 'animation'} is described in words and has not been drawn yet.`);
        this.name = 'VisualUndrawnError';
        this.reason = reason;
        this.lastError = lastError;
    }
}

/** The server's `declined` code as an undrawn reason (anything unknown is plain consent). */
export function declinedReason(declined: string | undefined): UndrawnReason {
    return declined === 'off' || declined === 'tier' || declined === 'failed' || declined === 'cap' || declined === 'cap-hour' ? declined : 'consent';
}

export function isUndrawnError(e: unknown): e is VisualUndrawnError {
    return e instanceof Error && (e as { undrawn?: boolean }).undrawn === true;
}

/** Refused only for want of the learner's yes to the model (src/modelPermission.ts). */
export function waitsForPermission(e: unknown): boolean {
    return e instanceof Error && (e as { modelPermission?: boolean }).modelPermission === true;
}

/**
 * A request cut off by the CONNECTION, not by anything the builder did: the
 * OS drops every socket when a phone's app goes to the background, so a build
 * arrives as "Failed to fetch" or as a stream that ended with no result. Such
 * a failure is resumed by the shell, never fed to a builder as a fault.
 */
export function isConnectionFailure(e: unknown): boolean {
    if (!(e instanceof Error)) return false;
    if ((e as { stale?: boolean }).stale) return true;
    if (e instanceof TypeError && /fetch|network|load failed/i.test(e.message)) return true;
    return /stream ended without a result|connection went quiet|No response body/i.test(e.message);
}

/**
 * The spec to render for this block.
 *
 * A finished spec is returned unchanged. A brief is looked up in the cache
 * first — free, and what makes a re-opened message render instantly — and only
 * then authored, and only when `ctx.autoBuild` says an expensive call is
 * allowed without asking. Where it is not (a message re-read from history, or a
 * feed card whose pre-build never ran), this throws `VisualUndrawnError`, which
 * the shell shows as a "Draw it" offer rather than silently spending a model
 * call behind the learner's back. That is the same consent rule the widget
 * uses; it is the whole reason a re-opened chat is free.
 */
export async function resolveVisualSpec(kind: string, code: string, ctx: VisualContext): Promise<string> {
    const text = code.trim();
    if (!isVisualBrief(kind, text)) return text;

    // A press asks for the drawing outright: that request answers from the
    // cache and joins a drawing already running just as the lookup does, and
    // joined to a drawing ahead that fails it shows that failure. A lookup
    // first would end there as a miss and pay for a second drawing. Its
    // "Drawing…" comes with the server's first word on the build, so a
    // redraw the cache answers (a theme switch after a press) never says it.
    if (!ctx.requested) {
        // The lookup JOINS a drawing already running (a reload, a second
        // device), so it reports progress too; a miss never starts one.
        const cached = await api.authorVisual(kind, text, { cacheOnly: true }, progressReporter(ctx.onProgress, ctx.onBuildKey), ctx.signal);
        if (cached.spec) return cached.spec;
        if (!ctx.autoBuild) {
            throw new VisualUndrawnError(kind, cached.lastError ? 'failed' : 'consent', cached.lastError || '');
        }
        ctx.onProgress?.(i18n.t("Drawing…"));
    }

    // Unasked (`auto`), the server may decline — the kind switched off, the
    // model gate, or a drawing this model already failed. A press never is.
    const { spec, declined, lastError } = await api.authorVisual(
        kind, text, { auto: !ctx.requested, origin: ctx.origin }, progressReporter(ctx.onProgress, ctx.onBuildKey), ctx.signal,
    ).catch((e: unknown) => {
        // Only the learner's yes to the model is missing: the offer stays, and its press asks.
        if (waitsForPermission(e)) throw new VisualUndrawnError(kind);
        throw e;
    });
    if (!spec && declined) throw new VisualUndrawnError(kind, declinedReason(declined), lastError || '');
    return spec;
}
