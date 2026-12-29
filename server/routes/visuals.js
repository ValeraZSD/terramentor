// AI visuals: repair, captions, feedback, widget builds and the specialist author.
import { createHash } from 'node:crypto';
import {
    captionVisual, streamRepairVisualSpec, streamReviseVisualSpec, stripCodeFence,
    VISUAL_BRIEF_KINDS, widgetSpecLabel,
} from '../ai.js';
import {
    clearVisualFeedback, readVisualFeedback, recordVisualFeedback, recordVisualOutcome,
    visualFeedbackPath, visualFeedbackSummary,
} from '../visualFeedback.js';
import { buildBefore, compileWidget, getCachedBuild, keepBuild, specHashOf } from '../widgets.js';
import { authorVisual, getCachedVisual, visualBriefHash, visualBriefLabel } from '../visualAuthor.js';
import { autoBuildVerdict, buildFailure, claimUnaskedBuild, clearBuildFailure, recordBuildFailure } from '../visualBuilds.js';
import { drawingAhead, followDrawing } from '../drawAhead.js';
import * as tasks from '../tasks.js';
import { appVersion } from '../version.js';
import { firstChoice } from '../aiJobs.js';
import { getNodeLanguage } from '../language.js';
import { attachTaskStream, requestOrigin, startSseResponse, visualTaskOrigin } from './taskStream.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, errorFields, keyed, publicBody } from '../clientError.js';

const app = routeTable('visuals');

// Repair a broken visual spec (render-validate-repair loop): the client sends
// the raw spec and the renderer's parse error.
// Runs as a background task, not tied to the socket: a phone dropping the socket
// must not abort the rebuild. Cancel only through the dock or the task id. A
// client re-POSTing the identical request joins the running task through
// `dedupeKey` and has its progress replayed.
async function runVisualRepair({ kindText, code, error, feedback, brief, feedbackId, themeText, lang, emit, signal }) {
    const revising = typeof feedback === 'string' && feedback.trim().length > 0;
    try {
        // A widget: the note is about the page, so it goes to whoever built the
        // page, with the page. The spec it was asked for with still stands.
        const page = revising && kindText === 'widget' ? getCachedBuild(code)?.html : '';
        if (page) {
            const est = page.length;
            // An Improve still running is the same page without the note: this replaces it.
            const improving = tasks.findByDedupeKey(`widget:${specHashOf(code)}`);
            if (improving) tasks.cancelTask(improving.id);
            const result = await compileWidget({
                spec: code.trim(), previousHtml: page, improve: true, note: feedback, signal,
                emit: ({ progress = 0, thinking = 0 }) => emit({ phase: 'draw', chars: progress, progress, thinking, est }),
            });
            if (result.cancelled) return { cancelled: true };
            if (feedbackId) recordVisualOutcome(String(feedbackId), { revisedSpec: code, revisedDrawing: result.html, accepted: true });
            return { code, redrawn: true };
        }
        let full = '';
        // One bar covers up to two model calls, so every frame names its phase, running length,
        // reasoning length and expected length (`est`). A length scaled against the brief alone
        // would pin the bar at its clamp during the slow drawing call. `est` is a yardstick; the
        // client ramp handles overruns (repairProgress.ts).
        // `progress` is what the task's replay accumulator keeps for the dock.
        const firstPhase = revising && brief && VISUAL_BRIEF_KINDS.has(kindText) ? 'brief' : 'spec';
        const firstEst = Math.max(1, code.trim().length);
        let firstThinking = 0;
        const emitFirst = () => emit({ phase: firstPhase, chars: full.length, progress: full.length, thinking: firstThinking, est: firstEst });
        const onThinking = (chars) => { firstThinking = chars; emitFirst(); };
        const stream = revising
            ? streamReviseVisualSpec(kindText, code, feedback, { signal, brief: !!brief, theme: themeText, lang, onThinking })
            : streamRepairVisualSpec(kindText, code, error, { signal, lang, onThinking });
        for await (const chunk of stream) {
            full += chunk;
            emitFirst();
        }
        const revised = stripCodeFence(full);
        const briefChanged = revised.trim() !== code.trim();

        // A brief-backed visual: the reader's note must reach the DRAWING, so it
        // is revised here from their words plus the cached previous drawing. It
        // is cached under the revised brief's hash so the client's cache-first
        // resolve finds it.
        let drawing = null;
        if (revising && brief && VISUAL_BRIEF_KINDS.has(kindText)) {
            const nextBrief = briefChanged ? revised : code;
            const previous = getCachedVisual(visualBriefHash(kindText, code.trim()))?.spec || '';
            // Yardstick: the previous drawing's length, else a middling default.
            const drawEst = Math.max(500, previous.trim().length || 4500);
            let drawChars = 0, drawThinking = 0;
            const emitDraw = () => emit({ phase: 'draw', chars: drawChars, progress: drawChars, thinking: drawThinking, est: drawEst });
            emitDraw();   // hand the bar over the moment the second call starts
            const result = await authorVisual({
                kind: kindText,
                brief: nextBrief,
                readerNote: feedback,
                previousSpec: previous,
                theme: themeText,
                signal,
                emit: (evt) => {
                    if (typeof evt?.progress === 'number') { drawChars = evt.progress; emitDraw(); }
                    else if (typeof evt?.thinking === 'number') { drawThinking = evt.thinking; emitDraw(); }
                },
            });
            if (result?.cancelled) return { cancelled: true };
            drawing = { spec: result.spec, changed: result.spec.trim() !== previous.trim() };
        }

        // Record what the model did about the report (visualFeedback.js).
        if (revising && feedbackId) {
            recordVisualOutcome(String(feedbackId), {
                revisedSpec: revised,
                revisedDrawing: drawing?.spec,
                accepted: briefChanged || !!drawing?.changed,
            });
        }
        // `redrawn` tells the client a cached drawing changed even when the
        // words did not, so it re-renders rather than reporting "same drawing".
        return { code: revised, redrawn: !!drawing?.changed };
    } catch (err) {
        if (signal.aborted) return { cancelled: true };
        if (revising && feedbackId) recordVisualOutcome(String(feedbackId), { error: err.message, accepted: false });
        console.error('Visual repair error:', err);
        throw err;
    }
}

