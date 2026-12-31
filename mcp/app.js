// The MCP server's one way into the library: the running app's own HTTP API.
//
// Nothing here opens the database: a second process on the same SQLite file
// would race the app. Every call is the app's own route behind its own password
// check (server/routes/agent.js). tools/mcp-gates.mjs fails if anything mcp/
// loads reaches server/database.js.

/** Where the app listens by default (`npm run standalone`, the desktop app). */
export const DEFAULT_URL = 'http://127.0.0.1:3001';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const REQUEST_TIMEOUT_MS = 30_000;
const ERROR_CHARS = 300;
/** Where the learner finds the key (src/components/settings/sections.ts, SecuritySettings). */
const KEY_PLACE = 'Terramentor → Settings → Devices & security → API key';

/** A failure the agent's model can read and pass on: what went wrong and what to do. */
export class AppError extends Error {}

/** The app took longer than the request may wait: it is running, and may still be working on it. */
export class AppTimeout extends AppError {}

export const isLoopbackHost = (hostname) => LOOPBACK_HOSTS.has(String(hostname).toLowerCase());

/**
 * The app's origin from TERRAMENTOR_URL. Plain http only to this computer: the
 * API key rides on every request, and over http to another machine anyone on
 * the path could read it. Throws AppError with the reason.
 */
export function appOrigin(raw = DEFAULT_URL) {
    const value = String(raw || DEFAULT_URL).trim();
    let url;
    // The value is not echoed: it may carry user:password@, and this text
    // reaches the log and the agent's model.
    try { url = new URL(value); } catch { throw new AppError('TERRAMENTOR_URL is not an address: check its host and port (it looks like http://127.0.0.1:3001).'); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new AppError(`TERRAMENTOR_URL must start with http:// or https://, not ${url.protocol}`);
    }
    if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
        throw new AppError(`TERRAMENTOR_URL ${url.origin} is another computer over plain http, which would send the API key unencrypted. Use https:// for it, or run the MCP server on the computer the app runs on.`);
    }
    return url.origin;
}

/**
 * A client of one app for one caller.
 *
 * `authorization` is the whole Authorization header sent, or null. On stdio it
 * comes from TERRAMENTOR_API_KEY; on the HTTP listener it is the caller's own
 * header, never the environment's (mcp/index.js). `keyHint` words the 401
 * message per transport. `ownerHeaders` (stdio only, mcp/owner.js) returns
 * fresh owner-proof headers for each request. `ownersApp` (stdio at the default
 * address only) says whether the app there is the library's own, asked before the
 * API key goes to it.
 */
export function appClient({ origin, authorization = null, keyHint, clientName = () => null, timeZone = null, ownerHeaders = null, ownersApp = null }) {
    async function request(method, path, { query = null, body = null, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
        const url = new URL(path, origin);
        for (const [k, v] of Object.entries(query || {})) {
            if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
        }
        const headers = { Accept: 'application/json' };
        if (authorization) headers.Authorization = authorization;
        if (timeZone) headers['X-Time-Zone'] = timeZone;
        const name = clientName();
        if (name) headers['X-Agent-Client'] = String(name).replace(/[^\x20-\x7e]/g, '').slice(0, 80);
        if (body) headers['Content-Type'] = 'application/json';
        if (ownerHeaders) Object.assign(headers, await ownerHeaders(origin));

        let res;
        try {
            // An app too busy to answer this was not sent the request: false, not the timeout below.
            if (authorization && ownersApp && !await ownersApp(origin).catch((e) => { if (e?.name === 'TimeoutError') return false; throw e; })) {
                throw new AppError(`What answers at ${origin} did not show that it is the app with your library, so the API key was not sent to it. Start Terramentor and see which address it opens at, then set TERRAMENTOR_URL to that address. If the app keeps its library in a folder you picked yourself, set DATA_DIR to that folder too.`);
            }
            res = await fetch(url, {
                method, headers,
                body: body ? JSON.stringify(body) : undefined,
                // Redirects are not followed: the key would go with them.
                redirect: 'manual',
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch (err) {
            if (err instanceof AppError) throw err;
            // A request that waited out its time reached the app; it is not "not running".
            if (err?.name === 'TimeoutError') {
                throw new AppTimeout(`Terramentor at ${origin} did not answer within ${Math.round(timeoutMs / 1000)} seconds. It may still be working on it.`);
            }
            const code = err?.cause?.code || '';
            throw new AppError(`Terramentor is not running, or this MCP server could not reach it at ${origin}${code ? ` (${code})` : ''}. Start the app, or set TERRAMENTOR_URL to the address it runs on, then try again.`);
        }

        if (res.status >= 300 && res.status < 400) {
            throw new AppError(`Terramentor at ${origin} answered with a redirect, which this MCP server does not follow (the API key would go with it). Set TERRAMENTOR_URL to the address the app itself answers on.`);
        }
        const raw = await res.text();
        let data = null;
        try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
        if (res.ok && data && typeof data === 'object') return data;

        const said = data && typeof data.error === 'string' ? data.error.slice(0, ERROR_CHARS) : '';
        if (res.status === 401 && data?.launchRequired) {
            // The desktop app with no password: it answers a program on this
            // computer that can read the library's key (mcp/owner.js).
            throw new AppError(ownerHeaders
                ? `Terramentor at ${origin} answers a program on this computer only when the program can read the library's key, and this MCP server did not find that library's key. Run it as the same user as the app. If the app keeps its library in a folder you picked yourself, set DATA_DIR to that folder in this server's config (its "env"). Or set a password in Terramentor → Settings → Devices & security and use the API key: ${keyHint}`
                : `Terramentor at ${origin} has no password, and this listener cannot vouch for whoever calls it. Set a password in Terramentor → Settings → Devices & security, press Generate key in ${KEY_PLACE}, then ${keyHint}`);
        }
        if (res.status === 401 && data?.setupRequired) {
            // A library with no password answers this computer only; this one
            // reached it as another device (TERRAMENTOR_URL to another machine).
            throw new AppError(`Terramentor at ${origin} has no password yet, and it answers another device only once one is set. Set a password there, press Generate key in ${KEY_PLACE}, then ${keyHint}`);
        }
        if (res.status === 401) {
            throw new AppError(authorization
                ? `Terramentor at ${origin} refused the API key: it is wrong, or was regenerated or deleted. Copy the current key from ${KEY_PLACE}; ${keyHint}`
                : `This Terramentor library has a password, so the MCP server needs its API key. Copy it from ${KEY_PLACE} (press Generate key there if it shows none); ${keyHint}`);
        }
        if (!data) {
            throw new AppError(`Terramentor at ${origin} answered ${res.status} without data: it may be an older version without the MCP routes (update the app), or TERRAMENTOR_URL points at something else.`);
        }
        throw new AppError(said || `Terramentor at ${origin} answered ${res.status}.`);
    }

    return {
        origin,
        get: (path, query) => request('GET', path, { query }),
        // `timeoutMs` for the one call that may wait on a model: grading a
        // check's open answers (server/agentSittings.js, checkAnswerWithAI).
        post: (path, body, { timeoutMs } = {}) => request('POST', path, { body, timeoutMs }),
        put: (path, body) => request('PUT', path, { body }),
    };
}
