// tools/key-change-password-gates.mjs — changing an AI key, or where the
// model's calls go, asks for the password again (server/reauth.js), proved on
// the REAL app.
//
// Run:  node tools/key-change-password-gates.mjs
//
// createApp() on a loopback port against a scratch library (DB_PATH,
// VAULT_ROOT, DATA_DIR and the credentials file set in-process). No model and
// no outside host is reached: every connection points at a closed loopback
// port, and the OpenRouter and ChatGPT sign-ins are only started, never
// finished.
//
//   1. With no password, the computer itself changes keys and addresses as
//      before: nothing is asked.
//   2. With a password set, a signed-in session that has not typed it again
//      is refused at every writer (403 `reauthRequired`), and nothing changes:
//      the provider key, a search key, adding / re-addressing / re-keying /
//      removing a connection, starting the OpenRouter and ChatGPT sign-ins,
//      and the address rows of the settings writer. What changes no key and no
//      address (a test-only try, picking another model, using a saved
//      connection, a display setting) is not asked.
//   3. A wrong password is a wrong guess of the sign-in throttle: eight of
//      them lock the address out of signing in too.
//   4. The right password opens a five-minute window for THAT session: every
//      writer goes through and the change is there. Another session is still
//      asked, and the window closes on time.
//   5. A script holding the API key is asked the same way, and confirms the
//      same way. A password change or Sign out everywhere closes its window,
//      and a check that began before that opens none.

import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratch = mkdtempSync(join(tmpdir(), 'key-change-password-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
process.env.SECRETS_PATH = join(scratch, 'test.secrets.json');
process.env.HOST = '127.0.0.1';
delete process.env.AUTH_ALLOW_OPEN_REMOTE;
delete process.env.AI_BASE_URL;
delete process.env.TERRAMENTOR_DESKTOP;

const B = new URL('../server/', import.meta.url).href;
const { default: db, DB_PATH } = await import(B + 'database.js');
const { createApp } = await import(B + 'app.js');
const auth = await import(B + 'auth.js');
const connections = await import(B + 'aiConnections.js');
const secrets = await import(B + 'secrets.js');
// Missing on a tree without the re-ask: its checks then fail instead of the whole run stopping.
const reauth = await import(B + 'reauth.js').catch(() => null);
// The provider key as the credentials file holds it, whatever origin it is bound to.
const savedKey = () => secrets.getSecret(secrets.ACTIVE_KEY) || '';

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

if (!DB_PATH.startsWith(scratch)) { console.error(`refusing: the library is ${DB_PATH}, not the scratch one`); process.exit(2); }

// The instant is pinned: a gate never reads the wall clock. The window and the
// throttle expire against `Date.now`, so the checks below move this clock.
const T0 = Date.parse('2026-11-30T12:00:00Z');
let clockAt = T0;
Date.now = () => clockAt;

const server = createApp().listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const port = server.address().port;

function call(path, { method = 'GET', from, cookie, bearer, body, origin, host } = {}) {
    const headers = { 'Content-Type': 'application/json', Host: host || `127.0.0.1:${port}` };
    if (from) headers['X-Forwarded-For'] = from;
    if (cookie) headers.Cookie = cookie;
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    if (origin) headers.Origin = origin;
    return new Promise((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', c => { text += c; });
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(text); } catch { /* not JSON */ }
                resolve({ status: res.statusCode, body: json, setCookie: res.headers['set-cookie'] || [] });
            });
        });
        req.on('error', reject);
        if (body !== undefined) req.write(JSON.stringify(body));
        req.end();
    });
}
const cookieOf = (r, name) => (r.setCookie.find(c => c.startsWith(`${name}=`)) || '').split(';')[0];
const asked = (r) => r.status === 403 && r.body?.reauthRequired === true;

