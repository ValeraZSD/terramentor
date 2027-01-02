// tools/sync-master-gates.mjs — a master copy numbers and judges what desktops
// send, desktops take what it answers, and copies that edited apart end the
// same.
//
// Run:  node tools/sync-master-gates.mjs
//       node tools/sync-master-gates.mjs --library <terramentor.db>
//         also sends a copy of that library (opened read-only, copied with
//         VACUUM INTO) through an empty master and pulls it into an empty
//         desktop, and prints the time and memory each way.
//
// Asserted:
//   * the round: a row made on one desktop reaches another; a push sent twice
//     gets no second number; pull pages follow `through` and `more` and carry
//     gravestones; the master's own edits are numbered in its own name;
//   * the rules: the later edit wins by its time, a tie keeps the master's,
//     an edit dated past the master's clock counts as made now; the losing
//     version is kept on the side that gave it up; a move and a rename of one
//     topic both stand; a move that closes a loop is refused and reverted; a
//     delete to the bin and an edit both stand, the row stays deleted; a delete
//     for good beats an edit, which is kept; a card added under a topic another
//     copy deleted is stored deleted and comes back with the topic's Restore;
//     settings travel per key; study time per device, two stretches in one
//     clock hour adding up when a copy came back from a backup between them;
//     a topic moved out of a section keeps its cards, answers and time when
//     the section is removed for good;
//   * faults: a master that falls over before it commits leaves nothing, and
//     the line is sent again; a master restored from a backup is noticed, and
//     the desktops send their libraries again;
//   * cards: two copies' ratings apart keep the later schedule and add their
//     counters; undos, late or not; a rating sent again counts once, also
//     from a copy whose clock runs ahead;
//   * topic estimates: an answer is folded once by the master, from any copy,
//     however often its line went; a copy shows its own while its answers are
//     held, then the master's; head starts travel per kind, a withdrawal
//     against the later placement by time, none onto a topic measured
//     elsewhere; claims; an answer taken out replays the topic; an estimate
//     moved by itself asks for the master's; a copy's score, counters or
//     strange columns are refused;
//   * a setting the deployment's extension refuses is neither written nor
//     removed by a computer, never goes down, and stays as it is on each;
//   * hostile requests are refused with a reason;
//   * the master's copy of softDelete.js TAKES is the same; turning sync off
//     drops every table the round added;
//   * a short seeded run of the simulator (tools/lib/syncSim.mjs; the long one
//     is tools/sync-sim.mjs, nightly).
//
// No model calls, no network. Libraries made by the app's own start in a child
// process, copied in memory.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import Database from 'better-sqlite3';

const SELF = fileURLToPath(import.meta.url);
const B = new URL('../server/', import.meta.url).href;
const S = await import(new URL('./lib/syncSim.mjs', import.meta.url).href);
const { masterHello, masterPull, masterPush, TAKES } = await import(B + 'syncMaster.js');
const { replaceRound, syncRound, queueWholeLibrary, roundState } = await import(B + 'syncDevice.js');
const { emptyLibrary, forgetMaster } = await import(B + 'syncLibrary.js');
const { loadExtension } = await import(B + 'extension.js');
const { enableSync, disableSync, liftChangeTriggers, restoreChangeTriggers } = await import(B + 'syncChanges.js');
const { DECLARATION_DIGESTS, WIRE_PROTOCOL, cachedCount, wireContext, writeRow } = await import(B + 'syncWire.js');
const { HELD_REASONS, MAX_PUSH_BYTES } = await import(B + 'syncProtocol.js');

const { check, finish, leave, summary, sizeRunOn } = await import('./lib/syncGate.mjs');

// ---- the size run, in its own process -------------------------------------------------
if (process.argv[2] === '--size-run') {
    await sizeRun(process.argv[3], process.argv[4]);
    leave();
}

const template = S.bootTemplate();
const MIN = 60_000;

/** A master and desktops from one empty library; `sync(d)` runs one round now. */
function world({ desktops = 2, offsets = [] } = {}) {
    const sim = { rng: S.rngOf(7), now: S.EPOCH, step: 0, created: new Map(), goneEver: new Set(), exempt: new Set(), log: [], did: '' };
    const master = new S.Copy(sim, 'master', template, { master: true });
    const ds = Array.from({ length: desktops }, (_, i) => new S.Copy(sim, `desktop${i + 1}`, template, { offset: offsets[i] ?? 0 }));
    const pushes = [];
    let fall = false;
    const net = {
        hello: (req) => masterHello(master.db, req, { now: sim.now }),
        push: (req) => {
            pushes.push(req);
            return masterPush(master.db, req, { now: sim.now, fault: fall ? () => { throw new S.Fault('fell over'); } : null });
        },
        pull: (req) => masterPull(master.db, req, { now: sim.now }),
    };
    const w = {
        sim, master, ds, pushes, net,
        sync: (d, opts = {}) => syncRound(d.db, net, { now: d.time(), pageRows: 5, ...opts }),
        later: (ms = MIN) => { sim.now += ms; },
        fallOver: (on) => { fall = on; },
        /** Every desktop syncs until nothing moves. */
        settle: async () => {
            for (let i = 0; i < 6; i++) {
                w.later(10_000);
                let busy = false;
                for (const d of ds) { const r = await w.sync(d); if (r.sent || r.applied || r.waiting) busy = true; }
                if (!busy) return true;
            }
            return false;
        },
        same: () => {
            const want = S.wireMap(master.db);
            return ds.map(d => {
                const got = S.wireMap(d.db);
                return [...want].filter(([k, v]) => got.get(k) !== v).length + [...got.keys()].filter(k => !want.has(k)).length;
            });
        },
        close: () => { for (const c of [master, ...ds]) c.db.close(); },
    };
    return w;
}

const uuidOf = (c, table, where, ...args) => c.one(`SELECT uuid FROM ${table} WHERE ${where}`, ...args)?.uuid;
const idOf = (c, table, uuid) => c.one(`SELECT id FROM ${table} WHERE uuid = ?`, uuid)?.id;
const kept = (c) => c.all('SELECT tbl, grp, reason, detail, data FROM sync_kept ORDER BY id').map(r => ({ ...r, data: JSON.parse(r.data ?? 'null') }));
const logCount = (w) => w.master.one('SELECT COUNT(*) AS n FROM sync_log').n;

/** A course with two topics and a card, made on `c`. Returns their uuids. */
function course(c, name = 'Course') {
    const at = c.iso();
    return c.stamp(() => {
        const P = c.sim.rng.uuid(), X = c.sim.rng.uuid(), Y = c.sim.rng.uuid(), C = c.sim.rng.uuid();
        c.run("INSERT INTO projects (uuid, name, created_at, updated_at, status) VALUES (?, ?, ?, ?, 'active')", P, name, at, at);
        const pid = idOf(c, 'projects', P);
        c.run('INSERT INTO nodes (uuid, project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)', X, pid, 'Topic X', at, at);
        c.run('INSERT INTO nodes (uuid, project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)', Y, pid, 'Topic Y', at, at);
        c.run('INSERT INTO flashcards (uuid, node_id, front, back, created_at) VALUES (?, ?, ?, ?, ?)', C, idOf(c, 'nodes', X), 'Front', 'Back', at);
        return { P, X, Y, C };
    });
}
const rename = (c, uuid, title) => c.stamp(() => c.run('UPDATE nodes SET title = ?, updated_at = ? WHERE uuid = ?', title, c.iso(), uuid));
const move = (c, uuid, under) => c.stamp(() => c.run('UPDATE nodes SET parent_id = ?, updated_at = ? WHERE uuid = ?', under ? idOf(c, 'nodes', under) : null, c.iso(), uuid));
const titleOn = (c, uuid) => c.one('SELECT title FROM nodes WHERE uuid = ?', uuid)?.title;
/** The tables marked for a compare. Those of chats and reports wait until they travel. */
const marks = (c) => c.all("SELECT substr(name, 9) AS t FROM sync_meta WHERE name LIKE 'compare:%' ORDER BY name").map(m => m.t);
const LATER_MARKS = ['assistant_edits', 'chat_attachments', 'chat_conversations', 'chat_messages', 'chat_photos', 'item_reports'];
/** `edit` made on `c` while its change triggers were off; the start after it marks every table for a compare. */
const unrecorded = (c, edit = () => {}) => { liftChangeTriggers(c.db); edit(); liftChangeTriggers(c.db); restoreChangeTriggers(c.db); };

// ============================================================================
console.log('--- the round ---');
{
    // Written while the change triggers were off (an older program, a start that broke off): the next start marks
    // each table, and the marks bring those edits up without undoing what another computer recorded.
    const w = world();
    const [d1, d2] = w.ds;
    const { X, C } = course(d1);
    await w.settle(); w.later();
    liftChangeTriggers(d1.db);
    rename(d1, X, 'Unrecorded'); d1.run('UPDATE flashcards SET review_count = 2 WHERE uuid = ?', C);
    const alone = course(d1, 'Unrecorded course').X;
    w.later(); d2.stamp(() => d2.run("UPDATE flashcards SET front = 'From the other one' WHERE uuid = ?", C)); await w.sync(d2);
    liftChangeTriggers(d1.db); restoreChangeTriggers(d1.db);
    const before = logCount(w);
    check('edits no line was written for go up all the same', [await w.settle(), titleOn(d2, X), titleOn(d2, alone), d2.one('SELECT review_count FROM flashcards WHERE uuid = ?', C).review_count],
        [true, 'Unrecorded', 'Topic X', 2]);
    check('...an edit the other computer recorded stands, and what was here is kept', [d1.one('SELECT front FROM flashcards WHERE uuid = ?', C).front, w.same(), kept(d1).map(k => k.data.front), kept(d2)], ['From the other one', [0, 0], ['Front'], []]);
    // The topic, the card, and the five rows of the course.
    check('...only the rows that differ get a new number, and only what does not travel yet stays marked', [logCount(w) - before, marks(d1)], [7, LATER_MARKS]);
    // The same edit once more, after the other computer took it back.
    w.later(); d2.stamp(() => d2.run('UPDATE flashcards SET review_count = 0 WHERE uuid = ?', C)); await w.settle();
    unrecorded(d1, () => d1.run('UPDATE flashcards SET review_count = 2 WHERE uuid = ?', C));
    check('...and a second compare is no resend of the first', [await w.settle(), d2.one('SELECT review_count FROM flashcards WHERE uuid = ?', C).review_count, w.same()], [true, 2, [0, 0]]);
    // Removed for good with a line written, then put back with none: the removal is what was recorded.
    w.later(); d1.stamp(() => { S.softDeleteRow(d1, 'flashcards', idOf(d1, 'flashcards', C)); S.purgeRow(d1, 'flashcards', idOf(d1, 'flashcards', C)); });
    unrecorded(d1, () => d1.run('INSERT INTO flashcards (uuid, node_id, front, back) VALUES (?, ?, ?, ?)', C, idOf(d1, 'nodes', X), 'Old', 'Old'));
    w.pushes.length = 0; await w.settle();
    check('...a removal waiting to go up is sent alone, no old row with it',
        [w.pushes.flatMap(p => p.lines).filter(l => l.k === C).map(l => l.g), w.same(), d1.one('SELECT COUNT(*) AS n FROM flashcards WHERE uuid = ?', C).n], [['gone'], [0, 0], 0]);
    for (const [how, forget] of [['the whole library queued', () => queueWholeLibrary(d1.db)], ['the master forgotten', () => forgetMaster(d1.db)]]) {
        unrecorded(d1); forget();
        check(`...${how}: nothing that travels stays marked, what waits to travel does`, marks(d1), LATER_MARKS);
    }
    w.close();
}
{
    // The same on the master: no computer hears of an edit it has no number for.
    const w = world();
    const [d1, d2] = w.ds;
    const { X, Y, C } = course(d1);
    await w.settle(); w.later();
    d2.stamp(() => d2.run("UPDATE flashcards SET front = 'An old edit' WHERE uuid = ?", C)); w.later();
    unrecorded(w.master, () => { rename(w.master, X, 'Unrecorded there'); w.master.run('DELETE FROM flashcards WHERE uuid = ?', C); });
    const added = course(w.master, 'Made there').X;
    w.later(); rename(d1, Y, 'Recorded here');
    check('edits the master wrote no line for reach every computer', [await w.settle(), titleOn(d1, X), titleOn(d2, X), titleOn(d2, added), titleOn(w.master, Y), w.same()],
        [true, 'Unrecorded there', 'Unrecorded there', 'Topic X', 'Recorded here', [0, 0]]);
    check('...a row removed there stays removed, whatever older edit of it comes', [w.master, d1, d2].map(c => c.one('SELECT COUNT(*) AS n FROM flashcards WHERE uuid = ?', C).n), [0, 0, 0]);
    const numbered = logCount(w); w.later(); await w.settle();
    check('...once', [logCount(w) - numbered, marks(w.master)], [0, LATER_MARKS]);
    // A rating undone on a computer meanwhile: the new number is no rating that came after it.
    const card = idOf(d1, 'flashcards', course(d1, 'Cards').C);
    const rate = (...v) => { d1.stamp(() => d1.run('UPDATE flashcards SET last_reviewed = ?, review_count = ?, stability = ? WHERE id = ?', ...v, card)); w.later(); };
    const first = d1.iso();
    rate(first, 1, 2); await w.settle(); w.later(); rate(d1.iso(), 2, 5); await w.settle(); w.later();
    rate(first, 1, 2); unrecorded(w.master);
    check('...and a rating undone on a computer stays undone', [await w.settle(), d1.one('SELECT review_count, stability FROM flashcards WHERE id = ?', card), w.same()], [true, { review_count: 1, stability: 2 }, [0, 0]]);
    w.close();
}
{
    // A large library goes up a request at a time: the heap never holds all its rows at once.
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc');
    const heap = () => { gc(); return process.memoryUsage().heapUsed / 1_048_576; };
    const w = world({ desktops: 1 });
    const [d1] = w.ds;
    const { X } = course(d1);
    d1.stamp(() => { for (let i = 0; i < 40; i++) d1.run('INSERT INTO lessons (node_id, part_index, content, created_at) VALUES (?, ?, ?, ?)', idOf(d1, 'nodes', X), i, `${i} `.repeat(350_000), d1.iso()); });
    const before = heap(), push = w.net.push, outbox = () => d1.one('SELECT COUNT(*) AS n FROM temp.sync_outbox').n;
    let most = 0, cut = true;
    w.net.push = (req) => { most = Math.max(most, heap() - before); if (cut) throw new S.Fault('cut'); const a = push(req); w.pushes.length = 0; return a; };
    const stopped = await w.sync(d1).catch(e => e instanceof S.Fault);
    check('a round cut short leaves no copy of the rows it was sending', [stopped, outbox()], [true, 0]);
    cut = false;
    const sent = await w.sync(d1);
    check('40 MB of lessons go up with less than 15 MB of them in memory at a time', [sent.sent, sent.refused, most < 15 || most, w.same(), outbox()], [45, 0, true, [0], 0]);
    w.close();
}
{
    const w = world();
    const [d1, d2] = w.ds;
    const { X, C } = course(d1);
    const r1 = await w.sync(d1);
    check('a desktop\'s new course: every line accepted', [r1.sent, r1.accepted, r1.merged, r1.refused], [5, 5, 0, 0]);
    const r2 = await w.sync(d2);
    // Every row the master holds: the course, and the settings the app's start wrote.
    const rowsThere = w.master.one('SELECT COUNT(*) AS n FROM sync_heads').n;
    check('...and the other desktop pulls it', [r2.pulled, r2.applied, titleOn(d2, X)], [rowsThere, rowsThere, 'Topic X']);
    check('...every copy reads the same', w.same(), [0, 0]);
    check('...each row numbered in the sender\'s name', w.master.all('SELECT DISTINCT device FROM sync_log WHERE row_key = ?', C).map(r => r.device), [d1.device]);

    const before = logCount(w);
    const again = masterPush(w.master.db, w.pushes[0], { now: w.sim.now });
    check('a push sent twice: every line accepted, no new number', [again.answers.every(a => a.s === 'accepted'), logCount(w)], [true, before]);

    w.later();
    w.master.stamp(() => w.master.run("UPDATE nodes SET title = 'Site title' WHERE uuid = ?", X));
    await w.sync(d1);
    check('the master\'s own edit is numbered in its own name', w.master.one('SELECT device FROM sync_log ORDER BY seq DESC LIMIT 1').device,
        w.master.one("SELECT value FROM sync_meta WHERE name = 'device'").value);
    check('...and reaches the desktop', titleOn(d1, X), 'Site title');

    // Pages: 5 rows a page, through and more.
    w.later();
    w.master.stamp(() => { for (let i = 0; i < 12; i++) w.master.run('INSERT INTO resources (uuid, node_id, title, url) VALUES (?, ?, ?, ?)', w.sim.rng.uuid(), idOf(w.master, 'nodes', X), `Link ${i}`, 'https://example.org/'); });
    const req = { protocol: WIRE_PROTOCOL, device: d2.device };
    masterHello(w.master.db, { ...req, digest: DECLARATION_DIGESTS[WIRE_PROTOCOL], clock: w.sim.now }, { now: w.sim.now });
    const pages = [];
    for (let after = 0, more = true; more;) {
        const p = masterPull(w.master.db, { ...req, after, limit: 5 }, { now: w.sim.now });
        pages.push(p.rows.length);
        check(`page after ${after}: every number past it, in order`, p.rows.every((r, i) => r.s > after && (i === 0 || r.s > p.rows[i - 1].s)), true);
        if (p.more && !(p.through > after)) { check(`page after ${after}: more pages move \`through\` on`, p.through, `> ${after}`); break; }
        after = p.through; more = p.more;
    }
    const heads = w.master.one('SELECT COUNT(*) AS n FROM sync_heads').n;
    check('pages of five until `more` is false, every row once', [pages.slice(0, -1).every(n => n === 5), pages.reduce((a, b) => a + b, 0)], [true, heads]);
    const r3 = await w.sync(d2);
    check('a desktop pulls the pages it has not seen', [r3.pulled, d2.one('SELECT COUNT(*) AS n FROM resources').n], [13, 12]);

    w.later();
    w.master.stamp(() => { S.softDeleteRow(w.master, 'flashcards', idOf(w.master, 'flashcards', C)); S.purgeRow(w.master, 'flashcards', idOf(w.master, 'flashcards', C)); });
    const after = Number(d1.one("SELECT value FROM sync_meta WHERE name = 'pulled'").value);
    const p = masterPull(w.master.db, { ...req, after }, { now: w.sim.now });
    check('a row removed for good is pulled as a gravestone', p.rows.filter(r => r.k === C).map(r => r.gone), [true]);
    await w.sync(d1); await w.sync(d2);
    check('...and leaves every copy', [d1.one('SELECT COUNT(*) AS n FROM flashcards').n, d2.one('SELECT COUNT(*) AS n FROM flashcards').n], [0, 0]);
    check('...nothing left to send or apply', [roundState(d1.db).lines, roundState(d1.db).inbox, roundState(d2.db).lines, roundState(d2.db).inbox], [0, 0, 0, 0]);
    w.close();
}
{
    // A map keyed by topics, from a copy whose row numbers run in another
    // order: topic A is made first and put under B, so the copies that receive
    // them, parents first, number B before A.
    const w = world();
    const [d1, d2] = w.ds;
    const { P, X: A, Y: Bt } = course(d1);
    await w.settle();
    w.later();
    move(d1, A, Bt);
    d1.stamp(() => d1.run("UPDATE projects SET baseline_schedule = ? WHERE uuid = ?",
        JSON.stringify({ generated_at: d1.iso(), nodes: { [idOf(d1, 'nodes', A)]: { weight: 1 }, [idOf(d1, 'nodes', Bt)]: { weight: 2 } } }), P));
    await w.settle();
    const fresh = new S.Copy(w.sim, 'desktop3', template);
    w.ds.push(fresh);
    await w.sync(fresh);
    const order = (c) => [A, Bt].map(u => idOf(c, 'nodes', u));
    check('the copies number the two topics in other orders', [order(d1)[0] < order(d1)[1], order(fresh)[0] < order(fresh)[1]], [true, false]);
    check('...a map keyed by them reads the same from every copy', w.same(), [0, 0, 0]);
    w.close();
}

