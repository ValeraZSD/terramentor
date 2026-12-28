// /api/embeddings and /api/node-embeddings: vector status, settings and reindexing.
import {
    embeddingRefused, embeddingStats, getEmbeddingConfig, listEmbeddingModels, probeEmbedding, reindexAll, setEmbeddingSettings,
} from '../embeddings.js';
import { nodeEmbeddingStats, reindexAllNodes } from '../nodeEmbeddings.js';
import { invalidateAtlas } from '../atlas.js';
import { routeTable } from './routeTable.js';
import { errorBody, keyed } from '../clientError.js';

const app = routeTable('embeddings');

// Config, index stats and a live probe of whether an embedding model answers
// (probe cached server-side).
app.get('/api/embeddings/status', async (req, res) => {
    try {
        const config = getEmbeddingConfig();
        const stats = embeddingStats();
        const probe = req.query.probe === 'false' ? null : await probeEmbedding({ force: req.query.force === 'true' });
        res.json({ config, stats, probe, refused: embeddingRefused() });
    } catch (err) {
        console.error('[Embeddings/status] Error:', err.message);
        res.status(500).json(errorBody(err));
    }
});

// The embedding endpoint's models, never the chat list (`listEmbeddingModels`).
app.get('/api/embeddings/models', async (req, res) => {
    res.json(await listEmbeddingModels());
});

// `provider` 'auto' follows the chat provider.
app.post('/api/embeddings/settings', (req, res) => {
    const { enabled, model, provider } = req.body || {};
    const { reindexQueued } = setEmbeddingSettings({ enabled, model, provider });
    res.json({ config: getEmbeddingConfig(), ...(reindexQueued ? { reindexQueued } : {}) });
});

// Re-embed every ready document (after enabling the feature or switching model).
app.post('/api/embeddings/reindex', (req, res) => {
    if (!getEmbeddingConfig().vecAvailable)
        return res.status(400).json(keyed('sqlite-vec extension is not loaded — semantic search is unavailable on this build.'));
    res.json(reindexAll());
});

// Same shape as /api/embeddings/status without the probe: one model serves both,
// so probing twice would only swap models.
app.get('/api/node-embeddings/status', (req, res) => {
    try {
        res.json({ config: getEmbeddingConfig(), stats: nodeEmbeddingStats() });
    } catch (err) {
        console.error('[NodeEmbeddings/status] Error:', err.message);
        res.status(500).json(errorBody(err));
    }
});

app.post('/api/node-embeddings/reindex', (req, res) => {
    if (!getEmbeddingConfig().vecAvailable)
        return res.status(400).json(keyed('sqlite-vec extension is not loaded — semantic search is unavailable on this build.'));
    invalidateAtlas();   // every vector is about to be rewritten
    res.json(reindexAllNodes());
});

export const routes = app.takeRoutes();
