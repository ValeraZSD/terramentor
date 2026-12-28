// Other devices: how a phone gets into an app that answers only its own machine
// when no password is set (auth.js). Two ways in carry the proof:
//
//   - A CONNECTED DEVICE. The phone that scans the Settings QR code within ten
//     minutes gets its own long-lived key and is listed with a Remove button. The
//     library keeps only a SHA-256 of each key (32 random bytes), so a copy of
//     the library lets nobody in.
//
//   - THE COMPUTER'S OWN TAILSCALE ACCOUNT. `tailscale serve` sends
//     `Tailscale-User-Login`, strips any incoming copy, and adds none for tagged
//     devices or Funnel. A request relayed for the account this computer is
//     signed in with is the owner on another device, let in with no password. One
//     switch in Settings, and ONLY while no password is set (remoteAccessOf).
//
// The header is believed only on a request that looks exactly like `tailscale
// serve` relaying to this computer (tailscaleLoginOf). Any program on this
// machine could send the same thing, so it is worth what a request from this
// machine is worth. In the desktop app that is the owner proof, which serve
// cannot add, so there the Tailscale daemon itself must hold the other end of the
// connection and the relayed device must not be this computer
// (openedByTailscale). A local reverse proxy that forwards client headers
// unchanged and keeps the tailnet Host would defeat it, as it would any
// proxy-asserted identity.

import crypto from 'crypto';
import net from 'net';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { readFile } from 'fs/promises';
import db from './database.js';
import { logActivity } from './activityLog.js';

export const DEVICE_COOKIE = 'sp_dev';
/** Browsers cap a cookie's life at 400 days; a connected phone should not have to reconnect sooner. */
export const DEVICE_COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60;
const OFFER_TTL_MS = 10 * 60 * 1000;
const TOUCH_EVERY_MS = 10 * 60 * 1000;

/**
 * `on` turns Tailscale sign-in on; absent (a new library) or `off` is off,
 * because the headers it trusts are ones any program on this computer could
 * send, another account's included. Written only by its own route.
 */
const TAILSCALE_SETTING = 'auth_tailscale_trust';
export const DEVICE_SETTING_KEYS = [TAILSCALE_SETTING];

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const nowIso = () => new Date().toISOString();

let stmts = null;
function q() {
    if (!stmts) {
        stmts = {
            byHash: db.prepare('SELECT id, name, via, created_at, last_seen_at FROM auth_devices WHERE token_hash = ?'),
            insert: db.prepare('INSERT INTO auth_devices (name, via, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)'),
            list: db.prepare('SELECT id, name, via, created_at, last_seen_at FROM auth_devices ORDER BY created_at DESC, id DESC'),
            remove: db.prepare('DELETE FROM auth_devices WHERE id = ?'),
            touch: db.prepare('UPDATE auth_devices SET last_seen_at = ? WHERE id = ?'),
            removeAllBut: db.prepare('DELETE FROM auth_devices WHERE id IS NOT ?'),
            getSetting: db.prepare('SELECT value FROM settings WHERE key = ?'),
            setSetting: db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
        };
    }
    return stmts;
}

const lastTouched = new Map(); // device id -> ms, so a busy phone writes "last used" once per 10 minutes

/** A device unused this long is forgotten: a key nobody carries any more should not stand for ever. */
export const DEVICE_IDLE_MS = 180 * 24 * 60 * 60 * 1000;

/** The connected device a device key belongs to, or null (unknown, or idle past DEVICE_IDLE_MS). */
export function deviceForToken(token) {
    if (!token || typeof token !== 'string' || token.length < 32) return null;
    let row;
    // A failed lookup is an outage, not an unknown device: logged and thrown,
    // so it is never shown to the phone as "connect this device" (the caller,
    // identifyRemoteAccess, still answers a rejection with "not let in").
    try { row = q().byHash.get(sha256(token)); }
    catch (e) { console.error('[devices] device lookup failed:', e.message); throw e; }
    // A computer's sync key opens the sync routes only (computerForKey), never the app.
    if (!row || isComputer(row)) return null;
    const now = Date.now();
    const seen = Date.parse(row.last_seen_at || row.created_at);
    if (!Number.isFinite(seen) || now - seen > DEVICE_IDLE_MS) {
        try { q().remove.run(row.id); } catch { /* refused either way */ }
        return null;
    }
    if (now - (lastTouched.get(row.id) || 0) > TOUCH_EVERY_MS) {
        lastTouched.set(row.id, now);
        try { q().touch.run(nowIso(), row.id); } catch { /* "last used" is a courtesy */ }
    }
    return row;
}

/** Record a new device and return the key its cookie will carry (never stored). */
export function addDevice({ name, via }) {
    const token = crypto.randomBytes(32).toString('base64url');
    const at = nowIso();
    const info = q().insert.run(String(name || 'Device').slice(0, 80), via, sha256(token), at, at);
    return { id: Number(info.lastInsertRowid), token };
}

export function listDevices() {
    return q().list.all().map(r => ({
        id: r.id, name: r.name, via: isComputer(r) ? 'sync' : r.via, createdAt: r.created_at, lastSeenAt: r.last_seen_at,
    }));
}

// ---- computers that sync with this library (server/routes/sync.js) ----------
//
// A desktop app connected to this copy as its sync master keeps a key of its
// own, stored here as a hash beside the phones', listed with Remove. Its `via`
// names the computer's sync device (`sync:<device uuid>`), so connecting the
// same computer again replaces its key instead of adding another. A computer's
// key is good for the sync routes only, and a phone's cookie never for them.
// No idle limit: a laptop back after half a year still holds its edits, and a
// key that should go is removed here, or by a new password (removeDevicesExcept).

