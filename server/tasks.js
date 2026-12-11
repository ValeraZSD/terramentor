// Background AI task registry + queue.
//
// Every long-running AI generation (tutor chat, quiz/mastery check, flashcards,
// today chat) runs as a *task* that is decoupled from the
// HTTP request that started it: the SSE response is merely a subscription to
// the task's event stream. Closing the tab, navigating away, or reloading the
// page detaches the subscriber but the generation keeps running; reattaching
// (GET /api/tasks/:id/stream, or re-POSTing a deduped endpoint) replays the
// accumulated output and then continues live. Cancellation is always explicit
// (POST /api/tasks/:id/cancel or the task dock's ✕) — never a side effect of a
// dropped connection.
//
// Queueing: tasks run FIFO, at most `concurrencyLimit()` at once — a function
// injected by server/app.js via setConcurrencyProvider, defaulting to one because a
// local model server realistically serves one generation at a time
// (llama-swap/Ollama would serialize or thrash anyway). Queued tasks report
// their position so the UI
// can show "(2) name (queued)". Project creation is registered as an
// *external* task (registerExternal): it manages its own pipeline and runs
// outside the queue, but still shows up in the list with progress + cancel.
//
// The queue itself is in memory, and nothing resumes after a restart. What a
// restart must not do is make work a person was waiting on vanish without a
// word: each task a person started is also kept on disk while it runs (a store
// injected by server/app.js, server/taskStore.js), and one the last process
// was running or holding in the queue is listed again at start as stopped,
// with a keyed sentence, until it is dismissed (setTaskStore below).

import { AsyncResource } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { k, keyOf, keyed, redactPaths } from './clientError.js';
import { REJECTIONS } from './failureFacts.js';

/**
 * How many tasks may run at once, asked on every pump.
 *
 * ONE was right for the local case this queue was written for — llama-swap and
 * Ollama serve a single slot, and a second request only queues behind the
 * first inside the server — and wrong for a hosted API, where a chat reply and
 * the drawing it asked for can run side by side and instead the drawing sat at
 * "queued (#2) — starts when the current AI task finishes". The limit is
 * injected rather than read here because this module is deliberately
 * dependency-free (see describeFailure); server/app.js supplies a function that
 * reads the live provider settings, so a switch from local to hosted takes
 * effect on the next task without a restart.
 */
let concurrencyLimit = () => 1;

function setConcurrencyProvider(fn) {
    // Throw rather than ignore: silently keeping the default of one turns a
    // typo at the wiring site into a hosted provider that still runs its tasks
    // one at a time, which looks like slowness, not like a bug.
    if (typeof fn !== 'function') throw new TypeError('setConcurrencyProvider expects a function');
    concurrencyLimit = fn;
    pump();
}

/**
 * Somewhere to send "this task finished / failed / was cancelled" (or came back
 * unusable) without this module
 * learning what a log is.
 *
 * Same shape as the concurrency provider above and for the same reason: tasks.js
 * is deliberately dependency-free (see describeFailure), so server/app.js injects the
 * sink. Absent, nothing is recorded and nothing breaks — which is also what
 * happens in the tools that import this module without a database.
 */
let taskObserver = null;

function setTaskObserver(fn) {
    taskObserver = typeof fn === 'function' ? fn : null;
}

/**
 * What each task's run is wrapped in, injected the same way: server/app.js
 * gives every task its own record of which model answered it (ai.js
 * `withAnswerScope`), so a row a task writes names the model that wrote it
 * even when a job fell back. Absent, a run is just called.
 */
let runScope = (fn) => fn();

function setRunScope(fn) {
    runScope = typeof fn === 'function' ? fn : (f) => f();
}

/**
 * Where the tasks a person started are kept while they run, injected like the
 * two above (server/taskStore.js); absent, nothing is kept, as in the tools
 * that use this module without a library. A store that throws costs the task
 * its record on disk, never the task.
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
 * Only work a person started is kept: the app's own jobs (feed preparation,
 * indexing, region naming) start again by themselves, and a list of them
 * stopped would be noise about nothing anyone asked for.
 */
const worthKeeping = (task) => !!task.origin && task.origin.surface !== 'app' && !HOUSEKEEPING_KINDS.has(task.kind);

/** The dock line of a task the app stopped under. */
const INTERRUPTED_LINE = k('The app stopped before this finished.');

