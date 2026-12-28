/**
 * Where the server may point an outbound fetch.
 *
 * Callers pass URLs the owner never typed: links in a shared course, and pages a
 * model picked from search results. Those must not reach loopback, the LAN or a
 * metadata service. `isValidResourceUrl` is only a quality filter, not a guard.
 *
 * Not covered on purpose: the SearXNG endpoint (typed by the owner, meant to be
 * local; safe because server/originGuard.js refuses cross-origin writes, so only
 * the owner can set it) and the update check (server/version.js: fixed host). version.js must
 * stay free of this module's `undici` import because tools/release.mjs imports it
 * in jobs that never run `npm ci`.
 *
 * `ALLOW_PRIVATE_FETCH=1` reopens private targets for a LAN wiki.
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import { Agent, WebSocket as UndiciWebSocket, buildConnector, fetch as undiciFetch } from 'undici';

const ALLOW_PRIVATE = process.env.ALLOW_PRIVATE_FETCH === '1';
const MAX_REDIRECTS = 3;

/** @typedef {{ address: string, family?: number }} Resolved One answer of a name lookup. */

/** @param {string} v4 */
function isBlockedIPv4(v4) {
    const [a, b, c] = v4.split('.').map(Number);
    if (a === 0 || a === 127) return true;                 // this host / loopback
    if (a === 10) return true;                             // private
    if (a === 172 && b >= 16 && b <= 31) return true;      // private
    if (a === 192 && b === 168) return true;               // private
    if (a === 169 && b === 254) return true;               // link-local (cloud metadata)
    if (a === 100 && b >= 64 && b <= 127) return true;     // CGNAT (Tailscale lives here)
    // Special-purpose blocks the IANA registry marks as not globally reachable. Some are
    // routed to local equipment, and documentation ranges have no business in a link.
    //
    // The benchmarking block 198.18.0.0/15 is deliberately NOT here: proxy clients in
    // fake-IP mode (Clash, Surge, sing-box) and some VPNs answer every public name from
    // it. Refusing it would refuse every fetch on such a machine, and the only way out
    // is ALLOW_PRIVATE_FETCH=1.
    if (a === 192 && b === 0 && c === 0) return true;      // IETF protocol assignments 192.0.0.0/24
    if (a === 192 && b === 0 && c === 2) return true;      // documentation TEST-NET-1
    if (a === 198 && b === 51 && c === 100) return true;   // documentation TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true;    // documentation TEST-NET-3
    if (a >= 224) return true;                             // multicast + reserved
    return false;
}

/** An IPv6 literal as its eight 16-bit groups, or null. A trailing dotted quad
 *  (`::ffff:127.0.0.1`) is two groups.
 *  @param {string} v6
 *  @returns {number[] | null} */
function ipv6Groups(v6) {
    const text = v6.replace(/%.*$/, '');                   // a zone id names an interface, not an address
    const halves = text.split('::');
    if (halves.length > 2) return null;
    /** @param {string} s */
    const part = (s) => {
        if (!s) return [];
        /** @type {number[]} */
        const out = [];
        for (const piece of s.split(':')) {
            if (net.isIPv4(piece)) {
                const [a, b, c, d] = piece.split('.').map(Number);
                out.push((a << 8) | b, (c << 8) | d);
            } else if (/^[0-9a-f]{1,4}$/.test(piece)) {
                out.push(parseInt(piece, 16));
            } else {
                return null;
            }
        }
        return out;
    };
    const head = part(halves[0]);
    const tail = halves.length === 2 ? part(halves[1]) : [];
    if (!head || !tail) return null;
    if (halves.length === 1) return head.length === 8 ? head : null;
    const fill = 8 - head.length - tail.length;
    return fill < 1 ? null : [...head, ...new Array(fill).fill(0), ...tail];
}

/**
 * @param {number} hi
 * @param {number} lo
 */
const groupsToV4 = (hi, lo) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

/**
 * Is this literal address one an outbound fetch must never be aimed at?
 * @param {unknown} ip
 */
