// tools/owner-proof-gates.mjs — on a computer shared by several accounts, only
// the library's owner gets in over loopback (server/auth.js, server/instanceKey.js).
//
// Run:  node tools/owner-proof-gates.mjs
//
// createApp() on a loopback port against a scratch library (DB_PATH, VAULT_ROOT
// and DATA_DIR set in-process), started the way the desktop launcher starts it
// (TERRAMENTOR_DESKTOP=1). Every account on a computer reaches 127.0.0.1, so a
// request that arrives over loopback with a loopback Host is "this computer",
// not yet "the owner". The owner is whoever can read `instance.key` beside the
// library, which only the owning account can.
//
// The proofs here are made by THIS file, from the format written down in
// server/instanceKey.js and the key file on disk, never by the server's own
// helpers: a gate that minted its proofs with the code under test would agree
// with any mistake in it.
//
//   1. Another account: no cookie and no proof is refused for library data, and
//      told how to get in (launchRequired), not sent to a setup code.
//   2. The launcher's one-time URL is taken once, sets an HttpOnly SameSite=Strict
//      cookie, and redirects to a clean "/" that keeps no proof. It arrives as
//      another site's navigation (the launcher's page is a file), which the
//      origin guard lets through for this route alone.
//   2b. A request the extension's `authenticate` hook refused gets 401 with a
//      good proof, no cookie, and leaves the proof unspent.
//   3. A spent, expired, other-port, wrong-key or malformed proof sets nothing,
//      and a second cookie jar cannot reuse a proof the first one spent.
//   4. A program on the computer sends a fresh proof per request; a replayed one
//      is refused.
//   5. The cookie: a forged or month-old one is refused, a day-old one renewed.
//   6. Another account cannot set the first password, and relayed or LAN-addressed
//      requests stay "another device" with or without the cookie.
//   6b. Tailscale serve: another account typing serve's headers is refused,
//      for the owner's phone or for this computer's own tailnet address; the
//      daemon's own relay from the owner's phone still gets in, once looked up
//      per connection; a relay of this computer itself, or a connection whose
//      opener cannot be read, needs the owner proof like any local request.
//   6c. Reading who opened a loopback connection from netstat (Windows: rows
//      it printed, and the shape of two clients on one port) and /proc/net/tcp
//      (Linux); each table read by one program at a time.
//   7. Outside the desktop launcher (npm run dev, standalone) nothing changes.
//   8. The MCP server on stdio reads the key and proves itself; with no key it
//      is refused and says what to set, and makes none. Its HTTP listener,
//      which any account can call, sends no proof. The children run on this
//      file's pinned instant too (a preload), never the wall clock.
//   9. The window's owner sets the first password without a code, and from
//      then on the password decides, not the window's cookie.

import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, createServer, request } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'owner-proof-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
process.env.HOST = '127.0.0.1';
process.env.TERRAMENTOR_DESKTOP = '1';
// The window's browser profile, where the window watch keeps its marker
// (server/desktop.js): a scratch folder, as the launcher would name it.
process.env.TERRAMENTOR_BROWSER_PROFILE = join(scratch, 'browser-profile');
mkdirSync(process.env.TERRAMENTOR_BROWSER_PROFILE, { recursive: true });
delete process.env.AUTH_ALLOW_OPEN_REMOTE;

const B = new URL('../server/', import.meta.url).href;
const { default: db, DB_PATH } = await import(B + 'database.js');
const { createApp } = await import(B + 'app.js');
// An extension that refuses a request marked `X-Person: out` and has no
// opinion on any other (section 2b).
const hooks = join(scratch, 'hooks.mjs');
writeFileSync(hooks, "export default { authenticate: (req) => (req.headers['x-person'] === 'out' ? { signedIn: false, fields: {} } : null) };\n");
const { loadExtension } = await import(B + 'extension.js');
await loadExtension(hooks);

// Tailscale (section 6b): a stand-in for its CLI, so this file never reaches the
// machine's real Tailscale, and for the lookup of which program opened a
// loopback connection. The connections this file opens as "the Tailscale
// daemon" are listed by their client address and port; every other one is
// another account. Section 6d runs the real lookup.
const devices = await import(B + 'devices.js');
devices.setTailscaleRunnerForTest(async () => null);
const daemonEnds = new Set();
let ownerLookups = 0;
let ownerLookupFails = false;
const lookedUpPorts = [];
devices.setConnectionOwnerForTest(async ({ remoteAddress, remotePort }) => {
    ownerLookups++;
    lookedUpPorts.push(remotePort);
    return ownerLookupFails ? null : daemonEnds.has(`${remoteAddress}|${remotePort}`);
});

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

if (!DB_PATH.startsWith(scratch)) { console.error(`refusing: the library is ${DB_PATH}, not the scratch one`); process.exit(2); }

// A gate never reads the wall clock: proofs and cookies expire against Date.now.
const T0 = Date.parse('2026-11-27T12:00:00Z');
let clockAt = T0;
Date.now = () => clockAt;
const seconds = () => Math.floor(clockAt / 1000);

const server = createApp().listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const port = server.address().port;

// The key the server made beside the library on its first start.
const keyText = readFileSync(join(scratch, 'instance.key'), 'utf8').trim();
ok('the server made the library\'s key file', /^[0-9a-f]{64}$/.test(keyText), keyText.slice(0, 8));
const KEY = Buffer.from(keyText, 'hex');

