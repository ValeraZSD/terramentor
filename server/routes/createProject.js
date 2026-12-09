// /api/ai/create-project: AI project creation, its continuation after a stop,
// its cancel and its status. The stages themselves (phases, sections, topics,
// links) are server/creationStages.js; this file is the run around them: the
// stream, the cancel handle, the task-dock mirror and how a run ends.
import { randomUUID } from 'node:crypto';
import db, { NOW_ISO, interruptedCreations } from '../database.js';
import { BY_APP, softDelete } from '../softDelete.js';
import {
    AI_PROMPTS, aiConcurrency, aiProvenance, checkOllamaHealth, generateResponse, getAISettings,
    readPlanningNotes, streamProjectThinking,
} from '../ai.js';
import { chainFor } from '../aiJobs.js';
import { avgSettingKey, callAnnouncedBy, createCreationTracker, CREATION_OPS } from '../creationEta.js';
import { longestCreationSilenceMs } from '../creationCalls.js';
import { createSlotGate } from '../creationSlots.js';
import {
    WORK, batchTopics, buildProjectDescription, cleanSummary, firstLessons, linkTopic, outlineGapsError, planPhases, projectSources,
    rememberWritten, sendBatchDone, writePhases, writeSections, writeTopics,
} from '../creationStages.js';
import { readSizeChoice, sizeForPhaseCount, sizeFromChoice, SIZE_CHOICES } from '../courseSize.js';
import { decideCourseShape, shapeByChoice } from '../courseShape.js';
import { hasPhaseSql, isWrittenInPhases } from '../creationState.js';
import { asSourceRows, sourceWords, writeShortCourseNow } from '../shortCourses.js';
import { readAverageMs, recordAverageMs } from '../durationAverages.js';
import { getLanguage, getProjectLanguage, getUiLanguage, isSupportedLanguage, withLearning } from '../language.js';
import { findLearningLanguage } from '../learningLanguage.js';
import {
    addProvenanceFields, decideProjectIdentity, languagesFromAcceptHeader, resolveCreationLanguage, typedName,
} from '../projectIdentity.js';
import * as tasks from '../tasks.js';
import { scheduleNodeSync } from '../nodeEmbeddings.js';
import { scheduleSearchWords } from '../searchWords.js';
import { getSetting } from '../settingsStore.js';
import { photosWanted, startPhotos } from '../topicPhotos.js';
import { activeGenerations } from '../creationRuns.js';
import { keepAwake } from '../keepAwake.js';
import { claimStaged, filesLanguage as filesLanguageOf, loadStaged, StagedClaimedError } from '../stagedDocuments.js';
import {
    briefBlock, creationSources, hasSources, languageCheckBlock, sourceRanges, sourcesSummary, thinkBlock,
} from '../sourceMaterial.js';
import { nextProjectPosition, projectFieldError } from './projectRows.js';
import { routeTable } from './routeTable.js';
import { apiError, keyed, KeyedError, publicBody } from '../clientError.js';

const app = routeTable('createProject');

// sanitizeResourceType comes from curriculumSchema.js along with the list it
// checks against, so the creation path and the importer cannot disagree about
// `course_link` and `link`.

// The copy of a failure record that rides on the error frame and the status
// snapshot: the fields plainCause reads (src/utils/failureCause.ts) and no
// more. The stack, the endpoint, its body and the model's raw answer stay in
// the task's own record, the one built for bug reports. A message that did not
// come from the model endpoint is the one publicBody shows (`said`): the raw
// text of a file or database error names a path or a table. Either way its key
// comes with it, so the screen says it in the learner's language.
function screenFailure(record, error, said) {
    if (!record) return null;
    const fromModel = error?.httpStatus != null || error?.emptyReply === true || error?.looped === true;
    const { error: text, messageKey, params } = fromModel ? { error: record.message, messageKey: record.messageKey, params: record.params } : said;
    return {
        message: text,
        ...(messageKey ? { messageKey, ...(params ? { params } : {}) } : {}),
        httpStatus: record.httpStatus, model: record.model, attempts: record.attempts,
        looped: record.looped, emptyReply: record.emptyReply, reasoningTokens: record.reasoningTokens,
        produced: record.produced,
        final: record.final, noModel: record.noModel, messageKey: record.messageKey, params: record.params,
    };
}