// ============================================================================
console.log('--- two copies change the same thing ---');
{
    const w = world({ desktops: 2, offsets: [0, 0] });
    const [d1, d2] = w.ds;
    const { X, Y } = course(d1);
    await w.settle();

    w.later(); rename(d1, X, 'Earlier');
    w.later(); rename(d2, X, 'Later');
    w.later();
    const a = await w.sync(d2);
    const b = await w.sync(d1);
    check('the later edit wins, whichever syncs first', [a.accepted > 0, b.merged > 0, titleOn(w.master, X), titleOn(d1, X)], [true, true, 'Later', 'Later']);
    check('...the desktop whose edit lost keeps it', kept(d1).filter(k => k.grp === 'row').map(k => [k.reason, k.data.title]), [['conflict', 'Earlier']]);

    w.later(); rename(d1, Y, 'Desk first');
    w.later(); w.master.stamp(() => w.master.run("UPDATE nodes SET title = 'Site later' WHERE uuid = ?", Y));
    w.later(); rename(d2, Y, 'Desk latest');
    w.later();
    await w.sync(d2);
    check('the master\'s version that loses is kept on the master', kept(w.master).filter(k => k.grp === 'row').map(k => k.data.title), ['Site later']);
    await w.settle();
    check('...and every copy ends with the latest', [titleOn(w.master, Y), titleOn(d1, Y), titleOn(d2, Y)], ['Desk latest', 'Desk latest', 'Desk latest']);

    // A tie keeps what the master holds.
    w.later();
    const head = w.master.one("SELECT seq, at FROM sync_log WHERE row_key = ? AND grp = 'row' ORDER BY seq DESC LIMIT 1", Y);
    const tie = masterPush(w.master.db, {
        protocol: WIRE_PROTOCOL, device: d1.device,
        lines: [{ t: 'nodes', k: Y, g: 'row', base: head.seq - 1, at: head.at, v: { title: 'Tie' } }],
    }, { now: w.sim.now });
    check('an edit timed the same as the master\'s loses', [tie.answers[0].s, tie.answers[0].lost, titleOn(w.master, Y)], ['merged', true, 'Desk latest']);

    // A move and a rename of one topic both stand.
    w.later(); move(d1, X, Y);
    w.later(); rename(d2, X, 'Renamed');
    await w.settle();
    const xs = w.master.one('SELECT title, parent_id FROM nodes WHERE uuid = ?', X);
    check('a move on one copy and a rename on another both stand', [xs.title, xs.parent_id === idOf(w.master, 'nodes', Y), w.same()], ['Renamed', true, [0, 0]]);

    // Two moves that close a loop: the second is refused and reverted.
    w.later(); move(d1, X, null); await w.settle();
    w.later(); move(d1, X, Y);
    w.later(); move(d2, Y, X);
    w.later();
    await w.sync(d1);
    const r = await w.sync(d2);
    check('a move that puts a topic under itself is refused', [r.refused, kept(d2).filter(k => k.reason === 'bad_value').map(k => k.detail)], [1, ['parent_id: a topic under itself']]);
    check('...the desktop takes the master\'s tree back', d2.one('SELECT parent_id FROM nodes WHERE uuid = ?', Y).parent_id, null);
    check('...no copy holds a loop, every copy the same', [S.whole(d1), S.whole(d2), S.whole(w.master), await w.settle(), w.same()], [[], [], [], true, [0, 0]]);
    w.close();
}
{
    // Ratings of a lesson part: each is named by the text it rates, and stays when that text goes.
    const w = world();
    const [d1, d2] = w.ds;
    const site = w.master;
    const { X } = course(d1);
    let n = 0;
    const tap = (c, text, rating) => (c.one('SELECT 1 FROM lesson_ratings WHERE uuid = ?', text)
        ? c.run('UPDATE lesson_ratings SET rating = ?, rated_at = ? WHERE uuid = ?', rating, c.iso(), text)
        : c.run('INSERT INTO lesson_ratings (lesson_id, node_id, part_index, rating, rated_at) VALUES (?, ?, ?, ?, ?)', idOf(c, 'lessons', text), idOf(c, 'nodes', X), n, rating, c.iso()));
    for (const [what, steps, named, rating] of [
        ['rated on two copies apart: one rating, the later one', [[d1, 'good'], [d2, 'not_good']], 1, 'not_good'],
        ['changed before its text went elsewhere, sent after: it stands, naming no text', [[d1, 'not_good'], [d1, 'sent'], [d2, 'sent'], [d2, 'good'], [site, 'gone']], 0, 'good'],
        ['a later first tap, made after the text went and sent after: it stands', [[d1, 'good'], [d1, 'sent'], [site, 'gone'], [d2, 'not_good']], 0, 'not_good'],
        ['a later first tap, made before the text went and sent after: it stands', [[d1, 'good'], [d1, 'sent'], [d2, 'not_good'], [site, 'gone']], 0, 'not_good'],
        ['changed on a desktop before it was sent, after another copy\'s tap: the change stands', [[d1, 'not_good'], [d2, 'not_good'], [d1, 'good'], [d2, 'sent']], 1, 'good'],
        ['changed on the site before it was sent, after another copy\'s tap: the change stands', [[site, 'not_good'], [d2, 'not_good'], [site, 'good'], [d2, 'sent']], 1, 'good'],
    ]) {
        d1.stamp(() => d1.run('INSERT INTO lessons (node_id, part_index, content, created_at) VALUES (?, ?, ?, ?)', idOf(d1, 'nodes', X), ++n, `Text ${n}`, d1.iso()));
        await w.settle();
        const text = uuidOf(d1, 'lessons', 'part_index = ?', n);
        for (const [c, step] of steps) {
            if (step === 'sent') { await w.sync(c); continue; }
            w.later();
            c.stamp(() => (step === 'gone' ? c.run('DELETE FROM lessons WHERE uuid = ?', text) : tap(c, text, step)));
        }
        await w.settle();
        check(`a lesson part ${what}`, [site, d1, d2].map(c => c.all('SELECT lesson_id IS NOT NULL AS named, rating FROM lesson_ratings WHERE uuid = ?', text)), Array(3).fill([{ named, rating }]));
    }
    check('...and the word that gave way is no version to offer back', [site, d1, d2].map(c => kept(c).filter(k => k.tbl === 'lesson_ratings').length), [0, 0, 0]);
    w.close();
}

// ============================================================================
console.log('--- deletes ---');
{
    const w = world();
    const [d1, d2] = w.ds;
    const { P, X, Y } = course(d1);
    await w.settle();

    w.later(); d1.stamp(() => S.softDeleteRow(d1, 'nodes', idOf(d1, 'nodes', X)));
    w.later(); rename(d2, X, 'Edited while deleted');
    await w.settle();
    const x = w.master.one('SELECT title, deleted_at FROM nodes WHERE uuid = ?', X);
    check('a delete to the bin and a later edit both stand: deleted, with the edit', [x.title, x.deleted_at != null, w.same()], ['Edited while deleted', true, [0, 0]]);

    w.later(); d1.stamp(() => S.purgeRow(d1, 'nodes', idOf(d1, 'nodes', X)));
    w.later(); rename(d2, X, 'Edit of a row removed for good');
    w.later();
    await w.sync(d1);
    const r = await w.sync(d2);
    check('a delete for good beats an edit made after it (its title and its edit time)', [r.refused, d2.one('SELECT COUNT(*) AS n FROM nodes WHERE uuid = ?', X).n], [2, 0]);
    check('...the edit is kept on its desktop, the edit time alone is not', kept(d2).filter(k => k.reason === 'gone').map(k => [k.grp, k.data.title]), [['row', 'Edit of a row removed for good']]);

    // A card added under a topic another copy deleted.
    w.later(); d1.stamp(() => S.softDeleteRow(d1, 'nodes', idOf(d1, 'nodes', Y)));
    w.later();
    const C2 = w.sim.rng.uuid();
    d2.stamp(() => d2.run('INSERT INTO flashcards (uuid, node_id, front, back, created_at) VALUES (?, ?, ?, ?, ?)', C2, idOf(d2, 'nodes', Y), 'Raced', 'card', d2.iso()));
    await w.sync(d1);
    await w.sync(d2);
    const c = w.master.one('SELECT deleted_at, deleted_by FROM flashcards WHERE uuid = ?', C2);
    check('a card added under a topic deleted elsewhere is stored deleted with it', [c.deleted_at != null, c.deleted_by], [true, `nodes:${Y}`]);
    await w.settle();
    w.later(); w.master.stamp(() => S.restoreRow(w.master, 'nodes', idOf(w.master, 'nodes', Y)));
    await w.settle();
    check('...and comes back with the topic\'s Restore, on every copy', [d1, d2].map(d => { const row = d.one('SELECT deleted_at FROM flashcards WHERE uuid = ?', C2); return row ? row.deleted_at : 'missing'; }), [null, null]);

    w.close();
}
{
    // A card moved on one copy under a topic another copy deleted, while that
    // copy also deleted the card's old topic: the card carries the old topic's
    // mark under a topic deleted for another reason. Restoring the old topic
    // must not bring the card back alone under a deleted one.
    const w = world();
    const [d1, d2] = w.ds;
    const { X, Y, C } = course(d1);
    await w.settle();
    w.later();
    d2.stamp(() => { S.softDeleteRow(d2, 'nodes', idOf(d2, 'nodes', X)); S.softDeleteRow(d2, 'nodes', idOf(d2, 'nodes', Y)); });
    w.later(); d1.stamp(() => d1.run('UPDATE flashcards SET node_id = ? WHERE uuid = ?', idOf(d1, 'nodes', Y), C));
    await w.sync(d2);
    await w.sync(d1);
    check('a card moved under a topic deleted elsewhere takes that topic\'s mark', w.master.one('SELECT deleted_by FROM flashcards WHERE uuid = ?', C).deleted_by, `nodes:${Y}`);
    w.later(); w.master.stamp(() => S.restoreRow(w.master, 'nodes', idOf(w.master, 'nodes', X)));
    await w.settle();
    check('...so its old topic\'s Restore leaves it in the bin with its new one', [S.whole(w.master), S.whole(d1), w.same()], [[], [], [0, 0]]);
    w.later(); w.master.stamp(() => S.restoreRow(w.master, 'nodes', idOf(w.master, 'nodes', Y)));
    await w.settle();
    check('...and the new topic\'s Restore brings it back', [w.master, d1, d2].map(c => c.one('SELECT deleted_at FROM flashcards WHERE uuid = ?', C).deleted_at), [null, null, null]);
    w.close();
}
{
    // The drawing of a covered picture is on each of its cards, so moving one part writes to the others too.
    // The picture editor's own writes: a heading is the card's words alone, a new name is in the drawing as well.
    const w = world();
    const [d1, d2] = w.ds;
    const { C } = course(d1);
    const drawing = (x, name = 'Aorta') => JSON.stringify({ ask: 1, hide: 'all', w: 800, h: 600, shapes: [{ n: 1, kind: 'box', at: [0.1, 0.1, 0.2, 0.2], name }, { n: 2, kind: 'box', at: [x, 0.5, 0.9, 0.9], name: 'Septum' }] });
    const at = (c) => c.one("SELECT front, back, json_extract(covers, '$.shapes[1].at[0]') AS x FROM flashcards WHERE uuid = ?", C);
    d1.stamp(() => d1.run('UPDATE flashcards SET covers = ?, cover_set = ? WHERE uuid = ?', drawing(0.5), w.sim.rng.uuid(), C));
    await w.settle();
    w.later(); d1.stamp(() => d1.run("UPDATE flashcards SET front = 'The heart', back = 'The aorta', covers = ? WHERE uuid = ?", drawing(0.5, 'The aorta'), C));
    w.later(); d2.stamp(() => d2.run('UPDATE flashcards SET covers = ? WHERE uuid = ?', drawing(0.6), C));
    await w.settle();
    check('a card renamed on one computer and drawn on another keeps both', [w.master, d1, d2].map(at), Array(3).fill({ front: 'The heart', back: 'The aorta', x: 0.6 }));
    w.later(); d2.stamp(() => d2.run('UPDATE flashcards SET covers = ? WHERE uuid = ?', drawing(0.7), C));
    w.later(); d1.stamp(() => d1.run("UPDATE flashcards SET front = 'A heart' WHERE uuid = ?", C));
    await w.settle();
    check('...a heading changed after the drawing too', [w.master, d1, d2].map(at), Array(3).fill({ front: 'A heart', back: 'The aorta', x: 0.7 }));
    const drawings = () => [w.master, d1, d2].map(c => kept(c).filter(k => k.tbl === 'flashcards' && k.grp === 'drawing').length);
    check('...with only the drawing before the move listed, where it was replaced', drawings(), [1, 0, 0]);
    w.later(); d2.stamp(() => d2.run('UPDATE flashcards SET covers = ? WHERE uuid = ?', drawing(0.8, 'The aorta'), C));
    w.later(); d1.stamp(() => d1.run("UPDATE flashcards SET back = 'Aortic arch', covers = ? WHERE uuid = ?", drawing(0.7, 'Aortic arch'), C));
    await w.settle();
    check('two drawings of one picture: the later one, whole, and the name with it', [w.master, d1, d2].map(at), Array(3).fill({ front: 'A heart', back: 'Aortic arch', x: 0.7 }));
    check('...and the earlier one is listed on the computer it was made on', drawings(), [1, 0, 1]);
    w.close();
}

