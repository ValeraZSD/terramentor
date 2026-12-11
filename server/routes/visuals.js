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
import { compileWidget, getCachedBuild, specHashOf } from '../widgets.js';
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

// Repair a broken visual spec (render-validate-repair loop). The frontend calls
// this when a ```mermaid / ```vega-lite / ```plot / ```smiles / ```math block
// fails to render, passing the raw spec and the renderer's parse error.
//
// A BACKGROUND TASK, like the author endpoint further down, and not a bare SSE
// response that aborts the model call the moment the socket closes: the OS
// drops the socket when a phone's app goes to the background, so a rebuild
// tied to the socket dies whenever the learner switches apps and they come
// back to the same broken drawing. The rebuild runs to the end whatever
// the socket does, is cancelled only through the dock (or the block's Cancel,
// which cancels the task by id), and a client that re-POSTs the identical
// request — which is what the returning phone does — joins the running task
// through `dedupeKey` and has its progress replayed.
async function runVisualRepair({ kindText, code, error, feedback, brief, feedbackId, themeText, lang, emit, signal }) {
    const revising = typeof feedback === 'string' && feedback.trim().length > 0;
    try {
        let full = '';
        // The client draws ONE bar over what can be two model calls, so every
        // frame names its phase, its running length, its reasoning length and
        // the length this phase is expected to reach. A bare running length
        // scaled against the BRIEF would pin the bar at the 99% clamp for the
        // whole of the drawing call — the slow one — and report nothing while a
        // reasoning model is thinking. A phase's estimate is a yardstick, never a promise: the client's
        // ramp handles an answer that runs past it (repairProgress.ts).
        // `progress` rides along so the task's replay accumulator (tasks.js
        // keeps `progress`, not `chars`) has a running length for the dock.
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

        // A BRIEF-backed visual: the words were revised above, but the reader
        // was looking at a DRAWING, and their note has to reach it: drawing from
        // the new words alone, with no previous drawing, could not fix a brief
        // that already said what they asked for. So the
        // drawing is revised HERE, from the reader's own words plus the cached
        // previous drawing, and cached under the revised brief's hash so the
        // client's cache-first resolve finds it without a second model call.
        let drawing = null;
        if (revising && brief && VISUAL_BRIEF_KINDS.has(kindText)) {
            const nextBrief = briefChanged ? revised : code;
            const previous = getCachedVisual(visualBriefHash(kindText, code.trim()))?.spec || '';
            // The drawing this one replaces is a real yardstick for its length;
            // with no cached previous, a middling animation's worth of markup.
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

        // Close the loop on the learner's report: the record is only a bug
        // report once it carries what the model did about it (visualFeedback.js).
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
    // Two jobs, one endpoint, because the client shows one progress bar for
    // both: `error` is a renderer exception (the spec is broken), `feedback` is
    // a PERSON saying the drawing is wrong (the spec renders fine). They take
    // different prompts — see reviseVisualPrompt in ai.js — and telling a model
    // that a working spec "failed with error: the axes do not move" sends it
    // looking for a syntax fault that is not there.
    const { kind, code, error, feedback, brief, feedbackId, theme } = req.body || {};
    if (!kind || !code) return res.status(400).json(apiError('Missing required fields: kind, code'));
    const kindText = String(kind);
    const codeText = String(code);
    const errorText = error ? String(error) : '';
    const feedbackText = typeof feedback === 'string' ? feedback : '';
    const revising = feedbackText.trim().length > 0;
    const themeText = typeof theme === 'string' ? theme : '';
    // The same spec with the same complaint is the same rebuild: a second
    // request joins the first rather than starting a second model call. The
    // theme is part of it because "make it white" is a different instruction
    // on a dark page (readerColourNote), and the course's language because the
    // prompt names it (`lang`).
    const repairFrom = visualTaskOrigin(req);
    const lang = repairFrom.fields.nodeId ? getNodeLanguage(repairFrom.fields.nodeId) : null;
    const dedupeKey = 'visual-repair:' + createHash('sha1')
        .update([kindText, codeText.trim(), revising ? `f:${feedbackText.trim()}` : `e:${errorText}`, brief ? 'brief' : '', themeText, lang?.code ?? '', lang?.learning?.code ?? ''].join('\0'))
        .digest('hex');
    const { task } = tasks.createTask({
        kind: 'visual',
        label: `${revising ? 'Rebuilding' : 'Repairing'} ${kindText === 'vega' ? 'chart' : kindText === 'p5' ? 'simulation' : kindText}`,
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

// A title and caption for a visual leaving the app as an image or GIF. The
// picture goes without the lesson around it, so the export can carry one line
// of context; the learner edits the words before saving, this only drafts them.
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

// VISUAL FEEDBACK — what a person said was wrong with a drawing.
//
// A visual that renders and is WRONG throws nothing: the repair loop cannot see
// it, the coherence gate cannot see it, and the only detector is a learner who
// knows what they were meant to be looking at. These endpoints are that
// detector's memory. Nothing is sent anywhere — the app appends to a local file
// and hands it back when asked, so a learner who wants to open an issue has the
// spec, their own words and the model's answer already in one place.

app.post('/api/visual-feedback', (req, res) => {
    const { kind, language, spec, feedback, surface, nodeId, messageId, theme } = req.body || {};
    if (typeof feedback !== 'string' || !feedback.trim()) {
        return res.status(400).json(apiError('feedback (non-empty string) required'));
    }
    if (typeof spec !== 'string' || !spec.trim()) {
        return res.status(400).json(apiError('spec (non-empty string) required'));
    }
    // The model that drew it is part of the report: a lesson authored by a 4B
    // and one authored by a 30B are not the same artifact (the provenance rule).
    // The drawing is older than this request, so the best name is the first
    // choice of the job that draws there: the chat's, or the course's.
    const ai = firstChoice(messageId ? 'conversation' : 'courses');
    const id = recordVisualFeedback({
        kind, language, spec, feedback, surface, nodeId, messageId, theme,
        provider: ai?.provider, model: ai?.model, appVersion: appVersion()?.version,
    });
    // No id means no line was written (the log is full, or the volume refused
    // it). Handing back an id anyway would tell the learner their report was kept
    // and tie a later outcome to a record that does not exist.
    if (!id) return res.status(507).json(keyed('The report log is full or cannot be written, so this report was not saved.'));
    res.json({ id });
});

app.get('/api/visual-feedback', (req, res) => {
    res.json(visualFeedbackSummary());
});

// The whole file, as a download. `.jsonl` and not `.json` on purpose: it is one
// record per line so it can be appended to safely and read with grep, and a
// half-written last line never invalidates the rest.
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

// INTERACTIVE WIDGETS (```widget spec → compiled sandbox HTML)
//
// The tutor's reply carries only a small functional spec; compiling it into a
// runnable widget is a separate, queued LLM pass (the "construction crew" of
// the two-pass split — see widgetCompilePrompt in ai.js). Running it through
// tasks.js means a compile requested mid-reply starts only AFTER the chat
// generation that emitted the spec finishes — on a single-threaded local model
// the reply always streams to completion first, then queued widgets build one
// by one. Verified builds are cached in widget_builds by spec hash, so
// reopening an old chat renders instantly with zero LLM calls.
//
// The compile itself lives in server/widgets.js because feedGen shares it: the
// feed PRE-builds a lesson's widget in the background, so by the time the card
// is served the cache is already warm and this endpoint answers from it.

/**
 * The cache-first front of both build endpoints (widget compile, visual
 * author), which differ only in what they build. Answers the request itself and
 * returns true when no NEW task should be started:
 *   - a cached build answers at once, off the queue and out of the dock;
 *   - a build already RUNNING is joined — for a `cacheOnly` lookup too, so a
 *     re-opened message or a second device shows the build in progress rather
 *     than "not built yet" beside a build the server is halfway through;
 *   - `cacheOnly` otherwise answers a miss (with the last recorded failure, so
 *     the offer can say what happened last time);
 *   - `auto` (a build nobody pressed for — a finished answer's widget) is
 *     declined when the kind is switched off, the model gate does not offer it,
 *     or this model already failed this build (visualBuilds.js). That includes
 *     an unasked HEAL of a broken cached build (`auto` with `error`), which is
 *     otherwise the one path that could rebuild on every render. One that
 *     passes still takes a slot of its MESSAGE's small allowance, and of the
 *     hour's (`claimUnaskedBuild`); past them it is declined as `cap` or
 *     `cap-hour`. An unasked heal joins a build already running first.
 * An explicit rebuild (`force`) or a fix pass nobody-else started goes to the queue.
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
 * Stream a drawing ahead to a lookup that found it running: that it runs, how
 * far it has got, then the drawing, or a miss (naming the failure when one was
 * recorded, as a lookup after it would). The drawing itself never stops for a
 * reader that leaves.
 *
 * `startBuild` (a press only): the feed's drawing was cancelled (its run was
 * stopped), which is no answer to a reader who asked for the picture, so the
 * press gets the build it asked for, on this same stream.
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
        // A lookup that finds nothing is a miss, naming the failure on record
        // exactly as a lookup after the drawing would; a press (or an unasked
        // build) that joined it reads a miss as an empty drawing, so it is told
        // the drawing stopped, in words fit to show (clientError.js: a model
        // endpoint's refusal without its address or reply, no path).
        else if (lookup) {
            const failed = out.recorded ? buildFailure(hash) : null;
            write({ miss: true, ...(failed ? { lastError: failed.reason || '' } : {}) });
        }
        else if (out.cancelled) write({ cancelled: true });
        else write(publicBody(out.error ?? new Error('The drawing failed.')));
        end();
    }).catch((err) => {
        // The drawing's own bookkeeping threw (its failure record, its retry
        // test), or starting the press's build did: the reader still gets an
        // ending, never a stream left open. The error is logged with a
        // reference; a lookup reads it as a miss, a press as that reference.
        const body = errorBody(err);
        stop();
        if (closed) return;
        write(lookup ? { miss: true } : body);
        end();
    });
}

function answerBuildRequest(req, res, { kind, hash, dedupeKey, cached, cachedFrame, startBuild = null }) {
    const { error, force, cacheOnly, auto } = req.body || {};
    // Which build this answer is about, whatever comes next: the block that
    // asked watches the task list for this key, so a build started, finished
    // or failed on another device reaches it too.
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
    // A lesson's brief the feed is drawing ahead right now (server/drawAhead.js):
    // the lookup joins that drawing, so the card shows it coming and gets it,
    // and a press never pays for the same picture twice: one that comes
    // between its own lookup and the feed starting the drawing joins it too.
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
    const { spec, error, previousHtml } = req.body || {};
    const specText = typeof spec === 'string' ? spec.trim() : '';
    if (!specText) return res.status(400).json(apiError('Missing required field: spec'));
    const specHash = specHashOf(specText);
    const dedupeKey = `widget:${specHash}`;

    const cached = (!error && !req.body?.force) ? getCachedBuild(specHash) : null;
    if (answerBuildRequest(req, res, {
        kind: 'widget', hash: specHash, dedupeKey, cached,
        cachedFrame: cached ? { html: cached.html, specHash } : null,
    })) return;

    // dedupeKey folds concurrent requests for the same spec (a re-mounted chat
    // while a build is in flight) into one task; the SSE below replays it.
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
            emit,
            signal,
        })),
    });
    attachTaskStream(req, res, task.id);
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
    if (!text || !['widget', 'animation', 'p5'].includes(kindText)) {
        return res.status(400).json(apiError('kind (widget | animation | p5) and spec are required'));
    }
    const hash = kindText === 'widget' ? specHashOf(text) : visualBriefHash(kindText, text);
    const message = typeof error === 'string' && error.trim() ? error : 'the build did not run';
    res.json({ recorded: recordBuildFailure({ hash, kind: kindText, error: new Error(message), fromRenderer: true }) });
});

// The specialist authoring pass for the two hard visual kinds (```animation
// and ```p5). Same shape as the widget compiler above and for the same reason
// — see server/visualAuthor.js — so it shares the queue, the cache-first
// answer and the dedupe: a brief the conversational model wrote is compiled by
// a second call carrying the full rendering rules for that one kind.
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