app.post('/api/ai/repair-visual', (req, res) => {
    // Two jobs, one endpoint (one progress bar): `error` is a renderer
    // exception, `feedback` is a person saying the drawing is wrong. They need
    // different prompts (reviseVisualPrompt in ai.js): telling a model a working
    // spec failed sends it hunting a syntax fault.
    const { kind, code, error, feedback, brief, feedbackId, theme } = req.body || {};
    if (!kind || !code) return res.status(400).json(apiError('Missing required fields: kind, code'));
    const kindText = String(kind);
    const codeText = String(code);
    const errorText = error ? String(error) : '';
    const feedbackText = typeof feedback === 'string' ? feedback : '';
    const revising = feedbackText.trim().length > 0;
    const themeText = typeof theme === 'string' ? theme : '';
    // The same spec with the same complaint is one rebuild: a second request
    // joins the first. Theme and the course's language are in the key because
    // both change the prompt.
    const repairFrom = visualTaskOrigin(req);
    const lang = repairFrom.fields.nodeId ? getNodeLanguage(repairFrom.fields.nodeId) : null;
    const dedupeKey = 'visual-repair:' + createHash('sha1')
        .update([kindText, codeText.trim(), revising ? `f:${feedbackText.trim()}` : `e:${errorText}`, brief ? 'brief' : '', themeText, lang?.code ?? '', lang?.learning?.code ?? ''].join('\0'))
        .digest('hex');
    const { task } = tasks.createTask({
        kind: 'visual',
        label: `${revising ? 'Rebuilding' : 'Repairing'} ${kindText === 'vega' ? 'chart' : kindText === 'p5' ? 'simulation' : kindText === 'scene3d' ? '3D model' : kindText}`,
        labelKey: revising ? 'Rebuilding a visual' : 'Repairing a visual',
        origin: repairFrom.origin,
        ...repairFrom.fields,
        dedupeKey,
        run: ({ emit, signal }) => runVisualRepair({
            kindText, code: codeText, error: errorText, feedback: feedbackText,
            // A drawing under a topic keeps its words in its course's language.
            brief: !!brief, feedbackId, themeText, lang, emit, signal,
        }),
    });
    attachTaskStream(req, res, task.id);
});

// The repair above finished, and its answer did not draw in the browser (the
// only place a visual is drawn): the task becomes a failure, so the dock stops
// calling it done. VisualBlock keeps the original spec and says so.
app.post('/api/ai/repair-visual/:id/unusable', (req, res) => {
    const result = tasks.resultUnusable(req.params.id);
    if (!result.ok) return res.status(409).json(errorFields(result));
    res.json({ success: true });
});

