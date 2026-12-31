/*
 * Which model does each kind of AI work, and what answers when it fails.
 *
 * SEVEN JOBS, named by what the learner sees. Planning a course and writing its
 * lessons are one job. An operation (`structure`, `verify`, ...) says how hard
 * to think and how long to wait; a JOB says which model, so routing a job never
 * changes the wire a call sends.
 *
 * A JOB'S LIST is tried in order; the next model only when the previous failed
 * in a way another model could fix (`fallsOver`). A job with no list uses the
 * main model (`getAISettings()`) then the `backups`. A job with a list uses
 * ONLY that list: a learner who sent questions to a local model has said where
 * that text may go, so backups must not carry it elsewhere. For the same reason
 * a list whose connections were all removed stops the job with a message
 * instead of using the main model.
 *
 * READING FILES (scanned pages, a PDF's lost math) follows the vision job's list
 * until it has its own: most people have one model that sees.
 *
 * With no rows the chain is exactly `[getAISettings()]`.
 *
 * A batch tool's env override (AI_PROVIDER / AI_BASE_URL / AI_MODEL) wins over
 * every list: a sweep pointed at a local engine must never reach the learner's
 * cloud keys.
 */
import db, { NOW_ISO } from './database.js';
import { aiEnvOverride, getAISettings, NO_BALANCE_RE, noModelError, nothingConnected, REASONING_EFFORTS, SPEND_LIMIT_RE } from './ai.js';
import { connectionInUse, reconcile, settingsForConnection } from './aiConnections.js';
import { aiSentence, KeyedError, statusError } from './clientError.js';
import { extension } from './extension.js';

/** Every job, in the order the settings screen lists them. */
export const AI_JOBS = ['conversation', 'courses', 'questions', 'checks', 'vision', 'files', 'small'];

/** Not a job: the list behind the main model, for every job without its own. */
export const BACKUPS = 'backups';

/** A list is a first choice and at most four backups. */
export const MAX_ROUTE = 5;

/** The job an operation belongs to when its caller names none. */
const JOB_OF_OPERATION = {
    chat: 'conversation',
    explain: 'conversation',
    structure: 'courses',
    project_identity: 'courses',
    course_shape: 'courses',
    planning_notes: 'courses',
    search_words: 'courses',
    authoring: 'courses',
    instruments: 'courses',
    questions: 'questions',
    verify: 'checks',
    assistant_check: 'checks',
    vision: 'vision',
    summary: 'small',
};

/** The job a call runs as: the one it names, else its operation's, else `small`. */
export function jobOf({ job, operation } = {}) {
    if (AI_JOBS.includes(job)) return job;
    return JOB_OF_OPERATION[operation] || 'small';
}

/** The list a job runs on: its own, and for reading files the vision job's when it has none. */
const listOf = (routes, job) => (job === 'files' && !routes.files?.length ? routes.vision : routes[job]) || [];

const bad = (key, params) => statusError(400, key, params);

// Read on every model call: prepared once.
let stmts = null;
const q = () => stmts ||= {
    all: db.prepare('SELECT job, connection_id, model, effort FROM ai_job_routes ORDER BY job, position'),
    conn: db.prepare('SELECT model FROM ai_connections WHERE id = ?'),
    // A place is the row named by (job, position): a save rewrites it in place
    // and keeps its uuid (derived for older rows, server/syncTables.js); delete
    // and re-insert would renew every identity on every save.
    put: db.prepare(`INSERT INTO ai_job_routes (job, position, connection_id, model, effort) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(job, position) DO UPDATE SET connection_id = excluded.connection_id,
        model = excluded.model, effort = excluded.effort`),
    dropFrom: db.prepare('DELETE FROM ai_job_routes WHERE job = ? AND position >= ?'),
    clearAll: db.prepare('DELETE FROM ai_job_routes'),
    note: db.prepare(`INSERT INTO ai_job_fallbacks (job, at, place, model, kind, status) VALUES (?, ${NOW_ISO}, ?, ?, ?, ?)
        ON CONFLICT(job) DO UPDATE SET at = excluded.at, place = excluded.place, model = excluded.model,
        kind = excluded.kind, status = excluded.status, times = times + 1`),
    notes: db.prepare('SELECT job, at, place, model, kind, status, times FROM ai_job_fallbacks'),
    forget: db.prepare('DELETE FROM ai_job_fallbacks WHERE job = ?'),
    forgetAll: db.prepare('DELETE FROM ai_job_fallbacks'),
};

/** Every job's list (and the backups), `{ connectionId, model, effort }` in
 *  order. A place whose connection was removed has `connectionId: null`. */
