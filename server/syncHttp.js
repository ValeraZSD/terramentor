// server/syncHttp.js — a desktop's line to its master over HTTP: the object
// syncDevice.js `syncRound` and syncFiles.js `fileRound` call (`hello`,
// `push`, `pull`, `files`, `put`, `get`), plus connecting, "anything new?",
// the account's storage and computers, the first connection's counts and
// disconnecting.
// The routes and their answers are the contract both a self-hosted copy of
// this app (server/routes/sync.js) and the site's front desk serve.
//
// Every failure is a `SyncHttpError` with a `kind` the driver (syncDriver.js)
// acts on, never shown raw:
//   offline        no answer at all (no network, the name does not resolve, a timeout)
//   later          408, 429, 502, 503, 504: try again later (`retryAfterMs` when the master
//                  said); 408 is the site giving up on a body that came in too slowly
//   not_connected  401: this computer's key was removed; never retried
//   failed         anything else: a refusal the master gave, or an answer that is no answer
//
// A push carries a request id (a uuid), and a push whose answer did not come
// back is sent again with the same id, so the master answers it from what it
// stored instead of judging the lines twice. One line larger than the push cap
// (a long lesson or document text) goes alone (`?alone=1`), which the front
// desk lets through at a larger size; refused as too large there, it stays on
// this computer (`too_large` in the kept list). A master whose library is full
// (507) holds every line, as `over_plan` does: nothing is lost, they go later.

import { randomUUID } from 'node:crypto';
import { FILE_PART_BYTES, MAX_PUSH_BYTES } from './syncProtocol.js';
import { DECLARATION_DIGESTS, WIRE_PROTOCOL } from './syncWire.js';

export class SyncHttpError extends Error {
    constructor(kind, message, { status = null, retryAfterMs = null, refused = null } = {}) {
        super(message);
        this.kind = kind;
        this.status = status;
        this.retryAfterMs = retryAfterMs;
        this.refused = refused;
    }
}

const LATER = new Set([408, 429, 502, 503, 504]);
const TIMEOUT_MS = 60_000;
/**
 * The most bytes an answer may have, unpacked: a server gone wrong must not
 * fill this computer's memory. Rows (a push's or a pull's) come 2 MB a page,
 * but one row may be larger, up to a document's 50 million characters
 * (syncWire.js); everything else is a few numbers or names.
 */
const MAX_ROWS_ANSWER = 256 * 1_048_576;
const MAX_ANSWER = 4 * 1_048_576;

/** The master's address as the app keeps it: an origin, https unless it is this computer. */
export function masterOrigin(input) {
    let raw = String(input ?? '').trim();
    if (!raw) return null;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
    let u;
    try { u = new URL(raw); } catch { return null; }
    if (u.username || u.password) return null;
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (local || process.env.TERRAMENTOR_SYNC_ALLOW_HTTP === '1'))) return null;
    return u.origin;
}

function retryAfterOf(res) {
    const v = res.headers.get('retry-after');
    if (!v) return null;
    const s = Number(v);
    if (Number.isFinite(s)) return Math.max(0, Math.min(3_600_000, s * 1000));
    const at = Date.parse(v);
    return Number.isFinite(at) ? Math.max(0, Math.min(3_600_000, at - Date.now())) : null;
}

/**
 * @param {{ url: string, key?: string | null, fetch?: typeof fetch, timeoutMs?: number, stop?: () => boolean, signal?: AbortSignal | null, notice?: (what: string) => void }} opts
 *   `stop` is asked before every request: true ends the round there (a disconnect waits for it);
 *   `signal` ends the request in flight too.
 *   `notice` hears what the master held (`library_full`), for the Sync screen.
 */
