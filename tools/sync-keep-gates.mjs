// tools/sync-keep-gates.mjs — sync never loses the only copy of anything: rows
// a master refuses, courses in Recently deleted, a first copy cut short, and
// the backups taken before a library is replaced (server/syncDevice.js,
// server/syncDriver.js, server/syncLibrary.js).
//
// Run:  node tools/sync-keep-gates.mjs
//
// Each desktop here is the real driver; its master is the real one too
// (syncMaster.js), answering in this process, so a round can be cut at any
// request and each check starts from a library of its own. The same paths over
// HTTP are in tools/sync-desktop-gates.mjs.
//
// No model calls, no network, no app server.

import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const B = new URL('../server/', import.meta.url).href;
const scratch = mkdtempSync(join(tmpdir(), 'sync-keep-gates-'));
process.env.DB_PATH = join(scratch, 'app.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
process.env.SECRETS_PATH = join(scratch, 'secrets.json');

const S = await import(new URL('./lib/syncSim.mjs', import.meta.url).href);
const { createSyncDriver, CONNECTION_SECRET } = await import(B + 'syncDriver.js');
const { deviceId, enableSync, liftChangeTriggers, restoreChangeTriggers, syncIsOn } = await import(B + 'syncChanges.js');
const { enableMaster, isMaster, masterHello, masterPull, masterPush, restartMaster } = await import(B + 'syncMaster.js');
const { lsofAnswer, lsofArgs, sameAccount } = await import(B + 'callerAccount.js');
const { masterFiles } = await import(B + 'syncFiles.js');
const { backupName, emptyLibrary, libraryBytes, librarySummary, takeBackup } = await import(B + 'syncLibrary.js');

const { check, leave, summary } = await import('./lib/syncGate.mjs');

const DAY = 86_400_000;
const template = S.bootTemplate();
const open = () => { const db = new Database(template); db.pragma('foreign_keys = ON'); return db; };
let clock = Date.now();
const iso = (ms = clock) => new Date(ms).toISOString();

/** A master in this process, spoken to as the driver speaks: through `fetch`. */
function master() {
    const db = open();
    enableMaster(db);
    const m = { db, now: () => clock, hook: null, asked: [] };
    const stores = { vault: new S.MemoryStore(), media: new S.MemoryStore() };
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    m.fetch = async (u, o = {}) => {
        const path = new URL(String(u)).pathname;
        m.asked.push(path);
        const hooked = await m.hook?.(path, o);
        if (hooked) return hooked;
        const body = o.body ? JSON.parse(o.body) : null;
        if (path === '/api/sync/news') return json({ mark: null });
        if (path === '/api/sync/account') return json({ label: null, storage: null });
        if (path === '/api/sync/hello') return json(masterHello(db, body, { now: m.now() }));
        if (path === '/api/sync/push') return json(masterPush(db, body, { now: m.now() }));
        if (path === '/api/sync/pull') return json(masterPull(db, body, { now: m.now() }));
        if (path === '/api/sync/files') return json(await masterFiles(db, stores, body, { allow: () => null }));
        if (path === '/api/sync/summary') return json({ ...librarySummary(db), master: deviceId(db) });
        if (path === '/api/sync/replace') {
            db.transaction(() => { emptyLibrary(db); restartMaster(db); })();
            return json({ backup: 'x', master: deviceId(db) });
        }
        return json({ error: 'no such route here' }, 404);
    };
    m.refuse = (body) => json(body);
    return m;
}

let serial = 0;
/** A computer already holding a key to master `m`; nothing has been traded yet. */
function computer(m, db = open(), { secrets = new Map(), url = 'https://master.test', label = null } = {}) {
    const dir = join(scratch, `computer-${++serial}`);
    mkdirSync(dir);
    if (!syncIsOn(db)) enableSync(db);
    secrets.set(CONNECTION_SECRET, JSON.stringify({ url, key: 'k'.repeat(43), label, name: 'pc', connectedAt: iso() }));
    const make = () => createSyncDriver({
        db, stores: { vault: new S.MemoryStore(), media: new S.MemoryStore() }, appBase: 'http://127.0.0.1:47001',
        readSecret: (k) => secrets.get(k) ?? '', writeSecret: (k, v) => (v ? secrets.set(k, v) : secrets.delete(k)),
        openBrowser: () => true, fetch: (u, o) => m.fetch(u, o), now: () => clock, backupDir: dir, computerName: 'pc',
    });
    const c = { db, dir, secrets, driver: make() };
    c.restart = () => { c.driver = make(); };
    c.sync = async () => { c.driver.syncNow(); await c.driver._idle(); };
    c.choose = async (keep) => { const r = c.driver.choose(keep, c.driver.status().choice?.question); await c.driver._idle(); return r; };
    c.status = () => c.driver.status();
    c.backups = () => readdirSync(dir).filter(f => f.startsWith('before-sync-')).sort();
    return c;
}

function course(db, name, { at = iso(), topics = 2, cards = 2 } = {}) {
    const run = (sql, ...a) => db.prepare(sql).run(...a);
    const pid = run("INSERT INTO projects (name, created_at, updated_at, status) VALUES (?, ?, ?, 'active')", name, at, at).lastInsertRowid;
    for (let t = 0; t < topics; t++) {
        const nid = run('INSERT INTO nodes (project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', pid, `${name} topic ${t + 1}`, t, iso(), iso()).lastInsertRowid;
        for (let c = 0; c < cards; c++) run('INSERT INTO flashcards (node_id, front, back, created_at) VALUES (?, ?, ?, ?)', nid, `${name} front ${t}.${c}`, 'back', iso());
    }
    return pid;
}
const trash = (db, pid, at = iso()) => {
    db.prepare('UPDATE flashcards SET deleted_at = ? WHERE node_id IN (SELECT id FROM nodes WHERE project_id = ?)').run(at, pid);
    db.prepare('UPDATE nodes SET deleted_at = ? WHERE project_id = ?').run(at, pid);
    db.prepare('UPDATE projects SET deleted_at = ? WHERE id = ?').run(at, pid);
};
const putBack = (db, pid) => {
    db.prepare('UPDATE projects SET deleted_at = NULL WHERE id = ?').run(pid);
    db.prepare('UPDATE nodes SET deleted_at = NULL WHERE project_id = ?').run(pid);
    db.prepare('UPDATE flashcards SET deleted_at = NULL WHERE node_id IN (SELECT id FROM nodes WHERE project_id = ?)').run(pid);
};
const holds = (db) => { const { courses, topics, cards } = librarySummary(db); return [courses, topics, cards]; };
const names = (db) => db.prepare('SELECT name FROM projects ORDER BY name').pluck().all();
const same = (a, b) => {
    const x = S.wireMap(a), y = S.wireMap(b), out = [];
    for (const [k, v] of x) if (y.get(k) !== v) out.push(k);
    for (const k of y.keys()) if (!x.has(k)) out.push(k);
    return out.slice(0, 5);
};
const lost = () => { throw new TypeError('fetch failed'); };

// ============================================================================
console.log('--- a row the account cannot take stays here ---');
{
    // Made while this computer's clock was three days ahead.
    const m = master(), c = computer(m);
    course(c.db, 'Calculus', { at: iso(clock + 3 * DAY) });
    course(c.db, 'Physics');
    await c.sync();
    check('a course dated days ahead: it is here, whole', holds(c.db), [2, 4, 8]);
    check('…the other one went up', names(m.db), ['Physics']);
    check('…and the first waits, with all that is in it', c.status().waiting.lines > 0, true);
    await c.sync();
    check('…still here a round later', holds(c.db), [2, 4, 8]);
    clock += 3 * DAY;
    await c.sync();
    check('its date has come: it goes up by itself, whole', [holds(m.db), c.status().waiting.lines, same(m.db, c.db)], [[2, 4, 8], 0, []]);
    clock -= 3 * DAY;
}
{
    // The master's own clock two days behind: every row here is "ahead" there.
    const m = master(), c = computer(m);
    m.now = () => clock - 2 * DAY;
    course(c.db, 'Calculus');
    await c.sync();
    check('a server whose clock is two days behind takes nothing away here', holds(c.db), [1, 2, 4]);
    m.now = () => clock;
    await c.sync();
    check('…and takes the course once its clock is right', [holds(m.db), same(m.db, c.db)], [[1, 2, 4], []]);
}
{
    // A value no master takes: a NUL in a course's name.
    const m = master(), c = computer(m);
    const pid = course(c.db, 'Biology');
    c.db.prepare('UPDATE projects SET name = ? WHERE id = ?').run('Bio\u0000logy', pid);
    await c.sync();
    check('a course with a character no server takes: here, whole', holds(c.db), [1, 2, 4]);
    const kept = c.driver.kept();
    check('…and listed, once, with why', kept.map(k => [k.table, k.reason]), [['projects', 'bad_value']]);
    await c.sync();
    c.db.prepare("UPDATE projects SET description = 'x' WHERE id = ?").run(pid);
    await c.sync();
    check('…an edit elsewhere in it tries again, and it is still listed once', [holds(c.db), c.driver.kept().length], [[1, 2, 4], 1]);
    c.db.prepare("UPDATE projects SET name = 'Biology' WHERE id = ?").run(pid);
    await c.sync();
    check('the name mended: the course goes up with all that is in it', [holds(m.db), same(m.db, c.db)], [[1, 2, 4], []]);
    check('…and leaves the list', c.driver.kept(), []);
}
{
    // Removed for good elsewhere is another matter: it goes here too, its words kept.
    const m = master(), c = computer(m);
    course(c.db, 'History');
    await c.sync();
    const key = c.db.prepare("SELECT uuid FROM flashcards WHERE front = 'History front 0.0'").pluck().get();
    m.db.prepare('DELETE FROM flashcards WHERE uuid = ?').run(key);
    c.db.prepare("UPDATE flashcards SET back = 'my words' WHERE uuid = ?").run(key);
    await c.sync();
    check('a card removed for good elsewhere goes here too, the edit made to it kept',
        [holds(c.db), c.driver.kept().map(k => [k.reason, k.fields.find(f => f.column === 'back')?.text])], [[1, 2, 3], [['gone', 'my words']]]);
}

// ============================================================================
console.log('--- a course in Recently deleted before connecting ---');
{
    const m = master(), c = computer(m);
    course(m.db, 'From the account');
    const pid = course(c.db, 'Put back later');
    trash(c.db, pid);
    await c.sync();
    check('no library here: the account\'s comes down unasked', [c.status().choice, holds(c.db)], [null, [1, 2, 4]]);
    putBack(c.db, pid);
    await c.sync();
    check('the course put back from Recently deleted is here, whole', holds(c.db), [2, 4, 8]);
    check('…and in the account', [holds(m.db), same(m.db, c.db)], [[2, 4, 8], []]);
}

// ============================================================================
console.log('--- the account\'s library in the place of this one ---');
{
    const m = master(), c = computer(m);
    course(m.db, 'Account course', { topics: 3 });
    course(c.db, 'Mine');
    await c.sync();
    check('both hold one: asked', c.status().phase, 'choose');
    // The line drops after the first page: nothing here has changed.
    m.hook = (path) => (path === '/api/sync/pull' ? lost() : null);
    await c.choose('account');
    check('the connection lost before the copy is here: this computer\'s library is as it was', [names(c.db), c.status().phase], [['Mine'], 'offline']);
    check('…and the screen still knows it is replacing', [c.status().firstCopy?.way, c.status().firstCopy?.replacing], ['down', true]);
    c.restart();
    check('…after a restart too', c.status().firstCopy?.replacing, true);
    // An edit made while the copy waits is in the backup.
    c.db.prepare("UPDATE projects SET description = 'written meanwhile'").run();
    course(c.db, 'Made meanwhile', { topics: 1, cards: 1 });
    m.hook = null;
    await c.sync();
    check('the connection back: it goes on by itself, unasked', [c.status().choice, names(c.db), same(m.db, c.db)], [null, ['Account course'], []]);
    check('…nothing of this computer\'s went up', names(m.db), ['Account course']);
    const [file] = c.backups();
    const copy = file ? new Database(join(c.dir, file), { readonly: true }) : null;
    check('…and the backup holds this computer\'s library with what was written meanwhile',
        copy && [names(copy), copy.prepare("SELECT description FROM projects WHERE name = 'Mine'").pluck().get()], [['Made meanwhile', 'Mine'], 'written meanwhile']);
    copy?.close();
    check('…and the copy is done', c.status().firstCopy, null);
}
{
    // Two builds that cannot trade: found out before the question.
    const m = master(), c = computer(m);
    course(m.db, 'Account course');
    course(c.db, 'Mine');
    m.hook = (path) => (path === '/api/sync/hello' ? m.refuse({ refused: 'update_needed', side: 'sender' }) : null);
    await c.sync();
    check('a server on a newer version: paused, not asked, nothing here touched', [c.status().phase, c.status().paused?.refused, names(c.db)], ['paused', 'update_needed', ['Mine']]);
    m.hook = null;
    await c.sync();
    m.hook = (path) => (path === '/api/sync/hello' ? m.refuse({ refused: 'update_needed', side: 'sender' }) : null);
    await c.choose('account');
    check('…updated between the question and the answer: this library stays', [names(c.db), c.status().phase], [['Mine'], 'paused']);
}
{
    // Another computer replaced the account's library while the copy came.
    const m = master(), c = computer(m);
    course(m.db, 'Account course');
    course(c.db, 'Mine');
    await c.sync();
    m.hook = (path) => (path === '/api/sync/pull' ? lost() : null);
    await c.choose('account');
    m.hook = null;
    m.db.transaction(() => { emptyLibrary(m.db); restartMaster(m.db); })();
    course(m.db, 'Another library');
    await c.sync();
    check('the account\'s library replaced while the copy came: asked again, this one untouched',
        [c.status().phase, c.status().choice?.replaced, names(c.db)], ['choose', true, ['Mine']]);
}
{
    // Connected before, turned off, connected again: both sides hold the same course.
    const m = master(), c = computer(m);
    const pid = course(c.db, 'Shared');
    await c.sync();
    c.db.prepare("INSERT INTO chat_messages (project_id, role, content) VALUES (?, 'user', 'What is a limit?')").run(pid);
    m.db.prepare("UPDATE projects SET name = 'Shared, renamed'").run();
    await c.driver.disconnect();
    const again = computer(m, c.db);
    await again.sync();
    await again.choose('account');
    check('the account\'s version of a course both hold is taken', [names(c.db), same(m.db, c.db)], [['Shared, renamed'], []]);
    check('…and the chats in it, which stay on this computer, are still here', c.db.prepare('SELECT COUNT(*) FROM chat_messages').pluck().get(), 1);
}

// ============================================================================
console.log('--- this computer\'s library goes up, cut short ---');
{
    const m = master(), c = computer(m);
    course(c.db, 'Mine', { topics: 3 });
    m.hook = (path) => (path === '/api/sync/push' ? lost() : null);
    // Three tries of one push, a moment apart: real waits, kept short here.
    const wait = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...a) => wait(fn, Math.min(ms, 5), ...a);
    await c.sync();
    globalThis.setTimeout = wait;
    c.restart();
    check('cut short and restarted: the screen still says it is going up', [c.status().firstCopy?.way, c.status().firstCopy?.up.left > 0], ['up', true]);
    m.hook = null;
    await c.sync();
    check('…and it goes on, with one backup, not one a try', [same(m.db, c.db), c.status().firstCopy, c.backups().length], [[], null, 1]);
}
{
    // Replaced from elsewhere, and that computer's library has not arrived yet.
    const m = master(), c = computer(m);
    course(c.db, 'Mine');
    await c.sync();
    m.db.transaction(() => { emptyLibrary(m.db); restartMaster(m.db); })();
    await c.sync();
    check('the account replaced from elsewhere and still empty: asked, nothing sent',
        [c.status().phase, c.status().choice?.replaced, c.status().choice?.there.courses, names(m.db)], ['choose', true, 0, []]);
}

