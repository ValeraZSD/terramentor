// tools/sync-desktop-gates.mjs — a desktop puts its library online: the
// browser hand-over, the first connection, every round after it, and
// disconnecting (server/syncDriver.js), against a real master over HTTP
// (server/routes/sync.js on this app, listening on 127.0.0.1).
//
// Run:  node tools/sync-desktop-gates.mjs
//
// Asserted, each path as a person meets it:
//   * the hand-over: offline at the click, a bad address, a bad return
//     address, a wrong state, an expired or cancelled hand-over, a wrong
//     verifier (which spends the code), the browser closed half-way;
//   * a new account (both sides empty); this computer's library going up to an
//     empty account; a second computer joining an account that holds one;
//   * both sides full: the question with both counts, each answer with its
//     backup, and the other computers asked again after "keep this computer's";
//   * offline edits on two computers, then both equal;
//   * a resent push judged once (request ids); one large line sent alone; a
//     line refused as too large kept on this computer; a full library holding
//     every line until there is room; a plan with no room holding files;
//   * an edit made while a round runs survives it;
//   * a removed key stops rounds without losing an edit, and connecting again
//     goes on where it stopped; the app restarted while connected asks nothing;
//   * disconnect during a round ends it, forgets the key on the master and
//     keeps the library whole;
//   * the computers that sync: a key lists its own library's, never ends one,
//     and a server without the list leaves the screen calm;
//   * who gets in: a computer's key only for its own device, never a phone's
//     token, never no key; a library connected as a computer is no master.
//
// No model calls, no network beyond the app on 127.0.0.1.

import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, get as httpGet } from 'node:http';
import Database from 'better-sqlite3';

const B = new URL('../server/', import.meta.url).href;

// The app's own modules below read these at import: a scratch library, never a real one.
const scratch = mkdtempSync(join(tmpdir(), 'sync-desktop-gates-'));
process.env.DB_PATH = join(scratch, 'master', 'app.db');
process.env.VAULT_ROOT = join(scratch, 'master', 'vault');
process.env.DATA_DIR = join(scratch, 'master');
process.env.SECRETS_PATH = join(scratch, 'master', 'secrets.json');
mkdirSync(join(scratch, 'master'), { recursive: true });
// The site's hook for a plan's room, answered by the gate below.
const extFile = join(scratch, 'ext.mjs');
// And its sign-in hook, undecided (null) unless a check below answers.
writeFileSync(extFile, 'export default { syncFileRoom: (f, req) => (globalThis.__room ? globalThis.__room(f, req) : null), authenticate: (req) => (globalThis.__auth ? globalThis.__auth(req) : null) };\n');
process.env.TERRAMENTOR_EXTENSION = extFile;
delete process.env.TERRAMENTOR_DESKTOP;

const S = await import(new URL('./lib/syncSim.mjs', import.meta.url).href);
const { loadExtension } = await import(B + 'extension.js');
await loadExtension(extFile);
const { default: masterDb } = await import(B + 'database.js');
const { createApp } = await import(B + 'app.js');
const { createSyncDriver, CONNECTION_SECRET, HELD_RETRY_MS, LOCAL_CHANGE_WAIT_MS, NEWS_EVERY_MS } = await import(B + 'syncDriver.js');
const { httpMaster, masterOrigin } = await import(B + 'syncHttp.js');
const { syncIsOn, deviceId } = await import(B + 'syncChanges.js');
const { isMaster, enableMaster } = await import(B + 'syncMaster.js');
const { savedLibraryFiles, backupName, librarySummary, takeBackup } = await import(B + 'syncLibrary.js');
const { sweepOrphanMedia } = await import(B + 'ankiImport.js');
const { DECLARATION_DIGESTS, WIRE_PROTOCOL } = await import(B + 'syncWire.js');
const { addDevice, deviceForToken, listDevices, removeDevice } = await import(B + 'devices.js');
const { setSecret, deleteSecrets } = await import(B + 'secrets.js');
const { startSync, returnPage } = await import(B + 'routes/sync.js');
const { NEWS_FILE_NAME } = await import(B + 'syncNews.js');

const { check, leave, summary } = await import('./lib/syncGate.mjs');

// ---- the master: this app, listening ---------------------------------------------------

masterDb.prepare("INSERT INTO settings (key, value) VALUES ('ui_language', 'en') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const MASTER = `http://127.0.0.1:${server.address().port}`;
startSync({ port: null });

const template = S.bootTemplate();
check('an empty library holds nothing to keep', librarySummary(new Database(template)), { courses: 0, topics: 0, cards: 0, reviews: 0, files: 0 });

// ---- desktops: a library, a driver, a network that can fail -----------------------------

let clock = Date.now();
const desktops = [];

function desktop(name) {
    const db = new Database(template);
    db.pragma('foreign_keys = ON');
    const secrets = new Map();
    // faults.write: an error the credentials file throws on the next write.
    const faults = { write: null };
    const net = { offline: false, hook: null, requests: [], alone: 0 };
    const fetchVia = async (u, o = {}) => {
        const url = String(u);
        net.requests.push(`${o.method ?? 'GET'} ${new URL(url).pathname}`);
        if (new URL(url).searchParams.get('alone') === '1') net.alone++;
        if (net.offline) throw net.offline === true ? new TypeError('fetch failed') : net.offline;
        if (net.hook) {
            const r = await net.hook(url, o);
            if (r) return r;
        }
        return fetch(u, o);
    };
    const dir = join(scratch, name);
    mkdirSync(dir, { recursive: true });
    const opened = [];
    const stores = { vault: new S.MemoryStore(), media: new S.MemoryStore() };
    const make = () => createSyncDriver({
        db,
        stores,
        appBase: 'http://127.0.0.1:47001',
        readSecret: (k) => secrets.get(k) ?? '',
        writeSecret: (k, v) => {
            if (faults.write) throw faults.write;
            return v ? secrets.set(k, v) : secrets.delete(k);
        },
        openBrowser: (url) => { opened.push(url); return true; },
        fetch: fetchVia,
        now: () => clock,
        backupDir: dir,
        computerName: name,
        // The app puts right there what rows arriving one by one leave; it failing must not fail the round.
        afterRows: () => { d.arrived = (d.arrived ?? 0) + 1; if (d.appFails) throw new Error('of the app'); return d.putRight ?? 0; },
    });
    const d = { name, db, secrets, faults, net, dir, opened, stores, driver: make(), restart() { d.driver = make(); return d; } };
    d.one = (sql, ...a) => db.prepare(sql).get(...a);
    d.run = (sql, ...a) => db.prepare(sql).run(...a);
    d.status = () => d.driver.status();
    d.idle = () => d.driver._idle();
    desktops.push(d);
    return d;
}

let n = 0;
/** A course with topics and cards, written as the app would. */
function course(target, name, topics = 2, cards = 2) {
    const run = (sql, ...a) => target.prepare(sql).run(...a);
    const at = new Date(clock).toISOString();
    const pid = run("INSERT INTO projects (name, created_at, updated_at, status) VALUES (?, ?, ?, 'active')", name, at, at).lastInsertRowid;
    for (let t = 0; t < topics; t++) {
        const nid = run('INSERT INTO nodes (project_id, title, notes, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
            pid, `${name} topic ${t + 1}`, `Notes ${++n}`, t, at, at).lastInsertRowid;
        for (let c = 0; c < cards; c++) {
            run('INSERT INTO flashcards (node_id, front, back, created_at) VALUES (?, ?, ?, ?)', nid, `${name} front ${t}.${c}`, `back ${++n}`, at);
        }
    }
    return pid;
}

/** Play the person's browser: the connect page, signed in, presses Connect; then the return. */
async function browserConnect(d, { address = MASTER, pressConnect = true } = {}) {
    const begun = await d.driver.beginConnect({ address });
    if (!begun.url) return { begun };
    const page = new URL(begun.url);
    const p = Object.fromEntries(page.searchParams);
    if (!pressConnect) return { begun, p };
    const offer = await post('/api/sync/connect/offer', { challenge: p.challenge, state: p.state, name: p.name, return: p.return });
    const back = new URL(offer.body.redirect);
    const finished = await d.driver.finishConnect({ code: back.searchParams.get('code'), state: back.searchParams.get('state') });
    await d.idle();
    return { begun, p, offer, finished };
}

/** A GET with a browser's own headers: `fetch` replaces every sec-fetch-* header with its own. */
function browserGet(path, headers) {
    return new Promise((resolve, reject) => {
        httpGet(MASTER + path, { headers }, (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (c) => { text += c; });
            res.on('end', () => resolve({ status: res.statusCode, body: text }));
        }).on('error', reject);
    });
}