function setGeneratingFlag(projectId, value) {
    if (!projectId) return;
    db.prepare('UPDATE projects SET ai_generating = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(value ? 1 : 0, projectId);
}

// The note a stopped run leaves at the top of its project; a continuation
// that completes (`continue-creation` below) removes it.
const NOTICE_TITLE = 'AI generation failed';
const savePendingStmt = db.prepare('UPDATE projects SET creation_pending_links = ? WHERE id = ?');
const projectExistsStmt = db.prepare('SELECT id FROM live_projects projects WHERE id = ?');
const refreshNoticeStmt = db.prepare(`
    UPDATE nodes
    SET description = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND COALESCE(notes, '') = COALESCE(description, '')
`);
const nextTopPositionStmt = db.prepare(`
    SELECT COALESCE(MAX(position), -1) + 1 as pos
    FROM live_nodes nodes
    WHERE project_id = ? AND parent_id IS NULL
`);
const insertNoticeStmt = db.prepare(`
    INSERT INTO nodes (project_id, parent_id, title, description, notes, status, is_note, position)
    VALUES (?, NULL, ?, ?, ?, 'not_started', 1, ?)
`);
const markCreationFinished = db.prepare('UPDATE projects SET creation_finished = 1 WHERE id = ?');
const clearGeneratingStmt = db.prepare(`UPDATE projects SET ai_generating = 0, updated_at = ${NOW_ISO} WHERE id = ? AND ai_generating = 1`);
const findNotice = db.prepare(`
    SELECT id FROM live_nodes nodes
    WHERE project_id = ? AND is_note = 1 AND parent_id IS NULL AND title = ?
    LIMIT 1
`);

function upsertUnfinishedNotice(projectId, reason) {
    if (!projectId) return;
    const projectExists = projectExistsStmt.get(projectId);
    if (!projectExists) {
        console.log('[upsertUnfinishedNotice] Project not found, skipping notice insertion');
        return;
    }
    const title = NOTICE_TITLE;
    const body = `${reason}\n\nThis project was partially generated by AI and may be incomplete.\nYou can continue editing it manually.`;
    const existing = findNotice.get(projectId, title);
    if (existing) {
        // A notice the learner wrote in is theirs: a later failure does not
        // overwrite it (the same test removeUnfinishedNotice keeps it by).
        refreshNoticeStmt.run(body, body, existing.id);
        return;
    }
    const maxPos = nextTopPositionStmt.get(projectId);
    insertNoticeStmt.run(projectId, title, body, body, maxPos.pos);
}

function markProjectAsUnfinished(projectId, reason) {
    upsertUnfinishedNotice(projectId, reason);
}

/** Drop the notice once the run it reported on has been finished. Never one the
 *  learner wrote in (the notice is written with the same text in both fields)
 *  or put something under. */
function removeUnfinishedNotice(projectId) {
    const notices = db.prepare(`
        SELECT id FROM live_nodes nodes
        WHERE project_id = ? AND is_note = 1 AND parent_id IS NULL AND title = ?
          AND COALESCE(notes, '') = COALESCE(description, '')
          AND NOT EXISTS (SELECT 1 FROM live_nodes c WHERE c.parent_id = nodes.id)
          AND NOT EXISTS (SELECT 1 FROM documents /* with deleted */ d WHERE d.node_id = nodes.id)
    `).pluck().all(projectId, NOTICE_TITLE);
    for (const id of notices) softDelete('nodes', id, { by: BY_APP });
}

// The runs the last process was in the middle of when it ended: no catch
// wrote their notice, so it is written now, once, as the app starts. Only a
// run in phases (server/creationState.js), which "Continue creating" can
// finish: a course written in one call has no rows until its call is
// answered, says so on its own strip and is written again whole by its Retry.
// The flag is read here, once database.js has run every migration (its
// backfill of older courses among them).
const runState = db.prepare('SELECT creation_finished FROM live_projects projects WHERE id = ?');
const hasPhase = db.prepare(`SELECT ${hasPhaseSql('?')}`).pluck();
for (const id of interruptedCreations) {
    try {
        if (!isWrittenInPhases(runState.get(id))) continue;
        upsertUnfinishedNotice(id, 'The app was closed while this course was being created.');
    } catch (e) {
        console.error('[AI Creation] Could not mark an interrupted creation:', e.message);
    }
}

// A settled run stays readable for a few minutes, so a reloaded page (or a
// second device) learns HOW it ended — complete, cancelled, failed — instead of
// guessing from the project row. Keyed by the run id.
const recentGenerations = new Map();
const RECENT_GENERATION_TTL_MS = 5 * 60 * 1000;

// Several creations may be started at once; each takes a model slot for its
// whole length (server/creationSlots.js), so on a one-slot local server the
// second waits in line and says so, and on a hosted API up to three run side
// by side.
const creationSlots = createSlotGate(aiConcurrency);

/** What earlier runs on this machine measured per kind of call — the seed of a live ETA. */
function creationSeeds() {
    return Object.fromEntries(CREATION_OPS.map(kind => [kind, readAverageMs(avgSettingKey(kind))]));
}

/**
 * The run around a creation's stages: the event stream, the cancel handle the
 * cancel and status routes find it by, its task-dock mirror, the slot it waits
 * for, and how it ends (complete, cancelled, failed). `run.go(body)` starts
 * `body(run)` once a model slot is free; `body` ends a good run with
 * `run.finish({...})`, and anything it throws ends the run as cancelled or
 * failed, with the unfinished notice in its project.
 *
 * `projectId` is given for a run that writes into an existing project (a
 * continuation); a fresh run names its project with `run.adopt` once the row
 * exists.
 */
function beginRun(req, res, { name, color, curate, projectId: knownProjectId = null }) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    req.setTimeout(0);
    res.setTimeout(0);
    if (res.socket) res.socket.setTimeout(0);

    let keepAlive = setInterval(() => {
        if (keepAlive && !res.writableEnded) {
            res.write(': keepalive\n\n');
        }
    }, 15000);

    const clearKeepAlive = () => {
        if (keepAlive) {
            clearInterval(keepAlive);
            keepAlive = null;
        }
    };

    let userCancelled = false;
    let completed = false;
    const abortController = new AbortController();
    // Read by the `res.on('close', ...)` handler for logging and by the
    // failure path for the notice; assigned once the project row exists.
    let projectId = null;
    // The computer stays awake while this run builds (server/keepAwake.js).
    // Every frame it sends and every model call starting or ending says it is
    // still working; one quiet for longer than any step can take is stuck, and
    // the computer may sleep again (creationCalls.js longestCreationSilenceMs).
    let releaseAwake = null;
    const heard = () => releaseAwake?.touch();

    // Registered in `activeGenerations` immediately (keyed by a temp id, not
    // projectId — the project row doesn't exist yet during the thinking phase)
    // so POST /api/ai/cancel-creation can actually stop a run before the client
    // knows the real projectId. Re-keyed to projectId once it's known. Without
    // this, cancelling during "Analyzing project scope..." only dropped the
    // client's SSE connection while the server kept generating in the background.
    const pendingGenKey = `pending-${randomUUID()}`;
    // Where the run is and how long it has left (server/creationEta.js). Every
    // non-chunk frame carries its snapshot as `track`.
    const tracker = createCreationTracker({ seeds: creationSeeds(), curate });
    // Settles when the run has ended and let go of its project, so a
    // continuation pressed while a stopped run unwinds can wait for it.
    let markSettled;
    const settled = new Promise(resolve => { markSettled = resolve; });
    const stop = () => {
        userCancelled = true;
        cancelHandle.stopping = true;
        abortController.abort();
    };
    const cancelHandle = {
        cancel: stop,
        stopping: false,
        settled,
        // The run's own id, known before the project row exists: the client
        // cancels and reattaches by it, so two runs never answer to one name.
        runId: pendingGenKey,
        tracker,
        projectId: null,
        name,
        startedAt: Date.now(),
        // Live snapshot for GET /api/ai/creation-status: `send` folds every
        // frame into it, so a page reload reattaches from the run's real
        // current state instead of a stale "will update on completion" notice.
        status: {
            phase: 'thinking',
            messageKey: null,
            params: null,
            overallProgress: 0,
            summary: '',
            model: null,
            thinking: '',
            thinkingVersion: 0,
            currentCategory: null,
            currentElement: null,
            currentSubElement: null,
            currentCategoryIndex: null,
            currentElementIndex: null,
            currentSubElementIndex: null,
            // The error line, and the key it was filled from: `messageKey` and
            // `params` are the progress line's.
            error: null,
            errorKey: null,
            errorParams: null,
            failure: null,
            queuePosition: null,
            track: null,
            // Short or in phases, once the run has judged it (courseShape.js),
            // and what judged it: 'bounds' (the material's length), 'model',
            // 'fallback' or 'learner' (the form's Size row, `sizeChoice`).
            shape: null,
            shapeBy: null,
            sizeChoice: null,
            // How many topics a short course's write made: the tree a
            // reattached page rebuilds from the database may hold more since.
            topicsWritten: null,
        },
    };
    activeGenerations.set(pendingGenKey, cancelHandle);

    // Mirror this creation into the background-task registry so the global
    // task dock shows its progress and can cancel it. Creation long predates
    // the task queue and manages its own pipeline, so it registers as an
    // *external* task (runs alongside queued tasks, not through them).
    const mirrorTask = tasks.registerExternal({
        kind: 'create_project',
        label: name,
        origin: { surface: 'projects' },
        projectColor: color,
        cancel: stop,
    });
    cancelHandle.taskId = mirrorTask.id;

    const send = (data) => {
        heard();
        // Fold the frame into the reattach snapshot. Only fields the frame
        // actually carries land — a chunk frame has no progress, a progress
        // frame no message — so the snapshot never regresses to a default.
        const s = cancelHandle.status;
        if (data.projectId !== undefined && data.projectId !== null) cancelHandle.projectId = data.projectId;
        if (typeof data.phase === 'string') s.phase = data.phase;
        if (typeof data.messageKey === 'string') s.messageKey = data.messageKey;
        s.params = data.params || null;
        if (typeof data.overallProgress === 'number') s.overallProgress = data.overallProgress;
        if (typeof data.summary === 'string') s.summary = data.summary;
        if (typeof data.model === 'string') s.model = data.model;
        if (typeof data.error === 'string') {
            s.error = data.error;
            s.errorKey = data.errorKey ?? null;
            s.errorParams = data.errorParams ?? null;
        }
        if (data.failure) s.failure = data.failure;
        if (data.shape === 'short' || data.shape === 'phased') s.shape = data.shape;
        if (data.by === 'bounds' || data.by === 'model' || data.by === 'fallback' || data.by === 'learner') s.shapeBy = data.by;
        if (data.phase === 'sized' && SIZE_CHOICES.includes(data.size)) s.sizeChoice = data.size;
        if (data.phase === 'topics_written' && Array.isArray(data.topics)) s.topicsWritten = data.topics.length;
        if (typeof data.currentCategory === 'string') s.currentCategory = data.currentCategory;
        if (typeof data.currentElement === 'string') s.currentElement = data.currentElement;
        if (typeof data.currentSubElement === 'string') s.currentSubElement = data.currentSubElement;
        if (typeof data.categoryIndex === 'number') s.currentCategoryIndex = data.categoryIndex;
        if (typeof data.elementIndex === 'number') s.currentElementIndex = data.elementIndex;
        if (typeof data.subElementIndex === 'number') s.currentSubElementIndex = data.subElementIndex;
        if (typeof data.thinkingChunk === 'string' && data.thinkingChunk) {
            s.thinking += data.thinkingChunk;
            s.thinkingVersion = s.thinking.length;
        }
        s.queuePosition = typeof data.queuePosition === 'number' ? data.queuePosition : null;
        // Where the run is and what is left, on every frame that is not a
        // streamed chunk (those arrive per token and carry nothing new).
        const now = Date.now();
        if (typeof data.phase === 'string') tracker.phase(data.phase, now);
        // A frame that announces a call puts it in flight now, so this very
        // frame's floor already excludes it (creationEta.callAnnouncedBy).
        const announced = callAnnouncedBy(data);
        if (announced) tracker.begin(announced, now);
        const isChunk = typeof data.thinkingChunk === 'string' || typeof data.contentChunk === 'string';
        const track = isChunk ? null : tracker.snapshot(now);
        if (track) s.track = track;
        mirrorTask.update({
            percent: typeof data.overallProgress === 'number' ? data.overallProgress : undefined,
            message: typeof data.message === 'string' ? data.message : undefined,
            phase: typeof data.phase === 'string' ? data.phase : undefined,
            // The run's own estimate, so the dock shows the same "~x left" as
            // the creation view; null withdraws a stale one.
            ...(track ? { etaMs: track.etaMs } : {}),
        });
        if (res.writableEnded) return false;
        // The dock's task rides beside the run: a run carried on or sent again
        // starts a new task, and the client clears the attempt it replaces.
        const ids = { runId: pendingGenKey, taskId: mirrorTask.id };
        const frame = track ? { ...ids, ...data, track } : { ...ids, ...data };
        res.write(`data: ${JSON.stringify(frame)}\n\n`);
        return true;
    };

    // Time one model call of `kind`: the tracker learns it for this run's ETA,
    // and the settings keep a rolling average as the next run's seed.
    const startCall = (kind) => {
        heard();
        return tracker.begin(kind, Date.now());
    };
    const endCall = (kind) => {
        heard();
        const ms = tracker.end(kind, Date.now());
        if (ms != null) recordAverageMs(avgSettingKey(kind), ms);
    };

    // Listen on `res`, not `req`: `req` 'close' fires as soon as the POST body is
    // consumed by body-parser (≈1ms in), which would clear the keepalive and log a
    // bogus "client disconnected" on every creation. `res` 'close' fires on a real
    // connection close; `writableEnded` guards against our own `res.end()`.
    res.on('close', () => {
        if (completed || res.writableEnded) return;

        // ✅ Client disconnected (e.g. Vite HMR, page reload, or navigation).
        // Do NOT abort the generation. Let it continue in the background.
        // The frontend's completion polling will detect when it finishes.
        // The `send()` and `finish()` helpers already guard on `res.writableEnded`,
        // so SSE writes to a dead socket are silently dropped without crashing.
        clearKeepAlive(); // Stop sending keepalive pings to a dead connection

        console.log(
            `[AI Creation] Client disconnected` +
            (projectId ? ` for project ${projectId}` : ' (no projectId yet)') +
            `. Generation continuing in background.`
        );
    });

    const isCancelled = () => userCancelled && abortController.signal.aborted;

    let releaseSlot = null;
    // The topics this run wrote (or was handed) whose link pass has not
    // finished: kept on the project if the run stops, so a continuation knows
    // exactly which to search (creationStages.js writeTopics / linkTopic).
    // Written to the project each time it changes, so a crash or a restart
    // mid-run, which no catch below sees, loses none of it; a run that ends
    // well has emptied it.
    const pendingLinks = new Set();
    const savePending = () => {
        if (projectId) savePendingStmt.run(pendingLinks.size ? JSON.stringify([...pendingLinks].map(Number)) : null, projectId);
    };

    const finish = (finalData) => {
        completed = true;
        clearKeepAlive();
        releaseSlot?.();
        releaseSlot = null;
        releaseAwake?.();
        releaseAwake = null;
        activeGenerations.delete(pendingGenKey);
        if (projectId) activeGenerations.delete(projectId);
        markSettled();
        // Keep the settled run readable for a while, with its outcome.
        tracker.abandon();
        cancelHandle.outcome = finalData ? 'complete' : userCancelled ? 'cancelled' : 'error';
        cancelHandle.finishedAt = Date.now();
        cancelHandle.status.queuePosition = null;
        recentGenerations.set(pendingGenKey, cancelHandle);
        setTimeout(() => recentGenerations.delete(pendingGenKey), RECENT_GENERATION_TTL_MS).unref?.();
        // Settle the mirror task (no-ops if the catch in go() already settled it
        // with a more specific error/cancelled state).
        // Guarded: a throw here would skip res.end() and leave the stream open.
        try {
            if (finalData) mirrorTask.finish();
            else if (userCancelled) mirrorTask.cancelled();
            else mirrorTask.fail(keyed('AI creation failed'));
        } catch (err) {
            console.error('[create] settling the creation task failed:', err?.message);
        }
        if (!res.writableEnded) {
            if (finalData) send({ ...finalData, done: true });
            res.end();
        }
    };

    // The project this run writes into, once its row exists: the dock chip
    // opens it, and the cancel handle is re-keyed from the temp pending id to
    // the projectId so POST /api/ai/cancel-creation can target it by
    // projectId too. The handle carries the id ITSELF as well — the reattach
    // snapshot (GET /api/ai/creation-status) and the per-node resource counts
    // are both keyed off handle.projectId, which stayed null before: a
    // reloaded page reattached by name only, got no tree rebuild and no counts
    // for the whole rest of the run.
    const adopt = (id, projectName) => {
        projectId = id;
        mirrorTask.setProject(Number(id), projectName, color);
        cancelHandle.projectId = id;
        activeGenerations.delete(pendingGenKey);
        activeGenerations.set(id, cancelHandle);
    };
    if (knownProjectId != null) adopt(knownProjectId, name);

    const run = {
        send, finish, adopt, startCall, endCall, tracker, isCancelled, curate, pendingLinks, savePending,
        signal: abortController.signal,
        // Whether a run that fails marks its project unfinished. A
        // continuation of a project with nothing missing must not.
        leavesNotice: true,
        get projectId() { return projectId; },
        go(body) {
            (async () => {
                try {
                    // Wait for a model slot (server/creationSlots.js). Free at
                    // once in the common case; otherwise the run says where it
                    // is in line, and a cancel while it waits rejects here like
                    // any other abort.
                    releaseSlot = await creationSlots.acquire(abortController.signal, (position) => send({
                        phase: 'queued',
                        message: `Waiting for another generation to finish (#${position})`,
                        queuePosition: position,
                    }));
                    if (completed) { releaseSlot(); releaseSlot = null; return; }
                    releaseAwake = keepAwake.hold({ quietMs: longestCreationSilenceMs() });
                    await body(run);
                } catch (error) {
                    // The run is ending: the frames below must not take back a
                    // hold that lapsed while it was stuck.
                    releaseAwake?.();
                    releaseAwake = null;
                    console.error(`[AI Creation] Error:`, error.message);

                    const wasCancelled =
                        userCancelled || error.name === 'AbortError';
                    // Once per failure: an internal error is logged under a fresh ref
                    // each time, and the course note and the screen must name the same one.
                    const said = wasCancelled ? null : publicBody(error);

                    if (projectId) {
                        try {
                            // Only a project this run marked as generating: a
                            // continuation that failed before it wrote anything
                            // leaves the row as it was.
                            clearGeneratingStmt.run(projectId);
                            savePending();
                            // The note is part of the course (exported with it), so it
                            // says the error in the words a learner may see, paths
                            // removed; it stays in English, like the course text.
                            if (run.leavesNotice) markProjectAsUnfinished(
                                projectId,
                                wasCancelled
                                    ? 'AI creation was cancelled.'
                                    : `AI creation failed: ${said.error}`
                            );
                        } catch (cleanupError) {
                            console.error('[Cleanup] Failed:', cleanupError);
                        }
                    }

                    if (!wasCancelled) {
                        // The error itself, so the record keeps what it knows (a
                        // timeout, its attempts, the model) and not only the sentence.
                        // The run screen says the cause in plain words from a copy of the
                        // record on the frame (screenFailure).
                        // A record that cannot be built must not cost the frame: without
                        // it the stream just ends, and the screen shows a dropped run.
                        let failure = null;
                        try { failure = screenFailure(mirrorTask.fail(error.message, error), error, said); } catch (err) {
                            // The frame goes out without a record; the screen shows `said` alone.
                            console.error('[create] recording the failure failed:', err?.message);
                        }
                        send({ phase: 'error', error: said.error, errorKey: said.messageKey ?? null, errorParams: said.params ?? null, failure, projectId });
                    } else {
                        // Said on the stream too: a run cancelled from the task dock or
                        // another tab must not look, to this page, like a dropped socket.
                        send({ phase: 'cancelled', cancelled: true, projectId });
                    }

                    finish();
                }
            })().catch((err) => {
                // The catch above threw before it reached finish(): the run is
                // over all the same, and must not keep the computer awake.
                console.error('[AI Creation] Ending the run failed:', err?.message);
                releaseAwake?.();
                releaseAwake = null;
                try { if (!completed) finish(); } catch { /* logged above */ }
            });
        },
    };
    return run;
}