// A saved connection to re-address, re-key and remove, made in-process.
const savedConnection = () => connections.addConnection({ kind: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-gate-saved' });

/**
 * Every writer of a key or of where the model's calls go, with the status it
 * answers once it is past the password (this scratch copy's own answers:
 * ChatGPT's sign-in refuses a browser that is not on this computer, 409).
 * `id` is a saved connection made fresh for each pass.
 */
const writers = (id) => [
    { name: 'save the provider key', method: 'PUT', path: '/api/ai/key', body: { apiKey: 'sk-gate-1', baseUrl: 'https://api.example.com/v1' }, past: 200 },
    { name: 'clear the provider key', method: 'DELETE', path: '/api/ai/key', past: 200 },
    { name: 'start the OpenRouter sign-in', method: 'POST', path: '/api/ai/openrouter/start', body: { callbackUrl: 'http://127.0.0.1:5173/connect/openrouter' }, past: 200 },
    { name: 'start the ChatGPT sign-in', method: 'POST', path: '/api/ai/chatgpt/start', body: {}, onOtherLoopback: true, past: 409 },
    { name: 'add a connection with a key', method: 'POST', path: '/api/ai/connections', body: { kind: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-gate-2', saveAnyway: true }, past: 200 },
    { name: 'give a connection a new key', method: 'PATCH', path: `/api/ai/connections/${id}`, body: { apiKey: 'sk-gate-3' }, past: 200 },
    { name: 'point a connection at another address', method: 'PATCH', path: `/api/ai/connections/${id}`, body: { baseUrl: 'http://127.0.0.1:8/v1' }, past: 200 },
    { name: 'remove a connection', method: 'DELETE', path: `/api/ai/connections/${id}`, past: 200 },
    { name: 'save a search key', method: 'PUT', path: '/api/search/keys/tavily', body: { key: 'tvly-gate' }, past: 200 },
    { name: 'clear a search key', method: 'DELETE', path: '/api/search/keys/tavily', past: 200 },
    { name: 'settings: the model address', method: 'PUT', path: '/api/settings/ai_openai_base_url', body: { value: 'https://models.example.org/v1' }, past: 200 },
    { name: 'settings: the Ollama address', method: 'PUT', path: '/api/settings/ai_ollama_url', body: { value: 'http://127.0.0.1:11434' }, past: 200 },
    { name: 'settings: the provider', method: 'PUT', path: '/api/settings/ai_provider', body: { value: 'openai' }, past: 200 },
    { name: 'settings: the SearXNG address', method: 'PUT', path: '/api/settings/searxng_url', body: { value: 'http://127.0.0.1:8888' }, past: 200 },
    { name: 'the embeddings provider', method: 'POST', path: '/api/embeddings/settings', body: { provider: 'openai' }, past: 200 },
];

/**
 * The same writes spelt the ways Express also routes them: another case, a
 * trailing slash, an encoded key, a model pick that carries a key. A check
 * that matched only the plain spelling would let these through.
 */
const variants = (id) => [
    { name: 'the key route in capitals', method: 'PUT', path: '/API/AI/KEY', body: { apiKey: 'sk-variant', baseUrl: 'https://api.example.com/v1' } },
    { name: 'the key route with a trailing slash', method: 'PUT', path: '/api/ai/key/', body: { apiKey: 'sk-variant', baseUrl: 'https://api.example.com/v1' } },
    { name: 'the provider row with an encoded underscore', method: 'PUT', path: '/api/settings/ai%5Fprovider', body: { value: 'openai' } },
    { name: 'a settings write naming no row in its path', method: 'PUT', path: '/api/settings', body: { ai_provider: 'openai' } },
    { name: 'a model pick that also clears the key', method: 'PATCH', path: `/api/ai/connections/${id}`, body: { model: 'm', apiKey: '' } },
    { name: 'an address change with a trailing slash', method: 'PATCH', path: `/api/ai/connections/${id}/`, body: { baseUrl: 'http://127.0.0.1:7/v1' } },
    { name: 'the OpenRouter start in capitals', method: 'POST', path: '/api/AI/OpenRouter/Start', body: { callbackUrl: 'http://127.0.0.1:5173/connect/openrouter' } },
];

/** What changes no key and no address, and is never asked. */
const exempt = (id) => [
    { name: 'a test-only try of a key', method: 'POST', path: '/api/ai/connections', body: { kind: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-try', testOnly: true } },
    { name: 'picking another model', method: 'PATCH', path: `/api/ai/connections/${id}`, body: { model: 'some-model' } },
    { name: 'using a saved connection', method: 'POST', path: `/api/ai/connections/${id}/use` },
    { name: 'a display setting', method: 'PUT', path: '/api/settings/theme', body: { value: 'dark' } },
    { name: 'the OpenRouter return (bound to a started attempt)', method: 'POST', path: '/api/ai/openrouter/finish', body: { code: 'c', state: 's' } },
    { name: 'using a saved connection, with an address and key in the body', method: 'POST', path: `/api/ai/connections/${id}/use/`, body: { baseUrl: 'http://127.0.0.1:6/v1', apiKey: 'sk-smuggled' } },
    { name: 'switching embeddings on, no provider named', method: 'POST', path: '/api/embeddings/settings', body: { enabled: true } },
];

// ChatGPT's sign-in is asked from a page on 127.0.0.2, which it refuses (409)
// past the password: it never starts a listener on this computer.
const send = (w, opts = {}) => call(w.path, {
    method: w.method, body: w.body,
    ...(w.onOtherLoopback ? { host: `127.0.0.2:${port}`, origin: `http://127.0.0.2:${port}` } : {}),
    ...opts,
});

try {
    // ── 1. no password: the computer itself is not asked ──────────────────────
    console.log('\n1. No password: the computer itself changes keys and addresses as before');
    {
        const id = savedConnection();
        for (const w of writers(id)) {
            const r = await send(w);
            ok(`${w.name}: ${w.past}`, r.status === w.past && !asked(r), `${r.status} ${JSON.stringify(r.body)?.slice(0, 160)}`);
        }
    }

    // ── 2. a password: a session that has not typed it again is refused ──────
    console.log('\n2. Password set: every writer asks a signed-in session for it again');
    await auth.setPassword('correct horse battery');
    const login = await call('/api/auth/login', { method: 'POST', body: { password: 'correct horse battery' } });
    const session = cookieOf(login, 'sp_sid');
    ok('signed in', login.status === 200 && !!session, `${login.status}`);
    const baseRow = () => db.prepare("SELECT value FROM settings WHERE key = 'ai_openai_base_url'").get()?.value;
    const row = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
    db.prepare("UPDATE settings SET value = 'https://start.example.org/v1' WHERE key = 'ai_openai_base_url'").run();
    const id2 = savedConnection();
    const countBefore = connections.listConnections().connections.length;
    const baseBefore = baseRow();
    const keyBefore = savedKey();
    const providerBefore = row('ai_provider');
    const embeddingBefore = row('embedding_provider');
    const connBefore = () => connections.listConnections().connections.find(c => c.id === id2);
    const id2Before = JSON.stringify(connBefore());
    for (const w of writers(id2)) {
        const r = await send(w, { cookie: session });
        ok(`${w.name}: refused, reauthRequired`, asked(r), `${r.status} ${JSON.stringify(r.body)?.slice(0, 160)}`);
        ok(`…with a keyed sentence`, typeof r.body?.messageKey === 'string' && r.body.messageKey.length > 0);
    }
    {
        ok('…and the provider key was not saved', savedKey() === keyBefore && keyBefore !== 'sk-gate-1', `${keyBefore} → ${savedKey()}`);
        const keys = await call('/api/search/keys', { cookie: session });
        ok('…nor the search key', keys.body?.tavily === false, JSON.stringify(keys.body));
        const list = connections.listConnections();
        ok('…the saved connection is still there, on its address', list.connections.some(c => c.id === id2 && /127\.0\.0\.1:9\b/.test(c.baseUrl)), JSON.stringify(list.connections.map(c => [c.id, c.baseUrl])));
        ok('…and no connection was added', list.connections.length === countBefore, `${countBefore} → ${list.connections.length}`);
        ok('…and the model address row is unchanged', baseRow() === baseBefore, `${baseBefore} → ${baseRow()}`);
        ok('…nor the embeddings provider', row('embedding_provider') === embeddingBefore, `${embeddingBefore} → ${row('embedding_provider')}`);
    }
    for (const w of variants(id2)) {
        const r = await send(w, { cookie: session });
        ok(`asked: ${w.name}`, asked(r), `${r.status} ${JSON.stringify(r.body)?.slice(0, 160)}`);
    }
    ok('…none of them wrote: the key, the provider and the connection are as they were',
        savedKey() === keyBefore && row('ai_provider') === providerBefore && JSON.stringify(connBefore()) === id2Before,
        `${savedKey()} ${row('ai_provider')} ${JSON.stringify(connBefore())}`);
    for (const w of exempt(id2)) {
        const r = await send(w, { cookie: session });
        ok(`not asked: ${w.name}`, !asked(r) && r.status !== 401, `${r.status} ${JSON.stringify(r.body)?.slice(0, 160)}`);
    }
    {
        // What is let through saves no key and no new address: the model pick lands,
        // and using the saved connection points the model at that connection's own address and key.
        const after = connBefore();
        const everyAddress = JSON.stringify(connections.listConnections().connections.map(c => c.baseUrl));
        ok('…the let-through writes brought in no new key or address',
            [keyBefore, 'sk-gate-saved'].includes(savedKey()) && !!after && [baseBefore, after.baseUrl].includes(baseRow()) && row('embedding_provider') === embeddingBefore
            && !!after && after.baseUrl.includes('127.0.0.1:9') && !everyAddress.includes('127.0.0.1:6'),
            `key ${keyBefore}->${savedKey()} emb ${embeddingBefore}->${row('embedding_provider')} addrs ${JSON.stringify(connections.listConnections().connections.map(c => c.baseUrl))}`);
        ok('…and the test-only try added no connection', connections.listConnections().connections.length === countBefore,
            `${countBefore} → ${connections.listConnections().connections.length}`);
    }

    // ── 3. wrong answers are wrong guesses of the sign-in throttle ────────────
    console.log('\n3. A wrong password counts against the sign-in throttle');
    {
        const FROM = '10.20.30.40';
        const wrong = await call('/api/auth/confirm', { method: 'POST', from: FROM, cookie: session, body: { password: 'not it' } });
        ok('a wrong password: 401, and the session is not signed out', wrong.status === 401 && !wrong.body?.authRequired, `${wrong.status} ${JSON.stringify(wrong.body)}`);
        const still = await send(writers(id2)[0], { cookie: session });
        ok('…and the key is still refused', asked(still), `${still.status}`);
        for (let i = 0; i < 7; i++) await call('/api/auth/confirm', { method: 'POST', from: FROM, cookie: session, body: { password: `wrong ${i}` } });
        const locked = await call('/api/auth/login', { method: 'POST', from: FROM, body: { password: 'correct horse battery' } });
        ok('eight wrong confirmations lock that address out of signing in (429)', locked.status === 429, `${locked.status}`);
        const lockedConfirm = await call('/api/auth/confirm', { method: 'POST', from: FROM, cookie: session, body: { password: 'correct horse battery' } });
        ok('…and out of confirming, the right password included', lockedConfirm.status === 429 && typeof lockedConfirm.body?.retryAfter === 'number', `${lockedConfirm.status}`);
        const stillAsked = await send(writers(id2)[0], { cookie: session });
        ok('…which opened nothing', asked(stillAsked), `${stillAsked.status}`);
    }

    // ── 4. the right password opens a short window for that session ──────────
    console.log('\n4. The right password: a five-minute window for this session only');
    {
        const right = await call('/api/auth/confirm', { method: 'POST', cookie: session, body: { password: 'correct horse battery' } });
        ok('the right password: 200', right.status === 200 && right.body?.ok === true, `${right.status} ${JSON.stringify(right.body)}`);
        const id3 = savedConnection();
        const ws = writers(id3);
        for (const w of ws) {
            const r = await send(w, { cookie: session });
            ok(`${w.name}: ${w.past}`, r.status === w.past && !asked(r), `${r.status} ${JSON.stringify(r.body)?.slice(0, 160)}`);
            if (w.name === 'save the provider key') {
                ok('…and the key is saved', savedKey() === 'sk-gate-1', savedKey());
            }
            if (w.name === 'save a search key') {
                const keys = await call('/api/search/keys', { cookie: session });
                ok('…and the search key is saved', keys.body?.tavily === true);
            }
        }
        ok('…the removed connection is gone', !connections.listConnections().connections.some(c => c.id === id3));

        const other = cookieOf(await call('/api/auth/login', { method: 'POST', body: { password: 'correct horse battery' } }), 'sp_sid');
        const otherTry = await send(ws[0], { cookie: other });
        ok('another session is still asked', asked(otherTry), `${otherTry.status}`);

        clockAt += 5 * 60 * 1000 - 1000;
        const late = await send(ws[0], { cookie: session });
        ok('…the window holds just under five minutes', late.status === 200, `${late.status}`);
        clockAt += 2000;
        const after = await send(ws[0], { cookie: session });
        ok('…and closes after them', asked(after), `${after.status}`);
    }

    // ── 5. a script with the API key ─────────────────────────────────────────
    console.log('\n5. The API key as a bearer is asked the same way');
    {
        const key = auth.regenerateApiKey();
        const w = writers(0)[0];
        const r = await send(w, { bearer: key });
        ok('the API key alone: refused', asked(r), `${r.status} ${JSON.stringify(r.body)?.slice(0, 120)}`);
        const confirmed = await call('/api/auth/confirm', { method: 'POST', bearer: key, body: { password: 'correct horse battery' } });
        ok('…confirmed with the password', confirmed.status === 200, `${confirmed.status}`);
        const again = await send(w, { bearer: key });
        ok('…then it goes through', again.status === 200, `${again.status}`);
        const fresh = auth.regenerateApiKey();
        const renewed = await send(w, { bearer: fresh });
        ok('a regenerated API key starts unconfirmed', asked(renewed), `${renewed.status}`);
        // The API key outlives a password change; the window it opened does not.
        await call('/api/auth/confirm', { method: 'POST', bearer: fresh, body: { password: 'correct horse battery' } });
        ok('…confirmed, it goes through', (await send(w, { bearer: fresh })).status === 200);
        const changed = await call('/api/auth/change', { method: 'POST', bearer: fresh, body: { currentPassword: 'correct horse battery', newPassword: 'correct horse battery 2' } });
        ok('the password is changed', changed.status === 200, `${changed.status}`);
        const afterChange = await send(w, { bearer: fresh });
        ok('…and the same API key is asked again', asked(afterChange), `${afterChange.status}`);
        // Sign out everywhere leaves the API key alone; the window it opened closes.
        await call('/api/auth/confirm', { method: 'POST', bearer: fresh, body: { password: 'correct horse battery 2' } });
        ok('confirmed again, it goes through', (await send(w, { bearer: fresh })).status === 200);
        const everywhere = await call('/api/auth/sign-out-everywhere', { method: 'POST', bearer: fresh, body: { password: 'correct horse battery 2' } });
        ok('every sign-in is ended', everywhere.status === 200, `${everywhere.status}`);
        const afterEverywhere = await send(w, { bearer: fresh });
        ok('…and the same API key is asked again', asked(afterEverywhere), `${afterEverywhere.status}`);
        // Whoever reads the key can send it: the key's window does not pass to a sign-in that reads it.
        await call('/api/auth/confirm', { method: 'POST', bearer: fresh, body: { password: 'correct horse battery 2' } });
        const ownRead = await call('/api/auth/apikey', { bearer: fresh });
        ok('the key reads itself', ownRead.status === 200 && ownRead.body?.apiKey === fresh, `${ownRead.status}`);
        ok('…and its window stays open', (await send(w, { bearer: fresh })).status === 200);
        const login = await call('/api/auth/login', { method: 'POST', body: { password: 'correct horse battery 2' } });
        const reader = cookieOf(login, 'sp_sid');
        const read = await call('/api/auth/apikey', { cookie: reader });
        ok('another sign-in that has not confirmed reads the key', read.status === 200 && read.body?.apiKey === fresh, `${read.status}`);
        const ridden = await send(w, { bearer: fresh });
        ok('…and the key is asked again, so the reader cannot use its window', asked(ridden), `${ridden.status}`);
        // A check that began before every window closed (scrypt takes a while) opens none when it ends.
        const asKey = { headers: { authorization: `Bearer ${fresh}` } };
        const since = reauth?.confirmationGeneration?.();
        reauth?.forgetConfirmations?.();
        ok('a confirmation begun before every window closed opens none', since !== undefined && reauth.confirmFor(asKey, since) === false);
        ok('…and the same key still gets one from a check begun after', since !== undefined && reauth.confirmFor(asKey, reauth.confirmationGeneration()) === true);
        reauth?.forgetConfirmations?.();
    }
} finally {
    server.close();
    try { db.close(); } catch { /* closing a closed handle */ }
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* a temp dir */ }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