// ============================================================================
console.log('--- settings and study time ---');
{
    const w = world();
    const [d1, d2] = w.ds;
    const { P, X } = course(d1);
    await w.settle();
    w.later();
    d1.stamp(() => d1.run("INSERT INTO settings (key, value) VALUES ('onboarding_dismissed', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value"));
    d2.stamp(() => d2.run("INSERT INTO settings (key, value) VALUES (?, '0.85') ON CONFLICT(key) DO UPDATE SET value = excluded.value", `desired_retention_${P}`));
    await w.settle();
    check('two settings changed on two copies both stand', [d2.one("SELECT value FROM settings WHERE key = 'onboarding_dismissed'")?.value, d1.one('SELECT value FROM settings WHERE key = ?', `desired_retention_${P}`)?.value], ['1', '0.85']);

    w.later();
    const hour = d1.iso().slice(0, 13);
    for (const d of [d1, d2]) {
        d.stamp(() => d.run("INSERT INTO study_time (uuid, node_id, hour, activity, active_ms, device) VALUES (?, ?, ?, 'reading', 600000, ?)",
            w.sim.rng.uuid(), idOf(d, 'nodes', X), hour, d.device));
    }
    await w.settle();
    check('study time in one hour on two computers: one row each, both counted', w.master.all('SELECT device, active_ms FROM study_time WHERE hour = ? ORDER BY device', hour).map(r => r.active_ms), [600000, 600000]);
    w.close();
}

// ============================================================================
console.log('--- study time in one clock hour, after a copy came back from a backup ---');
{
    const MINUTE = 60_000;
    const study = (c, X, ms, activity = 'reading') => c.stamp(() => {
        const id = idOf(c, 'nodes', X), hour = c.iso().slice(0, 13);
        const had = c.one('SELECT uuid FROM study_time WHERE node_id = ? AND hour = ? AND activity = ? AND device = ?', id, hour, activity, c.device);
        if (had) { c.run('UPDATE study_time SET active_ms = active_ms + ? WHERE uuid = ?', ms, had.uuid); return had.uuid; }
        const uuid = c.sim.rng.uuid();
        c.run('INSERT INTO study_time (uuid, node_id, hour, activity, active_ms, device) VALUES (?, ?, ?, ?, ?, ?)', uuid, id, hour, activity, ms, c.device);
        return uuid;
    });
    const minutes = (c) => c.one('SELECT COALESCE(SUM(active_ms), 0) AS ms FROM study_time').ms / MINUTE;
    const everywhere = (w) => [w.master, ...w.ds].map(minutes);
    const waiting = (w) => w.ds.map(d => d.one('SELECT COUNT(*) AS n FROM sync_inbox').n);
    const keptTime = (w) => [w.master, ...w.ds].flatMap(c => kept(c)).filter(k => k.tbl === 'study_time').length;
    const backTo = (c, buf) => { c.db.close(); c.db = new Database(buf); c.db.pragma('foreign_keys = ON'); };

    // Measured on the master, which then loses that hour and measures it again.
    {
        const w = world();
        const [d1, d2] = w.ds;
        const { X } = course(d1);
        await w.settle();
        const backup = w.master.db.serialize();
        w.later(); study(w.master, X, 10 * MINUTE);
        await w.settle();
        backTo(w.master, backup);
        w.later(); study(w.master, X, 5 * MINUTE);
        w.later(); await w.sync(d1);
        const relayed = w.pushes.at(-1);
        check('two stretches measured on the master in one hour, a restore between them: both count, on every copy', [await w.settle(), everywhere(w), w.same()], [true, [15, 15, 15], [0, 0]]);
        check('...no row waits in an inbox, and none is listed as kept', [waiting(w), keptTime(w)], [[0, 0], 0]);
        const before = logCount(w);
        for (let i = 0; i < 2; i++) masterPush(w.master.db, relayed, { now: w.sim.now });
        check('...the same rows sent again count once, with no new number', [minutes(w.master), logCount(w)], [15, before]);
        w.later(); study(w.master, X, 2 * MINUTE);
        check('...and the hour goes on being measured', [await w.settle(), everywhere(w), w.same()], [true, [17, 17, 17], [0, 0]]);
        w.close();
    }

    // The same twice in one hour, one desktop away for the first of them.
    {
        const w = world();
        const [d1, d2] = w.ds;
        const { X } = course(d1);
        await w.settle();
        const backup = w.master.db.serialize();
        for (const ms of [10, 5]) {
            w.later(); study(w.master, X, ms * MINUTE);
            w.later(); await w.sync(d1);
            if (ms === 10) await w.sync(d2);
            backTo(w.master, backup);
        }
        w.later(); study(w.master, X, 3 * MINUTE);
        check('three stretches with two restores between them, sent up by two copies: all three count once', [await w.settle(), everywhere(w), w.same()], [true, [18, 18, 18], [0, 0]]);
        check('...no row waits in an inbox, and none is listed as kept', [waiting(w), keptTime(w)], [[0, 0], 0]);
        w.close();
    }

    // A desktop restored from its own backup measures the hour again.
    {
        const w = world();
        const [d1] = w.ds;
        const { X } = course(d1);
        await w.settle();
        const backup = d1.db.serialize();
        w.later(); study(d1, X, 10 * MINUTE);
        await w.settle();
        backTo(d1, backup);
        w.later(); study(d1, X, 5 * MINUTE);
        check('a desktop back from its own backup, the hour measured again there: both count', [await w.settle(), everywhere(w), w.same()], [true, [15, 15, 15], [0, 0]]);
        w.later(); study(d1, X, 1 * MINUTE);
        check('...and the hour goes on being measured there', [await w.settle(), everywhere(w), w.same(), waiting(w), keptTime(w)], [true, [16, 16, 16], [0, 0], [0, 0], 0]);
        w.close();
    }

    // The hour is full of another topic's time: an hour is what one device can fill.
    {
        const w = world();
        const [d1] = w.ds;
        const { X, Y } = course(d1);
        await w.settle();
        const backup = w.master.db.serialize();
        w.later(); study(w.master, X, 40 * MINUTE);
        await w.settle();
        backTo(w.master, backup);
        w.later(); study(w.master, Y, 30 * MINUTE);
        check('time on two topics that together pass the hour, a restore between them: both reach every copy', [await w.settle(), everywhere(w), w.same(), waiting(w)], [true, [70, 70, 70], [0, 0], [0, 0]]);
        const line = (device) => ({ t: 'study_time', k: w.sim.rng.uuid(), g: 'new', base: null, at: w.sim.now && S.isoOf(w.sim.now),
            v: { node_id: X, hour: S.isoOf(w.sim.now).slice(0, 13), activity: 'cards', active_ms: 31 * MINUTE, device } });
        const push = (lines) => masterPush(w.master.db, { protocol: WIRE_PROTOCOL, device: d1.device, lines }, { now: w.sim.now }).answers.map(a => a.reason ?? a.s);
        check('a desktop\'s own time past an hour in one hour is refused as before', [push([line(d1.device)]), push([{ ...line(d1.device), v: { ...line(d1.device).v, activity: 'checks' } }])], [['accepted'], ['bad_value']]);
        const same = line(d1.device), first = w.master.one("SELECT uuid FROM study_time WHERE activity = 'cards'").uuid;
        const before = minutes(w.master);
        check('...also under the same activity, whose place its first row holds, and so is that row sent with a length below zero',
            [push([{ ...same, k: w.sim.rng.uuid() }]), push([{ ...same, k: first, v: { ...same.v, active_ms: -1 } }]), minutes(w.master) - before], [['bad_value'], ['bad_value'], 0]);
        w.close();
    }

    // One row that two copies hold at two lengths: study time only grows.
    {
        const w = world({ offsets: [0, 2 * S.HOUR] });
        const [d1, d2] = w.ds;
        const { X } = course(d1);
        await w.settle();
        const backup = w.master.db.serialize();
        w.later(); const U = study(d1, X, 5 * MINUTE);
        await w.settle();
        w.later(); study(d1, X, 7 * MINUTE);
        w.later(); await w.sync(d1);
        backTo(w.master, backup);
        w.later(); await w.sync(d1);
        w.later(); await w.sync(d2);
        check('a copy that holds an older length of a row, its clock ahead, does not shorten it', [await w.settle(), everywhere(w), w.same(), keptTime(w)], [true, [12, 12, 12], [0, 0], 0]);
        w.later(); study(d1, X, 1 * MINUTE);
        await w.settle();
        check('...the row is still the one row, and grows', w.master.all('SELECT uuid, active_ms FROM study_time'), [{ uuid: U, active_ms: 13 * MINUTE }]);
        w.close();
    }
}

// ============================================================================
console.log('--- a topic moved out of a section that is then removed for good ---');
{
    // What hangs off topic X on a copy: its cards, answers, claims, estimate and study time.
    const under = (c, X) => {
        const id = idOf(c, 'nodes', X) ?? 0;
        return ['flashcards', 'mastery_evidence', 'mastery_claims', 'node_mastery', 'study_time'].map(t => c.one(`SELECT COUNT(*) AS n FROM ${t} WHERE node_id = ?`, id).n);
    };
    const filled = async () => {
        const w = world();
        const [d1, d2] = w.ds;
        const { P, X, Y } = course(d1);
        w.later(); move(d1, X, Y);
        d1.stamp(() => {
            const id = idOf(d1, 'nodes', X);
            S.answerHere(d1, id, 1, 1);
            S.claimHere(d1, id, true);
            d1.run("INSERT INTO study_time (uuid, node_id, hour, activity, active_ms, device) VALUES (?, ?, ?, 'reading', 60000, ?)", w.sim.rng.uuid(), id, d1.iso().slice(0, 13), d1.device);
        });
        await w.settle();
        return { w, d1, d2, P, X, Y };
    };
    const newSection = (c, P) => c.stamp(() => {
        const N = c.sim.rng.uuid();
        c.run("INSERT INTO nodes (uuid, project_id, title, position, created_at, updated_at) VALUES (?, ?, 'New section', 2, ?, ?)", N, idOf(c, 'projects', P), c.iso(), c.iso());
        return N;
    });
    const removeForGood = (c, uuid) => c.stamp(() => { S.softDeleteRow(c, 'nodes', idOf(c, 'nodes', uuid)); S.purgeRow(c, 'nodes', idOf(c, 'nodes', uuid)); });

    {
        const { w, d1, d2, P, X, Y } = await filled();
        const local = idOf(d2, 'nodes', X);
        w.later(); const N = newSection(d1, P);
        await w.sync(d1);
        w.later(); move(d1, X, N);
        await w.sync(d1);
        // The new section changes last, so the other copy hears of it after the move.
        w.later(); rename(d1, N, 'Renamed section');
        w.later(); removeForGood(d1, Y);
        await w.sync(d1);
        w.later(); await w.sync(d2);
        check('topic moved into a section named after it, the old one removed for good: its cards, answers, claims, estimate and time stay', under(d2, X), [1, 1, 1, 1, 1]);
        check('...in the same row, and every copy reads the same', [idOf(d2, 'nodes', X), w.same()], [local, [0, 0]]);
        w.close();
    }

    // The same removal while the topic was moved here during the round.
    for (const bare of [false, true]) {
        const { w, d1, d2, P, X: full, Y } = await filled();
        w.later(); const N = newSection(d1, P), X = bare ? newSection(d1, P) : full;
        await w.settle();
        w.later(); move(d1, full, N);
        w.later(); removeForGood(d1, Y);
        await w.sync(d1);
        w.later();
        // Between this copy's push and its pull: the topic is dragged under the section that is gone, studied and answered there.
        const local = idOf(d2, 'nodes', X);
        const more = () => d2.stamp(() => {
            S.answerHere(d2, local, 1, 1);
            d2.run("INSERT INTO study_time (uuid, node_id, hour, activity, active_ms, device) VALUES (?, ?, ?, 'reading', 60000, ?)", w.sim.rng.uuid(), local, d2.iso().slice(0, 13), d2.device);
        });
        let moved = false;
        const net = { ...w.net, pull: (req) => { if (!moved) { moved = true; move(d2, X, null); move(d2, X, Y); if (!bare) more(); } return w.net.pull(req); } };
        await syncRound(d2.db, net, { now: d2.time(), pageRows: 5 });
        check(`a topic ${bare ? 'with nothing under it' : 'with cards and answers'}, dragged into a section while a round brings the section's removal, stays with what was added meanwhile`,
            [await w.settle(), idOf(d2, 'nodes', X), under(d2, X), idOf(d2, 'nodes', Y), w.same()], [true, local, bare ? [0, 0, 0, 0, 0] : [1, 2, 1, 1, 2], undefined, [0, 0]]);
        check('...and nothing of it is listed as removed', kept(d2).filter(k => k.reason === 'gone' && k.tbl !== 'nodes').length, 0);
        w.close();
    }

    // A new row the master puts off and says it does not have (an `over_plan` answer, made up here) does not hold the removal.
    {
        const { w, d1, d2, Y } = await filled();
        w.later(); const T = newSection(d2, uuidOf(d2, 'projects', '1 = 1')); move(d2, T, Y);
        w.later(); removeForGood(d1, Y);
        await w.sync(d1);
        w.later();
        const full = { ...w.net, push: (req) => {
            const out = w.net.push({ ...req, lines: req.lines.filter(l => l.k !== T) });
            const answers = req.lines.map(l => (l.k === T ? { s: 'refused', reason: 'over_plan', gone: true } : out.answers.shift()));
            return { ...out, answers };
        } };
        await syncRound(d2.db, full, { now: d2.time(), pageRows: 5 });
        check('a topic the plan has no room for, in a section removed elsewhere: the section goes at once, the topic is listed as kept',
            [idOf(d2, 'nodes', Y), idOf(d2, 'nodes', T), kept(d2).filter(k => k.data?.title === 'New section').map(k => k.reason)], [undefined, undefined, ['gone']]);
        w.close();
    }

    // A full server judges nothing: a topic it holds, moved here into the section, stays until it can.
    {
        const { w, d1, d2, X, Y } = await filled();
        w.later(); move(d1, X, null);
        await w.settle();
        const local = idOf(d2, 'nodes', X);
        w.later(); removeForGood(d1, Y);
        await w.sync(d1);
        w.later(); move(d2, X, Y);
        const full = { ...w.net, push: (req) => ({ ...w.net.push({ ...req, lines: [] }), answers: req.lines.map(() => ({ s: 'refused', reason: 'library_full' })) }) };
        for (let i = 0; i < 2; i++) { w.later(); await syncRound(d2.db, full, { now: d2.time(), pageRows: 5 }); }
        check('a topic moved into a section removed elsewhere, while the server is full: it stays with all that hangs off it', [idOf(d2, 'nodes', X), under(d2, X)], [local, [1, 1, 1, 1, 1]]);
        check('...and once there is room the section goes, the topic stays, on every copy',
            [await w.settle(), idOf(d2, 'nodes', X), under(d2, X), idOf(d2, 'nodes', Y), w.same()], [true, local, [1, 1, 1, 1, 1], undefined, [0, 0]]);

        // The same with a topic made here whose first answer was lost on the way: the server has it, this copy does not know.
        w.later(); const S1 = newSection(d1, uuidOf(d1, 'projects', '1 = 1'));
        await w.settle();
        w.later(); const T = newSection(d2, uuidOf(d2, 'projects', '1 = 1'));
        d2.stamp(() => S.answerHere(d2, idOf(d2, 'nodes', T), 1, 1));
        try { await w.sync(d2, { fault: (at) => { if (at === 'pushed') throw new S.Fault(at); } }); } catch (e) { if (!(e instanceof S.Fault)) throw e; }
        w.later(); removeForGood(d1, S1);
        await w.sync(d1);
        w.later(); move(d2, T, S1);
        w.later(); await syncRound(d2.db, full, { now: d2.time(), pageRows: 5 });
        check('...so does a topic made here that the server took without this copy hearing of it', [!!idOf(w.master, 'nodes', T), await w.settle(), !!idOf(d2, 'nodes', T), idOf(d2, 'nodes', S1), w.same()], [true, true, true, undefined, [0, 0]]);
        w.close();
    }
}