async function req(method, path, { body, key, raw, browser } = {}) {
    if (browser) return browserGet(path, browser);
    const headers = {};
    if (body !== undefined) headers['content-type'] = raw ? 'application/octet-stream' : 'application/json';
    if (key) headers.authorization = `Bearer ${key}`;
    const r = await fetch(MASTER + path, { method, headers, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    const text = await r.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: r.status, body: parsed, headers: r.headers };
}
const post = (path, body, key) => req('POST', path, { body, key });
const keyOf = (d) => JSON.parse(d.secrets.get(CONNECTION_SECRET) ?? 'null')?.key ?? null;

/** Every travelling row equal between a desktop and the master. */
function sameAsMaster(d) {
    const want = S.wireMap(masterDb), got = S.wireMap(d.db);
    const out = [];
    for (const [k, v] of want) if (got.get(k) !== v) out.push(`${k}: ${S.columnDiff(v, got.get(k), d.name)}`);
    for (const k of got.keys()) if (!want.has(k)) out.push(`${k} only on ${d.name}`);
    return out.slice(0, 5);
}
const live = (db, t) => db.prepare(`SELECT COUNT(*) FROM ${t} WHERE deleted_at IS NULL`).pluck().get();
const masterSummary = () => librarySummary(masterDb);

// ============================================================================
console.log('--- addresses ---');
{
    check('a bare name is an https address', masterOrigin('learn.example.org'), 'https://learn.example.org');
    check('plain http to another computer is refused', masterOrigin('http://learn.example.org'), null);
    check('plain http to this computer is a self-hosted master', masterOrigin('http://127.0.0.1:3001/some/page'), 'http://127.0.0.1:3001');
    check('an address with a user name or password in it is refused', masterOrigin('https://me:pw@learn.example.org'), null);
    check('nothing is no address', masterOrigin('  '), null);
}

// ============================================================================
console.log('--- the hand-over ---');
{
    const d = desktop('handover');
    d.net.offline = true;
    check('offline at the click: said here, no browser opened', [await d.driver.beginConnect({}), d.opened.length], [{ refused: 'offline' }, 0]);
    // A typed address that gets no answer may be a typo as much as no internet:
    // the screen says both, never only "offline".
    check('a typed address that gets no answer: check the address, or the connection', (await d.driver.beginConnect({ address: MASTER })).refused, 'no_answer');
    d.net.offline = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    check('a server that refuses the connection: online, the server is not there', (await d.driver.beginConnect({ address: MASTER })).refused, 'unreachable');
    d.net.offline = false;
    const answering = (status, body = '', type = 'text/plain') => (url) => (url.endsWith('/api/sync/news') ? new Response(body, { status, headers: { 'content-type': type } }) : null);
    d.net.hook = answering(503);
    check('a server that answers "busy" at the click: said here', (await d.driver.beginConnect({ address: MASTER })).refused, 'busy');
    d.net.hook = answering(429);
    check('…and "too many requests" is busy too', (await d.driver.beginConnect({ address: MASTER })).refused, 'busy');
    d.net.hook = answering(502);
    check('a front that cannot reach the server behind it: unreachable', (await d.driver.beginConnect({ address: MASTER })).refused, 'unreachable');
    d.net.hook = answering(404, '<!doctype html><title>Not found</title>', 'text/html');
    check('an address where no Terramentor library answers: said here, no browser opened',
        [(await d.driver.beginConnect({ address: MASTER })).refused, d.opened.length], ['not_a_master', 0]);
    d.net.hook = answering(200, '<!doctype html><title>A shop</title>', 'text/html');
    check('…nor a page that answers 200 with no sync in it', (await d.driver.beginConnect({ address: MASTER })).refused, 'not_a_master');
    d.net.hook = null;
    check('an address that is no server address is refused', await d.driver.beginConnect({ address: 'http://learn.example.org' }), { refused: 'bad_address' });

    const { begun, p } = await browserConnect(d, { pressConnect: false });
    check('the browser opens the master\'s connect page once', [d.opened.length, new URL(begun.url).origin + new URL(begun.url).pathname], [1, `${MASTER}/connect`]);
    check('…with this computer\'s return address, its name and the protocol version', [p.return, p.name, p.v], ['http://127.0.0.1:47001/api/sync-client/return', 'handover', '1']);
    // Thirty minutes: the site keeps the connect page's parameters that long, so
    // a sign-up confirmed by a mailed link still comes back here.
    check('waiting for the browser, with when it runs out', [d.status().phase, d.status().handover.expiresAt - d.status().handover.startedAt], ['waiting', 1_800_000]);

    // The offer: only a return address on this computer receives a code.
    const offer = (o) => post('/api/sync/connect/offer', { challenge: p.challenge, state: p.state, name: 'x', return: p.return, ...o });
    for (const [why, back] of [['another site', 'https://evil.example/api/sync-client/return'], ['another path', 'http://127.0.0.1:47001/api/other'],
        ['a query of its own', 'http://127.0.0.1:47001/api/sync-client/return?x=1'], ['no port', 'http://127.0.0.1/api/sync-client/return']]) {
        check(`a return address on ${why} gets no code`, (await offer({ return: back })).body, { refused: 'bad_return' });
    }
    check('a state that is no state gets no code', (await offer({ state: 'a b' })).status, 400);
    check('a challenge that is no challenge gets no code', (await offer({ challenge: 'short' })).status, 400);

    // The page knows before the press whether this browser may give a computer
    // the library: a Connect button that only fails when pressed was a trap.
    const info = await req('GET', '/api/sync/connect/info');
    check('the connect page is told this browser is the owner\'s', [info.body?.available, info.body?.owner], [true, true]);

    const good = await offer({});
    const back = new URL(good.body.redirect);
    check('Connect sends the browser back with a code and the same state', [back.origin + back.pathname, back.searchParams.get('state')], [p.return, p.state]);
    check('a return with another state is not this hand-over', await d.driver.finishConnect({ code: back.searchParams.get('code'), state: 'x'.repeat(43) }), { ok: false, reason: 'unknown' });
    check('…and ends nothing: the real return may still come', d.status().phase, 'waiting');
    const again = await browserConnect(d, { pressConnect: false });
    const code2 = new URL((await post('/api/sync/connect/offer', { challenge: again.p.challenge, state: again.p.state, name: 'x', return: again.p.return })).body.redirect).searchParams.get('code');
    const claimWrong = await post('/api/sync/connect/claim', { code: code2, verifier: 'v'.repeat(43), device: '00000000-0000-4000-8000-000000000001', name: 'x' });
    check('a claim with the wrong verifier is refused', claimWrong.body, { refused: 'bad_code' });
    check('…and spends the code: the page says the link ran out, start again', (await d.driver.finishConnect({ code: code2, state: again.p.state })).reason, 'expired');
    check('a refused claim leaves sync off and no key', [syncIsOn(d.db), d.secrets.has(CONNECTION_SECRET)], [false, false]);
    check('a claim for a device that is no uuid is refused', (await post('/api/sync/connect/claim', { code: 'x', verifier: 'y', device: 'NOT-A-UUID' })).status, 400);

    const late = await browserConnect(d, { pressConnect: false });
    clock += 31 * 60_000;
    check('a hand-over finished after thirty minutes has expired', (await d.driver.finishConnect({ code: 'c', state: late.p.state })).reason, 'expired');
    clock -= 31 * 60_000;
    const cancelled = await browserConnect(d, { pressConnect: false });
    check('"Cancel" in the browser connects nothing', (await d.driver.finishConnect({ error: 'access_denied', state: cancelled.p.state })).reason, 'cancelled');
    await browserConnect(d, { pressConnect: false });
    check('the browser closed half-way: Cancel here ends the wait', d.driver.cancelConnect().phase, 'off');

    // The browser came back while the screen still showed the wait, and
    // Cancel was pressed while the code was being claimed: nothing connects.
    const k = desktop('cancelled-claim');
    let letGo = null;
    k.net.hook = async (url) => {
        if (url.includes('/api/sync/connect/claim')) await new Promise(r => { letGo = r; });
        return null;
    };
    const started = await browserConnect(k, { pressConnect: false });
    const offered = await post('/api/sync/connect/offer', { challenge: started.p.challenge, state: started.p.state, name: started.p.name, return: started.p.return });
    const backTo = new URL(offered.body.redirect);
    const claimed = k.driver.finishConnect({ code: backTo.searchParams.get('code'), state: backTo.searchParams.get('state') });
    while (!letGo) await new Promise(r => setTimeout(r, 5));
    k.driver.cancelConnect();
    letGo();
    const result = await claimed;
    k.net.hook = null;
    await k.idle();
    check('Cancel pressed during the claim: not connected, no key kept, sync off',
        [result.reason, k.secrets.has(CONNECTION_SECRET), syncIsOn(k.db), k.status().phase], ['cancelled', false, false, 'off']);
    check('…and the key the master gave is given back', listDevices().some(x => x.via === 'sync' && x.name === 'cancelled-claim'), false);

    // Cancel during a claim, then Connect again at once: the late answer to
    // the first claim must not turn sync off under the second one.
    const r2 = desktop('reconnected');
    const holds = [];
    r2.net.hook = async (url) => {
        if (url.includes('/api/sync/connect/claim')) await new Promise(r => { holds.push(r); });
        return null;
    };
    const claimFor = async () => {
        const st = await browserConnect(r2, { pressConnect: false });
        const of = await post('/api/sync/connect/offer', { challenge: st.p.challenge, state: st.p.state, name: st.p.name, return: st.p.return });
        const to = new URL(of.body.redirect);
        return r2.driver.finishConnect({ code: to.searchParams.get('code'), state: to.searchParams.get('state') });
    };
    const first = claimFor();
    while (holds.length < 1) await new Promise(r => setTimeout(r, 5));
    r2.driver.cancelConnect();
    const second = claimFor();
    await new Promise(r => setTimeout(r, 30));
    holds[0]();
    const firstResult = await first;
    while (holds.length < 2) await new Promise(r => setTimeout(r, 5));
    holds[1]();
    const secondResult = await second;
    r2.net.hook = null;
    await r2.idle();
    check('Cancel, then Connect again while the first claim was out: the second connects with sync on',
        [firstResult.reason, secondResult.ok, syncIsOn(r2.db), r2.secrets.has(CONNECTION_SECRET)], ['cancelled', true, true, true]);
    await r2.driver.disconnect();
    await r2.idle();

    const page = await req('GET', '/api/sync-client/return?code=x&state=y');
    check('the return page on an app that started no hand-over says so, under a strict policy',
        [page.status, /Nothing to finish/.test(page.body), page.headers.get('content-security-policy')?.startsWith("default-src 'none'"), page.headers.get('referrer-policy')],
        [400, true, true, 'no-referrer']);
}

// ============================================================================
console.log('--- a new account: this computer\'s library goes up ---');
const A = desktop('A');
{
    course(A.db, 'Biology', 3, 3);
    const r = await browserConnect(A);
    await A.idle();
    check('connected', [r.finished.ok, A.status().phase], [true, 'idle']);
    check('the master is a master now, this computer a computer', [isMaster(masterDb), syncIsOn(A.db), isMaster(A.db)], [true, true, false]);
    const conn = JSON.parse(A.secrets.get(CONNECTION_SECRET));
    check('the key and the address are kept in the credentials file, never the library', [conn.url, conn.key.length >= 40, JSON.stringify(A.db.prepare('SELECT * FROM settings').all()).includes(conn.key)], [MASTER, true, false]);
    check('the master lists this computer as a sync connection, by its name', listDevices().filter(x => x.via === 'sync').map(x => x.name), ['A']);
    check('a computer\'s key is no device token', deviceForToken(conn.key), null);
    check('nothing was asked', A.status().choice, null);
    // The screen promises a backup before the first sync: kept even when
    // nothing here is replaced, since the first round rewrites rows it pulls.
    const saved = readdirSync(A.dir).filter(f => f.startsWith('before-sync-'));
    check('this computer\'s library is saved before the first sync, and the status names it', [saved.length, A.status().backup?.file === (saved[0] ?? '-')], [1, true]);
    // A file name, never the full path: the status is read by phones too.
    check('…by its file name, not the path on this computer', /[\\/]/.test(A.status().backup?.file ?? '/'), false);
    if (saved.length) {
        const copy = new Database(join(A.dir, saved[0]), { readonly: true });
        check('…whole: the saved copy holds Biology', copy.prepare("SELECT COUNT(*) FROM projects WHERE name = 'Biology'").pluck().get(), 1);
        copy.close();
    }
    check('the first round put it up', [masterSummary().courses, masterSummary().cards, sameAsMaster(A)], [1, 9, []]);
    await new Promise(r => setTimeout(r, 700));
    const news = JSON.parse(readFileSync(join(scratch, 'master', NEWS_FILE_NAME), 'utf8'));
    check('the news file is written beside the library: the master, what waits, each computer', [news.v, news.master === masterDb.prepare("SELECT value FROM sync_meta WHERE name = 'device'").pluck().get(), typeof news.pending, typeof news.devices], [1, true, 'number', 'object']);
}

// ============================================================================
console.log('--- a change here goes up ---');
{
    A.run("INSERT INTO flashcards (node_id, front, back, created_at) VALUES ((SELECT id FROM nodes WHERE title = 'Biology topic 1'), 'Biology front extra', 'back extra', ?)", new Date(clock).toISOString());
    clock += LOCAL_CHANGE_WAIT_MS + 1000;
    A.driver._tick(); // sees the change
    clock += LOCAL_CHANGE_WAIT_MS + 1000;
    A.driver._tick(); // 30 seconds later: a round
    await A.idle();
    check('a change here goes up 30 seconds after the last edit', [masterSummary().courses, masterSummary().cards], [1, 10]);
    check('equal', sameAsMaster(A), []);
}

// ============================================================================
console.log('--- a second computer joins an account that holds a library ---');
const Bd = desktop('B');
{
    const r = await browserConnect(Bd);
    check('connected without a question', [r.finished.ok, Bd.status().phase, Bd.status().choice], [true, 'idle', null]);
    check('the account\'s library came down whole', sameAsMaster(Bd), []);
    check('the two computers have their own keys', new Set([keyOf(A), keyOf(Bd)]).size, 2);
}

// ============================================================================
console.log('--- offline on both, edits on both, then both equal ---');
{
    A.net.offline = true;
    Bd.net.offline = true;
    A.run("UPDATE nodes SET title = 'Cells (edited on A)' WHERE title = 'Biology topic 1'");
    course(Bd.db, 'Chemistry', 1, 2);
    A.driver.syncNow();
    await A.idle();
    const st = A.status();
    check('offline: said, with when it tries again, the edits waiting', [st.phase, st.retryAt - clock, st.waiting.lines > 0], ['offline', 30_000, true]);
    A.driver.syncNow();
    await A.idle();
    check('the wait grows: a minute after the second miss', A.status().retryAt - clock, 60_000);
    A.net.offline = false;
    Bd.net.offline = false;
    clock += 61_000;
    A.driver._tick();
    await A.idle();
    check('back online: the next try goes through', [A.status().phase, A.status().retryAt], ['idle', null]);
    Bd.driver.focus();
    await Bd.idle();
    A.driver.syncNow();
    await A.idle();
    check('A equals the master', sameAsMaster(A), []);
    check('B equals the master', sameAsMaster(Bd), []);
    check('both edits are everywhere', [A.one("SELECT COUNT(*) AS n FROM nodes WHERE title = 'Cells (edited on A)'").n, A.one("SELECT COUNT(*) AS n FROM projects WHERE name = 'Chemistry'").n,
        Bd.one("SELECT COUNT(*) AS n FROM nodes WHERE title = 'Cells (edited on A)'").n], [1, 1, 1]);
    check('nothing is whole-broken', [...S.whole({ name: 'A', db: A.db }), ...S.whole({ name: 'B', db: Bd.db })], []);
}

// ============================================================================
console.log('--- "anything new?" ---');
{
    Bd.run("UPDATE flashcards SET back = 'changed on B' WHERE front = 'Chemistry front 0.0'");
    Bd.driver.syncNow();
    await Bd.idle();
    const before = A.net.requests.length;
    const changesBefore = A.status().changes, arrivedBefore = A.arrived ?? 0;
    clock += NEWS_EVERY_MS + 1000;
    A.appFails = true;
    // A slow answer: idle() waits for the question too, not only for a round.
    A.net.hook = async (url) => { if (url.includes('/api/sync/news')) await new Promise(r => setTimeout(r, 100)); return null; };
    A.driver._tick();
    await A.idle();
    A.net.hook = null;
    A.appFails = false;
    const asked = A.net.requests.slice(before);
    check('a minute on, the computer asks the mark, sees it moved, and runs a round', [asked[0], asked.includes('POST /api/sync/pull')], ['GET /api/sync/news', true]);
    check('the change arrived', A.one("SELECT back FROM flashcards WHERE front = 'Chemistry front 0.0'").back, 'changed on B');
    // The count the screens reload by: it moves with a round that brought rows, and stays after one that brought none.
    check('a round that brought rows moves the change count', A.status().changes - changesBefore, 1);
    A.driver.syncNow();
    await A.idle();
    check('…an empty round does not', A.status().changes - changesBefore, 1);
    A.driver.syncNow();
    await A.idle();
    check('the app is told that rows arrived, again after its own failure, which stops nothing, and then no more', A.arrived - arrivedBefore, 2);
    // The rows arrive, and then the round cannot be written down: what they leave is still owed, and the screens hear of it when it is done.
    Bd.run("UPDATE flashcards SET back = 'changed on B once more' WHERE front = 'Chemistry front 0.0'");
    Bd.driver.syncNow();
    await Bd.idle();
    const owedBefore = A.arrived, toldBefore = A.status().changes;
    A.run("CREATE TRIGGER full_disk BEFORE UPDATE ON sync_meta WHEN NEW.name = 'last_round_at' BEGIN SELECT RAISE(ABORT, 'disk'); END");
    A.driver.syncNow();
    await A.idle();
    const cameIn = [A.one("SELECT back FROM flashcards WHERE front = 'Chemistry front 0.0'").back, A.arrived - owedBefore];
    A.run('DROP TRIGGER full_disk');
    A.putRight = 1;
    A.driver.syncNow();
    await A.idle();
    A.putRight = 0;
    check('rows of a round that failed after them are put right by the next one, and the screens reload', [...cameIn, A.arrived - owedBefore, A.status().changes - toldBefore], ['changed on B once more', 0, 1, 1]);
    // What the rows leave cannot be put right just now, and nothing new comes: it is tried again on its own clock, then no more.
    Bd.run("UPDATE flashcards SET back = 'changed on B, not put right' WHERE front = 'Chemistry front 0.0'");
    Bd.driver.syncNow();
    await Bd.idle();
    const triesBefore = A.arrived, tries = [];
    A.appFails = true;
    A.driver.syncNow();
    await A.idle();
    const failed = A.status();
    // A round the master stops brought no rows: putting right what is here would send it up over what they hold.
    A.net.hook = (url) => (url.includes('/api/sync/hello')
        ? new Response(JSON.stringify({ refused: 'update_needed', side: 'sender' }), { headers: { 'content-type': 'application/json' } }) : null);
    A.driver.syncNow();
    await A.idle();
    A.net.hook = null;
    check('a round the master stops puts nothing right', [A.status().phase, A.arrived - triesBefore], ['paused', 1]);
    for (const fails of [true, false, false]) {
        A.appFails = fails;
        tries.push(A.arrived - triesBefore);
        clock += 61_000;
        A.driver._tick();
        await A.idle();
    }
    tries.push(A.arrived - triesBefore);
    check('a repair that failed is tried again with no news, and the round it was in is no failure', [failed.error, failed.retryAt, ...tries], [null, null, 1, 2, 3, 3]);
    check('…and one that failed on its own moves the change count: part of it may be written', A.status().changes - failed.changes, 1);
    const changesNow = A.status().changes - 1;
    // Rows applied, then the file step lost the network: the rows are in the
    // library, so the screens must still reload.
    Bd.run("UPDATE flashcards SET back = 'changed on B again' WHERE front = 'Chemistry front 0.0'");
    Bd.driver.syncNow();
    await Bd.idle();
    const note = A.stores.media.put(Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 200 }, (_, i) => (i * 7) % 256)]));
    A.run("INSERT INTO media_files (project_id, hash, filename, mime, kind, size) VALUES (?, ?, 'note.jpg', 'image/jpeg', 'image', ?)",
        A.one('SELECT id FROM projects ORDER BY id LIMIT 1').id, note.hash, note.size);
    let fileAsks = 0;
    A.net.hook = async (url) => { if (url.includes('/api/sync/files')) { fileAsks++; throw new TypeError('fetch failed'); } return null; };
    A.driver.syncNow();
    await A.idle();
    A.net.hook = null;
    check('…(the file step did fail)', fileAsks > 0, true);
    check('rows applied before the file step failed still move the change count',
        [A.one("SELECT back FROM flashcards WHERE front = 'Chemistry front 0.0'").back, A.status().changes - changesNow], ['changed on B again', 2]);
    A.driver.syncNow();
    await A.idle();
    const quiet = A.net.requests.length;
    clock += NEWS_EVERY_MS + 1000;
    A.driver._tick();
    await A.idle();
    check('an unchanged mark runs no round', A.net.requests.slice(quiet), ['GET /api/sync/news']);
}

