/**
 * Who is allowed to talk to `/api`: the browser-side half of the local-first
 * promise.
 *
 * No CORS wildcard. Binding to 127.0.0.1 does not stop the learner's OWN browser
 * from reaching loopback, so any open page could read and write the whole local API
 * (the settings dump carries API keys) and `POST /api/auth/setup` to lock the owner
 * out, since first-run setup is unauthenticated. Both supported deployments are
 * same-origin: Vite proxies `/api` in dev, and standalone serves the SPA from this
 * origin.
 *
 * Three headers are checked (the third, `Sec-Fetch-Site`, at `isOwnFetch`):
 *
 *   - `Origin`: which page is asking. An unrecognised one is refused outright:
 *     without CORS headers a browser hides the ANSWER, but the request has already
 *     run.
 *   - `Host`: the DNS-rebinding guard. An attacker can point `evil.example` at
 *     127.0.0.1, making their page same-origin so the Origin check passes. Names
 *     that cannot be rebound (loopback, private LAN, tailnet) are accepted; an mDNS
 *     `.local` name can be rebound by a neighbour, so it is refused on loopback.
 *
 * No header means no browser: `curl`, `tools/*.mjs` and a Telegram bot are
 * unaffected. Anything else: `ALLOWED_ORIGINS` / `ALLOWED_HOSTS`, comma-separated.
 */

import net from 'node:net';
import os from 'node:os';
import { apiError, keyed } from './clientError.js';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

/** Comma-separated env list → lowercased Set, empty when unset. */
function envSet(name) {
    return new Set(
        String(process.env[name] || '')
            .split(',')
            .map(s => s.trim().toLowerCase())
            .filter(Boolean),
    );
}

const EXTRA_ORIGINS = envSet('ALLOWED_ORIGINS');
const EXTRA_HOSTS = envSet('ALLOWED_HOSTS');

/** Strip a `:port` and IPv6 brackets so a hostname can be classified. */
export function hostnameOf(hostHeader) {
    const raw = String(hostHeader || '').trim().toLowerCase();
    if (!raw) return '';
    if (raw.startsWith('[')) return raw.slice(0, raw.indexOf(']') + 1); // [::1]:3001 → [::1]
    const cut = raw.lastIndexOf(':');
    // A bare IPv6 literal has several colons and no port; only strip a real one.
    return cut > 0 && !raw.slice(0, cut).includes(':') ? raw.slice(0, cut) : raw;
}

/**
 * A name this machine can be legitimately reached by. Deliberately NOT a
 * general "is this a private address" test — the point is that the name cannot
 * be pointed somewhere else by whoever controls a public DNS zone.
 */
export function isLocalHostname(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h) return false;
    if (LOOPBACK.has(h)) return true;
    if (EXTRA_HOSTS.has(h)) return true;
    if (h.endsWith('.local')) return true;          // mDNS / Bonjour
    if (h.endsWith('.ts.net')) return true;         // Tailscale tailnet (`tailscale serve`)
    // The private-range checks match IP LITERALS only: `10.evil.com` starts
    // with "10." but resolves wherever the attacker says, which is the
    // rebinding the Host check refuses. net.isIP() is the gate.
    // gate: "10.1.2.3" → 4, "10.evil.com" → 0.
    if (net.isIP(h) === 4) {
        // 100.64.0.0/10: Tailscale addresses, how a phone reaches this server
        // without MagicDNS. No more rebindable than 10/8. Outbound is the
        // opposite question and stays refused (server/netSafety.js).
        return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)
            || /^127\./.test(h)                        // 127.0.0.0/8
            || /^10\./.test(h)                         // 10.0.0.0/8
            || /^192\.168\./.test(h)                   // 192.168.0.0/16
            || /^172\.(1[6-9]|2\d|3[01])\./.test(h)    // 172.16.0.0/12
            || /^169\.254\./.test(h);                  // link-local
    }
    if (net.isIP(h) === 6) {
        return h === '::1'
            || /^f[cd]/.test(h)                        // fc00::/7 — unique local
            || /^fe[89ab]/.test(h);                    // fe80::/10 — link-local
    }
    // Bracketed IPv6 literals keep their brackets through hostnameOf and
    // URL.hostname, so isIP() sees 0; classify them by prefix.
    return h.startsWith('[fe80:') || h.startsWith('[fc') || h.startsWith('[fd');
}