/**
 * Is the model that writes the course there to be asked? Throws the reason a
 * run cannot start. That is the first model of the "Creating courses" job
 * (server/aiJobs.js), which is the main model unless the learner gave the job
 * a list of its own. A first model that cannot be reached stops the run only
 * when nothing comes after it: with a second one, each call moves on to it
 * the way any failed call does, and stopping here would make the list useless
 * exactly when it is needed.
 */
async function checkModel(send) {
    send({
        phase: 'init',
        message: 'Checking AI model availability...',
        messageKey: 'Checking the AI model...',
    });

    // A list whose connections were all removed throws its own message here.
    const chain = chainFor('courses');
    const aiSettings = chain[0];
    const healthCheck = await checkOllamaHealth(aiSettings);
    if (!healthCheck.available && chain.length > 1) {
        console.log(`[AI] First model for courses unavailable (${healthCheck.httpStatus ?? 'no status'}); the next one will be asked`);
        return;
    }
    if (!healthCheck.available) {
        // The status rides along, so the failure record can tell a server
        // still loading its model (503: try again) from a wrong address. The
        // check's own sentence is the cause, with its key when it has one.
        const cause = healthCheck.messageKey
            ? new KeyedError(healthCheck.messageKey, healthCheck.params)
            : new KeyedError('AI provider is not available: {{reason}}', { reason: healthCheck.error });
        throw Object.assign(cause, healthCheck.httpStatus ? { httpStatus: healthCheck.httpStatus } : {});
    }

    const availableModels = healthCheck.models.map(m => m.name);
    // No built-in default model anymore — an unselected model is a clean
    // "pick one" error for either provider, not a confusing "" lookup.
    if (!aiSettings.model) {
        throw new KeyedError('No model selected — choose or install one in Settings → AI & Models');
    }
    // Strict only for Ollama — OpenAI-compatible servers may accept
    // aliases that /v1/models doesn't list (llama-swap's `aliases:`),
    // so there a mismatch is the provider's problem, not a hard stop.
    if (aiSettings.provider === 'ollama' && !availableModels.includes(aiSettings.model)) {
        // Asked for anyway, it answers 404 and the next model takes over.
        if (chain.length > 1) return;
        throw availableModels.length > 0
            ? new KeyedError('Model "{{model}}" is not installed. Available: {{available}}', { model: aiSettings.model, available: availableModels.join(', ') })
            : new KeyedError('Model "{{model}}" is not installed, and Ollama has no models yet.', { model: aiSettings.model });
    }

    send({
        phase: 'init',
        message: `Model "${aiSettings.model}" is available.`,
        messageKey: 'Model "{{model}}" is ready.',
        params: { model: aiSettings.model },
        model: aiSettings.model,
    });
}

