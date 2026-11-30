// The AI tasks a person started, on disk while they run.
//
// The queue lives in memory (server/tasks.js), so a process that ends in the
// middle of a task (an update's restart, a crash, a closed laptop) used to
// take every trace of it along: the learner came back to an empty dock and no
// word about the course or the answer they had been waiting on. Each task a
// person started is written here when it is created and removed when it
// settles; one still here when the app starts was running (or waiting) when
// the last process ended, and is shown as stopped until it is dismissed.
//
// What is kept is what the dock and the record already show (kind, label,
// project, origin) plus the task's public meta, which is what a screen reads
// to try it again (the assistant panel's Try again reads the question and the
// conversation from it). Nothing here resumes a task: what it needs to run
// lived in the process that ended.

import db, { NOW_ISO } from './database.js';
import { questionHash } from '../src/utils/questionHash.ts';

/** How long a stopped task's record waits to be dismissed, and how many are kept. */
const KEEP_DAYS = 7;
const KEEP_MAX = 20;
/** A meta larger than this is not kept whole (the record still is): it is bookkeeping. */
const META_MAX = 16_000;

const json = (v) => {
    if (v == null) return null;
    try { return JSON.stringify(v); } catch { return null; }
};

/** How much of a question left out of a kept meta still names it (`messageHead`). */
const HEAD_CHARS = 200;
// Room held for that head, the length and the hash: 200 characters at up to six each as JSON.
const HEAD_ROOM = 1_300;

/**
 * The meta as kept: whole when it fits, else its smallest fields up to the
 * limit. A long question then costs the record its text, never the
 * conversation it belongs to; the text is never cut, because a retry is
 * matched to its stored question by the exact words (server/chatTurn.js).
 * What stays of it is its first characters, its length and a hash of the
 * whole text (`messageHead`, `messageLength`, `messageHash`, from
 * src/utils/questionHash.ts), which the assistant panel matches against the
 * conversation's unanswered last row to find the words.
 */
function keptMeta(meta) {
    const whole = json(meta);
    if (whole == null || whole.length <= META_MAX) return whole;
    if (typeof meta !== 'object' || Array.isArray(meta)) return null;
    const question = typeof meta.message === 'string' ? meta.message : null;
    const room = META_MAX - (question != null ? HEAD_ROOM : 0);
    const fields = Object.entries(meta)
        .map(([key, value]) => [key, value, json(key).length + 1 + (json(value) ?? 'null').length + 1])
        .sort((a, b) => a[2] - b[2]);
    const kept = {};
    let size = 2;
    for (const [key, value, n] of fields) {
        if (size + n > room) break;
        kept[key] = value;
        size += n;
    }
    if (question != null && !('message' in kept)) {
        kept.messageHead = question.slice(0, HEAD_CHARS);
        kept.messageLength = question.length;
        kept.messageHash = questionHash(question);
    }
    return json(kept);
}
const parse = (s) => {
    if (s == null) return null;
    try { return JSON.parse(s); } catch { return null; }
};

// The rows the last process left running or queued are its interrupted tasks,
// marked once, by `open()`, which the queue calls as the store is plugged in
// (tasks.js setTaskStore) and so before it can save any task of its own.
// Importing this module writes nothing.
const freshlyInterrupted = new Set();
let opened = false;
function sweepLeftovers() {
    if (opened) return;
    opened = true;
    try {
        db.transaction(() => {
            const left = db.prepare("SELECT id FROM ai_tasks WHERE status IN ('queued', 'running')").pluck().all();
            for (const id of left) freshlyInterrupted.add(id);
            db.prepare(`UPDATE ai_tasks SET status = 'interrupted', interrupted_at = ${NOW_ISO} WHERE status IN ('queued', 'running')`).run();
            db.prepare(`DELETE FROM ai_tasks WHERE status = 'interrupted' AND interrupted_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${KEEP_DAYS} days')`).run();
            db.prepare(`DELETE FROM ai_tasks WHERE status = 'interrupted' AND id NOT IN (
                SELECT id FROM ai_tasks WHERE status = 'interrupted' ORDER BY interrupted_at DESC, created_at DESC LIMIT ${KEEP_MAX})`).run();
        })();
    } catch (e) {
        console.error('[Tasks] Could not read the tasks the last run left (non-fatal):', e.message);
    }
}