export function getJobRoutes() {
    const out = Object.fromEntries([...AI_JOBS, BACKUPS].map(j => [j, []]));
    for (const r of q().all.all()) out[r.job]?.push({ connectionId: r.connection_id, model: r.model, effort: r.effort });
    return out;
}

/** Replace one job's list. An empty list gives the job back to the main model. */
export function setJobRoute(job, route) {
    if (![...AI_JOBS, BACKUPS].includes(job)) throw bad('Unknown job');
    if (!Array.isArray(route)) throw bad('A route is a list');
    if (route.length > MAX_ROUTE) throw bad('A job takes at most {{count}} models', { count: MAX_ROUTE });
    const seen = new Set();
    const entries = route.map((e) => {
        const connectionId = e?.connectionId;
        const conn = Number.isInteger(connectionId) ? q().conn.get(connectionId) : undefined;
        if (!conn) throw bad('No such connection');
        if (e.model !== undefined && typeof e.model !== 'string') throw bad('A model is a name');
        const model = (e.model ?? '').trim();
        // The name reaches the activity log's one-line detail and a request
        // body: no line breaks or other control characters, and no essays.
        if (model.length > 200 || /[\u0000-\u001f\u007f]/.test(model)) throw bad('Not a model name');
        const effort = typeof e.effort === 'string' ? e.effort : '';
        if (effort && !REASONING_EFFORTS.includes(effort)) throw bad('Unknown reasoning level');
        // '' runs the connection's saved model. A connection saved without one
        // gives this place no model at all: it would stop the job with "No model
        // selected", which the next place is never asked to fix.
        const effective = model || conn.model;
        if (!effective) throw bad('Choose a model for this place: its connection has none saved');
        // The same model twice would only try a failed endpoint again; '' and
        // the saved model typed out are one model.
        const key = `${connectionId}\u0000${effective}`;
        if (seen.has(key)) throw bad('That model is already in the list');
        seen.add(key);
        return { connectionId, model, effort };
    });
    db.transaction(() => {
        entries.forEach((e, i) => q().put.run(job, i, e.connectionId, e.model, e.effort));
        q().dropFrom.run(job, entries.length);
        // A note is about the list it happened on. New backups change the list
        // of every job that has none of its own.
        if (job === 'vision' && !getJobRoutes().files.length) q().forget.run('files');
        if (job !== BACKUPS) q().forget.run(job);
        else for (const [j, list] of Object.entries(getJobRoutes())) if (j !== BACKUPS && !list.length) q().forget.run(j);
    })();
    timesSet[job] = (timesSet[job] ?? 0) + 1;
}

/** Every job back on the main model, and no backups. */
export function clearJobRoutes() {
    q().clearAll.run();
    q().forgetAll.run();
    for (const j of [...AI_JOBS, BACKUPS]) timesSet[j] = (timesSet[j] ?? 0) + 1;
}

// Times each list was saved. A chain carries the counts of the lists it was
// built from, so a call that fails after its list was saved again leaves no
// note on the new one. A save to another job's list does not drop the note.
const timesSet = {};
const listsSetOf = (job, own) => `${timesSet[job] ?? 0}${job === 'files' ? `+${timesSet.vision ?? 0}` : ''}${own ? '' : `/${timesSet[BACKUPS] ?? 0}`}`;
const stamped = (chain, job, own) => Object.defineProperty(chain, 'listsSet', { value: { job, own, at: listsSetOf(job, own) }, enumerable: false });

/**
 * Remember that `job` moved on from place `index` (0-based) of its list. One
 * row per job, kept until that job's list (or the backups, for a job on the
 * main model) is set again. `chainSet` is the chain's `listsSet`; if its lists
 * were saved since, the note is dropped. Never throws.
 */
export function noteFallback(job, index, err, model = '', chainSet = null) {
    try {
        if (chainSet && listsSetOf(chainSet.job, chainSet.own) !== chainSet.at) return;
        const status = Number(err?.httpStatus ?? err?.status_code);
        const http = Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
        const code = [err?.code, err?.cause?.code].find(c => typeof c === 'string');
        // A spending limit the learner set is spent (any status: a 403, 429 or
        // 400 by provider); a 429 or 402 whose body says the balance is gone is
        // out of credit, not busy.
        const body = String(err?.responseBody ?? '').slice(0, 4000);
        const kind = err?.finishReason === 'content_filter' ? 'declined'
            : err?.emptyReply ? 'empty'
            : http && SPEND_LIMIT_RE.test(body) ? 'limit'
            : (http === 429 || http === 402) && NO_BALANCE_RE.test(body) ? 'credit'
            : http ? 'http'
            : (code && TRANSPORT.test(code)) || err instanceof TypeError ? 'unreachable' : 'error';
        q().note.run(job, index + 1, cleanModel(model), kind, http);
    } catch { /* the call carries on to the next model either way */ }
}