// ============================================================================
console.log('--- "anything new?" answered after a new connection ---');
{
    // Asked with the old key, answered once the computer was turned off and connected again.
    let answer;
    const late = new Promise(r => { answer = r; });
    A.net.hook = async (url) => {
        if (!url.includes('/api/sync/news')) return null;
        A.net.hook = null;
        await late;
        return new Response(JSON.stringify({ error: 'x', refused: 'not_connected' }), { status: 401, headers: { 'content-type': 'application/json' } });
    };
    clock += NEWS_EVERY_MS + 1000;
    A.driver._tick();
    await A.driver.disconnect();
    const begun = await A.driver.beginConnect({ address: MASTER });
    const p = Object.fromEntries(new URL(begun.url).searchParams);
    const offer = await post('/api/sync/connect/offer', { challenge: p.challenge, state: p.state, name: p.name, return: p.return });
    const back = new URL(offer.body.redirect).searchParams;
    const finished = await A.driver.finishConnect({ code: back.get('code'), state: back.get('state') });
    answer();
    await A.idle();
    check('the old key\'s refusal does not end the new connection', [finished.ok, A.status().phase === 'removed', !!A.status().connection], [true, false, true]);
    if (A.status().choice) { A.driver.choose('account', A.status().choice.question); await A.idle(); }
    check('…which goes on syncing', [A.status().phase, sameAsMaster(A)], ['idle', []]);
    clock -= NEWS_EVERY_MS + 1000;
}

// ============================================================================
console.log('--- a resent push is judged once ---');
{
    const key = keyOf(A);
    const device = deviceId(A.db);
    const { WIRE_PROTOCOL } = await import(B + 'syncWire.js');
    const line = { t: 'settings', k: 'daily_goal_minutes', g: 'value', b: null, at: new Date(clock).toISOString(), v: { value: '25' } };
    const body = { protocol: WIRE_PROTOCOL, device, request: '11111111-2222-4333-8444-555555555555', lines: [line] };
    const logCount = () => masterDb.prepare('SELECT COUNT(*) FROM sync_log').pluck().get();
    const first = await post('/api/sync/push', body, key);
    const afterFirst = logCount();
    const second = await post('/api/sync/push', body, key);
    check('the same request id gets the same answer', JSON.stringify(second.body), JSON.stringify(first.body));
    check('…and nothing is judged a second time', logCount(), afterFirst);
    check('a request id that is no uuid is refused', (await post('/api/sync/push', { ...body, request: 'again' }, key)).body.refused, 'bad_value');
    check('a push sent alone holds exactly one line', (await req('POST', '/api/sync/push?alone=1', { body: { ...body, request: undefined, lines: [line, line] }, key })).status, 400);

    // The answer lost on the way back: the computer sends it again, same id.
    let lost = 0;
    A.net.hook = async (url, o) => {
        if (!url.includes('/api/sync/push') || lost) return null;
        lost++;
        await (await fetch(url, o)).text();
        throw new TypeError('fetch failed');
    };
    A.run("UPDATE projects SET name = 'Biology (renamed)' WHERE name = 'Biology'");
    const keptBefore = masterDb.prepare('SELECT COUNT(*) FROM sync_kept').pluck().get();
    A.driver.syncNow();
    await A.idle();
    A.net.hook = null;
    check('an answer lost on the way back: the round still ends well', [lost, A.status().phase], [1, 'idle']);
    check('…and the master kept no conflict from judging it twice', masterDb.prepare('SELECT COUNT(*) FROM sync_kept').pluck().get(), keptBefore);
    check('equal', sameAsMaster(A), []);
}