/** An owner proof as server/instanceKey.js describes it: v1.<seconds>.<nonce>.<hmac>. */
function proof({ key = KEY, at = seconds(), nonce = crypto.randomBytes(16).toString('hex'), forPort = port } = {}) {
    const mac = crypto.createHmac('sha256', key).update(`terramentor-owner\n${at}\n${nonce}\n${forPort}`).digest('hex');
    return `v1.${at}.${nonce}.${mac}`;
}
/** A window cookie as server/instanceKey.js describes it. */
function cookieValue({ key = KEY, at = seconds(), nonce = crypto.randomBytes(16).toString('hex') } = {}) {
    const mac = crypto.createHmac('sha256', key).update(`terramentor-owner-cookie\n${at}\n${nonce}`).digest('hex');
    return `v1.${at}.${nonce}.${mac}`;
}
const COOKIE = `sp_own_${port}`;

/**
 * One request. `agent`: an http.Agent, or false for a connection of its own.
 * `daemon: true` lists the connection as one the Tailscale daemon opened.
 */
function call(path, { method = 'GET', cookie, host, headers: extra = {}, body, agent, daemon = false } = {}) {
    const headers = { Host: host || `127.0.0.1:${port}`, ...extra };
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return new Promise((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path, method, headers, ...(agent !== undefined ? { agent } : {}) }, (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', c => { text += c; });
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(text); } catch { /* not JSON */ }
                resolve({ status: res.statusCode, body: json, setCookie: res.headers['set-cookie'] || [], headers: res.headers });
            });
        });
        req.on('error', reject);
        // The client side's 'connect' comes before the server reads a byte.
        if (daemon) {
            const mark = (s) => daemonEnds.add(`${s.localAddress}|${s.localPort}`);
            req.on('socket', (s) => { if (s.localPort) mark(s); else s.once('connect', () => mark(s)); });
        }
        if (body !== undefined) req.write(JSON.stringify(body));
        req.end();
    });
}
const ownCookieOf = (r) => r.setCookie.find(c => c.startsWith(`${COOKIE}=`)) || '';
const launch = (p, opts) => call(`/api/auth/launch?proof=${encodeURIComponent(p)}`, opts);

console.log('\n--- 1. another account on this computer ---');
{
    const r = await call('/api/projects');
    ok('no cookie and no proof: library data refused', r.status === 401, `status ${r.status}`);
    ok('…and told to open the app from its icon (launchRequired)', r.body?.launchRequired === true, JSON.stringify(r.body));
    const s = await call('/api/auth/status');
    ok('the status says the same, so the page shows the way in', s.body?.authenticated === false && s.body?.launchRequired === true, JSON.stringify(s.body));
    const w = await call('/api/settings');
    ok('settings refused too', w.status === 401);
    const pub = await call('/api/desktop/status');
    ok('the launcher\'s public probe still answers', pub.status === 200 && pub.body?.app === 'terramentor');
}

