#!/usr/bin/env node
/**
 * tools/key-activity-gates.mjs — every change to a saved key leaves one line in
 * the activity log, and no line holds any part of a key.
 *
 * Run:  node tools/key-activity-gates.mjs
 *
 * A key is write-only once saved: Settings shows "…" and its last four
 * characters, never the key. What it did not show was WHEN a key was put in,
 * swapped or taken out. So each of the four ways a key changes is driven
 * through its real route on a scratch library:
 *
 *   - a saved connection's key (add, change, clear, set again, remove);
 *   - the key in use, through PUT/DELETE /api/ai/key (the welcome screen's);
 *   - the key "Connect OpenRouter" brings back (the exchange answered in-process);
 *   - a search engine's key.
 *
 * After each request the NEW rows are read and must be exactly the expected
 * ones: `key.added`, `key.replaced` or `key.removed`, area `ai`, with a detail
 * naming the connection by id and kind or the search engine by name. A change
 * that changes nothing (the same key again, clearing what is not there) writes
 * nothing. Then every row and the downloadable file are searched for each key,
 * its last four characters, and the user name, password and query string the
 * connection's address carried.
 *
 * Deterministic: a scratch library set in-process, a loopback stub, no model,
 * no network.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';

const scratch = mkdtempSync(join(tmpdir(), 'key-activity-gates-'));
process.env.DB_PATH = join(scratch, 'scratch.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
// The stub is loopback, which netSafety.js refuses unless told. Read at load.
process.env.ALLOW_PRIVATE_FETCH = '1';
for (const k of ['AI_PROVIDER', 'AI_BASE_URL', 'AI_MODEL', 'AI_API_KEY', 'OPENAI_API_KEY']) delete process.env[k];

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const listen = (srv) => new Promise(ok => srv.listen(0, '127.0.0.1', () => ok(srv.address().port)));

// ── an OpenAI-compatible server with one model, on loopback ────────────────
const stub = createServer((req, res) => {
    if (req.url.startsWith('/v1/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub-model', object: 'model' }] }));
    }
    res.writeHead(404); res.end();
});
const STUB_PORT = await listen(stub);
const STUB = `http://127.0.0.1:${STUB_PORT}/v1`;

// Every key ends in four characters no other key, id or word here contains.
const KEYS = {
    conn1: 'sk-gate-conn-one-Q7vW',
    conn2: 'sk-gate-conn-two-J3kX',
    conn3: 'sk-gate-conn-three-R8mZ',
    main1: 'sk-gate-main-one-H5pY',
    main2: 'sk-gate-main-two-N2tB',
    or1: 'sk-or-v1-gate-one-F4qD',
    or2: 'sk-or-v1-gate-two-L6sG',
    search1: 'gate-search-one-T9wC',
    search2: 'gate-search-two-V1xE',
};
// What an address may carry besides the origin: the gate looks for these too.
const ADDRESS_MARKS = ['gateuserMARK', 'gatepassMARK', 'gatequeryMARK'];
const MARKED_BASE = `http://gateuserMARK:gatepassMARK@127.0.0.1:${STUB_PORT}/v1?token=gatequeryMARK`;

// "Connect OpenRouter" trades a code for a key at openrouter.ai. Answered here,
// and nothing else leaves the machine: any other host is refused.
const realFetch = globalThis.fetch;
const openRouter = { next: '' };
globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === 'https://openrouter.ai/api/v1/auth/keys') {
        return new Response(JSON.stringify({ key: openRouter.next }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) throw new Error(`the gate refuses ${new URL(url).host}`);
    return realFetch(input, init);
};

const { default: db } = await import('../server/database.js');
const { createApp } = await import('../server/app.js');
const { streamActivityLog } = await import('../server/activityLog.js');
const app = createServer(createApp());
const APP_PORT = await listen(app);
const api = async (path, method = 'GET', body) => {
    const res = await realFetch(`http://127.0.0.1:${APP_PORT}${path}`, {
        method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
};
const put = (key, value) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);

let seen = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM activity_log').get().id;
/** The key rows written since the last call, oldest first, as `event detail`. */
const newKeyRows = () => {
    const rows = db.prepare('SELECT id, area, event, detail FROM activity_log WHERE id > ? ORDER BY id').all(seen);
    if (rows.length) seen = rows[rows.length - 1].id;
    return rows.filter(r => r.event.startsWith('key.')).map(r => `${r.area} ${r.event} ${r.detail}`);
};
const expectRows = (label, expected) => {
    const got = newKeyRows();
    check(label, JSON.stringify(got) === JSON.stringify(expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(got)}`);
};
const okStatus = (label, r) => check(`${label} (HTTP ${r.status})`, r.status === 200, JSON.stringify(r.json));

// ── a saved connection's key ───────────────────────────────────────────────
console.log('\n--- a saved connection: add, change, clear, set again, remove ---');
{
    const added = await api('/api/ai/connections', 'POST', { kind: 'custom', baseUrl: MARKED_BASE, apiKey: KEYS.conn1, saveAnyway: true });
    const id = added.json?.id;
    check('the connection was saved', Number.isInteger(id), JSON.stringify(added.json));
    expectRows('adding it with a key writes one key.added naming it', [`ai key.added connection=${id} kind=custom`]);

    okStatus('PATCH a new key', await api(`/api/ai/connections/${id}`, 'PATCH', { apiKey: KEYS.conn2 }));
    expectRows('a new key writes one key.replaced', [`ai key.replaced connection=${id} kind=custom`]);

    okStatus('PATCH the same key again', await api(`/api/ai/connections/${id}`, 'PATCH', { apiKey: KEYS.conn2 }));
    expectRows('the same key again writes nothing', []);

    okStatus('PATCH an empty key', await api(`/api/ai/connections/${id}`, 'PATCH', { apiKey: '' }));
    expectRows('clearing it writes one key.removed', [`ai key.removed connection=${id} kind=custom`]);

    okStatus('PATCH a key onto the keyless connection', await api(`/api/ai/connections/${id}`, 'PATCH', { apiKey: KEYS.conn3 }));
    expectRows('a key where there was none is key.added', [`ai key.added connection=${id} kind=custom`]);

    okStatus('list the connections (reconciles the key in use)', await api('/api/ai/connections'));
    expectRows('reading the list writes nothing', []);

    okStatus('DELETE the connection', await api(`/api/ai/connections/${id}`, 'DELETE'));
    expectRows('removing a connection that held a key writes one key.removed', [`ai key.removed connection=${id} kind=custom`]);
}

// ── the key in use, through /api/ai/key ────────────────────────────────────
console.log('\n--- the key in use: PUT and DELETE /api/ai/key ---');
{
    put('ai_provider', 'openai');
    put('ai_openai_base_url', STUB);
    okStatus('PUT a key', await api('/api/ai/key', 'PUT', { apiKey: KEYS.main1, baseUrl: STUB }));
    // Read before anything else asks for the list: the row is the PUT's own,
    // not one a later read of the connections happens to write.
    const afterPut = newKeyRows();
    const list = await api('/api/ai/connections');
    const row = (list.json?.connections || []).find(c => c.id === list.json?.activeId);
    check('the key went to a connection in use', !!row, JSON.stringify(list.json));
    const id = row?.id;
    const expected = [`ai key.added connection=${id} kind=custom`];
    check('the PUT itself writes one key.added, naming the connection that holds it',
        JSON.stringify(afterPut) === JSON.stringify(expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(afterPut)}`);
    expectRows('…and reading the list after it writes nothing more', []);

    okStatus('PUT another key', await api('/api/ai/key', 'PUT', { apiKey: KEYS.main2, baseUrl: STUB }));
    expectRows('one key.replaced', [`ai key.replaced connection=${id} kind=custom`]);

    okStatus('DELETE the key', await api('/api/ai/key', 'DELETE'));
    expectRows('one key.removed', [`ai key.removed connection=${id} kind=custom`]);

    okStatus('DELETE it again', await api('/api/ai/key', 'DELETE'));
    okStatus('PUT an empty key', await api('/api/ai/key', 'PUT', { apiKey: '' }));
    expectRows('clearing a key that is not there writes nothing', []);
}