/** The node_sources writer of one run: `ids` are § numbers of `src`. */
function sourceRecorder(src, documentIdOf) {
    const insertSource = db.prepare(`
        INSERT INTO node_sources (node_id, document_id, page_from, page_to, char_from, char_to)
        VALUES (?, ?, ?, ?, ?, ?)
    `);
    return (nodeId, ids) => {
        if (!ids?.length) return;
        for (const r of sourceRanges(src, ids, documentIdOf)) {
            insertSource.run(nodeId, r.documentId, r.pageFrom, r.pageTo, r.charFrom, r.charTo);
        }
    };
}

app.post('/api/ai/create-project', (req, res) => {
    // `name` and `description` are reassigned once the identity step below has
    // judged them, so every later prompt reads the final pair.
    let { name, description, summary, color, icon, content_language, documentIds } = req.body;
    // The New course form's Size row: `auto` (the default, and anything else
    // sent) leaves the shape and the size to the model.
    const sizeChoice = readSizeChoice(req.body?.size);
    // Colour and icon by the plain create's rule, before any model call: they
    // were stored as sent. Unset (absent, null, "") still means the default.
    const unset = (v) => v === undefined || v === null || v === '';
    const fieldError = projectFieldError({ color: unset(color) ? undefined : color, icon: unset(icon) ? undefined : icon });
    if (fieldError) return res.status(400).json(fieldError);
    // The learner's files, read when they were dropped into the dialog
    // (stagedDocuments.js) and in hand before the first model call: with them
    // the course is built FROM the files (sourceMaterial.js), and a name is no
    // longer required — the files can name it.
    const stagedRows = loadStaged(Array.isArray(documentIds) ? documentIds.slice(0, 100) : []);
    // A link read in the dialog is a staged row too (a page or a video):
    // its origin, not "text", names what kind of source it is.
    const src = creationSources(asSourceRows(stagedRows));
    if (!name && !hasSources(src)) return res.status(400).json(keyed('Project name is required'));
    const learnerName = String(name || '');
    // What the run is called until the identity step has named it.
    const runName = learnerName.trim() || src.docs[0]?.suggested || learnerName;
    const learnerDescription = typeof description === 'string' ? description : '';
    description = learnerDescription;

    const projectColor = color || '#3B82F6';
    const projectIcon = icon || 'folder';
    // A NEW project has no material to "follow", so an unset language is
    // resolved here, once, and stored: explicit choice, else the language the
    // learner wrote in, else the language of their files, else the interface
    // language, else English. Resolved from the catalog, not the DB: the project
    // row does not exist yet when the first call runs. (server/projectIdentity.js)
    //
    // A course may also TEACH a language, and no field asks which: one the
    // name or goal says is being learned decides it at once
    // (learningLanguage.js) and is never what the course is explained in; one
    // the files are written in, when that is not the course's language, or one
    // the name merely mentions, is put to the identity call below to confirm,
    // so a foreign-language physics book stays a physics course.
    //
    // WHOSE language, on Automatic: the learner's. What they typed, the
    // language of their profile, the app language they chose and their
    // browser's say which that is; the files say what is studied. When those
    // name more than one language the identity call chooses among them
    // (`candidates`), and until it has, or if it cannot, the course is what
    // the fixed order always made it.
    const appLanguage = getUiLanguage();
    const browserLanguages = languagesFromAcceptHeader(req.headers['accept-language']);
    const uiLanguage = appLanguage || browserLanguages[0] || null;
    // The files' language exactly as the dialog's "Automatic" names it
    // (stagedDocuments.js filesLanguage: the same file, the same read).
    const filesLanguage = filesLanguageOf(stagedRows, uiLanguage);
    const typed = findLearningLanguage({ name: learnerName, description: learnerDescription });
    // A name the dialog filled in from a file is the file's words, not the learner's.
    const ownName = typedName(learnerName, src.docs.map(d => d.suggested));
    const languageChoice = resolveCreationLanguage({
        explicit: isSupportedLanguage(content_language) ? (content_language || '') : '',
        name: ownName,
        description: learnerDescription,
        filesLanguage,
        uiLanguage,
        appLanguage,
        browserLanguages,
        profile: getSetting('user_profile', ''),
        learning: typed.named,
    });
    const explainCandidates = languageChoice.candidates.map(c => c.lang);
    const languageSignals = { ...languageChoice.signals, nameFromFile: !!learnerName.trim() && !ownName };
    // Reassigned when the identity call chooses another candidate.
    let projectLanguage = languageChoice.code;
    let explainedIn = languageChoice.lang;
    // While the explanation language is still open, the files' language stays
    // a candidate for what is learned even when it is the fallback's.
    const learningCandidates = typed.named ? [] : [...new Set([filesLanguage, ...typed.mentioned])]
        .filter(code => code && (explainCandidates.length > 0 || code !== projectLanguage))
        .map(getLanguage)
        .filter(Boolean)
        .slice(0, 3);
    // Reassigned once the identity call has confirmed a candidate, before any
    // prompt that writes the course reads it.
    let learningLanguage = typed.named && typed.named !== projectLanguage ? typed.named : '';
    let creationLang = withLearning(explainedIn, getLanguage(learningLanguage));

    // Per-leaf resource curation is opt-out (Settings → AI & Models). Read
    // once, at the start, so flipping the setting mid-run can't desync the
    // progress estimate from the work actually being done.
    const curateResources = getSetting('creation_find_resources', 'true') !== 'false';
    // Photos for topics learned by sight are found after the outline is
    // written, in a task of their own (server/topicPhotos.js).
    const findPhotos = photosWanted();
    const run = beginRun(req, res, { name: runName, color: projectColor, curate: curateResources });
    const { send, tracker, startCall, endCall } = run;
    const signal = run.signal;

    run.go(async () => {
        let projectSummary = '';
        let thinkingText = '';

        // No model connected: the one sentence that says so, before the first
        // call (sizing, naming and the notes below each swallow a failure).
        chainFor('courses');

        // `curateResources` is read once, above, beside the tracker it sizes.
        const EST_EL_PER_CAT = 4, EST_SE_PER_EL = 4, EST_RES_PER_SE = curateResources ? 2 : 0;

        // What the course is being built from, said once at the start.
        if (hasSources(src)) {
            send({
                phase: 'sources',
                message: `Reading ${src.docs.length} file(s)`,
                messageKey: 'Reading {{count}} files',
                params: { count: src.docs.length },
                sources: sourcesSummary(src),
            });
        }

        // Judge what the learner typed: a good name or description is kept
        // verbatim and only what is not good is rewritten, and a language
        // left open (one to confirm as learned, or several the course could
        // be explained in) is settled. One short call that never fails or
        // blocks creation (server/projectIdentity.js), made at most once: a
        // short course asks it only with a language open, a course in phases
        // always, before anything is written.
        let identity = null;
        const settleIdentity = async () => {
            if (identity) return;
            identity = await decideProjectIdentity({
                name: learnerName,
                description: learnerDescription,
                lang: creationLang,
                // With a language to confirm, the files' own words as well as
                // their headings (sourceMaterial.js languageCheckBlock). Files
                // that are not the learned language are always among those.
                sources: learningCandidates.length ? languageCheckBlock(src) : briefBlock(src),
                learningCandidates,
                explainCandidates,
                signals: languageSignals,
                signal,
            });
            // A course from files whose name the model could not write takes
            // the first file's own title.
            name = identity.name || learnerName.trim() || runName;
            description = identity.description;
            if (identity.explainIn || identity.teachesLanguage) {
                if (identity.explainIn) {
                    projectLanguage = identity.explainIn;
                    explainedIn = getLanguage(projectLanguage);
                }
                // Never learned in the language it is explained in.
                const learned = identity.teachesLanguage || typed.named || '';
                learningLanguage = learned !== projectLanguage ? learned : '';
                creationLang = withLearning(explainedIn, getLanguage(learningLanguage));
            }
        };

        // Short or in phases (server/courseShape.js). A size picked in the form
        // decides it; with Auto one short call judges it from the name, the
        // goal and a summary of the material. Material longer than a short
        // course holds is never asked about, and a failed call keeps the
        // course in phases.
        send({ phase: 'sizing', message: 'Choosing the course size', messageKey: 'Choosing the course size' });
        const words = src.docs.map(d => sourceWords(d.text));
        const shape = shapeByChoice(sizeChoice, words) ?? await decideCourseShape({
            name: learnerName, goal: learnerDescription, src, words, signal,
        });
        send({ phase: 'sized', shape: shape.shape, by: shape.by, size: sizeChoice });
        if (shape.shape === 'short') {
            if (learningCandidates.length || explainCandidates.length) await settleIdentity();
            send({ phase: 'writing_topics', message: 'Writing the topics', messageKey: 'Writing the topics' });
            let made = null;
            try {
                made = await writeShortCourseNow({
                    // A name the dialog filled in from a file is not the learner's:
                    // the short course then names itself from its first source.
                    name: ownName,
                    goal: learnerDescription,
                    color: projectColor,
                    icon: projectIcon,
                    // Resolved above; one left open was settled by the identity call.
                    language: { code: projectLanguage, learning: learningLanguage, lang: creationLang },
                    rows: stagedRows,
                    signal,
                });
            } catch (err) {
                // Its files gone to another course: in phases they are gone too.
                // A final refusal (aiJobs.js fallsOver) refuses the phases too.
                if (signal?.aborted || err?.name === 'AbortError' || err?.final === true || err instanceof StagedClaimedError) throw err;
                // The short course is made only from a good answer (nothing is
                // half-written), so a failed one builds the course in phases.
                console.log(`[AI] Short course failed, building in phases: ${String(err?.message || err).slice(0, 120)}`);
                send({ phase: 'topics_written', failed: true });
                tracker.restartStages();
                send({ phase: 'sized', shape: 'phased', by: 'fallback' });
            }
            if (made) {
                run.adopt(made.projectId, made.name);
                markCreationFinished.run(made.projectId);
                send({ phase: 'topics_written', projectId: made.projectId, projectName: made.name, topics: made.topics });
                if (findPhotos) startPhotos(made.projectId);
                return run.finish({
                    phase: 'complete',
                    projectId: made.projectId,
                    shape: 'short',
                    message: 'Short course created',
                    stats: { categories: 0, elements: 0, subElements: made.topics.length, resources: 0 },
                });
            }
        }

        send({
            phase: 'thinking',
            message: 'Analyzing project scope...',
            messageKey: 'Analyzing project scope',
        });

        // Judge what the learner typed (settleIdentity, above): the notes,
        // summary and every phase read the final pair.
        await settleIdentity();

        try {
            startCall('thinking');
            // Outer scope, so the outline step can read it after this block.
            // The panel shows the notes, never a trace in another language.
            thinkingText = await readPlanningNotes(
                streamProjectThinking(name, description, signal, { lang: creationLang, sources: thinkBlock(src) }),
                chunk => send({ phase: 'thinking', thinkingChunk: chunk }),
            );
            endCall('thinking');
            send({ phase: 'thinking_done' });
        } catch (thinkingError) {
            thinkingText = thinkingError?.partial || '';
            tracker.abandon();
            console.log('[AI] Thinking phase failed:', thinkingError.message);
            // A final refusal ends the run here; any other failure only loses the notes.
            if (signal.aborted || thinkingError?.final === true) throw thinkingError;
        }

        await checkModel(send);

        // The files move into the new project's vault now, so a run that is
        // cancelled or fails from here on keeps them; their document ids are
        // what every topic's source rows point at.
        // Every staged file goes, a scan with no text layer included (PDF
        // recovery may read it later); only the ones with text shaped the run.
        // The project row and the claim are one write: files another creation
        // claimed while this one waited on the model stop the run here, and
        // leave no project behind.
        const afterClaim = [];
        const { projectId, claimedDocs } = db.transaction(() => {
            const id = db.prepare(
                'INSERT INTO projects (name, description, color, icon, position, content_language, learning_language, ai_generating, creation_finished, generated_by, size_choice) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)'
            ).run(
                name.substring(0, 500),
                (description || name).substring(0, 5000),
                projectColor,
                projectIcon,
                nextProjectPosition(),
                projectLanguage,
                learningLanguage,
                addProvenanceFields(null, [identity.nameFromAI && 'name', identity.descriptionFromAI && 'description']),
                sizeChoice,
            ).lastInsertRowid;
            return { projectId: id, claimedDocs: stagedRows.length ? claimStaged(stagedRows.map(row => row.id), id, afterClaim, { all: true }) : new Map() };
        })();
        run.adopt(projectId, name.substring(0, 500));
        for (const job of afterClaim) job();
        const documentIdOf = (n) => claimedDocs.get(src.docs[n - 1]?.stagedId) ?? null;
        // The description is the learner's (or the identity step's) and
        // stays unless there is none, in which case the summary below fills
        // it in. Every later write is compare-and-set against what THIS run
        // last wrote, so a description the learner edits while the tree is
        // generating is never overwritten.
        let writtenDescription = (description || name).substring(0, 5000);
        const writeDescriptionIfUntouched = (text) => {
            const r = db.prepare('UPDATE projects SET description = ? WHERE id = ? AND description = ?')
                .run(text, projectId, writtenDescription);
            if (r.changes > 0) writtenDescription = text;
            return r.changes > 0;
        };
        const stampProvenance = (fields) => {
            try {
                const row = db.prepare('SELECT generated_by FROM live_projects projects WHERE id = ?').get(projectId);
                const next = addProvenanceFields(row?.generated_by, fields);
                if (next) db.prepare('UPDATE projects SET generated_by = ? WHERE id = ?').run(next, projectId);
            } catch (e) { console.log('[AI] Project provenance stamp failed:', e.message); }
        };

        send({
            phase: 'init',
            message: 'Project shell created.',
            messageKey: 'Creating project…',
            projectId,
            // The name the identity step settled on: a course from files
            // may have been started with none.
            projectName: name.substring(0, 500),
        });

        send({
            phase: 'summary',
            message: 'Generating project summary...',
            messageKey: 'Generating project summary…',
        });

        try {
            const { system: sumSys, user: sumUser } = AI_PROMPTS.summarizeProjectDescription(name, description, { lang: creationLang, sources: briefBlock(src) });
            startCall('summary');
            const summaryResult = await generateResponse(sumUser, sumSys, [], { signal, temperature: 0.2, top_p: 0.8, operation: 'summary', job: 'courses', callId: 'create.summary' });
            endCall('summary');
            projectSummary = cleanSummary(summaryResult);
            db.prepare('UPDATE projects SET summary = ? WHERE id = ?')
                .run(projectSummary, projectId);
            const summaryFields = ['summary'];
            if (!description && writeDescriptionIfUntouched(buildProjectDescription(projectSummary))) {
                summaryFields.push('description');
            }
            stampProvenance(summaryFields);

            send({
                phase: 'summary',
                summary: projectSummary,
            });
        } catch (summaryError) {
            tracker.abandon();
            if (summaryError?.final === true) throw summaryError;
            console.log('[AI] Summary failed:', summaryError.message);
            projectSummary = name;
        }

        // What every stage reads and adds to. The counts are what was really
        // written, kept strictly apart from the estimate `work.total` is
        // sized from below: that exists only to size the progress bar before
        // anything is generated, and mixing the two made the final `stats`
        // report a guess.
        const ctx = {
            send, signal, startCall, endCall, tracker, isCancelled: run.isCancelled, curate: curateResources,
            pendingLinks: run.pendingLinks, savePending: run.savePending, projectId, name, description, projectSummary, lang: creationLang, src,
            recordSources: sourceRecorder(src, documentIdOf),
            // The form's Size row (courseSize.js): Medium and Full hold the plan.
            sizeChoice,
            provenance: null,
            counts: { categories: 0, elements: 0, subElements: 0, resources: 0 },
            // Parts no answer filled (creationStages.js outlineGapsError).
            gaps: [],
            work: { done: 0, total: 0 },
        };

        const categories = await planPhases(ctx, { thinkingText });
        const totalCategories = categories.length;
        ctx.counts.categories = totalCategories;
        tracker.phasesPlanned(totalCategories);

        const estElements = totalCategories * EST_EL_PER_CAT;
        const estSubElements = estElements * EST_SE_PER_EL;
        ctx.work.total =
            totalCategories * WORK.CAT +
            estElements * WORK.EL +
            estSubElements * WORK.SE +
            estSubElements * EST_RES_PER_SE * WORK.RES;

        ctx.work.done += totalCategories * WORK.CAT;

        send({
            phase: 'categories_generated',
            categories: categories.map((c, i) => ({
                index: i,
                title: c.title,
                description: c.description,
            })),
            overallProgress: Math.round((ctx.work.done / ctx.work.total) * 100),
        });

        // Every node this pipeline writes carries an AI-authored Overview
        // (`description`), so the whole tree is stamped, each level with the
        // model that answered the call that wrote it (planPhases set the
        // phases' stamp on ctx.provenance; creationStages.js insertLevel).
        await writePhases(ctx, categories);

        for (let catIdx = 0; catIdx < categories.length; catIdx++) {
            if (run.isCancelled()) throw new Error('Cancelled');
            const category = categories[catIdx];
            tracker.phaseStarted(catIdx);

            const elements = await writeSections(ctx, catIdx, category);

            const batched = await batchTopics(ctx, catIdx, category, elements);
            if (batched) {
                for (const [idx, subs] of batched) tracker.topicsPlanned(catIdx, idx, subs.length);
                sendBatchDone(ctx, category, batched.size);
            }

            for (let elIdx = 0; elIdx < elements.length; elIdx++) {
                const element = elements[elIdx];
                const subElements = await writeTopics(ctx, catIdx, elIdx, category, element, elements, batched?.get(elIdx) || []);
                const plan = { topics: subElements, queries: undefined };
                for (let seIdx = 0; seIdx < subElements.length; seIdx++) {
                    await linkTopic(ctx, { catIdx, elIdx, seIdx, category, element }, subElements[seIdx], plan);
                }
            }
        }

        // Completion

        db.prepare(
            'UPDATE projects SET ai_generating = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
        ).run(projectId);
        // Only a project with NO description of its own takes the summary's.
        if (!description) writeDescriptionIfUntouched(buildProjectDescription(projectSummary));

        // A whole curriculum just landed; map it once the writes settle.
        scheduleNodeSync();
        // …and give its search links words of their own.
        scheduleSearchWords();

        // What was written is mapped and named like any finished course;
        // a part left empty still makes this run a failure, not `complete`.
        if (ctx.gaps.length) throw outlineGapsError(ctx.gaps);
        markCreationFinished.run(projectId);
        if (findPhotos) startPhotos(projectId);

        return run.finish({
            phase: 'complete',
            projectId,
            message: 'Project created successfully!',
            stats: {
                categories: ctx.counts.categories,
                elements: ctx.counts.elements,
                subElements: ctx.counts.subElements,
                resources: ctx.counts.resources,
            },
        });
    });
});