// ============================================================================
console.log('--- clocks and faults ---');
{
    const w = world({ offsets: [3 * S.HOUR, -2 * S.HOUR] });
    const [d1, d2] = w.ds;
    const { X } = course(d2);
    await w.settle();
    w.later(); w.master.stamp(() => w.master.run("UPDATE nodes SET title = 'Site' WHERE uuid = ?", X));
    w.later(); rename(d1, X, 'Ahead');
    w.later();
    await w.sync(d1);
    const last = w.master.one("SELECT at FROM sync_log WHERE row_key = ? AND grp = 'row' ORDER BY seq DESC LIMIT 1", X);
    check('an edit dated three hours ahead counts as made at the master\'s now', [titleOn(w.master, X), last.at], ['Ahead', S.isoOf(w.sim.now)]);

    w.later(); rename(d2, X, 'Behind');
    w.later();
    await w.sync(d2);
    check('an edit from a clock two hours behind, made after, still loses to its own time', titleOn(w.master, X), 'Ahead');
    const r2 = await w.sync(d2);
    check('...the desktop is told its clock is off', r2.clockWarning, true);

    w.later(); rename(d1, X, 'Unanswered');
    w.later();
    const n = logCount(w);
    w.fallOver(true);
    let threw = false;
    try { await w.sync(d1); } catch (e) { threw = e instanceof S.Fault; }
    w.fallOver(false);
    check('a master that falls over before it commits keeps nothing', [threw, logCount(w), titleOn(w.master, X)], [true, n, 'Ahead']);
    check('...the desktop still holds its lines (the title, the edit time)', roundState(d1.db).lines, 2);
    await w.sync(d1);
    check('...and the next round sends it', titleOn(w.master, X), 'Unanswered');

    // Killed after the push, before the answer was taken: sent again, no harm.
    w.later(); rename(d1, X, 'Lost answer');
    w.later();
    let cutAt = null;
    try { await w.sync(d1, { fault: (p) => { if (p === 'pushed') throw new S.Fault(p); } }); } catch (e) { cutAt = e instanceof S.Fault ? e.message : String(e); }
    const m = logCount(w);
    const again = await w.sync(d1);
    check('a push whose answer never came is sent again and gets no second number',
        [cutAt, again.sent > 0, logCount(w), titleOn(w.master, X)], ['pushed', true, m, 'Lost answer']);
    check('...every copy the same', [await w.settle(), w.same()], [true, [0, 0]]);
    w.close();
}
{
    const w = world();
    const [d1, d2] = w.ds;
    course(d1, 'Before the backup');
    await w.settle();
    const backup = w.master.db.serialize();
    w.later();
    const { X } = course(d1, 'After the backup');
    await w.settle();
    w.master.db.close();
    w.master.db = new Database(backup);
    w.later();
    const r = await w.sync(d2);
    check('a master restored from a backup is noticed', r.restored, true);
    await w.sync(d1);
    await w.settle();
    check('...the desktops send their libraries again: nothing lost, every copy the same', [titleOn(w.master, X), w.same()], ['Topic X', [0, 0]]);
    w.close();
}
{
    // A new course whose push takes two requests: its late columns (the
    // schedule naming topics) go in the second. Cut between the two, the
    // course's line stays until they are in.
    const w = world({ desktops: 1 });
    const [d1] = w.ds;
    const { P, X } = course(d1);
    d1.stamp(() => {
        const pid = idOf(d1, 'projects', P), at = d1.iso();
        const put = d1.db.prepare('INSERT INTO nodes (uuid, project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
        for (let i = 0; i < 600; i++) put.run(w.sim.rng.uuid(), pid, `Topic ${i}`, i + 2, at, at);
        d1.run('UPDATE projects SET baseline_schedule = ? WHERE uuid = ?',
            JSON.stringify({ generated_at: at, nodes: { [idOf(d1, 'nodes', X)]: { weight: 3 } } }), P);
    });
    const schedule = (c) => JSON.parse(c.one('SELECT baseline_schedule FROM projects WHERE uuid = ?', P)?.baseline_schedule ?? 'null')?.nodes;
    w.later();
    let calls = 0;
    const cut = { ...w.net, push: (req) => { if (++calls === 2) throw new S.Fault('cut'); return w.net.push(req); } };
    try { await syncRound(d1.db, cut, { now: d1.time() }); } catch { /* cut */ }
    check('a round cut between two requests of one new course', [calls, w.master.one('SELECT COUNT(*) AS n FROM nodes').n > 0], [2, true]);
    await w.settle();
    check('...the course\'s schedule still reaches the master and stays on the desktop',
        [schedule(w.master)?.[idOf(w.master, 'nodes', X)], schedule(d1)?.[idOf(d1, 'nodes', X)], kept(d1).length, w.same()],
        [{ weight: 3 }, { weight: 3 }, 0, [0]]);
    w.close();
}
{
    // The same course sent again whole (after a restored master): its early
    // part wins over another copy's older rename (`merged`, not lost), and the
    // round is cut before the late part. The changed schedule still goes up.
    const w = world();
    const [d1, d2] = w.ds;
    const { P, X } = course(d1);
    d1.stamp(() => {
        const pid = idOf(d1, 'projects', P), at = d1.iso();
        const put = d1.db.prepare('INSERT INTO nodes (uuid, project_id, title, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
        for (let i = 0; i < 600; i++) put.run(w.sim.rng.uuid(), pid, `Topic ${i}`, i + 2, at, at);
    });
    await w.settle();
    w.later(); d2.stamp(() => d2.run("UPDATE projects SET name = 'Renamed on two', updated_at = ? WHERE uuid = ?", d2.iso(), P));
    await w.sync(d2);
    w.later();
    d1.stamp(() => d1.run('UPDATE projects SET baseline_schedule = ?, updated_at = ? WHERE uuid = ?',
        JSON.stringify({ generated_at: d1.iso(), nodes: { [idOf(d1, 'nodes', X)]: { weight: 5 } } }), d1.iso(), P));
    queueWholeLibrary(d1.db, { at: d1.iso() });
    w.later();
    let calls = 0;
    const answers = [];
    const cut = { ...w.net, push: (req) => {
        if (++calls === 2) throw new S.Fault('cut');
        const res = w.net.push(req);
        answers.push(...res.answers.filter((a, i) => req.lines[i].k === P).map(a => [a.s, a.lost ?? null]));
        return res;
    } };
    try { await syncRound(d1.db, cut, { now: d1.time() }); } catch { /* cut */ }
    check('a course sent whole wins over an older rename, merged', answers, [['merged', false]]);
    await w.settle();
    const weightOn = (c) => JSON.parse(c.one('SELECT baseline_schedule FROM projects WHERE uuid = ?', P).baseline_schedule ?? 'null')?.nodes?.[idOf(c, 'nodes', X)];
    check('...cut before its late part, the schedule still reaches the master', [weightOn(w.master), weightOn(d1), w.same()], [{ weight: 5 }, { weight: 5 }, [0, 0]]);
    w.close();
}
{
    // The app answers a request while a push waits for its answer: a rename
    // of a topic whose new line is out leaves that line as it was.
    const w = world({ desktops: 1 });
    const [d1] = w.ds;
    const { X } = course(d1);
    w.later();
    const meanwhile = { ...w.net, push: (req) => {
        const res = w.net.push(req);
        d1.db.prepare("UPDATE nodes SET title = 'Renamed meanwhile' WHERE uuid = ?").run(X);
        return res;
    } };
    await syncRound(d1.db, meanwhile, { now: d1.time() });
    check('a rename made while its new topic was being pushed stays on the desktop', titleOn(d1, X), 'Renamed meanwhile');
    await w.settle();
    check('...and reaches the master', [titleOn(w.master, X), w.same()], ['Renamed meanwhile', [0]]);

    // A new course goes in two parts (its JSON naming topics comes last); the
    // second part's answer must not clear the line over a rename either.
    const { P } = course(d1, 'Course before');
    w.later();
    const nameOn = (c) => c.one('SELECT name FROM projects WHERE uuid = ?', P)?.name;
    const renaming = { ...w.net, push: (req) => {
        const res = w.net.push(req);
        d1.db.prepare("UPDATE projects SET name = 'Course renamed meanwhile' WHERE uuid = ?").run(P);
        return res;
    } };
    await syncRound(d1.db, renaming, { now: d1.time() });
    check('a rename made while its new course was being pushed stays on the desktop', nameOn(d1), 'Course renamed meanwhile');
    await w.settle();
    check('...and reaches the master', [nameOn(w.master), w.same()], ['Course renamed meanwhile', [0]]);
    w.close();
}
{
    // A delete for good pulled while this copy edits the row: put off until
    // the edit has gone up, and still counted as waiting.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(); d2.stamp(() => S.purgeRow(d2, 'nodes', idOf(d2, 'nodes', X)));
    await w.sync(d2);
    w.later();
    const meanwhile = { ...w.net, pull: (req) => {
        const page = w.net.pull(req);
        if (!titleOn(d1, X)?.startsWith('Edited')) rename(d1, X, 'Edited while pulling');
        return page;
    } };
    const r = await syncRound(d1.db, meanwhile, { now: d1.time() });
    check('a gravestone put off for an edit still waits in the inbox', [titleOn(d1, X), r.waiting > 0], ['Edited while pulling', true]);
    await w.settle();
    check('...the next round removes the row and keeps the edit', [titleOn(d1, X), kept(d1).some(k => k.reason === 'gone' && k.data?.title === 'Edited while pulling'), w.same()],
        [undefined, true, [0, 0]]);
    w.close();
}

// ============================================================================
console.log('--- hostile requests ---');
{
    const w = world({ desktops: 1 });
    const [d1] = w.ds;
    const base = { protocol: WIRE_PROTOCOL, device: d1.device };
    const now = { now: w.sim.now };
    check('a declaration the master does not know: update_needed',
        masterHello(w.master.db, { ...base, digest: 'f'.repeat(64) }, now).refused, 'update_needed');
    check('a protocol out of reach: update_needed', masterHello(w.master.db, { ...base, protocol: 99, digest: 'x' }, now).refused, 'update_needed');
    const pullAs = (device) => masterPull(w.master.db, { ...base, device }, now).refused;
    check('a device not named by a uuid is refused, and so is the master\'s own name',
        [pullAs('me'), pullAs(w.master.one("SELECT value FROM sync_meta WHERE name = 'device'").value)], ['bad_value', 'bad_value']);
    check('a desktop library asked as a master: not_master', masterPull(d1.db, base, now).refused, 'not_master');
    const many = Array.from({ length: 501 }, () => ({ t: 'nodes', k: w.sim.rng.uuid(), g: 'gone', at: S.isoOf(w.sim.now) }));
    check('a push of more than 500 lines is refused whole', masterPush(w.master.db, { ...base, lines: many }, now).refused, 'bad_value');
    const big = Array.from({ length: 3 }, () => ({ t: 'nodes', k: w.sim.rng.uuid(), g: 'row', at: S.isoOf(w.sim.now), v: { title: 'x'.repeat(MAX_PUSH_BYTES / 2) } }));
    check('a push of several lines over the byte limit is refused whole', masterPush(w.master.db, { ...base, lines: big }, now).refused, 'bad_value');
    const hello = (known) => masterHello(w.master.db, { ...base, digest: DECLARATION_DIGESTS[WIRE_PROTOCOL], known }, now);
    check('a hello whose known pair is not a number and a change is refused',
        [{ seq: 1, change: {} }, { seq: 1, change: true }, { seq: 1 }, { seq: '1', change: 'x' }, 'x'].map(k => hello(k).refused),
        ['bad_value', 'bad_value', 'bad_value', 'bad_value', 'bad_value']);
    check('...none, or the empty pair, is a first hello', [hello(null).restored, hello({ seq: 0, change: null }).restored], [false, false]);
    {
        const X = w.sim.rng.uuid();
        const n0 = cachedCount(w.master.db);
        const r1 = { table: 'nodes', key: X, existing: 1, row: { title: 'a', position: 1 } };
        const r2 = { table: 'nodes', key: X, existing: 1, row: { position: 2, title: 'b' } };
        writeRow(wireContext(w.master.db, now), r1);
        const n1 = cachedCount(w.master.db);
        writeRow(wireContext(w.master.db, now), r2);
        check('the same columns in another order reuse one statement', [n1 > n0, cachedCount(w.master.db) - n1], [true, 0]);
    }
    w.master.run("INSERT INTO settings (key, value) VALUES ('theme', 'dark') ON CONFLICT(key) DO UPDATE SET value = 'dark'");
    const local = masterPush(w.master.db, { ...base, lines: [{ t: 'settings', k: 'theme', g: 'gone', at: S.isoOf(w.sim.now) }] }, now).answers[0];
    check('a delete of a setting that stays on its computer is refused, the setting stays',
        [local.s, local.reason, w.master.one("SELECT value FROM settings WHERE key = 'theme'")?.value], ['refused', 'unknown_column', 'dark']);
    const unseen = w.sim.rng.uuid();
    const tomb = masterPush(w.master.db, { ...base, lines: [{ t: 'projects', k: unseen, g: 'gone', at: S.isoOf(w.sim.now) }] }, now).answers[0];
    const older = masterPush(w.master.db, { ...base, lines: [{ t: 'projects', k: unseen, g: 'new', at: S.isoOf(w.sim.now - MIN),
        v: { name: 'Older copy', status: 'active', created_at: S.isoOf(w.sim.now - MIN), updated_at: S.isoOf(w.sim.now - MIN) } }] }, now).answers[0];
    check('a delete for good of a row the master never saw is recorded; an older copy of it is then refused',
        [tomb.s, older.s, older.reason, w.master.one('SELECT COUNT(*) AS n FROM projects WHERE uuid = ?', unseen).n], ['accepted', 'refused', 'gone', 0]);
    const k = w.sim.rng.uuid(), at = S.isoOf(w.sim.now);
    const answers = masterPush(w.master.db, { ...base,
        lines: [
            { t: 'sqlite_master', k, g: 'new', at, v: {} },
            { t: 'nodes', k: 'not-a-uuid', g: 'new', at, v: {} },
            { t: 'nodes', k, g: 'weird', at, v: {} },
            { t: 'nodes', k, g: 'gone', at, v: { title: 'x' } },
            { t: 'nodes', k, g: 'row', at, v: { title: 'x', project_id: k } },
            { t: 'nodes', k, g: 'row', at: 'yesterday', v: { title: 'x' } },
            { t: 'nodes', k, g: 'row', at, v: { title: 'x' }, extra: 1 },
            { t: 'nodes', k, g: 'row', at, v: { title: 'x' } }, null],
    }, now).answers;
    check('each hostile line is refused with its reason, nothing written',
        [answers.map(a => [a.s, a.reason]), w.master.one('SELECT COUNT(*) AS n FROM nodes').n],
        [[['refused', 'unknown_table'], ['refused', 'bad_value'], ['refused', 'bad_value'], ['refused', 'bad_value'],
            ['refused', 'unknown_column'], ['refused', 'bad_value'], ['refused', 'bad_value'], ['refused', 'bad_value'], ['refused', 'bad_value']], 0]);
    // A single line over the byte limit is judged on its own, never refused
    // whole: a lesson text may hold 4,000,000 characters, so a valid one that
    // large is written, and a title that large is refused for its column.
    const { X: held } = course(w.master, 'Held here');
    const L = w.sim.rng.uuid();
    w.master.stamp(() => w.master.run("INSERT INTO lessons (uuid, node_id, part_index, content, created_at) VALUES (?, ?, 0, 'short', ?)",
        L, idOf(w.master, 'nodes', held), w.master.iso()));
    const later = { now: w.sim.now + MIN };
    const huge = 'x'.repeat(MAX_PUSH_BYTES + 10);
    const one = (line) => masterPush(w.master.db, { ...base, lines: [{ g: 'row', at: S.isoOf(later.now), ...line }] }, later).answers;
    const taken = one({ t: 'lessons', k: L, v: { content: huge } });
    // 'merged', not 'accepted': the master held an older version of the row.
    check('...one valid line over the byte limit goes alone, wins and is written',
        [taken?.length, taken?.[0]?.s, taken?.[0]?.lost, w.master.one('SELECT length(content) AS n FROM lessons WHERE uuid = ?', L)?.n],
        [1, 'merged', false, huge.length]);
    const older20 = Array.from({ length: 20 }, () => ({ t: 'lessons', k: L, g: 'row', at: S.isoOf(w.sim.now), v: { content: 'older' } }));
    const full = masterPush(w.master.db, { ...base, device: w.sim.rng.uuid(), lines: older20 }, later).answers, sent = full.filter(a => a.row).length;
    check('...an answer full of the master\'s rows leaves the lines after it unjudged, to go again',
        [sent > 1 && sent < 20, full.slice(sent).every(a => a.s === 'refused' && HELD_REASONS.includes(a.reason))], [true, true]);
    const alone = one({ t: 'nodes', k: held, v: { title: huge } });
    check('...and one over its column\'s limit is refused for that column',
        [alone?.length, alone?.[0]?.s, alone?.[0]?.reason, alone?.[0]?.column], [1, 'refused', 'bad_value', 'title']);
    w.close();
}

// ============================================================================
console.log('--- declarations ---');
{
    const src = readFileSync(new URL('../server/softDelete.js', import.meta.url), 'utf8');
    const from = src.indexOf('const SUBTREE'), to = src.indexOf('};', src.indexOf('const TAKES')) + 2;
    const theirs = new Function(`${src.slice(from, to)}; return TAKES;`)();
    check('the master\'s TAKES is softDelete.js TAKES', JSON.stringify(TAKES), JSON.stringify(theirs));

    // A plain library: sync on, a round, sync off.
    const db = new Database(template);
    enableSync(db);
    const w = world({ desktops: 0 });
    await syncRound(db, w.net, { now: w.sim.now });
    disableSync(db);
    check('turning sync off drops every table a round added',
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'sync_%'").pluck().all(), []);
    db.close();
    w.close();
}

// ============================================================================
console.log('--- cards: ratings, undos and counters ---');
/** A rating of card `C` on `c` now: its review row and its schedule. Returns the review row's uuid. */
function rateOn(c, C, { rating = 3, stability = 6 } = {}) {
    return c.stamp(() => {
        const R = c.sim.rng.uuid();
        const id = idOf(c, 'flashcards', C);
        c.run(`INSERT INTO review_log (uuid, card_id, reviewed_at, rating, state_before, elapsed_days, scheduled_days, stability_before, difficulty_before, stability_after, difficulty_after)
            VALUES (?, ?, ?, ?, 2, 1, 3, 1, 5, ?, 5)`, R, id, c.iso(), rating, stability);
        c.run(`UPDATE flashcards SET state = 2, stability = ?, fsrs_difficulty = 5, review_count = review_count + 1,
            lapses = lapses + ?, last_reviewed = ?, next_review = ? WHERE id = ?`,
        stability, rating === 1 ? 1 : 0, c.iso(), S.isoOf(c.time() + stability * 24 * S.HOUR), id);
        return R;
    });
}
/** Undo of review row `R` on `c`: the row goes, the schedule goes back to `was`, and an `undo` event is written. */
function undoOn(c, R, was) {
    c.stamp(() => {
        const r = c.one('SELECT id, card_id, rating FROM review_log WHERE uuid = ?', R);
        c.run('DELETE FROM review_log WHERE id = ?', r.id);
        c.run(`UPDATE flashcards SET state = ?, stability = ?, fsrs_difficulty = ?, last_reviewed = ?, next_review = ?,
            review_count = MAX(0, review_count - 1), lapses = MAX(0, lapses - ?) WHERE id = ?`,
        was.state, was.stability, was.fsrs_difficulty, was.last_reviewed, was.next_review, r.rating === 1 ? 1 : 0, r.card_id);
        c.run("INSERT INTO schedule_events (uuid, card_id, kind, schedule, review_uuid, created_at) VALUES (?, ?, 'undo', ?, ?, ?)",
            c.sim.rng.uuid(), r.card_id, JSON.stringify(was), R, c.iso());
    });
}
const cardOn = (c, C) => c.one('SELECT state, stability, fsrs_difficulty, last_reviewed, next_review, review_count, lapses FROM flashcards WHERE uuid = ?', C);
const reviewsOn = (c, C) => c.all('SELECT r.uuid FROM review_log r JOIN flashcards f ON f.id = r.card_id WHERE f.uuid = ? ORDER BY r.uuid', C).map(r => r.uuid);
{
    // Both rated the same card while apart: the later rating's schedule
    // stands, both ratings stay, and the counters add up.
    const w = world();
    const [d1, d2] = w.ds;
    const { C } = course(d1);
    await w.settle();
    w.later(); const R2 = rateOn(d2, C, { rating: 3, stability: 6 });
    w.later(); const R1 = rateOn(d1, C, { rating: 1, stability: 2 });
    const d1Card = cardOn(d1, C);
    await w.sync(d2); await w.sync(d1);
    check('both rated apart: settled', await w.settle(), true);
    check('...every copy reads the same', w.same(), [0, 0]);
    const m = cardOn(w.master, C);
    check('...the later rating\'s schedule stands', [m.stability, m.last_reviewed, m.next_review], [d1Card.stability, d1Card.last_reviewed, d1Card.next_review]);
    check('...review_count and lapses are added up', [m.review_count, m.lapses], [2, 1]);
    check('...both ratings stay in the history', reviewsOn(w.master, C), [R1, R2].sort());
    check('...the earlier rating is not kept as a lost version', [...kept(d1), ...kept(d2)].filter(k => k.tbl === 'flashcards').length, 0);
    w.close();
}
{
    // The same, the earlier rating arriving last.
    const w = world();
    const [d1, d2] = w.ds;
    const { C } = course(d1);
    await w.settle();
    w.later(); rateOn(d2, C, { stability: 6 });
    w.later(); rateOn(d1, C, { stability: 9 });
    await w.sync(d1); await w.sync(d2);
    await w.settle();
    const m = cardOn(w.master, C);
    check('the earlier rating arriving last moves no schedule, its count adds', [m.stability, m.review_count, w.same()], [9, 2, [0, 0]]);
    w.close();
}
{
    // A late undo: rated on one copy, rated again on the other, then the first
    // rating undone before its copy heard of the second.
    const w = world();
    const [d1, d2] = w.ds;
    const { C } = course(d1);
    await w.settle();
    const was = cardOn(d1, C);
    w.later(); const R1 = rateOn(d1, C, { stability: 4 });
    await w.settle();
    w.later(); const R2 = rateOn(d2, C, { stability: 7 });
    const d2Card = cardOn(d2, C);
    await w.sync(d2);
    w.later(); undoOn(d1, R1, { state: was.state, stability: was.stability, fsrs_difficulty: was.fsrs_difficulty, last_reviewed: was.last_reviewed, next_review: was.next_review });
    await w.sync(d1);
    check('a late undo: settled', await w.settle(), true);
    const m = cardOn(w.master, C);
    check('...its review row is gone, the other rating stays', reviewsOn(w.master, C), [R2]);
    check('...the schedule of the other rating stands', [m.stability, m.last_reviewed], [d2Card.stability, d2Card.last_reviewed]);
    check('...the counter loses the one undone rating', m.review_count, 1);
    check('...the undo event travels', w.master.all("SELECT review_uuid FROM schedule_events WHERE kind = 'undo'").map(r => r.review_uuid), [R1]);
    check('...every copy reads the same', w.same(), [0, 0]);
    w.close();
}
{
    // An undo with no rival puts the schedule back everywhere.
    const w = world();
    const [d1, d2] = w.ds;
    const { C } = course(d1);
    await w.settle();
    const was = cardOn(d1, C);
    w.later(); const R1 = rateOn(d1, C, { stability: 4 });
    await w.settle();
    w.later(); undoOn(d1, R1, { state: was.state, stability: was.stability, fsrs_difficulty: was.fsrs_difficulty, last_reviewed: was.last_reviewed, next_review: was.next_review });
    await w.settle();
    const m = cardOn(w.master, C);
    check('an undo nobody raced: the schedule and count go back on every copy', [m.stability, m.last_reviewed, m.review_count, reviewsOn(d2, C), w.same()],
        [was.stability, was.last_reviewed, 0, [], [0, 0]]);
    // A copy that compares its library before it has the undo sends the schedule from before it: no rating.
    w.later(); const R2 = rateOn(d1, C, { stability: 4 }); await w.settle();
    w.later(); undoOn(d1, R2, was); await w.sync(d1); unrecorded(d2); await w.settle();
    check('...and a compare on another copy does not bring the undone schedule back', [cardOn(w.master, C), w.same()], [was, [0, 0]]);
    w.close();
}
{
    // Schedules the scheduler cannot hold are refused; the bounds alone are
    // checked, never the card's history.
    const w = world();
    const [d1] = w.ds;
    const { C } = course(d1);
    await w.settle();
    const seq = w.master.one("SELECT seq FROM sync_heads WHERE row_key = ?", C).seq;
    const at = S.isoOf(w.sim.now);
    const line = (v, extra = {}) => ({ t: 'flashcards', k: C, g: 'schedule', base: seq, at, v, ...extra });
    const push = (lines) => masterPush(w.master.db, { protocol: WIRE_PROTOCOL, device: d1.device, lines }, { now: w.sim.now }).answers
        .map(a => [a.s, a.reason ?? null, a.column ?? null]);
    check('a stability past the model\'s bound is refused', push([line({ stability: 40000 })]), [['refused', 'bad_value', 'stability']]);
    check('a difficulty outside the model\'s bounds is refused', push([line({ fsrs_difficulty: 0.5 })]), [['refused', 'bad_value', 'fsrs_difficulty']]);
    check('a rating dated two days past the master\'s clock is refused', push([line({ last_reviewed: S.isoOf(w.sim.now + 48 * S.HOUR) })]),
        [['refused', 'too_far_ahead', 'last_reviewed']]);
    check('a schedule line carrying a card\'s text is refused, the text stays', [push([line({ front: 'Changed', stability: 3 })]), w.master.one('SELECT front FROM flashcards WHERE uuid = ?', C).front],
        [[['refused', 'unknown_column', 'front']], 'Front']);
    check('a stability far above anything in the history stands (bounds only)', push([line({ state: 2, stability: 900, last_reviewed: at })]), [['accepted', null, null]]);
    check('counters added: a non-integer is refused', push([line({ review_count: 1 }, { add: { review_count: 0.5 } })]), [['refused', 'bad_value', null]]);
    check('counters added: an unknown counter is refused', push([line({ review_count: 1 }, { add: { stability: 1 } })]), [['refused', 'bad_value', null]]);
    // Each later line its own `at` and revision: the same `at` and base is the same line sent again.
    const count = () => cardOn(w.master, C).review_count;
    const atOf = (s) => S.isoOf(w.sim.now + s * 1000);
    const headSeq = () => w.master.one("SELECT seq FROM sync_heads WHERE tbl = 'flashcards' AND row_key = ?", C).seq;
    check('counters added: three reviews counted', [push([line({ review_count: 3 }, { add: { review_count: 3 }, at: atOf(1) })]), count()],
        [[['accepted', null, null]], 3]);
    check('counters added: taken down past zero, accepted at zero', [push([line({ review_count: 0 }, { add: { review_count: -5 }, at: atOf(2), base: headSeq() })]), count()],
        [[['accepted', null, null]], 0]);
    push([line({ review_count: 1 }, { add: { review_count: 1 }, at: atOf(3), base: headSeq() })]);
    check('counters added: a later line from the same counts at a newer revision counts again', [count(),
        push([line({ review_count: 1 }, { add: { review_count: 1 }, at: atOf(4), base: headSeq() })]), count()],
        [1, [['merged', null, null]], 2]);
    // A line collected, then a second rating within the same millisecond: the
    // second line carries the same `at` and base, but other counts.
    const b5 = headSeq();
    push([line({ review_count: 3 }, { add: { review_count: 1 }, at: atOf(5), base: b5 })]);
    const second = line({ review_count: 4 }, { add: { review_count: 2 }, at: atOf(5), base: b5 });
    check('counters added: a second rating in the same millisecond counts, sent again it counts once',
        [count(), (push([second]), count()), (push([second]), count())], [3, 4, 4]);
    w.close();
}

{
    // A desktop whose clock runs ahead: the master judges its rating at its own
    // clock, then the answer is lost and the line goes again a round later.
    const w = world({ offsets: [0, 30 * MIN] });
    const [d1, d2] = w.ds;
    const { C } = course(d1);
    await w.settle();
    w.later(); rateOn(d2, C);
    let cut = false;
    try { await w.sync(d2, { fault: (p) => { if (p === 'pushed') throw new S.Fault(p); } }); } catch (e) { cut = e instanceof S.Fault; }
    w.later(10 * MIN);
    await w.settle();
    check('a rating sent again from a copy whose clock runs ahead counts once', [cut, cardOn(w.master, C).review_count, w.same()], [true, 1, [0, 0]]);
    w.close();
}

{
    // A push whose answer is lost, then another rating before the line goes
    // again: the first rating is in already, the second counts once.
    const w = world();
    const [d1] = w.ds;
    const { C } = course(d1);
    await w.settle();
    w.later(); rateOn(d1, C);
    try { await w.sync(d1, { fault: (p) => { if (p === 'pushed') throw new S.Fault(p); } }); } catch (e) { if (!(e instanceof S.Fault)) throw e; }
    w.later(); rateOn(d1, C);
    await w.settle();
    check('a rating after a push whose answer was lost: two ratings count two', [cardOn(w.master, C).review_count, reviewsOn(w.master, C).length, w.same()], [2, 2, [0, 0]]);
    w.close();
}
{
    // A rating made while the push is out: the line stays, and counts only the new rating.
    const w = world();
    const [d1] = w.ds;
    const { C } = course(d1);
    await w.settle();
    w.later(); rateOn(d1, C);
    let rated = false;
    const during = { ...w.net, push: (req) => {
        const res = w.net.push(req);
        if (!rated) { rated = true; w.later(); rateOn(d1, C); }
        return res;
    } };
    await syncRound(d1.db, during, { now: d1.time() });
    await w.settle();
    check('a rating made while the push was out: two ratings count two', [rated, cardOn(w.master, C).review_count, reviewsOn(w.master, C).length, w.same()], [true, 2, 2, [0, 0]]);
    w.close();
}
{
    // A rating still waiting here while a pull moves the card's revision on;
    // the master then merges it (a later rating stands there) and counts it;
    // another rating made before the master's row is applied here counts once.
    const w = world({ offsets: [0, 30 * MIN] });
    const [d1, d2] = w.ds;
    const { C } = course(d1);
    await w.settle();
    w.later(); rateOn(d2, C);
    await w.sync(d2);
    let rated = 0;
    const rateDuringPull = { ...w.net, pull: (req) => {
        if (rated < 2) { rated++; w.later(); rateOn(d1, C); }
        return w.net.pull(req);
    } };
    await syncRound(d1.db, rateDuringPull, { now: d1.time() });
    await syncRound(d1.db, rateDuringPull, { now: d1.time() });
    await w.settle();
    check('a merged rating, then another before the master\'s row lands: three ratings count three',
        [rated, cardOn(w.master, C).review_count, reviewsOn(w.master, C).length, w.same()], [2, 3, 3, [0, 0]]);
    w.close();
}
{
    // An edit of the schedule that is no rating (the same last_reviewed) goes by its time.
    const w = world();
    const [d1, d2] = w.ds;
    const { C } = course(d1);
    w.later(); rateOn(d1, C);
    await w.settle();
    w.later(); d2.stamp(() => d2.run('UPDATE flashcards SET next_review = ? WHERE uuid = ?', S.isoOf(w.sim.now + 50 * 24 * S.HOUR), C));
    w.later(); d1.stamp(() => d1.run('UPDATE flashcards SET next_review = ? WHERE uuid = ?', S.isoOf(w.sim.now + 90 * 24 * S.HOUR), C));
    const later = cardOn(d1, C).next_review;
    await w.sync(d2); await w.sync(d1);
    await w.settle();
    check('two schedule edits with no rating: the later stands', [cardOn(w.master, C).next_review, w.same()], [later, [0, 0]]);
    w.close();
}

// ============================================================================
console.log('--- topic estimates: answers, claims and head starts ---');
const estimateOn = (c, X) => c.one('SELECT m.* FROM node_mastery m JOIN nodes n ON n.id = m.node_id WHERE n.uuid = ?', X) ?? null;
const answer = (c, X, score = 1, total = 1) => c.stamp(() => S.answerHere(c, idOf(c, 'nodes', X), score, total));
const pushAs = (w, d, lines) => masterPush(w.master.db, { protocol: WIRE_PROTOCOL, device: d.device, lines }, { now: w.sim.now }).answers
    .map(a => [a.s, a.reason ?? null, a.column ?? null]);
{
    // An answer on one desktop: the master folds it; every copy shows the master's.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(); answer(d1, X, 1, 1);
    const own = estimateOn(d1, X);
    check('an answer on one desktop: settled', await w.settle(), true);
    const m = estimateOn(w.master, X);
    check('...the master folds it with the same numbers', [m.mastery_score, m.total_attempts, m.correct_attempts], [own.mastery_score, 1, 1]);
    check('...every copy shows the master\'s estimate', [S.estimatesOff(w.master, d1), S.estimatesOff(w.master, d2)], [[], []]);
    check('...named by its topic\'s uuid on every copy', [w.master, d1, d2].map(c => c.one('SELECT m.uuid FROM node_mastery m JOIN nodes n ON n.id = m.node_id WHERE n.uuid = ?', X)?.uuid), [X, X, X]);
    w.close();
}
{
    // Two desktops answer the same topic apart: each answer is folded once.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(); answer(d1, X, 1, 1);
    w.later(); answer(d2, X, 0, 1);
    w.later(); answer(d2, X, 2, 3);
    await w.sync(d2); await w.sync(d1);
    check('answers given apart: settled', await w.settle(), true);
    const m = estimateOn(w.master, X);
    check('...each folded once: the attempts add up', [m.total_attempts, m.correct_attempts], [5, 3]);
    check('...every copy reads the same', w.same(), [0, 0]);
    w.close();
}
{
    // Answers given offline go up in one push: the master folds them in the
    // order they were answered, not their uuids' order, so the estimate the
    // desktop showed is the one every copy shows after the round. A wrong
    // claim between two of them is stepped between them too.
    const w = world();
    const [d1] = w.ds;
    const { X } = course(d1);
    await w.settle();
    const backwards = ['d', 'c', 'b', 'a'].map((h, i) => `${h}0000000-0000-4000-8000-00000000000${i + 1}`);
    [[0, 1], [0, 1], [1, 1], [1, 1]].forEach(([s, t], i) => {
        w.later(); d1.stamp(() => S.answerHere(d1, idOf(d1, 'nodes', X), s, t, backwards[i]));
    });
    const own = estimateOn(d1, X).mastery_score;
    check('answers sent in one push: settled', await w.settle(), true);
    check('...the master folds them in answer order: the desktop\'s estimate stands', estimateOn(w.master, X).mastery_score, own);
    w.later(); d1.stamp(() => S.answerHere(d1, idOf(d1, 'nodes', X), 1, 1, 'f0000000-0000-4000-8000-000000000005'));
    w.later(); d1.stamp(() => S.claimHere(d1, idOf(d1, 'nodes', X), false, '00000000-0000-4000-8000-000000000006'));
    w.later(); d1.stamp(() => S.answerHere(d1, idOf(d1, 'nodes', X), 1, 1, 'e0000000-0000-4000-8000-000000000007'));
    const mid = estimateOn(d1, X).mastery_score;
    check('a claim between two answers in one push: settled', await w.settle(), true);
    check('...stepped between them on the master too', estimateOn(w.master, X).mastery_score, mid);
    // Answers keep whole seconds: two in one second go up in the order this copy wrote them.
    w.later();
    d1.stamp(() => S.answerHere(d1, idOf(d1, 'nodes', X), 1, 1, 'ff000000-0000-4000-8000-000000000008'));
    d1.stamp(() => S.answerHere(d1, idOf(d1, 'nodes', X), 0, 1, '01000000-0000-4000-8000-000000000009'));
    const sameSecond = estimateOn(d1, X).mastery_score;
    check('two answers in one second: settled', await w.settle(), true);
    check('...folded in the order they were written', estimateOn(w.master, X).mastery_score, sameSecond);
    w.close();
}
{
    // A head start taken, then answers on top, all before the copy syncs: the
    // answers go up first (wire order), and the head start still stands under them.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0.6));
    w.later(); answer(d1, X, 0, 1);
    w.later(); answer(d1, X, 1, 1);
    const own = estimateOn(d1, X);
    check('a head start then answers, offline: settled', await w.settle(), true);
    const m = estimateOn(w.master, X);
    check('...the master keeps the head start and folds the answers on it', [m.placement_prior, m.mastery_score, m.total_attempts, w.same()],
        [0.6, own.mastery_score, 2, [0, 0]]);
    // Withdrawn on one copy after another copy placed it again offline: the
    // withdrawal is later and stands, whichever arrives first.
    const { Y } = { Y: course(d2, 'Second').X };
    await w.settle();
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', Y), 0.4));
    await w.settle();
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', Y), 0.5));
    w.later(); d2.stamp(() => S.seedHere(d2, idOf(d2, 'nodes', Y), 0));
    await w.sync(d2); await w.sync(d1);
    await w.settle();
    check('a head start placed again before a later withdrawal arrives after it: withdrawn everywhere',
        [estimateOn(w.master, Y).placement_prior, estimateOn(d1, Y).mastery_score, w.same()], [null, 0, [0, 0]]);
    w.close();
}
const loseAnswer = async (w, d) => {
    try { await w.sync(d, { fault: (p) => { if (p === 'pushed') throw new S.Fault(p); } }); } catch (e) { if (!(e instanceof S.Fault)) throw e; }
};
{
    // Withdrawn twice: the master keeps the later withdrawal's time even
    // with the seed already empty, so a head start placed between the two
    // and arriving last stays out.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0.4));
    await w.settle();
    w.later(); d2.stamp(() => S.seedHere(d2, idOf(d2, 'nodes', X), 0));
    await w.sync(d2);
    w.later(); d2.stamp(() => S.seedHere(d2, idOf(d2, 'nodes', X), 0.3));
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0.5));
    w.later(); d2.stamp(() => S.seedHere(d2, idOf(d2, 'nodes', X), 0));
    await w.sync(d2); await w.sync(d1);
    await w.settle();
    check('withdrawn twice, a head start placed between arriving last: withdrawn everywhere',
        [estimateOn(w.master, X).placement_prior, estimateOn(d1, X).mastery_score, w.same()], [null, 0, [0, 0]]);
    w.close();
}
{
    // A topic the master holds with no head start and no time: one copy
    // places one; another places and withdraws one later, and its withdrawal
    // arrives first. The master keeps the withdrawal's time, so the earlier
    // head start arriving after it stays out, as it would the other way round.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    // The row comes up with a head start of the other kind only.
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0.2, 'transfer'));
    await w.settle();
    check('a topic with no head start and no time on the master', [estimateOn(w.master, X).placement_prior, estimateOn(w.master, X).placement_at], [null, null]);
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0.4));
    w.later(); d2.stamp(() => S.seedHere(d2, idOf(d2, 'nodes', X), 0.3));
    w.later(); d2.stamp(() => S.seedHere(d2, idOf(d2, 'nodes', X), 0));
    await w.sync(d2); await w.sync(d1);
    await w.settle();
    check('...a later withdrawal arriving before an earlier head start: withdrawn everywhere',
        [estimateOn(w.master, X).placement_prior, estimateOn(d1, X).mastery_score, w.same()], [null, 0.2, [0, 0]]);
    w.close();
}
for (const [withdrawnFirst, gap] of [[true, MIN], [false, MIN], [true, 100], [false, 100]]) {
    // No copy has an estimate row for the topic yet: one places a head start;
    // another places and withdraws one later, so its first line for the row
    // carries the withdrawal. The withdrawal keeps its time on the copy and
    // stands on the master, whichever arrives first; also when all three
    // fall within one second (100 ms apart).
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    check(`no estimate row anywhere yet (${withdrawnFirst ? 'withdrawal' : 'head start'} first, ${gap} ms apart)`,
        [w.master, d1, d2].map(c => c.one('SELECT 1 AS x FROM node_mastery WHERE node_id = ?', idOf(c, 'nodes', X)) ?? null), [null, null, null]);
    w.later(gap === MIN ? MIN : 1000 - (w.sim.now % 1000) + 100); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0.4));
    w.later(gap); d2.stamp(() => S.seedHere(d2, idOf(d2, 'nodes', X), 0.3));
    w.later(gap); d2.stamp(() => S.seedHere(d2, idOf(d2, 'nodes', X), 0));
    if (withdrawnFirst) { await w.sync(d2); await w.sync(d1); } else { await w.sync(d1); await w.sync(d2); }
    await w.settle();
    check('...a head start placed and withdrawn before its row first syncs: withdrawn everywhere',
        [estimateOn(w.master, X).placement_prior, estimateOn(d1, X).mastery_score, w.same()], [null, 0, [0, 0]]);
    w.close();
}
{
    // A head start sent again (its answer lost) after another copy answered
    // on top of it and made a right claim: the same seed changes nothing, so
    // the claim's step stands.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0.1));
    await loseAnswer(w, d1);
    await w.sync(d2);
    w.later(); answer(d2, X, 1, 1);
    w.later(); d2.stamp(() => S.claimHere(d2, idOf(d2, 'nodes', X), true));
    await w.sync(d2);
    const own = estimateOn(d2, X).mastery_score;
    check('a head start sent again after answers and a right claim on another copy: settled', await w.settle(), true);
    check('...the claim\'s step stands on the master and every copy',
        [estimateOn(w.master, X).mastery_score, estimateOn(d1, X).mastery_score, w.same()], [own, own, [0, 0]]);
    w.close();
}
for (const [first, lose] of [[0, false], [1, false], [0, true], [1, true]]) {
    // Two copies each flush card ratings into an observation, over reviews
    // both hold: each review counts once on the master, whichever comes first,
    // and when the later one's answer is lost and its line goes again.
    const w = world();
    const [d1, d2] = w.ds;
    const { X, C } = course(d1);
    await w.settle();
    w.later(); const R1 = rateOn(d1, C, { rating: 3 });
    w.later(); const R2 = rateOn(d1, C, { rating: 1 });
    w.later(); const R3 = rateOn(d1, C, { rating: 3 });
    await w.settle();
    w.later(); const E1 = d1.stamp(() => S.cardsHere(d1, idOf(d1, 'nodes', X), [R1, R2, R3]));
    w.later(); const R4 = rateOn(d2, C, { rating: 3 });
    w.later(); const E2 = d2.stamp(() => S.cardsHere(d2, idOf(d2, 'nodes', X), [R1, R2, R3, R4]));
    const [one, two] = first ? [d2, d1] : [d1, d2];
    await w.sync(one);
    if (lose) await loseAnswer(w, two); else await w.sync(two);
    check(`card observations over the same reviews (${first ? 'the wider' : 'the narrower'} first${lose ? ', the later answer lost' : ''}): settled`, await w.settle(), true);
    const m = estimateOn(w.master, X);
    check('...each review counted once on the master', [m.total_attempts, m.correct_attempts], [4, 3]);
    const rowOn = (c, E) => { const e = c.one('SELECT score, total, metadata FROM mastery_evidence WHERE uuid = ?', E); return e ? [e.score, e.total, JSON.parse(e.metadata).reviews] : null; };
    const want = first ? [[3, 4, [R1, R2, R3, R4]], null] : [[2, 3, [R1, R2, R3]], [1, 1, [R4]]];
    check('...the later one keeps only its own reviews, on every copy',
        [w.master, d1, d2].map(c => [rowOn(c, first ? E2 : E1), rowOn(c, first ? E1 : E2)]), [want, want, want]);
    check('...every copy reads the same', [w.same(), S.estimatesOff(w.master, d1), S.estimatesOff(w.master, d2)], [[0, 0], [], []]);
    w.close();
}
{
    // A card report takes a rating out of an observation the master trimmed,
    // while the answer to its push was lost: the edit goes with the line sent
    // again, and the reported rating counts nowhere.
    const w = world();
    const [d1, d2] = w.ds;
    const { X, C } = course(d1);
    await w.settle();
    const R = [3, 1, 3].map(rating => { w.later(); return rateOn(d1, C, { rating }); });
    await w.settle();
    w.later(); d1.stamp(() => S.cardsHere(d1, idOf(d1, 'nodes', X), R));
    w.later(); const R4 = rateOn(d2, C, { rating: 3 });
    w.later(); const E2 = d2.stamp(() => S.cardsHere(d2, idOf(d2, 'nodes', X), [...R, R4]));
    await w.sync(d1);
    await loseAnswer(w, d2);
    w.later(); d2.stamp(() => {
        d2.run('UPDATE mastery_evidence SET score = score - 1, total = total - 1 WHERE uuid = ?', E2);
        S.rebuildHere(d2, idOf(d2, 'nodes', X), -1, -1);
    });
    check('a card report on an observation trimmed while its answer was lost: settled', await w.settle(), true);
    const m = estimateOn(w.master, X);
    check('...the reported rating counts nowhere, every copy the same',
        [m.total_attempts, m.correct_attempts, [w.master, d1, d2].map(c => c.one('SELECT COUNT(*) AS n FROM mastery_evidence WHERE uuid = ?', E2).n), w.same()],
        [3, 2, [0, 0, 0], [0, 0]]);
    w.close();
}
{
    // Reviews the master never got (undone before they travelled): the
    // kept ones take their share of what was right.
    const w = world();
    const [d1] = w.ds;
    const { X } = course(d1);
    await w.settle();
    const at = S.isoOf(w.sim.now);
    const [A, B, U1, U2] = [0, 1, 2, 3].map(() => w.sim.rng.uuid());
    const cards = (score, reviews) => ({ t: 'mastery_evidence', k: w.sim.rng.uuid(), g: 'new', base: null, at,
        v: { node_id: X, evidence_type: 'flashcard', score, total: reviews.length, created_at: at, metadata: JSON.stringify({ source: 'review', reviews }) } });
    const late = cards(2, [A, U1, U2]);
    check('a card observation whose reviews are not here, partly counted already',
        pushAs(w, d1, [cards(1, [A, B]), late]).map(a => a[0]), ['accepted', 'merged']);
    const e = w.master.one('SELECT score, total, metadata FROM mastery_evidence WHERE uuid = ?', late.k);
    check('...keeps the rest, right in proportion, whole', [e.score, e.total, JSON.parse(e.metadata).reviews, estimateOn(w.master, X).total_attempts], [1, 2, [U1, U2], 4]);
    w.close();
}
{
    // The push goes through but its answer is lost: sent again, folded once.
    const w = world();
    const [d1] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(); answer(d1, X, 1, 1);
    try { await w.sync(d1, { fault: (p) => { if (p === 'pushed') throw new S.Fault(p); } }); } catch (e) { if (!(e instanceof S.Fault)) throw e; }
    const lines = d1.one("SELECT COUNT(*) AS n FROM sync_changes WHERE tbl = 'mastery_evidence'").n;
    await w.settle();
    check('an answer whose push was answered into the void: its line went again, folded once',
        [lines, estimateOn(w.master, X).total_attempts, w.same()], [1, 1, [0, 0]]);
    w.close();
}
{
    // A copy's answers are held (the master asks for an update): it shows its
    // own estimate, the master's waits, then the master's once they are folded.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(); answer(d1, X, 1, 1);
    w.later(); answer(d2, X, 0, 1);
    await w.sync(d2);
    const own = estimateOn(d1, X);
    const held = { ...w.net, push: (req) => ({ answers: req.lines.map(() => ({ s: 'refused', reason: 'update_needed' })), head: null }) };
    const r = await syncRound(d1.db, held, { now: d1.time() });
    check('answers held: the copy shows its own estimate, the master\'s waits in its inbox',
        [r.held > 0, estimateOn(d1, X).mastery_score === own.mastery_score, estimateOn(d1, X).total_attempts,
            d1.one("SELECT COUNT(*) AS n FROM sync_inbox WHERE tbl = 'node_mastery'").n], [true, true, 1, 1]);
    check('...sent at last: settled', await w.settle(), true);
    check('...the master\'s estimate, both answers in it, on every copy', [estimateOn(d1, X).total_attempts, w.same()], [2, [0, 0]]);
    w.close();
}
{
    // A head start on an unmeasured topic travels; on a topic another copy
    // measured meanwhile it stands nowhere.
    const w = world();
    const [d1, d2] = w.ds;
    const { X, Y } = course(d1);
    await w.settle();
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0.6));
    await w.settle();
    check('a head start on an unmeasured topic: every copy starts there', [estimateOn(w.master, X).mastery_score, estimateOn(d2, X).placement_prior, w.same()], [0.6, 0.6, [0, 0]]);
    w.later(); answer(d1, Y, 1, 1);
    w.later(); d2.stamp(() => S.seedHere(d2, idOf(d2, 'nodes', Y), 0.7));
    await w.sync(d1); await w.sync(d2);
    await w.settle();
    const m = estimateOn(w.master, Y);
    check('...a head start for a topic measured elsewhere meanwhile is not written', [m.placement_prior, m.total_attempts, w.same()], [null, 1, [0, 0]]);
    w.close();
}
for (const coarseToo of [false, true]) {
    // Within one second: an answer whose time keeps its milliseconds (.100)
    // and a head start placed on another copy at .200. The head start came
    // after the answer, so it stands nowhere; also when another answer of
    // that second keeps the whole second only (CURRENT_TIMESTAMP) and sorts first.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(1000 - (w.sim.now % 1000) + 100);
    if (coarseToo) answer(d1, X, 1, 1);
    answer(d1, X, 1, 1);
    const iso = S.isoOf(w.sim.now);
    const coarse = iso.replace('T', ' ').slice(0, 19);
    const rows = d1.all('SELECT id FROM mastery_evidence WHERE node_id = ? ORDER BY id', idOf(d1, 'nodes', X)).map(r => r.id);
    d1.stamp(() => rows.forEach((id, i) => d1.run('UPDATE mastery_evidence SET created_at = ? WHERE id = ?',
        i === rows.length - 1 ? iso : coarse, id)));
    w.later(100); d2.stamp(() => S.seedHere(d2, idOf(d2, 'nodes', X), 0.7));
    await w.sync(d1); await w.sync(d2);
    await w.settle();
    const m = estimateOn(w.master, X);
    check(`a head start placed 100 ms after an answer timed to the millisecond is not written${coarseToo ? ' (a whole-second answer too)' : ''}`,
        [iso.slice(-5), m.placement_prior, m.total_attempts, w.same()], ['.100Z', null, rows.length, [0, 0]]);
    w.close();
}
for (const fractions of [['.1236Z'], ['.1236Z', '.1244Z'], ['.1244Z', '.1236Z']]) {
    // Answer times finer than a millisecond (a synced time keeps what it was
    // sent with): SQLite's julianday rounds both to .124, a reading truncates
    // them to 123 and 124 ms. A head start at .124 came after the .1236 answer,
    // whichever of the two reached the master first.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(1000 - (w.sim.now % 1000) + 124);
    const second = S.isoOf(w.sim.now).slice(0, 19);
    d2.stamp(() => S.seedHere(d2, idOf(d2, 'nodes', X), 0.7));
    const placed = S.isoOf(w.sim.now).slice(-5);
    for (const fraction of fractions) {
        answer(d1, X, 1, 1);
        const id = d1.one('SELECT MAX(id) AS id FROM mastery_evidence WHERE node_id = ?', idOf(d1, 'nodes', X)).id;
        d1.stamp(() => d1.run('UPDATE mastery_evidence SET created_at = ? WHERE id = ?', second + fraction, id));
        await w.sync(d1);
    }
    const stored = w.master.all('SELECT created_at FROM mastery_evidence WHERE node_id = ? ORDER BY rowid', idOf(w.master, 'nodes', X))
        .map(r => r.created_at.slice(-6));
    await w.sync(d2);
    await w.settle();
    const m = estimateOn(w.master, X);
    check(`a head start at .124 after answers reaching the master as ${fractions.join(', ')} is not written`,
        [placed, stored, m.placement_prior, m.total_attempts, w.same()], ['.124Z', fractions, null, fractions.length, [0, 0]]);
    w.close();
}
{
    // Withdrawn on one copy, placed again later on another: the later stands,
    // whatever order they arrive in.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0.4));
    await w.settle();
    w.later(); d2.stamp(() => S.seedHere(d2, idOf(d2, 'nodes', X), 0));
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0.6));
    await w.sync(d1); await w.sync(d2);
    await w.settle();
    check('a head start withdrawn before another copy placed it again: the later stands',
        [estimateOn(w.master, X).placement_prior, estimateOn(d2, X).mastery_score, w.same()], [0.6, 0.6, [0, 0]]);
    w.later(); d2.stamp(() => S.seedHere(d2, idOf(d2, 'nodes', X), 0));
    await w.settle();
    check('...withdrawn after it: withdrawn everywhere', [estimateOn(w.master, X).placement_prior, estimateOn(d1, X).mastery_score, w.same()], [null, 0, [0, 0]]);
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0.5)); await w.settle();
    w.later(); d2.stamp(() => unrecorded(d2, () => S.seedHere(d2, idOf(d2, 'nodes', X), 0))); await w.settle();
    check('...withdrawn while no line was written: withdrawn everywhere', [estimateOn(w.master, X).placement_prior, estimateOn(d1, X).mastery_score, w.same()], [null, 0, [0, 0]]);
    const numbered = logCount(w); w.later(); unrecorded(d2, () => d2.run("UPDATE node_mastery SET placement_at = replace(placement_at, 'Z', '6Z') WHERE placement_prior IS NULL")); await w.settle();
    check('...and a compare with nothing to say about it, its time kept finer than a millisecond, numbers nothing', logCount(w) - numbered, 0);
    for (const time of ['2026-09-01', '1969-12-31 23:59:59', '12:00']) {
        w.later(); unrecorded(d2, () => d2.run('UPDATE node_mastery SET placement_at = ? WHERE placement_prior IS NULL', time));
        const sent = await w.sync(d2);
        check(`...nor is a withdrawal whose time is "${time}" sent to be refused`, [sent.refused, kept(d2).map(k => k.detail)], [0, []]);
    }
    w.later(); await w.sync(d1);
    unrecorded(d2, () => d2.run('UPDATE node_mastery SET placement_prior = 0.3, placement_at = NULL')); await w.settle();
    check('a head start with no time does not undo a dated withdrawal', [estimateOn(w.master, X).placement_prior, w.same()], [null, [0, 0]]);
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0.5)); await w.settle();
    unrecorded(d2, () => d2.run('UPDATE node_mastery SET placement_prior = 0.3, placement_at = NULL')); await w.settle();
    check('...nor take the place of a dated head start', [estimateOn(w.master, X).placement_prior, estimateOn(d1, X).mastery_score, w.same()], [0.5, 0.5, [0, 0]]);
    // Within one second: withdrawn at .100 on one copy, placed again at .200 on
    // the other, the withdrawal arriving first. The later head start stands.
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0.4));
    await w.settle();
    w.later(1000 - (w.sim.now % 1000) + 100); d2.stamp(() => S.seedHere(d2, idOf(d2, 'nodes', X), 0));
    w.later(100); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0.7));
    await w.sync(d2); await w.sync(d1);
    await w.settle();
    check('...withdrawn, then placed again later in the same second: the later stands',
        [estimateOn(w.master, X).placement_prior, estimateOn(d2, X).mastery_score, w.same()], [0.7, 0.7, [0, 0]]);
    w.close();
}
{
    // An answer whose time comes in ISO form ('...Z'): the estimate's decay
    // timer is kept in SQLite's form, which decayedMastery and fading.js read.
    const w = world();
    const [d1] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(); answer(d1, X, 1, 1);
    const iso = S.isoOf(w.sim.now).replace(/\.\d{3}Z$/, 'Z');
    d1.stamp(() => d1.run('UPDATE mastery_evidence SET created_at = ? WHERE node_id = ?', iso, idOf(d1, 'nodes', X)));
    await w.settle();
    const at = estimateOn(w.master, X).last_updated;
    // As mastery.js decayedMastery reads it (that module opens the app's library when loaded).
    const decayReads = (s) => Number.isFinite(new Date(s.replace(' ', 'T') + 'Z').getTime());
    check('an answer timed in ISO form: the decay timer is kept in SQLite\'s form',
        [at, decayReads(at)], [iso.replace('T', ' ').slice(0, 19), true]);
    w.close();
}
{
    // A claim travels as a row; the master takes its step once.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(); d1.stamp(() => S.claimHere(d1, idOf(d1, 'nodes', X), true));
    const own = estimateOn(d1, X).mastery_score;
    await w.settle();
    check('a right claim on an unmeasured topic: the master takes the same step', [own > 0, estimateOn(w.master, X).mastery_score, w.same()], [true, own, [0, 0]]);
    // Its lift falls away here when a head start is withdrawn: nothing of the
    // row goes up, and this copy takes the master's word back.
    w.later(); d1.stamp(() => S.seedHere(d1, idOf(d1, 'nodes', X), 0));
    const at = w.pushes.length;
    await w.settle();
    const asked = w.pushes.slice(at).flatMap(p => p.lines).filter(l => l.t === 'node_mastery');
    check('...an estimate moved here by itself asks for the master\'s with an empty line, and takes it',
        [asked.map(l => [l.g, l.v]), estimateOn(d1, X).mastery_score, w.same()], [[['row', {}]], own, [0, 0]]);
    w.close();
}
{
    // An answer taken out (an item report) replays its topic on the master.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(); answer(d1, X, 1, 1);
    w.later(); const E = answer(d1, X, 0, 2);
    await w.settle();
    w.later(); d1.stamp(() => {
        const e = d1.one('SELECT id, node_id, score, total FROM mastery_evidence WHERE uuid = ?', E);
        d1.run('DELETE FROM mastery_evidence WHERE id = ?', e.id);
        S.rebuildHere(d1, e.node_id, -e.score, -e.total);
    });
    await w.settle();
    const m = estimateOn(w.master, X);
    check('an answer taken out: the master replays the topic from what is left', [m.total_attempts, m.correct_attempts, m.mastery_score, w.same()],
        [1, 1, estimateOn(d1, X).mastery_score, [0, 0]]);
    w.close();
}
{
    // A claim marked on an answer later taken out: its mark passes to the
    // answer before it by time, the same row on every copy, whatever order
    // each copy got its answers in.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(); const A1 = answer(d2, X, 1, 1);
    w.later(); const A2 = answer(d1, X, 0, 1);
    await w.sync(d1); await w.sync(d2); await w.sync(d1);
    w.later(); const K = d1.stamp(() => S.claimHere(d1, idOf(d1, 'nodes', X), false));
    await w.settle();
    w.later(); d2.stamp(() => {
        const e = d2.one('SELECT id, node_id, score, total FROM mastery_evidence WHERE uuid = ?', A2);
        d2.run('DELETE FROM mastery_evidence WHERE id = ?', e.id);
        S.rebuildHere(d2, e.node_id, -e.score, -e.total);
    });
    await w.settle();
    const markOn = (c) => c.one('SELECT e.uuid FROM mastery_claims k JOIN mastery_evidence e ON e.id = k.evidence_mark WHERE k.uuid = ?', K)?.uuid ?? null;
    check('a claim\'s marked answer taken out: the mark passes to the answer before it, on every copy',
        [markOn(w.master), markOn(d1), markOn(d2), w.same()], [A1, A1, A1, [0, 0]]);
    w.close();
}
for (const lose of [false, true]) {
    // A wrong claim made on a copy that had not seen the topic answered: the
    // master lowers its own estimate, and the claim row says so on every copy,
    // also when the answer to its push is lost and the line goes again.
    const w = world();
    const [d1, d2] = w.ds;
    const { X } = course(d1);
    await w.settle();
    w.later(); answer(d1, X, 2, 2);
    await w.sync(d1);
    const was = estimateOn(w.master, X).mastery_score;
    w.later(); const K = d2.stamp(() => S.claimHere(d2, idOf(d2, 'nodes', X), false));
    const own = d2.one('SELECT mastery_before, mastery_after FROM mastery_claims WHERE uuid = ?', K);
    if (lose) await loseAnswer(w, d2);
    await w.settle();
    const now = estimateOn(w.master, X).mastery_score;
    const rowOf = (c) => { const k = c.one('SELECT mastery_before, mastery_after FROM mastery_claims WHERE uuid = ?', K); return [k.mastery_before, k.mastery_after]; };
    check(`a wrong claim from a copy with no estimate${lose ? ', its answer lost' : ''}: the master lowers its own`,
        [own.mastery_before, now < was], [null, true]);
    check('...and the claim row records the master\'s step, on every copy', [rowOf(w.master), rowOf(d1), rowOf(d2), w.same()],
        [[was, now], [was, now], [was, now], [0, 0]]);
    w.close();
}
{
    // A claim marked on a card observation the master drops (another copy's
    // counts its reviews): marked on the topic's answer before it, kept everywhere.
    const w = world();
    const [d1, d2] = w.ds;
    const { X, C } = course(d1);
    await w.settle();
    const R = [3, 1, 3].map(rating => { w.later(); return rateOn(d1, C, { rating }); });
    await w.settle();
    w.later(); const E1 = d1.stamp(() => S.cardsHere(d1, idOf(d1, 'nodes', X), R));
    w.later(); const E2 = d2.stamp(() => S.cardsHere(d2, idOf(d2, 'nodes', X), R));
    w.later(); const K = d2.stamp(() => S.claimHere(d2, idOf(d2, 'nodes', X), false));
    await w.sync(d1);
    await w.settle();
    const markOn = (c) => c.one('SELECT e.uuid FROM mastery_claims k LEFT JOIN mastery_evidence e ON e.id = k.evidence_mark WHERE k.uuid = ?', K)?.uuid ?? 'no claim';
    check('a claim marked on a card observation the master drops: kept, marked on the answer before it, on every copy',
        [[w.master, d1, d2].map(c => c.one('SELECT COUNT(*) AS n FROM mastery_evidence WHERE uuid = ?', E2).n), [w.master, d1, d2].map(markOn)],
        [[0, 0, 0], [E1, E1, E1]]);
    check('...nothing kept as lost, every copy the same', [kept(d2).filter(k => k.tbl === 'mastery_claims').length, w.same()], [0, [0, 0]]);
    w.close();
}
{
    // What a copy may not send about an estimate.
    const w = world();
    const [d1] = w.ds;
    const { X, Y } = course(d1);
    w.later(); answer(d1, X, 1, 1);
    await w.settle();
    const seq = w.master.one('SELECT seq FROM sync_heads WHERE row_key = ? AND tbl = ?', X, 'node_mastery').seq;
    const at = S.isoOf(w.sim.now);
    const line = (g, v, k = X) => ({ t: 'node_mastery', k, g, base: seq, at, v });
    check('a copy\'s score is refused: the estimate is the master\'s', pushAs(w, d1, [line('row', { mastery_score: 0.99 })]), [['refused', 'bad_value', null]]);
    check('...as are its counters', pushAs(w, d1, [line('row', { total_attempts: 40 })]), [['refused', 'bad_value', null]]);
    check('...and a score slipped into a head start', pushAs(w, d1, [line('placement', { placement_prior: 0.5, mastery_score: 0.99 })]), [['refused', 'unknown_column', 'mastery_score']]);
    check('...and one kind\'s columns in the other\'s line', pushAs(w, d1, [line('placement', { transferred_prior: 0.5 })]), [['refused', 'unknown_column', 'transferred_prior']]);
    check('...a head start out of range', pushAs(w, d1, [line('placement', { placement_prior: 2 })]), [['refused', 'bad_value', 'placement_prior']]);
    check('...a gravestone: an estimate goes with its topic', pushAs(w, d1, [{ ...line('gone', undefined) }]).map(a => a[0]), ['refused']);
    check('...an estimate named other than its topic', pushAs(w, d1, [line('new', { node_id: X, mastery_score: 0.5 }, w.sim.rng.uuid())]).map(a => a[0]), ['refused']);
    check('...a head start keyed by one topic that names another', [pushAs(w, d1, [line('new', { node_id: X, placement_prior: 0.5 }, Y)]),
        estimateOn(w.master, Y)?.placement_prior ?? null], [[['refused', 'bad_value', 'node_id']], null]);
    const answerLine = (score, total) => ({ t: 'mastery_evidence', k: w.sim.rng.uuid(), g: 'new', base: null, at,
        v: { node_id: X, evidence_type: 'quiz', score, total, created_at: at, metadata: null } });
    check('an answer of part of a question is refused', pushAs(w, d1, [answerLine(0.5, 5)]), [['refused', 'bad_value', 'score']]);
    check('...as is one with more right than asked', pushAs(w, d1, [answerLine(1e6, 1)]), [['refused', 'bad_value', 'score']]);
    check('...nothing of it written', [estimateOn(w.master, X).mastery_score, estimateOn(w.master, X).total_attempts], [estimateOn(d1, X).mastery_score, 1]);
    w.close();
}

