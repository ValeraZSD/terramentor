// tools/sync-access-gates.mjs — who may connect a library to another, and who
// may give a computer the library, proved on the REAL app over HTTP.
//
// Run:  node tools/sync-access-gates.mjs
//
// One app on a loopback port, as the computer's own (it may connect to a
// server) and as the server other computers connect to. The server it connects
// to here is a stub on another loopback port that only counts claims. Requests
// from elsewhere carry `X-Forwarded-For`, as through a proxy or a tunnel.
//
//   1. The way back from the browser (/api/sync-client/return) works from this
//      computer only: a phone let in by its code, holding the state of a
//      hand-over under way, neither finishes it nor cancels it, and the state
//      it reads leaves the connect page's address out.
//   2. With the library left open to the network and no password, a stranger
//      gets no key for a computer.
//   3. With a password, a signed-in session is asked for it again before it
//      gives a computer a key, connects this library, or chooses which library
//      is kept; reading the state is not asked.
//   4. The one sync route that takes a body from anyone takes a small one.
//   5. A library past its size limit takes no row and no file from a computer,
//      and takes them again once its rows are gone.
//
// No model calls, no network beyond 127.0.0.1.

import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratch = mkdtempSync(join(tmpdir(), 'sync-access-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
process.env.SECRETS_PATH = join(scratch, 'test.secrets.json');
process.env.HOST = '127.0.0.1';
process.env.TERRAMENTOR_SYNC_CLIENT = '1';
process.env.TERRAMENTOR_SYNC_NO_BROWSER = '1';
process.env.TERRAMENTOR_SYNC_MAX_LIBRARY_MB = '32';
delete process.env.AUTH_ALLOW_OPEN_REMOTE;
delete process.env.TERRAMENTOR_DESKTOP;
delete process.env.TERRAMENTOR_EXTENSION;

const B = new URL('../server/', import.meta.url).href;
const { default: db, DB_PATH } = await import(B + 'database.js');
const { createApp } = await import(B + 'app.js');
const auth = await import(B + 'auth.js');
const { addDevice, listDevices } = await import(B + 'devices.js');
const { startSync, stopSync } = await import(B + 'routes/sync.js');
const { WIRE_PROTOCOL: PROTOCOL } = await import(B + 'syncWire.js');

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (ok) pass++; else fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)?.slice(0, 1500)}\n        want ${JSON.stringify(want)?.slice(0, 600)}`}`);
};

if (!DB_PATH.startsWith(scratch)) { console.error(`refusing: the library is ${DB_PATH}, not the scratch one`); process.exit(2); }

// The server this library connects to: it answers "anything new?" and a claim.
let claims = 0;
const stub = createServer((req, res) => {
    const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url.startsWith('/api/sync/connect/claim')) { claims++; return json(200, { key: 'k'.repeat(43), account: { label: 'ana' }, master: { name: 'stub' } }); }
    if (req.url.startsWith('/api/sync/news')) return json(401, { refused: 'not_connected' });
    json(503, { error: 'busy' });
}).listen(0, '127.0.0.1');
await new Promise(r => stub.once('listening', r));
const STUB = `http://127.0.0.1:${stub.address().port}`;

const server = createApp().listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const port = server.address().port;
check('this copy may connect to a server', !!startSync({ port }), true);

function call(method, path, { from, cookie, host, body, type = 'application/json', bearer, onSocket } = {}) {
    const headers = { Host: host || `127.0.0.1:${port}` };
    if (body !== undefined) headers['Content-Type'] = type;
    if (from) headers['X-Forwarded-For'] = from;
    if (cookie) headers.Cookie = cookie;
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    return new Promise((resolve, reject) => {
        // A connection of its own: a kept one may be closed by the server while a slow step runs.
        const req = request({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', c => { text += c; });
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(text); } catch { /* a page */ }
                resolve({ status: res.statusCode, body: json, text, setCookie: res.headers['set-cookie'] || [] });
            });
        });
        req.on('error', reject);
        if (onSocket) req.on('socket', s => s.once('connect', () => onSocket(s)));
        if (body !== undefined) req.write(JSON.stringify(body));
        req.end();
    });
}
let signedIn = {};
const asked = (r) => r.status === 403 && r.body?.reauthRequired === true;
const PHONE = '192.168.1.20';
const STATE = '/api/sync-client/state';
const back = (q) => `/api/sync-client/return?${new URLSearchParams(q)}`;
const offer = { challenge: 'c'.repeat(43), state: 's'.repeat(43), name: 'Laptop', return: 'http://127.0.0.1:47001/api/sync-client/return' };