/** A row id from a request body: a positive integer, or a string of digits. */
function requestedId(value) {
    const n = typeof value === 'number' ? value
        : typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value)
        : NaN;
    return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// How long a continuation waits for a stopped run to let go of its project.
// A stop aborts the run's model call at once; what is left is bookkeeping.
const STOP_GRACE_MS = 10_000;

/** True when `promise` settles within `ms`. */
function settledWithin(promise, ms) {
    let timer;
    return Promise.race([
        promise.then(() => true),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), ms); }),
    ]).finally(() => clearTimeout(timer));
}

/** The topics a stopped run recorded as still waiting for their link pass. */
function storedPendingLinks(projectId) {
    let stored = [];
    try { stored = JSON.parse(db.prepare('SELECT creation_pending_links AS p FROM live_projects projects WHERE id = ?').get(projectId)?.p || '[]'); } catch { /* none */ }
    return new Set(Array.isArray(stored) ? stored.map(Number).filter(Number.isInteger) : []);
}

/**
 * A project's outline as it stands, in the order a run writes it. Notes are
 * not part of it: the unfinished notice is one, and so is any lesson material.
 */
function readOutline(projectId) {
    const rows = db.prepare(`
        SELECT n.id, n.parent_id, n.title, n.description, n.generated_by,
               (SELECT COUNT(*) FROM live_resources r WHERE r.node_id = n.id) AS links
        FROM live_nodes n
        WHERE n.project_id = ? AND n.is_note = 0
        ORDER BY n.position, n.id
    `).all(projectId);
    const childrenOf = new Map();
    for (const r of rows) {
        const key = r.parent_id ?? 0;
        if (!childrenOf.has(key)) childrenOf.set(key, []);
        childrenOf.get(key).push(r);
    }
    const kids = (id) => childrenOf.get(id) || [];
    const phases = kids(0);
    const topics = phases.flatMap(p => kids(p.id).flatMap(s => kids(s.id)));
    return { kids, phases, topics };
}

