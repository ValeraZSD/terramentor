// Other devices: how a phone gets into an app that answers only its own machine.
//
// With no password the app answers only the computer it runs on (auth.js). A
// password was the one way past that, and setting the first one from a phone
// took a code printed in the server's log — a log a desktop user never sees.
// Two ways in now carry the proof instead:
//
//   - A CONNECTED DEVICE. Settings shows a QR code; the phone that scans it
//     within ten minutes is given its own long-lived key and listed, with a
//     Remove button. Seeing this computer's screen is the proof. The library
//     keeps only a SHA-256 of each key: the key is 32 random bytes, so the hash
//     cannot be turned back into it, and a copy of the library lets nobody in.
//
//   - THE COMPUTER'S OWN TAILSCALE ACCOUNT. `tailscale serve` tells the app who
//     is connecting (`Tailscale-User-Login`), strips that header from anything
//     arriving with one already, and adds none for tagged devices or Funnel. A
//     request it relays for the account this computer is signed in to Tailscale
//     with is the owner on another of their devices, so it is let in with no
//     password and no code — which is what works from a hotel with nobody at
//     the computer. On by default, one switch in Settings, and ONLY while no
//     password is set (see remoteAccessOf).
//
// What the second one rests on: the header is believed only on a request that
// looks exactly like `tailscale serve` relaying to this computer
// (tailscaleLoginOf). Any program on this machine could send the same thing,
// so it is worth what a request from this machine is worth, and no more. In
// the desktop app a request from this machine is worth the owner proof, which
// serve cannot add, so there the Tailscale daemon itself must hold the other
// end of the connection and the relayed device must not be this computer
// (openedByTailscale, below). A local reverse proxy that forwards a client's headers unchanged and keeps
// the tailnet Host would defeat it, as it would any proxy-asserted identity.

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

// --- connected devices -------------------------------------------------------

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
    if (!row) return null;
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
    return q().list.all().map(r => ({ id: r.id, name: r.name, via: r.via, createdAt: r.created_at, lastSeenAt: r.last_seen_at }));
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

// --- the QR code's one-time offer ----------------------------------------------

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

// --- Tailscale ----------------------------------------------------------------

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
 * For the gates: stand in for the CLI (`fn(args)` → stdout, null, or a
 * failure as runTailscaleCli gives one). A gate must never reach the
 * machine's real Tailscale: with a guard mutated away, "Turn it on" really
 * ran `tailscale serve` for a test server's port.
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
 * Why `tailscale serve --bg` did not share the app, from what the CLI said
 * (a failure from runTailscaleCli, or the stdout of a run that served
 * nothing): `{ kind, link?, reason? }`. `kind` is a closed vocabulary, the one
 * thing the activity log keeps: `enable` (Serve is not turned on for this
 * tailnet: `link` turns it on), `denied` (the CLI was not allowed: `reason` is
 * its own first line), `signed-out`, `not-running`, `timeout`, `other`
 * (`reason`, when it said anything). Texts measured in tailscale/tailscale
 * cmd/tailscale/cli (serve_v2.go, cli.go, diag.go) and client/local.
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

/** An address as compared here: lower case, no IPv4-mapped prefix. */
const bareIp = (ip) => String(ip || '').trim().toLowerCase().replace(/^::ffff:/, '');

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

const isLoopback = (ip) => ip === '::1' || ip.startsWith('127.') || ip.startsWith('::ffff:127.');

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
 * How a request from another device is let in without the password:
 * 'device' (a connected device's key), 'tailscale' (the computer's own
 * Tailscale account), or null. Stored on `req.remoteAccess` by
 * `identifyRemoteAccess`, which runs before every /api route.
 *
 * Tailscale counts only once the owner turned it on, and only while NO
 * password is set. The header it rests on is
 * one any program on this computer could also send, so it is exactly as
 * trustworthy as a request from this computer — which is let in without a
 * password and stopped by one. A password set means the owner does not trust
 * everything on this machine, and then neither does this.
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
//   - Windows: `netstat -ano` names its process; it must be the Tailscale
//     service's or one the service started (measured on tailscale 1.104.7:
//     serve connects from a child of the service). A standard account can
//     neither run a program as the service nor give one the service as its
//     parent.
//   - Linux: /proc/net/tcp names its owner; the daemon runs as root.
//   - Anywhere else, or when the answer cannot be read: not the daemon, so the
//     Tailscale path stays closed there and the proof or a password decides.
//
// Asked once per connection: `tailscale serve` keeps its connections open.

const SYSTEM_ROOT = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
const NETSTAT_EXE = path.join(SYSTEM_ROOT, 'System32', 'NETSTAT.EXE');
const POWERSHELL_EXE = path.join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
// The Tailscale service's process and the processes it started, one id a line.
const DAEMON_PIDS_SCRIPT = "$s = Get-CimInstance Win32_Service -Filter \"Name='Tailscale'\"; "
    + 'if ($s -and $s.ProcessId) { $s.ProcessId; (Get-CimInstance Win32_Process -Filter "ParentProcessId=$($s.ProcessId)").ProcessId }';

const portOfSocketText = (s) => { const m = /:(\d+)$/.exec(s); return m ? Number(m[1]) : null; };
const isLoopbackSocketText = (s) => /^(127\.\d+\.\d+\.\d+|\[::1\]|\[::ffff:127\.\d+\.\d+\.\d+\]):\d+$/i.test(s);