// ============================================================================
console.log('--- large lines, a full library, a plan with no room ---');
{
    // A document's text may be far larger than a push (syncWire.js DOC).
    const big = 'x'.repeat(2.2 * 1_048_576);
    const node = A.one("SELECT id, project_id FROM nodes WHERE title = 'Biology topic 2'");
    A.run("INSERT INTO documents (node_id, project_id, title, content, file_type, status) VALUES (?, ?, 'Long reading', ?, 'txt', 'ready')", node.id, node.project_id, big);
    const aloneBefore = A.net.alone;
    A.driver.syncNow();
    await A.idle();
    check('one line over the push cap goes alone and arrives', masterDb.prepare("SELECT length(content) AS n FROM documents WHERE title = 'Long reading'").get()?.n, big.length);
    check('…sent as ?alone=1', A.net.alone - aloneBefore, 1);

    // Under the cap in characters, over the push route's 3 MB in UTF-8 bytes:
    // it goes alone too, never refused as too large where alone it fits.
    const wide = '学'.repeat(1_100_000);
    A.run("INSERT INTO documents (node_id, project_id, title, content, file_type, status) VALUES (?, ?, 'Long reading in Chinese', ?, 'txt', 'ready')", node.id, node.project_id, wide);
    const wideBefore = A.net.alone;
    A.driver.syncNow();
    await A.idle();
    check('a line over the cap in bytes but not in characters goes alone and arrives',
        [A.net.alone - wideBefore, masterDb.prepare("SELECT length(content) AS n FROM documents WHERE title = 'Long reading in Chinese'").get()?.n, A.driver.kept().some(k => k.title === 'Long reading in Chinese')],
        [1, wide.length, false]);

    // The site's front desk refuses it as too large: kept here, shown in the list.
    A.net.hook = (url) => (url.includes('alone=1') ? new Response(JSON.stringify({ refused: 'too_large', max: 16 }), { status: 413, headers: { 'content-type': 'application/json' } }) : null);
    A.run("UPDATE documents SET content = ? WHERE title = 'Long reading'", `${big}y`);
    A.driver.syncNow();
    await A.idle();
    A.net.hook = null;
    const kept = A.driver.kept();
    check('a line the master refuses as too large is kept on this computer, by its reason', [A.status().phase, kept.some(k => k.reason === 'too_large')], ['idle', true]);
    check('the kept list names the row', kept.find(k => k.reason === 'too_large')?.title, 'Long reading');
    check('…and shows what the person wrote in it, never its file type or status', kept.find(k => k.reason === 'too_large')?.fields.map(f => f.column), ['title', 'content']);
    const id = kept.find(k => k.reason === 'too_large').id;
    check('a kept version can be let go', [A.driver.forgetKept(id), A.driver.kept().some(k => k.id === id)], [true, false]);

    // A body the site gave up on as too slow (408) is a busy moment, not a
    // failure: the round reads as "later", never "Sync did not finish".
    A.net.hook = (url) => (url.includes('/api/sync/push') ? new Response(JSON.stringify({ refused: 'too_slow' }), { status: 408, headers: { 'content-type': 'application/json', connection: 'close' } }) : null);
    A.run("UPDATE flashcards SET back = 'sent too slowly' WHERE front = 'Biology front 0.0'");
    A.driver.syncNow();
    await A.idle();
    check('a body the site timed out (408) reads as later, not as an error', A.status().phase, 'offline');
    A.net.hook = null;
    A.driver.syncNow();
    await A.idle();
    check('…and goes on the next round', masterDb.prepare("SELECT COUNT(*) FROM flashcards WHERE back = 'sent too slowly'").pluck().get(), 1);

    // A full library on the master: every line waits, nothing is lost.
    A.net.hook = (url) => (url.includes('/api/sync/push') ? new Response(JSON.stringify({ refused: 'library_full' }), { status: 507, headers: { 'content-type': 'application/json' } }) : null);
    A.run("UPDATE flashcards SET back = 'held while full' WHERE front = 'Biology front 0.0'");
    // Made before the round, not in its first millisecond (that reads as an
    // edit made during it, which starts a round of its own 30 s later).
    await new Promise(r => setTimeout(r, 20));
    A.driver.syncNow();
    await A.idle();
    check('a full library holds the line here and says so', [A.status().notices, A.status().waiting.lines > 0], [['library_full'], true]);
    // Room is made on the server: no edit here and no news there starts a
    // round, so the held line is tried again on its own clock. ("Anything
    // new?" answers nothing meanwhile: its mark is not what starts it.)
    A.net.hook = (url) => (url.includes('/api/sync/news') ? new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } }) : null);
    clock += HELD_RETRY_MS - 1000;
    A.driver._tick();
    await A.idle();
    check('room made: not tried again before its time', masterDb.prepare("SELECT COUNT(*) FROM flashcards WHERE back = 'held while full'").pluck().get(), 0);
    clock += 2000;
    A.driver._tick();
    await A.idle();
    // Back to the master's time: five minutes ahead is a wrong clock (CLOCK_WARN_MS).
    clock -= HELD_RETRY_MS + 1000;
    A.net.hook = null;
    check('room again: the held line goes by itself, the notice goes', [A.status().notices, masterDb.prepare("SELECT COUNT(*) FROM flashcards WHERE back = 'held while full'").pluck().get()], [[], 1]);

    // A plan with no room for a file: the file waits on this computer.
    // The round just before refreshed the account if it was due, so any ask
    // below comes from the refusal itself.
    let asked = null, accountAsks = 0;
    A.net.hook = (url) => { if (url.includes('/api/sync/account')) accountAsks++; return null; };
    globalThis.__room = (f) => { asked = f; return 'over_plan'; };
    const pic = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 300 }, (_, i) => i % 256)]);
    const { hash, size } = A.stores.media.put(pic);
    const pid = A.one("SELECT id FROM projects WHERE name = 'Biology (renamed)'").id;
    A.run("INSERT INTO media_files (project_id, hash, filename, mime, kind, size) VALUES (?, ?, 'cell.jpg', 'image/jpeg', 'image', ?)", pid, hash, size);
    A.driver.syncNow();
    await A.idle();
    const { mediaStorage } = await import(B + 'vaultStorage.js');
    check('the plan is asked with the file and the computer', [asked?.store, asked?.hash, asked?.size, asked?.device], ['media', hash, size, deviceId(A.db)]);
    check('no room on the plan: the file stays on this computer, said why', [mediaStorage.exists(hash), A.status().files.localReasons], [false, { over_plan: 1 }]);
    check('…while its row went up', masterDb.prepare('SELECT COUNT(*) FROM media_files WHERE hash = ?').pluck().get(hash), 1);
    check('…and the storage bar is asked again at once, not up to 5 min later', accountAsks, 1);
    A.driver.syncNow();
    await A.idle();
    check('…but not every round while the same file waits', accountAsks, 1);
    A.net.hook = null;
    // Only "no refusal" is room: an answer nobody knows, or one still on its way, is none.
    for (const answer of ['over_plna', Promise.resolve(null), false]) {
        globalThis.__room = () => answer;
        A.driver.syncNow();
        await A.idle();
        check(`an answer about room that means nothing (${typeof answer}): the file stays here, held`,
            [mediaStorage.exists(hash), A.status().files.localReasons], [false, { over_plan: 1 }]);
    }
    // Nobody edits, no news comes and no one presses: the clock alone tries again.
    globalThis.__room = null;
    clock += HELD_RETRY_MS + 1000;
    A.driver._tick();
    await A.idle();
    clock -= HELD_RETRY_MS + 1000;
    check('room again: the clock starts the round that takes it', [mediaStorage.exists(hash), A.status().files.local], [true, 0]);
}

// ============================================================================
console.log('--- an edit made while a round runs survives it ---');
{
    let edited = false;
    A.net.hook = async (url, o) => {
        if (url.includes('/api/sync/pull') && !edited) {
            edited = true;
            A.run("UPDATE nodes SET title = 'Typed during the round' WHERE title = 'Biology topic 3'");
        }
        return null;
    };
    A.run("UPDATE flashcards SET back = 'before the round' WHERE front = 'Biology front 1.1'");
    A.driver.syncNow();
    await A.idle();
    A.net.hook = null;
    check('the edit made during the round is still here', A.one("SELECT COUNT(*) AS n FROM nodes WHERE title = 'Typed during the round'").n, 1);
    // No press: the 30-second clock alone takes it up. The round's end once
    // counted the edit as already seen, so it waited for the next edit.
    A.driver._tick();
    clock += LOCAL_CHANGE_WAIT_MS + 1000;
    A.driver._tick();
    await A.idle();
    check('…and goes up 30 seconds later by itself', masterDb.prepare("SELECT COUNT(*) FROM nodes WHERE title = 'Typed during the round'").pluck().get(), 1);
    check('…and then nothing waits', A.status().waiting.lines, 0);
}

// ============================================================================
console.log('--- the clock, and a master that needs an update ---');
{
    // The three minutes the repair above waited for: turned back there, the next question for news would be as far away.
    clock -= 3 * 61_000;
    clock += 10 * 60_000;
    A.driver.syncNow();
    await A.idle();
    check('this computer\'s clock ten minutes off: a warning', A.status().clockWarning, true);
    clock -= 10 * 60_000;
    A.driver.syncNow();
    await A.idle();
    check('…gone once it is right', A.status().clockWarning, false);
    A.net.hook = (url) => (url.includes('/api/sync/hello')
        ? new Response(JSON.stringify({ refused: 'update_needed', side: 'sender', detail: 'x' }), { headers: { 'content-type': 'application/json' } }) : null);
    A.driver.syncNow();
    await A.idle();
    check('a master that speaks a newer protocol: paused, this app to update', [A.status().phase, A.status().paused], ['paused', { refused: 'update_needed', side: 'sender' }]);
    A.net.hook = null;
    A.driver.syncNow();
    await A.idle();
    check('updated: it goes on', A.status().phase, 'idle');
}

// ============================================================================
console.log('--- the app restarted while connected ---');
{
    const logBefore = masterDb.prepare('SELECT COUNT(*) FROM sync_log').pluck().get();
    A.restart();
    const arrivedBefore = A.arrived;
    check('a new start reads its connection', A.status().phase, 'idle');
    A.driver.syncNow();
    await A.idle();
    check('…and its first round asks nothing and sends nothing again', [A.status().choice, masterDb.prepare('SELECT COUNT(*) FROM sync_log').pluck().get()], [null, logBefore]);
    A.driver.syncNow();
    await A.idle();
    check('…and the app puts right once what the last run may have left', A.arrived - arrivedBefore, 1);
}

