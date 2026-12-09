/**
 * Where the server is allowed to point an outbound fetch.
 *
 * `fetchPageContent` took a URL and fetched it with no validation at all, and
 * its callers hand it URLs this machine's owner never typed: a link inside a
 * shared course, and the resource curator, which fetches pages the *model*
 * chose out of search results. `isValidResourceUrl` looked like a guard but is a
 * quality filter: its only host rule is "contains a dot", which rejects
 * `localhost` and admits `127.0.0.1`, `192.168.1.1` and `169.254.169.254`.
 *
 * On a local-first app that is not an abstract SSRF: the same machine often runs
 * a model server on a loopback port, and the learner's router is one hop away,
 * so a shared course or a pasted link could make the study app read a LAN
 * service or a local port and paste the answer
 * back into a topic as "material". The threat model in SECURITY.md promises the
 * app does not reach out on its own; a target it was tricked into is the same
 * promise broken, just with an extra step.
 *
 * What this does NOT cover, deliberately: the SearXNG endpoint. That one is
 * typed into Settings by the owner and is *supposed* to be a local instance —
 * local-first is the feature there, not the bug. With cross-origin writes now
 * refused (server/originGuard.js) that setting can only be written by the owner.
 * Nor the update check (server/version.js): its only host is the constant
 * `api.github.com`, with a repository path from the code or the owner's own
 * `UPDATE_REPO_URL`, so there is no target to be tricked into. It also stays
 * free of this module's `undici` import, because tools/release.mjs imports
 * version.js in release jobs that never run `npm ci`.
 *
 * `ALLOW_PRIVATE_FETCH=1` reopens private targets for someone whose course
 * material genuinely lives on a LAN wiki.
 */

import dns from 'node:dns/promises';
import net from 'node:net';
// The npm package, not Node's built-in `fetch`: the pinned Agent below and the
// fetch that uses it must come from the SAME undici (see safeFetch).
import { Agent, fetch as undiciFetch } from 'undici';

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
    // The special-purpose blocks the IANA registry marks as not globally
    // reachable. None of them is a public server; on a given network some are
    // routed to local equipment (a provider's in-house services on
    // 192.0.0/24), and the documentation ranges have no business in a link a
    // course or a model hands us.
    //
    // The benchmarking block 198.18.0.0/15 is deliberately NOT here. Proxy
    // clients in fake-IP mode (Clash, Surge, sing-box) and some VPN clients
    // answer every public name with an address from it and carry the real
    // connection themselves. Refusing it would refuse every fetch on such a
    // machine (short courses from links, web search, endpoint probes), and the only way
    // out would be ALLOW_PRIVATE_FETCH=1, which opens every private target at
    // once: a far worse trade than leaving one rarely-routed block open.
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
    // Ranges are prefixes of BITS, not of text: fe80::/10 runs to febf::,
    // so a string test for "fe80:" let fe81::1 through. Mask the first group.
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
 * A narrower question than `isBlockedAddress`, and asked in more places. The
 * endpoints the OWNER types (a model server, an Ollama, a SearXNG) are allowed
 * to be local, because local is the point; but on a server in a cloud, the
 * metadata service answers on a link-local address with the machine's own
 * credentials, and no model server, Ollama or search engine has ever lived
 * there. So even the paths that skip the private-address vet refuse these:
 * IPv4 link-local 169.254.0.0/16 (AWS, GCP, Azure, Oracle, DigitalOcean),
 * Alibaba's 100.100.100.200, IPv6 link-local fe80::/10, and AWS's IPv6
 * fd00:ec2::254. An IPv4 address carried inside an IPv6 one is judged as itself.
 *
 * `linkLocal: false` leaves fe80::/10 out. No cloud serves its metadata there
 * (AWS's IPv6 endpoint is fd00:ec2::254), and a NAME answers with fe80::
 * addresses all the time: Windows resolves a machine name on the LAN to its
 * interfaces' link-local addresses beside its real IPv4 one, so judging a
 * name's answers with fe80:: included turned away every Ollama, LM Studio or
 * SearXNG typed as `http://<machine-name>:port`. A literal fe80:: address is
 * still refused: nobody types one for a model server, and refusing the whole
 * link-local range there costs nothing. A zone id (`%12`) is ignored.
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

// A name's answer, kept a minute: a model endpoint is asked many times a
// minute and its name does not move between two of them.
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
        // expose: the words name only the address the owner typed, and they are
        // what tells them why it was refused (clientError keeps them).
        { code: 'METADATA_ADDRESS', noRetry: true, expose: true },
    );
}

