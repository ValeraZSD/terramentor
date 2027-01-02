// Background AI task registry and queue.
//
// Every long-running AI generation runs as a task decoupled from the HTTP request
// that started it: the SSE response only subscribes to the task's event stream.
// Closing the tab detaches the subscriber, not the generation; reattaching (GET
// /api/tasks/:id/stream, or re-POSTing a deduped endpoint) replays the accumulated
// output, then continues live. Cancellation is always explicit (POST
// /api/tasks/:id/cancel), never a side effect of a dropped connection.
//
// Tasks run FIFO, at most `concurrencyLimit()` at once (default one, injected by
// server/app.js via setConcurrencyProvider). Queued tasks report their position.
// Project creation is an external task (registerExternal): it runs outside the queue
// but is listed with progress and cancel.
//
// The queue is in memory and nothing resumes after a restart. Tasks a person started
// are also kept on disk (store injected by server/app.js, server/taskStore.js); ones
// the last process left running or queued are listed at start as stopped until
// dismissed (setTaskStore).

import { AsyncResource } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { k, keyOf, keyed, redactPaths } from './clientError.js';
import { REJECTIONS } from './failureFacts.js';

/**
 * How many tasks may run at once, asked on every pump. Injected because this
 * module is dependency-free (see describeFailure): server/app.js supplies a
 * function reading the live provider settings, so a provider switch takes effect
 * on the next task without a restart.
 */
let concurrencyLimit = () => 1;

function setConcurrencyProvider(fn) {
    // Throw rather than ignore: a silent default of one turns a wiring typo
    // into a hosted provider that runs tasks one at a time, which looks like
    // slowness.
    if (typeof fn !== 'function') throw new TypeError('setConcurrencyProvider expects a function');
    concurrencyLimit = fn;
    pump();
}

/**
 * Sink for a task finishing, failing, being cancelled or coming back unusable,
 * injected by server/app.js because this module is dependency-free (see
 * describeFailure). Absent, nothing is recorded.
 */
let taskObserver = null;

function setTaskObserver(fn) {
    taskObserver = typeof fn === 'function' ? fn : null;
}

/**
 * What each task's run is wrapped in, injected by server/app.js: it gives every
 * task its own record of which model answered it (ai.js `withAnswerScope`).
 * Absent, a run is just called.
 */
let runScope = (fn) => fn();

function setRunScope(fn) {
    runScope = typeof fn === 'function' ? fn : (f) => f();
}

/**
 * Where tasks a person started are kept while they run, injected
 * (server/taskStore.js); absent, nothing is kept. A store that throws costs the
 * task its disk record, never the task.
 */
let taskStore = null;
/**
 * Settled tasks whose record the store failed to delete. Left on disk, each
 * would come back after a restart as a task the app stopped under, so every
 * later write to the store tries them again first.
 */
const undropped = new Set();

/** False when the store threw; true when it wrote, or nothing is kept. */
function keeping(task, fn) {
    if (!taskStore || !task.kept) return true;
    for (const id of undropped) {
        try { taskStore.drop(id); undropped.delete(id); } catch { break; }
    }
    try { fn(taskStore); return true; } catch (e) {
        console.error(`[Tasks] Could not keep a ${task.kind} task on disk (non-fatal): ${e.message}`);
        return false;
    }
}

/**
 * Only work a person started is kept: the app's own jobs start again by
 * themselves, and a list of them stopped would be noise.
 */
const worthKeeping = (task) => !!task.origin && task.origin.surface !== 'app' && !HOUSEKEEPING_KINDS.has(task.kind);

/** The dock line of a task the app stopped under. */
const INTERRUPTED_LINE = k('The app stopped before this finished.');

/**
 * Plug in the store and list the tasks the last process left running or queued
 * (taskStore.interrupted) as stopped records: status `error`, `interrupted` on
 * the failure, no clearing timer. A dismiss forgets one here and on disk.
 */
