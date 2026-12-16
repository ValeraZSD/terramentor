// The server's link to the screen teacher's Windows helper: one child process,
// talked to over its standard input and output (server/live/helperProtocol.js
// says what may pass). The helper opens no port and listens on nothing, so
// this link is the only way to reach it, and only the routes that check the
// request came from this computer, with the owner proof, use it
// (server/routes/live.js).
//
// It starts with the system's own variables and nothing of the server's
// (a provider key in the environment never reaches it), hidden, and is asked
// to quit, then killed if it does not, when the server lets go of it.

import { spawn as nodeSpawn } from 'node:child_process';
import { MAX_LINE_FROM_HELPER, lineToHelper, readHelperLine } from './helperProtocol.js';

/** How long a helper asked to quit may take before it is killed. */
const STOP_GRACE_MS = 2000;
/** The variables the helper needs from Windows itself; nothing else is passed on. */
const SYSTEM_VARIABLES = ['SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'TEMP', 'TMP'];
/** Kinds that answer a question; any other is news for the session. */
const ANSWERS = new Set(['windows', 'watching', 'marked', 'error']);

/** Runs `fn` after `ms` without keeping the process up; returns the call that cancels it. */
const runLater = (/** @type {() => void} */ fn, /** @type {number} */ ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return () => clearTimeout(t);
};

const gone = () => Object.assign(new Error('the screen teacher helper has gone'), { kind: 'gone' });

/**
 * @typedef {{
 *   ready: Promise<{ v: number, key: string | null }>,
 *   key: string | null,
 *   pid: number | undefined,
 *   alive: () => boolean,
 *   request: (t: string, fields?: Record<string, unknown>, ms?: number) => Promise<any>,
 *   send: (t: string, fields?: Record<string, unknown>) => void,
 *   stop: () => void,
 *   writeRawForTest: (line: string) => void,
 * }} HelperLink
 */

/**
 * Starts the helper and returns the link to it. `onEvent` hears every message
 * that is not an answer (a picture, a press, a window gone...) and, last,
 * `{ t: 'exit' }` when the process has gone.
 * @param {{
 *   exe: string, args?: string[],
 *   spawn?: typeof nodeSpawn,
 *   onEvent?: (e: any) => void,
 *   log?: (line: string) => void,
 *   later?: (fn: () => void, ms: number) => () => void,
 * }} opts
 * @returns {HelperLink}
 */
export function connectHelper({ exe, args = [], spawn = nodeSpawn, onEvent = () => { }, log = (s) => console.log(s), later = runLater }) {
    /** @type {Record<string, string>} */
    const env = {};
    for (const k of SYSTEM_VARIABLES) if (process.env[k] !== undefined) env[k] = /** @type {string} */ (process.env[k]);
    const child = /** @type {any} */ (spawn(exe, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env }));

    let alive = true;
    let asked = 0;
    /** @type {Map<number, { resolve: (m: any) => void, reject: (e: Error) => void, cancel: () => void }>} */
    const waiting = new Map();
    /** @type {(r: { v: number, key: string | null }) => void} */
    let readyResolve = () => { };
    /** @type {(e: Error) => void} */
    let readyReject = () => { };
    const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    ready.catch(() => { });

    /** @type {HelperLink} */
    const link = {
        ready, key: null, pid: child.pid,
        alive: () => alive,
        request, send, stop,
        writeRawForTest: (line) => { if (alive) child.stdin.write(line); },
    };

    /** @param {string} line */
    function take(line) {
        if (!line.trim()) return;
        const r = readHelperLine(line);
        if (r.refused !== undefined) { log(`[live-helper] refused a line: ${r.refused}`); return; }
        const m = r.msg;
        if (m.t === 'ready') {
            link.key = m.key;
            readyResolve({ v: m.v, key: m.key });
            return;
        }
        if (ANSWERS.has(m.t) && m.re != null) {
            const w = waiting.get(m.re);
            // An answer to a question nobody is waiting for (given up on, or never asked) is dropped. The
            // helper failing at a question is an error for whoever asked, not an answer with nothing in it.
            if (w) {
                waiting.delete(m.re);
                w.cancel();
                if (m.t === 'error') w.reject(Object.assign(new Error(`the screen teacher helper failed: ${m.why}`), { kind: 'failed' }));
                else w.resolve(m);
            }
            return;
        }
        onEvent(m);
    }

    // Lines, joined across reads; one past the limit is dropped whole, without losing the next.
    /** @type {Buffer[]} */
    let parts = [];
    let size = 0;
    let dropping = false;
    child.stdout.on('data', (/** @type {Buffer} */ chunk) => {
        let from = 0;
        for (; ;) {
            const nl = chunk.indexOf(10, from);
            const piece = chunk.subarray(from, nl < 0 ? chunk.length : nl);
            if (!dropping) {
                size += piece.length;
                if (size > MAX_LINE_FROM_HELPER) { dropping = true; parts = []; } else parts.push(piece);
            }
            if (nl < 0) return;
            if (dropping) log(`[live-helper] dropped a line longer than ${MAX_LINE_FROM_HELPER / (1024 * 1024)} MB`);
            else take(Buffer.concat(parts).toString('utf8'));
            parts = []; size = 0; dropping = false;
            from = nl + 1;
        }
    });
    // The helper's own notes (kinds, counts and reasons; never a title or the words on a window).
    let errText = '';
    child.stderr.on('data', (/** @type {Buffer} */ chunk) => {
        errText += chunk.toString('utf8');
        let i;
        while ((i = errText.indexOf('\n')) >= 0) {
            const line = errText.slice(0, i).trim();
            errText = errText.slice(i + 1);
            if (line) log(`[live-helper] ${line.slice(0, 300)}`);
        }
        if (errText.length > 4096) errText = '';
    });
    child.stdin.on('error', () => { });

    const ended = (/** @type {unknown} */ code) => {
        if (!alive) return;
        alive = false;
        for (const w of waiting.values()) { w.cancel(); w.reject(gone()); }
        waiting.clear();
        readyReject(gone());
        onEvent({ t: 'exit', code: typeof code === 'number' ? code : null });
    };
    child.on('exit', ended);
    child.on('error', (/** @type {any} */ err) => {
        log(`[live-helper] could not run: ${err?.code || err?.message || err}`);
        ended(null);
    });

    /** @param {string} t @param {Record<string, unknown>} [fields] */
    function send(t, fields = {}) {
        const line = lineToHelper(t, fields);
        if (!alive) throw gone();
        child.stdin.write(line);
    }

    /**
     * A question; resolves with its answer, or rejects with `kind` 'timeout'
     * after `ms`, 'failed' if the helper answers that it failed at it, or
     * 'gone' if the helper exits first.
     * @param {string} t @param {Record<string, unknown>} [fields] @param {number} [ms]
     */
    function request(t, fields = {}, ms = 5000) {
        return new Promise((resolve, reject) => {
            const q = ++asked;
            let line;
            try { line = lineToHelper(t, { ...fields, q }); } catch (e) { reject(e); return; }
            if (!alive) { reject(gone()); return; }
            const cancel = later(() => {
                if (waiting.delete(q)) reject(Object.assign(new Error(`the screen teacher helper did not answer "${t}" in time`), { kind: 'timeout' }));
            }, ms);
            waiting.set(q, { resolve, reject, cancel });
            child.stdin.write(line);
        });
    }

    function stop() {
        if (!alive) return;
        try { child.stdin.write(lineToHelper('quit')); } catch { }
        try { child.stdin.end(); } catch { }
        later(() => { if (alive) { try { child.kill(); } catch { } } }, STOP_GRACE_MS);
    }

    return link;
}
