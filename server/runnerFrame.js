/**
 * The document a learner's code runs behind (src/runner/).
 *
 * Code answers run in the learner's browser, never here. The page loads this
 * shell in an iframe sandboxed to `allow-scripts` alone: its origin is opaque,
 * so it shares no cookie, storage or address with the app, and the API refuses
 * its requests (originGuard turns away origin `null`). The shell runs nothing
 * it is sent. It starts ONE worker from the source the page hands it, passes
 * the runtime files (Pyodide, QuickJS) and the job across, and relays the
 * answer over a MessagePort.
 *
 * The walls are the policy below, which a blob worker inherits:
 * - `default-src 'none'` and `connect-src 'none'` refuse every address: no
 *   internet, home network or this app;
 * - script only from the inline bootstrap (by hash) and `blob:`;
 *   `'unsafe-eval'` because Pyodide evaluates its own glue,
 *   `'wasm-unsafe-eval'` to compile the runtimes. Neither reaches the page,
 *   whose policy stays `script-src 'self'`;
 * - framed only by this app, with a sandbox of its own.
 *
 * Time is the shell's job: the worker is terminated if the runtime has not
 * started within `loadMs`, or a phase (reference solution, then learner's code)
 * runs past `runMs`. Terminating stops a busy loop, wasm included, which the
 * interpreters' interrupt hooks do not reliably do. The page holds a second,
 * longer timer and removes the frame if the shell stops answering.
 *
 * No imports: the client reads the path and limits from this file too.
 */

export const RUNNER_FRAME_PATH = '/runner.html';

/**
 * How long each stage may take, in milliseconds. `loadMs` covers starting a
 * runtime (Python takes about 3 s on a desktop, longer on a phone); `runMs`
 * each phase of a job; `graceMs` is how much longer the PAGE waits than the
 * shell before it removes the frame; `maxMessages` how many messages the
 * worker may send before the shell stops it as a flood (the glue sends at
 * most four: ready, reference, learner, result).
 */
export const RUNNER_LIMITS = Object.freeze({ loadMs: 30000, runMs: 5000, graceMs: 2000, maxMessages: 8 });

// The bootstrap. Takes ONE boot message, from its parent only, with a port;
// then ONE job over that port. Every phase may only move forward, and only a
// result ends the run: whatever the worker sends after it, or out of order, is
// ignored, and an endless stream of messages ends it as a flood.
export const RUNNER_FRAME_SCRIPT = `
(function () {
    'use strict';
    var host = window.parent;
    if (host === window) return;
    var LOAD_MS = ${RUNNER_LIMITS.loadMs}, RUN_MS = ${RUNNER_LIMITS.runMs}, MAX_MESSAGES = ${RUNNER_LIMITS.maxMessages};
    var taken = false;
    function take(e) {
        if (taken || e.source !== host) return;
        var d = e.data, port = e.ports && e.ports[0];
        if (!d || typeof d !== 'object' || !d.__runnerBoot || !port) return;
        var boot = d.__runnerBoot;
        if (typeof boot.worker !== 'string') return;
        taken = true;
        window.removeEventListener('message', take);
        start(boot, port);
    }
    function start(boot, port) {
        var phase = 'load', timer = 0, count = 0, ended = false, worker = null, jobSent = false;
        var url = URL.createObjectURL(new Blob([boot.worker], { type: 'text/javascript' }));
        function end(result) {
            if (ended) return;
            ended = true;
            clearTimeout(timer);
            if (worker) { worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null; worker.terminate(); }
            URL.revokeObjectURL(url);
            port.onmessage = null;
            try { port.postMessage({ result: result, phase: phase }); } catch (err) { port.postMessage({ result: { status: 'crash' }, phase: phase }); }
            port.close();
        }
        function arm(ms) {
            clearTimeout(timer);
            timer = setTimeout(function () { end({ status: 'timeout' }); }, ms);
        }
        function advance(next) {
            var ok = (next === 'reference' && phase === 'job')
                || (next === 'learner' && (phase === 'job' || phase === 'reference'));
            if (!ok) return;
            phase = next;
            arm(RUN_MS);
            port.postMessage({ phase: next });
        }
        // A classic worker: Chromium refuses a module worker made from a blob
        // in an opaque-origin frame.
        try {
            worker = new Worker(url);
        } catch (err) {
            end({ status: 'unavailable' });
            return;
        }
        arm(LOAD_MS);
        worker.onmessage = function (m) {
            if (++count > MAX_MESSAGES) { end({ status: 'flood' }); return; }
            var d = m.data;
            if (!d || typeof d !== 'object') return;
            if (d.result && typeof d.result === 'object') {
                if (phase === 'load' || phase === 'idle') end({ status: 'unavailable', error: typeof d.result.error === 'string' ? d.result.error.slice(0, 300) : '' });
                else end(d.result);
                return;
            }
            if (d.phase === 'ready' && phase === 'load') {
                phase = 'idle';
                clearTimeout(timer);
                port.postMessage({ phase: 'ready' });
                return;
            }
            if (typeof d.phase === 'string') advance(d.phase);
        };
        worker.onerror = function (e) { if (e && e.preventDefault) e.preventDefault(); end({ status: 'crash' }); };
        worker.onmessageerror = function () { end({ status: 'crash' }); };
        port.onmessage = function (m) {
            var d = m.data;
            if (jobSent || phase !== 'idle' || !d || typeof d !== 'object' || !d.job) return;
            jobSent = true;
            phase = 'job';
            arm(RUN_MS);
            worker.postMessage({ job: d.job });
        };
        try {
            worker.postMessage({ boot: boot.payload }, boot.transfer || []);
        } catch (err) {
            end({ status: 'unavailable' });
        }
    }
    window.addEventListener('message', take);
    window.addEventListener('load', function () {
        host.postMessage({ __runnerReady: 1 }, '*');
    });
})();
`;

/**
 * The SHA-256 of `RUNNER_FRAME_SCRIPT`, base64: the only inline script the
 * policy lets run. Written out rather than computed so this file needs no
 * import; tools/code-runner-gates.mjs fails, naming the right value, when the
 * script changes and this does not, and the frame would run nothing.
 */
export const RUNNER_FRAME_SCRIPT_HASH = 'sha256-t5VIX0gNc/1Oi9KGgEE2KOhXpeeyYZQT9d+i7eA7/wI=';

export const RUNNER_FRAME_CSP = [
    "default-src 'none'",
    `script-src '${RUNNER_FRAME_SCRIPT_HASH}' 'unsafe-eval' 'wasm-unsafe-eval' blob:`,
    'worker-src blob:',
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
    'sandbox allow-scripts',
].join('; ');

export const RUNNER_FRAME_HTML = `<!doctype html><html><head><meta charset="utf-8"><title></title></head><body><script>${RUNNER_FRAME_SCRIPT}</script></body></html>`;

/**
 * Express handler: the shell, under its own policy instead of the page's.
 * @param {unknown} req
 * @param {{ setHeader(name: string, value: string): unknown, removeHeader(name: string): unknown,
 *     type(type: string): { send(body: string): unknown } }} res
 */
export function sendRunnerFrame(req, res) {
    res.setHeader('Content-Security-Policy', RUNNER_FRAME_CSP);
    res.removeHeader('Content-Security-Policy-Report-Only');
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(RUNNER_FRAME_HTML);
}