// ============================================================================
console.log('--- turned off with the question open, then on again ---');
{
    const replaceElsewhere = (m) => m.db.transaction(() => { emptyLibrary(m.db); restartMaster(m.db); })();
    const askedState = (c) => [c.status().phase, c.status().choice?.replaced, c.status().choice?.arriving, c.status().choice?.there.courses];
    /** Off, then on: the credentials file stays, the sync tables do not. */
    const again = async (m, c, opts = {}) => {
        await c.driver.disconnect();
        const next = computer(m, c.db, { secrets: c.secrets, ...opts });
        await next.sync();
        return next;
    };
    {
        const m = master(), c = computer(m);
        course(c.db, 'Mine');
        await c.sync();
        replaceElsewhere(m);
        await c.sync();
        const on = await again(m, c);
        check('replaced from elsewhere and still empty, off and on: asked again, nothing sent', [...askedState(on), names(m.db)], ['choose', true, true, 0, []]);
        const twice = await again(m, on);
        check('…and once more', [...askedState(twice), names(m.db)], ['choose', true, true, 0, []]);
        await twice.choose('computer');
        check('…answered: this library goes up', [twice.status().phase, same(m.db, twice.db)], ['idle', []]);
        emptyLibrary(m.db);
        const after = await again(m, twice);
        check('…and the answer closed the question: the same account, empty, is not asked about', [after.status().phase, names(m.db)], ['idle', ['Mine']]);
    }
    {
        // Turned off before this computer heard of the replacement.
        const m = master(), c = computer(m);
        course(c.db, 'Mine');
        await c.sync();
        await c.driver.disconnect();
        replaceElsewhere(m);
        const on = computer(m, c.db, { secrets: c.secrets });
        await on.sync();
        check('replaced while sync was off, and still empty: asked, nothing sent', [...askedState(on), names(m.db)], ['choose', true, true, 0, []]);
    }
    {
        // Another account at the same address, or another server: no question of theirs.
        for (const [why, opts] of [['another account', { label: 'b@example.org' }], ['another server', { url: 'https://other.test', label: 'a@example.org' }]]) {
            const m = master(), c = computer(m, open(), { label: 'a@example.org' });
            course(c.db, 'Mine');
            await c.sync();
            replaceElsewhere(m);
            await c.sync();
            const on = await again(m, c, opts);
            check(`${why}, new and empty: this library goes up, nothing asked`, [on.status().phase, names(m.db)], ['idle', ['Mine']]);
        }
    }
    {
        // Another account in between does not answer for the first.
        for (const [why, bHolds] of [['a new and empty one', false], ['one with a library', true]]) {
            const A = { label: 'a@example.org' }, B = { label: 'b@example.org' };
            const m = master(), other = master(), c = computer(m, open(), A);
            course(c.db, 'Mine');
            if (bHolds) course(other.db, 'Theirs');
            await c.sync();
            replaceElsewhere(m);
            await c.sync();
            const there = await again(other, c, B);
            const thereAt = there.status().phase;
            const back = await again(m, there, A);
            check(`the question open, another account tried (${why}), then back: still asked, nothing sent`,
                [thereAt, ...askedState(back), names(m.db)], [bHolds ? 'choose' : 'idle', 'choose', true, true, 0, []]);
            check('…and no account name is written down with it', back.secrets.get('sync_asked')?.includes('example.org') ?? 'none', false);
        }
    }
    {
        // A replace that never got there, then another computer's did.
        const m = master(), c = computer(m);
        course(m.db, 'Account course');
        course(c.db, 'Mine');
        await c.sync();
        m.hook = (path) => (path === '/api/sync/replace' ? lost() : null);
        await c.choose('computer');
        m.hook = null;
        replaceElsewhere(m);
        course(m.db, 'Half of another library');
        c.restart();
        await c.sync();
        check('a replace that never arrived, then another computer\'s: said to be replaced, and maybe still arriving', askedState(c), ['choose', true, true, 1]);
    }
    {
        // The same lost answer on a computer that has synced before: it meets
        // the emptied library as a new one at every round until it is answered.
        const m = master(), c = computer(m);
        course(c.db, 'Mine');
        await c.sync();
        replaceElsewhere(m);
        course(m.db, 'From elsewhere');
        await c.sync();
        const first = askedState(c);
        m.hook = (path) => (path === '/api/sync/replace' ? (replaceElsewhere(m), lost()) : null);
        await c.choose('computer');
        m.hook = null;
        await c.sync();
        const second = askedState(c);
        c.restart();
        await c.sync();
        check('this computer\'s own replace, the answer lost, on a computer that synced before, also after a restart: not blamed on another computer',
            [first, second, askedState(c)], [['choose', true, true, 1], ['choose', false, false, 0], ['choose', false, false, 0]]);
    }
    {
        // The answer went through, the note of it did not: the next round clears it.
        const m = master(), c = computer(m);
        course(m.db, 'Account course');
        course(c.db, 'Mine');
        await c.sync();
        const drop = c.secrets.delete.bind(c.secrets);
        c.secrets.delete = (k) => { if (k === 'sync_asked') throw new Error('held open'); return drop(k); };
        await c.choose('computer');
        const left = [c.status().phase, c.secrets.has('sync_asked')];
        c.secrets.delete = drop;
        await c.sync();
        check('an answer whose note could not be cleared: it holds, and the next round clears the note',
            [left, c.status().phase, c.secrets.has('sync_asked')], [['idle', true], 'idle', false]);
        // An ordinary round does not hang on that note being readable.
        course(c.db, 'Made later');
        const get = c.secrets.get.bind(c.secrets);
        c.secrets.get = (k) => { if (k === 'sync_asked') throw new Error('held open'); return get(k); };
        await c.sync();
        c.secrets.get = get;
        check('…and a round goes through while the note cannot be read', [c.status().phase, same(m.db, c.db)], ['idle', []]);
    }
    {
        // The credentials file cannot be read for a moment: no reason to send.
        const m = master(), c = computer(m);
        course(c.db, 'Mine');
        await c.sync();
        replaceElsewhere(m);
        await c.sync();
        c.restart();
        const get = c.secrets.get.bind(c.secrets);
        c.secrets.get = (k) => { if (k === 'sync_asked') throw new Error('held open'); return get(k); };
        await c.sync();
        const during = [c.status().phase, names(m.db)];
        c.secrets.get = get;
        await c.sync();
        check('what was asked cannot be read: nothing sent, and asked again once it can', [during, askedState(c)], [['error', []], ['choose', true, true, 0]]);
    }
    {
        // The account keeps filling between the counts on the screen and the press.
        const m = master(), c = computer(m);
        course(m.db, 'Account course');
        course(c.db, 'Mine');
        await c.sync();
        course(m.db, 'Came since');
        await c.choose('computer');
        check('pressed on counts that moved since: nothing replaced, asked again over the new ones', [askedState(c), names(m.db), names(c.db), c.backups()],
            [['choose', false, true, 2], ['Account course', 'Came since'], ['Mine'], []]);
        await c.choose('computer');
        check('…and that answer stands', [c.status().phase, names(m.db)], ['idle', ['Mine']]);
    }
    {
        // An empty account takes this library's place: no row comes, yet every course goes.
        const m = master(), c = computer(m);
        course(m.db, 'Account course');
        course(c.db, 'Mine');
        await c.sync();
        emptyLibrary(m.db);
        const before = c.status().changes;
        await c.choose('account');
        check('the account emptied since the counts on the screen: this library stays, asked again', [askedState(c), names(c.db)], [['choose', false, false, 0], ['Mine']]);
        await c.choose('account');
        check('an empty library kept from the account: the screens are told to read again', [names(c.db), c.status().changes - before], [[], 1]);
    }
    {
        // Emptied on the site while the question was open: nobody replaced it.
        const m = master(), c = computer(m);
        course(m.db, 'Account course');
        course(c.db, 'Mine');
        await c.sync();
        const first = askedState(c);
        emptyLibrary(m.db);
        c.restart();
        await c.sync();
        check('the account emptied while it asks: asked again, not said to be replaced', [first, askedState(c), names(m.db)],
            [['choose', false, false, 1], ['choose', false, false, 0], []]);
        course(m.db, 'Sent by another');
        c.restart();
        await c.sync();
        check('…and filling when the app opens again: said to be arriving', askedState(c), ['choose', false, true, 1]);
    }
    {
        // This computer's own replace, its answer lost on the way back.
        const m = master(), c = computer(m);
        course(m.db, 'Account course');
        course(c.db, 'Mine');
        await c.sync();
        m.hook = (path) => (path === '/api/sync/replace' ? (replaceElsewhere(m), lost()) : null);
        await c.choose('computer');
        m.hook = null;
        await c.sync();
        check('this computer\'s own replace, the answer lost: asked again, not blamed on another computer', askedState(c), ['choose', false, false, 0]);
        await c.choose('computer');
        check('…and the same answer goes through', [c.status().phase, same(m.db, c.db)], ['idle', []]);
    }
}