const COMPUTER = 'sync:';
// Finer than a phone's: the list says "Active now" of a computer, which asks
// for news once a minute while its app runs.
const COMPUTER_TOUCH_MS = 60 * 1000;
const isComputer = (row) => typeof row?.via === 'string' && row.via.startsWith(COMPUTER);

/** Record a computer's key, replacing any key the same computer had. Returns the key (never stored). */
export function addComputer({ name, device }) {
    const via = COMPUTER + device;
    const token = crypto.randomBytes(32).toString('base64url');
    const at = nowIso();
    const id = db.transaction(() => {
        db.prepare('DELETE FROM auth_devices WHERE via = ?').run(via);
        return Number(q().insert.run(String(name || 'Computer').slice(0, 80), via, sha256(token), at, at).lastInsertRowid);
    })();
    return { id, key: token };
}

/** The computer a sync key belongs to, with its device id, or null. */
export function computerForKey(key) {
    if (!key || typeof key !== 'string' || key.length < 32 || key.length > 256) return null;
    const row = q().byHash.get(sha256(key));
    if (!isComputer(row)) return null;
    const now = Date.now();
    if (now - (lastTouched.get(row.id) || 0) > COMPUTER_TOUCH_MS) {
        lastTouched.set(row.id, now);
        try { q().touch.run(nowIso(), row.id); } catch { /* "last used" is a courtesy */ }
    }
    return { id: row.id, name: row.name, device: row.via.slice(COMPUTER.length) };
}

/** The computers that sync with this library, the latest active first; `currentId` is the one asking. */
export function listComputers(currentId = null) {
    return q().list.all().filter(isComputer)
        .map(r => ({ id: r.id, name: r.name, current: r.id === currentId, connectedAt: r.created_at, lastSeenAt: r.last_seen_at }))
        .sort((a, b) => String(b.lastSeenAt ?? '').localeCompare(String(a.lastSeenAt ?? '')) || b.id - a.id);
}

export function removeDevice(id) {
    lastTouched.delete(Number(id));
    return q().remove.run(Number(id)).changes > 0;
}

/**
 * A changed password is the answer to "something leaked", so it ends every
 * connected device too, except the one that changed it.
 */
export function removeDevicesExcept(keepId) {
    lastTouched.clear();
    return q().removeAllBut.run(keepId ?? null).changes;
}

/**
 * A name a person recognises in the list: "Chrome on Android". Read off the
 * User-Agent once, when the device connects. Data, not interface text.
 */
export function deviceName(userAgent) {
    const ua = String(userAgent || '');
    const system = /iPhone/.test(ua) ? 'iPhone'
        : /iPad/.test(ua) ? 'iPad'
            : /Android/.test(ua) ? 'Android'
                : /CrOS/.test(ua) ? 'ChromeOS'
                    : /Windows/.test(ua) ? 'Windows'
                        : /Mac OS X|Macintosh/.test(ua) ? 'Mac'
                            : /Linux/.test(ua) ? 'Linux' : '';
    const browser = /SamsungBrowser/.test(ua) ? 'Samsung Internet'
        : /EdgA?\//.test(ua) ? 'Edge'
            : /Firefox|FxiOS/.test(ua) ? 'Firefox'
                : /OPR\//.test(ua) ? 'Opera'
                    : /Chrome|CriOS/.test(ua) ? 'Chrome'
                        : /Safari/.test(ua) ? 'Safari' : '';
    if (browser && system) return `${browser} on ${system}`;
    return browser || system || 'Device';
}

let offer = null; // { code, expires } — one at a time; showing a new code retires the old one

export function createPairingOffer() {
    offer = { code: crypto.randomBytes(24).toString('base64url'), expires: Date.now() + OFFER_TTL_MS };
    return { code: offer.code, expiresAt: new Date(offer.expires).toISOString() };
}

/** Spend the offer if `code` is it and still fresh. True once, then never again. */
export function claimPairingOffer(code) {
    if (!offer || typeof code !== 'string') return false;
    if (Date.now() > offer.expires) { offer = null; return false; }
    const a = Buffer.from(code);
    const b = Buffer.from(offer.code);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    offer = null;
    return true;
}

/**
 * Where the CLI lives. The installed path FIRST: a bare name is looked up on
 * PATH (and, on Windows, possibly the working directory), which is the copy
 * a planted `tailscale.exe` would win; PATH is the fallback for other installs.
 */
function tailscaleCandidates() {
    if (process.platform === 'win32') return ['C:\\Program Files\\Tailscale\\tailscale.exe', 'tailscale'];
    if (process.platform === 'darwin') return ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', 'tailscale'];
    return ['tailscale'];
}

/**
 * The link `tailscale serve` prints when Serve is not yet turned on for the
 * tailnet (cmd/tailscale/cli `enableFeatureInteractive`, to stdout), after
 * which it WAITS for someone to turn it on. Only Tailscale's own host: the
 * page makes this a button, so nothing else the CLI printed may become one.
 * It counts only once whitespace follows it (the CLI ends the line): output
 * read as it arrives may stop mid-link, and a cut link opens the wrong page.
 */
const ENABLE_LINK = /https:\/\/login\.tailscale\.com\/f\/[A-Za-z0-9._~\-/?=&%]+(?=\s)/;