export function isBlockedAddress(ip) {
    const raw = String(ip || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (net.isIPv4(raw)) return isBlockedIPv4(raw);
    if (!net.isIPv6(raw)) return true;                     // unparseable — refuse rather than guess
    const g = ipv6Groups(raw);
    if (!g) return true;
    // An IPv4 address carried inside an IPv6 one is judged as the IPv4 address.
    // The URL parser writes [::ffff:127.0.0.1] as [::ffff:7f00:1], so the
    // embedded address has to be read out of the groups, never off the text.
    /**
     * @param {number} from
     * @param {number} to
     */
    const zero = (from, to) => g.slice(from, to).every(x => x === 0);
    if (zero(0, 5) && g[5] === 0xffff) return isBlockedIPv4(groupsToV4(g[6], g[7]));   // mapped ::ffff:0:0/96
    if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return isBlockedIPv4(groupsToV4(g[6], g[7])); // translated ::ffff:0:0:0/96 (SIIT)
    if (zero(0, 6)) return g[6] === 0 && g[7] <= 1 ? true                              // :: and ::1
        : isBlockedIPv4(groupsToV4(g[6], g[7]));                                         // compatible ::/96
    if (g[0] === 0x64 && g[1] === 0xff9b) return zero(2, 6)
        ? isBlockedIPv4(groupsToV4(g[6], g[7]))                                          // NAT64 64:ff9b::/96
        : true;                                                                          // local-use NAT64 64:ff9b:1::/48
    if (g[0] === 0x2002) return isBlockedIPv4(groupsToV4(g[1], g[2]));                  // 6to4 2002::/16
    if (g[0] === 0x2001 && g[1] === 0) return true;                                      // Teredo 2001::/32
    // Ranges are bit prefixes, not text: fe80::/10 runs to febf::, so mask the
    // first group.
    const h0 = g[0];
    if ((h0 & 0xffc0) === 0xfe80) return true;             // link-local fe80::/10
    if ((h0 & 0xffc0) === 0xfec0) return true;             // site-local fec0::/10 (deprecated, still routed on some networks)
    if ((h0 & 0xfe00) === 0xfc00) return true;             // unique-local fc00::/7
    if ((h0 & 0xff00) === 0xff00) return true;             // multicast ff00::/8
    if (h0 === 0x0100 && zero(1, 4)) return true;          // discard-only 100::/64
    return false;
}

/**
 * Is this literal address a cloud provider's instance-metadata service?
 *
 * Narrower than `isBlockedAddress`: even paths for owner-typed endpoints (Ollama,
 * SearXNG), which may be local, refuse these. Covers IPv4 link-local
 * 169.254.0.0/16, Alibaba's 100.100.100.200, IPv6 link-local fe80::/10 and AWS's
 * fd00:ec2::254. An IPv4 address inside an IPv6 one is judged as itself.
 *
 * `linkLocal: false` leaves fe80::/10 out, because a NAME on the LAN (e.g. a
 * Windows machine name) answers with fe80:: addresses beside its real one. A
 * literal fe80:: address is still refused. A zone id is ignored.
 * @param {unknown} ip
 */
export function isMetadataAddress(ip, { linkLocal = true } = {}) {
    const raw = String(ip || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
    /** @param {string} text */
    const v4 = (text) => {
        const [a, b] = text.split('.').map(Number);
        return (a === 169 && b === 254) || text === '100.100.100.200';
    };
    if (net.isIPv4(raw)) return v4(raw);
    if (!net.isIPv6(raw)) return false;
    const g = ipv6Groups(raw);
    if (!g) return false;
    /**
     * @param {number} from
     * @param {number} to
     */
    const zero = (from, to) => g.slice(from, to).every(x => x === 0);
    if (zero(0, 5) && g[5] === 0xffff) return v4(groupsToV4(g[6], g[7]));                  // mapped
    if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return v4(groupsToV4(g[6], g[7]));    // translated
    if (zero(0, 6) && !(g[6] === 0 && g[7] <= 1)) return v4(groupsToV4(g[6], g[7]));      // compatible
    if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return v4(groupsToV4(g[6], g[7])); // NAT64
    if (g[0] === 0x2002) return v4(groupsToV4(g[1], g[2]));                                 // 6to4
    if ((g[0] & 0xffc0) === 0xfe80) return linkLocal;                                       // link-local
    return g[0] === 0xfd00 && g[1] === 0xec2 && zero(2, 7) && g[7] === 0x254;               // fd00:ec2::254
}

// Cache a name's answer for a minute: endpoints are asked many times a minute.
const METADATA_LOOKUP_TTL_MS = 60 * 1000;
/** @typedef {(host: string) => Promise<unknown>} Lookup Resolves a name; anything but an array reads as no answer. */
/** @type {Map<string, { at: number, addresses: any[] }>} */
const metadataLookups = new Map();
/** @type {Lookup} */
let metadataLookup = (host) => dns.lookup(host, { all: true });

/** For the gate: answer name lookups from `fn` instead of the resolver, and
 *  forget every cached answer. `null` puts the resolver back.
 *  @param {Lookup | null} fn */
export function setMetadataLookupForTest(fn) {
    metadataLookup = fn || ((host) => dns.lookup(host, { all: true }));
    metadataLookups.clear();
}

/**
 * @param {string} host
 * @param {string} [address]
 */
function metadataRefusal(host, address) {
    return Object.assign(
        new Error(`${host} is a cloud metadata address${address && address !== host ? ` (${address})` : ''}; the app never sends requests there`),
        // expose: the message names only what the owner typed, so clientError
        // keeps it.
        { code: 'METADATA_ADDRESS', noRetry: true, expose: true },
    );
}

/**
 * Throw when a URL's host is, or resolves to, a metadata address. A host that
 * does not parse or resolve passes: the fetch fails on its own. `resolveNames:
 * false` judges literals only, for a caller whose fetch opens no socket.
 *
 * The answer is not pinned to the socket as in `safeFetch`: this guards
 * addresses the owner typed, and nobody else controls what their name resolves
 * to.
 * @param {unknown} rawUrl
 */
export async function assertNotMetadata(rawUrl, { resolveNames = true } = {}) {
    let url;
    try { url = new URL(String(rawUrl)); } catch { return; }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host)) {
        if (isMetadataAddress(host)) throw metadataRefusal(host);
        return;
    }
    if (!resolveNames || !host || host === 'localhost' || host.endsWith('.localhost')) return;
    let hit = metadataLookups.get(host);
    if (!hit || Date.now() - hit.at > METADATA_LOOKUP_TTL_MS) {
        let addresses;
        try { addresses = await metadataLookup(host); } catch { return; }
        hit = { at: Date.now(), addresses: Array.isArray(addresses) ? addresses : [] };
        metadataLookups.set(host, hit);
    }
    // ANY metadata answer refuses the name, since the connection may pick any
    // address. Only the narrow set counts, without fe80::/10: LAN machine names
    // answer with link-local addresses (see `isMetadataAddress`).
    const bad = hit.addresses.find(a => isMetadataAddress(a?.address, { linkLocal: false }));
    if (bad) throw metadataRefusal(host, bad.address);
}