/** Is anything missing: no phases, a phase without sections, a section without topics, or a topic in `pending`? */
function outlineHasWork({ kids, phases, topics }, pending) {
    return !phases.length
        || phases.some(p => !kids(p.id).length || kids(p.id).some(s => !kids(s.id).length))
        || topics.some(t => pending.has(t.id));
}

/**
 * Did a creation stop before it finished this project? Read when the course is
 * opened, which may be days after the run: a run the app was closed in the
 * middle of reached no catch, so neither the notice (unless the next start
 * wrote it) nor a run record can be relied on. `creation_finished` can: 1 is
 * no, 0 is yes while anything is missing. A course with no value (created
 * before the column) is read from what its run WROTE:
 *
 *  - a topic it recorded as still waiting for its link pass;
 *  - a phase it wrote with no sections, or a section it wrote (in a phase it
 *    wrote) with no topics. A run that finishes leaves neither: a level no
 *    answer filled fails it (`outlineGapsError`). Levels the learner made carry
 *    no `generated_by` and are theirs to leave empty, and model-written nodes
 *    under a node of the learner's are not an outline;
 *  - the stopped run's own notice, with anything at all missing.
 *
 * No model is asked; the same gaps are what POST below fills.
 */
function creationUnfinished(projectId, finished) {
    // A run since `creation_finished` came says it outright: a course it
    // completed stays finished whatever the learner deletes from it later.
    if (finished === 1) return false;
    const outline = readOutline(projectId);
    const { kids, phases, topics } = outline;
    const pending = storedPendingLinks(projectId);
    if (finished === 0) return outlineHasWork(outline, pending);
    if (topics.some(t => pending.has(t.id))) return true;
    const byModel = (n) => n.generated_by != null;
    const emptyByModel = phases.some(p => byModel(p)
        && (!kids(p.id).length || kids(p.id).some(s => byModel(s) && !kids(s.id).length)));
    if (emptyByModel) return true;
    return !!findNotice.get(projectId, NOTICE_TITLE) && outlineHasWork(outline, pending);
}