/**
 * Run the Tailscale CLI. Its stdout when it succeeds; when it ran and failed,
 * what it said: `{ failed: true, stdout, stderr, timedOut }`; null when no
 * copy of it is there at all. `stopOn`: end the run as soon as stdout matches
 * (the enable link: the CLI would otherwise wait for a person, and the
 * timeout would end it with nothing to show for the wait).
 */
async function runTailscaleCli(args, timeout = 5000, options = {}) {
    for (const bin of tailscaleCandidates()) {
        const result = await runCli(bin, args, timeout, options);
        // Only a binary that is not THERE sends us on to the next name. A real
        // failure (a refusal, a timeout) is the answer: running a second copy
        // would retry `serve --bg`, and a bare name may resolve to whatever
        // sits in the working directory.
        if (result !== null) return result;
    }
    return null;
}
/**
 * One run of one binary, as runTailscaleCli describes (null = not there).
 * Exported for the gates, which drive it with a stand-in program, never
 * with Tailscale.
 */
export function runCli(bin, args, timeout, { stopOn = null } = {}) {
    return new Promise((resolve) => {
        let stopped = false;
        const child = execFile(bin, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (!err) return resolve(String(stdout));
            if (err.code === 'ENOENT') return resolve(null);
            resolve({ failed: true, stdout: String(stdout || ''), stderr: String(stderr || ''), timedOut: !stopped && !!err.killed });
        });
        if (stopOn && child.stdout) {
            let seen = '';
            child.stdout.on('data', (chunk) => {
                if (stopped) return;
                seen += chunk;
                if (stopOn.test(seen)) { stopped = true; child.kill(); }
            });
        }
    });
}
export { ENABLE_LINK };
let runTailscale = runTailscaleCli;

/** A run's stdout when it succeeded, else null (absent, refused, slow). */
const stdoutOf = (result) => (typeof result === 'string' ? result : null);

/**
 * For the gates: stand in for the CLI (`fn(args)` → stdout, null, or a failure
 * as runTailscaleCli gives one). A gate must never reach the machine's real
 * Tailscale.
 */
export function setTailscaleRunnerForTest(fn) {
    runTailscale = fn || runTailscaleCli;
}

/** Run the Tailscale CLI with JSON output; null when it is absent, stopped or slow. */
async function tailscaleJson(args) {
    const out = stdoutOf(await runTailscale(args));
    if (out == null) return null;
    try { return JSON.parse(out); } catch { return null; }
}