/**
 * Throw when a URL's host is, or resolves to, a metadata address. A host that
 * does not parse or does not resolve passes: the fetch that follows fails on
 * its own, with its own clearer reason. `resolveNames: false` judges literals
 * only, for a caller whose fetch is a stand-in that opens no socket.
 *
 * The answer is not pinned to the socket the way `safeFetch` pins its own: this
 * guards addresses the owner typed, and a name the owner chose answering one
 * way here and another way at connect time is not a case anyone else controls.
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
    // ANY metadata answer refuses the name, not only an all-metadata one: the
    // connection may use whichever address it likes (Node tries them in turn),
    // so one such answer among ordinary ones is still a way there. What counts
    // as one is the narrow set, without fe80::/10, since a LAN machine's name
    // answers with link-local addresses as a matter of course (see
    // `isMetadataAddress`).
    const bad = hit.addresses.find(a => isMetadataAddress(a?.address, { linkLocal: false }));
    if (bad) throw metadataRefusal(host, bad.address);
}

/**
 * A `fetch` for an address the owner typed (an Ollama, a SearXNG): local
 * targets allowed, metadata addresses refused, and a redirect handed back as
 * the 3xx it is rather than followed, so the request and its headers go to the
 * address that was typed and nowhere it points. Names are resolved for the
 * check only when the fetch underneath is the real one.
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
 * Resolve a hostname (or pass an IP literal through) and vet every address.
 * Returns the resolved set; every address a name resolves to must pass, since
 * a hostname with one public and one loopback A record is a bypass, not a
 * coincidence.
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
 * Lookups, bounded in time and in number.
 *
 * `dns.lookup` is getaddrinfo on libuv's thread pool — four threads by default,
 * shared with every file read, zlib stream and crypto call this server makes.
 * A name whose resolver never answers holds a thread for as long as the OS
 * lets it (tens of seconds on a broken network), and a handful of such names,
 * from links the learner pasted or pages a model picked, would stall reading
 * the library itself. So:
 *
 *   - at most DNS_MAX_IN_FLIGHT lookups run at once; the rest wait their turn,
 *     which leaves the other threads to the rest of the server;
 *   - a caller gives up after DNS_TIMEOUT_MS, counted from when it asked (so
 *     time spent waiting for a turn counts too). getaddrinfo cannot be
 *     cancelled, so a lookup that outlives its caller keeps its slot until it
 *     really returns: releasing the slot early would let stuck lookups pile up
 *     on the pool again, which is what the cap is for.
 *
 * `dns.lookup` is read off the module object at call time, so a gate can stand
 * in for the resolver by replacing it.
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
 * Is this address on the learner's own machine or network, never the public
 * internet? The inverse of the outbound vet: a name counts only when EVERY
 * address it resolves to is one `isBlockedAddress` refuses, and a name that
 * does not resolve does not count.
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

/** @param {string} host */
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
    // Reopening private targets for a LAN wiki is not reopening the metadata
    // service: nothing a course links to lives there (isMetadataAddress).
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
 * A connect-time `lookup` that can only answer with `addresses` — the set that
 * was just vetted — so the socket never asks the resolver a second time. Node's
 * `net.connect` calls it with `all: true` when it races address families, and
 * without it otherwise; `family` narrows the set the way the OS resolver would.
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
 * The headers that may follow a redirect to ANOTHER origin; every other one is
 * dropped there.
 *
 * An allowlist, not a list of credential names: a list of what to drop is only
 * as good as the last header someone remembered. It had `Authorization`,
 * `Cookie`, `X-Subscription-Token` and `X-Api-Key`, and an engine added later
 * could as easily take `X-Goog-Api-Key`, `Api-Key` or `X-Auth-Token`; each one
 * missed is a key handed to whatever host the redirect named. What a page
 * fetch needs on the far side is only these: what it accepts, in which
 * language, from which client, the type of a body that is still being
 * carried (a 307/308), and which bytes of the answer it wants. `Range` holds
 * no secret, and a release download is a redirect from github.com to the host
 * that serves the file: without it that host sent the whole package for every
 * update, and a cut download began again from byte 0.
 *
 * Lower-case and matched case-insensitively, because a header name is
 * case-insensitive and `'User-Agent'` must match `'user-agent'`.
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
    // An array is checked FIRST: arrays have an `.entries()` too, which yields
    // [index, pair], and read that way the pairs became headers named "0", "1".
    const entries = Array.isArray(raw)
        ? raw
        : typeof raw.entries === 'function' ? [...raw.entries()] : Object.entries(raw);
    return Object.fromEntries(entries.filter(([name]) => keep(String(name).toLowerCase())));
}

