// The instrument child process, started by runner.js through `runIsolated`.
// It runs model-written code and draws pictures off the server's thread. It has
// its own heap ceiling and wall clock, starts with only OS environment
// variables (no keys, no app paths), serves one request and exits.

import { serveIsolated } from '../isolatedProcess.js';
import { gatherFacts, makeRequested, renderRequested } from './facts.js';

serveIsolated(async ({ op, ...input }) => {
    if (op === 'facts') return gatherFacts(input);
    if (op === 'make') return { items: await makeRequested(input) };
    if (op === 'render') {
        const items = await renderRequested(input);
        return { items, rssMb: Math.round((process.memoryUsage.rss() / 1024 / 1024) * 10) / 10 };
    }
    throw new Error(`unknown instrument request ${JSON.stringify(op)}`);
});