// Drafts a title and caption for a visual leaving the app as an image or GIF.
// The learner edits the words before saving.
app.post('/api/ai/visual/caption', async (req, res) => {
    const { kind, spec, context, nodeId } = req.body || {};
    if (typeof kind !== 'string' || !kind.trim()) return res.status(400).json(apiError('kind required'));
    if (typeof spec !== 'string' || !spec.trim()) return res.status(400).json(apiError('spec required'));
    // The topic the drawing sits under: its course's language is the caption's.
    const topic = Number(nodeId);
    const lang = Number.isInteger(topic) && topic > 0 ? getNodeLanguage(topic) : null;
    try {
        res.json(await captionVisual(kind.trim(), spec, typeof context === 'string' ? context : '', { lang }));
    } catch (err) {
        console.error('Visual caption error:', err.message);
        res.status(502).json(errorBody(err));
    }
});

// Visual feedback: what a person said was wrong with a drawing. A drawing that
// renders but is wrong throws nothing, so only a learner can detect it. Nothing
// is sent anywhere: reports append to a local file the learner can export.

app.post('/api/visual-feedback', (req, res) => {
    const { kind, language, spec, feedback, surface, nodeId, messageId, theme } = req.body || {};
    if (typeof feedback !== 'string' || !feedback.trim()) {
        return res.status(400).json(apiError('feedback (non-empty string) required'));
    }
    if (typeof spec !== 'string' || !spec.trim()) {
        return res.status(400).json(apiError('spec (non-empty string) required'));
    }
    // The model that drew it is part of the report. The drawing predates this
    // request, so the best name is the first choice of the job that draws there
    // (chat or course).
    const ai = firstChoice(messageId ? 'conversation' : 'courses');
    const id = recordVisualFeedback({
        kind, language, spec, feedback, surface, nodeId, messageId, theme,
        provider: ai?.provider, model: ai?.model, appVersion: appVersion()?.version,
    });
    // No id means no line was written. Returning an id anyway would tell the
    // learner the report was kept and tie a later outcome to a missing record.
    if (!id) return res.status(507).json(keyed('The report log is full or cannot be written, so this report was not saved.'));
    res.json({ id });
});

app.get('/api/visual-feedback', (req, res) => {
    res.json(visualFeedbackSummary());
});

// The whole file, as a download. `.jsonl` on purpose: one record per line
// appends safely, greps, and a half-written last line never invalidates the
// rest.
app.get('/api/visual-feedback/export', (req, res) => {
    const body = readVisualFeedback();
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="visual-feedback.jsonl"');
    res.send(body);
});

app.delete('/api/visual-feedback', (req, res) => {
    const ok = clearVisualFeedback();
    res.json({ success: ok, path: visualFeedbackPath() });
});

// Interactive widgets (```widget spec → compiled sandbox HTML). The reply
// carries a small spec; compiling is a separate queued LLM pass
// (widgetCompilePrompt in ai.js), so it starts only after the chat generation
// that emitted the spec finishes. Verified builds are cached in widget_builds
// by spec hash.
// The compile lives in server/widgets.js because feedGen shares it to pre-build
// a lesson's widget.

/**
 * The cache-first front of both build endpoints (widget compile, visual author).
 * Answers the request itself and returns true when no NEW task should be started:
 * - a cached build answers at once, off the queue and out of the dock;
 * - a running build is joined, for a `cacheOnly` lookup too;
 * - `cacheOnly` otherwise answers a miss, with the last recorded failure;
 * - `auto` (a build nobody pressed for) is declined when the kind is off, the model
 *   gate does not offer it, or this model already failed this build
 *   (visualBuilds.js). That includes an unasked heal of a broken cached build. One
 *   that passes takes a slot of its message's and the hour's allowance
 *   (`claimUnaskedBuild`), else it is declined as `cap` or `cap-hour`.
 * An explicit rebuild (`force`) or a fix pass goes to the queue.
 */
function declineUnasked(req, res, kind, hash) {
    let verdict = autoBuildVerdict({ kind, hash });
    if (verdict.build) {
        const capped = claimUnaskedBuild({ messageId: requestOrigin(req)?.messageId, hash });
        if (capped) verdict = { build: false, reason: capped };
    }
    if (verdict.build) return false;
    const { write, end } = startSseResponse(req, res);
    write({ miss: true, declined: verdict.reason, ...(verdict.error != null ? { lastError: verdict.error } : {}) });
    end();
    return true;
}

/**
 * Stream a drawing ahead to a lookup that found it running: that it runs, its
 * progress, then the drawing or a miss (naming a recorded failure). The drawing
 * never stops for a reader that leaves.
 * `startBuild` (a press only): the feed's drawing was cancelled, which is no
 * answer to a reader who asked, so the press gets its build on this same
 * stream.
 */
