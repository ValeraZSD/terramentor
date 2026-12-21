// Project row helpers shared by the route files.
import db from '../database.js';
import { apiError, keyed } from '../clientError.js';

// Prepared once: the import doors run it inside a transaction.
const nextProjectPositionStmt = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 as pos FROM live_projects projects');
const nextProjectPosition = () => nextProjectPositionStmt.get().pos;

// The project lookup every :projectId route opens with. Returns the row, or
// sends the 404 and returns null so the caller can `if (!project) return;`.
const projectByIdStmt = db.prepare('SELECT id FROM live_projects projects WHERE id = ?');
function requireProject(req, res) {
    const id = req.params.projectId ?? req.params.id;
    const project = projectByIdStmt.get(id);
    if (!project) {
        res.status(404).json(keyed('Project not found'));
        return null;
    }
    return project;
}

// The fields a create or edit stores as sent. Column types do not bound them, so
// check them here. A colour is a CSS colour and an icon a picker name; 64
// characters is room for any. Every request door asks this (create, edit,
// routes/createProject.js, routes/anki.js).
// Returns the refusal's body, or null. A missing name is the learner's (keyed);
// the rest only a program sends, so they stay English (apiError).
const PROJECT_TOKEN_MAX = 64;
function projectFieldError({ name, description, color, icon, position }) {
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) return keyed('A project needs a name');
    if (description !== undefined && description !== null && typeof description !== 'string') return apiError('description must be text');
    // Not null or blank: every reader of a project expects a colour and an
    // icon.
    for (const [label, v] of [['color', color], ['icon', icon]]) {
        if (v !== undefined && (typeof v !== 'string' || !v.trim() || v.length > PROJECT_TOKEN_MAX)) {
            return apiError(`${label} must be text of at most ${PROJECT_TOKEN_MAX} characters`);
        }
    }
    if (position !== undefined && !(Number.isSafeInteger(position) && position >= 0)) return apiError('position must be a whole number, 0 or more');
    return null;
}

export { nextProjectPosition, projectFieldError, requireProject };
