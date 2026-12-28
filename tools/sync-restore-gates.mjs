// tools/sync-restore-gates.mjs — Restore on a version "Kept on this computer":
// what comes back for each reason it was kept, and that nothing is lost by it
// (server/syncRestore.js, server/syncDriver.js `restoreKept`).
//
// Run:  node tools/sync-restore-gates.mjs
//
// Each computer is the real driver on its own library; its master is the real
// one (syncMaster.js), answering in this process, so an entry gets on the list
// as it does in use: by a round that lost.
//
// What must hold:
//   - the kept text becomes a new edit, goes up, and stays;
//   - the text it replaces takes its place on the list, so a Restore can be
//     taken back, and a newer edit is never lost to an older one;
//   - only text comes back: never a schedule, a counter, progress or a place;
//   - a removed topic, card or link is made again where it belongs, when there
//     is somewhere to put it; where there is not, no Restore is offered;
//   - what the server refused is not sent round again;
//   - a second press, a dismissed entry, a reused number and a round running at
//     the same time each end in one clear answer.
//
// No model calls, no network, no app server.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const B = new URL('../server/', import.meta.url).href;
const scratch = mkdtempSync(join(tmpdir(), 'sync-restore-gates-'));
process.env.DB_PATH = join(scratch, 'app.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
process.env.SECRETS_PATH = join(scratch, 'secrets.json');

const S = await import(new URL('./lib/syncSim.mjs', import.meta.url).href);
const { createSyncDriver, CONNECTION_SECRET } = await import(B + 'syncDriver.js');
const { deviceId, enableSync } = await import(B + 'syncChanges.js');
const { enableMaster, masterHello, masterPull, masterPush } = await import(B + 'syncMaster.js');
const { masterFiles } = await import(B + 'syncFiles.js');
const { librarySummary } = await import(B + 'syncLibrary.js');
const { keepVersion, ensureKept } = await import(B + 'syncProtocol.js');

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (ok) pass++; else fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `\n        got  ${JSON.stringify(got)?.slice(0, 1500)}\n        want ${JSON.stringify(want)?.slice(0, 600)}`}`);
};

const DAY = 86_400_000;
const template = S.bootTemplate();
const open = () => { const db = new Database(template); db.pragma('foreign_keys = ON'); return db; };
const iso = (ms = Date.now()) => new Date(ms).toISOString();

function master() {
    const m = { db: open(), hook: null, now: () => Date.now() };
    enableMaster(m.db);
    const stores = { vault: new S.MemoryStore(), media: new S.MemoryStore() };
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const routes = {
        '/api/sync/news': () => ({ mark: null }),
        '/api/sync/account': () => ({ label: null, storage: null }),
        '/api/sync/hello': (b) => masterHello(m.db, b, { now: m.now() }),
        '/api/sync/push': (b) => masterPush(m.db, b, { now: m.now() }),
        '/api/sync/pull': (b) => masterPull(m.db, b, { now: m.now() }),
        '/api/sync/summary': () => ({ ...librarySummary(m.db), master: deviceId(m.db) }),
        '/api/sync/files': (b) => masterFiles(m.db, stores, b, { allow: () => null }),
    };
    m.fetch = async (u, o = {}) => {
        const url = new URL(String(u));
        const hooked = await m.hook?.(url.pathname, o, url);
        if (hooked) return hooked;
        const answer = routes[url.pathname];
        return answer ? json(answer(o.body ? JSON.parse(o.body) : null)) : json({ error: 'no such route here' }, 404);
    };
    m.json = json;
    return m;
}

let serial = 0;
function computer(m, hooks = {}) {
    const db = open();
    const dir = join(scratch, `computer-${++serial}`);
    mkdirSync(dir);
    enableSync(db);
    const secrets = new Map([[CONNECTION_SECRET, JSON.stringify({ url: 'https://master.test', key: 'k'.repeat(43), label: null, name: 'pc', connectedAt: iso() })]]);
    const c = { db };
    c.driver = createSyncDriver({
        db, stores: { vault: new S.MemoryStore(), media: new S.MemoryStore() }, appBase: 'http://127.0.0.1:47001',
        readSecret: (k) => secrets.get(k) ?? '', writeSecret: (k, v) => (v ? secrets.set(k, v) : secrets.delete(k)),
        openBrowser: () => true, fetch: (u, o) => m.fetch(u, o), backupDir: dir, computerName: 'pc', ...hooks,
    });
    c.sync = async () => { c.driver.syncNow(); await c.driver._idle(); };
    c.list = () => c.driver.kept();
    c.one = (reason) => c.list().find(k => k.reason === reason);
    c.press = (k) => c.driver.restoreKept(k.id, k.keptAt);
    return c;
}

const run = (db, sql, ...a) => db.prepare(sql).run(...a);
const get = (db, sql, ...a) => db.prepare(sql).get(...a);
const val = (db, sql, ...a) => db.prepare(sql).pluck().get(...a);
/** A course with one topic, one card and one link, the same on both sides. */
async function pair(hooks) {
    const m = master(), c = computer(m, hooks);
    const pid = run(c.db, "INSERT INTO projects (name, description, created_at, updated_at, status) VALUES ('Biology', 'Cells', ?, ?, 'active')", iso(), iso()).lastInsertRowid;
    const nid = run(c.db, "INSERT INTO nodes (project_id, title, description, notes, position, created_at, updated_at) VALUES (?, 'Respiration', 'How cells get energy', '', 0, ?, ?)", pid, iso(), iso()).lastInsertRowid;
    run(c.db, "INSERT INTO flashcards (node_id, front, back, created_at) VALUES (?, 'What makes ATP?', 'Mitochondria', ?)", nid, iso());
    run(c.db, "INSERT INTO resources (node_id, title, url, type, position) VALUES (?, 'Khan', 'https://example.org/a', 'article', 0)", nid);
    await c.sync();
    if (val(m.db, 'SELECT COUNT(*) FROM flashcards') !== 1) throw new Error('the fixture did not go up');
    return { m, c, pid, nid };
}
const pause = () => new Promise(r => setTimeout(r, 15));
/** The same row edited here first and there after: ours loses and is kept. */
async function lose(m, c, table, here, there) {
    const set = (v) => Object.keys(v).map(k => `${k} = ?`).join(', ');
    run(c.db, `UPDATE ${table} SET ${set(here)}`, ...Object.values(here));
    await pause();
    run(m.db, `UPDATE ${table} SET ${set(there)}`, ...Object.values(there));
    await pause();
    await c.sync();
}
const shown = (k) => k && Object.fromEntries(k.fields.map(f => [f.column, f.text]));

try {
// ============================================================================
console.log('--- changed on another device at the same time ---');
{
    const { m, c } = await pair();
    await lose(m, c, 'nodes', { description: 'my words' }, { description: 'their words' });
    const k = c.one('conflict');
    check('ours lost and is on the list, with Restore', [c.list().length, shown(k)?.description, k?.restore], [1, 'my words', 'ready']);
    check('Restore puts our text back', [c.press(k), val(c.db, 'SELECT description FROM nodes')], [{ ok: true, table: 'nodes', made: false, replaced: true }, 'my words']);
    const r = c.list();
    check('…what it replaced takes its place on the list, by its own reason', r.map(x => [x.reason, shown(x), x.title, x.restore]), [['replaced', { description: 'their words' }, 'Respiration', 'ready']]);
    check('…counted apart: that text did sync', [c.driver.status().kept, c.driver.status().keptReplaced], [1, 1]);
    await c.sync();
    check('…and it goes up as a new edit, and stays', [val(m.db, 'SELECT description FROM nodes'), val(c.db, 'SELECT description FROM nodes'), c.list().length], ['my words', 'my words', 1]);
    check('the other text can be put back the same way', [c.press(c.list()[0]).ok, val(c.db, 'SELECT description FROM nodes'), c.list().map(x => shown(x))], [true, 'their words', [{ description: 'my words' }]]);
}
{
    const { m, c } = await pair();
    await lose(m, c, 'nodes', { description: 'my words' }, { description: 'their words' });
    run(c.db, 'UPDATE nodes SET description = ?', 'not sent yet');
    c.press(c.one('conflict'));
    const count = () => [c.driver.status().kept, c.driver.status().keptReplaced];
    check('what Restore replaced had not gone online: it counts as text that stayed here', [shown(c.one('replaced')), count()], [{ description: 'not sent yet' }, [1, 0]]);
    await c.sync();
    check('…also after the next round, which sends the other text', [val(m.db, 'SELECT description FROM nodes'), count()], ['my words', [1, 0]]);
}
{
    // A line carries its whole group: the fields ours never held stay as they are now.
    const { m, c } = await pair();
    await lose(m, c, 'nodes', { title: 'Cell respiration' }, { notes: 'written elsewhere' });
    const k = c.one('conflict');
    check('a field empty in the kept version does not empty the one written since', [c.press(k).ok, get(c.db, 'SELECT title, notes FROM nodes')],
        [true, { title: 'Cell respiration', notes: 'written elsewhere' }]);
}
{
    const { m, c } = await pair();
    await lose(m, c, 'nodes', { description: 'my words' }, { description: 'their words' });
    const k = c.one('conflict');
    run(c.db, "UPDATE nodes SET description = 'newer still'");
    check('the topic edited since: that text is kept, not lost', [c.press(k).ok, val(c.db, 'SELECT description FROM nodes'), c.list().map(x => shown(x))],
        [true, 'my words', [{ description: 'newer still' }]]);
}
{
    const { m, c } = await pair();
    await lose(m, c, 'nodes', { description: 'my words' }, { description: 'their words' });
    const k = c.one('conflict');
    run(c.db, "UPDATE nodes SET description = 'my words'");
    check('copied back by hand already: nothing to restore, and it says so', [c.one('conflict').restore, c.press(k), c.list().length], ['same', { ok: false, why: 'same' }, 1]);
}
{
    const { m, c } = await pair();
    await lose(m, c, 'flashcards', { front: 'My question', back: 'My answer' }, { front: 'Their question', back: 'Their answer' });
    // Rated here since: a schedule is not text.
    run(c.db, "UPDATE flashcards SET review_count = 4, stability = 12.5, state = 2, last_reviewed = ?, next_review = ?", iso(), iso(Date.now() + DAY));
    check('a card: both sides come back', [c.press(c.one('conflict')).ok, get(c.db, 'SELECT front, back FROM flashcards')], [true, { front: 'My question', back: 'My answer' }]);
    check('…its schedule and its count stand', get(c.db, 'SELECT review_count, stability, state FROM flashcards'), { review_count: 4, stability: 12.5, state: 2 });
}
{
    const { m, c } = await pair();
    await lose(m, c, 'projects', { name: 'Mine', color: '#112233' }, { name: 'Theirs', color: '#445566' });
    check('a course: its name comes back, not its colour', [c.press(c.one('conflict')).ok, get(c.db, 'SELECT name, color FROM projects')], [true, { name: 'Mine', color: '#445566' }]);
}
{
    const { m, c } = await pair();
    await lose(m, c, 'resources', { url: 'https://example.org/mine' }, { url: 'https://example.org/theirs' });
    check('a link: its address comes back', [c.press(c.one('conflict')).ok, val(c.db, 'SELECT url FROM resources')], [true, 'https://example.org/mine']);
    ensureKept(c.db);
    keepVersion(c.db, { table: 'resources', key: val(c.db, 'SELECT uuid FROM resources'), group: 'row', reason: 'conflict', at: iso(), data: { title: 'Bad', url: 'javascript:alert(1)' } });
    const bad = c.list()[0];
    check('…an address the link editor refuses is not put in', [bad.restore, c.press(bad), val(c.db, 'SELECT url FROM resources')], ['by_hand', { ok: false, why: 'by_hand' }, 'https://example.org/mine']);
}
{
    // Nothing a person wrote: a rating that lost, a place in the outline.
    const { m, c } = await pair();
    ensureKept(c.db);
    const card = val(c.db, 'SELECT uuid FROM flashcards');
    keepVersion(c.db, { table: 'flashcards', key: card, group: 'schedule', reason: 'conflict', at: iso(), data: { review_count: 9, stability: 99 } });
    check('a kept schedule is not restored, and Restore is not offered', [c.list()[0].restore, c.list()[0].title, c.press(c.list()[0]).ok, val(c.db, 'SELECT review_count FROM flashcards')],
        ['no_text', 'What makes ATP?', false, 0]);
    keepVersion(c.db, { table: 'flashcards', key: card, group: 'drawing', reason: 'conflict', at: iso(), data: { media: null, covers: JSON.stringify({ ask: 1, hide: 'all', w: 8, h: 6, shapes: [{ n: 1, kind: 'box', at: [0.1, 0.1, 0.2, 0.2], name: 'Aorta' }] }), cover_set: '0d9f3a34-2f43-4d1c-8f0e-6a3f6b7a1c22' } });
    const drawn = c.list().find(k => k.group === 'drawing');
    check('…nor is a kept drawing of a covered picture, which goes by the card it was on', [drawn?.restore, drawn?.title, c.press(drawn).ok], ['no_text', 'What makes ATP?', false]);
}

{
    // One line carries every field of the topic, so an old copy of a field this
    // computer never touched is in the entry too: the list shows what each would replace.
    const { m, c } = await pair();
    await lose(m, c, 'nodes', { title: 'Cell respiration' }, { description: 'their words' });
    const k = c.one('conflict');
    check('each field shows what the course holds in its place', k.fields.map(f => [f.column, f.text, f.now]),
        [['title', 'Cell respiration', 'Respiration'], ['description', 'How cells get energy', 'their words']]);
    run(c.db, "UPDATE nodes SET title = 'Cell respiration'");
    check('…and nothing where both hold the same', c.one('conflict').fields.map(f => f.now ?? null), [null, 'their words']);
}
{
    const { c } = await pair();
    ensureKept(c.db);
    const long = 'word '.repeat(1000).trim();
    const keep = (reason, data) => keepVersion(c.db, { table: 'nodes', key: val(c.db, 'SELECT uuid FROM nodes'), group: 'row', reason, at: iso(), data });
    keep('too_large', { notes: long });
    check('text to copy by hand is all there, not cut', [c.list()[0].restore, c.list()[0].fields[0].text === long], ['by_hand', true]);
    keep('conflict', { notes: long });
    check('…and so is text Restore puts back where the course has none: all that will return is shown', [c.list()[0].restore, c.list()[0].fields[0].text === long], ['ready', true]);
    keep('conflict', { notes: 'a' + String.fromCharCode(0) + 'b' });
    check('text the sync check refuses gets no Restore that always fails', [c.list()[0].restore, c.press(c.list()[0])], ['by_hand', { ok: false, why: 'by_hand' }]);
}

// ============================================================================
console.log('--- removed for good on another device ---');
{
    const { m, c } = await pair();
    run(m.db, 'DELETE FROM flashcards');
    run(c.db, "UPDATE flashcards SET back = 'my words', review_count = 3, stability = 9");
    await c.sync();
    check('the card is gone here too, one entry whatever changed in it, with all its text', [val(c.db, 'SELECT COUNT(*) FROM flashcards'), c.list().map(k => [k.reason, shown(k), k.restore])],
        [0, [['gone', { front: 'What makes ATP?', back: 'my words' }, 'ready']]]);
    const was = get(c.db, 'SELECT row_key FROM sync_kept').row_key;
    check('Restore makes it again under its topic', c.press(c.list()[0]), { ok: true, table: 'flashcards', made: true, replaced: false });
    check('…the same card, its reviews not counted: it starts as a new one', get(c.db, 'SELECT uuid, front, back, review_count, stability, last_reviewed FROM flashcards'),
        { uuid: was, front: 'What makes ATP?', back: 'my words', review_count: 0, stability: null, last_reviewed: null });
    await c.sync();
    check('…and it goes up and stays', [val(m.db, 'SELECT back FROM flashcards'), val(c.db, 'SELECT back FROM flashcards'), c.list()], ['my words', 'my words', []]);
}
{
    const { m, c } = await pair();
    run(m.db, 'DELETE FROM nodes');
    run(c.db, "UPDATE nodes SET notes = 'my notes', status = 'completed', completed_at = ?", iso());
    run(c.db, "UPDATE flashcards SET back = 'my answer'");
    run(c.db, "UPDATE resources SET title = 'My link'");
    await c.sync();
    const by = (t) => c.list().find(k => k.table === t);
    check('a topic removed: it can come back, the card and the link in it not yet', [by('nodes')?.restore, by('flashcards')?.restore, by('resources')?.restore], ['ready', 'topic_first', 'topic_first']);
    check('…pressed anyway, the card says why and stays on the list', [c.press(by('flashcards')), !!by('flashcards')], [{ ok: false, why: 'topic_first' }, true]);
    check('the topic comes back', c.press(by('nodes')).ok, true);
    check('…with its text, not marked done', get(c.db, 'SELECT title, notes, status, completed_at FROM nodes'), { title: 'Respiration', notes: 'my notes', status: 'not_started', completed_at: null });
    check('…and now the card and the link can too', [by('flashcards')?.restore, c.press(by('flashcards')).ok, c.press(by('resources')).ok], ['ready', true, true]);
    await c.sync();
    check('…all three go up', [val(m.db, 'SELECT notes FROM nodes'), val(m.db, 'SELECT back FROM flashcards'), val(m.db, 'SELECT title FROM resources'), c.list()], ['my notes', 'my answer', 'My link', []]);
}
{
    // Put in Recently deleted here, and removed for good there: two lines lose, the second an edit time alone.
    const { m, c } = await pair();
    run(m.db, 'DELETE FROM nodes');
    run(c.db, "UPDATE nodes SET deleted_at = ?, updated_at = ?", iso(), iso(Date.now() + 5));
    await c.sync();
    check('a lost edit time does not take the kept text with it', c.list().filter(k => k.table === 'nodes').map(k => [k.reason, shown(k)?.title]), [['gone', 'Respiration']]);
}
{
    // A section and the topic in it, both removed: from the top of the list the topic comes first.
    const { m, c } = await pair();
    const { id, project_id } = get(c.db, 'SELECT id, project_id FROM nodes');
    run(c.db, "INSERT INTO nodes (project_id, parent_id, title, position, created_at, updated_at) VALUES (?, ?, 'Glycolysis', 0, ?, ?)", project_id, id, iso(), iso());
    await c.sync();
    run(m.db, 'DELETE FROM nodes');
    run(c.db, "UPDATE nodes SET notes = 'mine ' || title");
    run(c.db, "UPDATE flashcards SET back = 'my answer'");
    await c.sync();
    const by = (title) => c.list().find(k => k.title === title);
    check('the topic waits for its section, by name', [by('Glycolysis')?.restore, by('Glycolysis')?.topic, c.press(by('Glycolysis')).why], ['topic_first', 'Respiration', 'topic_first']);
    const card = c.list().find(k => k.table === 'flashcards');
    check('…and a card names the topic it waits for', [card?.restore, card?.topic], ['topic_first', 'Respiration']);
    check('the section first, then the topic is under it again', [c.press(by('Respiration')).ok, c.press(by('Glycolysis')).ok,
        val(c.db, "SELECT p.title FROM nodes n JOIN nodes p ON p.id = n.parent_id WHERE n.title = 'Glycolysis'")], [true, true, 'Respiration']);
}
{
    const { c } = await pair();
    ensureKept(c.db);
    const { uuid } = get(c.db, 'SELECT uuid FROM nodes'), course = val(c.db, 'SELECT uuid FROM projects');
    const key = '11111111-1111-4111-8111-111111111111', other = '22222222-2222-4222-8222-222222222222';
    const keep = (k, title, parent) => keepVersion(c.db, { table: 'nodes', key: k, group: 'row', reason: 'gone', at: iso(), data: { project_id: course, parent_id: parent, title, is_note: 0, role: null } });
    keep(key, 'Made again', uuid);
    run(c.db, 'UPDATE nodes SET deleted_at = ?', iso());
    check('its section is in Recently deleted: that comes back first', c.list()[0].restore, 'deleted');
    run(c.db, 'UPDATE nodes SET deleted_at = NULL, is_note = 1');
    check('its section is a note now: it goes to the top level, never under a note', [c.press(c.list()[0]).ok, val(c.db, "SELECT parent_id FROM nodes WHERE title = 'Made again'")], [true, null]);
    run(c.db, "DELETE FROM nodes WHERE title = 'Made again'");
    keep(key, 'One', other);
    keep(other, 'Two', key);
    check('two that name each other as their section do not wait for ever', c.list().map(k => k.restore).includes('ready'), true);
}
{
    const { m, c } = await pair();
    run(m.db, 'DELETE FROM nodes');
    run(c.db, "UPDATE flashcards SET back = 'my answer'");
    await c.sync();
    check('only a card in it was changed here: the topic is not on the list, and the card has no place', c.list().map(k => [k.table, k.restore]), [['flashcards', 'no_place']]);
}
{
    // The section it stood in went too, the course did not.
    const { m, c, pid, nid } = await pair();
    const top = run(c.db, "INSERT INTO nodes (project_id, title, position, created_at, updated_at) VALUES (?, 'Section', 1, ?, ?)", pid, iso(), iso()).lastInsertRowid;
    run(c.db, 'UPDATE nodes SET parent_id = ? WHERE id = ?', top, nid);
    await c.sync();
    run(m.db, "DELETE FROM nodes WHERE title = 'Section'");
    run(c.db, "UPDATE nodes SET notes = 'my notes' WHERE id = ?", nid);
    await c.sync();
    check('its section removed with it: it comes back at the top level of its course', [c.press(c.list().find(k => k.table === 'nodes')).ok, get(c.db, 'SELECT title, parent_id, notes FROM nodes')],
        [true, { title: 'Respiration', parent_id: null, notes: 'my notes' }]);
}
{
    const { m, c } = await pair();
    run(m.db, 'DELETE FROM projects');
    run(c.db, "UPDATE projects SET description = 'my goal'");
    run(c.db, "UPDATE nodes SET notes = 'my notes'");
    await c.sync();
    check('a course removed: no shell of it is made, and nothing in it has a place', c.list().map(k => [k.table, k.restore]).sort(), [['nodes', 'no_place'], ['projects', 'no_place']]);
    check('…the words are still there to copy', shown(c.list().find(k => k.table === 'nodes'))?.notes, 'my notes');
}

// ============================================================================
console.log('--- an item is told the truth about what it waits for ---');
{
    // A big topic: its entry is older than the 200 newest, and every card waits for it.
    const { c } = await pair();
    ensureKept(c.db);
    const course = val(c.db, 'SELECT uuid FROM projects'), id = (n) => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;
    const keep = (table, key, data) => keepVersion(c.db, { table, key, group: 'row', reason: 'gone', at: iso(), data });
    keep('nodes', id(1), { project_id: course, title: 'Section', is_note: 0 });
    keep('nodes', id(2), { project_id: course, parent_id: id(1), title: 'Big topic', is_note: 0 });
    for (let i = 0; i < 205; i++) keep('flashcards', id(100 + i), { node_id: id(2), front: `Q${i}`, back: 'A' });
    const l = c.list();
    check('the topic 200 cards wait for is listed with them, and the section that one waits for', [l.length, l.filter(k => k.table === 'nodes').map(k => [k.title, k.restore])],
        [202, [['Big topic', 'topic_first'], ['Section', 'ready']]]);
}
{
    // A picture for the question and a sound for the answer: no word on the card, and still a card.
    const { c } = await pair();
    ensureKept(c.db);
    const topic = val(c.db, 'SELECT uuid FROM nodes'), key = '44444444-4444-4444-8444-444444444444';
    const file = (kind, name) => [{ kind, name }], media = (sides) => JSON.stringify(sides);
    keepVersion(c.db, { table: 'flashcards', key, group: 'row', reason: 'gone', at: iso(), data: { node_id: topic, front: '', back: '', media: media({ front: file('image', 'a.png'), back: file('audio', 'b.mp3') }) } });
    keepVersion(c.db, { table: 'flashcards', key: key.replace(/4$/, '5'), group: 'row', reason: 'gone', at: iso(), data: { node_id: topic, front: '', back: '', media: media({ front: file('image', 'a.png') }) } });
    const [half, whole] = [...c.list()].sort((x, y) => (x.restore === 'ready') - (y.restore === 'ready'));
    check('a removed card of a picture and a sound comes back, one with an empty side does not', [whole.restore, half.restore, c.press(whole).ok, val(c.db, 'SELECT COUNT(*) FROM flashcards WHERE uuid = ?', key)], ['ready', 'no_text', true, 1]);
}
{
    // This computer keeps an older text of a card made again elsewhere, edited here, and removed once more.
    const { m, c } = await pair();
    const card = get(c.db, 'SELECT uuid FROM flashcards').uuid, topic = val(c.db, 'SELECT uuid FROM nodes');
    ensureKept(c.db);
    keepVersion(c.db, { table: 'flashcards', key: card, group: 'row', reason: 'gone', at: iso(), data: { node_id: topic, front: 'What makes ATP?', back: 'my first words' } });
    run(m.db, 'DELETE FROM flashcards');
    run(c.db, "UPDATE flashcards SET back = 'my later words', review_count = 3");
    await c.sync();
    check('a row removed a second time does not take the text kept the first time', c.list().map(k => shown(k)?.back), ['my later words', 'my first words']);
}
{
    // Removed there, and reviewed here while the round that kept it is still pulling: kept a second time.
    const { m, c } = await pair();
    run(m.db, 'DELETE FROM flashcards');
    run(c.db, "UPDATE flashcards SET back = 'my words'");
    m.hook = (path) => { if (path === '/api/sync/pull') { m.hook = null; run(c.db, 'UPDATE flashcards SET review_count = review_count + 1, stability = 5, last_reviewed = ?', iso()); } return null; };
    await c.sync();
    await c.sync();
    check('the same words are listed once, whatever else changed in the row between', [val(c.db, 'SELECT COUNT(*) FROM flashcards'), c.list().map(k => shown(k)?.back)], [0, ['my words']]);
}
{
    // Recently deleted lists what the learner deleted, not what the app withdrew.
    const { m, c, pid, nid } = await pair();
    await lose(m, c, 'nodes', { description: 'my words' }, { description: 'their words' });
    const { uuid } = get(c.db, 'SELECT uuid FROM nodes'), course = val(c.db, 'SELECT uuid FROM projects');
    keepVersion(c.db, { table: 'nodes', key: '11111111-1111-4111-8111-111111111111', group: 'row', reason: 'gone', at: iso(), data: { project_id: course, parent_id: uuid, title: 'Made again', is_note: 0 } });
    keepVersion(c.db, { table: 'flashcards', key: '22222222-2222-4222-8222-222222222222', group: 'row', reason: 'gone', at: iso(), data: { node_id: uuid, front: 'Q', back: 'A' } });
    const states = () => Object.fromEntries(c.list().map(k => [k.title, k.restore]));
    run(c.db, "UPDATE nodes SET deleted_at = ?, deleted_by = 'app' WHERE id = ?", iso(), nid);
    check('withdrawn by the app: no item says to look in Recently deleted', states(), { 'Q': 'no_place', 'Made again': 'ready', 'Respiration': 'by_hand' });
    const top = run(c.db, "INSERT INTO nodes (project_id, title, position, created_at, updated_at, deleted_at, deleted_by) VALUES (?, 'Section', 1, ?, ?, ?, 'app')", pid, iso(), iso(), iso()).lastInsertRowid;
    run(c.db, 'UPDATE nodes SET parent_id = ?, deleted_by = ? WHERE id = ?', top, `nodes:${val(c.db, 'SELECT uuid FROM nodes WHERE id = ?', top)}`, nid);
    check('…nor for a topic that went with a withdrawn section', states(), { 'Q': 'no_place', 'Made again': 'ready', 'Respiration': 'by_hand' });
    run(c.db, 'UPDATE nodes SET deleted_by = NULL WHERE id = ?', nid);
    check('…nor for one deleted by hand in a section withdrawn later', states(), { 'Q': 'no_place', 'Made again': 'ready', 'Respiration': 'by_hand' });
    run(c.db, 'UPDATE nodes SET deleted_by = NULL WHERE id = ?', top);
    check('…deleted by hand, both: it does', states(), { 'Q': 'deleted', 'Made again': 'deleted', 'Respiration': 'deleted' });
}
{
    // The topic's own text cannot go back: nothing waits for it.
    const { c } = await pair();
    ensureKept(c.db);
    const course = val(c.db, 'SELECT uuid FROM projects'), bad = '11111111-1111-4111-8111-111111111111';
    const keep = (table, key, data) => keepVersion(c.db, { table, key, group: 'row', reason: 'gone', at: iso(), data });
    keep('nodes', bad, { project_id: course, title: 'Bad' + String.fromCharCode(0) + 'title', is_note: 0 });
    keep('nodes', '22222222-2222-4222-8222-222222222222', { project_id: course, parent_id: bad, title: 'Under it', is_note: 0 });
    keep('flashcards', '33333333-3333-4333-8333-333333333333', { node_id: bad, front: 'Q', back: 'A' });
    check('a topic that cannot come back holds up neither its card nor the topic under it', c.list().map(k => [k.table, k.restore]),
        [['flashcards', 'no_place'], ['nodes', 'ready'], ['nodes', 'by_hand']]);
}
{
    const { c } = await pair();
    ensureKept(c.db);
    const long = 'word '.repeat(1000).trim();
    run(c.db, 'UPDATE nodes SET notes = ?', `${long} theirs`);
    keepVersion(c.db, { table: 'nodes', key: val(c.db, 'SELECT uuid FROM nodes'), group: 'row', reason: 'conflict', at: iso(), data: { notes: `${long} mine` } });
    const [f] = c.list()[0].fields;
    check('two long texts that differ at the end are shown whole, side by side', [f.text.endsWith(' mine'), f.now.endsWith(' theirs')], [true, true]);
}
{
    // What a Restore replaced holds only the fields it changed, not where the row stood.
    const { m, c } = await pair();
    await lose(m, c, 'nodes', { title: 'My title' }, { title: 'Their title' });
    c.press(c.one('conflict'));
    await c.sync();
    run(m.db, 'DELETE FROM nodes');
    await c.sync();
    check('its topic removed later: copy it by hand, and no word that the course is gone', c.list().map(k => [k.reason, k.title, k.restore]), [['replaced', 'Their title', 'by_hand']]);
}

// ============================================================================
console.log('--- in Recently deleted ---');
{
    const { m, c } = await pair();
    await lose(m, c, 'nodes', { description: 'my words' }, { description: 'their words' });
    run(c.db, 'UPDATE nodes SET deleted_at = ?', iso());
    const k = c.one('conflict');
    check('its topic is in Recently deleted: said, not written into it unseen', [k.restore, c.press(k), val(c.db, 'SELECT description FROM nodes')], ['deleted', { ok: false, why: 'deleted' }, 'their words']);
    run(c.db, 'UPDATE nodes SET deleted_at = NULL');
    check('…put back from there, it can be restored', [c.one('conflict').restore, c.press(k).ok], ['ready', true]);
}

// ============================================================================
console.log('--- refused by the server ---');
{
    const { m, c } = await pair();
    m.hook = (path, o) => (path === '/api/sync/push' && o.body.includes('far too long') ? m.json({ refused: 'too_large' }, 413) : null);
    run(c.db, "UPDATE nodes SET notes = 'far too long'");
    await c.sync();
    const k = c.one('too_large');
    check('too large: the text is still in the course, so there is nothing to restore', [k?.restore, val(c.db, 'SELECT notes FROM nodes')], ['same', 'far too long']);
    m.hook = null;
    await pause();
    run(m.db, "UPDATE nodes SET notes = 'shorter, from elsewhere'");
    await c.sync();
    check('…a later version came over it: not sent round again, there to copy', [c.one('too_large').restore, c.press(k)], ['by_hand', { ok: false, why: 'by_hand' }]);
}
{
    const { c, pid } = await pair();
    run(c.db, "INSERT INTO nodes (project_id, title, position, created_at, updated_at) VALUES (?, ?, 5, ?, ?)", pid, 'Bad\u0000title', iso(), iso());
    await c.sync();
    check('a new topic the server does not take: it is still in the course', c.list().map(k => [k.reason, k.restore]), [['bad_value', 'same']]);
}
{
    const pressedAt = Date.now() + 1000;
    const { m, c } = await pair({ now: () => pressedAt });
    // A whole row sent for a compare (a server restored from a backup), dated days ahead.
    ensureKept(c.db);
    keepVersion(c.db, { table: 'nodes', key: val(c.db, 'SELECT uuid FROM nodes'), group: 'new', reason: 'too_far_ahead', at: iso(),
        data: { title: 'Respiration', description: 'my words', updated_at: iso(Date.now() + 3 * DAY) } });
    const k = c.one('too_far_ahead');
    check('saved under a clock days ahead: Restore dates it now', [k?.restore, c.press(k).ok, val(c.db, 'SELECT description FROM nodes'), val(c.db, 'SELECT updated_at FROM nodes')], ['ready', true, 'my words', iso(pressedAt)]);
    await c.sync();
    check('…so it goes up this time', [val(m.db, 'SELECT description FROM nodes'), c.list().map(x => x.reason)], ['my words', ['replaced']]);
}
{
    const { m, c } = await pair();
    await lose(m, c, 'nodes', { description: 'my words' }, { description: 'their words' });
    m.now = () => Date.now() - 2 * DAY;
    await c.sync();
    const k = c.one('conflict');
    check('this computer\'s clock is wrong: Restore waits, or it would be refused again', [c.driver.status().clockWarning, k.restore, c.press(k), c.list().length], [true, 'clock', { ok: false, why: 'clock' }, 1]);
    m.now = () => Date.now();
    await c.sync();
    check('…the clock right again, it can', [c.one('conflict').restore, c.press(k).ok], ['ready', true]);
}

// ============================================================================
console.log('--- two presses, a dismissed entry, a round at the same time ---');
{
    const { m, c } = await pair();
    await lose(m, c, 'nodes', { description: 'my words' }, { description: 'their words' });
    const k = c.one('conflict');
    c.press(k);
    check('a second press changes nothing', [c.press(k), val(c.db, 'SELECT description FROM nodes'), c.list().length], [{ ok: false, why: 'not_listed' }, 'my words', 1]);
    const r = c.list()[0];
    check('a dismissed entry is not restored', [c.driver.forgetKept(r.id, r.keptAt), c.press(r), val(c.db, 'SELECT description FROM nodes')], [true, { ok: false, why: 'not_listed' }, 'my words']);
    // One round keeps all it keeps under one time, so the time alone cannot tell two entries apart.
    keepVersion(c.db, { table: 'nodes', key: val(c.db, 'SELECT uuid FROM nodes'), group: 'row', reason: 'conflict', at: r.keptAt, data: { description: 'another version' } });
    check('an entry kept later in the same round is not the dismissed one', [c.press(r), c.driver.forgetKept(r.id, r.keptAt), c.list().map(x => shown(x))],
        [{ ok: false, why: 'not_listed' }, false, [{ description: 'another version' }]]);
    // The app started again: SQLite hands a freed number out again.
    const left = c.list()[0];
    c.driver.forgetKept(left.id, left.keptAt);
    c.db.prepare("INSERT INTO sync_kept (id, tbl, row_key, grp, reason, kept_at, data) VALUES (?, 'nodes', ?, 'row', 'conflict', ?, ?)")
        .run(k.id, val(c.db, 'SELECT uuid FROM nodes'), iso(Date.now() + 1000), JSON.stringify({ description: 'a third version' }));
    check('a later entry under the first one\'s number is another entry', [c.press(k), c.driver.forgetKept(k.id, k.keptAt), c.list().length],
        [{ ok: false, why: 'not_listed' }, false, 1]);
    check('nonsense for a number is no entry', [c.driver.restoreKept('x', 1), c.driver.restoreKept(null, null)], [{ ok: false, why: 'not_listed' }, { ok: false, why: 'not_listed' }]);
}
{
    const { m, c } = await pair();
    await lose(m, c, 'nodes', { description: 'my words' }, { description: 'their words' });
    const k = c.one('conflict');
    // An edit is on its way up when Restore is pressed.
    run(c.db, "UPDATE nodes SET description = 'on its way'");
    let pressed = null;
    m.hook = (path) => { if (path === '/api/sync/push' && !pressed) pressed = c.press(k); return null; };
    await c.sync();
    m.hook = null;
    check('pressed while a round runs: it is written', [pressed?.ok, val(c.db, 'SELECT description FROM nodes')], [true, 'my words']);
    await c.sync();
    check('…goes up with the next one, and what was on its way is on the list', [val(m.db, 'SELECT description FROM nodes'), val(c.db, 'SELECT description FROM nodes'), c.list().map(x => shown(x))],
        ['my words', 'my words', [{ description: 'on its way' }]]);
}
{
    // The write fails half way: everything is as it was.
    const { m, c } = await pair({ restoreHooks: { written() { throw new Error('disk full'); } } });
    await lose(m, c, 'nodes', { description: 'my words' }, { description: 'their words' });
    const k = c.one('conflict');
    let threw = null;
    try { c.press(k); } catch (e) { threw = e.message; }
    check('a restore that fails leaves the entry and the course as they were', [threw, c.list().map(x => x.reason), val(c.db, 'SELECT description FROM nodes')], ['disk full', ['conflict'], 'their words']);
}
{
    const { m, c } = await pair();
    await lose(m, c, 'nodes', { description: 'my words' }, { description: 'their words' });
    const before = c.driver.status().changes;
    c.press(c.one('conflict'));
    check('the open screens are told to read again', c.driver.status().changes, before + 1);
    const long = 'x'.repeat(5000);
    keepVersion(c.db, { table: 'nodes', key: val(c.db, 'SELECT uuid FROM nodes'), group: 'row', reason: 'conflict', at: iso(), data: { notes: long } });
    const k = c.list()[0];
    check('a long text is shown whole before the press', k.fields[0].text === long, true);
    check('…and comes back whole', [c.press(k).ok, val(c.db, 'SELECT length(notes) FROM nodes')], [true, 5000]);
}

// ============================================================================
console.log('--- in the app: a restored text is an edit like any other ---');
{
    const { default: app } = await import(B + 'database.js');
    const { restoreHooks } = await import(B + 'restoreHooks.js');
    enableSync(app);
    const c = { db: app, driver: createSyncDriver({ db: app, stores: {}, appBase: '', readSecret: () => '', writeSecret() {}, backupDir: scratch, restoreHooks }) };
    const pid = run(app, "INSERT INTO projects (name, description, search_words, search_words_by, created_at, updated_at) VALUES ('Biology', 'Cells', '[\"cells\"]', 'model', ?, ?)", iso(), iso()).lastInsertRowid;
    const nid = run(app, "INSERT INTO nodes (project_id, title, position, created_at, updated_at) VALUES (?, 'Respiration', 0, ?, ?)", pid, iso(), iso()).lastInsertRowid;
    const say = JSON.stringify([{ at: 'gone', text: 'gone', lang: 'en', voices: 1 }]);
    run(app, "INSERT INTO flashcards (node_id, front, back, say, created_at) VALUES (?, 'gone', 'A', ?, ?)", nid, say, iso());
    const uuid = (t) => val(app, `SELECT uuid FROM ${t} /* with deleted */`);
    for (const [kind, t, f] of [['project', 'projects', 'name'], ['node', 'nodes', 'title'], ['card', 'flashcards', 'front']]) {
        run(app, "INSERT INTO course_base (project_id, kind, uuid, field, base_hash, edited) VALUES (?, ?, ?, ?, 'x', 0)", pid, kind, uuid(t), f);
    }
    ensureKept(app);
    const keep = (table, data, reason = 'conflict') => keepVersion(app, { table, key: uuid(table), group: 'row', reason, at: iso(), data });
    keep('projects', { name: 'Mine' }); keep('nodes', { title: 'My title' }); keep('flashcards', { front: 'My question' });
    const said = c.driver.kept().map(k => c.driver.restoreKept(k.id, k.keptAt).ok);
    check('course, topic and card come back', [said, val(app, 'SELECT name FROM live_projects'), val(app, 'SELECT title FROM live_nodes'), val(app, 'SELECT front FROM live_flashcards')], [[true, true, true], 'Mine', 'My title', 'My question']);
    check('…each counts as the learner\'s own edit to a later course update', app.prepare('SELECT edited FROM course_base').pluck().all(), [1, 1, 1]);
    check('…a speech mark for words the card no longer has is dropped', [said[0], val(app, 'SELECT say FROM live_flashcards')], [true, null]);
    check('…and search words made from the old name go', val(app, 'SELECT search_words FROM live_projects'), null);
    // A topic does not come back under one that is studied by now: that one would stop counting.
    const home = get(app, 'SELECT p.uuid AS course, n.uuid AS topic FROM live_nodes n JOIN live_projects p ON p.id = n.project_id');
    run(app, "INSERT INTO mastery_evidence (node_id, evidence_type, score, total, created_at) VALUES (?, 'quiz', 1, 1, ?)", nid, iso());
    keepVersion(app, { table: 'nodes', key: '11111111-1111-4111-8111-111111111111', group: 'row', reason: 'gone', at: iso(), data: { project_id: home.course, parent_id: home.topic, title: 'Made again', is_note: 0 } });
    const k = c.driver.kept()[0];
    check('a topic whose place is a studied topic now goes to the top level', [c.driver.restoreKept(k.id, k.keptAt).ok, get(app, "SELECT parent_id, position FROM live_nodes WHERE title = 'Made again'")], [true, { parent_id: null, position: 1 }]);
    app.close();
}
// ============================================================================
console.log('--- a setting ---');
{
    // What a person wrote about themselves is a setting too, and up to 20,000 characters of it.
    const { m, c } = await pair();
    const set = (db, key, value) => run(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
    set(c.db, 'user_profile', 'A nurse'); set(c.db, 'speech_rate', '1');
    await c.sync();
    const mine = `I am a nurse. ${'x'.repeat(3000)}`;
    set(c.db, 'user_profile', mine); set(c.db, 'speech_rate', '1.25');
    await pause();
    set(m.db, 'user_profile', 'Their line'); set(m.db, 'speech_rate', '1.5');
    await pause();
    await c.sync();
    const of = (key) => c.list().find(k => k.setting === key);
    check('the text about you is whole and there to copy, under the name of its setting',
        [of('user_profile')?.table, of('user_profile')?.restore, of('user_profile')?.fields], ['settings', 'by_hand', [{ column: 'value', text: mine }]]);
    check('…any other setting says which it is, and shows no value', [of('speech_rate')?.restore, of('speech_rate')?.fields], ['no_text', []]);
    check('…and a Restore of either is refused', [c.press(of('user_profile')).why, c.press(of('speech_rate')).why, val(c.db, "SELECT value FROM settings WHERE key = 'user_profile'")], ['by_hand', 'no_text', 'Their line']);
}
} finally {
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* a temp dir */ }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
