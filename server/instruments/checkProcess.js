// server/instruments/checkProcess.js — the instrument child process, started
// by runner.js through `runIsolated`. It runs a model-written instrument in
// the QuickJS sandbox and draws its pictures (facts.js), so neither ever runs
// on the server's thread: the child has its own heap ceiling and wall clock,
// starts with an environment holding no keys or paths, serves one request
// and exits.

import { serveIsolated } from '../isolatedProcess.js';
import { gatherFacts, renderRequested } from './facts.js';

serveIsolated(async ({ op, ...input }) => {
    if (op === 'facts') return gatherFacts(input);
    if (op === 'render') {
        const items = await renderRequested(input);
        return { items, rssMb: Math.round((process.memoryUsage.rss() / 1024 / 1024) * 10) / 10 };
    }
    throw new Error(`unknown instrument request ${JSON.stringify(op)}`);
});