// The same bounds setJobRoute puts on a model it saves; anything else is not named.
const cleanModel = (model) => typeof model === 'string' && model.length <= 200 && !/[\u0000-\u001f\u007f]/.test(model) ? model : '';

/** The last fallback of every job that had one: `{ at, place, model, kind, status, times }`. */
export function getFallbackNotes() {
    return Object.fromEntries(q().notes.all().map(r => [r.job, { at: r.at, place: r.place, model: r.model, kind: r.kind, status: r.status, times: r.times }]));
}

/** One list entry as the settings object a model call reads, or null when its
 *  connection is gone. An entry's own reasoning level replaces the stored one;
 *  '' is automatic (by operation, `effortFor`). `inUse`: the connection in use
 *  and its model now, for a read that must not file them (`chainOf`). */
function entrySettings(entry, inUse = null) {
    if (entry.connectionId == null) return null;
    const saved = entry.connectionId === inUse?.id ? inUse.model : undefined;
    const s = settingsForConnection(entry.connectionId, { model: entry.model || saved });
    if (!s) return null;
    return { ...s, reasoningEffort: entry.effort || '' };
}

/**
 * The settings objects a call tries, in order. `model` is the caller's override
 * for this call, applied to the main model; a job's own list wins over it.
 *
 * Throws when the job has a list and every connection on it was removed: only
 * the learner can say where that work goes now.
 *
 * An extension has the last word (server/extension.js `modelChain`): it may
 * change the list, or throw. It is also told the `operation` the call names, so
 * it can tell a course's outline from its lessons, which are one job.
 */
export function chainFor(job, options = {}) {
    const decide = extension().modelChain;
    const chain = chainOf(job, options, typeof decide === 'function');
    if (typeof decide !== 'function') return chain;
    const changed = decide(chain, job, options.operation);
    if (!Array.isArray(changed) || changed.length === 0 || !changed.every((s) => s && typeof s === 'object')) {
        throw new Error('The extension\'s modelChain hook answered no list of connections');
    }
    // It may replace the chain, but a list of the defaults nobody chose (the
    // chain handed back as it came, with nothing connected) has no model to ask.
    if (changed.every((s) => nothingConnected(s))) throw noModelError();
    // Copy with the chain's route stamp, so a fallback is still noted
    // (noteFallback).
    if (changed === chain) return chain;
    return Object.defineProperty([...changed], 'listsSet', { value: chain.listsSet, enumerable: false });
}

function chainOf(job, { model = null, quiet = false } = {}, extended = false) {
    // An entry with no model of its own is "the connection's saved model", and
    // for the connection in use the model picker writes the active rows, not
    // the row: let the row catch up before it is read. Before the settings are
    // read too: an address typed a moment ago brings its saved key with it.
    if (!quiet && !aiEnvOverride()) reconcile();
    const main = getAISettings();
    // A `quiet` read (the polled status) files nothing: it finds the connection
    // in use, and the model picked for it, in the active rows themselves.
    const inUse = quiet ? { id: connectionInUse(), model: main.model } : null;
    const first = { ...main, ...(model && { model }), ...(inUse && { connectionId: inUse.id }) };
    if (aiEnvOverride()) return stamped([first], job, false);
    const routes = getJobRoutes();
    const read = (entry) => entrySettings(entry, inUse);
    const listed = listOf(routes, job);
    const own = listed.map(read).filter(Boolean);
    if (own.length) return stamped(own, job, true);
    if (listed.length) {
        throw Object.assign(
            new KeyedError('The connection chosen for this job was removed. Choose another under Settings → AI & Models → Which model does each job.'),
            // Written for the learner: a route's 5xx keeps these words
            // (clientError.js) instead of the generic sentence.
            { jobRouteGone: true, job, expose: true },
        );
    }
    const backups = routes[BACKUPS].map(read).filter(Boolean);
    // Nothing connected: the main model's rows are defaults nobody chose, so
    // the backups alone serve, and with none there is no model to ask. An
    // extension that decides the chain decides this too.
    if (!extended && nothingConnected(main)) {
        if (backups.length) return stamped(backups, job, false);
        throw noModelError();
    }
    return stamped([first, ...backups], job, false);
}

/**
 * Whether a call for `job` would find a model to ask, read without side effects
 * (the status route polls it): it files no connection and runs no extension
 * hook. A false is only what the call would refuse as "no model". With an
 * extension deciding the chain, or a list of the job's own, the call speaks for
 * itself.
 */