console.log('--- settings the deployment keeps for itself ---');
{
    // The hook is the master's only: it answers while a request is served, so
    // the desktops in this process have none, as a desktop at home.
    const dir = mkdtempSync(join(tmpdir(), 'sync-master-gates-ext-'));
    const file = join(dir, 'extension.mjs');
    writeFileSync(file, `export default { settingRefusal(spec, key) {
        if (!globalThis.__atMaster) return null;
        if (globalThis.__hookBroken) throw new Error('refusal hook broke');
        return (spec.sensitivity === 'ai' && key !== 'ai_web_search') || spec.sensitivity === 'learning' && key.startsWith('desired_retention_') ? 'Set by this site' : null;
    } };\n`);
    await loadExtension(file);
    const atMaster = (fn) => (...args) => {
        globalThis.__atMaster = true;
        try { return fn(...args); } finally { globalThis.__atMaster = false; }
    };
    const w = world();
    const [d1, d2] = w.ds;
    for (const call of ['hello', 'push', 'pull']) w.net[call] = atMaster(w.net[call]);
    const put = (c, key, value) => c.stamp(() => c.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value));
    const get = (c, key) => c.one('SELECT value FROM settings WHERE key = ?', key)?.value ?? null;
    const EFFORT = 'ai_reasoning_effort';

    await w.settle();
    w.later();
    put(d1, EFFORT, 'high');
    put(d1, 'ai_provider_sort', 'price');
    put(d1, 'decay_days', '40');
    await w.settle();
    check('a computer cannot write a setting the deployment refuses; the others still arrive',
        [get(w.master, EFFORT), get(w.master, 'ai_provider_sort'), get(w.master, 'decay_days'), get(d2, 'decay_days')], [null, null, '40', '40']);
    check('...it keeps its own value, nothing waits and nothing is listed as kept',
        [get(d1, EFFORT), get(d1, 'ai_provider_sort'), kept(d1), roundState(d1.db).lines, roundState(d1.db).inbox], ['high', 'price', [], 0, 0]);

    w.later();
    put(w.master, EFFORT, 'low');
    put(w.master, 'decay_days', '50');
    await w.settle();
    check('the deployment\'s own value goes down to no computer, and takes none away',
        [get(d1, EFFORT), get(d2, EFFORT), get(d1, 'decay_days'), get(d2, 'decay_days')], ['high', null, '50', '50']);

    w.later();
    put(d1, EFFORT, 'medium');
    await w.settle();
    check('a later change there stays there too', [get(w.master, EFFORT), get(d1, EFFORT), kept(d1), roundState(d1.db).lines], ['low', 'medium', [], 0]);
    w.later();
    d1.stamp(() => d1.run('DELETE FROM settings WHERE key = ?', EFFORT));
    await w.settle();
    check('removed on a computer, it stays in the deployment\'s library', [get(w.master, EFFORT), get(d1, EFFORT), kept(d1), roundState(d1.db).lines], ['low', null, [], 0]);

    w.later();
    put(d1, EFFORT, 'low');
    await w.settle();
    w.later();
    d1.stamp(() => d1.run('DELETE FROM settings WHERE key = ?', EFFORT));
    const pull = w.net.pull;
    w.net.pull = () => { throw new Error('offline'); };
    try { await w.sync(d1); } catch { /* the push went, the pull did not */ }
    w.net.pull = pull;
    w.later();
    put(d1, EFFORT, 'high');
    await w.settle();
    check('a value set again after a removal whose round was cut short stays', [get(d1, EFFORT), roundState(d1.db).lines, roundState(d1.db).inbox], ['high', 0, 0]);

    // A master of an older version refuses a setting it does not know with the
    // same reason, and does not name it in its hello.
    const hello = w.net.hello;
    w.net.hello = async (req) => { const { settingsKept: _, ...rest } = await hello(req); return rest; };
    w.later();
    put(d1, 'ai_provider_sort', 'latency');
    await w.settle();
    check('a setting refused by a server that does not say it keeps it stays here and is listed as kept, once',
        [get(d1, 'ai_provider_sort'), kept(d1).map(r => [r.tbl, r.reason, r.data.value]), roundState(d1.db).lines, roundState(d1.db).inbox],
        ['latency', [['settings', 'unknown_column', 'latency']], 0, 0]);
    w.later();
    d1.stamp(() => d1.run('DELETE FROM settings WHERE key = ?', 'ai_provider_sort'));
    w.net.pull = () => { throw new Error('offline'); };
    try { await w.sync(d1); } catch { /* the push went, the pull did not */ }
    w.net.pull = pull;
    w.later();
    put(d1, 'ai_provider_sort', 'price');
    await w.settle();
    check('...and one set again after a removal whose round was cut short stays too', [get(d1, 'ai_provider_sort'), roundState(d1.db).lines, roundState(d1.db).inbox], ['price', 0, 0]);
    w.net.hello = hello;
    w.later();
    put(d1, 'ai_provider_sort', 'latency');
    await w.settle();
    check('...and once the server says it keeps the setting, it is no longer listed', [get(d1, 'ai_provider_sort'), kept(d1), roundState(d1.db).lines], ['latency', [], 0]);

    const { P } = course(d1);
    put(d1, `desired_retention_${P}`, '0.85');
    await w.settle();
    check('a course\'s own setting goes with its course: the hook is not asked about it',
        [get(w.master, `desired_retention_${P}`), get(d2, `desired_retention_${P}`)], ['0.85', '0.85']);

    w.later();
    put(d2, EFFORT, 'high');
    put(d2, 'feed_practice', '0');
    d2.run('DELETE FROM sync_rows');
    d2.run("UPDATE sync_meta SET value = '0' WHERE name = 'pulled'");
    d2.run("INSERT INTO sync_meta (name, value) VALUES ('compare:nodes', '1')");
    const swap = await replaceRound(d2.db, w.net, { now: d2.time(), pageRows: 5 });
    check('...and a mark to compare the library it replaced goes with that library', marks(d2), []);
    check('taking the account\'s library in place of this one keeps the computer\'s own value of such a setting, and no other',
        [swap.swapped, get(d2, EFFORT), get(d2, 'feed_practice'), get(d2, 'decay_days')], [true, 'high', null, '50']);

    w.later();
    globalThis.__hookBroken = true;
    put(d1, 'decay_days', '60');
    let broke = null;
    try { await w.sync(d1); } catch (e) { broke = e.message; }
    check('while the hook breaks the round fails: nothing is taken, the change still waits',
        [broke, get(w.master, 'decay_days'), get(d1, 'decay_days'), roundState(d1.db).lines], ['refusal hook broke', '50', '60', 1]);
    globalThis.__hookBroken = false;
    await w.settle();
    check('...and goes up once it works again', [get(w.master, 'decay_days'), get(d2, 'decay_days')], ['60', '60']);

    atMaster(emptyLibrary)(w.master.db);
    check('emptying the deployment\'s library for another keeps the deployment\'s value', [get(w.master, EFFORT), get(w.master, 'decay_days')], ['low', null]);
    w.close();
    rmSync(dir, { recursive: true, force: true });
}