/**
 * A `fetch` for an owner-typed address: local allowed, metadata refused,
 * redirects returned as the 3xx, not followed. Names are resolved for the check
 * only when the underlying fetch is the real one.
 * @param {typeof fetch} [fetchImpl]
 */
export function localEndpointFetch(fetchImpl = fetch) {
    const resolveNames = fetchImpl === fetch;
    /**
     * @param {string | URL | Request} input
     * @param {RequestInit} [init]
     */
    return async (input, init = {}) => {
        await assertNotMetadata(typeof input === 'string' || input instanceof URL ? input : input?.url, { resolveNames });
        return fetchImpl(input, { ...init, redirect: 'manual' });
    };
}

/**
 * Resolve a hostname, or pass an IP literal through. Throws a readable error on
 * failure or timeout; vetting is `resolveAndVet`'s job.
 * @param {string} host
 * @returns {Promise<Resolved[]>}
 */
async function resolveHost(host) {
    if (net.isIP(host)) return [{ address: host, family: net.isIP(host) }];
    try {
        return await boundedLookup(host);
    } catch (err) {
        if (err?.dnsTimeout) throw new Error(`looking up "${host}" took longer than ${DNS_TIMEOUT_MS / 1000} s`);
        throw new Error(`could not resolve "${host}"`);
    }
}