function setTaskStore(store) {
    taskStore = store && typeof store === 'object' ? store : null;
    if (!taskStore) return;
    let rows = [];
    try {
        taskStore.open?.();
        rows = taskStore.interrupted() || [];
    } catch (e) {
        console.error('[Tasks] Could not list the tasks the last run left (non-fatal):', e.message);
    }
    for (const row of rows) {
        if (tasksById.has(row.id)) continue;
        const task = {
            id: row.id,
            kind: row.kind, label: row.label, labelKey: row.labelKey ?? null, labelParams: row.labelParams ?? null,
            projectId: row.projectId ?? null, nodeId: row.nodeId ?? null,
            projectName: row.projectName ?? null, projectColor: row.projectColor ?? null,
            origin: normalizeOrigin(row.origin),
            publicMeta: row.meta ?? null,
            dedupeKey: null,
            status: 'error',
            createdAt: row.createdAt,
            startedAt: row.startedAt ?? null,
            finishedAt: row.interruptedAt ?? new Date().toISOString(),
            progress: { thinking: 0, content: 0, percent: null, phase: null, message: null, etaMs: null },
            content: '',
            thinkingText: '',
            terminalEvent: null,
            errorMessage: INTERRUPTED_LINE,
            failure: null,
            subscribers: new Set(),
            abort: new AbortController(),
            run: null,
            external: true,
            cancelHook: null,
            kept: true,
        };
        task.failure = {
            ...describeFailure({ name: 'Interrupted', message: INTERRUPTED_LINE, messageKey: INTERRUPTED_LINE, interrupted: true }, task),
            // When the app noticed, and no running time: the clock between
            // the start and now includes however long the app was closed.
            at: task.finishedAt,
            elapsedMs: null,
        };
        task.terminalEvent = errorFrame(task);
        tasksById.set(task.id, task);
        // Said once, by the start that found it, not by every later one.
        if (row.fresh) observe(task, 'interrupted', { ms: null });
    }
    if (rows.length) scheduleNotify();
}

function observe(task, phase, extra = {}) {
    if (!taskObserver) return;
    try {
        taskObserver({
            phase,
            kind: task.kind,
            id: task.id,
            projectId: task.projectId ?? null,
            startedAt: task.startedAt || null,
            // The closed-vocabulary half of the origin only: a surface and a
            // job name say where work came from without naming anything.
            origin: task.origin ? (task.origin.job || task.origin.surface) : null,
            ...extra,
        });
    } catch { /* an observer must never affect the queue */ }
}

/**
 * WHERE a task came from: the surface a person was on, or for work the app starts itself, which of
 * its own jobs. Recorded at creation, because guessing from kind and ids fails (a widget built for
 * an assistant answer carries neither).
 *
 * METADATA ONLY: a closed vocabulary and integer ids; the client resolves ids to titles. A value
 * the client sent cannot smuggle text in: anything outside the vocabulary is dropped.
 *
 *   surface where a person was (assistant drawer, feed, a topic's page, a project's dashboard, the
 *   projects page, Settings), or `app` for a job nobody pressed a button for.
 *   detail   which part of that surface.
 *   job      for `app`: which of the app's own jobs.
 */
const ORIGIN_SURFACES = new Set([
    'assistant', 'feed', 'topic', 'project', 'projects', 'settings', 'atlas', 'app',
]);
const ORIGIN_DETAILS = new Set([
    // a topic's own page
    'overview', 'material', 'notes', 'quiz', 'mastery_check', 'flashcards', 'answer_help',
    // the feed's cards
    'lesson', 'question', 'recall', 'practice', 'paper',
    // practice instruments a model builds for a topic
    'instruments',
    // a project's dashboard
    'bulk', 'placement',
    // Settings sections (the tab hashes in Settings.tsx)
    'ai', 'learning', 'data', 'general',
]);
const ORIGIN_JOBS = new Set([
    'feed',            // feedGen preparing lessons, questions, widgets, checks
    'index_document',  // a document added to a vault, being indexed
    'index_topics',    // topic vectors for search and the atlas
    'name_regions',    // the atlas naming its regions
    'describe_media',  // pictures from an import being described
    'recover_pdf',     // a PDF's text being recovered
    'search_words',    // each course's words for its search links
    'find_photos',     // photos for topics learned by sight (topicPhotos.js)
]);

