// server/activityLog.js — the local record of what the app did.
//
// Model calls, background jobs and migrations are appended as rows; Settings → Library &
// about shows the tail and offers the file.
//
// No learner content, ever (see the table comment in database.js). Writers pass an area,
// a verb, an optional duration and a short technical `detail`; ids travel as ids.
// `sanitizeDetail` is the backstop, not the policy.
//
// Writing is synchronous and wrapped so a logging failure never takes down what is being
// logged. Retention is a row cap, trimmed amortised: the table is a ring buffer, not an
// archive.

import db from './database.js';

export const MAX_ROWS = Number(process.env.ACTIVITY_LOG_MAX) || 20000;

/** Trim every N inserts rather than on each one: a DELETE with a subquery per
 *  row would cost more than everything being logged. */
const TRIM_EVERY = 250;

/** Longest `detail` kept. A provider's error body can be a page of HTML. */
const DETAIL_MAX = 400;

const LEVELS = new Set(['info', 'warn', 'error']);

let sinceTrim = 0;
let enabled = null; // resolved lazily from settings, cached until invalidated

function readEnabledSetting() {
    try {
        const row = db.prepare(`SELECT value FROM settings WHERE key = 'activity_log_enabled'`).get();
        // Absent means ON: a diagnostic that has to be switched on before the
        // thing you are diagnosing happens has already missed it.
        return !row || row.value !== 'false';
    } catch {
        return true;
    }
}

/** Called by the settings route when the switch is flipped. */
export function invalidateActivityLogSetting() {
    enabled = null;
}

export function activityLogEnabled() {
    if (enabled === null) enabled = readEnabledSetting();
    return enabled;
}

/**
 * Last-line defence for `detail`: one line, bounded, no control bytes. It cannot
 * tell a title from a model id; the guarantee comes from the call sites. It
 * stops huge error bodies and stray newlines breaking the per-line export.
 */
export function sanitizeDetail(value) {
    if (value == null) return null;
    const flat = String(value).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    if (!flat) return null;
    return flat.length > DETAIL_MAX ? `${flat.slice(0, DETAIL_MAX - 1)}…` : flat;
}

/** What a failure WAS, never its message: see server/failureFacts.js. */
export { failureFacts } from './failureFacts.js';

const insert = () => db.prepare(`
    INSERT INTO activity_log (at, level, area, event, detail, ms, project_id, node_id)
    VALUES (@at, @level, @area, @event, @detail, @ms, @projectId, @nodeId)
`);

let insertStmt = null;

/**
 * Append one event. Never throws, never blocks, returns nothing worth checking.
 *
 * @param {object} e
 * @param {string} e.area    which part of the app — ai | task | project | vault | server | feed | deck
 * @param {string} e.event   a short verb, machine-readable: 'ai.request', 'task.failed', 'project.created'
 * @param {'info'|'warn'|'error'} [e.level]
 * @param {string} [e.detail] ONE short technical line. No titles, prompts or output.
 * @param {number} [e.ms]     how long it took, where that is a fact and not an estimate
 * @param {number} [e.projectId]
 * @param {number} [e.nodeId]
 */
export function logActivity(e) {
    try {
        if (!e || !e.area || !e.event) return;
        if (!activityLogEnabled()) return;
        if (!insertStmt) insertStmt = insert();
        insertStmt.run({
            at: new Date().toISOString(),
            level: LEVELS.has(e.level) ? e.level : 'info',
            area: String(e.area).slice(0, 32),
            event: String(e.event).slice(0, 64),
            detail: sanitizeDetail(e.detail),
            ms: Number.isFinite(e.ms) ? Math.round(e.ms) : null,
            projectId: Number.isFinite(e.projectId) ? e.projectId : null,
            nodeId: Number.isFinite(e.nodeId) ? e.nodeId : null,
        });
        if (++sinceTrim >= TRIM_EVERY) {
            sinceTrim = 0;
            trimActivityLog();
        }
    } catch { /* a log that can break the app is worse than no log */ }
}

/**
 * One row when a saved key changes: `key.added`, `key.replaced` or
 * `key.removed`. The values are compared here and go no further; `detail` names
 * WHICH key from a closed set (`connection=3 kind=openrouter`, `search=brave`),
 * never any part of it. Nothing is written when the key did not change.
 *
 * @param {{ before: string, after: string, detail: string }} change
 */
