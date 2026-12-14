// server/fsrsOptimizerWorker.js — runs `fit` off the main thread.
// The server is single-threaded and better-sqlite3 is synchronous, so a long
// fit on the request thread would freeze every SSE stream. Safe here because
// the optimiser touches no database or model: the caller loads the sequences
// and stores the result.

import { parentPort, workerData } from 'node:worker_threads';
import { fit } from './fsrsOptimizer.js';

const { sequences, options = {} } = workerData;
try {
    const result = fit(sequences, {
        ...options,
        onProgress: (p) => parentPort.postMessage({ progress: p }),
    });
    parentPort.postMessage({ result });
} catch (err) {
    parentPort.postMessage({ error: String(err?.message || err) });
}