// This computer's own name. Debian and Ubuntu map it to 127.0.1.1, so
// `http://<name>:3001` opened locally arrives on a loopback socket with that
// Host.
let machineName = os.hostname();

/** Gates name the machine; the real name belongs to whichever computer runs them. */
export function setMachineNameForTest(name) { machineName = name; }

/**
 * Is this Host this computer's own name, exactly? Only a single-label name
 * qualifies: a name with a dot (`<name>.local`, a domain) can be answered by
 * another device or a DNS zone, which is the rebinding the Host check exists
 * to refuse, while the bare name is resolved by this machine's own hosts file.
 * Callers accept it on a loopback socket only.
 */
export function isOwnMachineName(hostname) {
    const own = String(machineName || '').toLowerCase();
    return !!own && !own.includes('.') && String(hostname || '').toLowerCase() === own;
}

/** `host[:port]` → `[name, port]`; a bracketed IPv6 literal keeps its brackets. */
function splitHostPort(h) {
    if (h.startsWith('[')) {
        const end = h.indexOf(']');
        return [h.slice(0, end + 1), h.slice(end + 1).replace(/^:/, '')];
    }
    const cut = h.lastIndexOf(':');
    if (cut > 0 && !h.slice(0, cut).includes(':')) return [h.slice(0, cut), h.slice(cut + 1)];
    return [h, ''];
}

/**
 * A host as an origin would write it: lowercased, the scheme's default port
 * dropped. `Host: study.example.com:443` and `Origin: https://study.example.com`
 * name one place, and this is what lets them compare as strings.
 */
function canonicalHost(host, protocol) {
    const [name, port] = splitHostPort(String(host || '').trim().toLowerCase());
    if (!name) return '';
    const dflt = protocol === 'https:' ? '443' : '80';
    return port && port !== dflt ? `${name}:${port}` : name;
}

/**
 * The scheme the browser used for THIS request, or null when the request
 * object cannot say (the CORS callback runs without one). A proxy's
 * X-Forwarded-Proto wins because it is the scheme the browser saw; otherwise
 * a TLS socket says https and a plain one http.
 */
function requestProtocol(req) {
    const fwd = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (fwd === 'http' || fwd === 'https') return `${fwd}:`;
    if (req.socket) return req.socket.encrypted ? 'https:' : 'http:';
    return null;
}