/**
 * The process id `netstat -ano` gives the CLIENT end of a loopback connection
 * to `serverPort` from `peerPort`, or null. The server's own end is listed too,
 * the other way round, and is never the answer.
 */
export function pidOfConnection(text, { serverPort, peerPort }) {
    for (const line of String(text || '').split(/\r?\n/)) {
        const f = line.trim().split(/\s+/);
        if (f.length < 4 || !/^TCP/i.test(f[0])) continue;
        const [, local, foreign] = f;
        if (portOfSocketText(local) !== peerPort || portOfSocketText(foreign) !== serverPort) continue;
        if (!isLoopbackSocketText(local) || !isLoopbackSocketText(foreign)) continue;
        const pid = Number(f[f.length - 1]);
        return Number.isInteger(pid) && pid > 0 ? pid : null;
    }
    return null;
}

/** A /proc/net/tcp{,6} address (`0100007F:CEB4`): `{ loopback, port }`. */
function procAddress(s) {
    const [hex, portHex] = String(s || '').split(':');
    if (!hex || !portHex) return null;
    const port = parseInt(portHex, 16);
    // IPv4 in host (little-endian) order, so 127.x.x.x ends in 7F; IPv6 as four
    // such words: ::1, or ::ffff:127.x.x.x.
    const loopback = /^[0-9A-F]{6}7F$/i.test(hex)
        || /^0{24}01000000$/i.test(hex)
        || /^0{16}FFFF0000[0-9A-F]{6}7F$/i.test(hex);
    return { loopback, port };
}

/** The uid /proc/net/tcp gives the CLIENT end of a loopback connection to `serverPort` from `peerPort`, or null. */
export function uidOfConnection(text, { serverPort, peerPort }) {
    for (const line of String(text || '').split('\n')) {
        const f = line.trim().split(/\s+/);
        if (f.length < 8 || !/^\d+:$/.test(f[0])) continue;
        const local = procAddress(f[1]);
        const remote = procAddress(f[2]);
        if (!local || !remote || local.port !== peerPort || remote.port !== serverPort) continue;
        if (!local.loopback || !remote.loopback) continue;
        const uid = Number(f[7]);
        return Number.isInteger(uid) && uid >= 0 ? uid : null;
    }
    return null;
}

const DAEMON_PIDS_FRESH_MS = 10 * 1000;
let daemonPidsCache = { pids: null, at: 0, pending: null };
/** The Tailscale service's process ids on Windows (see DAEMON_PIDS_SCRIPT), or null; read at most every ten seconds. */
async function tailscaleDaemonPids() {
    if (daemonPidsCache.pids && Date.now() - daemonPidsCache.at < DAEMON_PIDS_FRESH_MS) return daemonPidsCache.pids;
    if (!daemonPidsCache.pending) {
        daemonPidsCache.pending = runCli(POWERSHELL_EXE, ['-NoProfile', '-NonInteractive', '-Command', DAEMON_PIDS_SCRIPT], 10_000)
            .then(stdoutOf)
            .then((out) => {
                const pids = new Set(String(out || '').split(/\r?\n/).map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n > 0));
                daemonPidsCache = { pids: pids.size ? pids : null, at: Date.now(), pending: null };
                return daemonPidsCache.pids;
            }, () => { daemonPidsCache = { pids: null, at: 0, pending: null }; return null; });
    }
    return daemonPidsCache.pending;
}

/**
 * Whether the Tailscale daemon holds the client end of this loopback
 * connection: true, false, or null when it cannot be told.
 */
async function connectionOwnerIsTailscale({ localPort, remotePort, remoteAddress }) {
    const ends = { serverPort: localPort, peerPort: remotePort };
    if (process.platform === 'win32') {
        const v6 = remoteAddress.includes(':') && !remoteAddress.startsWith('::ffff:');
        const pid = pidOfConnection(stdoutOf(await runCli(NETSTAT_EXE, ['-ano', '-p', v6 ? 'TCPv6' : 'TCP'], 10_000)), ends);
        if (pid == null) return null;
        const daemon = await tailscaleDaemonPids();
        return daemon ? daemon.has(pid) : null;
    }
    if (process.platform === 'linux') {
        const file = remoteAddress.includes(':') && !remoteAddress.startsWith('::ffff:') ? '/proc/net/tcp6' : '/proc/net/tcp';
        const text = await readFile(file, 'utf8').catch(() => null);
        const uid = text == null ? null : uidOfConnection(text, ends);
        return uid == null ? null : uid === 0;
    }
    return null;
}
let connectionOwner = connectionOwnerIsTailscale;

/** For the gates: stand in for the lookup (`fn({ localPort, remotePort, remoteAddress })` → true, false or null). */
export function setConnectionOwnerForTest(fn) {
    connectionOwner = fn || connectionOwnerIsTailscale;
}

const connectionVerdicts = new WeakMap(); // socket -> Promise<boolean>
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
        .then(() => connectionOwner({ localPort: socket.localPort, remotePort: socket.remotePort, remoteAddress: String(socket.remoteAddress) }))
        .then((v) => v, () => null)
        .then((v) => {
            if (v === null || v === undefined) connectionVerdicts.delete(socket);
            return v === true;
        });
    connectionVerdicts.set(socket, asked);
    return asked;
}

// --- where a phone can reach this app ----------------------------------------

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
    // Bound to every address: the first private one on a real adapter. WSL,
    // Hyper-V, Docker and VM adapters carry private addresses too, and often
    // come first, which put a QR on a network no phone is on.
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