console.log('\n--- 2. the launcher\'s one-time URL ---');
let jar = '';
{
    // What a browser sends when the launcher's page (a file: page, so another
    // site to the browser) sends the window on.
    const FROM_THE_PAGE = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
    const p = proof();
    const r = await launch(p, { headers: FROM_THE_PAGE });
    ok('a good proof is answered with a redirect', r.status === 303, `status ${r.status}`);
    ok('…to a clean "/" that keeps no proof (nothing left in history)', r.headers.location === '/', r.headers.location);
    const set = ownCookieOf(r);
    ok('…setting the owner cookie', !!set, r.setCookie.join(' | '));
    ok('…HttpOnly, SameSite=Strict, Path=/', /;\s*HttpOnly/i.test(set) && /;\s*SameSite=Strict/i.test(set) && /;\s*Path=\//i.test(set), set);
    ok('…not cached anywhere', /no-store/.test(String(r.headers['cache-control'])), r.headers['cache-control']);
    jar = set.split(';')[0];
    const data = await call('/api/projects', { cookie: jar });
    ok('with the cookie the library answers', data.status === 200, `status ${data.status}`);
    const s = await call('/api/auth/status', { cookie: jar });
    ok('…and the status says signed in', s.body?.authenticated === true && !s.body?.launchRequired, JSON.stringify(s.body));

    // Only the window's navigation gets past the page-origin check: another
    // site's <img> of the same address, or its navigation to any other route,
    // is refused as before (server/originGuard.js).
    const fromImg = await launch(proof(), { headers: { ...FROM_THE_PAGE, 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'image' } });
    ok('another site\'s image of the launch address is refused, and sets nothing', fromImg.status === 403 && !ownCookieOf(fromImg), `status ${fromImg.status}`);
    const navElsewhere = await call('/api/projects', { cookie: jar, headers: FROM_THE_PAGE });
    ok('another site\'s navigation to a library route is still refused', navElsewhere.status === 403, `status ${navElsewhere.status}`);

    const again = await launch(p);
    ok('the same URL a second time sets nothing', !ownCookieOf(again), again.setCookie.join(' | '));
    ok('…and still lands on the app\'s own page rather than an error', again.status === 303 && again.headers.location === '/');
    const other = await call('/api/projects', { cookie: ownCookieOf(again).split(';')[0] || undefined });
    ok('a second cookie jar cannot reuse the spent URL', other.status === 401);
}

console.log('\n--- 2b. a request the extension refused ---');
{
    // The extension's verdict is final on the public sign-in routes: a good
    // proof on a request it turned away opens nothing and is not spent.
    const FROM_THE_PAGE = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
    const p = proof();
    const refused = await launch(p, { headers: { ...FROM_THE_PAGE, 'X-Person': 'out' } });
    ok('a good proof on a refused request: 401', refused.status === 401, `status ${refused.status}`);
    ok('…sets no owner cookie', !ownCookieOf(refused), refused.setCookie.join(' | '));
    const later = await launch(p, { headers: FROM_THE_PAGE });
    ok('…and leaves the proof unspent: the same URL without the refusal gets in', later.status === 303 && !!ownCookieOf(later), `status ${later.status}`);
}

console.log('\n--- 3. proofs that must not work ---');
{
    const cases = [
        ['made with another key', proof({ key: crypto.randomBytes(32) })],
        ['made for another port', proof({ forPort: port + 1 })],
        ['older than five minutes', proof({ at: seconds() - 5 * 60 - 1 })],
        ['from the future', proof({ at: seconds() + 120 })],
        ['malformed', 'v1.abc.def.0123'],
        ['empty', ''],
        ['a window cookie offered as a proof', cookieValue()],
    ];
    for (const [label, p] of cases) {
        const r = await launch(p);
        ok(`${label}: no cookie`, !ownCookieOf(r), r.setCookie.join(' | '));
    }
    const fresh = await launch(proof({ at: seconds() - 4 * 60 }));
    ok('a proof four minutes old still opens the window (a slow browser start)', !!ownCookieOf(fresh));
    const relayed = await launch(proof(), { headers: { 'X-Forwarded-For': '192.168.1.50' } });
    ok('a good proof relayed from another device sets nothing', !ownCookieOf(relayed));
}

console.log('\n--- 4. a program on the computer (the MCP server) ---');
{
    const p = proof();
    const first = await call('/api/projects', { headers: { 'X-Terramentor-Proof': p } });
    ok('a fresh proof in the header is let in', first.status === 200, `status ${first.status}`);
    const replay = await call('/api/projects', { headers: { 'X-Terramentor-Proof': p } });
    ok('the same header again is refused', replay.status === 401, `status ${replay.status}`);
    const wrong = await call('/api/projects', { headers: { 'X-Terramentor-Proof': proof({ key: crypto.randomBytes(32) }) } });
    ok('a proof made with another key is refused', wrong.status === 401);
    const lan = await call('/api/projects', { headers: { 'X-Terramentor-Proof': proof() }, host: '192.168.1.20:3001' });
    ok('a proof on a request addressed to a LAN name is still another device', lan.status === 401);
}

console.log('\n--- 5. the cookie itself ---');
{
    const forged = `${COOKIE}=${cookieValue({ key: crypto.randomBytes(32) })}`;
    ok('a cookie signed with another key is refused', (await call('/api/projects', { cookie: forged })).status === 401);
    const stale = `${COOKIE}=${cookieValue({ at: seconds() - 31 * 24 * 60 * 60 })}`;
    ok('a cookie older than thirty days is refused', (await call('/api/projects', { cookie: stale })).status === 401);
    const otherPort = `sp_own_${port + 1}=${cookieValue()}`;
    ok('a cookie named for another port is not this server\'s', (await call('/api/projects', { cookie: otherPort })).status === 401);
    const dayOld = `${COOKIE}=${cookieValue({ at: seconds() - 2 * 24 * 60 * 60 })}`;
    const r = await call('/api/projects', { cookie: dayOld });
    ok('a two-day-old cookie works', r.status === 200);
    ok('…and comes back renewed', !!ownCookieOf(r) && ownCookieOf(r).split(';')[0] !== dayOld, r.setCookie.join(' | '));
    const today = await call('/api/projects', { cookie: jar });
    ok('a cookie issued today is not sent again', today.status === 200 && !ownCookieOf(today));
    clockAt = T0 + 3 * 60 * 60 * 1000;
    ok('the window keeps working hours later (an update restarts the server under it)', (await call('/api/projects', { cookie: jar })).status === 200);
    clockAt = T0;
}

console.log('\n--- 6. what stays another device ---');
{
    const setup = await call('/api/auth/setup', { method: 'POST', body: { password: 'a-long-password-1' } });
    ok('another account cannot choose the first password', setup.status === 403, `status ${setup.status}`);
    const relayed = await call('/api/projects', { cookie: jar, headers: { 'X-Forwarded-For': '192.168.1.50' } });
    ok('the cookie on a relayed request is still another device', relayed.status === 401);
    const lan = await call('/api/projects', { cookie: jar, host: '192.168.1.20:3001' });
    ok('…and on a request addressed to a LAN name', lan.status === 401);
    const out = await call('/api/auth/sign-out-everywhere', { method: 'POST', body: {} });
    ok('another account cannot end the connected devices', out.status === 401);
}

console.log('\n--- 6b. Tailscale serve: the real relay, and another account typing its headers ---');
{
    const OWNER = 'owner@example.com';
    const PC = 'desk.tail1234.ts.net';
    const SELF_IP = '100.100.7.7';      // this computer on the tailnet
    const PHONE_IP = '100.101.2.3';     // the owner's phone
    devices.setTailscaleOwnerForTest(OWNER, PC, [SELF_IP, 'fd7a:115c:a1e0::7']);
    devices.setTailscalePeersForTest({ [PHONE_IP]: OWNER, [SELF_IP]: OWNER });
    devices.setTailscaleTrust(true);
    // What `tailscale serve` sends (measured from tailscale 1.104.7 on Windows,
    // a browser on this computer opening its own tailnet name).
    const viaServe = (from, opts = {}) => call('/api/projects', {
        host: PC,
        headers: { 'Tailscale-User-Login': OWNER, 'X-Forwarded-For': from, 'X-Forwarded-Host': PC, 'X-Forwarded-Proto': 'https' },
        agent: false,
        ...opts,
    });

    const forged = await viaServe(PHONE_IP);
    ok('another account typing serve\'s headers for the owner\'s phone: refused', forged.status === 401, `status ${forged.status}`);
    const forgedSelf = await viaServe(SELF_IP);
    ok('…or for this computer\'s own tailnet address: refused', forgedSelf.status === 401, `status ${forgedSelf.status}`);
    const real = await viaServe(PHONE_IP, { daemon: true });
    ok('the daemon\'s own relay from the owner\'s phone still gets in', real.status === 200, `status ${real.status}`);
    const realSelf = await viaServe(SELF_IP, { daemon: true });
    ok('the daemon relaying a browser on THIS computer needs the owner proof like any local request', realSelf.status === 401, `status ${realSelf.status}`);
    ownerLookupFails = true;
    const unknown = await viaServe(PHONE_IP, { daemon: true });
    ok('a connection whose opener cannot be read: refused', unknown.status === 401, `status ${unknown.status}`);
    ownerLookupFails = false;

    const kept = new Agent({ keepAlive: true, maxSockets: 1 });
    ownerLookups = 0;
    const one = await viaServe(PHONE_IP, { daemon: true, agent: kept });
    const two = await viaServe(PHONE_IP, { daemon: true, agent: kept });
    kept.destroy();
    ok('two requests on one kept-alive connection look its opener up once', one.status === 200 && two.status === 200 && ownerLookups === 1,
        `status ${one.status}/${two.status}, lookups ${ownerLookups}`);

    // A lookup that could not be read is not remembered: the same connection
    // is asked again on its next request.
    const retry = new Agent({ keepAlive: true, maxSockets: 1 });
    ownerLookups = 0;
    lookedUpPorts.length = 0;
    ownerLookupFails = true;
    const failed = await viaServe(PHONE_IP, { daemon: true, agent: retry });
    ownerLookupFails = false;
    const again = await viaServe(PHONE_IP, { daemon: true, agent: retry });
    retry.destroy();
    ok('a kept-alive connection whose first lookup failed is looked up again on its next request',
        failed.status === 401 && again.status === 200 && ownerLookups === 2 && lookedUpPorts[0] === lookedUpPorts[1],
        `status ${failed.status}/${again.status}, lookups ${ownerLookups}, ports ${lookedUpPorts.join('/')}`);

    devices.setTailscaleTrust(false);
    devices.setTailscalePeersForTest(null);
    devices.setTailscaleOwnerForTest(null);
}

console.log('\n--- 6c. reading who opened a loopback connection ---');
{
    // `netstat -ano -p TCP` on Windows 10: rows 2-5 while `tailscale serve`
    // relayed one request to a listener on 38791 (PID 25952) and a plain curl
    // sent another; each connection is listed once from each end. Rows 6-9 are
    // the shape netstat printed for two clients on one port, one from
    // 127.0.0.1 and one from 127.0.0.2 (owners changed here so the two can be
    // told apart): another account can open the second beside the daemon's.
    const NETSTAT = [
        '',
        'Active Connections',
        '',
        '  Proto  Local Address          Foreign Address        State           PID',
        '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1180',
        '  TCP    127.0.0.1:38791        127.0.0.1:53044        ESTABLISHED     25952',
        '  TCP    127.0.0.1:53044        127.0.0.1:38791        ESTABLISHED     9688',
        '  TCP    127.0.0.1:38791        127.0.0.1:53045        ESTABLISHED     25952',
        '  TCP    127.0.0.1:53045        127.0.0.1:38791        ESTABLISHED     10700',
        '  TCP    127.0.0.1:57061        127.0.0.1:57062        ESTABLISHED     46892',
        '  TCP    127.0.0.1:57061        127.0.0.2:57062        ESTABLISHED     46892',
        '  TCP    127.0.0.1:57062        127.0.0.1:57061        ESTABLISHED     9688',
        '  TCP    127.0.0.2:57062        127.0.0.1:57061        ESTABLISHED     7777',
        '  TCP    127.0.0.1:57070        127.0.0.1:57061        TIME_WAIT       0',
        '  TCP    [::1]:57063            [::1]:57061            ESTABLISHED     9688',
        '',
    ].join('\r\n');
    const end = (address, port) => ({ address, port });
    const pidOf = (client, server) => devices.pidOfConnection(NETSTAT, { client, server });
    const L = '127.0.0.1';
    ok('Windows: the program at the client end of the relayed connection (the daemon\'s child), not the server\'s end',
        pidOf(end(L, 53044), end(L, 38791)) === 9688, String(pidOf(end(L, 53044), end(L, 38791))));
    ok('…and of the plain one', pidOf(end(L, 53045), end(L, 38791)) === 10700);
    ok('…a client on the daemon\'s port from 127.0.0.2 is its own program, not the daemon',
        pidOf(end('127.0.0.2', 57062), end(L, 57061)) === 7777, String(pidOf(end('127.0.0.2', 57062), end(L, 57061))));
    ok('…while the daemon\'s own row still reads as the daemon', pidOf(end(L, 57062), end(L, 57061)) === 9688);
    ok('…a connection waiting out TIME_WAIT has no owner', pidOf(end(L, 57070), end(L, 57061)) === null);
    ok('…::1 is read from its bracketed form', pidOf(end('::1', 57063), end('::1', 57061)) === 9688);
    ok('…and nothing for a connection it does not list', pidOf(end(L, 60000), end(L, 38791)) === null);

    // /proc/net/tcp as the kernel prints it (proc_net_tcp.rst): addresses in
    // hex, each 32-bit word in host order, the port after the colon, the state
    // (01 = ESTABLISHED, 06 = TIME_WAIT) fourth and the uid eighth.
    // 0xCEB4 = 52916, 0x9787 = 38791; 0100007F = 127.0.0.1, 0200007F = 127.0.0.2.
    const PROC = [
        '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
        '   0: 0100007F:9787 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 41001 1 0000000000000000 100 0 0 10 0',
        '   1: 0100007F:CEB4 0100007F:9787 01 00000000:00000000 00:00000000 00000000     0        0 41002 1 0000000000000000 20 4 30 10 -1',
        '   2: 0100007F:9787 0100007F:CEB4 01 00000000:00000000 00:00000000 00000000  1000        0 41003 1 0000000000000000 20 4 30 10 -1',
        '   3: 0100007F:CEB5 0100007F:9787 01 00000000:00000000 00:00000000 00000000  1001        0 41004 1 0000000000000000 20 4 30 10 -1',
        '   4: 0200007F:CEB4 0100007F:9787 01 00000000:00000000 00:00000000 00000000  1001        0 41005 1 0000000000000000 20 4 30 10 -1',
        '   5: 0100007F:CEB8 0100007F:9787 06 00000000:00000000 03:00001770 00000000     0        0 0 3 0000000000000000',
    ].join('\n');
    const PROC6 = [
        '  sl  local_address                         remote address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
        '   0: 00000000000000000000000001000000:CEB7 00000000000000000000000001000000:9787 01 00000000:00000000 00:00000000 00000000     0        0 41006 1 0000000000000000 20 4 30 10 -1',
        '   1: 0000000000000000FFFF00000100007F:CEB9 0000000000000000FFFF00000100007F:9787 01 00000000:00000000 00:00000000 00000000     0        0 41007 1 0000000000000000 20 4 30 10 -1',
    ].join('\n');
    const uidOf = (text, client, server) => devices.uidOfConnection(text, { client, server });
    ok('Linux: the owner of the client end of the connection (root), not the server\'s end (1000)',
        uidOf(PROC, end(L, 52916), end(L, 38791)) === 0, String(uidOf(PROC, end(L, 52916), end(L, 38791))));
    ok('…another account\'s connection', uidOf(PROC, end(L, 52917), end(L, 38791)) === 1001);
    ok('…the same port from 127.0.0.2 is that account\'s, not root\'s', uidOf(PROC, end('127.0.0.2', 52916), end(L, 38791)) === 1001);
    ok('…a TIME_WAIT row (always root\'s) is no answer', uidOf(PROC, end(L, 52920), end(L, 38791)) === null);
    ok('…::1 from /proc/net/tcp6', uidOf(PROC6, end('::1', 52919), end('::1', 38791)) === 0);
    ok('…and an IPv4-mapped address from it', uidOf(PROC6, end('::ffff:127.0.0.1', 52921), end('::ffff:127.0.0.1', 38791)) === 0);

    // What the service query printed on Windows 10 (the service is 6956, its
    // child 9688), plus a process whose recorded parent id is the service's but
    // which started before it: an orphan whose parent's id was given again.
    const SERVICE = 'S 6956 134404933600676440\r\nC 9688 134404933608645630\r\nC 4321 134404933500000000\r\n';
    ok('Windows: the service\'s process is the daemon', devices.serviceOwnsPid(SERVICE, 6956) === true);
    ok('…and so is the child it started', devices.serviceOwnsPid(SERVICE, 9688) === true);
    ok('…but not one that started before the service did', devices.serviceOwnsPid(SERVICE, 4321) === false);
    ok('…nor any other process', devices.serviceOwnsPid(SERVICE, 1234) === false);
    ok('…and with no Tailscale service there is no answer', devices.serviceOwnsPid('', 9688) === null);
    // The child's id may have been given again between the connection table
    // read and the service query: a child created after the read is not the
    // process that held the connection.
    ok('a child created after the connection table was read does not count', devices.serviceOwnsPid(SERVICE, 9688, { seenBy: 134404933608645629n }) === false);
    ok('…one created before it does', devices.serviceOwnsPid(SERVICE, 9688, { seenBy: 134404933608645630n }) === true);
    ok('…and the service\'s own process counts whenever it started', devices.serviceOwnsPid(SERVICE, 6956, { seenBy: 1n }) === true);
    const realNow = Date.now;
    let epoch, later;
    try { Date.now = () => 0; epoch = devices.fileTimeNow(); Date.now = () => 1; later = devices.fileTimeNow(); } finally { Date.now = realNow; }
    // 1 Jan 1970 is 116444736000000000 in a file time (ToFileTimeUtc), and a millisecond is 10,000 ticks.
    ok('now as a file time is on the clock the service query prints', epoch === 116444736000000000n && later - epoch === 10000n, `${epoch} ${later}`);

    // Each table is read by one program at a time. A caller that arrives while
    // a read runs is answered by the next read, shared by every such caller,
    // never by the one that started before it asked.
    let reads = 0;
    const pending = [];
    const run = devices.sharedRun(() => { reads++; return new Promise(r => pending.push(r)); });
    const now = () => process.hrtime.bigint();
    const tick = () => new Promise(r => setImmediate(r));
    const first = run(now());
    await tick();
    const during = [run(now()), run(now()), run(now())];
    ok('tables: one read at a time however many connections ask', reads === 1, `reads ${reads}`);
    pending[0]('first');
    const firstAnswer = await first;
    await tick();
    ok('…the connections that asked during it share one read started after it', reads === 2, `reads ${reads}`);
    for (const answer of pending.slice(1)) answer('second');
    const duringAnswers = await Promise.all(during);
    ok('…the first connection gets its own read, the others the next',
        firstAnswer === 'first' && duringAnswers.every(a => a === 'second'), JSON.stringify([firstAnswer, ...duringAnswers]));
    const readsBefore = reads;
    const after = run(now());
    ok('…a connection that asks after both ended starts a fresh read', reads === readsBefore + 1, `reads ${reads}`);
    for (const answer of pending) answer(null);
    await after;
    ok('…and a read that fails answers no table', await devices.sharedRun(() => Promise.reject(new Error('netstat failed')))(now()) === null);
}

console.log('\n--- 6d. the real lookup on a real connection ---');
{
    // Another program holds a connection from 127.0.0.1; this one opens one
    // from 127.0.0.2 on the same client port, as another account could beside
    // the daemon's. Each must read as its own program.
    const accepted = [];
    const listener = net.createServer((s) => accepted.push(s));
    await new Promise(r => listener.listen(0, '127.0.0.1', r));
    const sport = listener.address().port;
    const holder = spawn(process.execPath, ['-e', `const s = require('net').connect(${sport}, '127.0.0.1', () => console.log('port ' + s.localPort)); setTimeout(() => {}, 60000);`],
        { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const heldPort = await new Promise((resolve) => {
        let out = '';
        const timer = setTimeout(() => resolve(null), 15_000);
        holder.stdout.on('data', (d) => { out += d; const m = /port (\d+)/.exec(out); if (m) { clearTimeout(timer); resolve(Number(m[1])); } });
    });
    const twoWays = process.platform === 'win32' || process.platform === 'linux';
    const beside = heldPort && twoWays ? await new Promise((resolve) => {
        const c = net.connect({ host: '127.0.0.1', port: sport, localAddress: '127.0.0.2', localPort: heldPort }, () => resolve(c));
        c.on('error', () => resolve(null));
    }) : null;
    for (let i = 0; i < 200 && accepted.length < (beside ? 2 : 1); i++) await new Promise(r => setTimeout(r, 10));
    const mine = accepted.find(s => s.remoteAddress === '127.0.0.2');
    const ends = (address) => ({ client: { address, port: heldPort }, server: { address: '127.0.0.1', port: sport } });
    if (process.platform === 'win32') {
        ok('a second client opened from 127.0.0.2 on the held port', !!mine, `held port ${heldPort}`);
        const table = execFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'NETSTAT.EXE'), ['-ano', '-p', 'TCP'], { encoding: 'latin1', windowsHide: true });
        ok('netstat: the 127.0.0.1 client is the other program', devices.pidOfConnection(table, ends('127.0.0.1')) === holder.pid, String(devices.pidOfConnection(table, ends('127.0.0.1'))));
        ok('…and the 127.0.0.2 one on the same port is this one', devices.pidOfConnection(table, ends('127.0.0.2')) === process.pid, String(devices.pidOfConnection(table, ends('127.0.0.2'))));
    } else if (process.platform === 'linux') {
        ok('a second client opened from 127.0.0.2 on the held port', !!mine, `held port ${heldPort}`);
        const proc = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } }; // no tcp6 with IPv6 off
        const table = `${proc('/proc/net/tcp')}\n${proc('/proc/net/tcp6')}`;
        ok('/proc/net/tcp: each client on the held port is one row of this account\'s',
            devices.uidOfConnection(table, ends('127.0.0.1')) === process.getuid() && devices.uidOfConnection(table, ends('127.0.0.2')) === process.getuid());
    }
    const probe = mine || accepted[0];
    const verdict = probe ? await devices.connectionOwnerForTest(probe) : 'no connection';
    // Run as root on Linux this program is what the daemon would be, so there
    // the lookup must say so; any other account must not pass.
    const expected = process.platform === 'linux' ? process.getuid() === 0 : process.platform === 'win32' ? [false, null] : null;
    ok('the real lookup does not take this program for the Tailscale daemon',
        Array.isArray(expected) ? expected.includes(verdict) : verdict === expected, String(verdict));
    beside?.destroy();
    holder.kill();
    for (const s of accepted) s.destroy();
    listener.close();
}