/** Whether the course page offers "Continue creating" (`running`: a run is writing it now). */
app.get('/api/ai/continue-creation/:projectId', (req, res) => {
    const projectId = requestedId(req.params.projectId);
    if (!projectId) return res.status(400).json(apiError('projectId is required'));
    const project = db.prepare('SELECT id, kind, creation_finished FROM live_projects projects WHERE id = ?').get(projectId);
    if (!project) return res.status(404).json(keyed('Project not found'));
    const running = activeGenerations.has(projectId);
    // A card project has no outline. A course written in one call is finished
    // once written (`writeCourse` writes 1, and the migrations mark older ones),
    // so `creationUnfinished` says no to it: its topics are not phases waiting
    // for sections, whatever it was made from.
    const outlined = project.kind !== 'deck';
    res.json({ canContinue: !running && outlined && creationUnfinished(projectId, project.creation_finished), running });
});

/**
 * Carry on a creation that stopped (failed or cancelled) half-way: fill only
 * what is missing, in the order a fresh run writes it, and say it on the same
 * stream so the run screen draws it.
 *
 *  - no phases at all: the phases are planned (without the planning notes,
 *    which were never stored);
 *  - a phase with no sections gets its sections;
 *  - a section with no topics gets its topics (one batched call for the
 *    phase's empty sections where it can), and each new topic its link pass;
 *  - a topic the stopped run recorded as still waiting for its link pass
 *    (`projects.creation_pending_links`) gets it. A topic without links is
 *    not enough to go on: its search may have run and found nothing, and
 *    asking again would search twice. With resource hunting off the pass
 *    searches nothing, as in a fresh run.
 *
 * Nothing that exists is rewritten. On success the notice and the record go,
 * so a second continuation finds nothing to do and writes nothing. Frame
 * indices are the nodes' positions, the coordinates the client's tree and a
 * reloaded page's rebuild both use.
 */
app.post('/api/ai/continue-creation', async (req, res) => {
    const projectId = requestedId(req.body?.projectId);
    if (!projectId) return res.status(400).json(apiError('projectId is required'));
    const project = db.prepare('SELECT id, name, description, summary, color, kind, size_choice, creation_finished FROM live_projects projects WHERE id = ?').get(projectId);
    if (!project) return res.status(404).json(keyed('Project not found'));
    if (project.kind === 'deck') return res.status(400).json(keyed('A card project has no outline to continue'));
    // A course with no phases (written in one call, one whose one call failed,
    // a list of topics the learner made) is refused unless a run in phases left
    // it unfinished, or an older one's outline says one did (the offer above):
    // it has nothing for this run to fill, and the run would plan phases
    // around its topics. A course in phases with nothing missing goes on (a
    // second press from a page opened before the run ended), and is marked
    // finished below without a model call.
    if (!isWrittenInPhases(project) && !hasPhase.get(projectId)
        && !creationUnfinished(projectId, project.creation_finished)) {
        return res.status(400).json(keyed('This course has nothing left to write'));
    }
    // A run stopped a moment ago may still be unwinding its last call: Stop
    // and then Continue is waited out, a run still going is not. While it
    // waits this request is in no registry a Stop could find, so a client
    // that gave up (pressed Stop, closed the page) ends it here.
    const prior = activeGenerations.get(projectId);
    if (prior) {
        if (!prior.stopping) return res.status(409).json(keyed('This course is already being created'));
        let gone = false;
        res.on('close', () => { gone = true; });
        const settled = await settledWithin(prior.settled, STOP_GRACE_MS);
        if (gone) return;
        if (!settled) return res.status(409).json(keyed('The stopped run is still stopping; try again in a moment'));
    }
    if (activeGenerations.has(projectId)) return res.status(409).json(keyed('This course is already being created'));

    const curate = getSetting('creation_find_resources', 'true') !== 'false';
    // The stopped run's record is this run's from the start, so one that
    // fails before it reads the outline (no model, a cancel while it waits
    // for a slot) leaves the record as it found it; and a project with
    // nothing missing is not marked unfinished by it.
    const stored = storedPendingLinks(projectId);
    const run = beginRun(req, res, { name: project.name, color: project.color, curate, projectId });
    for (const id of stored) run.pendingLinks.add(id);
    run.leavesNotice = outlineHasWork(readOutline(projectId), stored);
    const { send, tracker } = run;

    run.go(async () => {
        // Read again once the slot is ours: the learner may have edited the
        // outline while the run waited. A deleted topic leaves the record.
        const outline = readOutline(projectId);
        const { kids, topics } = outline;
        const topicIds = new Set(topics.map(t => t.id));
        for (const id of run.pendingLinks) if (!topicIds.has(id)) run.pendingLinks.delete(id);
        const needsLinks = (t) => run.pendingLinks.has(t.id);
        const hasWork = outlineHasWork(outline, run.pendingLinks);
        run.leavesNotice = hasWork;

        const resuming = () => send({
            phase: 'resuming',
            message: 'Picking up where it stopped',
            messageKey: 'Picking up where it stopped',
            projectId,
            projectName: project.name,
        });

        // Nothing missing: no model is asked and the project is not touched,
        // beyond the notice of a run that, it turns out, had nothing left.
        if (!hasWork) {
            resuming();
            if (stored.size) db.prepare('UPDATE projects SET creation_pending_links = NULL WHERE id = ?').run(projectId);
            removeUnfinishedNotice(projectId);
            markCreationFinished.run(projectId);
            return run.finish({ phase: 'complete', projectId, message: 'Nothing left to create', stats: { categories: 0, elements: 0, subElements: 0, resources: 0 } });
        }

        await checkModel(send);

        // The files read again only for a run that has something to write,
        // and only the ones the outline was built from.
        const { src, documentIdOf, sectionsOf } = projectSources(projectId, { beforeOutline: !outline.phases.length });
        const ctx = {
            send, signal: run.signal, startCall: run.startCall, endCall: run.endCall, tracker,
            isCancelled: run.isCancelled, curate, pendingLinks: run.pendingLinks, savePending: run.savePending,
            projectId, name: project.name, description: project.description || '',
            projectSummary: project.summary || project.name, lang: getProjectLanguage(projectId), src,
            // The Size row the course was made with (NULL = Auto).
            sizeChoice: readSizeChoice(project.size_choice),
            recordSources: sourceRecorder(src, documentIdOf),
            // The links of topics whose phases already exist; a stage that
            // writes nodes stamps them with the model that wrote them.
            provenance: aiProvenance({ job: 'courses' }),
            counts: { categories: 0, elements: 0, subElements: 0, resources: 0 },
            // Parts no answer filled (creationStages.js outlineGapsError).
            gaps: [],
            work: { done: 0, total: 1 },
        };
        const asItem = (r) => ({ id: r.id, title: r.title, description: r.description || '', sections: sectionsOf(r.id) });
        const asTopic = (r) => ({ id: r.id, title: r.title, description: r.description || '', links: r.links });
        let phases = outline.phases.map(asItem);

        resuming();
        setGeneratingFlag(projectId, true);
        db.prepare('UPDATE projects SET creation_finished = 0 WHERE id = ?').run(projectId);
        // Topics an earlier run wrote are taught while this one writes the rest.
        // With none yet, the first section this run fills asks (`writeTopics`).
        if (topics.length) firstLessons(ctx);

        // The work the bar is sized from: what exists counts as done, what is
        // missing as a fresh run would estimate it.
        const EST_EL = 4, EST_SE = 4, EST_RES = curate ? 2 : 0;
        const perSection = EST_SE * (WORK.SE + EST_RES * WORK.RES);
        let total = 0, done = 0;
        if (!phases.length) total += 6 * (WORK.CAT + EST_EL * (WORK.EL + perSection));
        for (const p of phases) {
            total += WORK.CAT; done += WORK.CAT;
            const sections = kids(p.id);
            if (!sections.length) { total += EST_EL * (WORK.EL + perSection); continue; }
            for (const s of sections) {
                total += WORK.EL; done += WORK.EL;
                const ts = kids(s.id);
                if (!ts.length) { total += perSection; continue; }
                total += ts.length * WORK.SE; done += ts.length * WORK.SE;
                total += ts.filter(needsLinks).length * EST_RES * WORK.RES;
            }
        }
        ctx.work = { done, total: Math.max(1, total) };

        if (!phases.length) {
            phases = await planPhases(ctx);
            ctx.work.done += phases.length * WORK.CAT;
            send({
                phase: 'categories_generated',
                categories: phases.map((c, i) => ({ index: i, title: c.title, description: c.description })),
                overallProgress: Math.round((ctx.work.done / ctx.work.total) * 100),
            });
            await writePhases(ctx, phases);
        }
        ctx.counts.categories = phases.length;
        // The size the plan judged, read back from the phases it produced
        // when they were written by an earlier run, and what already exists:
        // the phases still to be written are shown the sections before them
        // and must not repeat any section or topic the course has.
        // The learner's Size row holds as it did for the first run (Medium
        // stays medium, Long never drops to small).
        ctx.size ??= sizeFromChoice(ctx.sizeChoice, sizeForPhaseCount(phases.length));
        ctx.plan ??= phases.map(p => ({ title: p.title }));
        phases.forEach((p, ci) => rememberWritten(ctx, ci, p, kids(p.id), s => kids(s.id)));

        // The run's ETA, told the shape that already exists: sections and
        // topics written count as planned, and a topic that needs no link
        // pass as done.
        tracker.phasesPlanned(phases.length);
        phases.forEach((p, ci) => {
            const sections = kids(p.id);
            if (!sections.length) return;
            tracker.sectionsPlanned(ci, sections.length);
            if (sections.every(s => kids(s.id).length)) tracker.batchTried(ci);
            sections.forEach((s, ei) => {
                const ts = kids(s.id);
                if (!ts.length) return;
                tracker.topicsPlanned(ci, ei, ts.length);
                for (const t of ts) if (!needsLinks(t)) tracker.topicDone(ci, ei);
            });
        });

        for (let catIdx = 0; catIdx < phases.length; catIdx++) {
            if (run.isCancelled()) throw new Error('Cancelled');
            const category = phases[catIdx];
            const existing = kids(category.id);
            tracker.phaseStarted(catIdx);

            const sections = existing.length ? existing.map(asItem) : await writeSections(ctx, catIdx, category);
            const topicsOf = sections.map(s => (existing.length ? kids(s.id).map(asTopic) : []));
            const empty = sections.filter((_, i) => !topicsOf[i].length);

            const batched = empty.length ? await batchTopics(ctx, catIdx, category, empty) : null;
            const batchFor = new Map();
            if (batched) {
                for (const [k, subs] of batched) {
                    const elIdx = sections.indexOf(empty[k]);
                    batchFor.set(elIdx, subs);
                    tracker.topicsPlanned(catIdx, elIdx, subs.length);
                }
                sendBatchDone(ctx, category, batched.size);
            }

            for (let elIdx = 0; elIdx < sections.length; elIdx++) {
                const element = sections[elIdx];
                const at = { catIdx, elIdx, category, element };
                if (!topicsOf[elIdx].length) {
                    const written = await writeTopics(ctx, catIdx, elIdx, category, element, sections, batchFor.get(elIdx) || []);
                    const plan = { topics: written, queries: undefined };
                    for (let seIdx = 0; seIdx < written.length; seIdx++) {
                        await linkTopic(ctx, { ...at, seIdx }, written[seIdx], plan);
                    }
                    continue;
                }
                const have = topicsOf[elIdx];
                const plan = { topics: have, queries: undefined };
                for (let seIdx = 0; seIdx < have.length; seIdx++) {
                    if (needsLinks(have[seIdx])) await linkTopic(ctx, { ...at, seIdx }, have[seIdx], plan);
                }
            }
        }

        setGeneratingFlag(projectId, false);
        scheduleNodeSync();
        // A project that stopped before its topics had none to name words from.
        scheduleSearchWords();
        // A part no answer filled fails this run as it fails a fresh one: the
        // notice stays, and the next Continue asks for that part again.
        if (ctx.gaps.length) throw outlineGapsError(ctx.gaps);
        db.prepare('UPDATE projects SET creation_pending_links = NULL WHERE id = ?').run(projectId);
        removeUnfinishedNotice(projectId);
        markCreationFinished.run(projectId);
        // Topics written by this run get theirs; ones that have photos keep them.
        if (photosWanted()) startPhotos(projectId);

        return run.finish({
            phase: 'complete',
            projectId,
            message: 'Project created successfully!',
            stats: { ...ctx.counts },
        });
    });
});