console.log('--- the simulator, a short seeded run ---');
{
    const seeds = Number(process.env.SYNC_SIM_SEEDS || 16), steps = 250;
    if (!Number.isSafeInteger(seeds) || seeds < 1) throw new Error(`SYNC_SIM_SEEDS must be a whole number above 0, not ${process.env.SYNC_SIM_SEEDS}`);
    const t0 = Date.now();
    const r = await S.runSeeds(template, { first: 1, seeds, steps, log: (m) => console.log(m.slice(0, 3000)) });
    const ms = Date.now() - t0;
    check('every seed ends with every copy the same as the master, whole, nothing lost unseen', [r.seeds, r.failed.map(f => f.seed)], [seeds, []]);
    // One seed alone may have no topic for them.
    if (seeds >= 6) check('...and the seeds meet both races: topics dragged into a section as its removal comes, hours studied twice around a restore',
        [r.drags > 0, r.hoursTwice > 0, r.secondNames > 0], [true, true, true]);
    console.log(`  simulator: ${r.seeds} seeds x ${steps} steps, ${r.copies} copies (2 to 4 a seed), ${r.moves} moves, ${r.rounds} rounds `
        + `(${r.faults} cut short), ${r.restores} masters restored, ${r.merged} merged, ${r.refused} refused, ${r.files} files moved, ${(ms / 1000).toFixed(1)} s`);
}