const positiveId = (v) => {
    const n = typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v;
    return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/**
 * The origin as it may be stored, or null. Never throws: an origin is an
 * enrichment, and a malformed one must not stop the task it describes.
 */
function normalizeOrigin(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const surface = typeof raw.surface === 'string' ? raw.surface : '';
    if (!ORIGIN_SURFACES.has(surface)) return null;
    const out = { surface };
    if (typeof raw.detail === 'string' && ORIGIN_DETAILS.has(raw.detail)) out.detail = raw.detail;
    if (surface === 'app' && typeof raw.job === 'string' && ORIGIN_JOBS.has(raw.job)) out.job = raw.job;
    for (const key of ['projectId', 'nodeId', 'messageId']) {
        const id = positiveId(raw[key]);
        if (id != null) out[key] = id;
    }
    return out;
}

function currentLimit() {
    let n = 1;
    try { n = Number(concurrencyLimit()); } catch { n = 1; }
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}
// Finished tasks linger so the dock can show "done"/"failed" before the entry
// disappears; the client can also dismiss them immediately.
const FINISHED_TTL_MS = 3 * 60 * 1000;
// Background housekeeping (document indexing) registers one task per file; a
// short linger keeps the dock from piling up "done" chips.
const HOUSEKEEPING_TTL_MS = 5 * 1000;
const HOUSEKEEPING_KINDS = new Set(['embed', 'recover']);
// Caps on the replay accumulators — a runaway generation must not eat the heap.
const CONTENT_CAP = 2_000_000;
const THINKING_CAP = 200_000;

const tasksById = new Map();  // id -> task
const queue = [];             // ids of queued (not yet running) tasks
let runningCount = 0;
const listListeners = new Set();
let notifyTimer = null;

function isActive(task) {
    return task.status === 'queued' || task.status === 'running';
}

/**
 * Caps on a failure record, which is held in memory for the dock's lifetime: an
 * unbounded response or stack would pin megabytes. describeFailure copies what
 * `tagAIError` (ai.js) attached rather than re-deriving it.
 */
const CAP = { message: 500, stack: 4000, body: 2000, causes: 5 };

/** `{ final, messageKey, params }` of a final refusal (and `noModel` when it
 *  is "no model connected", ai.js noModelError, or `modelPermission` when the
 *  learner's yes is missing, modelPermission.js); nothing for any other error. */
export function finalSentence(err) {
    if (err?.final !== true) return {};
    // As a route sends it (clientError.js ownWords): a key that quotes a path
    // is no key, and a path in a value is replaced.
    const key = typeof err.messageKey === 'string' && err.messageKey && redactPaths(err.messageKey) === err.messageKey ? err.messageKey : null;
    if (!key) return { final: true };
    return {
        final: true,
        ...(err.noModel === true ? { noModel: true } : {}),
        ...(err.modelPermission === true ? { modelPermission: true } : {}),
        messageKey: key,
        ...(err.params && typeof err.params === 'object'
            ? { params: Object.fromEntries(Object.entries(err.params).map(([name, v]) => [name, typeof v === 'string' ? redactPaths(v) : v])) }
            : {}),
    };
}

/** A context manifest as the record keeps it: names, numbers and flags only. */
function manifestOf(manifest) {
    if (!Array.isArray(manifest) || !manifest.length) return null;
    return manifest.slice(0, 40).map(p => ({
        name: String(p?.name ?? '').replace(/[^a-z]/gi, '').slice(0, 32),
        chars: Number.isFinite(p?.chars) ? p.chars : null,
        sent: Number.isFinite(p?.sent) ? p.sent : null,
        cut: p?.cut === true,
    }));
}

function describeFailure(err, task) {
    const e = err || {};
    const causes = [];
    let cur = e.cause;
    while (cur && causes.length < CAP.causes) {
        causes.push(String(cur.message || cur).slice(0, 200));
        cur = cur.cause;
    }
    const started = task.startedAt ? Date.parse(task.startedAt) : null;
    return {
        // The sentence a person reads and its key (the record is shown later,
        // in any language). A sentence cut to the cap keeps no key. A final
        // refusal's message has paths removed, as in finalSentence.
        message: (e.final === true ? redactPaths(String(e.message || 'Generation failed')) : String(e.message || 'Generation failed')).slice(0, CAP.message),
        ...(String(e.message || '').length <= CAP.message ? keyOf(e) : {}),
        name: e.name || 'Error',
        at: new Date().toISOString(),

        kind: task.kind,
        label: task.label,
        labelKey: task.labelKey ?? null,
        labelParams: task.labelParams ?? null,
        projectId: task.projectId,
        nodeId: task.nodeId,
        // Where it was started from. Ids and a closed vocabulary only (see
        // normalizeOrigin).
        origin: task.origin ?? null,
        phase: task.progress.phase,
        lastMessage: task.progress.message,
        produced: {
            thinkingChars: task.progress.thinking,
            contentChars: task.progress.content,
            percent: task.progress.percent,
        },
        queuedAt: task.createdAt,
        startedAt: task.startedAt,
        elapsedMs: started ? Date.now() - started : null,

        provider: e.provider ?? null,
        model: e.model ?? null,
        endpoint: e.endpoint ?? null,
        httpStatus: e.httpStatus ?? null,
        code: e.code ?? null,
        // How many times the request was sent: a 429 after several attempts is a
        // spent quota; on one attempt the retry never ran.
        attempts: e.attempts ?? null,
        // The model was stopped for looping in its reasoning (streamResponse in
        // ai.js).
        looped: e.looped === true ? true : null,
        // The stream went quiet for the idle limit and was ended (STREAM_IDLE
        // in ai.js); `idleMs` is the limit waited out.
        stalled: e.stalled === true ? true : null,
        idleMs: e.stalled === true && Number.isFinite(e.idleMs) ? e.idleMs : null,
        // The app stopped (closed, restarted, updated) while the task ran
        // (interruptedRecord below).
        interrupted: e.interrupted === true ? true : null,
        // The app turned the model's answer down (failureFacts.js REJECTIONS):
        // a word from a fixed list.
        rejection: REJECTIONS.has(e.rejection) ? e.rejection : null,
        // The endpoint answered with an empty reply (emptyReplyError in ai.js);
        // the two numbers show what it spent.
        emptyReply: e.emptyReply === true ? true : null,
        reasoningTokens: e.reasoningTokens ?? null,
        finishReason: e.finishReason || null,
        // What the failed call's topic context held (ai.js `withManifest`):
        // piece names and sizes and whether each was cut, never its text.
        context: manifestOf(e.contextManifest),
        // A refusal that says it is final (aiJobs.js fallsOver) carries its own
        // keyed sentence.
        ...finalSentence(e),

        responseBody: e.responseBody ? String(e.responseBody).slice(0, CAP.body) : null,
        rawResponse: e.rawResponse ? String(e.rawResponse).slice(0, CAP.body) : null,
        causes,
        stack: e.stack ? String(e.stack).slice(0, CAP.stack) : null,
    };
}

/**
 * The dock line's key, `{ errorKey, errorParams }`: the record's, when the line
 * is the record's sentence. A summary already has `params` (the label's), so
 * the line's own names say whose they are.
 */
function lineKey(task) {
    if (task.errorLineKey) return task.errorLineKey;
    const f = task.failure;
    return f?.messageKey && f.message === task.errorMessage
        ? { errorKey: f.messageKey, errorParams: f.params ?? null }
        : { errorKey: null, errorParams: null };
}

/** The terminal error frame: the line with its key, as a body `serverText` reads. */
function errorFrame(task, extra = {}) {
    const { errorKey, errorParams } = lineKey(task);
    return {
        error: task.errorMessage,
        ...(errorKey ? { messageKey: errorKey, ...(errorParams ? { params: errorParams } : {}) } : {}),
        failure: task.failure,
        ...extra,
    };
}

function summarize(task, queuePos = null) {
    return {
        id: task.id,
        kind: task.kind,
        label: task.label,
        labelKey: task.labelKey ?? null,
        labelParams: task.labelParams ?? null,
        projectId: task.projectId,
        nodeId: task.nodeId,
        projectName: task.projectName,
        projectColor: task.projectColor,
        status: task.status,
        createdAt: task.createdAt,
        startedAt: task.startedAt,
        finishedAt: task.finishedAt,
        progress: { ...task.progress },
        queuePosition: task.status === 'queued' ? queuePos : null,
        error: task.status === 'error' ? (task.errorMessage || 'Failed') : null,
        ...(task.status === 'error' ? lineKey(task) : { errorKey: null, errorParams: null }),
        failure: task.failure ?? null,
        origin: task.origin ?? null,
        meta: task.publicMeta,
        // Which visual build this is (widget:<hash> / visual:<hash>), so a
        // block on another device can tell its own build started, finished or
        // failed. Repairs and every other task keep their dedupe key private.
        // An external job names the build it is drawing itself (`building`).
        buildKey: task.buildKey ?? (/^(widget|visual):/.test(task.dedupeKey || '') ? task.dedupeKey : null),
    };
}

function listTasks() {
    const queuePos = new Map();
    for (let i = 0; i < queue.length; i++) queuePos.set(queue[i], i + 1);
    return [...tasksById.values()]
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
        .map((t) => summarize(t, queuePos.get(t.id) ?? null));
}

/**
 * Is the learner waiting on the model? Background producers (feed generator,
 * bulk generation) must get out of the way when a person waits; `ownKinds` are
 * the kinds that count as themselves.
 *
 * Never throws: a false `false` costs at most one queued reply arriving late.
 */
function interactiveActive(ownKinds = []) {
    const own = new Set(ownKinds);
    try {
        return [...tasksById.values()].some(t =>
            (t.status === 'running' || t.status === 'queued') && !own.has(t.kind));
    } catch {
        return false;
    }
}

// Progress events arrive per token; pushing a full-list snapshot to every
// dock subscriber at that rate would be wasteful. Coalesce to ~4/s.
function scheduleNotify() {
    if (notifyTimer || listListeners.size === 0) return;
    notifyTimer = setTimeout(() => {
        notifyTimer = null;
        const list = listTasks();
        for (const fn of listListeners) {
            try { fn(list); } catch { /* subscriber gone */ }
        }
    }, 250);
}

function onListChange(fn) {
    listListeners.add(fn);
    return () => listListeners.delete(fn);
}

// Fold a stream event into the task's replay accumulators and progress
// counters. The vocabulary is the SSE endpoints', so frames are identical live
// or replayed.
function absorb(task, evt) {
    if (typeof evt.thinking === 'number') task.progress.thinking = evt.thinking;
    if (typeof evt.progress === 'number') task.progress.content = evt.progress;
    if (typeof evt.percent === 'number') task.progress.percent = Math.max(0, Math.min(100, evt.percent));
    // The job's own time-left estimate, for jobs that can know (bulk generation
    // times its own calls). Others leave it null and the dock derives one from
    // percent and elapsed. Milliseconds; an explicit null withdraws an earlier
    // estimate.
    if (typeof evt.etaMs === 'number') task.progress.etaMs = Math.max(0, Math.round(evt.etaMs));
    else if (evt.etaMs === null) task.progress.etaMs = null;
    if (typeof evt.phase === 'string') {
        task.progress.phase = evt.phase;
        // How far the checking phase is, so a screen that rejoins it does not
        // start again at nothing.
        const { verified = 0, verifyTotal, written, replacing } = evt;
        task.phaseDetail = typeof verifyTotal === 'number' ? { verified, verifyTotal, written, replacing } : null;
    }
    // A step is English with its key and values beside it, so the dock can say
    // it in the interface language; a step without a key clears the last one's.
    if (typeof evt.message === 'string') {
        task.progress.message = evt.message;
        task.progress.messageKey = typeof evt.messageKey === 'string' ? evt.messageKey : null;
        task.progress.params = task.progress.messageKey && evt.params ? evt.params : null;
    }
    if (typeof evt.chunk === 'string' && evt.chunk) {
        if (task.content.length < CONTENT_CAP) task.content += evt.chunk;
        task.progress.content = task.content.length;
    }
    if (typeof evt.thinkingChunk === 'string' && evt.thinkingChunk) {
        if (task.thinkingText.length < THINKING_CAP) task.thinkingText += evt.thinkingChunk;
    }
    // A chat turn's lookups arrive as the whole list each time, so the latest
    // frame is the state. Kept for replay, so a device attaching later sees the
    // searches.
    if (Array.isArray(evt.actions)) task.actions = evt.actions;
}

function emit(task, evt) {
    absorb(task, evt);
    for (const fn of task.subscribers) {
        try { fn(evt); } catch { /* subscriber gone */ }
    }
    scheduleNotify();
}

function scheduleCleanup(task) {
    // A course that failed was announced nowhere but here (creationRuns.ts
    // `settle`), so while the app runs its row stays until it is
    // dismissed, or its course is continued or deleted.
    if (task.kind === 'create_project' && task.status === 'error') return;
    const ttl = HOUSEKEEPING_KINDS.has(task.kind) ? HOUSEKEEPING_TTL_MS : FINISHED_TTL_MS;
    task.cleanupTimer = setTimeout(() => {
        tasksById.delete(task.id);
        scheduleNotify();
    }, ttl);
    // Never keep the process alive just to forget a finished task.
    task.cleanupTimer.unref?.();
}

function settle(task, status, terminalEvent) {
    if (!isActive(task)) return; // already settled (e.g. cancel raced completion)
    const startedMs = task.startedAt ? Date.parse(task.startedAt) : null;
    task.status = status;
    task.finishedAt = new Date().toISOString();
    observe(task, status, {
        ms: startedMs ? Date.now() - startedMs : null,
        error: status === 'error' ? (terminalEvent?.error || null) : null,
    });
    if (status === 'done') task.progress.percent = 100;
    // A settled task has no time left.
    task.progress.etaMs = null;
    task.terminalEvent = terminalEvent;
    // Settled in this process: nothing for the next start to report.
    if (!keeping(task, s => s.drop(task.id))) undropped.add(task.id);
    emit(task, terminalEvent);
    task.subscribers.clear();
    scheduleCleanup(task);
    scheduleNotify();
}

const LIMIT_RECHECK_MS = 1000;
let limitTimer = null;

function pump() {
    while (runningCount < currentLimit() && queue.length > 0) {
        const task = tasksById.get(queue.shift());
        if (!task || task.status !== 'queued') continue;
        runningCount += 1;
        task.status = 'running';
        task.startedAt = new Date().toISOString();
        keeping(task, s => s.started(task.id, task.startedAt));
        emit(task, { status: 'running' });

        Promise.resolve()
            .then(() => task.run({
                emit: (evt) => emit(task, evt),
                signal: task.abort.signal,
            }))
            .then((result) => {
                if (result && result.cancelled) {
                    // The run() observed the abort and did its partial-save
                    // housekeeping — whatever it returned rides on the terminal
                    // frame (e.g. the saved partial message's id).
                    settle(task, 'cancelled', { cancelled: true, ...result });
                } else {
                    settle(task, 'done', { done: true, ...(result || {}) });
                }
            })
            .catch((err) => {
                if (task.abort.signal.aborted) {
                    settle(task, 'cancelled', { cancelled: true });
                } else {
                    task.errorMessage = err?.final === true ? redactPaths(err.message || 'Generation failed') : (err?.message || 'Generation failed');
                    task.failure = describeFailure(err, task);
                    settle(task, 'error', errorFrame(task, { rawResponse: err?.rawResponse ?? null }));
                }
            })
            .finally(() => {
                runningCount -= 1;
                pump();
            });
    }
    // The limit is read only when something here changes, and a provider switch
    // in Settings is not such a change. A short timer, only while a task waits,
    // rereads it so queued work starts once the limit rises.
    if (queue.length > 0 && !limitTimer) {
        limitTimer = setTimeout(() => { limitTimer = null; pump(); }, LIMIT_RECHECK_MS);
        limitTimer.unref?.();
    }
}

/**
 * Enqueue a background AI task.
 * `run({emit, signal})` resolves with the payload for the terminal `done`
 * frame, resolves with `{cancelled:true, ...}` after observing an abort, or
 * rejects (err.rawResponse rides on the error frame).
 * `dedupeKey`: an active task with the same key is returned with `existing:
 * true` instead of a duplicate.
 * `origin`: see normalizeOrigin. A deduped request does not rewrite the running
 * task's origin.
 * `labelKey` + `labelParams`: the i18next key the dock renders the label
 * through, when the label is the app's sentence; `label` stays English for
 * logs.
 * `onQueuedCancel`: called when cancelled before `run` started.
 */
function createTask({ kind, label, labelKey = null, labelParams = null, projectId = null, nodeId = null, projectName = null, projectColor = null, meta = null, dedupeKey = null, origin = null, run, onQueuedCancel = null }) {
    if (dedupeKey) {
        for (const t of tasksById.values()) {
            if (t.dedupeKey === dedupeKey && isActive(t)) {
                return { task: t, existing: true };
            }
        }
    }
    const task = {
        id: randomUUID(),
        kind, label, labelKey, labelParams, projectId, nodeId, projectName, projectColor,
        origin: normalizeOrigin(origin),
        publicMeta: meta,
        dedupeKey,
        status: 'queued',
        createdAt: new Date().toISOString(),
        startedAt: null,
        finishedAt: null,
        progress: { thinking: 0, content: 0, percent: null, phase: null, message: null, etaMs: null },
        content: '',
        thinkingText: '',
        terminalEvent: null,
        errorMessage: null,
        failure: null,
        subscribers: new Set(),
        abort: new AbortController(),
        // Run in the context it was queued from, not that of the task whose end
        // starts it (a task reads its request's day, server/studyDay.js). The answer
        // record opens inside that context: bound outside, the run would get the
        // queuing request's record, or none.
        run: AsyncResource.bind((ctx) => runScope(() => run(ctx))),
        external: false,
        cancelHook: null,
        onQueuedCancel,
    };
    tasksById.set(task.id, task);
    task.kept = worthKeeping(task);
    keeping(task, s => s.save(task));
    queue.push(task.id);
    scheduleNotify();
    pump();
    return { task, existing: false };
}

/**
 * Register a self-managing generation (AI project creation) so it appears in
 * the task list with progress + cancel, without going through the queue.
 * Returns handles the owner drives: update / setProject / finish / fail /
 * cancelled. The owner's `cancel` hook is invoked by cancelTask().
 */
function registerExternal({ kind, label, labelKey = null, labelParams = null, projectId = null, projectName = null, projectColor = null, origin = null, cancel }) {
    const task = {
        id: randomUUID(),
        kind, label, labelKey, labelParams, projectId, nodeId: null, projectName, projectColor,
        origin: normalizeOrigin(origin),
        publicMeta: null,
        dedupeKey: null,
        status: 'running',
        createdAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
        finishedAt: null,
        progress: { thinking: 0, content: 0, percent: 0, phase: null, message: null, etaMs: null },
        content: '',
        thinkingText: '',
        terminalEvent: null,
        errorMessage: null,
        failure: null,
        subscribers: new Set(),
        abort: new AbortController(),
        run: null,
        external: true,
        cancelHook: cancel,
        // The visual build this job is drawing right now (`building` below).
        buildKey: null,
    };
    tasksById.set(task.id, task);
    task.kept = worthKeeping(task);
    keeping(task, s => s.save(task));
    scheduleNotify();
    return {
        id: task.id,
        update(patch) {
            if (!isActive(task)) return;
            absorb(task, patch);
            scheduleNotify();
        },
        setProject(projectId, projectName, projectColor) {
            task.projectId = projectId;
            if (task.kind === 'create_project') forgetFailedCreation(projectId, task.id);
            if (projectName) task.projectName = projectName;
            if (projectColor) task.projectColor = projectColor;
            if (isActive(task)) keeping(task, s => s.project(task.id, projectId, projectName, projectColor));
            scheduleNotify();
        },
        // Says which item a multi-item job (the feed generator) is on now. Same
        // normalisation as at creation; a malformed value leaves the previous
        // origin.
        setOrigin(origin) {
            const next = normalizeOrigin(origin);
            if (!next) return;
            task.origin = next;
            if (isActive(task)) keeping(task, s => s.origin(task.id, next));
            scheduleNotify();
        },
        // Names the visual build this job is drawing (server/drawAhead.js), so a
        // block on screen sees it start. Never a dedupe key: a lookup joins the
        // drawing, not this task's stream.
        building(key) {
            task.buildKey = key || null;
            scheduleNotify();
        },
        finish() { settle(task, 'done', { done: true }); },
        // `detail` lets an external task hand over what an exception would have
        // produced: pass the error itself and a key it was thrown with is kept.
        // `message` is the line, or a keyed body (`keyed(…)`). Returns the
        // record that stands.
        fail(message, detail = null) {
            // Settled already: the first record stands (a creation fails with
            // its real error, then generically on its way out).
            if (!isActive(task)) return task.failure ?? null;
            const line = message && typeof message === 'object' ? message : { error: message };
            // A final refusal's line loses its paths, as on the queued path.
            task.errorMessage = detail?.final === true ? redactPaths(line.error || 'Failed') : (line.error || 'Failed');
            // A line of the caller's own keeps its key even when the record
            // below is the error behind it, in that error's words.
            task.errorLineKey = line.messageKey ? { errorKey: line.messageKey, errorParams: line.params ?? null } : null;
            const own = line.messageKey ? { messageKey: line.messageKey, ...(line.params ? { params: line.params } : {}) } : {};
            task.failure = describeFailure(detail instanceof Error ? detail
                : { message: task.errorMessage, ...own, ...(detail && typeof detail === 'object' ? detail : {}) }, task);
            settle(task, 'error', errorFrame(task));
            return task.failure;
        },
        cancelled() { settle(task, 'cancelled', { cancelled: true }); },
        // It could not be done now and asks nothing of anybody: it leaves the list.
        // Finished would say that it was done.
        withdraw() {
            if (!isActive(task)) return;
            settle(task, 'cancelled', { cancelled: true });
            dismissTask(task.id);
        },
    };
}

/**
 * The active task carrying this dedupe key, or null. A request that must never
 * START work (a `cacheOnly` lookup from a re-opened message, a second device)
 * may still JOIN work that is already running — otherwise a reload shows
 * "not built yet" beside a build the server is halfway through.
 */
function findByDedupeKey(dedupeKey) {
    if (!dedupeKey) return null;
    for (const t of tasksById.values()) {
        if (t.dedupeKey === dedupeKey && isActive(t)) return t;
    }
    return null;
}

function findActive({ kind, nodeId = undefined, projectId = undefined }) {
    for (const t of tasksById.values()) {
        if (!isActive(t)) continue;
        if (kind && t.kind !== kind) continue;
        if (nodeId !== undefined && t.nodeId !== nodeId) continue;
        if (projectId !== undefined && t.projectId !== projectId) continue;
        return t;
    }
    return null;
}

/**
 * Subscribe to a task's event stream. Replays the task's accumulated state
 * first (status frame, reasoning, content, terminal frame if finished), then
 * live events. Returns an unsubscribe function.
 */
function subscribe(id, fn) {
    const task = tasksById.get(id);
    if (!task) return null;

    try {
        fn({
            taskId: task.id,
            kind: task.kind,
            status: task.status,
            queuePosition: task.status === 'queued' ? queue.indexOf(task.id) + 1 : null,
            replay: true,
        });
        if (task.thinkingText) {
            fn({ thinking: task.progress.thinking, thinkingChunk: task.thinkingText });
        } else if (task.progress.thinking > 0) {
            fn({ thinking: task.progress.thinking });
        }
        if (task.actions?.length) fn({ actions: task.actions });
        if (task.content) {
            fn({ chunk: task.content });
        } else if (task.progress.content > 0) {
            fn({ progress: task.progress.content });
        }
        if (task.progress.phase) fn({ phase: task.progress.phase, waitedMs: 0, ...task.phaseDetail });
        if (task.terminalEvent) {
            fn(task.terminalEvent);
            return () => { };
        }
    } catch {
        return () => { };
    }

    task.subscribers.add(fn);
    return () => task.subscribers.delete(fn);
}

function cancelTask(id) {
    const task = tasksById.get(id);
    if (!task) return { ok: false, ...keyed('Task not found') };
    if (!isActive(task)) return { ok: false, ...keyed('Task already finished') };

    if (task.external) {
        // Owner drives its own teardown (and will call handle.cancelled()).
        // An external task registered WITHOUT a cancel hook has no owner-side
        // teardown at all — settle it here, or cancel is a silent no-op and the
        // chip stays "running" forever.
        try { task.cancelHook?.(); } catch { }
        if (!task.cancelHook) settle(task, 'cancelled', { cancelled: true });
        return { ok: true };
    }
    if (task.status === 'queued') {
        const qi = queue.indexOf(task.id);
        if (qi >= 0) queue.splice(qi, 1);
        try { task.onQueuedCancel?.(); } catch (err) { console.warn('[Tasks] queued-cancel hook failed:', err?.message); }
        settle(task, 'cancelled', { cancelled: true });
        return { ok: true };
    }
    // Running: signal the run(); it settles through the promise chain.
    task.abort.abort();
    return { ok: true };
}

/**
 * A visual repair the model finished but the client could not draw; only the
 * client can tell, since every renderer runs in the browser. Visual repairs
 * only, finished ones only, once; the message is ours, never the client's.
 */
function resultUnusable(id) {
    const task = tasksById.get(id);
    if (!task) return { ok: false, ...keyed('Task not found') };
    // A repair, not a "Fix" rebuild: they share the endpoint and the
    // dedupe prefix, and only a repair's answer is drawn before it is kept.
    if (task.status !== 'done' || task.kind !== 'visual' || task.labelKey !== 'Repairing a visual') {
        return { ok: false, ...keyed('Not a finished visual repair') };
    }
    task.status = 'error';
    task.errorMessage = k("The AI's fix did not draw either.");
    task.failure = describeFailure({ message: task.errorMessage, messageKey: task.errorMessage }, task);
    task.terminalEvent = errorFrame(task);
    // Its run was already logged as done; this says what became of it.
    observe(task, 'unusable', { ms: null });
    scheduleNotify();
    return { ok: true };
}

/**
 * Take the failed tasks of this key off the list: the work was asked for again, and its new task says how it went.
 * A record of a task the app stopped under has no key, so it is known by its kind and project.
 */
function forgetFailed(dedupeKey, { kind = null, projectId = null } = {}) {
    if (!dedupeKey) return;
    for (const t of [...tasksById.values()]) {
        if (t.status !== 'error') continue;
        const stopped = t.failure?.interrupted && kind && projectId && t.kind === kind && t.projectId === projectId && t.nodeId == null;
        if (t.dedupeKey === dedupeKey || stopped) dismissTask(t.id);
    }
}

function dismissTask(id) {
    const task = tasksById.get(id);
    if (!task) return { ok: true }; // already gone — dismissing is idempotent
    if (isActive(task)) return { ok: false, ...keyed('Task is still active — cancel it first') };
    // A stopped task's record lives on disk until this; one the store could
    // not delete stays listed, so the dismiss can be tried again rather than
    // the record coming back after a restart. Any other task's row went at
    // its settle (or waits in `undropped`), so its dismiss is never refused.
    if (!keeping(task, s => s.drop(id))) {
        if (task.failure?.interrupted) return { ok: false, storeFailed: true, ...keyed('Could not dismiss this task. Try again.') };
        undropped.add(id);
    }
    if (task.cleanupTimer) clearTimeout(task.cleanupTimer);
    tasksById.delete(id);
    scheduleNotify();
    return { ok: true };
}

/** The failed creations of this course leave the list: a new run took over, or the course is gone. */
function forgetFailedCreation(projectId, exceptId = null) {
    for (const t of [...tasksById.values()]) {
        if (t.kind === 'create_project' && t.status === 'error' && t.id !== exceptId
            && t.projectId != null && Number(t.projectId) === Number(projectId)) dismissTask(t.id);
    }
}

export {
    createTask,
    setConcurrencyProvider,
    setTaskObserver,
    setRunScope,
    setTaskStore,
    registerExternal,
    interactiveActive,
    findActive,
    findByDedupeKey,
    normalizeOrigin,
    subscribe,
    listTasks,
    onListChange,
    cancelTask,
    dismissTask,
    forgetFailedCreation,
    forgetFailed,
    resultUnusable,
};