function joinDrawingAhead(req, res, hash, entry, { lookup, startBuild = null }) {
    const { write, end, stopKeepAlive } = startSseResponse(req, res);
    let closed = false;
    let stop = followDrawing(entry, write);
    res.on('close', () => { closed = true; stopKeepAlive(); stop(); });
    entry.outcome.then((out) => {
        stop();
        if (closed) return;
        if (out.cancelled && startBuild) {
            const unsub = tasks.subscribe(startBuild().id, (evt) => {
                write(evt);
                if (evt.done || evt.error || evt.cancelled) end();
            });
            if (unsub) { stop = unsub; return; }
            write(keyed('Task not found — it may have already finished and expired.'));
            return end();
        }
        if (out.spec) write({ done: true, spec: out.spec, briefHash: hash });
        // A lookup that finds nothing is a miss naming the recorded failure. A
        // press or unasked build reads a miss as an empty drawing, so it is told
        // the drawing stopped, in words fit to show (clientError.js).
        else if (lookup) {
            const failed = out.recorded ? buildFailure(hash) : null;
            write({ miss: true, ...(failed ? { lastError: failed.reason || '' } : {}) });
        }
        else if (out.cancelled) write({ cancelled: true });
        else write(publicBody(out.error ?? new Error('The drawing failed.')));
        end();
    }).catch((err) => {
        // The drawing's bookkeeping or the press's build start threw: the
        // reader still gets an ending. The error is logged with a reference; a
        // lookup reads it as a miss, a press as that reference.
        const body = errorBody(err);
        stop();
        if (closed) return;
        write(lookup ? { miss: true } : body);
        end();
    });
}

function answerBuildRequest(req, res, { kind, hash, dedupeKey, cached, cachedFrame, startBuild = null }) {
    const { error, force, cacheOnly, auto } = req.body || {};
    // The block that asked watches the task list for this key, so a build
    // changed on another device reaches it too.
    res.setHeader('X-Build-Key', dedupeKey);
    if (force) return false;
    if (error && !auto) return false;
    if (cached && !error) {
        const { write, end } = startSseResponse(req, res);
        write({ done: true, ...cachedFrame, cached: true });
        end();
        return true;
    }
    const running = tasks.findByDedupeKey(dedupeKey);
    if (running) {
        attachTaskStream(req, res, running.id);
        return true;
    }
    // A lesson's brief the feed is drawing ahead (server/drawAhead.js): the lookup
    // joins it, and a press never pays for the same picture twice.
    const ahead = !error ? drawingAhead(hash) : null;
    if (ahead) {
        const pressed = !cacheOnly && !auto;
        joinDrawingAhead(req, res, hash, ahead, { lookup: !!cacheOnly, startBuild: pressed ? startBuild : null });
        return true;
    }
    if (cacheOnly && !error) {
        const failed = buildFailure(hash);
        const { write, end } = startSseResponse(req, res);
        write({ miss: true, ...(failed ? { lastError: failed.reason || '' } : {}) });
        end();
        return true;
    }
    return auto ? declineUnasked(req, res, kind, hash) : false;
}

/**
 * Run one build, and keep the failure record honest either way: a build the
 * MODEL failed is recorded (an unreachable endpoint is not — recordBuildFailure
 * decides), and one that succeeds clears whatever was recorded before.
 */
async function trackedBuild({ hash, kind, signal }, build) {
    try {
        const out = await build();
        if (out && !out.cancelled) clearBuildFailure(hash);
        return out;
    } catch (err) {
        if (!signal?.aborted) recordBuildFailure({ hash, kind, error: err });
        throw err;
    }
}

app.post('/api/ai/widget/compile', (req, res) => {
    const { spec, error, previousHtml, improve, note, picture } = req.body || {};
    const specText = typeof spec === 'string' ? spec.trim() : '';
    if (!specText) return res.status(400).json(apiError('Missing required field: spec'));
    const specHash = specHashOf(specText);
    const dedupeKey = `widget:${specHash}`;

    const cached = (!error && !req.body?.force) ? getCachedBuild(specText) : null;
    if (answerBuildRequest(req, res, {
        kind: 'widget', hash: specHash, dedupeKey, cached,
        cachedFrame: cached ? { html: cached.html, before: buildBefore(specText), specHash } : null,
    })) return;

    // dedupeKey folds concurrent requests for the same spec into one task.
    const widgetFrom = visualTaskOrigin(req);
    const { task } = tasks.createTask({
        kind: 'widget',
        label: widgetSpecLabel(specText),
        origin: widgetFrom.origin,
        ...widgetFrom.fields,
        dedupeKey,
        run: ({ emit, signal }) => trackedBuild({ hash: specHash, kind: 'widget', signal }, () => compileWidget({
            spec: specText,
            specHash,
            error: error ? String(error) : '',
            previousHtml: typeof previousHtml === 'string' ? previousHtml : '',
            improve: !!improve,
            note: typeof note === 'string' ? note.trim().slice(0, 2000) : '',
            picture: pictureOf(picture),
            emit,
            signal,
        })),
    });
    attachTaskStream(req, res, task.id);
});