/** The CLI's first line of words: no colour codes or control bytes, at most 200 characters. */
function firstLineOf(text) {
    const line = String(text || '')
        .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
        .split(/\r?\n/)
        .map(l => l.replace(/[\x00-\x1f\x7f]/g, '').trim())
        .find(Boolean) || '';
    return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/**
 * Why `tailscale serve --bg` did not share the app, from what the CLI said: `{
 * kind, link?, reason? }`. `kind` is a closed vocabulary, the one thing the
 * activity log keeps: `enable` (Serve is not turned on for this tailnet: `link`
 * turns it on), `denied` (`reason` is its first line), `signed-out`,
 * `not-running`, `timeout`, `other` (`reason`, if it said anything).
 */
export function serveProblemOf(result) {
    const r = typeof result === 'string' ? { stdout: result, stderr: '' } : (result || {});
    const said = `${r.stdout || ''}\n${r.stderr || ''}`;
    const link = ENABLE_LINK.exec(said)?.[0];
    if (link) return { kind: 'enable', link };
    const reason = firstLineOf(r.stderr) || firstLineOf(r.stdout);
    if (/access denied|permission denied|requires root|--operator/i.test(said)) return { kind: 'denied', reason };
    if (/no self node|no netmap|needs ?login|not logged in|logged out/i.test(said)) return { kind: 'signed-out' };
    if (/failed to connect to local|is tailscale running|doesn't appear to be running/i.test(said)) return { kind: 'not-running' };
    if (r.timedOut) return { kind: 'timeout' };
    return reason ? { kind: 'other', reason } : { kind: 'other' };
}

/**
 * This computer on Tailscale: `{ login, host, ips }` — the login it is signed
 * in with, its own name on the tailnet (`pc.tail1234.ts.net`) and its own
 * tailnet addresses — or null (no Tailscale, not running, or a TAGGED machine,
 * which belongs to no person and so has no owner to recognise).
 */
export function ownerFromStatus(status) {
    const self = status && status.Self;
    if (!self || status.BackendState !== 'Running') return null;
    if (Array.isArray(self.Tags) && self.Tags.length) return null;
    const user = status.User && status.User[self.UserID];
    const login = user && typeof user.LoginName === 'string' ? user.LoginName.trim() : '';
    const host = typeof self.DNSName === 'string' ? self.DNSName.trim().replace(/\.$/, '').toLowerCase() : '';
    const ips = Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs.filter(ip => typeof ip === 'string').map(bareIp) : [];
    return login && login !== 'tagged-devices' && host ? { login, host, ips } : null;
}

/**
 * An address as compared here: lower case, IPv6 in its canonical form (so
 * `fd7a:115c:a1e0:0:0:0:0:7` is `fd7a:115c:a1e0::7`), and an IPv4-mapped
 * address as the IPv4 address it carries.
 */
function bareIp(ip) {
    let s = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (net.isIPv6(s)) {
        try { s = new URL(`http://[${s}]`).hostname.replace(/^\[|\]$/g, ''); } catch { /* kept as typed */ }
        const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s);
        if (mapped) {
            const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16);
            s = `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
        }
    }
    return s;
}

/** A minute: signing out of Tailscale or switching accounts reaches the app that quickly. */
const OWNER_FRESH_MS = 60 * 1000;
let ownerCache = { self: null, at: 0, pending: null };

/** This computer on Tailscale (see ownerFromStatus), refreshed at most once a minute; one CLI run at a time. */
async function tailscaleSelf() {
    if (Date.now() - ownerCache.at < OWNER_FRESH_MS) return ownerCache.self;
    if (!ownerCache.pending) {
        ownerCache.pending = runTailscale(['status', '--json'])
            .then(stdoutOf)
            .then((out) => {
                let status = null;
                try { status = out == null ? null : JSON.parse(out); } catch { /* not JSON */ }
                // No answer at all (slow, refused) is asked again next time;
                // only a real answer is kept for the minute.
                ownerCache = { self: ownerFromStatus(status), at: out == null ? 0 : Date.now(), pending: null };
                return ownerCache.self;
            })
            .catch(() => { ownerCache = { self: null, at: 0, pending: null }; return null; });
    }
    return ownerCache.pending;
}

/** The login this computer is signed in to Tailscale with, or null. */
export async function tailscaleOwner() {
    return (await tailscaleSelf())?.login ?? null;
}

/** For the gates: put this computer's Tailscale identity in the cache without a CLI. */
export function setTailscaleOwnerForTest(login, host = 'desk.tail1234.ts.net', ips = []) {
    ownerCache = { self: login ? { login, host, ips: ips.map(bareIp) } : null, at: login === undefined ? 0 : Date.now(), pending: null };
}

export function tailscaleTrustOn() {
    try { return q().getSetting.get(TAILSCALE_SETTING)?.value === 'on'; } catch { return false; }
}
export function setTailscaleTrust(on) {
    q().setSetting.run(TAILSCALE_SETTING, on ? 'on' : 'off');
}

export const isLoopback = (ip) => ip === '::1' || ip.startsWith('127.') || ip.startsWith('::ffff:127.');

/** Tailscale's addresses: 100.64.0.0/10 and fd7a:115c:a1e0::/48. */
export function isTailnetAddress(ip) {
    const v4 = String(ip || '').replace(/^::ffff:/, '');
    const m = /^100\.(\d+)\.\d+\.\d+$/.exec(v4);
    if (m) { const b = Number(m[1]); return b >= 64 && b <= 127; }
    return net.isIPv6(String(ip || '')) && /^fd7a:115c:a1e0:/i.test(String(ip));
}

/** Headers another proxy or tunnel (Cloudflare, nginx, ngrok) adds and `tailscale serve` does not. */
const OTHER_PROXY_HEADERS = ['forwarded', 'x-real-ip', 'cf-connecting-ip', 'cf-ray', 'true-client-ip', 'x-client-ip', 'fly-client-ip'];

/**
 * What `tailscale serve` claims about this request: `{ login, host }`, or
 * null. It must look like serve and nothing else: the connection itself from
 * this machine (serve connects over loopback), exactly ONE relayed address and
 * that one a tailnet address, no header another proxy or tunnel adds, and a
 * Host that is a `.ts.net` name. A tunnel that forwards a client's headers
 * (cloudflared, ngrok) fails on the Host — the caller then compares it with
 * THIS computer's own name — and 100.64.0.0/10 is also carrier NAT space, so
 * the address alone proves nothing.
 */
export function tailscaleLoginOf(req) {
    const h = req.headers || {};
    const login = h['tailscale-user-login'];
    if (typeof login !== 'string' || !login.trim()) return null;
    if (!isLoopback(String(req.socket?.remoteAddress || ''))) return null;
    const hops = String(h['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
    if (hops.length !== 1 || !isTailnetAddress(hops[0]) || !isTailnetAddress(req.ip)) return null;
    if (OTHER_PROXY_HEADERS.some(k => h[k] !== undefined)) return null;
    // The REAL Host, which serve sets to the tailnet name (measured). An
    // X-Forwarded-Host is only a second copy of it: one that disagrees is a
    // client's word a proxy passed along, never a reason to believe.
    const bare = (v) => String(v || '').replace(/:\d+$/, '').toLowerCase();
    const host = bare(h.host);
    if (!host.endsWith('.ts.net')) return null;
    if (h['x-forwarded-host'] !== undefined && bare(h['x-forwarded-host']) !== host) return null;
    return { login: login.trim(), host, ip: hops[0] };
}

const PEER_FRESH_MS = 60 * 1000;
const PEER_CACHE_MAX = 256;
const peerCache = new Map(); // tailnet ip -> { login, at }, oldest first
const peerPending = new Map(); // tailnet ip -> the CLI run in flight
let peersForTest = null;

/**
 * Who Tailscale ITSELF says owns a tailnet address (`tailscale whois`), or
 * null (not a peer, a tagged device, no Tailscale). The headers say who serve
 * relayed; this asks the daemon directly, so a header a proxy passed along
 * cannot make an address belong to the owner.
 */
async function loginOfPeer(ip) {
    if (peersForTest) return peersForTest[ip] ?? null;
    if (!isTailnetAddress(ip)) return null;
    const hit = peerCache.get(ip);
    if (hit && Date.now() - hit.at < PEER_FRESH_MS) return hit.login;
    // A page load sends a dozen requests at once: they share ONE CLI run.
    let pending = peerPending.get(ip);
    if (!pending) {
        pending = runTailscale(['whois', '--json', ip])
            .then(stdoutOf)
            .then((out) => {
                if (out == null) return null; // no answer: not remembered as "nobody"
                let who = null;
                try { who = JSON.parse(out); } catch { /* "peer not found" is plain text */ }
                const login = loginFromWhois(who);
                if (peerCache.size >= PEER_CACHE_MAX) peerCache.delete(peerCache.keys().next().value);
                peerCache.set(ip, { login, at: Date.now() });
                return login;
            })
            .finally(() => peerPending.delete(ip));
        peerPending.set(ip, pending);
    }
    return pending;
}

/** The login a `tailscale whois --json` answer gives an address, or null (no peer, a tagged device, no profile). */
export function loginFromWhois(who) {
    if (!who || typeof who !== 'object') return null;
    if (Array.isArray(who.Node?.Tags) && who.Node.Tags.length > 0) return null;
    const login = who.UserProfile?.LoginName;
    return typeof login === 'string' && login.trim() ? login.trim() : null;
}

/** For the gates: who owns which tailnet address, without a CLI (null = ask the CLI). */
export function setTailscalePeersForTest(map) {
    peersForTest = map;
    peerCache.clear();
}

/**
 * How a request from another device is let in without the password: 'device' (a
 * connected device's key), 'tailscale' (the computer's own Tailscale account),
 * or null. Stored on `req.remoteAccess` by `identifyRemoteAccess`, which runs
 * before every /api route.
 *
 * Tailscale counts only once the owner turned it on, and only while NO password
 * is set: its header is one any program on this computer could send, so it is
 * exactly as trustworthy as a request from this computer, which a password
 * stops.
 */
export async function remoteAccessOf(req, cookies, { passwordSet = false, ownerProof = false } = {}) {
    const device = deviceForToken(cookies[DEVICE_COOKIE]);
    if (device) { req.device = device; return 'device'; }
    if (passwordSet || !tailscaleTrustOn()) return null;
    const claim = tailscaleLoginOf(req);
    if (!claim) return null;
    const self = await tailscaleSelf();
    if (!self || self.login.toLowerCase() !== claim.login.toLowerCase() || self.host !== claim.host) return null;
    // And Tailscale itself must agree that the relayed address is the owner's.
    const peer = await loginOfPeer(claim.ip);
    if (!peer || peer.toLowerCase() !== self.login.toLowerCase()) return null;
    if (ownerProof) {
        // Under the desktop owner proof, "this computer" is not enough: the
        // headers must come from the Tailscale daemon itself, relaying another
        // device. A browser on this computer opening its own tailnet name is
        // relayed by the real daemon with the owner's login (measured), so this
        // computer's own addresses count as this computer: the proof decides.
        const ips = Array.isArray(self.ips) ? self.ips : [];
        if (!ips.length || ips.includes(bareIp(claim.ip))) return null;
        if (!(await openedByTailscale(req.socket))) return null;
    }
    return 'tailscale';
}

// --- which program opened a loopback connection ------------------------------
//
// Under the desktop launcher (auth.js `ownerProofRequired`) a loopback request
// is the owner's only with the owner proof, and `tailscale serve` relays the
// owner's other devices with no proof, in headers any account on this computer
// can type. What another account cannot make is a connection that belongs to
// the Tailscale daemon, so there the Tailscale path also asks which program
// holds the client end of the connection:
//
//   - Windows: `netstat -ano` names the process at the client end, the row
//     matched on both addresses and both ports (another account can open a
//     connection from 127.0.0.2 on the daemon's own client port). It must be
//     the Tailscale service's process, or one whose parent is the service and
//     that started after it: a parent id outlives its process and can be given
//     to a new one, so the id alone proves nothing. Measured on tailscale
//     1.104.7: serve connects from a child of the service. A standard account
//     can neither run a program as the service nor give one the service as its
//     parent. Both tables are read after the request arrived.
//   - Linux: /proc/net/tcp and tcp6 name the owner of the ESTABLISHED row with
//     both ends; the daemon runs as root.
//   - Anywhere else, or when the answer cannot be read: not the daemon, so the
//     Tailscale path stays closed there and the proof or a password decides.
//
// Asked once per connection (`tailscale serve` keeps its connections open);
// each table is read by one program at a time, and connections that ask while
// it runs share the read after it.

const SYSTEM_ROOT = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
const NETSTAT_EXE = path.join(SYSTEM_ROOT, 'System32', 'NETSTAT.EXE');
const POWERSHELL_EXE = path.join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
// The Tailscale service's process (`S <pid> <created>`) and the processes
// whose parent id is the service's (`C <pid> <created>`), creation as a FILETIME.
const SERVICE_PROCESSES_SCRIPT = "$s = Get-CimInstance Win32_Service -Filter \"Name='Tailscale'\"; "
    + "if ($s -and $s.ProcessId) { $p = Get-CimInstance Win32_Process -Filter \"ProcessId=$($s.ProcessId)\"; "
    + "if ($p) { 'S ' + $p.ProcessId + ' ' + $p.CreationDate.ToFileTimeUtc(); "
    + "Get-CimInstance Win32_Process -Filter \"ParentProcessId=$($s.ProcessId)\" | ForEach-Object { 'C ' + $_.ProcessId + ' ' + $_.CreationDate.ToFileTimeUtc() } } }";

/** An endpoint as compared here: `address|port`, IPv6 canonical, an IPv4-mapped address as plain IPv4. */
function endpointKey(address, port) {
    return `${bareIp(address)}|${Number(port)}`;
}

/** A netstat endpoint (`127.0.0.1:53044`, `[::1]:53044`) as an endpointKey, or null. */
function netstatEndpoint(text) {
    const m = /^\[?([^\]]*?)\]?:(\d+)$/.exec(String(text || ''));
    return m ? endpointKey(m[1], m[2]) : null;
}

/**
 * The process id `netstat -ano` gives the client end of one connection, or
 * null: `client` and `server` are `{ address, port }`. Only a row with both
 * ends exactly; a closed connection waiting out TIME_WAIT (process 0) is not
 * an owner, and two owners for one connection is no answer.
 */
export function pidOfConnection(text, { client, server }) {
    const from = endpointKey(client.address, client.port);
    const to = endpointKey(server.address, server.port);
    const pids = new Set();
    for (const line of String(text || '').split(/\r?\n/)) {
        const f = line.trim().split(/\s+/);
        if (f.length < 4 || !/^TCP/i.test(f[0])) continue;
        if (netstatEndpoint(f[1]) !== from || netstatEndpoint(f[2]) !== to) continue;
        const pid = Number(f[f.length - 1]);
        if (Number.isInteger(pid) && pid > 0) pids.add(pid);
    }
    return pids.size === 1 ? [...pids][0] : null;
}

/** A /proc/net/tcp{,6} endpoint (`0100007F:CEB4`) as an endpointKey, or null. */
function procEndpoint(text) {
    const [hex, portHex] = String(text || '').split(':');
    if (!/^([0-9A-F]{8}|[0-9A-F]{32})$/i.test(hex || '') || !/^[0-9A-F]{4}$/i.test(portHex || '')) return null;
    // Each 32-bit word in host (little-endian) order: 127.0.0.1 is 0100007F.
    const bytes = hex.match(/.{8}/g).flatMap(w => w.match(/../g).reverse().map(b => parseInt(b, 16)));
    const address = bytes.length === 4
        ? bytes.join('.')
        : Array.from({ length: 8 }, (_, i) => ((bytes[2 * i] << 8) | bytes[2 * i + 1]).toString(16)).join(':');
    return endpointKey(address, parseInt(portHex, 16));
}

/**
 * The uid /proc/net/tcp{,6} gives the client end of one ESTABLISHED
 * connection (state 01), or null: `client` and `server` are `{ address, port }`.
 */
export function uidOfConnection(text, { client, server }) {
    const from = endpointKey(client.address, client.port);
    const to = endpointKey(server.address, server.port);
    const uids = [];
    for (const line of String(text || '').split('\n')) {
        const f = line.trim().split(/\s+/);
        if (f.length < 8 || !/^\d+:$/.test(f[0]) || f[3] !== '01') continue;
        if (procEndpoint(f[1]) !== from || procEndpoint(f[2]) !== to) continue;
        const uid = Number(f[7]);
        if (Number.isInteger(uid) && uid >= 0) uids.push(uid);
    }
    return uids.length === 1 ? uids[0] : null;
}

/**
 * Is `pid` the Tailscale service's process, or one it started? From the
 * output of SERVICE_PROCESSES_SCRIPT: a process whose parent id is the
 * service's counts only if it was created after the service was, and, given
 * `seenBy` (a Windows file time), no later than that: a child created after
 * the connection table was read may have been given the id of the process
 * that held the connection and has since exited.
 */
export function serviceOwnsPid(scriptOutput, pid, { seenBy = null } = {}) {
    let service = null;
    const children = [];
    for (const line of String(scriptOutput || '').split(/\r?\n/)) {
        const m = /^([SC]) (\d+) (\d+)$/.exec(line.trim());
        if (!m) continue;
        const entry = { pid: Number(m[2]), created: BigInt(m[3]) };
        if (m[1] === 'S') service = entry; else children.push(entry);
    }
    if (!service) return null;
    if (pid === service.pid) return true;
    return children.some(c => c.pid === pid && c.created >= service.created && (seenBy == null || c.created <= seenBy));
}

/** Now as a Windows file time (100 ns ticks since 1601 UTC), the clock the service query prints. */
export const fileTimeNow = () => (BigInt(Date.now()) + 11_644_473_600_000n) * 10_000n;

/**
 * Runs of `read`, at most one at a time, each answering only callers that
 * asked before it started (a table read before a connection existed says
 * nothing about it): a caller that arrives mid-run waits for the next run,
 * which every such caller shares and which starts when the current one ends.
 * `since` is the caller's process.hrtime.bigint() when it asked.
 */
export function sharedRun(read) {
    let running = null; // { startedAt, promise }
    let next = null;
    const start = () => {
        const run = { startedAt: process.hrtime.bigint(), promise: null };
        run.promise = read().catch(() => null).finally(() => { if (running === run) running = null; });
        running = run;
        return run.promise;
    };
    return (since) => {
        if (!running) return start();
        if (running.startedAt >= since) return running.promise;
        next ||= running.promise.then(() => { next = null; return start(); });
        return next;
    };
}
const netstatRuns = {
    TCP: sharedRun(async () => stdoutOf(await runCli(NETSTAT_EXE, ['-ano', '-p', 'TCP'], 10_000))),
    TCPv6: sharedRun(async () => stdoutOf(await runCli(NETSTAT_EXE, ['-ano', '-p', 'TCPv6'], 10_000))),
};
const serviceRuns = sharedRun(async () => stdoutOf(await runCli(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-Command', SERVICE_PROCESSES_SCRIPT], 10_000)));
const procRuns = sharedRun(async () => {
    const read = (f) => readFile(f, 'utf8').catch(() => '');
    const text = (await read('/proc/net/tcp')) + '\n' + (await read('/proc/net/tcp6'));
    return text.trim() ? text : null;
});

/** Whether this system has a way to tell which program opened a connection (below). */
export const connectionOwnerReadable = () => process.platform === 'win32' || process.platform === 'linux';

/**
 * Whether the Tailscale daemon holds the client end of this loopback
 * connection: true, false, or null when it cannot be told.
 */
async function connectionOwnerIsTailscale({ localAddress, localPort, remoteAddress, remotePort }) {
    const ends = { client: { address: remoteAddress, port: remotePort }, server: { address: localAddress, port: localPort } };
    const asked = process.hrtime.bigint();
    if (process.platform === 'win32') {
        const table = await netstatRuns[bareIp(remoteAddress).includes(':') ? 'TCPv6' : 'TCP'](asked);
        // The table has been read by now: whatever held the row's id then was
        // created before this moment.
        const seenBy = fileTimeNow();
        const pid = table == null ? null : pidOfConnection(table, ends);
        if (pid == null) return null;
        // Read after the row, so the process now holding that id is the one
        // judged, and a child created since the row was read does not count.
        return serviceOwnsPid(await serviceRuns(process.hrtime.bigint()), pid, { seenBy });
    }
    if (process.platform === 'linux') {
        const table = await procRuns(asked);
        const uid = table == null ? null : uidOfConnection(table, ends);
        return uid == null ? null : uid === 0;
    }
    return null;
}
let connectionOwner = connectionOwnerIsTailscale;

/** For the gates: stand in for the lookup (`fn({ localAddress, localPort, remoteAddress, remotePort })` → true, false or null). */
export function setConnectionOwnerForTest(fn) {
    connectionOwner = fn || connectionOwnerIsTailscale;
}
/** For the gates: the real lookup, run on a socket of their own. */
export const connectionOwnerForTest = (socket) => connectionOwnerIsTailscale(endsOf(socket));

const endsOf = (socket) => ({
    localAddress: String(socket.localAddress || ''), localPort: socket.localPort,
    remoteAddress: String(socket.remoteAddress || ''), remotePort: socket.remotePort,
});

const connectionVerdicts = new WeakMap(); // socket -> Promise<boolean>
let unreadableSaid = false;
/**
 * Did the Tailscale daemon open this loopback connection? Asked once per
 * connection; an answer that could not be read is refused and asked again on
 * the connection's next request.
 */
export function openedByTailscale(socket) {
    if (!socket || !isLoopback(String(socket.remoteAddress || ''))) return Promise.resolve(false);
    const known = connectionVerdicts.get(socket);
    if (known) return known;
    const asked = Promise.resolve()
        .then(() => connectionOwner(endsOf(socket)))
        .then((v) => v, () => null)
        .then((v) => {
            if (v === null || v === undefined) {
                connectionVerdicts.delete(socket);
                if (!unreadableSaid) {
                    unreadableSaid = true;
                    console.warn('[devices] could not tell which program opened a Tailscale connection; it gets in only with the owner proof');
                }
            }
            return v === true;
        });
    connectionVerdicts.set(socket, asked);
    return asked;
}

const isLoopbackHost = (h) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(h);

/**
 * The address to put in the QR code, or null when no phone could reach this
 * app. In order: the address this page was opened at, when that is not this
 * machine's own; the `tailscale serve` site that proxies to this port; the
 * local network address, when the server listens on more than loopback.
 */
export async function phoneAddress(req) {
    const host = String(req.headers.host || '');
    const hostname = host.replace(/:\d+$/, '');
    const proto = (String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()) || (req.secure ? 'https' : 'http');
    if (hostname && !isLoopbackHost(hostname)) return `${proto}://${host}`;

    const port = Number(req.socket?.localPort) || Number(process.env.PORT) || 3001;
    const served = servedAddress(await tailscaleJson(['serve', 'status', '--json']), port);
    if (served) return served;

    const bind = process.env.HOST || '127.0.0.1';
    const scheme = req.secure ? 'https' : 'http';
    if (isLoopbackHost(bind)) return null;
    // Bound to one address: that is the one a phone can reach.
    if (bind !== '0.0.0.0' && bind !== '::' && net.isIP(bind)) return `${scheme}://${net.isIPv6(bind) ? `[${bind}]` : bind}:${port}`;
    // Skip virtual adapters (WSL, Hyper-V, Docker, VMs): their private
    // addresses are on no phone's network.
    const VIRTUAL = /vEthernet|WSL|docker|veth|^br-|virbr|VirtualBox|VMware|Hyper-V/i;
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
        if (VIRTUAL.test(name)) continue;
        for (const a of list || []) {
            if (a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) {
                return `${scheme}://${a.address}:${port}`;
            }
        }
    }
    return null;
}

/** The https address of a `tailscale serve` handler whose proxy target is this port. */
export function servedAddress(serveStatus, port) {
    const web = serveStatus && serveStatus.Web;
    if (!web || typeof web !== 'object') return null;
    const funnel = (serveStatus && serveStatus.AllowFunnel) || {};
    for (const [hostPort, conf] of Object.entries(web)) {
        // A site on Funnel is on the public internet: never an address to hand a phone.
        if (funnel[hostPort]) continue;
        const root = conf && conf.Handlers && conf.Handlers['/'];
        const target = root && typeof root.Proxy === 'string' ? root.Proxy : '';
        const m = /^(?:https?|https\+insecure):\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?\/?$/i.exec(target);
        if (!m || Number(m[1] || (/^https/i.test(target) ? 443 : 80)) !== port) continue;
        const [name, p] = hostPort.split(':');
        return p && p !== '443' ? `https://${name}:${p}` : `https://${name}`;
    }
    return null;
}

/**
 * The HTTPS port to give this app on the tailnet: 443 when nothing holds it,
 * else the first free one from 8443 up. Never a port another site already
 * uses — `tailscale serve --https=443` REPLACES whatever was there, which on a
 * machine running a second copy of the app is that copy's address.
 */
export function chooseServePort(serveStatus) {
    const taken = new Set(Object.keys((serveStatus && serveStatus.TCP) || {}).map(Number));
    for (const hostPort of Object.keys((serveStatus && serveStatus.Web) || {})) taken.add(Number(hostPort.split(':')[1] || 443));
    if (!taken.has(443)) return 443;
    for (let p = 8443; p < 8500; p++) if (!taken.has(p)) return p;
    return null;
}

/** The `tailscale serve` arguments that pass this app on to the tailnet (and only the tailnet: never Funnel). */
export function serveArgs(httpsPort, appPort, appIsHttps) {
    const target = appIsHttps ? `https+insecure://localhost:${appPort}` : `http://127.0.0.1:${appPort}`;
    return ['serve', '--bg', `--https=${httpsPort}`, target];
}

/**
 * What to do, given `tailscale serve status --json` as it stands (null when
 * it could not be read): `{ url }` already served, `{ args }` to run, or
 * `{ refuse: true }`. An unreadable status REFUSES rather than guessing: read
 * as "nothing served", it would pick 443 and replace whatever site is there.
 */
export function planServe(before, appPort, appIsHttps) {
    if (!before || typeof before !== 'object') return { refuse: true };
    const already = servedAddress(before, appPort);
    if (already) return { url: already };
    const httpsPort = chooseServePort(before);
    if (!httpsPort) return { refuse: true };
    return { args: serveArgs(httpsPort, appPort, appIsHttps) };
}

/** The tailnet address this app is served at, or null (not served, or no Tailscale). */
let servedCache = { port: 0, url: null, at: 0 };
export async function servedHere(req) {
    const appPort = Number(req.socket?.localPort) || Number(process.env.PORT) || 3001;
    if (servedCache.port === appPort && Date.now() - servedCache.at < 30_000) return servedCache.url;
    const url = servedAddress(await tailscaleJson(['serve', 'status', '--json']), appPort);
    servedCache = { port: appPort, url, at: Date.now() };
    return url;
}

/**
 * One row in the activity log per press: whether the share took, and if not
 * which KIND of no (serveProblemOf's closed vocabulary). Never the CLI's text,
 * which carries this computer's tailnet name and a link with its node id.
 */
function logServe(outcome, startedAt) {
    const ms = Date.now() - startedAt;
    if (outcome === 'served' || outcome === 'already') logActivity({ area: 'devices', event: 'tailscale.served', detail: outcome, ms });
    else logActivity({ area: 'devices', event: 'tailscale.serve_failed', level: 'warn', detail: outcome, ms });
}

/**
 * Share this app on the owner's tailnet. `{ url }` once it is; otherwise
 * `{ url: null, command, problem }`: the line to run by hand (null when the
 * status could not be read, so no port is safe to name) and why it did not
 * take (serveProblemOf; null for an unreadable status).
 */
export async function serveOnTailnet(req) {
    const startedAt = Date.now();
    const appPort = Number(req.socket?.localPort) || Number(process.env.PORT) || 3001;
    const appIsHttps = !!req.socket?.encrypted;
    const plan = planServe(await tailscaleJson(['serve', 'status', '--json']), appPort, appIsHttps);
    if (plan.url) { logServe('already', startedAt); return { url: plan.url }; }
    // No command here: the status could not be read, so any port suggested
    // could be the one another site holds.
    if (plan.refuse) { logServe('unreadable', startedAt); return { url: null, command: null, problem: null }; }
    const { args } = plan;
    const command = `tailscale ${args.join(' ')}`;
    const ran = await runTailscale(args, 15000, { stopOn: ENABLE_LINK });
    const failed = (problem) => { logServe(problem.kind, startedAt); return { url: null, command, problem }; };
    if (ran == null) return failed({ kind: 'not-running' }); // its status answered a moment ago: gone since
    if (typeof ran !== 'string') return failed(serveProblemOf(ran));
    servedCache.at = 0; // what was "not served" a moment ago may be served now
    const after = await tailscaleJson(['serve', 'status', '--json']);
    // It exited 0, but whether it served cannot be read: said as no answer,
    // never as a failure quoting what may be the CLI's success text.
    if (!after) { logServe('unreadable', startedAt); return { url: null, command: null, problem: null }; }
    const url = servedAddress(after, appPort);
    if (!url) {
        // It exited 0 and served nothing: the enable link it printed says why;
        // any other line it printed is its success text, not a reason.
        const problem = serveProblemOf(ran);
        return failed(problem.kind === 'other' ? { kind: 'other' } : problem);
    }
    logServe('served', startedAt);
    return { url };
}