// ============================================================================
console.log('--- the backups before a library is replaced ---');
{
    const dir = join(scratch, 'backups');
    mkdirSync(dir);
    const file = (day) => join(dir, backupName(Date.parse(`2026-12-${day}T12:00:00Z`)));
    const list = () => readdirSync(dir).map(f => f.slice('before-sync-2026-12-'.length, 'before-sync-2026-12-'.length + 2)).sort();
    const full = open(), empty = open();
    course(full, 'Everything');
    const backupLibrary = (db, f) => takeBackup(db, f).keep();
    for (const day of ['01', '02', '03', '04']) backupLibrary(full, file(day));
    check('the newest three are kept', list(), ['02', '03', '04']);
    for (const day of ['05', '06', '07']) backupLibrary(empty, file(day));
    check('copies of a library with nothing in it push no full one out', list(), ['02', '03', '04', '05', '06', '07']);
    writeFileSync(join(dir, `${backupName(Date.parse('2026-12-08T12:00:00Z'))}.partial`), 'half');
    backupLibrary(full, file('09'));
    check('a half-written one goes', readdirSync(dir).some(f => f.endsWith('.partial')), false);
}
{
    // The account's server keeps failing at the replace: each press takes a
    // backup, and none of them may push out the older copies.
    const m = master(), c = computer(m);
    course(m.db, 'Account course');
    course(c.db, 'Mine');
    const older = ['01', '02', '03'].map(day => backupName(Date.parse(`2026-11-${day}T12:00:00Z`)));
    for (const f of older) writeFileSync(join(c.dir, f), f);
    await c.sync();
    m.hook = (path) => (path === '/api/sync/replace' ? new Response('{}', { status: 500 }) : null);
    for (let i = 0; i < 4; i++) { clock += 60_000; await c.choose('computer'); await c.sync(); }
    check('a replace that failed four times: the older backups are all still here, and no copy of a library that is', [c.backups(), names(m.db), c.status().backup ?? null], [older, ['Account course'], null]);
    m.hook = null;
    clock += 60_000;
    await c.choose('computer');
    check('…and once it goes through, its backup is there beside every older one', [c.backups().length, c.backups().slice(0, 3), names(m.db)], [4, older, ['Mine']]);
}
{
    // The library here cannot be swapped (a full disk, say): the round fails and is tried again.
    const m = master(), c = computer(m);
    course(m.db, 'Account course');
    course(c.db, 'Mine');
    const older = ['01', '02', '03'].map(day => backupName(Date.parse(`2026-11-${day}T12:00:00Z`)));
    for (const f of older) writeFileSync(join(c.dir, f), f);
    await c.sync();
    c.db.exec("CREATE TRIGGER no_swap BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT, 'no room'); END");
    await c.choose('account');
    for (let i = 0; i < 3; i++) { clock += 60_000; await c.sync(); }
    check('a swap that failed four times: this library whole, the older backups too', [c.status().phase, names(c.db), c.backups()], ['error', ['Mine'], older]);
    c.db.exec('DROP TRIGGER no_swap');
    clock += 60_000;
    await c.sync();
    check('…and once it goes through, one backup', [names(c.db), c.backups().length, c.backups().slice(0, 2)], [['Account course'], 3, older.slice(1)]);

    // That backup put back as the library, its key still there.
    const back = computer(m, new Database(join(c.dir, c.backups()[2])));
    check('the backup says nothing of a copy under way, nor of a server', back.db.prepare("SELECT name FROM sync_meta WHERE name IN ('first_copy', 'master', 'known', 'pulled')").pluck().all(), []);
    await back.sync();
    check('…so put back as the library it is asked about, not replaced again', [back.status().phase, names(back.db)], ['choose', ['Mine']]);
}
{
    // The server's own copy keeps its log: computers find an older library there by it.
    const m = master(), c = computer(m);
    course(m.db, 'Account course');
    await c.sync();
    const file = join(scratch, backupName(clock));
    takeBackup(m.db, file).keep();
    const put = new Database(file);
    check('a server\'s backup is still a server, with its numbers', [isMaster(put), put.prepare('SELECT COUNT(*) FROM sync_log').pluck().get() > 0], [true, true]);
    put.close();
}
{
    const db = open(), empty = libraryBytes(db);
    db.transaction(() => { for (let i = 0; i < 30; i++) course(db, `Course ${i}`, { topics: 10, cards: 10 }); })();
    const pages = db.pragma('page_count', { simple: true });
    emptyLibrary(db);
    check('an emptied library has room again, though its file is as large', [libraryBytes(db) < empty * 1.1, pages * db.pragma('page_size', { simple: true }) > empty * 1.5, db.pragma('page_count', { simple: true }) >= pages], [true, true, true]);
}

