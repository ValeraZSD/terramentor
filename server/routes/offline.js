// /api/projects/:id/offline: one course for a device to take along
// (server/offlineCopy.js).
import { offlineCopy } from '../offlineCopy.js';
import { routeTable } from './routeTable.js';
import { errorBody, keyed } from '../clientError.js';

const app = routeTable('offline');

app.get('/api/projects/:id/offline', (req, res) => {
    try {
        const made = offlineCopy(Number(req.params.id));
        if (!made) return res.status(404).json(keyed('Course not found'));
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('ETag', made.tag);
        // A device asks after every connection: the course it has is most often this one.
        if (req.get('If-None-Match') === made.tag) return res.status(304).end();
        res.locals.sayLength = true;
        // So that the download says how far it is from its first bytes on.
        res.setHeader('X-Files-Length', String(made.filesBytes));
        res.json(made.copy);
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

export const routes = app.takeRoutes();