/*
 * Lookups are bounded in time and number. `dns.lookup` runs on libuv's small
 * thread pool, shared with file reads, zlib and crypto, so a few names whose
 * resolver never answers could stall the whole server.
 *
 * - At most DNS_MAX_IN_FLIGHT lookups run at once; the rest wait.
 * - A caller gives up after DNS_TIMEOUT_MS, counted from when it asked.
 *   getaddrinfo cannot be cancelled, so a timed-out lookup keeps its slot until
 *   it returns; freeing it early would let stuck lookups pile up again.
 *
 * `dns.lookup` is read off the module object at call time so a gate can replace
 * it.
 */
const DNS_TIMEOUT_MS = 5_000;
const DNS_MAX_IN_FLIGHT = 2;
let dnsInFlight = 0;
/** @type {(() => void)[]} */
const dnsTurns = [];

function dnsTimeoutError() {
    return Object.assign(new Error('DNS lookup timed out'), { dnsTimeout: true });
}

/**
 * @param {string} host
 * @returns {Promise<Resolved[]>}
 */
function boundedLookup(host) {
    return new Promise((resolve, reject) => {
        let done = false;
        /**
         * @param {(value: any) => void} fn
         * @param {any} value
         */
        const settle = (fn, value) => { if (!done) { done = true; clearTimeout(timer); fn(value); } };
        const timer = setTimeout(() => {
            const waiting = dnsTurns.indexOf(start);
            if (waiting >= 0) dnsTurns.splice(waiting, 1);
            settle(reject, dnsTimeoutError());
        }, DNS_TIMEOUT_MS);
        const start = () => {
            dnsInFlight++;
            let lookup;
            try { lookup = Promise.resolve(dns.lookup(host, { all: true })); } catch (err) { lookup = Promise.reject(err); }
            lookup.then((v) => settle(resolve, v), (e) => settle(reject, e)).finally(() => {
                dnsInFlight--;
                const next = dnsTurns.shift();
                if (next) next();
            });
        };
        if (dnsInFlight < DNS_MAX_IN_FLIGHT) start();
        else dnsTurns.push(start);
    });
}

/** How many lookups are running and waiting right now (for the gates). */
export function dnsLookupLoad() {
    return { inFlight: dnsInFlight, waiting: dnsTurns.length };
}

/**
 * Is this URL on the learner's own machine or network? A name counts only when
 * EVERY address it resolves to is one `isBlockedAddress` refuses; an
 * unresolvable name does not count.
 * @param {unknown} raw
 */
export async function isLocalNetworkUrl(raw) {
    let u;
    try { u = new URL(String(raw)); } catch { return false; }
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost')) return true;
    try {
        const addresses = await resolveHost(host);
        return addresses.length > 0 && addresses.every(a => isBlockedAddress(a.address));
    } catch { return false; }
}

/**
 * Every address the name resolves to must pass: a name with one public and one
 * loopback A record is a bypass.
 * @param {string} host
 */
async function resolveAndVet(host) {
    const addresses = await resolveHost(host);
    for (const { address } of addresses) {
        if (isBlockedAddress(address)) {
            throw new Error(`"${host}" resolves to a private or loopback address (${address}) — refusing to fetch it`);
        }
    }
    return addresses;
}

/**
 * Resolve and vet a URL. Returns the parsed URL, or throws with a reason the
 * caller can surface.
 * @param {unknown} rawUrl
 */
export async function assertFetchable(rawUrl) {
    return (await vetUrl(rawUrl)).url;
}

/** assertFetchable's work, plus the addresses it vetted (under
 *  `ALLOW_PRIVATE_FETCH`, the addresses it resolved, metadata ones refused).
 *  @param {unknown} rawUrl */