// ============================================================================
console.log('--- a file the other side lost, or has not got yet ---');
{
    const { mediaStorage } = await import(B + 'vaultStorage.js');
    const HOUR = 3_600_000, DAY = 24 * HOUR;
    const before = clock;
    const picture = (seed) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 300 }, (_, i) => (i * seed) % 256)]);
    const add = (d, buf, name) => {
        const { hash, size } = d.stores.media.put(buf);
        const pid = d.one('SELECT id FROM projects WHERE deleted_at IS NULL ORDER BY id').id;
        d.run("INSERT INTO media_files (project_id, hash, filename, mime, kind, size) VALUES (?, ?, ?, 'image/jpeg', 'image', ?)", pid, hash, name, size);
        return hash;
    };
    const round = async (d) => { d.driver.syncNow(); await d.idle(); };
    const tickAt = async (d, ms) => { clock += ms; d.driver._tick(); await d.idle(); };
    const fileAsks = (d) => d.net.requests.filter(r => r.endsWith('/api/sync/files')).length;

    const kept = add(A, picture(3), 'kept.jpg');
    await round(A);
    check('a picture goes up', mediaStorage.exists(kept), true);
    // The master goes back to files older than its rows: no number moved.
    mediaStorage.remove(kept);
    await round(A);
    const asked = fileAsks(A);
    A.restart();
    await round(A);
    check('an ordinary round, and a start the same day, ask about no settled file', [mediaStorage.exists(kept), fileAsks(A)], [false, asked]);
    await tickAt(A, DAY);
    check('a day later, with no edit and no news, the computer that has it sends it again', mediaStorage.exists(kept), true);
    mediaStorage.remove(kept);
    clock += DAY;
    A.restart();
    await round(A);
    check('...and so does the first round of an app started a day later', mediaStorage.exists(kept), true);

    // A row travels before its file: B takes the row while the upload still runs.
    globalThis.__room = () => 'over_plan';
    const late = add(A, picture(5), 'late.jpg');
    await round(A);
    globalThis.__room = null;
    // Rounds for other reasons meanwhile do not put the next try off.
    for (let i = 0; i < 6; i++) await round(Bd);
    check('a row here before its file is counted as waiting', [Bd.stores.media.exists(late), Bd.status().files.waiting], [false, 1]);
    await round(A);
    check('...then the file is on the master', mediaStorage.exists(late), true);
    await tickAt(Bd, 61_000);
    check('...and the clock alone fetches it, a minute later', [Bd.stores.media.exists(late), Bd.status().files.waiting], [true, 0]);
    Bd.stores.media.remove(late);
    Bd.run('DELETE FROM sync_files WHERE hash = ?', late);
    mediaStorage.remove(late);
    await round(Bd);
    mediaStorage.put(picture(5));
    await tickAt(Bd, -2 * HOUR);
    check('a clock set back two hours does not put the next try two hours off', Bd.stores.media.exists(late), true);

    // One nobody has any more is asked for ever more rarely.
    const lost = add(A, picture(7), 'lost.jpg');
    await round(A);
    mediaStorage.remove(lost);
    A.stores.media.remove(lost);
    await round(Bd);
    const gets = () => Bd.net.requests.filter(r => r.endsWith('/api/sync/file')).length;
    const first = gets();
    for (let i = 0; i < 24 * 6; i++) await tickAt(Bd, 10 * 60_000);
    check('a file nobody has: a few tries in a day, not one a minute', gets() - first > 3 && gets() - first < 12, true);
    for (const d of [A, Bd]) d.run('DELETE FROM media_files WHERE hash = ?', lost);
    await round(A);
    await round(Bd);
    clock = before;
}

// ============================================================================
console.log('--- a key removed on the master ---');
{
    const row = listDevices().find(x => x.via === 'sync' && x.name === 'B');
    removeDevice(row.id);
    Bd.run("UPDATE flashcards SET back = 'edited while removed' WHERE front = 'Chemistry front 0.1'");
    Bd.driver.syncNow();
    await Bd.idle();
    check('a removed key: rounds stop and the screen says so', Bd.status().phase, 'removed');
    clock += 10 * 60_000;
    Bd.driver._tick();
    await Bd.idle();
    check('…and are not retried', Bd.status().phase, 'removed');
    check('the edit is still waiting here', Bd.status().waiting.lines > 0, true);
    const r = await browserConnect(Bd);
    check('connecting again goes on where it stopped: no question', [r.finished.ok, Bd.status().phase, Bd.status().choice], [true, 'idle', null]);
    check('…and the edit made meanwhile arrived', masterDb.prepare("SELECT COUNT(*) FROM flashcards WHERE back = 'edited while removed'").pluck().get(), 1);
}

// ============================================================================
console.log('--- both sides full ---');
const C = desktop('C');
{
    course(C.db, 'History', 2, 1);
    const r = await browserConnect(C);
    const st = C.status();
    check('both hold a library: the question, nothing changed yet', [r.finished.ok, st.phase], [true, 'choose']);
    check('…with what each side holds', [st.choice.here.courses, st.choice.here.cards, st.choice.there.courses, st.choice.there.cards],
        [1, 2, masterSummary().courses, masterSummary().cards]);
    check('…and no round runs meanwhile', [C.driver.syncNow().ok, C.status().phase], [true, 'choose']);
    // A card studied elsewhere moves the reviews alone: the same question, no library on its way.
    const oneMoreReview = async (url, o) => {
        if (!url.endsWith('/api/sync/summary')) return null;
        const r = await fetch(url, o);
        const body = await r.json();
        return new Response(JSON.stringify({ ...body, reviews: body.reviews + 1 }), { status: r.status, headers: { 'content-type': 'application/json' } });
    };
    C.net.hook = oneMoreReview;
    clock += NEWS_EVERY_MS + 1000;
    C.driver._tick();
    await C.idle();
    C.net.hook = null;
    check('…a review alone leaves the question as it is, with nothing on its way',
        [C.status().choice.there.reviews - st.choice.there.reviews, C.status().choice.question === st.choice.question, C.status().choice.arriving], [1, true, false]);
    // The other computer may still be sending: an open question shows what is there now.
    const there = st.choice.there.courses;
    Bd.run("INSERT INTO projects (name) VALUES ('Sent while asked')");
    Bd.driver.syncNow();
    await Bd.idle();
    course(C.db, 'Made while asked', 1, 1);
    const asks = C.net.requests.length;
    C.driver._tick();
    await C.idle();
    check('…a tick within the minute asks nothing', C.net.requests.length, asks);
    clock += NEWS_EVERY_MS + 1000;
    C.driver._tick();
    await C.idle();
    check('a minute on, an open question counts both sides again, and only that',
        [C.status().phase, C.status().choice.there.courses, C.status().choice.here.courses, C.net.requests.slice(asks)],
        ['choose', there + 1, 2, ['GET /api/sync/summary']]);
    check('…an account that grew meanwhile may still be filling', [st.choice.arriving, C.status().choice.arriving], [false, true]);
    check('…and an answer to the counts from before is refused', [C.driver.choose('computer', st.choice.question), C.status().phase], [{ refused: 'nothing_to_choose' }, 'choose']);
    // Closed and opened again: what was seen arriving may still be.
    C.restart();
    C.driver.syncNow();
    await C.idle();
    check('…the app restarted: asked again, and still said to be filling', [C.status().phase, C.status().choice?.arriving, C.status().choice?.replaced], ['choose', true, false]);
    // A course made here moves this side of the question: a new one too.
    const asked = C.status().choice.question;
    course(C.db, 'Made here while asked', 1, 1);
    clock += NEWS_EVERY_MS + 1000;
    C.driver._tick();
    await C.idle();
    check('…other counts on this computer make another question too', [C.status().choice.here.courses, C.status().choice.question > asked], [3, true]);
    check('an answer that is no answer is refused', C.driver.choose('both', C.status().choice?.question), { refused: 'nothing_to_choose' });
    // Answered while the count is under way: the late counts do not ask again.
    clock += NEWS_EVERY_MS + 1000;
    let slow = 0;
    C.net.hook = async (url) => { if (url.includes('/api/sync/summary')) { slow++; await new Promise(r => setTimeout(r, 100)); } return null; };
    C.driver._tick();
    C.driver.choose('account', C.status().choice?.question);
    await C.idle();
    C.net.hook = null;
    // Read twice: by the count under way, and by the press itself.
    check('an answer given while the counts are read again stands', [slow, C.status().choice], [2, null]);
    const backups = readdirSync(C.dir).filter(f => f.startsWith('before-sync-'));
    check('"Keep my account\'s": this computer\'s library is saved first', backups.length, 1);
    const saved = new Database(join(C.dir, backups[0]), { readonly: true });
    check('…whole: the saved copy holds History', saved.prepare("SELECT COUNT(*) FROM projects WHERE name = 'History'").pluck().get(), 1);
    saved.close();
    check('…then the account\'s library is here, and History is not', [sameAsMaster(C), live(C.db, 'projects'), C.one("SELECT COUNT(*) AS n FROM projects WHERE name = 'History'").n],
        [[], masterSummary().courses, 0]);
    check('the status names the backup', C.status().backup?.file === backups[0], true);
}

// A course made on an empty computer while the account's counts were asked
// for: this computer holds a library too, so it gets the question.
{
    const F = desktop('F');
    let made = false;
    F.net.hook = async (url) => {
        if (url.includes('/api/sync/summary') && !made) { made = true; course(F.db, 'Made while asked', 1, 1); }
        return null;
    };
    await browserConnect(F);
    F.net.hook = null;
    check('a course made while the account was asked: the question, not a quiet download', [F.status().phase, F.status().choice?.here.courses], ['choose', 1]);
    check('…the counts shown carry no server id', Object.keys(F.status().choice?.there ?? {}).includes('master'), false);
    F.driver.choose('account', F.status().choice?.question);
    await F.idle();
    check('…kept the account\'s: the course made meanwhile is in the backup', readdirSync(F.dir).filter(f => f.startsWith('before-sync-')).length, 1);
}