export function jobReady(job) {
    const main = getAISettings();
    if (!main.enabled) return false;
    if (typeof extension().modelChain === 'function') return true;
    if (aiEnvOverride()) return !!main.model;
    const routes = getJobRoutes();
    if (listOf(routes, job).length || routes[BACKUPS].length) return true;
    return !nothingConnected(main) && !!main.model;
}

/** The settings a job's first choice runs on: what a check made BEFORE the
 *  call (can it see pictures, does it take native tools) must ask about. */
export function firstChoice(job, { model = null, quiet = false } = {}) {
    try {
        return chainFor(job, { model, quiet })[0];
    } catch (err) {
        // A list of removed connections: the call itself refuses with the
        // message; a capability check before it has nothing better to ask.
        // Marked, so nobody names it as the model that answers this job.
        if (err?.jobRouteGone) return { ...getAISettings(), routeGone: true };
        // Nothing connected: the defaults, marked, never another model name.
        if (err?.noModel) return { ...getAISettings(), unavailable: true, noModel: true };
        // An extension refused every model for now (`unavailable`, or a
        // `final` refusal): the settings the job would use, marked, so a
        // probe answers "no model" instead of failing; the call itself is
        // still refused.
        if (err?.unavailable === true || err?.final === true) return { ...chainOf(job, { model, quiet }, true)[0], unavailable: true };
        throw err;
    }
}

/**
 * The refusal every call would get now, when an extension holds all models back
 * (a spent allowance): its sentence, for the status. Null when a call goes out.
 */
export function heldBack() {
    let refusal = null;
    for (const job of ['conversation', 'courses']) {
        try { chainFor(job, { quiet: true }); return null; }
        catch (err) {
            if (err?.final !== true || err.noModel) return null;
            refusal = err;
        }
    }
    return refusal && aiSentence(refusal);
}

/**
 * Whether a call for `job` started now would be given a model. `jobReady` asks
 * no extension, so it stays true for one that refuses every model for now (a
 * spent allowance); this asks it, as the call would. `health` is the check
 * of the main model's connection: a no decides only for a list with no other
 * connection on it, since another one is not checked here. A run on one Ollama
 * model that is not installed is refused before it starts (createProject.js).
 */
export function jobOpen(job, health) {
    if (!jobReady(job)) return false;
    try {
        // The saved connection the rows describe now, as the list below reads it:
        // the one they name can still be the last one used.
        const main = { ...getAISettings(), connectionId: connectionInUse() };
        const server = (s) => `${s.provider} ${s.provider === 'ollama' ? s.ollamaUrl : s.baseUrl}`;
        // Two connections can share an address (a key and a plan), so the saved
        // one is compared where both have it; an extension's entry may not.
        const other = (s) => (s.connectionId && main.connectionId ? s.connectionId !== main.connectionId : server(s) !== server(main));
        const chain = chainFor(job, { quiet: true });
        const gone = chain.length === 1 && chain[0].provider === 'ollama' && !health.models?.some(m => m.name === chain[0].model);
        return !!chain[0].model && ((health.available && !gone) || chain.some(other));
    } catch {
        return false;
    }
}

// Could not reach the endpoint, or it hung up. Not undici's header and body
// timeouts: a timeout is the call's own answer and never falls over.
const TRANSPORT = /^(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|UND_ERR_CLOSED)$/;

/**
 * Whether the next model in the list may take this call over. Yes for what
 * another model could fix: an HTTP error status, an unreachable endpoint, a
 * reply that is empty or was cut off at the length limit (but for a scanned page's). Never for a cancel or timeout (the caller's own
 * spent deadline), a reasoning loop, or an unrecognised error: sending those
 * elsewhere spends twice for the same result.
 */
export function fallsOver(err, signal) {
    if (!err || typeof err !== 'object') return false;
    if (signal?.aborted) return false;
    if (err.name === 'AbortError' || err.name === 'TimeoutError' || err.looped) return false;
    // A refusal that says it is final (an extension's, server/extension.js):
    // no other model changes it.
    if (err.final === true) return false;
    if (err.emptyReply || (err.cutShort && !err.askNoOther)) return true;
    const status = Number(err.httpStatus ?? err.status_code);
    if (Number.isInteger(status) && status >= 400 && status <= 599) return true;
    const code = [err.code, err.cause?.code].find(c => typeof c === 'string');
    if (code && TRANSPORT.test(code)) return true;
    // undici wraps its header and body timeouts in the same "fetch failed"
    // TypeError as a dropped socket; only the code inside tells them apart.
    if (code && /^UND_ERR_(?:HEADERS|BODY)_TIMEOUT$/.test(code)) return false;
    return err instanceof TypeError && /fetch failed/i.test(err.message || '');
}