// ── the key "Connect OpenRouter" brings back ───────────────────────────────
console.log('\n--- Connect OpenRouter, twice ---');
{
    const connect = async (key) => {
        const start = await api('/api/ai/openrouter/start', 'POST', { callbackUrl: `http://127.0.0.1:${APP_PORT}/connect/openrouter` });
        const state = start.json?.url ? new URL(start.json.url).searchParams.get('state') : '';
        openRouter.next = key;
        return api('/api/ai/openrouter/finish', 'POST', { code: 'gate-code', state });
    };
    okStatus('the first connect', await connect(KEYS.or1));
    const list = await api('/api/ai/connections');
    const row = (list.json?.connections || []).find(c => c.kind === 'openrouter');
    check('an OpenRouter connection holds the key', !!row, JSON.stringify(list.json?.connections));
    const id = row?.id;
    expectRows('one key.added on the OpenRouter connection', [`ai key.added connection=${id} kind=openrouter`]);

    okStatus('connecting again', await connect(KEYS.or2));
    expectRows('a second connect replaces the key: one key.replaced', [`ai key.replaced connection=${id} kind=openrouter`]);
}

// ── a search engine's key ──────────────────────────────────────────────────
console.log('\n--- a search key: save, replace, clear ---');
{
    okStatus('PUT a Brave key', await api('/api/search/keys/brave', 'PUT', { key: KEYS.search1 }));
    expectRows('one key.added naming the engine', ['ai key.added search=brave']);
    okStatus('PUT another', await api('/api/search/keys/brave', 'PUT', { key: KEYS.search2 }));
    expectRows('one key.replaced', ['ai key.replaced search=brave']);
    okStatus('PUT an empty key', await api('/api/search/keys/brave', 'PUT', { key: '' }));
    expectRows('an empty key clears it: one key.removed', ['ai key.removed search=brave']);
    okStatus('DELETE it again', await api('/api/search/keys/brave', 'DELETE'));
    expectRows('clearing nothing writes nothing', []);
    okStatus('DELETE a Tavily key never saved', await api('/api/search/keys/tavily', 'DELETE'));
    expectRows('…for any engine', []);
}