async function vetUrl(rawUrl) {
    let url;
    try { url = new URL(String(rawUrl)); } catch { throw new Error('not a valid URL'); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error(`scheme "${url.protocol}" is not fetchable (http or https only)`);
    }
    if (url.username || url.password) throw new Error('URL must not contain credentials');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!host) throw new Error('URL has no hostname');
    // ALLOW_PRIVATE_FETCH still refuses metadata addresses: nothing a course
    // links to lives there (isMetadataAddress).
    if (ALLOW_PRIVATE) {
        const addresses = await resolveHost(host);
        // A name's fe80:: answers are its machine's own interfaces, as in
        // `assertNotMetadata`; a typed fe80:: literal is refused.
        const linkLocal = net.isIP(host) !== 0;
        const bad = addresses.find(a => isMetadataAddress(a.address, { linkLocal }));
        if (bad) throw metadataRefusal(host, bad.address);
        return { url, host, addresses };
    }

    // A bare integer host ("http://2130706433/") is a loopback literal in
    // disguise on most resolvers; there is no legitimate reason to fetch one.
    if (/^\d+$/.test(host)) throw new Error('numeric host addresses are not fetchable');

    return { url, host, addresses: await resolveAndVet(host) };
}

/**
 * A connect-time `lookup` that answers only from the vetted `addresses`, so the
 * socket never asks the resolver again. `net.connect` calls it with `all: true`
 * when racing address families; `family` narrows the set as the OS resolver
 * would.
 * @param {string} host
 * @param {Resolved[]} addresses
 */
function pinnedLookup(host, addresses) {
    const pinned = addresses.map(a => ({ address: a.address, family: a.family || net.isIP(a.address) }));
    /**
     * @param {string} hostname
     * @param {any} options `{ family, all }`, a bare family number, or the callback
     * @param {any} [callback]
     */
    return (hostname, options, callback) => {
        if (typeof options === 'function') { callback = options; options = {}; }
        const family = typeof options === 'number' ? options : Number(options?.family) || 0;
        const list = pinned.filter(a => !family || a.family === family);
        if (hostname !== host || list.length === 0) {
            const err = Object.assign(new Error(`no vetted address for "${hostname}"`), { code: 'ENOTFOUND' });
            return process.nextTick(callback, err);
        }
        if (options?.all) process.nextTick(callback, null, list);
        else process.nextTick(callback, null, list[0].address, list[0].family);
    };
}

/**
 * The headers that may follow a redirect to ANOTHER origin; all others are
 * dropped.
 *
 * An allowlist, not a list of credential names: a drop-list misses whatever key
 * header the next engine uses (`X-Goog-Api-Key`, `X-Auth-Token`). `Range` holds
 * no secret, and a release download redirects from github.com to a file host
 * that needs it to resume.
 *
 * Lower-case, matched case-insensitively.
 */
const CROSS_ORIGIN_HEADERS = new Set(['accept', 'accept-language', 'user-agent', 'content-type', 'range']);
/** The headers that describe a request body, dropped with the body. */
const BODY_HEADERS = new Set(['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location']);

/** `headers` (a plain object, an array of pairs or a `Headers`; callers use all
 *  three) as a plain object holding only the names `keep` accepts.
 *  @param {any} raw
 *  @param {(name: string) => boolean} keep */
function keepHeaders(raw, keep) {
    if (!raw) return raw;
    // Check arrays FIRST: their `.entries()` yields [index, pair], which would
    // make headers named "0", "1".
    const entries = Array.isArray(raw)
        ? raw
        : typeof raw.entries === 'function' ? [...raw.entries()] : Object.entries(raw);
    return Object.fromEntries(entries.filter(([name]) => keep(String(name).toLowerCase())));
}