console.log('\n--- 6b. the window watch starts from a taken proof only ---');
{
    // A window that opens removes the profile's marker until its own page
    // starts (server/desktop.js windowOpened): so the marker shows whether
    // the launch route told the lifecycle a window opened.
    const marker = join(process.env.TERRAMENTOR_BROWSER_PROFILE, 'window-build.txt');
    const FROM_THE_PAGE = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
    // Spent first, so the marker written next is there for all three.
    const spent = proof();
    await launch(spent, { headers: FROM_THE_PAGE });
    writeFileSync(marker, 'kept\n');
    const kept = [];
    const bad = await launch('v1.0.0.0', { headers: FROM_THE_PAGE });
    kept.push(existsSync(marker));
    const again = await launch(spent, { headers: FROM_THE_PAGE });
    kept.push(existsSync(marker));
    const under = await call(`/api/auth/launch/x?proof=${encodeURIComponent(proof())}`, { headers: FROM_THE_PAGE });
    kept.push(existsSync(marker));
    ok('a launch with a bad proof, a spent one, or under another path does not count as a window opening',
        kept.every(Boolean) && bad.status === 303 && again.status === 303 && !ownCookieOf(again), `marker kept ${kept.join(' ')}, ${bad.status} ${again.status} ${under.status}`);
    const good = await launch(proof(), { headers: FROM_THE_PAGE });
    ok('a launch whose proof is taken does (the marker waits for its page)', !existsSync(marker) && !!ownCookieOf(good), `marker ${existsSync(marker)}`);

    const { ownerWindowCookie } = await import(B + 'auth.js');
    const asReq = (cookie, headers = {}) => ({ headers: { ...(cookie ? { cookie } : {}), ...headers }, socket: { localPort: port } });
    ok('the window\'s cookie says a ping is the window\'s', ownerWindowCookie?.(asReq(jar)) === true);
    ok('...no cookie: not the window\'s', ownerWindowCookie?.(asReq('')) === false);
    const headerProof = proof();
    ok('...a header proof is neither taken as the window nor spent by asking',
        ownerWindowCookie?.(asReq('', { 'x-terramentor-proof': headerProof })) === false
        && (await call('/api/projects', { headers: { 'X-Terramentor-Proof': headerProof } })).status === 200);
}

