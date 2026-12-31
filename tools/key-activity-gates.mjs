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
// A user name or password is refused as the connection is saved, so those are
// put into its row afterwards, as an older version may have saved them. The rest
// fails its connection test, and is saved through "save anyway", which a server
// on the learner's own network is offered.
const ADDRESS_MARKS = ['gateuserMARK', 'gatepassMARK', 'gatequeryMARK'];
const QUERY_BASE = `http://127.0.0.1:${STUB_PORT}/v1?token=gatequeryMARK`;
const MARKED_BASE = QUERY_BASE.replace('//', '//gateuserMARK:gatepassMARK@');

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
const { addConnection } = await import('../server/aiConnections.js');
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
    const added = await api('/api/ai/connections', 'POST', { kind: 'custom', baseUrl: QUERY_BASE, apiKey: KEYS.conn1, saveAnyway: true });
    const id = added.json?.id;
    check('the connection was saved', Number.isInteger(id), JSON.stringify(added.json));
    db.prepare('UPDATE ai_connections SET base_url = ? WHERE id = ?').run(MARKED_BASE, id);
    put('ai_openai_base_url', MARKED_BASE); // the connection in use stands in the settings as well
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

// ── switching between keyed connections changes no key ─────────────────────
console.log('\n--- two keyed connections: switch, switch back, remove the one in use ---');
{
    const add = (key) => api('/api/ai/connections', 'POST', { kind: 'custom', baseUrl: STUB, apiKey: key });
    const a = (await add(KEYS.conn1)).json?.id;
    const b = (await add(KEYS.conn2)).json?.id;
    check('both were saved', Number.isInteger(a) && Number.isInteger(b) && a !== b, `${a}, ${b}`);
    expectRows('two key.added, one each', [`ai key.added connection=${a} kind=custom`, `ai key.added connection=${b} kind=custom`]);
    okStatus('use the second', await api(`/api/ai/connections/${b}/use`, 'POST'));
    okStatus('use the first again', await api(`/api/ai/connections/${a}/use`, 'POST'));
    okStatus('list them', await api('/api/ai/connections'));
    expectRows('switching which one is in use writes nothing', []);
    okStatus('remove the one in use', await api(`/api/ai/connections/${a}`, 'DELETE'));
    expectRows('one key.removed for it, none for the one that takes over', [`ai key.removed connection=${a} kind=custom`]);
    okStatus('remove the other', await api(`/api/ai/connections/${b}`, 'DELETE'));
    expectRows('one key.removed', [`ai key.removed connection=${b} kind=custom`]);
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

    // The URL field saves on a debounce: a key can arrive for an address the
    // library does not hold yet. The connection in use keeps its key until then.
    okStatus('PUT a key for an address not saved yet', await api('/api/ai/key', 'PUT', { apiKey: KEYS.main2, baseUrl: 'http://127.0.0.2:9/v1' }));
    expectRows('…writes nothing, and takes no key from the connection in use', []);

    okStatus('PUT another key', await api('/api/ai/key', 'PUT', { apiKey: KEYS.main2, baseUrl: STUB }));
    expectRows('one key.replaced', [`ai key.replaced connection=${id} kind=custom`]);

    okStatus('DELETE the key', await api('/api/ai/key', 'DELETE'));
    expectRows('one key.removed', [`ai key.removed connection=${id} kind=custom`]);

    okStatus('DELETE it again', await api('/api/ai/key', 'DELETE'));
    okStatus('PUT an empty key', await api('/api/ai/key', 'PUT', { apiKey: '' }));
    expectRows('clearing a key that is not there writes nothing', []);

    // A clear sent for an address not saved yet leaves the connection in use alone.
    okStatus('PUT a key again', await api('/api/ai/key', 'PUT', { apiKey: KEYS.main1, baseUrl: STUB }));
    expectRows('one key.added', [`ai key.added connection=${id} kind=custom`]);
    okStatus('PUT an empty key for an address not saved yet', await api('/api/ai/key', 'PUT', { apiKey: '', baseUrl: 'http://127.0.0.2:9/v1' }));
    expectRows('…removes nothing from the connection in use', []);
    const kept = (await api('/api/ai/connections')).json;
    check('…which still has it when the list is read', kept?.connections.find(c => c.id === id)?.hasKey === true, JSON.stringify(kept));
    expectRows('…and reading it removes nothing either', []);

    // …and when that address lands, the connection made for it takes the key:
    // one row, naming it, and none for the connection it left.
    okStatus('PUT a key for an address not saved yet', await api('/api/ai/key', 'PUT', { apiKey: KEYS.main1, baseUrl: 'http://127.0.0.2:9/v1' }));
    expectRows('…writes nothing yet', []);
    put('ai_openai_base_url', 'http://127.0.0.2:9/v1');
    const moved = await api('/api/ai/connections');
    const now = moved.json?.activeId;
    check('the address made a connection of its own', Number.isInteger(now) && now !== id, JSON.stringify(moved.json));
    expectRows('once it lands, one key.added for that connection', [`ai key.added connection=${now} kind=custom`]);

    // The address of the first connection again, and its key removed before
    // anything has read the list: it is that key which goes.
    put('ai_openai_base_url', STUB);
    okStatus('DELETE the key at the address typed last', await api('/api/ai/key', 'DELETE'));
    expectRows('...removes the key of the connection at that address, and no other', [`ai key.removed connection=${id} kind=custom`]);
    const left = (await api('/api/ai/connections')).json;
    check('...which stays without one, and the other keeps its own', left?.activeId === id && left.connections.find(c => c.id === id)?.hasKey === false && left.connections.find(c => c.id === now)?.hasKey === true, JSON.stringify(left));

    // Another path on the server in use, its address still to come: the key is
    // that path's own, and the connection in use keeps the one it has.
    okStatus('PUT a key for the connection in use', await api('/api/ai/key', 'PUT', { apiKey: KEYS.main1, baseUrl: STUB }));
    expectRows('one key.added', [`ai key.added connection=${id} kind=custom`]);
    okStatus('PUT a key for another path on that server', await api('/api/ai/key', 'PUT', { apiKey: KEYS.main2, baseUrl: `${STUB}/other` }));
    const both = (await api('/api/ai/connections')).json;
    const other = both.connections.find(c => ![id, now].includes(c.id));
    expectRows('one key.added, for a connection of its own', [`ai key.added connection=${other?.id} kind=custom`]);
    check('…and the connection in use is the same, with its own key', both.activeId === id && both.connections.find(c => c.id === id)?.keyHint !== other?.keyHint, JSON.stringify(both));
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
    const before = (await api('/api/ai/connections')).json;
    okStatus('a model for the service in use', await api(`/api/ai/connections/${before.activeId}`, 'PATCH', { model: 'local-first' }));
    okStatus('the first connect', await connect(KEYS.or1));
    const list = await api('/api/ai/connections');
    const row = (list.json?.connections || []).find(c => c.kind === 'openrouter');
    check('an OpenRouter connection holds the key', !!row, JSON.stringify(list.json?.connections));
    const id = row?.id;
    expectRows('one key.added on the OpenRouter connection', [`ai key.added connection=${id} kind=openrouter`]);

    okStatus('connecting again', await connect(KEYS.or2));
    expectRows('a second connect replaces the key: one key.replaced', [`ai key.replaced connection=${id} kind=openrouter`]);

    // The model in use before belongs to another service: it must not follow, nor go.
    const modelOf = (all, cid) => all.connections.find(c => c.id === cid)?.model;
    check('a first connect names no model: the one in use before was another service\'s', row?.model === '' && modelOf(list.json, before.activeId) === 'local-first', JSON.stringify(list.json?.connections));
    okStatus('a model for OpenRouter', await api(`/api/ai/connections/${id}`, 'PATCH', { model: 'vendor/chosen' }));
    const others = (await api('/api/ai/connections')).json;
    const elsewhere = others.connections.find(c => c.kind === 'custom');
    okStatus('its own model for the other connection', await api(`/api/ai/connections/${elsewhere.id}`, 'PATCH', { model: 'local-model' }));
    okStatus('the other connection in use', await api(`/api/ai/connections/${elsewhere.id}/use`, 'POST', {}));
    okStatus('connecting OpenRouter from there', await connect(KEYS.or2));
    const after = (await api('/api/ai/connections')).json;
    check('OpenRouter comes back with the model chosen for it, and the other keeps its own',
        after.activeId === id && modelOf(after, id) === 'vendor/chosen' && modelOf(after, elsewhere.id) === 'local-model', JSON.stringify(after.connections.map(c => [c.kind, c.model])));

    // A second OpenRouter connection, used last: the sign-in is for that one.
    const second = addConnection({ kind: 'openrouter', apiKey: KEYS.or1, model: 'vendor/second' });
    okStatus('the second OpenRouter connection in use', await api(`/api/ai/connections/${second}/use`, 'POST', {}));
    okStatus('the other service in use again', await api(`/api/ai/connections/${elsewhere.id}/use`, 'POST', {}));
    okStatus('connecting OpenRouter with two saved', await connect(KEYS.or2));
    const two = (await api('/api/ai/connections')).json;
    check('of two OpenRouter connections the last used is in use, and each keeps its model',
        second > id && two.activeId === second && modelOf(two, second) === 'vendor/second' && modelOf(two, id) === 'vendor/chosen', JSON.stringify([two.activeId, second, two.connections.map(c => [c.id, c.model])]));
    newKeyRows();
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