/**
 * The init for the next redirect hop, as the fetch standard writes it but
 * stricter:
 *
 *   - a 303, and a 301 or 302 for any method but GET and HEAD, becomes a GET
 *     with no body (the standard rewrites only POST). A 307 or 308 keeps method
 *     and body.
 *   - a hop to another origin carries only `CROSS_ORIGIN_HEADERS`.
 * @param {Record<string, any>} init
 * @param {number} status
 * @param {boolean} crossOrigin
 */
function redirectedInit(init, status, crossOrigin) {
    let out = init;
    const method = String(init.method || 'GET').toUpperCase();
    if ([301, 302, 303].includes(status) && method !== 'GET' && method !== 'HEAD') {
        const { body: _body, duplex: _duplex, ...rest } = init;
        out = { ...rest, method: 'GET', headers: keepHeaders(init.headers, name => !BODY_HEADERS.has(name)) };
    }
    if (crossOrigin) out = { ...out, headers: keepHeaders(out.headers, name => CROSS_ORIGIN_HEADERS.has(name)) };
    return out;
}

/**
 * `fetch` that re-vets every redirect hop: following redirects automatically would let a vetted
 * public URL hand the connection to 127.0.0.1 on the second hop.
 *
 * The connection is PINNED to the vetted addresses, against DNS rebinding (a near-zero-TTL name
 * answering public to the vet and private to the socket). Each hop gets its own undici Agent whose
 * connect-time `lookup` answers only the vetted set. The URL keeps the NAME, so Host, TLS server
 * name and the certificate check use the hostname. An IP literal is vetted as itself. Under
 * `ALLOW_PRIVATE_FETCH` the name is resolved once and pinned without the vet.
 *
 * The Agent and `fetch` both come from the npm `undici` package: an Agent given to Node's built-in
 * `fetch` fails with "invalid onRequestStart method", because the handler protocol must match the
 * same undici.
 *
 * A hop to ANOTHER ORIGIN carries only a few plain headers (`redirectedInit`), and a 301/302/303
 * replays no body. Hosted search backends send the learner's API key, so forwarding the init
 * verbatim would hand it to whatever host a redirect named; re-vetting the address says nothing
 * about trusting the host.
 *
 * A credential can also ride in the BODY (an OAuth token request), and a 307/308 keeps it. Such a
 * caller passes `allowRedirect(url)`: every hop is asked, and a refused one throws before anything
 * is sent.
 *
 * A caller whose permission can be taken back passes `beforeConnect()`: it is asked at every hop,
 * after the name is resolved and just before the connection, and a throw there sends nothing.
 * @param {string | URL} rawUrl
 * @param {Record<string, any> & { allowRedirect?: (next: URL) => boolean, beforeConnect?: () => void }} [init] undici's fetch init
 */
export async function safeFetch(rawUrl, init = {}) {
    let target = String(rawUrl);
    const { allowRedirect, beforeConnect, ...rest } = init;
    let hopInit = rest;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        // Each hop is resolved, vetted and pinned afresh: a redirect names a
        // new host.
        const vetted = await vetUrl(target);
        const { url, host } = vetted;
        const addresses = vetted.addresses ?? await resolveHost(host);
        beforeConnect?.();
        // `pipelining: 0` turns keep-alive off: this Agent serves one response
        // and is never reused.
        const dispatcher = new Agent({ pipelining: 0, connect: { lookup: pinnedLookup(host, addresses) } });
        let res;
        try {
            res = await undiciFetch(url, { ...hopInit, redirect: 'manual', dispatcher });
        } catch (err) {
            // destroy, not close: the request failed, so nothing on this
            // Agent is worth waiting for.
            dispatcher.destroy().catch(() => {});
            throw err;
        }
        const location = res.headers.get('location');
        if (res.status >= 300 && res.status < 400 && location) {
            const next = new URL(location, url);
            await res.body?.cancel().catch(() => {});
            dispatcher.close().catch(() => {});
            if (allowRedirect && !allowRedirect(next)) throw new Error(`refused a redirect to ${next.origin}`);
            hopInit = redirectedInit(hopInit, res.status, next.origin !== url.origin);
            target = next.toString();
            continue;
        }
        // The Agent serves this one response; with keep-alive off, its socket
        // closes once the caller has read (or cancelled) the body.
        return res;
    }
    throw new Error(`too many redirects (>${MAX_REDIRECTS})`);
}