export function httpMaster({ url, key = null, fetch: fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS, stop = () => false, signal = null, notice = () => {} }) {
    const origin = masterOrigin(url);
    if (!origin) throw new SyncHttpError('failed', 'not a master address');

    async function call(method, path, { json = undefined, bytes = undefined, query = null, auth = true, raw = false, most = MAX_ANSWER } = {}) {
        const stopped = () => stop() || !!signal?.aborted;
        if (stopped()) throw new SyncHttpError('stopped', 'sync was stopped');
        const u = new URL(path, origin);
        if (query) for (const [k, v] of Object.entries(query)) u.searchParams.set(k, String(v));
        const headers = { accept: 'application/json' };
        if (auth) {
            if (!key) throw new SyncHttpError('not_connected', 'this computer is not connected');
            headers.authorization = `Bearer ${key}`;
        }
        let body;
        if (json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
        else if (bytes !== undefined) { headers['content-type'] = 'application/octet-stream'; body = bytes; }
        let res;
        try {
            const timeout = AbortSignal.timeout(timeoutMs);
            res = await fetchImpl(u, { method, headers, body, redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
        } catch (err) {
            if (stopped()) throw new SyncHttpError('stopped', 'sync was stopped');
            throw new SyncHttpError('offline', `no answer from ${origin}: ${err?.cause?.code || err?.name || err?.message || 'unknown'}`);
        }
        const type = res.headers.get('content-type') || '';
        // The body can still fail on the way after the headers came: that is
        // no answer (`offline`, so a push goes again under its own request
        // id), not an answer that could not be read (`failed`).
        const finish = async (read) => {
            try { return await read(); } catch (err) {
                if (stopped()) throw new SyncHttpError('stopped', 'sync was stopped');
                throw new SyncHttpError('offline', `the answer from ${origin} broke off: ${err?.cause?.code || err?.name || err?.message || 'unknown'}`);
            }
        };
        const readBody = async (max) => {
            const parts = [];
            let size = 0;
            // Leaving the loop ends the answer on the way too.
            for await (const part of res.body ?? []) {
                size += part.byteLength;
                if (size > max) return null;
                parts.push(part);
            }
            return Buffer.concat(parts, size);
        };
        const whole = async (max) => {
            const body = await finish(() => readBody(max));
            if (!body) throw new SyncHttpError('failed', `an answer larger than ${max} bytes`, { status: res.status });
            return body;
        };
        // As `res.text()` reads it: UTF-8, without the mark a file may begin with.
        const parsed = (bytes) => { try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { return null; } };
        // A refusal's body only names it; one that broke off still is that refusal.
        const refusalBody = async () => { try { return parsed(await readBody(MAX_ANSWER)); } catch { return null; } };
        if (res.status === 401) throw new SyncHttpError('not_connected', 'this computer is no longer connected', { status: 401 });
        if (LATER.has(res.status)) throw new SyncHttpError('later', `the master asked to come back later (${res.status})`, { status: res.status, retryAfterMs: retryAfterOf(res) });
        if (res.status === 413) {
            const b = await refusalBody();
            throw new SyncHttpError('too_large', 'the master refused a request as too large', { status: 413, refused: b?.refused ?? 'too_large' });
        }
        if (res.status === 507) {
            await refusalBody();
            throw new SyncHttpError('library_full', 'the library on the master is full', { status: 507, refused: 'library_full' });
        }
        if (raw && res.ok && !type.includes('application/json')) {
            const size = Number(res.headers.get('x-sync-size'));
            return { size: Number.isSafeInteger(size) ? size : null, data: await whole(FILE_PART_BYTES) };
        }
        const b = parsed(await whole(most));
        if (res.status === 204) return {};
        if (!res.ok) {
            throw new SyncHttpError('failed', b?.error || b?.detail || `the master answered ${res.status}`, { status: res.status, refused: b?.refused ?? null });
        }
        if (b === null || typeof b !== 'object') throw new SyncHttpError('failed', 'the master gave no answer it could read', { status: res.status });
        return b;
    }

    /** A push, sent again with the same request id while its answer is lost (at most three tries). */
    async function push(req) {
        const body = { ...req, request: randomUUID() };
        // In UTF-8 bytes, as the front desk measures the body (syncDevice.js `batches`).
        const alone = Array.isArray(req.lines) && req.lines.length === 1 && Buffer.byteLength(JSON.stringify(req.lines[0]), 'utf8') > MAX_PUSH_BYTES;
        for (let tries = 1; ; tries++) {
            try {
                return await call('POST', '/api/sync/push', { json: body, query: alone ? { alone: 1 } : null, most: MAX_ROWS_ANSWER });
            } catch (err) {
                if (err.kind === 'too_large' && req.lines.length === 1) {
                    return { answers: [{ s: 'refused', reason: 'too_large', seq: null, row: null, detail: 'larger than the master takes' }] };
                }
                if (err.kind === 'library_full') {
                    notice('library_full');
                    return { answers: req.lines.map(() => ({ s: 'refused', reason: 'library_full', seq: null })) };
                }
                if (tries >= 3 || !['offline', 'later'].includes(err.kind)) throw err;
                await new Promise(r => setTimeout(r, Math.min(err.retryAfterMs ?? 1000 * tries, 5000)));
            }
        }
    }

    return {
        origin,
        hello: (req) => call('POST', '/api/sync/hello', { json: req }),
        push,
        pull: (req) => call('POST', '/api/sync/pull', { json: req, most: MAX_ROWS_ANSWER }),
        files: (req) => call('POST', '/api/sync/files', { json: req }),
        async put(req, data) {
            try {
                return await call('PUT', '/api/sync/file', {
                    bytes: data, query: { protocol: req.protocol, device: req.device, store: req.store, hash: req.hash, size: req.size, offset: req.offset },
                });
            } catch (err) {
                if (err.kind === 'library_full') { notice('library_full'); return { refused: 'library_full' }; }
                throw err;
            }
        },
        get: (req) => call('GET', '/api/sync/file', {
            raw: true, query: { protocol: req.protocol, device: req.device, store: req.store, hash: req.hash, offset: req.offset },
        }),
        news: (device) => call('GET', '/api/sync/news', { query: { device } }),
        account: () => call('GET', '/api/sync/account'),
        computers: () => call('GET', '/api/sync/computers'),
        summary: () => call('GET', '/api/sync/summary'),
        // `master`: the id the person's counts came with (summary), when the master gave one.
        replace: (device, master = null) => call('POST', '/api/sync/replace', {
            json: { protocol: WIRE_PROTOCOL, digest: DECLARATION_DIGESTS[WIRE_PROTOCOL], device, ...(master ? { master } : {}) },
        }),
        disconnect: () => call('POST', '/api/sync/disconnect', { json: {} }),
        claim: (body) => call('POST', '/api/sync/connect/claim', { json: body, auth: false }),
    };
}