const insertStmt = db.prepare(`
    INSERT OR REPLACE INTO ai_tasks (id, kind, label, label_key, label_params, project_id, node_id, project_name, project_color, origin, meta, status, created_at, started_at)
    VALUES (@id, @kind, @label, @labelKey, @labelParams, @projectId, @nodeId, @projectName, @projectColor, @origin, @meta, @status, @createdAt, @startedAt)
`);
const startedStmt = db.prepare("UPDATE ai_tasks SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued'");
const projectStmt = db.prepare('UPDATE ai_tasks SET project_id = ?, project_name = COALESCE(?, project_name), project_color = COALESCE(?, project_color) WHERE id = ?');
const originStmt = db.prepare('UPDATE ai_tasks SET origin = ? WHERE id = ?');
const dropStmt = db.prepare('DELETE FROM ai_tasks WHERE id = ?');
const interruptedStmt = db.prepare("SELECT * FROM ai_tasks WHERE status = 'interrupted' ORDER BY created_at");

/**
 * Where a stopped task's record leads. A course creation is started from the
 * projects page, and the record of a live one opens its run screen there; once
 * the process that ran it is gone there is no run screen, and the course itself
 * (where Continue creating is offered) is the place to go back to.
 */
function originOf(row) {
    const origin = parse(row.origin);
    if (row.kind === 'create_project' && row.project_id != null && origin?.surface === 'projects') {
        return { surface: 'project', projectId: row.project_id };
    }
    return origin;
}

export const taskStore = {
    /** Marks what the last process left running as interrupted; once per process. */
    open() { sweepLeftovers(); },
    /** A task as tasks.js holds it, written when it is created. */
    save(task) {
        insertStmt.run({
            id: task.id,
            kind: String(task.kind),
            label: task.label == null ? null : String(task.label),
            labelKey: task.labelKey ?? null,
            labelParams: json(task.labelParams),
            projectId: Number.isInteger(task.projectId) ? task.projectId : null,
            nodeId: Number.isInteger(task.nodeId) ? task.nodeId : null,
            projectName: task.projectName ?? null,
            projectColor: task.projectColor ?? null,
            origin: json(task.origin),
            meta: keptMeta(task.publicMeta),
            status: task.status === 'running' ? 'running' : 'queued',
            createdAt: task.createdAt,
            startedAt: task.startedAt ?? null,
        });
    },
    started(id, at) { startedStmt.run(at, id); },
    project(id, projectId, projectName, projectColor) {
        projectStmt.run(Number.isInteger(projectId) ? projectId : null, projectName ?? null, projectColor ?? null, id);
    },
    origin(id, origin) { originStmt.run(json(origin), id); },
    /** Settled, or a stopped task's record dismissed. */
    drop(id) { dropStmt.run(id); },
    /** Every stopped task's record, oldest first; `fresh` = stopped by the process before this one. */
    interrupted() {
        return interruptedStmt.all().map(row => ({
            id: row.id,
            kind: row.kind,
            label: row.label,
            labelKey: row.label_key,
            labelParams: parse(row.label_params),
            projectId: row.project_id,
            nodeId: row.node_id,
            projectName: row.project_name,
            projectColor: row.project_color,
            origin: originOf(row),
            meta: parse(row.meta),
            createdAt: row.created_at,
            startedAt: row.started_at,
            interruptedAt: row.interrupted_at,
            fresh: freshlyInterrupted.has(row.id),
        }));
    },
};