/**
 * A WebSocket to a live AI engine, held to the same rules as `safeFetch`: `wss:`
 * only, no credentials in the address, the host vetted (never this machine or
 * its network, unless `ALLOW_PRIVATE_FETCH`), and the connection pinned to the
 * vetted addresses. A WebSocket handshake follows no redirect. The Agent lives
 * as long as the socket: one socket, one Agent, closed with it. A closing
 * handshake, ours or the peer's, that does not finish is cut after `WS_CLOSE_WAIT_MS` (`boundClose`).
 * @param {string | URL} rawUrl
 * @param {{ headers?: Record<string, string> }} [init]
 */
export async function safeWebSocket(rawUrl, { headers } = {}) {
    let url;
    try { url = new URL(String(rawUrl)); } catch { throw new Error('not a valid URL'); }
    if (url.protocol !== 'wss:') throw new Error(`scheme "${url.protocol}" is not allowed for a live socket (wss only)`);
    const asHttps = new URL(url);
    asHttps.protocol = 'https:';
    const vetted = await vetUrl(asHttps.toString());
    const addresses = vetted.addresses ?? await resolveHost(vetted.host);
    // The Agent hands the connection over to the WebSocket once it is upgraded and keeps no hold on
    // it, so the socket is kept here: only destroying it ends a close the peer never answers.
    // HTTP/1.1 only: undici's own connector offers h2 as well, and a server that takes it (Google's
    // does) never sees the upgrade request, so the socket closes 1006 before it opens.
    const connect = buildConnector({ lookup: pinnedLookup(vetted.host, addresses), allowH2: false });
    /** @type {{ destroy: () => void } | null} */
    let transport = null;
    const dispatcher = new Agent({
        connect: (/** @type {any} */ opts, /** @type {any} */ done) => connect(opts, (err, socket) => {
            if (socket) transport = socket;
            done(err, socket);
        }),
    });
    const ws = new UndiciWebSocket(url.toString(), /** @type {any} */ ({ dispatcher, headers }));
    ws.addEventListener('close', () => { dispatcher.close().catch(() => {}); });
    boundClose(ws, () => transport?.destroy());
    return ws;
}

/** How long a live socket waits for a closing handshake to finish. */
export const WS_CLOSE_WAIT_MS = 5000;
/** How often a live socket looks for a Close the peer began. */
export const WS_CLOSE_POLL_MS = 1000;

/**
 * Bounds a WebSocket's closing handshake, from either side. undici's `close()`
 * sends the Close frame and waits for the peer's with no timer; a Close the
 * peer sends is answered, the socket turns CLOSING (readyState 2) and no event
 * fires until the peer ends the connection. Either way a peer that keeps the
 * connection open keeps the socket (and its Agent) open. `ms` after our
 * `close()`, or after CLOSING is seen (looked for every `poll` ms), with no
 * 'close' event yet, `cut` runs: it destroys the transport, and the 'close'
 * event that follows closes the Agent.
 * @param {{ readyState: number, close: (code?: number, reason?: string) => void, addEventListener: (type: 'close', fn: () => void) => void }} ws
 * @param {() => void} cut @param {number} [ms] @param {number} [poll]
 */
export function boundClose(ws, cut, ms = WS_CLOSE_WAIT_MS, poll = WS_CLOSE_POLL_MS) {
    let closed = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null;
    const watch = setInterval(() => { if (ws.readyState === 2) arm(); }, poll);
    watch.unref?.();
    function arm() {
        clearInterval(watch);
        if (closed || timer) return;
        timer = setTimeout(() => { if (!closed) cut(); }, ms);
        timer.unref?.();
    }
    ws.addEventListener('close', () => {
        closed = true;
        clearInterval(watch);
        if (timer) clearTimeout(timer);
    });
    const close = ws.close.bind(ws);
    ws.close = (code, reason) => {
        close(code, reason);
        arm();
    };
}