// Cancel an in-flight AI project creation. With a projectId, stops that one
// run; without one, stops every active run (covers the pre-init window where
// the client doesn't yet know the projectId). Cancellation aborts the Ollama
// request and breaks the generation loop; partial content is preserved and
// ai_generating is cleared by the generation's own error/cleanup path.
app.post('/api/ai/cancel-creation', (req, res) => {
    const { projectId, runId } = req.body || {};

    // By the run's own id — the only handle that exists before the project row
    // does, and the only one that tells two runs apart while both are unnamed.
    if (typeof runId === 'string' && runId) {
        const gen = [...activeGenerations.values()].find(h => h.runId === runId);
        if (gen) {
            gen.cancel();
            return res.json({ success: true, runId, projectId: gen.projectId ?? null, message: 'Cancellation requested' });
        }
        return res.json({ success: false, runId, projectId: null, message: 'No active generation found for that run' });
    }

    if (projectId !== undefined && projectId !== null) {
        const gen = activeGenerations.get(Number(projectId));
        if (gen) {
            gen.cancel();
            return res.json({ success: true, projectId: Number(projectId), message: 'Cancellation requested' });
        }
        return res.json({ success: false, projectId: Number(projectId), message: 'No active generation found for that project' });
    }

    if (activeGenerations.size === 0) {
        return res.json({ success: false, projectId: null, message: 'No active generation to cancel' });
    }
    for (const gen of activeGenerations.values()) gen.cancel();
    res.json({ success: true, projectId: null, message: 'All active generations cancelled' });
});

// Live snapshot of every in-flight AI project creation. A page reload
// reattaches from here — the run's real phase, its progress, the model and the
// thinking so far — instead of a static "will update on completion" notice.
// The per-node link counts come from the DB
// (one aggregate query per run), so the rebuilt tree paints the same resource
// dots the live stream did.
app.get('/api/ai/creation-status', (req, res) => {
    const resourceCountsStmt = db.prepare(`
        SELECT r.node_id, COUNT(*) AS c
        FROM live_resources r JOIN live_nodes n ON n.id = r.node_id
        WHERE n.project_id = ?
        GROUP BY r.node_id
    `);
    const generations = [];
    const now = Date.now();
    for (const handle of [...activeGenerations.values(), ...recentGenerations.values()]) {
        if (!handle.status) continue;
        let resourceCounts = {};
        let resourceTotal = 0;
        if (handle.projectId) {
            try {
                const rows = resourceCountsStmt.all(handle.projectId);
                resourceCounts = Object.fromEntries(rows.map(row => [row.node_id, row.c]));
                resourceTotal = rows.reduce((sum, row) => sum + row.c, 0);
            } catch (err) {
                console.error('[AI Creation] resource counts failed:', err.message);
            }
        }
        generations.push({
            projectId: handle.projectId,
            name: handle.name,
            startedAt: handle.startedAt,
            resourceCounts,
            resourceTotal,
            ...handle.status,
            runId: handle.runId,
            taskId: handle.taskId ?? null,
            // 'running' until it settles; then how it ended, for a few minutes.
            outcome: handle.outcome || 'running',
            finishedAt: handle.finishedAt || null,
            // Recomputed NOW rather than at the last frame, so a reattached
            // page counts down from the present.
            track: handle.outcome ? handle.status.track : handle.tracker.snapshot(now),
        });
    }
    res.json({ generations });
});

export const routes = app.takeRoutes();