// ============================================================================
console.log('--- signed in, and the account could not be asked yet ---');
{
    const m = master(), c = computer(m);
    course(m.db, 'Account course');
    check('before the first answer: the account\'s courses may still come', c.status().awaiting, true);
    m.hook = () => lost();
    await c.sync();
    check('…offline too, with no copy begun', [c.status().phase, c.status().firstCopy, c.status().awaiting], ['offline', null, true]);
    c.restart();
    check('…after a restart too', [c.status().phase, c.status().awaiting], ['idle', true]);
    m.hook = (path) => (path === '/api/sync/pull' ? lost() : null);
    await c.sync();
    check('the copy begun says it itself', [c.status().firstCopy?.way, c.status().awaiting], ['down', false]);
    m.hook = null;
    clock += 60_000;
    await c.sync();
    check('the courses here: nothing more is awaited', [names(c.db), c.status().firstCopy, c.status().awaiting], [['Account course'], null, false]);
    const empty = computer(master());
    await empty.sync();
    check('an empty account, asked: nothing is awaited', [empty.status().phase, empty.status().awaiting], ['idle', false]);
    const own = master(), mine = computer(own);
    course(mine.db, 'Mine');
    own.hook = () => lost();
    await mine.sync();
    check('courses made here: this is no empty library', mine.status().awaiting, false);
    await mine.driver.disconnect();
    check('signed out: nothing is awaited', mine.status().awaiting, false);
}