/** May a page from this origin call the API? */
export function isAllowedOrigin(origin, req) {
    if (!origin) return true;                       // non-browser caller
    const o = String(origin).trim().toLowerCase();
    if (o === 'null') return false;                 // sandboxed iframe / file://
    if (EXTRA_ORIGINS.has(o)) return true;
    let parsed;
    try { parsed = new URL(o); } catch { return false; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    // The origin this request arrived on (standalone app, Vite dev proxy, a
    // device that typed this address). Scheme, name AND port must match: another
    // service on another port of this machine is another origin, and with the
    // auth gate off a simple POST from it would run before CORS hid the answer.
    // The scheme is checked only when the request can say it; the CORS callback
    // cannot, and there the port decides.
    if (req) {
        const proto = requestProtocol(req);
        if (proto === null || proto === parsed.protocol) {
            const here = canonicalHost(req.headers.host, proto || parsed.protocol);
            if (here && here === canonicalHost(parsed.host, parsed.protocol)) return true;
        }
    }
    // A page on ANOTHER device of the local network is the drive-by this guard
    // exists for: the victim's browser can reach loopback, so a page at
    // http://192.168.1.50:8080 could fetch http://127.0.0.1:3001.
    //
    // `tailscale serve` passes the browser's Host and X-Forwarded-Proto through,
    // so it is same-origin by the check above. What remains is a reverse proxy
    // that REWRITES Host (nginx's default). Such a proxy names the browser's host
    // in X-Forwarded-Host, and the origin is allowed only when it is exactly that
    // host under the forwarded scheme. A proxy sending no X-Forwarded-Host goes
    // in ALLOWED_ORIGINS. Comparing hosts keeps the decision here instead of
    // depending on the browser's preflight.
    if (req && req.headers['x-forwarded-proto']) {
        const proto = requestProtocol(req);
        const forwarded = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
        if (forwarded && proto === parsed.protocol && isLocalHostname(parsed.hostname)) {
            const asked = canonicalHost(forwarded, proto);
            if (asked && asked === canonicalHost(parsed.host, parsed.protocol)) return true;
        }
    }
    return false;
}

function isLoopbackSocket(req) {
    const a = String(req.socket?.remoteAddress || '');
    return a === '::1' || a.startsWith('127.') || a.startsWith('::ffff:127.');
}

/**
 * The desktop window's first request (server/auth.js `handleLaunch`) comes from
 * a page on disk, so the browser calls it cross-site. It carries a one-use
 * proof only the owner can make, so it passes the origin check as a top-level
 * navigation only. Host checks still apply.
 *
 * The browser's way back from the account's site when sync is turned on
 * (server/routes/sync.js `/api/sync-client/return`) arrives from that site the
 * same way. It finishes only a hand-over this app started, whose random state
 * the request must carry, so it passes on the same terms.
 */
function isLaunchNavigation(req) {
    return req.method === 'GET' && (req.path === '/auth/launch' || req.path === '/sync-client/return')
        && String(req.headers['sec-fetch-mode'] || 'navigate').toLowerCase() === 'navigate';
}

/**
 * Express middleware. Mount on `/api` BEFORE the auth gate: a request that
 * should not have been made at all is refused before it can spend a login
 * attempt or run a handler.
 */
export function originGuard(req, res, next) {
    const host = hostnameOf(req.headers.host);
    // An empty Host is an HTTP/1.0 client, not a browser; browsers always send one.
    if (host && !isLocalHostname(host) && !(isOwnMachineName(host) && isLoopbackSocket(req))) {
        return res.status(403).json({
            ...keyed('Requests to "{{host}}" are refused. This app answers on loopback, your LAN or your tailnet; if you front it with another name, list it in ALLOWED_HOSTS.', { host }),
        });
    }
    // An mDNS name is answered by whichever device replies first, so a neighbour
    // can rebind a `.local` name to 127.0.0.1 and make its page same-origin on
    // an owner-trusted socket. Other devices reaching this computer by its
    // `.local` name arrive on a LAN socket and are unaffected; only that name on
    // loopback is refused.
    if (host.endsWith('.local') && !EXTRA_HOSTS.has(host) && isLoopbackSocket(req)) {
        return res.status(403).json({
            ...keyed('Requests to "{{host}}" from this computer are refused. Open the app at localhost, or list the name in ALLOWED_HOSTS.', { host }),
        });
    }
    const origin = req.headers.origin;
    if (!isLaunchNavigation(req) && (!isAllowedOrigin(origin, req) || !isOwnFetch(req))) {
        return res.status(403).json(apiError('Cross-origin request refused. Only this app may call its own API; set ALLOWED_ORIGINS if you are embedding it deliberately.'));
    }
    next();
}

/**
 * Did a page of this app (or the person, typing an address) cause this request?
 *
 * A GET from an <img>, <script> or <link> on another site carries no Origin, so
 * `isAllowedOrigin` passes it as non-browser, yet `/api/feed?nodeId=N` starts
 * writing a lesson on the learner's metered key. Browsers label requests with
 * `Sec-Fetch-Site`: this app's own say `same-origin` (dev proxy and `tailscale
 * serve` included) and a typed address says `none`. No header means not a
 * browser, or one too old to send it, and passes. An embedder in ALLOWED_ORIGINS
 * stays allowed for requests carrying its Origin.
 */
export function isOwnFetch(req) {
    const site = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
    if (!site || site === 'same-origin' || site === 'none') return true;
    const origin = String(req.headers.origin || '').trim().toLowerCase();
    return Boolean(origin) && EXTRA_ORIGINS.has(origin);
}