try {
    console.log('--- the way back from the browser: this computer only ---');
    {
        const phone = { from: PHONE, cookie: `sp_dev=${addDevice({ name: 'Phone', via: 'qr' }).token}` };
        const begun = await call('POST', '/api/sync-client/connect', { body: { address: STUB } });
        const state = new URL(begun.body?.url ?? 'http://none/').searchParams.get('state');
        check('a hand-over is under way', [begun.status, typeof state], [200, 'string']);

        const here = await call('GET', STATE);
        check('the computer reads the page to open', [here.body?.phase, here.body?.handover?.page], ['waiting', begun.body?.url]);
        const there = await call('GET', STATE, phone);
        check('a phone reads that one is under way, and at which server', [there.status, there.body?.phase, there.body?.handover?.host], [200, 'waiting', new URL(STUB).host]);
        check('…but not the page, nor its state anywhere in the answer', [there.body?.handover?.page, there.text.includes(state)], [null, false]);

        const waits = async () => (await call('GET', STATE)).body?.phase;
        const finish = await call('GET', back({ code: 'theirs', state }), phone);
        check('a phone holding the state cannot finish it: nothing is claimed', [finish.status, claims, await waits()], [400, 0, 'waiting']);
        await call('GET', back({ error: 'access_denied', state }), phone);
        check('…nor cancel it', await waits(), 'waiting');
        await call('GET', back({ code: 'theirs', state }), { host: '192.168.1.5:3001' });
        check('…nor does a page opened under the computer\'s network address', [claims, await waits()], [0, 'waiting']);

        // Linux as the route meets it: the table of sockets names whose each one is.
        const { platform } = process, getuid = process.getuid, readFile = fsp.readFile;
        const as = async (uid, q) => {
            let table = '';
            const hex = (n) => n.toString(16).toUpperCase().padStart(4, '0');
            fsp.readFile = async (file, ...rest) => {
                if (file === '/proc/net/tcp') return table;
                if (String(file).startsWith('/proc/')) throw Object.assign(new Error('none'), { code: 'ENOENT' });
                return readFile(file, ...rest);
            };
            syncBuiltinESMExports();
            Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
            process.getuid = () => 1000;
            try {
                return await call('GET', back(q), { onSocket: (s) => {
                    table = `0: 0100007F:${hex(s.localPort)} 0100007F:${hex(port)} 01 00000000:00000000 00:00000000 00000000 ${uid} 0 1`;
                } });
            } finally {
                Object.defineProperty(process, 'platform', { value: platform, configurable: true });
                if (getuid) process.getuid = getuid; else delete process.getuid;
                fsp.readFile = readFile;
                syncBuiltinESMExports();
            }
        };
        const other = await as(1001, { code: 'theirs', state });
        check('another account of this computer, holding the state, cannot finish it', [other.status, claims, await waits()], [400, 0, 'waiting']);

        const real = await as(1000, { code: 'mine', state });
        check('the computer\'s own browser finishes it', [real.status, claims, !!(await call('GET', STATE)).body?.connection], [200, 1, true]);
        await call('POST', '/api/sync-client/disconnect', { body: {} });
        check('(disconnected again)', await waits(), 'off');
    }

    console.log('--- left open to the network, no password: no key for a stranger ---');
    {
        process.env.AUTH_ALLOW_OPEN_REMOTE = '1';
        const stranger = { from: '203.0.113.9' };
        const info = await call('GET', '/api/sync/connect/info', stranger);
        check('the connect page tells it Connect is the owner\'s', [info.status, info.body?.owner], [200, false]);
        const r = await call('POST', '/api/sync/connect/offer', { ...stranger, body: offer });
        check('…and an offer is refused', [r.status, r.body?.refused], [403, 'owner_only']);
        for (const [name, path, body] of [['connect this library', 'connect', { address: STUB }], ['choose', 'choose', { keep: 'account' }], ['disconnect', 'disconnect', {}],
            ['restore a kept version', 'kept/1/restore', { keptAt: '2026-12-20T09:00:00.000Z' }]]) {
            check(`…nor may it ${name}`, (await call('POST', `/api/sync-client/${path}`, { ...stranger, body })).status, 403);
        }
        const read = (await call('GET', STATE, stranger)).body;
        check('…it reads the state, and nothing began', read?.phase, 'off');
        check('…and the screen offers it no press that would be refused', read?.mayPress, false);
        delete process.env.AUTH_ALLOW_OPEN_REMOTE;
        const mine = await call('POST', '/api/sync/connect/offer', { body: offer });
        check('the computer itself still gives one', [mine.status, typeof mine.body?.redirect], [200, 'string']);
    }

    console.log('--- a password: asked again before a library is given out, connected or replaced ---');
    {
        await auth.setPassword('correct horse battery');
        const login = await call('POST', '/api/auth/login', { body: { password: 'correct horse battery' } });
        const session = signedIn = { cookie: (login.setCookie.find(c => c.startsWith('sp_sid=')) || '').split(';')[0] };
        check('signed in', login.status, 200);
        const presses = [
            ['give a computer a key', '/api/sync/connect/offer', offer],
            ['connect this library to a server', '/api/sync-client/connect', { address: STUB }],
            ['choose which library is kept', '/api/sync-client/choose', { keep: 'account' }],
        ];
        for (const [name, path, body] of presses) {
            for (const p of [path, `${path}/`, path.toUpperCase().replace('/API/', '/api/')]) {
                check(`${name} (${p}): the password again`, asked(await call('POST', p, { ...session, body })), true);
            }
        }
        const state = await call('GET', STATE, session);
        check('…nothing began, and reading the state is not asked', [state.status, state.body?.phase], [200, 'off']);
        const confirmed = await call('POST', '/api/auth/confirm', { ...session, body: { password: 'correct horse battery' } });
        check('the password typed again', confirmed.status, 200);
        for (const [name, path, body] of presses) check(`${name}: goes through`, (await call('POST', path, { ...session, body })).status, 200);
        await call('POST', '/api/sync-client/cancel', { ...session, body: {} });
    }

    console.log('--- a claim, from anyone: a small body only ---');
    {
        const claim = (name) => call('POST', '/api/sync/connect/claim', { body: { code: 'x', verifier: 'v'.repeat(43), device: '00000000-0000-4000-8000-000000000001', name } });
        check('a claim of an ordinary size is read', (await claim('pc')).body?.refused, 'bad_code');
        check('one of 100 kB is refused before it is read', (await claim('x'.repeat(100_000))).status, 413);
        check('no computer was let in by any of this', listDevices().filter(d => d.via === 'sync').length, 0);
    }

    console.log('--- a full library takes nothing from a computer ---');
    {
        const verifier = 'v'.repeat(64), device = '00000000-0000-4000-8000-000000000001';
        const made = await call('POST', '/api/sync/connect/offer', { ...signedIn, body: { ...offer, challenge: createHash('sha256').update(verifier).digest('base64url') } });
        const code = new URL(made.body?.redirect ?? 'http://none/').searchParams.get('code');
        const bearer = (await call('POST', '/api/sync/connect/claim', { body: { code, verifier, device } })).body?.key;
        check('(a computer has its key)', typeof bearer, 'string');
        // A key taken with a stolen laptop must not cut the owner's other devices off.
        const { id } = listDevices().find(d => d.via === 'sync');
        check('its key ends no device where the owner does', [(await call('DELETE', `/api/devices/${id}`, { bearer, from: PHONE })).status, listDevices().some(d => d.id === id)], [401, true]);
        const push = async () => { const r = await call('POST', '/api/sync/push', { bearer, body: { protocol: PROTOCOL, device, lines: [] } }); return [r.status, r.body?.refused ?? null]; };
        const part = async () => { const r = await call('PUT', `/api/sync/file?${new URLSearchParams({ protocol: PROTOCOL, device, store: 'media', hash: 'a'.repeat(64), size: 3, offset: 0 })}`, { bearer, body: 'abc', type: 'application/octet-stream' }); return [r.status, r.body?.refused ?? null]; };
        check('with room, a push is taken', await push(), [200, null]);
        db.exec('CREATE TABLE filler (b BLOB)');
        db.prepare('INSERT INTO filler VALUES (zeroblob(?))').run(33 * 1_048_576);
        check('past the limit a push is refused as full', await push(), [507, 'library_full']);
        check('…and a file', await part(), [507, 'library_full']);
        db.exec('DELETE FROM filler');
        check('its rows gone, the room is there again, though the file is as large', await push(), [200, null]);
        db.exec('DROP TABLE filler');
    }
} finally {
    await stopSync?.();
    server.close();
    stub.close();
    try { db.close(); } catch { /* closing a closed handle */ }
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* a temp dir */ }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