// ── no part of a key, anywhere in the log ──────────────────────────────────
console.log('\n--- what the log holds ---');
{
    const rows = db.prepare('SELECT * FROM activity_log').all().map(r => JSON.stringify(r)).join('\n');
    const file = [...streamActivityLog()].join('');
    const needles = [];
    for (const [name, key] of Object.entries(KEYS)) {
        needles.push([`${name} key`, key], [`${name} last four`, key.slice(-4)]);
    }
    for (const mark of ADDRESS_MARKS) needles.push([`address part ${mark}`, mark]);
    const inRows = needles.filter(([, v]) => rows.includes(v)).map(([n]) => n);
    const inFile = needles.filter(([, v]) => file.includes(v)).map(([n]) => n);
    check(`no row holds a key, its last four characters or the address's user, password or query (${needles.length} looked for)`,
        inRows.length === 0, inRows.join(', '));
    check('…nor does the downloadable file', inFile.length === 0, inFile.join(', '));
    const keyRows = db.prepare("SELECT detail FROM activity_log WHERE event LIKE 'key.%'").all();
    check('every key row\'s detail is a connection id and kind, or a search engine',
        keyRows.length > 0 && keyRows.every(r => /^(connection=\d+ kind=[a-z]+|search=[a-z]+)$/.test(r.detail || '')),
        JSON.stringify(keyRows.map(r => r.detail)));
}

app.close();
stub.close();
db.close();
rmSync(scratch, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
