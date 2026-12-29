// Changing which parts of its files a course teaches (server/courseParts.js).
import { routeTable } from './routeTable.js';
import { applyParts, courseParts, hasCourseParts, planParts } from '../courseParts.js';
import { errorBody } from '../clientError.js';
import { answerRefused } from '../modelPermission.js';

const app = routeTable('courseParts');

/** @param {(id: number, body: any) => unknown} run @returns {import('express').RequestHandler} */
const handle = (run) => async (req, res) => {
    try {
        res.json(await run(Number(req.params.id) || 0, req.body ?? {}));
    } catch (e) {
        const err = /** @type {any} */ (e);
        if (err?.modelPermission) return void answerRefused(res, err.messageKey);
        // A preview that no longer holds comes back with the new one.
        const status = Number(err?.status) || 500;
        res.status(status).json({ ...errorBody(err, status), ...(err?.preview ? { preview: err.preview } : {}), ...(err?.reason ? { reason: err.reason } : {}) });
    }
};

app.get('/api/projects/:id/has-parts', handle((id) => ({ files: hasCourseParts(id) })));
app.get('/api/projects/:id/parts', handle((id) => courseParts(id)));
app.post('/api/projects/:id/parts/preview', handle((id, body) => planParts(id, body.picked)));
app.post('/api/projects/:id/parts/apply', handle((id, body) => applyParts(id, body.picked, body.stamp)));

export const routes = app.takeRoutes();