/**
 * The init for the next hop of a redirect, as the fetch standard writes it,
 * and then stricter:
 *
 *   - a 303 turns the request into a GET with no body, and so do a 301 and a
 *     302 for any method but GET and HEAD. The standard rewrites only a POST on
 *     those two, but a PUT or a DELETE replayed, body and all, at an address
 *     the server named is not something any caller here wants either. A 307 or
 *     308 keeps method and body, which is what those codes mean;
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
 * `fetch` that re-vets every redirect hop. Following redirects automatically
 * would let a vetted public URL hand the connection to 127.0.0.1 on the second
 * hop, which is the standard way this check is defeated.
 *
 * The connection is PINNED to the addresses the vet approved. A plain `fetch`
 * resolves the name again and connects to ITS answer, so a name with
 * near-zero-TTL records could give the vet a public address and the socket a
 * private one (DNS rebinding; comparing two back-to-back lookups only makes the
 * attacker win twice). Each hop gets its own undici Agent whose
 * connect-time `lookup` can only answer the vetted set, while the URL still
 * carries the NAME, so the Host header and the TLS server name (and so the
 * certificate check) are the hostname's, never the address's. An IP literal
 * needs no lookup and is vetted as itself. Under `ALLOW_PRIVATE_FETCH` the
 * name is resolved once and pinned without the vet.
 *
 * The Agent and the `fetch` both come from the npm `undici` package: an Agent
 * handed to Node's BUILT-IN `fetch` dies with "invalid onRequestStart method",
 * because the handler protocol must match the Node
 * build's internal undici, which differs by runtime. One package for both
 * halves makes the pair match on every Node this app runs on.
 *
 * A hop to ANOTHER ORIGIN carries only a few plain headers (`redirectedInit`),
 * and a 301/302/303 does not replay a body anywhere. The hosted search
 * backends call this with the learner's own API key attached, so forwarding the
 * init verbatim would let one 302 from `api.tavily.com`, `s.jina.ai` or
 * `api.search.brave.com` hand that key to whatever host the redirect
 * named. Re-vetting the address says nothing about whether the new host should
 * be trusted with the key; the key is what is being protected, not the socket.
 *
 * A credential can also ride in the BODY (an OAuth token request, a refresh
 * token sent to be revoked), and a 307/308 keeps method and body, so dropping
 * headers protects nothing there. Such a caller passes `allowRedirect(url)`:
 * every hop is asked, and a refused one throws before anything is sent to it.
 * @param {string | URL} rawUrl
 * @param {Record<string, any> & { allowRedirect?: (next: URL) => boolean }} [init] undici's fetch init
 */
export async function safeFetch(rawUrl, init = {}) {
    let target = String(rawUrl);
    const { allowRedirect, ...rest } = init;
    let hopInit = rest;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        // Every hop is resolved, vetted and pinned afresh: a redirect names a
        // new host, and the previous hop's addresses say nothing about it.
        const vetted = await vetUrl(target);
        const { url, host } = vetted;
        const addresses = vetted.addresses ?? await resolveHost(host);
        // `pipelining: 0` turns keep-alive off: this Agent carries one response
        // and is never reused, so an idle socket kept for a server's
        // `Keep-Alive: timeout=600` would only be a handle held ten minutes
        // per fetch.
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