const D = desktop('D');
const E = desktop('E');
{
    course(D.db, 'Physics', 2, 2);
    await browserConnect(D);
    check('the next computer with a library is asked too', D.status().phase, 'choose');
    // E is asked over the same account library, and answers after D did.
    course(E.db, 'Geology', 1, 1);
    await browserConnect(E);
    check('…and a third', E.status().phase, 'choose');
    const masterBefore = masterDb.prepare("SELECT value FROM sync_meta WHERE name = 'device'").pluck().get();
    D.driver.choose('computer', D.status().choice?.question);
    await D.idle();
    const masterAfter = masterDb.prepare("SELECT value FROM sync_meta WHERE name = 'device'").pluck().get();
    const masterBackups = () => readdirSync(join(scratch, 'master')).filter(f => f.startsWith('before-sync-')).length;
    E.driver.choose('computer', E.status().choice?.question);
    await E.idle();
    check('"Keep this computer\'s" over counts another computer replaced since: nothing replaced, asked again',
        [E.status().phase, E.status().choice?.replaced, E.status().choice?.there.courses, sameAsMaster(D), masterBackups()], ['choose', true, 1, [], 1]);
    E.driver.choose('account', E.status().choice?.question);
    await E.idle();
    check('…then keeping the account\'s takes D\'s library', sameAsMaster(E), []);
    // A round that met the old master in its hello: its pushes and pulls are refused, not taken into the new library.
    const fenced = { protocol: WIRE_PROTOCOL, device: deviceId(A.db), master: masterBefore };
    check('a push or pull naming the replaced master is refused',
        [(await post('/api/sync/push', { ...fenced, lines: [] }, keyOf(A))).body.refused, (await post('/api/sync/pull', { ...fenced, after: 0 }, keyOf(A))).body.refused],
        ['master_changed', 'master_changed']);
    check('…while one naming the master as it is now goes on', (await post('/api/sync/pull', { ...fenced, master: masterAfter, after: 0 }, keyOf(A))).body.refused, undefined);
    // A replace that names no library is refused: it cannot show it chose the one there now.
    const blind = await post('/api/sync/replace', { device: deviceId(A.db) }, keyOf(A));
    check('a replace naming no account library is refused, nothing emptied',
        [blind.status, blind.body?.refused, masterDb.prepare("SELECT value FROM sync_meta WHERE name = 'device'").pluck().get() === masterAfter, masterBackups()],
        [409, 'master_changed', true, 1]);
    // A build this library cannot trade with replaces nothing either.
    const replaceAs = (more) => post('/api/sync/replace', { protocol: WIRE_PROTOCOL, digest: DECLARATION_DIGESTS[WIRE_PROTOCOL], device: deviceId(A.db), master: masterAfter, ...more }, keyOf(A));
    const untouched = () => [masterDb.prepare("SELECT value FROM sync_meta WHERE name = 'device'").pluck().get() === masterAfter, masterBackups(), masterSummary().courses];
    for (const [why, more] of [['another protocol', { protocol: WIRE_PROTOCOL + 1 }], ['another declaration', { digest: 'x'.repeat(64) }], ['no declaration', { digest: undefined }]]) {
        check(`a replace from a build with ${why}: update first, nothing emptied`, [(await replaceAs(more)).body?.refused, ...untouched()], ['update_needed', true, 1, 1]);
    }
    // A summary that names no library: this computer does not ask to replace it.
    const G = desktop('G');
    course(G.db, 'Botany', 1, 1);
    G.net.hook = async (url, o) => {
        if (!url.endsWith('/api/sync/summary')) return null;
        const r = await fetch(url, o);
        const { master: _drop, ...rest } = await r.json();
        return new Response(JSON.stringify(rest), { status: r.status, headers: { 'content-type': 'application/json' } });
    };
    await browserConnect(G);
    const sentBefore = G.net.requests.length;
    G.driver.choose('computer', G.status().choice?.question);
    await G.idle();
    G.net.hook = null;
    check('a summary naming no account library: no replace is sent, the question stays',
        [G.net.requests.slice(sentBefore).includes('POST /api/sync/replace'), G.status().phase, masterBackups()], [false, 'choose', 1]);
    await G.driver.disconnect();
    await G.idle();
    // The account's library replaced while a question about the old one is open.
    const H = desktop('H');
    course(H.db, 'Zoology', 1, 1);
    await browserConnect(H);
    const first = H.status().choice;
    // The new question could not be written down: the old one stays, and its
    // answer names the library it was about, never the one nobody saw.
    let replacing = null;
    H.net.hook = async (url, o) => {
        if (url.endsWith('/api/sync/replace')) {
            replacing = JSON.parse(o.body).master;
            return new Response(JSON.stringify({ refused: 'master_changed' }), { status: 409, headers: { 'content-type': 'application/json' } });
        }
        if (!url.endsWith('/api/sync/summary')) return null;
        const r = await fetch(url, o);
        return new Response(JSON.stringify({ ...await r.json(), master: 'unseen-library' }), { status: r.status, headers: { 'content-type': 'application/json' } });
    };
    H.faults.write = new Error('the file is held open');
    clock += NEWS_EVERY_MS + 1000;
    H.driver._tick();
    await H.idle();
    H.faults.write = null;
    const press = H.driver.choose('computer', H.status().choice?.question);
    await H.idle();
    check('a new question that could not be written down: an answer never names a library nobody saw', [press, replacing], [{ ok: true }, masterAfter]);
    H.net.hook = null;
    await H.driver.disconnect();
    await H.idle();
    H.secrets.clear();
    await browserConnect(H);
    const firstAgain = H.status().choice;
    H.net.hook = async (url, o) => {
        if (!url.endsWith('/api/sync/summary')) return null;
        const r = await fetch(url, o);
        return new Response(JSON.stringify({ ...await r.json(), master: 'someone-elses-library', courses: 7 }), { status: r.status, headers: { 'content-type': 'application/json' } });
    };
    clock += NEWS_EVERY_MS + 1000;
    H.driver._tick();
    await H.idle();
    const second = H.status().choice;
    check('another library in the account while it asks: a new question, with what it holds',
        [firstAgain.replaced, second?.replaced, second?.there.courses, second?.question > firstAgain.question], [false, true, 7, true]);
    const pressesBefore = H.net.requests.length;
    check('…an answer to the old one is refused, and nothing is replaced',
        [H.driver.choose('computer', first.question), H.driver.choose('account', NaN), H.status().phase, H.net.requests.length],
        [{ refused: 'nothing_to_choose' }, { refused: 'nothing_to_choose' }, 'choose', pressesBefore]);
    // Closed and opened again with the question unanswered, and the account
    // still empty: asked again, never sent up as if the account were new.
    const summaryOf = (more) => async (url, o) => {
        if (!url.endsWith('/api/sync/summary')) return null;
        const r = await fetch(url, o);
        return new Response(JSON.stringify({ ...await r.json(), master: 'someone-elses-library', ...more }), { status: r.status, headers: { 'content-type': 'application/json' } });
    };
    const empty = { courses: 0, topics: 0, cards: 0, reviews: 0, files: 0 };
    H.net.hook = summaryOf(empty);
    H.restart();
    const restarted = H.net.requests.length;
    H.driver.syncNow();
    await H.idle();
    check('…the app restarted before an answer, the account empty: asked again before anything else',
        [H.status().phase, H.status().choice?.replaced, H.status().choice?.there.courses, H.net.requests.slice(restarted), readdirSync(H.dir)],
        ['choose', true, 0, ['POST /api/sync/hello', 'GET /api/sync/summary'], []]);
    // The account's side moves to another version while it asks.
    H.net.hook = async (url, o) => url.endsWith('/api/sync/hello')
        ? new Response(JSON.stringify({ refused: 'update_needed', side: 'sender' }), { headers: { 'content-type': 'application/json' } })
        : summaryOf({ ...empty, master: 'a-third-library' })(url, o);
    clock += NEWS_EVERY_MS + 1000;
    H.driver._tick();
    await H.idle();
    check('…paused for an update: the screen says that, not a question that cannot be answered', [H.status().phase, H.status().choice], ['paused', null]);
    H.net.hook = summaryOf({ ...empty, master: 'a-third-library' });
    H.driver.syncNow();
    await H.idle();
    check('…and the question is back once the pause is over', H.status().phase, 'choose');
    // Removed in the account while it asks: neither press could work.
    H.net.hook = async (url) => url.endsWith('/api/sync/summary') ? new Response(JSON.stringify({ error: 'no' }), { status: 401, headers: { 'content-type': 'application/json' } }) : null;
    clock += NEWS_EVERY_MS + 1000;
    H.driver._tick();
    await H.idle();
    check('…removed from the account meanwhile: the screen says so', H.status().phase, 'removed');
    H.net.hook = null;
    await H.driver.disconnect();
    await H.idle();
    // The same, noticed by the greeting while a new library is being asked about.
    await browserConnect(H);
    H.net.hook = async (url, o) => url.endsWith('/api/sync/hello')
        ? new Response(JSON.stringify({ error: 'no' }), { status: 401, headers: { 'content-type': 'application/json' } })
        : summaryOf({ master: 'a-fourth-library' })(url, o);
    const open = H.status().phase;
    clock += NEWS_EVERY_MS + 1000;
    H.driver._tick();
    await H.idle();
    check('…removed while another library is met: said so, no question left behind', [open, H.status().phase, H.status().choice], ['choose', 'removed', null]);
    H.net.hook = null;
    await H.driver.disconnect();
    await H.idle();
    // Removed, then "Connect again" signed in as somebody else at the same
    // address: another account's library, not the first one replaced.
    {
        const R = desktop('R');
        const as = (label, more = {}) => async (url, o) => {
            const path = new URL(url).pathname;
            if (!['/api/sync/connect/claim', '/api/sync/hello', '/api/sync/summary'].includes(path)) return null;
            const r = await fetch(url, o);
            const body = await r.json();
            const told = path.endsWith('/claim') ? { ...body, account: { label } } : { ...body, ...more };
            return new Response(JSON.stringify(told), { status: r.status, headers: { 'content-type': 'application/json' } });
        };
        R.net.hook = as('a@example.org');
        await browserConnect(R);
        const joined = R.status().phase;
        R.net.hook = async () => new Response(JSON.stringify({ error: 'no' }), { status: 401, headers: { 'content-type': 'application/json' } });
        R.driver.syncNow();
        await R.idle();
        const gone = R.status().phase;
        R.net.hook = as('b@example.org', { master: 'the-library-of-b' });
        await browserConnect(R);
        check('removed, then connected again as another account there: asked which to keep, not told it was replaced',
            [joined, gone, R.status().phase, R.status().choice?.replaced, R.status().choice?.arriving], ['idle', 'removed', 'choose', false, false]);
        R.net.hook = null;
        await R.driver.disconnect();
        await R.idle();
    }
    const saved = readdirSync(join(scratch, 'master')).filter(f => f.startsWith('before-sync-'));
    check('"Keep this computer\'s": the account\'s library is saved on the master first', saved.length, 1);
    check('…the master starts again under a new id', masterBefore !== masterAfter, true);
    check('…and holds this computer\'s library only', [sameAsMaster(D), masterSummary().courses], [[], 1]);
    // The app's language is a setting of the library, so it goes with the
    // library kept: D never chose one, so the master has none now either.
    const languageOf = (db) => db.prepare("SELECT value FROM settings WHERE key = 'ui_language'").pluck().get() ?? null;
    check('…its language setting came along with it', [languageOf(masterDb), languageOf(D.db)], [null, null]);
    A.driver.syncNow();
    await A.idle();
    check('every other computer is asked again before it sends anything', [A.status().phase, A.status().choice?.replaced, A.status().choice?.there.courses], ['choose', true, 1]);
    check('…and sent nothing meanwhile', masterSummary().courses, 1);
    A.driver.choose('account', A.status().choice?.question);
    await A.idle();
    check('it took the account\'s library', sameAsMaster(A), []);
    check('one replace, one backup on the master', readdirSync(join(scratch, 'master')).filter(f => f.startsWith('before-sync-')).length, 1);

    // The replaced library had a picture (the plan section's file): the
    // backup names it, so the orphan sweep keeps it for a library put back.
    const { mediaStorage } = await import(B + 'vaultStorage.js');
    const named = [...savedLibraryFiles(join(scratch, 'master')).media];
    const unnamedNow = named.filter(h => !masterDb.prepare('SELECT 1 FROM media_files WHERE hash = ?').get(h));
    sweepOrphanMedia({ allowEmpty: true });
    check('media only the backup names survive the orphan sweep', [unnamedNow.length > 0, unnamedNow.every(h => mediaStorage.exists(h))], [true, true]);

    // A backup that cannot be read (damaged, or held by another program) may name any of them.
    const stray = mediaStorage.put(Buffer.from('a picture no row and no readable backup names')).hash;
    const damaged = join(scratch, 'master', backupName(Date.now() - 86_400_000));
    writeFileSync(damaged, 'not a library');
    sweepOrphanMedia({ allowEmpty: true });
    check('a backup that cannot be read may name any media: the orphan sweep deletes none', mediaStorage.exists(stray), true);
    rmSync(damaged);
    sweepOrphanMedia({ allowEmpty: true });
    check('...until that backup is gone', mediaStorage.exists(stray), false);
}