/**
 * Plug in the store, and list the tasks the last process was running or
 * holding when it ended (taskStore.interrupted) as stopped records: status
 * `error`, `interrupted` on the record, no timer that clears them. Their own
 * screens try them again (Continue creating on a course, the assistant panel's
 * Try again); a dismiss forgets one here and on disk.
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
 * WHERE a task came from — the surface a person was on when it started, or, for
 * work the app starts by itself, WHICH of its own jobs started it.
 *
 * Guessing the place from the task's kind and ids fails for a widget built for
 * an assistant answer, which carries neither: its record would say "The app
 * started this one by itself, so there is no screen it came from" about a build
 * the learner watched begin under their own question. The place is known at the
 * moment the task is created — by the request, or by the job — so it is
 * recorded then instead of reconstructed afterwards.
 *
 * METADATA ONLY, like the activity log: a closed vocabulary and integer ids.
 * The client resolves an id to a title when it draws the sentence, so no title,
 * prompt or answer ever rides on the record — which also means a value the
 * CLIENT sent (visual builds pass their block's surface) cannot smuggle text
 * into it: anything outside the vocabulary is dropped rather than kept.
 *
 *   surface  where a person was: the assistant drawer, the feed, a topic's own page (its Overview, Material, quiz or cards),
 *            a project's dashboard, the projects page, Settings — or
 *            `app` for a job nobody pressed a button for.
 *   detail   which part of that surface (the Overview vs the Material of one
 *            topic; which Settings section).
 *   job      for `app`: which of the app's own jobs (feed preparation, document
 *            and topic indexing, region naming, …).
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
// Background housekeeping (document indexing) is low-signal — a bulk vault
// upload registers one task per file, so a 3-minute linger piles dozens of
// "done" chips into the dock. These clear fast so the dock shows ~one advancing
// "Indexing" chip instead of a wall of finished ones.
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

// `queuePos` is a 1-based position looked up from a precomputed map (avoids an
// O(queue) indexOf per task — which made listTasks O(N·Q) on every snapshot).
/**
 * Everything known about why a task failed, in one record.
 *
 * A failure carries which model, which endpoint, how far it got and whether it
 * is worth retrying: a bare "something went wrong" is unhelpful for the learner
 * and useless for a bug report from someone else's machine, which is the case
 * that matters once this ships.
 *
 * Two layers, deliberately: `message` is the sentence a person reads, and the
 * rest is the technical record they can copy into an issue. `tasks.js` knows
 * the task; the THROWER knows the endpoint, so anything `tagAIError` attached
 * in ai.js is copied across here rather than re-derived (this module has no
 * dependencies beyond crypto and is worth keeping that way).
 *
 * Everything is bounded. A failure record is held in memory for the dock's
 * lifetime and an unbounded model response or stack would pin megabytes.
 */
const CAP = { message: 500, stack: 4000, body: 2000, causes: 5 };

/** `{ final, messageKey, params }` of a final refusal (and `noModel` when it
 *  is "no model connected", ai.js noModelError); nothing for any other error. */
