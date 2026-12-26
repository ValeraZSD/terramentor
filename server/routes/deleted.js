// /api/deleted: Recently deleted. Deleted rows stay in the library until removed for
// good here (server/softDelete.js).
import db from '../database.js';
import { CONTENT_TABLES, emptyDeleted, listDeleted, purge, restore } from '../softDelete.js';
import { logActivity } from '../activityLog.js';
import { apiError, keyed, sendError } from '../clientError.js';
import { scheduleNodeSync } from '../nodeEmbeddings.js';
import { healDocuments } from '../embeddings.js';
import { resumeRestoredRecovery } from '../pdfRecovery.js';
import { sweepChatPhotos } from '../chatPhotos.js';
import { rejoinCoverSet, rejoinCoverSetsUnder } from '../coverCards.js';
import { MAX_COVERS } from '../pictureCovers.js';
import { routeTable } from './routeTable.js';

const app = routeTable('deleted');

// A course or topic removed for good takes its chats (ON DELETE CASCADE), so
// the photos their answers showed go now, not at the next start.
const freeChatPhotos = () => {
    try { sweepChatPhotos(); } catch (e) { console.error('[deleted] could not free chat photos:', e.message); }
};

/** `{ table, id }` from the path, or null when either is not one this list holds. */
function target(req) {
    const table = String(req.params.table || '');
    const id = Number(req.params.id);
    if (!CONTENT_TABLES.includes(table) || !Number.isInteger(id) || id <= 0) return null;
    return { table, id };
}

app.get('/api/deleted', (_req, res) => {
    res.json({ items: listDeleted() });
});

app.post('/api/deleted/:table/:id/restore', (req, res) => {
    const t = target(req);
    if (!t) return res.status(400).json(apiError('Nothing of that kind can be restored.'));
    let out;
    try {
        // A picture's cards come back onto its drawing of today, or not at all.
        out = db.transaction(() => {
            const back = restore(t.table, t.id);
            if (t.table === 'flashcards' && !back.refused) rejoinCoverSet(back.ids);
            if (t.table === 'nodes' && !back.refused) rejoinCoverSetsUnder(t.id);
            return back;
        })();
    } catch (err) { return sendError(res, err); }
    if (out.refused === 'picture_full') return res.status(409).json(keyed('A picture can have at most {{max}} covered parts.', { max: MAX_COVERS }));
    if (out.refused === 'parent_deleted') {
        return res.status(409).json({ ...keyed('What it was in is deleted too. Restore that first.'), code: 'parent_deleted' });
    }
    if (out.refused) return res.status(404).json(keyed('That is not in Recently deleted.'));
    if (t.table === 'projects' || t.table === 'nodes') {
        scheduleNodeSync();
        // Files that came back with it: the indexing and recovery a delete held.
        healDocuments();
        resumeRestoredRecovery();
    }
    logActivity({
        area: 'project', event: 'item.restored',
        projectId: t.table === 'projects' ? t.id : undefined,
        detail: `${t.table} · ${out.restored} row(s)`,
    });
    res.json({ restored: out.restored });
});

app.delete('/api/deleted/:table/:id', (req, res) => {
    const t = target(req);
    if (!t) return res.status(400).json(apiError('Nothing of that kind can be removed here.'));
    // Only a row the list offers: one taken along comes back with its parent.
    const out = purge(t.table, t.id, { listed: true });
    if (out.refused) return res.status(404).json(keyed('That is not in Recently deleted.'));
    if (t.table === 'projects' || t.table === 'nodes') { scheduleNodeSync(); freeChatPhotos(); }
    logActivity({ area: 'project', event: 'item.purged', level: 'warn', detail: `${t.table} · ${out.docs} document(s)` });
    res.json({ removed: true });
});

app.delete('/api/deleted', (req, res) => {
    // `upTo`: the newest delete the learner was shown; anything later stays.
    const upTo = typeof req.query.upTo === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(req.query.upTo) ? req.query.upTo : null;
    if (req.query.upTo !== undefined && !upTo) return res.status(400).json(apiError('upTo must be an ISO timestamp.'));
    const removed = emptyDeleted({ upTo });
    if (removed) { scheduleNodeSync(); freeChatPhotos(); }
    logActivity({ area: 'project', event: 'deleted.emptied', level: 'warn', detail: `${removed} item(s)` });
    res.json({ removed });
});

export const routes = app.takeRoutes();
