// /api/projects/:projectId/completion: the finished-project screen.
import { markCelebrated, projectCompletion } from '../completion.js';
import { completionScene } from '../completionScene.js';
import { errorBody, keyed } from '../clientError.js';
import { requireProject } from './projectRows.js';
import { routeTable } from './routeTable.js';

const app = routeTable('completion');

// Is this project finished, and what did finishing it take? (server/completion.js)
//
// Always 200 with a payload — `complete: false` is the normal answer and the
// client needs the rest of it anyway to offer the summary from the project's
// own menu after the fact.
app.get('/api/projects/:projectId/completion', (req, res) => {
    const { projectId } = req.params;
    try {
        const summary = projectCompletion(projectId);
        if (!summary) return res.status(404).json(keyed('Course not found'));
        res.json(summary);
    } catch (err) {
        console.error('[Completion] Error:', err);
        res.status(500).json(errorBody(err));
    }
});

// The walk through it, for the globe: asked for only when that is about to be drawn.
app.get('/api/projects/:projectId/completion/scene', (req, res) => {
    try {
        const scene = completionScene(req.params.projectId);
        if (!scene) return res.status(404).json(keyed('Course not found'));
        res.json(scene);
    } catch (err) {
        console.error('[Completion] Scene error:', err);
        res.status(500).json(errorBody(err));
    }
});

// "I have seen this." Stops the summary opening itself again and nothing else:
// moving a project to Completed is a decision, closing a dialog is not.
app.post('/api/projects/:projectId/completion/seen', (req, res) => {
    const { projectId } = req.params;
    if (!requireProject(req, res)) return;
    try {
        markCelebrated(projectId);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

export const routes = app.takeRoutes();