export function finalSentence(err) {
    if (err?.final !== true) return {};
    // As a route sends it (clientError.js ownWords): a key that quotes a path
    // is no key, and a path in a value is replaced.
    const key = typeof err.messageKey === 'string' && err.messageKey && redactPaths(err.messageKey) === err.messageKey ? err.messageKey : null;
    if (!key) return { final: true };
    return {
        final: true,
        ...(err.noModel === true ? { noModel: true } : {}),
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
        // --- the sentence a person reads, and the key it was filled from: the
        // record is shown long after, in whatever language the screen is in.
        // A sentence cut to the cap is no longer the key filled in, so it
        // keeps no key (and its values, which may be what made it long).
        // A final refusal's message is its filled key: paths out, as in
        // finalSentence, since its params may name the library's folder.
        message: (e.final === true ? redactPaths(String(e.message || 'Generation failed')) : String(e.message || 'Generation failed')).slice(0, CAP.message),
        ...(String(e.message || '').length <= CAP.message ? keyOf(e) : {}),
        name: e.name || 'Error',
        at: new Date().toISOString(),

        // --- what the task was doing
        kind: task.kind,
        label: task.label,
        labelKey: task.labelKey ?? null,
        labelParams: task.labelParams ?? null,
        projectId: task.projectId,
        nodeId: task.nodeId,
        // Where it was started from — a bug report that says "a widget failed"
        // is half as useful as one that says it failed under an assistant
        // answer. Ids and a closed vocabulary only (see normalizeOrigin).
        origin: task.origin ?? null,
        phase: task.progress.phase,
        lastMessage: task.progress.message,
        // How far it got before it died — the difference between "the model
        // never answered" and "it answered for 40 seconds and then broke".
        produced: {
            thinkingChars: task.progress.thinking,
            contentChars: task.progress.content,
            percent: task.progress.percent,
        },
        queuedAt: task.createdAt,
        startedAt: task.startedAt,
        elapsedMs: started ? Date.now() - started : null,

        // --- where it was sent (from tagAIError; absent for a non-AI failure)
        provider: e.provider ?? null,
        model: e.model ?? null,
        endpoint: e.endpoint ?? null,
        httpStatus: e.httpStatus ?? null,
        code: e.code ?? null,
        // How many times the request was actually sent. A 429 that survived
        // three attempts with backoff is a quota that is genuinely spent; the
        // same status on one attempt would mean the retry never ran, which is a
        // different bug entirely.
        attempts: e.attempts ?? null,
        // The model was stopped for going round in circles in its reasoning
        // (streamResponse in ai.js) — a cause the record can name outright.
        looped: e.looped === true ? true : null,
        // The stream went quiet for the app's idle limit and was ended
        // (STREAM_IDLE in ai.js): a cause with its own advice, and the limit
        // that was waited out.
        stalled: e.stalled === true ? true : null,
        idleMs: e.stalled === true && Number.isFinite(e.idleMs) ? e.idleMs : null,
        // The app stopped (closed, restarted, updated) while the task ran
        // (interruptedRecord below).
        interrupted: e.interrupted === true ? true : null,
        // The app turned the model's answer down (failureFacts.js REJECTIONS):
        // a word from a fixed list, so the activity log can say which.
        rejection: REJECTIONS.has(e.rejection) ? e.rejection : null,
        // The endpoint answered, and the answer was empty (emptyReplyError in
        // ai.js). What it spent getting there is the whole diagnosis, so the
        // two numbers travel with the flag.
        emptyReply: e.emptyReply === true ? true : null,
        reasoningTokens: e.reasoningTokens ?? null,
        finishReason: e.finishReason || null,
        // What the failed call's topic context held (ai.js `withManifest`):
        // piece names and sizes and whether each was cut, never its text.
        context: manifestOf(e.contextManifest),
        // A refusal that says it is final (aiJobs.js fallsOver) carries its
        // own sentence, keyed, for the page to show as the cause.
        ...finalSentence(e),

        // --- the raw evidence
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
        // The full record behind that one line — see describeFailure.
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
    // One pass over `queue` to map id -> 1-based position, shared by every
    // queued task's summary.
    const queuePos = new Map();
    for (let i = 0; i < queue.length; i++) queuePos.set(queue[i], i + 1);
    return [...tasksById.values()]
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
        .map((t) => summarize(t, queuePos.get(t.id) ?? null));
}

/**
 * Is the learner waiting on the model right now?
 *
 * The one contended resource in this app is the single model server, and every
 * background producer (the feed generator, bulk study-material generation) has
 * the same duty: get out of the way when a person is waiting. They differ only
 * in which kinds are "themselves", so that is the parameter.
 *
 * Never throws — a producer must not die because the task list hiccuped; the
 * worst outcome of a false `false` is one queued reply arriving late.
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

// Fold a stream event into the task's replay accumulators + progress counters.
// The event vocabulary is the one the SSE endpoints already speak
// ({chunk, thinking, thinkingChunk, progress, phase, message, percent, …}),
// so subscribers get byte-compatible frames whether live or replayed.
function absorb(task, evt) {
    if (typeof evt.thinking === 'number') task.progress.thinking = evt.thinking;
    if (typeof evt.progress === 'number') task.progress.content = evt.progress;
    if (typeof evt.percent === 'number') task.progress.percent = Math.max(0, Math.min(100, evt.percent));
    // How long the JOB says it has left, where the job is the only thing
    // that can know: bulk generation times its own calls on this machine's
    // own model. Everything else leaves it null and the dock derives an
    // estimate from percent and elapsed, which is the best that can be done
    // from outside. A number is milliseconds; an explicit null withdraws a
    // previous estimate rather than freezing it at the last one sent.
    if (typeof evt.etaMs === 'number') task.progress.etaMs = Math.max(0, Math.round(evt.etaMs));
    else if (evt.etaMs === null) task.progress.etaMs = null;
    if (typeof evt.phase === 'string') task.progress.phase = evt.phase;
    if (typeof evt.message === 'string') task.progress.message = evt.message;
    if (typeof evt.chunk === 'string' && evt.chunk) {
        if (task.content.length < CONTENT_CAP) task.content += evt.chunk;
        task.progress.content = task.content.length;
    }
    if (typeof evt.thinkingChunk === 'string' && evt.thinkingChunk) {
        if (task.thinkingText.length < THINKING_CAP) task.thinkingText += evt.thinkingChunk;
    }
    // A chat turn's lookups arrive as the WHOLE list each time, so the latest
    // frame is the state. Kept for the replay: a second device attaching after
    // the searches ran saw the reasoning and the answer, and no sign the web
    // had been searched until the turn settled and history was re-read.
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
    // A settled task has no time left, and an estimate left lying on the
    // record would be read as one.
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
    // The limit is read only when something here changes, and a switch of
    // provider in Settings is nothing here: with a task waiting behind a full
    // slot count, a person who moves from a local model to a hosted API would
    // see it stay "queued" until the running one ends. A short timer, only
    // while something waits, reads the limit again.
    if (queue.length > 0 && !limitTimer) {
        limitTimer = setTimeout(() => { limitTimer = null; pump(); }, LIMIT_RECHECK_MS);
        limitTimer.unref?.();
    }
}

/**
 * Enqueue a background AI task.
 * `run({emit, signal})` must resolve with the result payload for the terminal
 * `done` frame, resolve with `{cancelled:true, ...}` after observing an abort,
 * or reject (err.rawResponse rides along on the error frame).
 * `dedupeKey`: if an active task carries the same key, that task is returned
 * with `existing: true` instead of enqueueing a duplicate.
 * `origin`: where it was started from (see normalizeOrigin). A deduped request
 * joins the running task and does NOT rewrite its origin — the task came from
 * wherever the first request came from.
 * `labelKey` + `labelParams`: when the label is the APP's sentence rather than
 * the learner's own words (a topic or document title), the i18next key the
 * dock renders it through. `label` stays English for logs and failure reports.
 * `onQueuedCancel`: called when the task is cancelled before `run` started, so
 * an owner that keeps state for the run sees a cancel either way (a running
 * task sees it through `signal`).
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
        // Run in the context it was queued from, not in that of the task whose
        // end starts it: a task one request asked for reads that request's day
        // (server/studyDay.js), even when it waited behind one from another device.
        // The task's own answer record opens INSIDE that context: bound outside
        // it, the restored context would hand the run the queuing request's
        // record, or none at all for a task nobody's request queued.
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
            if (projectName) task.projectName = projectName;
            if (projectColor) task.projectColor = projectColor;
            if (isActive(task)) keeping(task, s => s.project(task.id, projectId, projectName, projectColor));
            scheduleNotify();
        },
        // A job that walks many things (the feed generator over the focus
        // window) says which one it is on NOW, so the record can take the
        // reader to it. Same vocabulary, same normalisation as at creation;
        // a malformed value leaves the previous origin standing.
        setOrigin(origin) {
            const next = normalizeOrigin(origin);
            if (!next) return;
            task.origin = next;
            if (isActive(task)) keeping(task, s => s.origin(task.id, next));
            scheduleNotify();
        },
        // A job that draws a visual inside its own run (the feed drawing a
        // lesson's animation ahead, server/drawAhead.js) names that build while
        // it draws, so a block on screen for it sees it start and looks again.
        // Never a dedupe key: a lookup joins the drawing itself, not this
        // task's stream, which is about every step the job takes.
        building(key) {
            task.buildKey = key || null;
            scheduleNotify();
        },
        finish() { settle(task, 'done', { done: true }); },
        // `detail` lets an external task (embeddings, feedGen, pdf recovery)
        // hand over the same shape an exception would have produced: pass the
        // error itself, and a key it was thrown with is kept for the screen.
        // `message` is the line, or a keyed body (`keyed(…)`) for a line the
        // caller writes itself.
        // Returns the record that stands, so a caller with a screen of its own
        // (a course creation) can show the same diagnosis the dock does.
        fail(message, detail = null) {
            // Settled already: the first record stands. A creation fails with
            // its real error and then again, generically, on its way out; the
            // second must not overwrite the first.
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

    // --- Replay ---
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
        if (task.progress.phase) fn({ phase: task.progress.phase, waitedMs: 0 });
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
 * A visual repair the model FINISHED, whose answer the client then could not
 * draw. Only the client can tell: every renderer runs in the browser. Without
 * this the task stayed "done" — the dock said "Repairing a visual · done"
 * beside a graph still showing its error — because "the model answered" was
 * the only thing the server knew. Visual repairs only, finished ones only, and
 * once; the message is ours, never the client's text.
 */
function resultUnusable(id) {
    const task = tasksById.get(id);
    if (!task) return { ok: false, ...keyed('Task not found') };
    // A repair, not a "Fix this" rebuild: they share the endpoint and the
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
    resultUnusable,
};