export function logKeyChange({ before, after, detail }) {
    const had = !!before, has = !!after;
    const verb = !had && has ? 'added' : had && !has ? 'removed' : had && before !== after ? 'replaced' : null;
    if (verb) logActivity({ area: 'ai', event: `key.${verb}`, detail });
}

/** Drop everything older than the newest MAX_ROWS rows. */
export function trimActivityLog() {
    try {
        db.prepare(`
            DELETE FROM activity_log
            WHERE id <= (SELECT MAX(id) FROM activity_log) - ?
        `).run(MAX_ROWS);
    } catch { /* housekeeping */ }
}

/**
 * The tail, newest first, for the panel.
 *
 * `project_id` is resolved to a name here, on the way to the screen, and never
 * stored: the file a user might send must not carry it. A deleted project
 * resolves to nothing.
 */
export function readActivity({ limit = 50, level = null, area = null, before = null } = {}) {
    const where = [];
    const params = {};
    if (level === 'problems') where.push(`a.level IN ('warn','error')`);
    else if (level && LEVELS.has(level)) { where.push('a.level = @level'); params.level = level; }
    if (area) { where.push('a.area = @area'); params.area = area; }
    if (before) { where.push('a.id < @before'); params.before = before; }
    params.limit = Math.min(Math.max(Number(limit) || 50, 1), 500);
    const rows = db.prepare(`
        SELECT a.id, a.at, a.level, a.area, a.event, a.detail, a.ms, a.project_id, a.node_id,
               p.name AS project_title
        FROM activity_log a
        LEFT JOIN live_projects p ON p.id = a.project_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY a.id DESC
        LIMIT @limit
    `).all(params);
    return rows.map(r => ({
        id: r.id,
        at: r.at,
        level: r.level,
        area: r.area,
        event: r.event,
        detail: r.detail,
        ms: r.ms,
        projectId: r.project_id,
        nodeId: r.node_id,
        projectTitle: r.project_title || null,
    }));
}

export function activityStats() {
    try {
        const row = db.prepare(`
            SELECT COUNT(*) AS rows, MIN(at) AS oldest, MAX(at) AS newest,
                   SUM(CASE WHEN level IN ('warn','error') THEN 1 ELSE 0 END) AS problems
            FROM activity_log
        `).get();
        return {
            rows: row?.rows || 0,
            problems: row?.problems || 0,
            oldest: row?.oldest || null,
            newest: row?.newest || null,
            max: MAX_ROWS,
            enabled: activityLogEnabled(),
        };
    } catch {
        return { rows: 0, problems: 0, oldest: null, newest: null, max: MAX_ROWS, enabled: activityLogEnabled() };
    }
}

/**
 * The whole log as text, oldest first, one event per line. Plain text, not
 * JSON, because people and coding agents read it; columns are fixed-width so
 * diffs line up. Streamed in pages so a full table is not built into one array
 * in memory.
 */
export function* streamActivityLog({ pageSize = 1000, now = Date.now(), preamble = [] } = {}) {
    const stats = activityStats();
    yield `# Terramentor activity log — ${stats.rows} event(s)\n`;
    yield `# exported ${new Date(now).toISOString()}\n`;
    yield '# No topic titles, prompts, notes, answers or model output are in this file: the summary is counts, the events are what the software did.\n';
    // `#` lines between the header and the events: the study summary
    // (server/studySummary.js), which this module never reads or writes.
    for (const line of preamble) yield line;
    yield '# time                     level area     event                detail\n';
    const page = db.prepare(`
        SELECT id, at, level, area, event, detail, ms, project_id, node_id
        FROM activity_log WHERE id > ? ORDER BY id ASC LIMIT ?
    `);
    let after = 0;
    for (;;) {
        const rows = page.all(after, pageSize);
        if (!rows.length) return;
        let chunk = '';
        for (const r of rows) {
            const bits = [];
            if (r.ms != null) bits.push(`${r.ms}ms`);
            if (r.project_id != null) bits.push(`project=${r.project_id}`);
            if (r.node_id != null) bits.push(`node=${r.node_id}`);
            if (r.detail) bits.push(r.detail);
            chunk += `${r.at} ${r.level.padEnd(5)} ${String(r.area).padEnd(8)} ${String(r.event).padEnd(20)} ${bits.join(' · ')}\n`;
            after = r.id;
        }
        yield chunk;
    }
}

export function clearActivityLog() {
    try {
        db.exec('DELETE FROM activity_log');
        return true;
    } catch {
        return false;
    }
}