// ============================================================================
console.log('--- a server put back from an older copy during a first copy down ---');
{
    const m = master(), c = computer(m);
    course(m.db, 'Account course');
    m.db.prepare("INSERT INTO settings (key, value) VALUES ('mastery_threshold', '0.7') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    c.db.prepare("INSERT INTO settings (key, value) VALUES ('mastery_threshold', '0.85') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    c.db.prepare("INSERT INTO settings (key, value) VALUES ('feed_practice', 'false')").run();
    // The first round stops at the rows; by the next the server's log is another one.
    m.hook = (path) => (path === '/api/sync/pull' ? lost() : null);
    await c.sync();
    check('(the first copy down was cut short)', c.status().firstCopy?.way, 'down');
    c.db.prepare("INSERT INTO sync_meta (name, value) VALUES ('known', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value")
        .run(JSON.stringify({ seq: 9_999, change: '00000000-0000-4000-8000-000000000009' }));
    // A start of the app that broke off meanwhile.
    liftChangeTriggers(c.db); liftChangeTriggers(c.db); restoreChangeTriggers(c.db);
    m.hook = null;
    clock += 60_000;
    await c.sync();
    const threshold = (db) => db.prepare("SELECT value FROM settings WHERE key = 'mastery_threshold'").pluck().get();
    check('the account\'s settings are taken, not written over by this computer\'s', [threshold(m.db), threshold(c.db), names(c.db)], ['0.7', '0.7', ['Account course']]);
    clock += 60_000; await c.sync(); clock += 60_000; await c.sync();
    check('…nor given one only this computer had, in the rounds after', [c.status().firstCopy, m.db.prepare("SELECT value FROM settings WHERE key = 'feed_practice'").get()], [null, undefined]);
}

// ============================================================================
console.log('--- whose program came back from the browser ---');
{
    const HEAD = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode';
    // The browser at 127.0.0.1:50000 (C350) to this server at 3001 (0BB9), and the server's own end.
    const row = (local, remote, uid, st = '01') => `   0: ${local} ${remote} ${st} 00000000:00000000 00:00000000 00000000  ${uid}        0 1 1 0`;
    const linux = (tcp, tcp6 = HEAD, { uid = 1000, kernel = '6.8.0-49-generic' } = {}) => sameAccount({ remoteAddress: '::ffff:127.0.0.1', remotePort: 50000, localPort: 3001 },
        { platform: 'linux', uid, readProc: async (f) => (f.endsWith('osrelease') ? kernel : f.endsWith('6') ? tcp6 : tcp) });
    const server = row('0100007F:0BB9', '0100007F:C350', 1000);
    check('Linux: this account\'s browser', await linux([HEAD, server, row('0100007F:C350', '0100007F:0BB9', 1000)].join('\n')), true);
    check('…another account\'s program', await linux([HEAD, server, row('0100007F:C350', '0100007F:0BB9', 1001)].join('\n')), false);
    check('…one that opened an IPv6 socket', await linux(HEAD, [HEAD, row('0000000000000000FFFF00000100007F:C350', '0000000000000000FFFF00000100007F:0BB9', 1001)].join('\n')), false);
    check('…no /proc to ask', await linux(null, null), true);
    // A closed socket is listed under uid 0 whoever had it: FIN_WAIT2 and TIME_WAIT.
    const browser = (uid, st) => [HEAD, server, row('0100007F:C350', '0100007F:0BB9', uid, st)].join('\n');
    check('…a server run as root: a program that asked and hung up is nobody\'s',
        [await linux(browser(0, '05'), HEAD, { uid: 0 }), await linux(browser(0, '06'), HEAD, { uid: 0 }), await linux(browser(0, '01'), HEAD, { uid: 0 })], [false, false, true]);
    const wsl = { kernel: '5.15.167.4-microsoft-standard-WSL2' };
    check('…inside WSL: the browser on Windows comes through root\'s relay', await linux(browser(0, '01'), HEAD, wsl), true);
    check('…not one that hung up, nor another account there', [await linux(browser(0, '06'), HEAD, wsl), await linux(browser(1001, '01'), HEAD, wsl)], [false, false]);
    check('…and on any other kernel root is another account', await linux(browser(0, '01')), false);
    const mac = (list) => sameAccount({ remoteAddress: '127.0.0.1', remotePort: 50000, localPort: 3001 }, { platform: 'darwin', lsof: async () => list });
    const mine = 'p10\nf20\nn127.0.0.1:3001->127.0.0.1:50000\n';
    check('macOS: this account\'s browser', await mac(`${mine}p11\nf30\nn127.0.0.1:50000->127.0.0.1:3001\n`), true);
    check('…another account\'s: only this server\'s end is listed', await mac(mine), false);
    let askedFor = null;
    await sameAccount({ remoteAddress: '127.0.0.1', remotePort: 50000, localPort: 3001 }, { platform: 'darwin', uid: 0, lsof: async (...a) => { askedFor = lsofArgs(...a); return ''; } });
    check('…a server run as root asks for its own account\'s sockets, not everyone\'s', askedFor, ['-nP', '-a', '-u', '0', '-iTCP:50000', '-Fn']);
    check('…lsof: nothing found is an answer, not installed is none, stopped by the time limit lets nobody in',
        [lsofAnswer({ code: 1 }, ''), lsofAnswer({ code: 'ENOENT' }, ''), lsofAnswer({ code: null, killed: true }, ''), lsofAnswer(null, mine)], ['', null, '', mine]);
    check('Windows does not show a command line to other accounts', await sameAccount({}, { platform: 'win32' }), true);
}

check('no master here was a computer', isMaster(open()), false);
summary();
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows holds a database open */ }
leave();