console.log('\n--- 7. outside the desktop launcher ---');
{
    delete process.env.TERRAMENTOR_DESKTOP;
    const r = await call('/api/projects');
    ok('npm run dev / standalone: this computer is let in as before', r.status === 200, `status ${r.status}`);
    const l = await launch(proof());
    ok('…and a launch URL there just goes to the app', l.status === 303 && l.headers.location === '/');
    process.env.TERRAMENTOR_DESKTOP = '1';
}

console.log('\n--- 8. the MCP server a harness starts ---');
{
    // The child signs its proofs with its own clock: a preload pins it to this
    // file's instant, so the server and the child agree without either reading
    // the wall clock. Timers (the RPC timeouts) do not read Date.now.
    const pinClock = join(scratch, 'pin-clock.mjs');
    writeFileSync(pinClock, 'const at = Number(process.env.OWNER_PROOF_GATES_NOW);\nDate.now = () => at;\n');
    const PRELOAD = ['--import', pathToFileURL(pinClock).href];
    const PROJECT = 'Owner proof course';
    db.prepare("INSERT INTO projects (name, color) VALUES (?, '#0369a1')").run(PROJECT);
    const ENTRY = fileURLToPath(new URL('../mcp/index.js', import.meta.url));
    const appUrl = `http://127.0.0.1:${port}`;
    const childEnv = (extra) => {
        const env = { ...process.env };
        for (const k of Object.keys(env)) if (k.startsWith('TERRAMENTOR_') || k === 'DATA_DIR' || k === 'DB_PATH' || k === 'VAULT_ROOT') delete env[k];
        return { ...env, OWNER_PROOF_GATES_NOW: String(clockAt), ...extra };
    };
    /** One tools/call over stdio, the way a harness starts the server. */
    async function overStdio(env) {
        const child = spawn(process.execPath, [...PRELOAD, ENTRY], { env: childEnv(env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        let buf = '';
        const answers = new Map();
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (d) => {
            buf += d;
            for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
                const line = buf.slice(0, i).trim();
                buf = buf.slice(i + 1);
                try { const m = JSON.parse(line); if (m.id != null) answers.get(m.id)?.(m); } catch { /* not a message */ }
            }
        });
        const rpc = (id, method, params) => new Promise((resolve) => {
            const timer = setTimeout(() => resolve({ timeout: true }), 20_000);
            answers.set(id, (m) => { clearTimeout(timer); resolve(m); });
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        });
        await rpc(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'owner-proof-gates', version: '1' } });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
        const r = await rpc(2, 'tools/call', { name: 'project_state', arguments: {} });
        child.kill();
        return { error: !!(r.error || r.result?.isError || r.timeout), text: (r.result?.content || []).map(c => c.text).join('\n') };
    }

    const own = await overStdio({ TERRAMENTOR_URL: appUrl, DATA_DIR: scratch });
    ok('on stdio it reads the key beside the library and is let in', !own.error && own.text.includes(PROJECT), own.text.slice(0, 200));
    const elsewhere = mkdtempSync(join(tmpdir(), 'owner-proof-gates-other-'));
    const none = await overStdio({ TERRAMENTOR_URL: appUrl, DATA_DIR: elsewhere });
    ok('with no key to read it is refused, and told what to set', none.error && !none.text.includes(PROJECT) && /did not find that library's key/.test(none.text) && /DATA_DIR/.test(none.text), none.text.slice(0, 200));
    ok('…and it made no key where it looked', !existsSync(join(elsewhere, 'instance.key')));
    rmSync(elsewhere, { recursive: true, force: true });

    // Another account took the app's usual port before the app started: the API key is not handed to it.
    const { ownersApp } = await import('../mcp/owner.js');
    const { appClient } = await import('../mcp/app.js');
    const sentTo = async (listener) => {
        const got = [];
        const s = createServer((req, res) => { got.push(req.headers.authorization ?? null); listener(req, res); });
        await new Promise((r) => s.listen(0, '127.0.0.1', r));
        const said = await appClient({ origin: `http://127.0.0.1:${s.address().port}`, authorization: 'Bearer sk_gate', keyHint: '', ownersApp: (at) => ownersApp(at, { env: { DATA_DIR: scratch } }) })
            .get('/api/version').then(() => 'answered', (e) => e.message);
        s.closeAllConnections(); s.close();
        return { said, keys: got.filter(Boolean) };
    };
    const squatter = await sentTo((req, res) => res.end('{"desktop":true,"app":"terramentor","proof":"00"}'));
    ok('a program that cannot show it holds the library is not sent the API key', squatter.keys.length === 0 && /the API key was not sent/.test(squatter.said), JSON.stringify(squatter));
    const busy = await appClient({ origin: 'http://127.0.0.1:9', authorization: 'k', keyHint: '', ownersApp: async () => { throw new DOMException('late', 'TimeoutError'); } }).post('/api/agent/check/submit', {}).catch((e) => e);
    ok('…nor is a request said to be still at work when the app was too busy to show it', /was not sent/.test(busy.message) && busy.constructor.name === 'AppError', String(busy));
    delete process.env.TERRAMENTOR_DESKTOP;
    const real = await sentTo(createApp());
    process.env.TERRAMENTOR_DESKTOP = '1';
    ok('…and the app is, started without the desktop launcher too', real.keys.join() === 'Bearer sk_gate' && real.said === 'answered', JSON.stringify(real));
    ok('…with a key made at start by a server the launcher did not start', /if \(!isDesktop\(\) && !LISTEN_PATH\) loadInstanceKey\(dataPaths\(\)\.dataDir\);/.test(readFileSync(new URL('../server/index.js', import.meta.url), 'utf8')));
    ok('…asked at the default address only', /ownersApp: proveOwner && !process\.env\.TERRAMENTOR_URL \? ownersApp : null/.test(readFileSync(ENTRY, 'utf8')));

    // The HTTP listener answers any process on this computer: it must not vouch for them.
    const h = spawn(process.execPath, [...PRELOAD, ENTRY, '--http', '--port', '0'], { env: childEnv({ TERRAMENTOR_URL: appUrl, DATA_DIR: scratch }), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const mcpPort = await new Promise((resolve) => {
        let out = '';
        const timer = setTimeout(() => resolve(null), 20_000);
        const onData = (d) => { out += d; const m = /http:\/\/127\.0\.0\.1:(\d+)\/mcp/.exec(out); if (m) { clearTimeout(timer); resolve(Number(m[1])); } };
        h.stdout.on('data', onData);
        h.stderr.on('data', onData);
    });
    const post = (body) => new Promise((resolve) => {
        const data = JSON.stringify(body);
        const req = request({ host: '127.0.0.1', port: mcpPort, path: '/mcp', method: 'POST', headers: {
            Host: `127.0.0.1:${mcpPort}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
            'MCP-Protocol-Version': '2025-11-25', 'Content-Length': Buffer.byteLength(data),
        } }, (res) => { let t = ''; res.setEncoding('utf8'); res.on('data', c => { t += c; }); res.on('end', () => resolve(t)); });
        req.on('error', (e) => resolve(`error ${e.message}`));
        req.end(data);
    });
    if (mcpPort) {
        await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'owner-proof-gates', version: '1' } } });
        const t = await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'project_state', arguments: {} } });
        ok('the HTTP listener, though it could read the key, sends no proof: refused', !t.includes(PROJECT) && /cannot vouch/.test(t), t.slice(0, 200));
    } else ok('the HTTP listener started', false);
    h.kill();
}

console.log('\n--- 9. the owner sets the first password (last: it ends the no-password rules above) ---');
{
    const own = ownCookieOf(await launch(proof())).split(';')[0];
    const setup = await call('/api/auth/setup', { method: 'POST', cookie: own, body: { password: 'a-long-password-1' } });
    ok('from the app\'s window, without a setup code', setup.status === 200, `status ${setup.status} ${JSON.stringify(setup.body)}`);
    const after = await call('/api/projects', { cookie: own });
    ok('…after which the window cookie alone opens nothing: the password decides', after.status === 401, `status ${after.status}`);
}

server.close();
try { db.close(); } catch { /* closing a closed handle */ }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* a temp dir */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
