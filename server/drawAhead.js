import { authorVisual } from './visualAuthor.js';
import { clearBuildFailure, recordBuildFailure } from './visualBuilds.js';

/**
 * Drawing a lesson's scene briefs before the learner reaches them.
 *
 * A lesson card mounts its ```animation and ```p5 briefs without consent to
 * build (they are read from the feed, not asked for), so a brief nobody drew
 * met the learner as "Ready to draw from this description" at the moment they
 * scrolled to it, and pressing it meant waiting for a model call there and
 * then. The feed generator now draws them ahead (the `visual` step in
 * feedGen.js, picked by `pendingVisual`), and this is that drawing: the same
 * one model call the card would have made (`authorVisual`), cached under the
 * same brief hash, so the card's lookup answers from the cache.
 *
 * It runs inside the feed's own task, not as a task of its own: a dock chip
 * per drawing would sit beside "Preparing feed lessons" saying the same thing,
 * and a queued task would count as the learner's work, which the feed yields
 * to. So a drawing in flight is kept here instead, by brief hash, for two
 * readers: `pendingVisual` (never pick one twice) and the authoring endpoint,
 * whose lookup JOINS it (routes/visuals.js) rather than missing and offering
 * a second call for the same picture.
 *
 * The terms are every unasked build's (visualBuilds.js): a drawing the MODEL
 * got wrong is recorded and not tried again unasked; an endpoint that was
 * down, busy or refused records nothing; a success clears an old record.
 */

/** hash → { outcome: Promise<Outcome>, listeners: Set<fn>, last: {thinking?, progress?} } */
const drawing = new Map();

/** The drawing of this brief running ahead right now, or null. */
export function drawingAhead(hash) {
    return drawing.get(hash) ?? null;
}

/**
 * Follow a drawing ahead: `onEvent` hears it is running, then how far it has
 * got (the frames the authoring endpoint streams, `thinking`/`progress`).
 * Returns the unsubscribe.
 */
export function followDrawing(entry, onEvent) {
    onEvent({ status: 'running' });
    if (entry.last.thinking != null) onEvent({ thinking: entry.last.thinking });
    if (entry.last.progress != null) onEvent({ progress: entry.last.progress });
    entry.listeners.add(onEvent);
    return () => entry.listeners.delete(onEvent);
}

/**
 * Draw one brief ahead. Resolves `{ spec }` drawn, `{ failed: true, error }`
 * when the model got it wrong (recorded), or `{ cancelled: true }`; THROWS
 * when nothing could be recorded against the brief (an outage, a final
 * refusal), so the feed's burst backs off as it does for any step the
 * endpoint failed, instead of picking the same brief again at once.
 *
 * `retry` ({ when(err), delayMs }): one more try after a failure `when` calls
 * passing, with the drawing still listed as running through the wait, so a
 * card that looks then joins the second try rather than missing it.
 */
export async function drawAhead({ kind, brief, hash, signal, retry = null }) {
    let entry = drawing.get(hash);
    if (!entry) {
        entry = { listeners: new Set(), last: {}, outcome: null };
        const emit = (evt) => {
            if (typeof evt?.thinking === 'number') entry.last.thinking = evt.thinking;
            if (typeof evt?.progress === 'number') entry.last.progress = evt.progress;
            for (const fn of entry.listeners) {
                try { fn(evt); } catch { /* a reader that went away */ }
            }
        };
        entry.outcome = draw({ kind, brief, hash, signal, emit, retry }).finally(() => drawing.delete(hash));
        drawing.set(hash, entry);
    }
    const out = await entry.outcome;
    if (out.failed && !out.recorded) throw out.error;
    return out.failed ? { failed: true, error: out.error } : out;
}

/** Never rejects: every reader (the feed, a joined lookup) reads the same outcome. */
async function draw({ kind, brief, hash, signal, emit, retry }) {
    for (let attempt = 0; ; attempt++) {
        try {
            const out = await authorVisual({ kind, brief, briefHash: hash, emit, signal });
            if (!out || out.cancelled) return { cancelled: true };
            clearBuildFailure(hash);
            return { spec: out.spec };
        } catch (error) {
            if (signal?.aborted) return { cancelled: true };
            if (attempt === 0 && retry?.when(error)) {
                console.warn(`[DrawAhead] Transient failure drawing ${kind === 'p5' ? 'a simulation' : 'an animation'}, retrying once: ${error?.message}`);
                await new Promise(r => setTimeout(r, retry.delayMs));
                if (signal?.aborted) return { cancelled: true };
                continue;
            }
            // A final refusal (aiJobs.js fallsOver) is no model for now, never a
            // verdict on the brief; recordBuildFailure itself declines an outage.
            const recorded = error?.final === true ? false : recordBuildFailure({ hash, kind, error });
            return { failed: true, recorded, error };
        }
    }
}