/** A picture the page took of its own widget, as a model message carries one; null for anything else. */
function pictureOf(dataUrl) {
    const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(typeof dataUrl === 'string' ? dataUrl : '');
    return m ? { mime: m[1], base64: m[2] } : null;
}

// Keep the build the page is showing: a newer one was stored when it finished,
// then did not run, or the learner went back. The text passes the same checks a
// model's reply does.
app.put('/api/ai/widget/build', (req, res) => {
    const { spec, html, over } = req.body || {};
    const specText = typeof spec === 'string' ? spec.trim() : '';
    if (!specText || typeof html !== 'string' || !html) return res.status(400).json(apiError('spec and html are required'));
    try {
        const kept = keepBuild(specText, html, typeof over === 'string' ? over : '');
        if (kept) clearBuildFailure(specHashOf(specText));
        res.json({ kept });
    } catch (err) {
        res.status(400).json(apiError(err.message));
    }
});

// The client's half of the failure record. A widget build can come back from
// the model and still not RUN — the page executes it in a hidden probe first,
// and a runtime error there is invisible to the server. Reported here so the
// unattended path does not rebuild it on every re-render. The hash is computed
// from the spec, never taken from the request.
app.post('/api/ai/visual/build-failed', (req, res) => {
    const { kind, spec, error } = req.body || {};
    const text = typeof spec === 'string' ? spec.trim() : '';
    const kindText = typeof kind === 'string' ? kind.trim() : '';
    if (!text || !['widget', 'animation', 'p5', 'scene3d'].includes(kindText)) {
        return res.status(400).json(apiError('kind (widget | animation | p5 | scene3d) and spec are required'));
    }
    const hash = kindText === 'widget' ? specHashOf(text) : visualBriefHash(kindText, text);
    const message = typeof error === 'string' && error.trim() ? error : 'the build did not run';
    res.json({ recorded: recordBuildFailure({ hash, kind: kindText, error: new Error(message), fromRenderer: true }) });
});

// The specialist authoring pass for the hard visual kinds (```animation and
// ```p5). Same shape as the widget compiler (see server/visualAuthor.js): it
// shares the queue, the cache-first answer and the dedupe.
app.post('/api/ai/visual/author', (req, res) => {
    const { kind, brief, error, previousSpec } = req.body || {};
    const kindText = typeof kind === 'string' ? kind.trim() : '';
    const briefText = typeof brief === 'string' ? brief.trim() : '';
    if (!briefText) return res.status(400).json(apiError('Missing required field: brief'));
    if (!VISUAL_BRIEF_KINDS.has(kindText)) {
        return res.status(400).json(apiError(`"${kindText}" is not authored by the specialist pass`));
    }
    const briefHash = visualBriefHash(kindText, briefText);
    const dedupeKey = `visual:${briefHash}`;

    const startBuild = () => {
        const authorFrom = visualTaskOrigin(req);
        return tasks.createTask({
            kind: 'visual',
            label: visualBriefLabel(kindText, briefText),
            origin: authorFrom.origin,
            ...authorFrom.fields,
            dedupeKey,
            run: ({ emit, signal }) => trackedBuild({ hash: briefHash, kind: kindText, signal }, () => authorVisual({
                kind: kindText,
                brief: briefText,
                briefHash,
                error: error ? String(error) : '',
                previousSpec: typeof previousSpec === 'string' ? previousSpec : '',
                emit,
                signal,
            })),
        }).task;
    };
    const cached = (!error && !req.body?.force) ? getCachedVisual(briefHash) : null;
    if (answerBuildRequest(req, res, {
        kind: kindText, hash: briefHash, dedupeKey, cached,
        cachedFrame: cached ? { spec: cached.spec, briefHash } : null,
        startBuild,
    })) return;
    attachTaskStream(req, res, startBuild().id);
});

export const routes = app.takeRoutes();