// ---- the size run ---------------------------------------------------------------------
const libraryArg = process.argv.indexOf('--library');
if (libraryArg > 0) sizeRunOn(process.argv[libraryArg + 1], SELF, 'through a master');

finish();

// ---- the size run, its body -----------------------------------------------------------
async function sizeRun(copy, dir) {
    // The process's peak resident memory so far (the round runs without
    // yielding, so a timer could not sample it).
    const peakNow = () => process.resourceUsage().maxRSS * 1024;
    const mb = (n) => `${(n / 1_048_576).toFixed(0)} MB`;
    S.bootLibrary(copy, join(dir, 'vault'));
    const masterFile = join(dir, 'master.db'), emptyFile = join(dir, 'empty.db');
    S.bootLibrary(masterFile, join(dir, 'vault-m'));
    S.bootLibrary(emptyFile, join(dir, 'vault-e'));
    const desk = new Database(copy), master = new Database(masterFile), empty = new Database(emptyFile);
    for (const c of [desk, master, empty]) c.pragma('foreign_keys = ON');
    const { enableMaster } = await import(B + 'syncMaster.js');
    let now = Date.now();
    enableMaster(master, { now });
    enableSync(desk); enableSync(empty);
    const net = {
        hello: (req) => masterHello(master, req, { now }),
        push: (req) => masterPush(master, req, { now }),
        pull: (req) => masterPull(master, req, { now }),
    };
    const cards = desk.prepare('SELECT COUNT(*) AS n FROM flashcards').get().n;
    queueWholeLibrary(desk, { at: new Date(now).toISOString() });
    const startPeak = peakNow();
    let t = performance.now();
    const up = await syncRound(desk, net, { now });
    const upMs = performance.now() - t, upPeak = peakNow();
    now += 1000;
    t = performance.now();
    const down = await syncRound(empty, net, { now });
    const downMs = performance.now() - t, downPeak = peakNow();
    const want = S.wireMap(master);
    const got = S.wireMap(empty), back = S.wireMap(desk);
    const differ = (m, name) => [...[...want].filter(([k, v]) => m.get(k) !== v).map(([k, v]) => `${k}: ${S.columnDiff(v, m.get(k), name)}`),
        ...[...m.keys()].filter(k => !want.has(k)).map(k => `${k}: only on ${name}`)];
    check('the whole library is accepted, nothing refused', [up.refused, up.held, up.waiting], [0, 0, 0]);
    check('an empty desktop pulls every row, and reads the same as the master', [down.waiting, differ(got, 'the new desktop')], [0, []]);
    check('the sending desktop reads the same as the master', differ(back, 'the sender'), []);
    console.log(`  ${cards} cards, ${want.size} rows: push and pull back ${(upMs / 1000).toFixed(1)} s (${up.sent} lines, ${up.pulled} rows back); `
        + `an empty desktop pulls it in ${(downMs / 1000).toFixed(1)} s. Peak memory of the one process holding all three libraries: `
        + `${mb(startPeak)} before, ${mb(upPeak)} after the push, ${mb(downPeak)} after the pull (heap limit 256 MB)`);
    for (const c of [desk, master, empty]) c.close();
    summary();
}