// ============================================================================
console.log('--- an answer that breaks off after its headers ---');
{
    const broken = () => new Response(new ReadableStream({ pull(c) { c.error(new TypeError('terminated')); } }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    const ids = [];
    let calls = 0;
    const fake = async (u, o) => {
        ids.push(JSON.parse(o.body).request);
        return ++calls === 1 ? broken() : new Response(JSON.stringify({ answers: [], head: null }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const line = httpMaster({ url: MASTER, key: 'k'.repeat(43), fetch: fake });
    const pushed = await line.push({ protocol: WIRE_PROTOCOL, device: deviceId(A.db), lines: [] }).catch(err => ({ failed: err.kind }));
    check('a push whose answer broke off is sent again under the same request id', [calls, ids[0] === ids[1], pushed.answers], [2, true, []]);
    const once = httpMaster({ url: MASTER, key: 'k'.repeat(43), fetch: async () => broken() });
    let kind = null;
    try { await once.hello({}); } catch (err) { kind = err.kind; }
    check('…an answer that broke off is no answer (offline), not an unreadable one', kind, 'offline');

    // A server that never stops sending, and an honest row larger than a page.
    const MB = 1_048_576;
    let sent = 0;
    const sends = (mb, type, head = '', tail = '') => async () => {
        sent = 0;
        return new Response(new ReadableStream({ pull(c) {
            if (sent === 0 && head) c.enqueue(Buffer.from(head));
            if (sent++ < mb) c.enqueue(Buffer.alloc(MB, 'x')); else { if (tail) c.enqueue(Buffer.from(tail)); c.close(); }
        } }), { status: 200, headers: { 'content-type': type, 'x-sync-size': '1' } });
    };
    const from = (fetch) => httpMaster({ url: MASTER, key: 'k'.repeat(43), fetch });
    const ended = async (p) => p.then(() => 'taken', err => err.kind);
    check('an answer that does not end is given up on, long before it fills the memory',
        [await ended(from(sends(100, 'application/json')).hello({})), sent < 10, await ended(from(sends(100, 'application/octet-stream')).get({ hash: 'a' })), sent < 10], ['failed', true, 'failed', true]);
    const page = await from(sends(20, 'application/json', '{"rows":[{"v":"', '"}]}')).pull({});
    check('…a page whose one row is 20 MB is read', page.rows[0].v.length, 20 * MB);
}

// ============================================================================
console.log('--- old backups go, nothing else in the folder ---');
{
    // A library whose own file name starts like a backup, a database of
    // the person's own beside it, and an older backup.
    const dir = join(scratch, 'prune');
    mkdirSync(dir, { recursive: true });
    const lib = new Database(join(dir, 'before-sync-library.db'));
    lib.exec('CREATE TABLE t (x)');
    writeFileSync(join(dir, 'before-sync-notes.db'), 'mine');
    const old = backupName(Date.parse('2026-01-01T00:00:00Z'));
    writeFileSync(join(dir, old), 'old');
    writeFileSync(join(dir, `${old}.partial`), 'half');
    takeBackup(lib, join(dir, backupName(Date.parse('2026-12-21T12:00:00Z')))).keep();
    lib.close();
    // This library holds no course, so the older copy, which may, stays too.
    check('only a half-written copy goes: the library, other files and the older backup stay',
        readdirSync(dir).sort(), [old, 'before-sync-2026-12-21T12-00-00-000Z.db', 'before-sync-library.db', 'before-sync-notes.db']);
}

// ============================================================================
console.log('--- the computers that sync with this library ---');
{
    const raw = () => masterDb.prepare("SELECT id, name, via, last_seen_at FROM auth_devices WHERE via LIKE 'sync:%' ORDER BY id").all();
    const list = async (key) => (await req('GET', '/api/sync/computers', { key })).body;
    const key = keyOf(A);
    const phone = addDevice({ name: 'A phone', via: 'qr' });
    const twin = desktop('Study PC'), other = desktop('Study PC');
    await browserConnect(twin);
    await browserConnect(other);
    const old = raw().at(-1);
    masterDb.prepare("UPDATE auth_devices SET created_at = '2026-01-05T09:00:00.000Z', last_seen_at = '2026-05-01T09:00:00.000Z' WHERE id = ?").run(old.id);

    const answer = await req('GET', '/api/sync/computers', { key });
    const all = answer.body.computers;
    check('a computer\'s key lists every computer of this library, and no phone', [answer.status, all.map(c => c.id).sort((a, b) => a - b)], [200, raw().map(r => r.id)]);
    check('…with no device id or key in the answer', [[...new Set(all.map(c => Object.keys(c).join()))], raw().some(r => JSON.stringify(answer.body).includes(r.via.slice(5)))], [['id,name,current,connectedAt,lastSeenAt'], false]);
    check('…with the master\'s own time, to count ages from', Math.abs(Date.parse(answer.body.at) - Date.now()) < 60_000, true);
    check('…and the asking computer marked, for each key its own', [all, (await list(keyOf(twin))).computers].map(l => l.filter(c => c.current).map(c => c.id)), [[raw().find(r => r.name === 'A').id], [raw().at(-2).id]]);
    check('the longest unused comes last', [all.at(-1).id, all.at(-1).lastSeenAt], [old.id, '2026-05-01T09:00:00.000Z']);
    // "Active now" is only true while the last use is known to about a minute.
    const stamped = raw().at(-2).last_seen_at, realNow = Date.now;
    Date.now = () => realNow() + 61_000;
    try { await new Promise(r => setTimeout(r, 5)); await list(keyOf(twin)); } finally { Date.now = realNow; }
    check('a computer in use is stamped again after a minute', raw().at(-2).last_seen_at > stamped, true);

    check('no key, a made-up key, a phone\'s token: nothing is listed', await Promise.all([undefined, 'k'.repeat(43), phone.token]
        .map(async k => (await req('GET', '/api/sync/computers', { key: k })).status)), [401, 401, 401]);
    // One computer's key, taken with a stolen laptop, must not cut the others off (its use on the owner's own route: sync-access-gates).
    const held = raw().map(r => r.id);
    await req('DELETE', `/api/sync/computers/${old.id}`, { key });
    await req('POST', '/api/sync/disconnect', { body: { id: held[0], computer: held[0] }, key: keyOf(other) });
    check('a key that disconnects ends itself, whatever computer it names', raw().map(r => r.id), held.filter(id => id !== old.id));

    // ---- the desktop's side: what the screen is given
    const seenBy = (d) => d.driver.computers();
    const mine = await seenBy(A);
    check('the desktop hands the screen that list', [mine.failed, mine.computers.map(c => c.id), typeof mine.at], [false, (await list(key)).computers.map(c => c.id), 'string']);
    const hook = (fn) => { A.net.hook = async (url) => (url.includes('/api/sync/computers') ? fn() : null); };
    const reply = (status, body, type = 'application/json') => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } });
    const NONE = { at: null, computers: null, failed: false }, FAILED = { at: null, computers: null, failed: true };
    for (const [why, fn, want] of [
        ['an older server that has no such route', () => reply(404, { refused: 'not_here' }), NONE],
        ['…or answers it with a page', () => reply(200, '<!doctype html><title>Terramentor</title>', 'text/html'), NONE],
        // An older server's word for a route it does not know: "anything new?" says whether this computer was removed.
        ['…or refuses the key there only', () => reply(401, { refused: 'not_connected' }), NONE],
        ['a server that is busy', () => reply(503, { error: 'busy' }), FAILED],
        ['no answer at all', () => { throw new TypeError('fetch failed'); }, FAILED],
    ]) {
        hook(fn);
        const got = await seenBy(A);
        await A.idle();
        check(`${why}: ${want.failed ? 'the list did not load' : 'no list, and no error'}, and sync is as it was`, [got, A.status().phase], [want, 'idle']);
    }
    hook(() => reply(200, { at: 'soon', computers: [
        { id: 1, name: '  Lab\u0000\n PC  ', current: 'yes', connectedAt: 'never', lastSeenAt: '2026-12-02T10:00:00Z', device: 'x' }, { id: 'three', name: 'No number' }, null,
        ...Array.from({ length: 500 }, (_, i) => ({ id: 10 + i, name: 'n'.repeat(500) }))] }));
    const odd = await seenBy(A);
    check('an answer is read, not trusted', [odd.at, odd.computers[0], odd.computers[1].id, odd.computers.length, odd.computers[1].name.length],
        [null, { id: 1, name: 'Lab PC', current: false, connectedAt: null, lastSeenAt: '2026-12-02T10:00:00.000Z' }, 10, 200, 80]);
    A.net.hook = null;

    // Removed in the account while the screen is open.
    removeDevice(raw().find(r => r.name === 'Study PC').id);
    check('a computer that was removed gets no list', await seenBy(twin), NONE);
    await twin.idle();
    check('…and learns at once that it was removed', twin.status().phase, 'removed');

    // Turned off and on again while the server's answer is on its way: that list belongs to a key that is gone.
    const leaving = desktop('Leaving');
    await browserConnect(leaving);
    let letGo = null;
    leaving.net.hook = async (url, o) => {
        if (letGo || !url.includes('/api/sync/computers')) return null;
        const r = await fetch(url, o);
        await new Promise(go => { letGo = go; });
        return r;
    };
    const late = seenBy(leaving);
    while (!letGo) await new Promise(r => setTimeout(r, 5));
    await leaving.driver.disconnect();
    await browserConnect(leaving);
    const second = await seenBy(leaving);
    letGo();
    check('connected again meanwhile: the new connection gets its own list, the old one none', [second.computers?.some(c => c.current && c.name === 'Leaving'), await late], [true, NONE]);
    removeDevice(phone.id);
}

// ============================================================================
console.log('--- disconnect ---');
{
    let release = null;
    D.net.hook = async (url) => {
        if (url.includes('/api/sync/pull') && !release) await new Promise(r => { release = r; });
        return null;
    };
    D.run("UPDATE nodes SET title = 'Waves' WHERE title = 'Physics topic 1'");
    D.driver.syncNow();
    while (!release) await new Promise(r => setTimeout(r, 5));
    const keyBefore = keyOf(D);
    const disconnected = D.driver.disconnect();
    release();
    const st = await disconnected;
    D.net.hook = null;
    check('disconnect during a round ends it', st.phase, 'off');
    check('the key is gone here and on the master', [D.secrets.has(CONNECTION_SECRET), (await post('/api/sync/hello', { device: '00000000-0000-4000-8000-000000000000' }, keyBefore)).status], [false, 401]);
    check('the library stays whole, sync off', [live(D.db, 'projects'), D.one("SELECT COUNT(*) AS n FROM nodes WHERE title = 'Waves'").n, syncIsOn(D.db)], [1, 1, false]);
    check('the master no longer lists it', listDevices().filter(x => x.via === 'sync').map(x => x.name).includes('D'), false);
}

// ============================================================================
console.log('--- who gets in ---');
{
    const key = keyOf(A);
    const other = '00000000-0000-4000-8000-0000000000ff';
    check('a computer\'s key speaks for its own device only', (await post('/api/sync/pull', { device: other, after: 0 }, key)).status, 403);
    const phone = addDevice({ name: 'Phone', via: 'qr' });
    check('a phone\'s token is no computer key', (await post('/api/sync/hello', { device: deviceId(A.db) }, phone.token)).body, { refused: 'not_connected' });
    check('no key at all: not connected', (await post('/api/sync/hello', { device: deviceId(A.db) })).body, { refused: 'not_connected' });
    check('…nor for the summary', (await req('GET', '/api/sync/summary')).status, 401);
    // A deployment's sign-in hook that refuses is final, for a computer's key too.
    globalThis.__auth = () => ({ signedIn: false });
    const refusedKey = await post('/api/sync/pull', { protocol: WIRE_PROTOCOL, device: deviceId(A.db), after: 0 }, key);
    globalThis.__auth = null;
    const undecided = await post('/api/sync/pull', { protocol: WIRE_PROTOCOL, device: deviceId(A.db), after: 0 }, key);
    check('a computer\'s key is refused where the deployment\'s hook refuses, and let in where it leaves it open',
        [refusedKey.status, refusedKey.body?.refused, undecided.status], [401, 'not_connected', 200]);
    check('a claim needs no key, but a code', (await post('/api/sync/connect/claim', { code: 'nope', verifier: 'x', device: other })).body, { refused: 'bad_code' });
    setSecret(CONNECTION_SECRET, JSON.stringify({ url: 'https://elsewhere.example', key: 'k'.repeat(43) }));
    check('a library connected as a computer offers no codes', (await post('/api/sync/connect/offer', { challenge: 'c'.repeat(43), state: 's'.repeat(43), return: 'http://127.0.0.1:1/api/sync-client/return' })).body, { refused: 'is_desktop' });
    deleteSecrets(CONNECTION_SECRET);
    const M = desktop('M');
    enableMaster(M.db);
    check('a library that is a master does not connect to another', await M.driver.beginConnect({ address: MASTER }), { refused: 'is_master' });
}

// ============================================================================
console.log('--- a sign-up that takes a while, a reloaded tab, a busy server ---');
{
    const L = desktop('L');
    const slow = await browserConnect(L, { pressConnect: false });
    // Twenty minutes making an account and opening the mailed link; the code
    // itself is made at the press of Connect and lives ten minutes from there.
    clock += 20 * 60_000;
    const offer = await post('/api/sync/connect/offer', { challenge: slow.p.challenge, state: slow.p.state, name: slow.p.name, return: slow.p.return });
    const back = new URL(offer.body.redirect);
    const ask = { code: back.searchParams.get('code'), state: back.searchParams.get('state') };
    const first = await L.driver.finishConnect(ask);
    await L.idle();
    check('a sign-up that took twenty minutes still connects', [first.ok, L.status().phase], [true, 'idle']);
    check('the tab reloaded after it: the same answer, nothing claimed twice', await L.driver.finishConnect(ask), first);
    check('…the master holds one key for it', listDevices().filter(x => x.via === 'sync' && x.name === 'L').length, 1);
    // A credentials file that cannot be written at Turn off: the press fails,
    // and sync is not left "stopping", which ignored every later press.
    L.faults.write = new Error('the credentials file could not be written');
    const failed = await L.driver.disconnect().then(() => 'done', () => 'refused');
    L.faults.write = null;
    check('a Turn off that cannot clear the key here fails', failed, 'refused');
    L.driver.syncNow();
    await L.idle();
    check('…and sync is not stuck: the next round finds the key gone on the master', L.status().phase, 'removed');
    await L.driver.disconnect();
    check('…and Turn off then goes through', [L.status().phase, L.secrets.has(CONNECTION_SECRET)], ['off', false]);
    // The library itself cannot be written at Turn off (locked, read-only):
    // the same, the press fails and sync is not left "stopping".
    const M = desktop('M');
    await browserConnect(M);
    await M.idle();
    M.db.transaction = () => { throw new Error('the library could not be written'); };
    const refused = await M.driver.disconnect().then(() => 'done', () => 'refused');
    delete M.db.transaction;
    check('a Turn off that cannot write the library fails', refused, 'refused');
    M.driver.syncNow();
    await M.idle();
    check('…and sync is not stuck: the next round finds the key gone on the master', M.status().phase, 'removed');
    await M.driver.disconnect();
    check('…and Turn off then goes through', [M.status().phase, M.secrets.has(CONNECTION_SECRET)], ['off', false]);
    clock -= 20 * 60_000;

    const B2 = desktop('busy');
    const h = await browserConnect(B2, { pressConnect: false });
    B2.net.hook = (url) => (url.endsWith('/api/sync/connect/claim') ? new Response(JSON.stringify({ refused: 'wait' }), { status: 429, headers: { 'retry-after': '30', 'content-type': 'application/json' } }) : null);
    check('a claim the server asks to wait with: busy, try again in a while', (await B2.driver.finishConnect({ code: 'c'.repeat(43), state: h.p.state })).reason, 'busy');
    B2.net.hook = null;
    check('…and nothing was turned on here', [syncIsOn(B2.db), B2.secrets.has(CONNECTION_SECRET), B2.status().phase], [false, false, 'off']);
}

// Turn off while "Keep this computer's library" waits on the site: the request
// under way is cut, not waited out (a minute, the request timeout).
{
    const W = desktop('W');
    course(W.db, 'Chemistry', 1, 1);
    await browserConnect(W);
    check('(a computer with a library of its own is asked)', W.status().phase, 'choose');
    let held = false, release = null;
    W.net.hook = (url, o) => (!url.endsWith('/api/sync/replace') ? null : new Promise((res, rej) => {
        held = true;
        release = () => res(null);
        const cut = () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (o.signal?.aborted) cut(); else o.signal?.addEventListener('abort', cut);
    }));
    W.driver.choose('computer', W.status().choice?.question);
    while (!held) await new Promise(r => setTimeout(r, 5));
    const off = W.driver.disconnect();
    const how = await Promise.race([off.then(() => 'cut'), new Promise(r => setTimeout(() => r('waited'), 2000))]);
    if (how !== 'cut') { release(); await off; }
    W.net.hook = null;
    check('Turn off while the choice is applied: the request under way is cut', how, 'cut');
    check('…sync off, this computer\'s library as it was', [W.status().phase, syncIsOn(W.db), W.one("SELECT COUNT(*) AS n FROM projects WHERE name = 'Chemistry'").n], ['off', false, 1]);
}

// The browser's way back, with the headers a browser sends: the account's site
// is another site (cross-site), a server of one's own on this machine another
// port (same-site). The page must open; nothing else on /api opens that way.
{
    // English, set here: the library kept above took the master's language
    // row with it, and "auto" reads this machine's locale.
    masterDb.prepare("INSERT INTO settings (key, value) VALUES ('ui_language', 'en') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    const nav = (site) => ({ 'sec-fetch-site': site, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-user': '?1' });
    const fromSite = await req('GET', '/api/sync-client/return?code=x&state=y', { browser: nav('cross-site') });
    check('the browser comes back from the account\'s site: the page opens', [fromSite.status, typeof fromSite.body === 'string' && fromSite.body.includes('Nothing to finish')], [400, true]);
    const fromOwn = await req('GET', '/api/sync-client/return?code=x&state=y', { browser: nav('same-site') });
    check('…and from a server of one\'s own on another port', [fromOwn.status, typeof fromOwn.body === 'string' && fromOwn.body.includes('Nothing to finish')], [400, true]);
    const fetched = await req('GET', '/api/sync-client/return?code=x&state=y', { browser: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', origin: 'https://elsewhere.example' } });
    check('…but another site\'s script cannot call it', fetched.status, 403);
    const other = await req('GET', '/api/sync-client/state', { browser: nav('cross-site') });
    check('…nor open any other route of the app that way', other.status, 403);
}

// The browser's page in the person's own language (the app's language setting).
{
    const language = (v) => masterDb.prepare("INSERT INTO settings (key, value) VALUES ('ui_language', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(v);
    language('nl');
    const page = await req('GET', '/api/sync-client/return?code=x&state=y');
    const nl = JSON.parse(readFileSync(new URL('../src/locales/nl.json', import.meta.url), 'utf8'));
    const title = nl['Nothing to finish'];
    check('the return page speaks the app\'s language', [typeof title === 'string' && title !== 'Nothing to finish', page.body.includes(title), /<html lang="nl"/.test(page.body)], [true, true, true]);
    language('en');
    // The page is written before the computer has looked at both libraries:
    // two full ones bring a question in the app, not a sync.
    const connected = returnPage({ ok: true }, 'en');
    check('the connected page promises nothing the app may not do next, and sends them back to it',
        [/syncing now/i.test(connected), /This computer is connected/.test(connected), /Go back to Terramentor/.test(connected)], [false, true, true]);
    const reasons = ['expired', 'cancelled', 'offline', 'busy', 'refused', 'unknown'];
    const pages = Object.fromEntries(reasons.map(r => [r, returnPage({ ok: false, reason: r }, 'en')]));
    pages.ok = connected;
    check('the connected and cancelled pages say this page can be closed', [/You can close this page\./.test(pages.ok), /You can close this page\./.test(pages.cancelled)], [true, true]);
    check('a hand-over that ran out says it took too long, and names no link', [/Connecting took too long/.test(pages.expired), /\blink\b/i.test(pages.expired)], [true, false]);
    check('a busy server reads as every other "cannot be reached"', /cannot be reached right now/.test(pages.busy), true);
    // On a computer the account removed, the switch is still on: neither page may name it.
    check('nothing to finish, or too late: it says to connect again in the app, not to turn on what may be on',
        [/go back to the app and connect again\./.test(pages.unknown), /Go back to Terramentor and connect again\./.test(pages.expired),
            Object.entries(pages).filter(([, p]) => /turn sync on/i.test(p)).map(([r]) => r)], [true, true, []]);
}

// ============================================================================
for (const d of desktops) await d.driver.stop();
server.close();
summary();
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows holds the database open */ }
leave();
