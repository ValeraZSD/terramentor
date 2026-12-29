// server/creationContext.js — what a creation in phases read that its project
// does not hold: the planning notes, the size the plan named, and the files'
// contents as they were mapped when dropped. A run that stops leaves it here
// (`creation_context`, one row per project), and the run that continues it asks
// the model with the same words. Gone when the course is whole.
//
// Never synced or exported: it is about one run on this computer. A course
// stopped before the table existed has no row, and is continued from its
// project and its outline alone.
import { createHash } from 'node:crypto';
import db from './database.js';

// A course can be finished by another copy of the library and arrive whole:
// nothing continues it here, so what was kept for that goes at the next start.
db.exec('DELETE FROM creation_context WHERE project_id IN (SELECT id FROM projects /* with deleted */ WHERE creation_finished = 1)');

const savePartsStmt = db.prepare("UPDATE creation_context SET parts = json_set(COALESCE(parts, '{}'), ?, json(?)) WHERE project_id = ?");

/** Tells a file's text from any other: a map's offsets hold for one text only. @param {unknown} text */
export const textMark = (text) => createHash('sha256').update(String(text || '')).digest('hex');

/** The planning notes the phase plan reads, as `planPhases` cuts them. */
export const NOTES_MAX_CHARS = 2000;

/**
 * @param {string|null} json
 * @param {any} fallback
 */
const parse = (json, fallback) => {
    try { return JSON.parse(json ?? 'null') ?? fallback; } catch { return fallback; }
};

/**
 * Start a project's row: the name and goal the notes were written for, and
 * each file's map by its document, `mark` its text (null: it had none).
 * `asked`: the learner's own words, with none the model wrote for them.
 * @param {number} projectId
 * @param {{ name: string, goal: string, asked: string, notes: string, files: { documentId: number, kind: string, mark: string|null, map: object }[] }} context
 */
export function saveCreationContext(projectId, { name, goal, asked, notes, files }) {
    db.prepare(`
        INSERT INTO creation_context (project_id, name, goal, asked, notes, files) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET name = excluded.name, goal = excluded.goal, asked = excluded.asked,
            notes = excluded.notes, files = excluded.files, size = NULL, phases = NULL, parts = NULL
    `).run(projectId, name, goal, asked, String(notes || '').slice(0, NOTES_MAX_CHARS), JSON.stringify(files || []));
}

/**
 * New notes for a goal edited after the stop; the files and the size stand,
 * the parts the learner ticked for the old goal do not.
 * @param {number} projectId
 * @param {{ name: string, goal: string, asked: string, notes: string }} context
 */
export function saveNotes(projectId, { name, goal, asked, notes }) {
    db.prepare(`
        INSERT INTO creation_context (project_id, name, goal, asked, notes) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET name = excluded.name, goal = excluded.goal, asked = excluded.asked, notes = excluded.notes,
            parts = CASE WHEN name = excluded.name AND goal = excluded.goal THEN parts ELSE json_remove(parts, '$.picked') END
    `).run(projectId, name, goal, asked, String(notes || '').slice(0, NOTES_MAX_CHARS));
}

/**
 * The size the phase plan settled on, and how many phases it wrote.
 * @param {number} projectId
 * @param {string} size
 * @param {number} phases
 */
export function saveSize(projectId, size, phases) {
    db.prepare('UPDATE creation_context SET size = ?, phases = ? WHERE project_id = ?').run(size, phases, projectId);
}

/**
 * Which parts of the files a phase, section or topic is built from: § numbers of the run's files.
 * @param {number} projectId
 * @param {number|bigint} nodeId
 * @param {number[]} ids
 */
export function saveParts(projectId, nodeId, ids) {
    savePartsStmt.run(`$."${Number(nodeId)}"`, JSON.stringify(ids), projectId);
}

/**
 * The parts the learner ticked when the run asked, for the run that continues this one.
 * @param {number} projectId
 * @param {string[]} units
 */
export function savePicked(projectId, units) {
    savePartsStmt.run('$.picked', JSON.stringify(units), projectId);
}

/**
 * What a stopped run left, or null.
 * @param {number} projectId
 * @returns {{ name: string, goal: string, asked: string|null, notes: string, size: string|null, phases: number|null,
 *     files: { documentId: number, kind: string, mark: string|null, map: object }[], parts: Record<string, number[]>, picked: string[]|null } | null}
 */
export function readCreationContext(projectId) {
    const row = /** @type {any} */ (db.prepare('SELECT name, goal, asked, notes, size, phases, files, parts FROM creation_context WHERE project_id = ?').get(projectId));
    if (!row) return null;
    const files = parse(row.files, []);
    const { picked, ...parts } = parse(row.parts, {});
    return { ...row, notes: row.notes || '', files: Array.isArray(files) ? files : [], parts, picked: Array.isArray(picked) ? picked : null };
}

/** @param {number} projectId */
export function dropCreationContext(projectId) {
    db.prepare('DELETE FROM creation_context WHERE project_id = ?').run(projectId);
}
