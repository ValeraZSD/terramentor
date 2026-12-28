// /api/atlas and the topic-similarity routes built on the same vectors.
import db from '../database.js';
import { MIN_SIMILARITY, searchNodesSemantic, similarNodes } from '../nodeEmbeddings.js';
import { applyTransfer, computeTransfer, getTransferInfo } from '../masteryTransfer.js';
import { buildAtlas, drawnRegionSignatures, invalidateAtlas, redrawAtlas } from '../atlas.js';
import { mapArrivals } from '../atlasArrivals.js';
import { clearRegionName, regionNameStats, setRegionName, validateUserName } from '../regionNaming.js';
import { getGateConfig } from '../settingsStore.js';
import { routeTable } from './routeTable.js';
import { apiError, errorBody, k, keyed, sendError } from '../clientError.js';

const app = routeTable('atlas');

// Never 500s on a missing topic space: an unmapped library is a legitimate
// state (no embedding model), and the client renders `available:false` with
// `reason` as an explanation rather than an error.
app.get('/api/atlas', async (req, res) => {
    try {
        const raw = Number(req.query.similarity);
        const atlas = await buildAtlas({
            regionSimilarity: Number.isFinite(raw) ? Math.max(0.5, Math.min(0.95, raw)) : undefined,
            includeArchived: req.query.archived === 'true',
            refresh: req.query.refresh === 'true',
            names: req.query.names !== 'false',
        });
        res.json(atlas);
    } catch (err) {
        console.error('[Atlas] Error:', err.message);
        res.status(500).json(errorBody(err));
    }
});

// Lay the whole map out again. Only ever on the learner's word: every place moves, and the
// map otherwise keeps them (server/mapPlaces.js). Answers with the new map.
app.post('/api/atlas/redraw', async (req, res) => {
    try {
        res.json(await redrawAtlas({ press: String(req.body?.press ?? '').slice(0, 64) }));
    } catch (err) {
        if (err.status !== 409) console.error('[Atlas] Error:', err.message);
        sendError(res, err);
    }
});

// A course that is being written takes its places on the map (server/atlasArrivals.js).
app.post('/api/atlas/arrivals', async (req, res) => {
    try {
        const projectId = Number(req.body?.projectId);
        if (!Number.isInteger(projectId) || projectId < 1) return res.status(400).json(apiError('projectId is required'));
        if (!db.prepare('SELECT 1 FROM live_projects projects WHERE id = ?').get(projectId)) return res.status(404).json(keyed('No such course'));
        res.json(await mapArrivals(projectId));
    } catch (err) {
        console.error('[Atlas] Error:', err.message);
        res.status(500).json(errorBody(err));
    }
});

// How the region naming is going, for Settings → AI & Models, where the
// naming model is chosen. It never builds the atlas (a build is seconds of
// CPU, and opening Settings is not a reason to spend them): it counts against
// the regions of the map last built, and claims no count when none has been.
app.get('/api/atlas/naming', (req, res) => {
    try {
        res.json(regionNameStats(drawnRegionSignatures()));
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// Name a region by hand. Addressed by SIGNATURE, the name cache's key: the hash of
// the topics the region started with, which stays its own while it grows.
app.put('/api/atlas/regions/:signature/name', (req, res) => {
    try {
        const signature = String(req.params.signature || '');
        if (!/^[0-9a-f]{64}$/.test(signature)) return res.status(400).json(keyed('Not a region signature.'));
        const verdict = validateUserName(req.body?.label);
        if (!verdict.ok) {
            return res.status(400).json(keyed(verdict.reason === 'empty' ? k('A region needs a name.')
                : verdict.reason === 'too-long' ? k('That name is too long for the map.')
                    : k('A region name is plain text.')));
        }
        setRegionName(signature, verdict.label, Number(req.body?.size) || null);
        // The atlas cache key ignores names, so invalidate or the rename does not show until
        // a rebuild.
        invalidateAtlas();
        res.json({ label: verdict.label, labelSource: 'user' });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// Hand a region back to the map: the medoid now, a fresh model name later.
app.delete('/api/atlas/regions/:signature/name', (req, res) => {
    try {
        const signature = String(req.params.signature || '');
        if (!/^[0-9a-f]{64}$/.test(signature)) return res.status(400).json(keyed('Not a region signature.'));
        clearRegionName(signature);
        invalidateAtlas();
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json(errorBody(err));
    }
});

// Topics that mean roughly the same thing as this one. An empty list is a
// legitimate answer (nothing similar, or no embedding model) — never an error,
// because every consumer treats neighbours as an enhancement.
app.get('/api/nodes/:id/similar', async (req, res) => {
    try {
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 8, 1), 50);
        const min = req.query.min !== undefined ? Number(req.query.min) : MIN_SIMILARITY;
        const results = await similarNodes(Number(req.params.id), {
            limit,
            minSimilarity: Number.isFinite(min) ? Math.max(0, Math.min(1, min)) : MIN_SIMILARITY,
            crossProjectOnly: req.query.crossProject === 'true',
            masteredOnly: req.query.mastered === 'true',
            threshold: getGateConfig().threshold,
        });
        res.json({ results });
    } catch (err) {
        console.error('[NodeEmbeddings/similar] Error:', err.message);
        res.status(500).json(errorBody(err));
    }
});

// Has this topic already been proven elsewhere? Returns the stored head start,
// else computes it live: one node at a time, so a single KNN is the right cost.
app.get('/api/nodes/:id/transfer', async (req, res) => {
    try {
        const nodeId = Number(req.params.id);
        const stored = getTransferInfo(nodeId);
        if (stored) return res.json({ transfer: stored });

        const gate = getGateConfig();
        // Persist it if the node is eligible, so the feed sees it without
        // waiting for the next sweep; fall back to a preview when it isn't.
        const applied = await applyTransfer(nodeId, { threshold: gate.threshold, decayDays: gate.decayDays });
        if (applied.applied) return res.json({ transfer: getTransferInfo(nodeId) });

        const preview = await computeTransfer(nodeId, { threshold: gate.threshold, decayDays: gate.decayDays });
        res.json({ transfer: preview.sources.length ? { ...preview, spent: true, at: null } : null });
    } catch (err) {
        console.error('[Transfer] Error:', err.message);
        res.status(500).json(errorBody(err));
    }
});

// Free-text search over topics ("where have I studied convolution?").
app.get('/api/nodes/search-semantic', async (req, res) => {
    try {
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 8, 1), 50);
        const results = await searchNodesSemantic(String(req.query.q || ''), {
            limit,
            projectId: req.query.projectId ? Number(req.query.projectId) : null,
        });
        res.json({ results });
    } catch (err) {
        console.error('[NodeEmbeddings/search] Error:', err.message);
        res.status(500).json(errorBody(err));
    }
});

export const routes = app.takeRoutes();
