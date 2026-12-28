// tools/cover-cards-gates.mjs — cards that ask for a covered part of a picture.
//
// Run:  node tools/cover-cards-gates.mjs
//
// One picture with covered parts makes one card per cover number
// (server/pictureCovers.js, server/coverCards.js). Against the REAL routes on a
// scratch library, nothing billed and nothing leaving the machine:
//
//   1. a picture and its covers arrive in one request and make one card per
//      number; a refused request leaves no card and no file;
//   2. an edit keeps the card, schedule and review log of every cover that
//      kept its number, whatever moved; a removed cover's card is in Recently
//      deleted and comes back with its cover on every card of the picture; a
//      new cover never takes a number that was used before;
//   3. an edit in one copy of a course leaves the other copy alone;
//   4. what reads cards as text (the connected-app review, the
//      assistant's view of the screen, the bulk card count) is not handed a
//      card whose question is a picture, or the covered part's name;
//   5. a course file carries the picture, the covers and the credit, and a file
//      without the picture never adds a card that asks nothing nor removes one;
//   6. a card travels in sync with its covers;
//   7. the page's own moves (src/utils/covers.ts): a cover stops at the
//      picture's edge, an outline goes with its box, one picture is one row;
//   8. a picture found in an archive (server/pictureSources.js, the archive
//      stubbed): one of each drawing, its file through this server, its credit
//      on every card, and no card from a picture whose licence is not free;
//   9. the words in any language become searches the archive answers when a
//      model is connected (stubbed), and are searched for as they are without one;
//  10. the real editor in jsdom: a letter typed on a cover goes into its name,
//      and Ctrl+Enter saves.

import { mkdtempSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createCanvas } from '@napi-rs/canvas';
import JSZip from 'jszip';
import { bundleTs } from './lib/bundleTs.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'cover-cards-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra !== '' ? ` — ${(typeof extra === 'string' ? extra : JSON.stringify(extra))?.slice(0, 500)}` : ''}`); }
};
const same = (label, got, want) => ok(label, JSON.stringify(got) === JSON.stringify(want), { got, want });
const section = (s) => console.log(`\n=== ${s} ===`);

const B = new URL('../server/', import.meta.url).href;
const { default: db } = await import(`${B}database.js`);
db.prepare("INSERT INTO settings (key, value) VALUES ('ai_enabled', 'false'), ('ui_language', 'en') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
const { createApp } = await import(`${B}app.js`);
const { MAX_COVER_NUMBER, ankiNumber, coversColumn, cleanCovers, coverBounds, coverState, nextCoverNumber, parseCovers } = await import(`${B}pictureCovers.js`);

const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (method, path, body) => {
    const form = body instanceof FormData;
    const r = await fetch(`${base}${path}`, {
        method, ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body), ...(form ? {} : { headers: { 'content-type': 'application/json' } }) }),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
};
const all = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const count = (sql, ...a) => db.prepare(sql).pluck().get(...a);

/** Every file under the media store. */
const filesIn = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => e.name) : []);
const keptFiles = () => filesIn(scratch).filter(n => /^[a-f0-9]{64}/.test(n)).sort();

/** A real picture of a given size, so the server reads its sides from the bytes. */
const picture = (w = 800, h = 600, ink = '#345') => {
    const c = createCanvas(w, h), g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
    g.fillStyle = ink; g.fillRect(w * 0.1, h * 0.1, w * 0.3, h * 0.3);
    return c.toBuffer('image/png');
};
const box = (n, x, name) => ({ n, kind: 'box', at: [x, 0.1, x + 0.1, 0.2], ...(name ? { name } : {}) });
const send = (nodeId, data, bytes = picture(), filename = 'heart.png') => {
    const f = new FormData();
    if (data !== undefined) f.set('data', typeof data === 'string' ? data : JSON.stringify(data));
    if (bytes) f.set('picture', new Blob([bytes], { type: 'image/png' }), filename);
    return call('POST', `/api/nodes/${nodeId}/covered-pictures`, f);
};

const project = Number(db.prepare("INSERT INTO projects (name) VALUES ('Anatomy')").run().lastInsertRowid);
const insNode = db.prepare('INSERT INTO nodes (project_id, parent_id, title, is_note, position) VALUES (?, ?, ?, ?, ?)');
const sectionNode = Number(insNode.run(project, null, 'Chest', 0, 0).lastInsertRowid);
const topic = Number(insNode.run(project, sectionNode, 'The heart', 0, 0).lastInsertRowid);
const other = Number(insNode.run(project, sectionNode, 'The lungs', 0, 1).lastInsertRowid);
const note = Number(insNode.run(project, sectionNode, 'Reading list', 1, 2).lastInsertRowid);

// ---------------------------------------------------------------------------
section('the shapes');
{
    const [turnedBox] = cleanCovers([{ n: 1, kind: 'box', at: [0.6, 0.4, 0.4, 0.6], angle: -90 }]);
    same('a box drawn from its far corner is the same box, a turn is kept as 0 to 360', turnedBox, { n: 1, kind: 'box', at: [0.4, 0.4, 0.6, 0.6], angle: 270 });
    // On a 200 x 100 picture this box is 40 x 20 px; a quarter turn makes it 20 x 40.
    same('a turned box fills the place its corners reach, in the picture\'s own pixels', coverBounds(turnedBox, 200, 100).map(v => Math.round(v * 1000) / 1000), [0.45, 0.3, 0.55, 0.7]);
    same('what covers nothing is dropped', cleanCovers([
        { n: 1, kind: 'box', at: [0.1, 0.1, 0.1, 0.5] }, { n: 0, kind: 'box', at: [0, 0, 1, 1] }, { n: 1, kind: 'star', at: [0, 0, 1, 1] },
        { n: 1, kind: 'box', at: ['0', 0, 1, 1] }, { n: 1, kind: 'polygon', points: [[0, 0], [1, 1]] }, null,
    ]), []);
    ok('a column that asks for a part it does not hold is no such card', parseCovers('{"ask":3,"shapes":[{"n":1,"kind":"box","at":[0,0,1,1]}]}') === null);
    ok('…nor one that is not JSON', parseCovers('{') === null && parseCovers(null) === null);
    const covers = { ask: 2, hide: 'all' };
    same('hide all: the asked part, the others covered on both sides', [[1, false], [2, false], [1, true], [2, true]].map(([n, f]) => coverState({ n }, covers, f)), ['covered', 'asked', 'covered', 'answer']);
    same('hide one: only the asked part is covered', [[1, false], [2, false], [1, true]].map(([n, f]) => coverState({ n }, { ask: 2, hide: 'one' }, f)), [null, 'asked', null]);
    const twice = { ask: 2, hide: 'all', shapes: [box(1, 0.1), box(2, 0.1), box(3, 0.5)] };
    same('a part two cards ask is not left covered by the other card\'s cover', [false, true].map(f => twice.shapes.map(s => coverState(s, twice, f))), [[null, 'asked', 'covered'], [null, 'answer', 'covered']]);
    const wheel = Array.from({ length: 160 }, (_, i) => [0.5 + 0.4 * Math.cos(i / 80 * Math.PI), 0.5 + 0.4 * Math.sin(i / 80 * Math.PI)]);
    const [thin] = cleanCovers([{ n: 1, kind: 'polygon', points: wheel }]);
    ok('an outline with too many points keeps its form with fewer', thin.points.length === 100 && thin.at[0] < 0.11 && thin.at[1] < 0.11 && thin.at[2] > 0.89 && thin.at[3] > 0.89, thin.at);
    // Its one low point comes last: 71 of them leave 98 points for each.
    const flag = [...Array.from({ length: 99 }, (_, i) => [0.1 + i * 0.008, 0.1]), [0.5, 0.6]];
    same('…and as tall as it was, however many share the picture\'s points', [...new Set(cleanCovers(Array.from({ length: 71 }, (_, i) => ({ n: i + 1, kind: 'polygon', points: flag }))).map(s => `${s.points.length} ${s.at}`))], ['98 0.1,0.1,0.884,0.6']);
    const traced = cleanCovers([{ n: 1, kind: 'polygon', points: [...Array.from({ length: 200_000 }, (_, i) => [0.1 + (i % 9) * 0.1, 0.1]), [0.5, 0.6]] }]);
    same('…nor is it an error when a file holds more of them than anyone draws', traced[0]?.at, [0.1, 0.1, 0.9, 0.6]);
    const full = cleanCovers(Array.from({ length: 200 }, (_, i) => ({ n: 2 ** 31 - 201 + i, kind: 'polygon', points: wheel, name: '"'.repeat(120) })));
    const held = coversColumn({ ask: full[0].n, hide: 'all', w: 12_000, h: 12_000, shapes: full });
    ok('the fullest picture there can be still fits one synced text (200,000)', full.length === 200 && held.length < 200_000, held.length);
    same('…and read back it is the same picture', cleanCovers(full), full);
    ok('a new cover takes a number past every one used', nextCoverNumber([{ n: 1 }, { n: 4 }], [6]) === 7);
    same('…and past the highest number kept, the highest free one', [nextCoverNumber([{ n: MAX_COVER_NUMBER }]), nextCoverNumber([{ n: 1 }, { n: MAX_COVER_NUMBER }], [MAX_COVER_NUMBER - 1])], [MAX_COVER_NUMBER - 1, MAX_COVER_NUMBER - 2]);
}

// ---------------------------------------------------------------------------
section('refusals leave nothing behind');
{
    const cases = [
        ['nothing covered', () => send(topic, { shapes: [] }), 400],
        ['no drawing sent', () => send(topic, undefined), 400],
        ['a drawing that is not JSON', () => send(topic, '{oops'), 400],
        ['no picture', () => send(topic, { shapes: [box(1, 0.1)] }, null), 400],
        ['a file that is no picture', () => send(topic, { shapes: [box(1, 0.1)] }, Buffer.from('%PDF-1.7 not a picture at all')), 400],
        ['an SVG', () => send(topic, { shapes: [box(1, 0.1)] }, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>')), 400],
        ['a section', () => send(sectionNode, { shapes: [box(1, 0.1)] }), 400],
        ['a note', () => send(note, { shapes: [box(1, 0.1)] }), 400],
        ['more covers than a picture can have', () => send(topic, { shapes: Array.from({ length: 201 }, (_, i) => box(i + 1, 0.1)) }), 400],
        ['a topic that is not there', () => send(99999, { shapes: [box(1, 0.1)] }), 404],
    ];
    for (const [label, run, status] of cases) {
        const r = await run();
        ok(`${label}: refused with a sentence`, r.status === status && typeof r.body?.error === 'string' && r.body.error.length > 5, r);
    }
    same('no card, no file row and no file came of them', [count('SELECT COUNT(*) FROM flashcards'), count('SELECT COUNT(*) FROM media_files'), keptFiles()], [0, 0, []]);
}

// ---------------------------------------------------------------------------
section('making the cards');
const made = await send(topic, {
    heading: '  The   heart ', note: 'Seen from the front', hide: 'all',
    shapes: [box(1, 0.1, 'Aorta'), box(2, 0.3), box(3, 0.5, 'Apex'), { ...box(3, 0.7) }],
});
const set = made.body?.set;
{
    ok('the request answers with the picture as the editor reads it', made.status === 200 && made.body?.cards?.length === 3 && made.body.added === 3, made);
    const cards = all('SELECT * FROM live_flashcards ORDER BY id');
    same('one card per number; two covers with one number are one question', cards.map(c => [c.front, c.back, c.extra, parseCovers(c.covers)?.ask]),
        [['The heart', 'Aorta', 'Seen from the front', 1], ['The heart', '', 'Seen from the front', 2], ['The heart', 'Apex', 'Seen from the front', 3]]);
    ok('each holds the whole drawing and the picture\'s own size', cards.every(c => { const v = parseCovers(c.covers); return v.shapes.length === 4 && v.w === 800 && v.h === 600; }));
    ok('they share the picture and the set, each with an id of its own', new Set(cards.map(c => c.cover_set)).size === 1 && new Set(cards.map(c => c.uuid)).size === 3 && new Set(cards.map(c => c.media)).size === 1);
    const hash = JSON.parse(cards[0].media).front[0].hash;
    ok('the picture is served', (await fetch(`${base}/api/media/${hash}`)).status === 200);
    ok('…and is marked as the question, so nothing describes it by its answer', JSON.parse(cards[0].media).front[0].prompt === true);
    same('…and the cards as the topic\'s list has them, so the page need not read that again', made.body.rows, (await call('GET', `/api/ai/flashcards/${topic}`)).body);
    const again = await send(other, { shapes: [box(1, 0.2)], hide: 'one' }, picture(800, 600, '#933'));
    same('a picture with no words at all is a card too', [again.status, again.body?.heading, again.body?.cards?.[0]?.name, again.body?.hide], [200, '', '', 'one']);
    const queue = await call('GET', `/api/projects/${project}/deck/queue`);
    ok('they are in the review queue like any card', JSON.stringify(queue.body).includes('"covers"'), queue.body);
}

// ---------------------------------------------------------------------------
section('the size of a GIF');
{
    const { imageSize } = await import(`${B}imageHeader.js`);
    const u16 = (n) => [n & 255, n >> 8];
    /** A canvas of 10 by 10 with one frame, after `before`. */
    const gif = (left, top, w, h, before = []) => Buffer.from([...Buffer.from('GIF89a'), ...u16(10), ...u16(10), 0x80, 0, 0, 0, 0, 0, 255, 255, 255, ...before, 0x2c, ...u16(left), ...u16(top), ...u16(w), ...u16(h), 0, 2, 2, 0x44, 0x01, 0, 0x3b]);
    const sides = (b) => Object.values(imageSize(b));
    same('is its canvas, whatever part of it the first frame fills', sides(gif(2, 2, 4, 4)), [10, 10]);
    same('…or that frame, when it reaches past the canvas', [sides(gif(0, 0, 16000, 12000)), sides(gif(5, 0, 8, 8, [0x21, 0xf9, 4, 0, 0, 0, 0, 0, 0x21, 0xfe, 2, 0x2c, 0x2c, 0]))], [[16000, 12000], [13, 10]]);
    same('…and a file cut short is no endless read', sides(gif(0, 0, 9, 9, [0x21, 0xfe, 200]).subarray(0, 24)), [10, 10]);
    const refused = await send(other, { shapes: [box(1, 0.2)], hide: 'all' }, gif(0, 0, 16000, 12000), 'wide.gif');
    same('a picture whose frame is past the limit is refused', refused.status, 400);
}

// ---------------------------------------------------------------------------
section('parts added later');
{
    // Ninety in one save, taken off again for ninety others: no two may be one card in Anki.
    const drawn = await send(other, { shapes: [box(1, 0.86, 'First')], hide: 'all' }, picture(800, 600, '#393'));
    const numbers = new Set([1]);
    for (const [first, shift] of [[1000, 0], [2000, 0.05]]) {
        const parts = Array.from({ length: 90 }, (_, i) => {
            const x = 0.02 + (i % 10) * 0.08 + shift / 2, y = 0.25 + Math.floor(i / 10) * 0.08 + shift / 2;
            return { n: first + i, kind: 'box', at: [x, y, x + 0.02, y + 0.02], name: `Part ${first + i}` };
        });
        const saved = await call('PUT', `/api/covered-pictures/${drawn.body.cardId}`, { heading: '', note: '', hide: 'all', shapes: [box(1, 0.86, 'First'), ...parts] });
        for (const c of saved.body?.cards ?? []) numbers.add(c.n);
    }
    same('each has a number of its own in Anki too, and none that a deleted one had', [numbers.size, new Set([...numbers].map(ankiNumber)).size], [181, 181]);
    await call('DELETE', `/api/covered-pictures/${drawn.body.cardId}`);
    db.prepare('DELETE FROM flashcards WHERE cover_set = ?').run(drawn.body.set);
}

// ---------------------------------------------------------------------------
section('editing keeps the reviews');
{
    const [a, b, c] = all('SELECT id, uuid FROM live_flashcards WHERE cover_set = ? ORDER BY id', set);
    const at = '2026-12-01T09:00:00.000Z';
    // Reviewed as the page would: the scheduler's own arithmetic, through the card's route.
    const { computeSrsUpdate } = await import(new URL('../src/utils/srs.ts', import.meta.url).href);
    for (const card of [a, b]) {
        const row = one('SELECT * FROM flashcards WHERE id = ?', card.id);
        const next = computeSrsUpdate(row, 'good', new Date(at));
        const r = await call('PUT', `/api/ai/flashcards/${card.id}`, { ...next, rating: 'good' });
        ok(`card ${card.id} takes a review`, r.status === 200 && r.body.review_count === 1, r);
    }
    const schedule = (id) => one('SELECT review_count, last_reviewed, next_review, stability, state FROM flashcards WHERE id = ?', id);
    const before = schedule(a.id);

    // Cover 1 moved and renamed, 2 removed, 3 untouched, one new.
    const next = nextCoverNumber(made.body.shapes, [made.body.highest]);
    const edit = await call('PUT', `/api/covered-pictures/${c.id}`, {
        heading: 'The heart', note: '', hide: 'one',
        shapes: [{ ...box(1, 0.15, 'Ascending aorta') }, box(3, 0.5, 'Apex'), box(next, 0.8, 'Vena cava')],
    });
    same('one added, one removed', [edit.status, edit.body?.added, edit.body?.removed], [200, 1, 1]);
    same('the moved and renamed cover keeps its card and its schedule', [one('SELECT back FROM flashcards WHERE id = ?', a.id).back, schedule(a.id)], ['Ascending aorta', before]);
    ok('…and its review log', count('SELECT COUNT(*) FROM review_log WHERE card_id = ?', a.id) === 1);
    ok('every card holds the new drawing and mode', all('SELECT covers FROM live_flashcards WHERE cover_set = ?', set).every(r => { const v = parseCovers(r.covers); return v.hide === 'one' && v.shapes.length === 3 && v.shapes[0].at[0] === 0.15; }));
    same('the note taken away is gone', all('SELECT DISTINCT extra FROM live_flashcards WHERE cover_set = ?', set), [{ extra: null }]);

    const bin = (await call('GET', '/api/deleted')).body.items;
    ok('the removed cover\'s card is in Recently deleted', bin.some(i => i.table === 'flashcards' && i.id === b.id && i.title), bin);
    const read = (await call('GET', `/api/covered-pictures/${a.id}`)).body;
    const added = read.cards.find(c => c.name === 'Vena cava').n;
    ok('a part added later has a number by chance, not the next one another device would take too', added !== next && added > 1000 && read.highest === added && !read.shapes.some(s => s.n === 2), read);

    // A page that still shows cover 2 saves it: that is a new card, never a clash with the deleted one.
    ok('Restore brings it back', (await call('POST', `/api/deleted/flashcards/${b.id}/restore`)).status === 200);
    const back = all('SELECT id, covers, review_count FROM live_flashcards WHERE cover_set = ? ORDER BY id', set);
    ok('…with its review', back.find(r => r.id === b.id)?.review_count === 1);
    ok('…and every card of the picture covers the part again, in today\'s mode', back.length === 4 && back.every(r => { const v = parseCovers(r.covers); return v.hide === 'one' && v.shapes.map(s => s.n).sort((x, y) => x - y).join() === `1,2,3,${added}`; }), back);

    // Deleted, the heading changed meanwhile, and brought back.
    await call('DELETE', `/api/ai/flashcards/${b.id}`);
    const renamed = (await call('GET', `/api/covered-pictures/${a.id}`)).body;
    await call('PUT', `/api/covered-pictures/${a.id}`, { ...renamed, heading: 'Heart, from the front' });
    await call('POST', `/api/deleted/flashcards/${b.id}/restore`);
    same('a card brought back stands under the picture\'s heading of today', all('SELECT DISTINCT front FROM live_flashcards WHERE cover_set = ?', set), [{ front: 'Heart, from the front' }]);
    const opened = (await call('GET', `/api/covered-pictures/${b.id}`)).body;
    await call('PUT', `/api/covered-pictures/${b.id}`, { ...opened, heading: 'The heart' });

    // The part covered again instead of brought back: the new cover has a number of its own.
    const now = async () => (await call('GET', `/api/covered-pictures/${a.id}`)).body;
    const save = (page, shapes) => call('PUT', `/api/covered-pictures/${a.id}`, { ...page, shapes });
    const live = () => all('SELECT id, back, review_count FROM live_flashcards WHERE cover_set = ? ORDER BY id', set);
    const renumbered = (page, how) => { const n = page.highest + 1; return page.shapes.map(s => (s.n === 1 ? how({ ...s, n }) : s)); };
    const page = await now();
    await save(page, page.shapes.filter(s => s.n !== 1));
    ok('…a part taken off is gone', !live().some(r => r.id === a.id), live());
    const without = (await call('GET', `/api/covered-pictures/${c.id}`)).body;
    const again = await call('PUT', `/api/covered-pictures/${c.id}`, { ...without, shapes: [...without.shapes, { ...box(without.highest + 1, 0.16, 'ascending Aorta') }] });
    same('covered again by hand under its old name, it is the old card with its review, not a second one', [again.status, again.body?.added, again.body?.removed, live().filter(r => /aorta/i.test(r.back)).map(r => [r.id, r.review_count])], [200, 1, 0, [[a.id, 1]]]);
    ok('…and Recently deleted holds it no more', !(await call('GET', '/api/deleted')).body.items.some(i => i.table === 'flashcards' && i.id === a.id));
    const nameless = await now();
    await save(nameless, nameless.shapes.filter(s => s.n !== 1));
    const bare = await call('PUT', `/api/covered-pictures/${c.id}`, { heading: nameless.heading, note: nameless.note, hide: nameless.hide, shapes: [...nameless.shapes.filter(s => s.n !== 1), { ...box(nameless.highest + 1, 0), at: nameless.shapes.find(s => s.n === 1).at }] });
    same('…and covered again without a name it keeps the answer its card has', [bare.body?.added, live().find(r => r.id === a.id)?.back, bare.body?.shapes.find(s => s.n === 1)?.name], [1, 'ascending Aorta', 'ascending Aorta']);
    const swapped = await save(await now(), renumbered(await now(), s => ({ ...s, name: 'The aorta' })));
    same('a cover taken off and put back on the same place in one save keeps its card, whatever its name is now', [swapped.body?.added, swapped.body?.removed, live().find(r => r.id === a.id)?.back], [0, 0, 'The aorta']);
    const elsewhere = await save(await now(), renumbered(await now(), s => ({ ...s, at: [0.7, 0.8, 0.8, 0.9] })));
    same('…but one with that name on another part of the picture is a new card', [elsewhere.body?.added, elsewhere.body?.removed, live().some(r => r.id === a.id)], [1, 1, false]);
    const twin = live().find(r => r.back === 'The aorta').id;
    await call('DELETE', `/api/ai/flashcards/${twin}`);
    await call('POST', `/api/deleted/flashcards/${a.id}/restore`);

    // As on a second device, or after "Delete for good": the same picture, another part added, and no row of the first.
    const partOf = (name) => { const r = all('SELECT id, uuid, covers FROM live_flashcards WHERE cover_set = ? AND back = ?', set, name)[0]; return { id: r.id, uuid: r.uuid, n: parseCovers(r.covers).ask }; };
    const start = await now();
    await save(start, [...start.shapes, box(start.highest + 1, 0.3, 'Added here')]);
    const here = partOf('Added here');
    db.prepare('DELETE FROM flashcards WHERE id = ?').run(here.id);
    await save(await now(), start.shapes);
    await save(await now(), [...start.shapes, box(start.highest + 1, 0.35, 'Added there')]);
    const there = partOf('Added there');
    ok('two parts added to one picture apart are two cards wherever they meet', here.uuid !== there.uuid && here.n !== there.n, { here, there });
    db.prepare('DELETE FROM flashcards WHERE id = ?').run(there.id);
    await save(await now(), start.shapes);
    const none = await call('PUT', `/api/covered-pictures/${a.id}`, { shapes: [] });
    ok('an edit that covers nothing is refused and changes nothing', none.status === 400 && all('SELECT id FROM live_flashcards WHERE cover_set = ?', set).length === 4, none);
    const { addAssistantCard } = await import(`${B}assistantWrites.js`);
    const heading = one('SELECT front, node_id FROM flashcards WHERE id = ?', a.id);
    const proposed = addAssistantCard({ nodeId: heading.node_id, front: heading.front, back: 'A muscle', byLearner: true });
    ok('a card that asks with the picture\'s heading can still be added', !!heading.front && proposed.existed === false, proposed);
    db.prepare('DELETE FROM flashcards WHERE id = ?').run(proposed.id);
    const plain = Number(db.prepare("INSERT INTO flashcards (node_id, front, back) VALUES (?, 'What pumps blood?', 'The heart')").run(topic).lastInsertRowid);
    same('an ordinary card is not one of these', [(await call('GET', `/api/covered-pictures/${plain}`)).status, (await call('PUT', `/api/covered-pictures/${plain}`, { shapes: [box(1, 0.1)] })).status], [404, 404]);
}

// ---------------------------------------------------------------------------
section('two pages on one picture');
{
    const r = await send(other, { hide: 'all', shapes: [box(1, 0.1, 'Left lung'), box(2, 0.3, 'Right lung')] }, picture(640, 480, '#393'));
    const id = r.body.cards[0].id, own = r.body.set;
    const open = async (card = id) => (await call('GET', `/api/covered-pictures/${card}`)).body;
    const put = (page, change = {}) => call('PUT', `/api/covered-pictures/${id}`, { shapes: page.shapes, hide: page.hide, heading: page.heading, note: page.note, revision: page.revision, ...change });
    const live = () => all('SELECT id, back, extra, covers FROM live_flashcards WHERE cover_set = ? ORDER BY id', own);
    const [a, b] = [await open(), await open()];
    const { id: third, n: part } = (await put(a, { shapes: [...a.shapes, box(3, 0.5, 'Trachea')] })).body.cards.find(c => c.name === 'Trachea');
    const late = await put(b, { shapes: [...b.shapes, box(3, 0.7, 'Diaphragm')] });
    same('a save on an older drawing is refused with a sentence', [late.status, typeof late.body?.error], [409, 'string']);
    same('…and the card added meanwhile stays what it is', live().find(c => c.id === third)?.back, 'Trachea');
    ok('a review meanwhile is no change of the picture', (db.prepare('UPDATE flashcards SET review_count = 4 WHERE id = ?').run(id), true) && (await put(await open())).status === 200);
    const page = await open();
    db.prepare('UPDATE flashcards SET review_count = 5 WHERE id = ?').run(id);
    same('…nor for a page already open', (await put(page)).status, 200);
    // A course update brings another file under the same covers while the editor shows the first one.
    const onFirst = await open(), rows = all('SELECT id, front, media, covers FROM flashcards WHERE cover_set = ?', own);
    const kept = live().length, moved = { shapes: [...onFirst.shapes, box(onFirst.highest + 1, 0.75, 'Bronchus')] };
    const swapped = [];
    const sibling = `id = ${live().at(-1).id}`;
    for (const [change, which] of [["media = json_set(media, '$.front[0].hash', 'another')", '1'], ["covers = json_set(covers, '$.w', 320)", '1'],
        ["media = json_set(media, '$.front[0].hash', 'another')", sibling], ["front = 'Of the author'", sibling]]) {
        db.prepare(`UPDATE flashcards SET ${change} WHERE cover_set = ? AND ${which}`).run(own);
        swapped.push((await put(onFirst, moved)).status, live().length - kept);
        for (const r of rows) db.prepare('UPDATE flashcards SET front = ?, media = ?, covers = ? WHERE id = ?').run(r.front, r.media, r.covers, r.id);
    }
    same('a cover drawn on a picture that was replaced or resized since is refused, also when another of its cards was, or got another heading', swapped, [409, 0, 409, 0, 409, 0, 409, 0]);

    // A save whose answer never came, pressed again.
    const old = await open();
    const more = { shapes: [...old.shapes, box(old.highest + 1, 0.75, 'Bronchus')] };
    const first = await put(old, more), repeat = await put(old, more);
    same('the same save sent twice is one save, and no clash with itself', [first.status, first.body.added, repeat.status, repeat.body?.added, live().length], [200, 1, 200, 0, 4]);
    await put(await open(), { shapes: old.shapes });
    const fresh = { attempt: 'c0'.repeat(16), hide: 'all', shapes: [box(1, 0.1, 'Bronchiole')] };
    const made = await send(other, fresh), again = await send(other, { ...fresh, shapes: [box(1, 0.1, 'Bronchiole'), box(2, 0.4, 'Alveolus')] });
    same('a new picture sent again is the same picture, as drawn now', [again.status, again.body?.set, again.body?.cards.map(c => c.name), again.body?.cards[0].id], [200, made.body.set, ['Bronchiole', 'Alveolus'], made.body.cards[0].id]);
    const twice = await send(other, { ...fresh, shapes: [box(1, 0.1, 'Bronchiole'), box(2, 0.4, 'Alveolus'), box(3, 0.7, 'Pleura')] });
    same('…each time it is', [twice.status, twice.body?.added, twice.body?.cards.map(c => c.name)], [200, 1, ['Bronchiole', 'Alveolus', 'Pleura']]);
    // Another window edits it before the page asks once more.
    const elsewhereNow = await open(made.body.cards[0].id);
    await call('PUT', `/api/covered-pictures/${made.body.cards[0].id}`, { ...elsewhereNow, shapes: elsewhereNow.shapes.map(s => (s.n === 1 ? { ...s, name: 'Terminal bronchiole' } : s)) });
    const stale = await send(other, { ...fresh, shapes: [box(1, 0.1, 'Bronchiole')] });
    same('…but not over what another window changed since', [stale.status, typeof stale.body?.error, (await open(made.body.cards[0].id)).cards.map(c => c.name)], [409, 'string', ['Terminal bronchiole', 'Alveolus', 'Pleura']]);
    const asItIs = await send(other, { ...fresh, shapes: (await open(made.body.cards[0].id)).shapes });
    same('…while the drawing it has now is no clash', [asItIs.status, asItIs.body?.added], [200, 0]);
    await call('DELETE', `/api/covered-pictures/${made.body.cards[0].id}`);
    ok('…and once its cards are deleted, a set of its own', (await send(other, fresh)).body?.set !== made.body.set);
    db.prepare("DELETE FROM flashcards WHERE back IN ('Bronchiole', 'Terminal bronchiole', 'Alveolus', 'Pleura')").run();

    // Names and notes written on the cards and not on the drawing: an imported deck, a connected app, a version put back.
    const long = `The main airway ${'x'.repeat(150)}`;
    db.prepare('UPDATE flashcards SET back = ?, extra = ? WHERE id = ?').run(long, 'Its own note', third);
    const told = await open();
    ok('the editor shows what the answer says now', told.cards.find(c => c.n === part).name === long && told.shapes.find(s => s.n === part).name === long.slice(0, 120), told.shapes);
    await put(told, { note: 'For every card' });
    same('a save keeps the answer it did not change and a card\'s own note', live().map(c => [c.back, c.extra]),
        [['Left lung', 'For every card'], ['Right lung', 'For every card'], [long, 'Its own note']]);

    // A cover that never had a card, as an imported picture can hold.
    const bare = { ...box(9, 0.85), at: [0.85, 0.5, 0.95, 0.6] };
    for (const c of live()) db.prepare('UPDATE flashcards SET covers = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(c.covers), shapes: [...JSON.parse(c.covers).shapes, bare] }), c.id);
    const held = await open();
    ok('a cover without a card is in the editor, so a save does not uncover its part', held.shapes.some(s => s.n === 9) && !held.cards.some(c => c.n === 9), held);
    // The same picture in another course, where that part has a card.
    const elsewhere = db.prepare("INSERT INTO nodes (project_id, title) VALUES (?, 'Copy')").run(db.prepare("INSERT INTO projects (name) VALUES ('Copy')").run().lastInsertRowid).lastInsertRowid;
    db.prepare(`INSERT INTO flashcards (node_id, front, back, media, covers, cover_set) SELECT ?, front, back, media, json_set(covers, '$.ask', 9), cover_set FROM flashcards WHERE id = ?`).run(elsewhere, id);
    same('…also when another course has a card for it', (await open()).shapes.map(s => s.n), held.shapes.map(s => s.n));
    // Deleted alone, a card's part is gone from the drawing the editor opens.
    await call('DELETE', `/api/ai/flashcards/${third}`);
    ok('…and one whose card was deleted is not', !(await open()).shapes.some(s => s.n === part), await open());

    await call('DELETE', `/api/covered-pictures/${id}`);
}

// ---------------------------------------------------------------------------
section('what reads cards as text');
{
    const { studyQueue, globalStudyQueue } = await import(`${B}decks.js`);
    const covered = (q) => [...q.reviews, ...q.fresh].filter(c => c.covers).length;
    ok('the connected-app review is handed none', covered(studyQueue(project, { photoCards: false })) === 0 && covered(globalStudyQueue({ photoCards: false })) === 0);
    ok('…while the app\'s own session has them', covered(studyQueue(project, { newLimit: 50 })) > 0);
    const { buildPageContext } = await import(`${B}pageContext.js`);
    const id = one('SELECT id FROM live_flashcards WHERE cover_set = ? AND back = ?', set, 'Apex').id;
    const seen = (answered) => JSON.stringify(buildPageContext({ page: 'review', projectId: project, items: [{ ref: `card:${id}`, answered, revealed: answered, turned: answered }] }));
    ok('the assistant is told the card asks with a picture, and not the part before the card is turned', /part covered/.test(seen(false)) && !/Apex/.test(seen(false)), seen(false));
    const { projectStateText } = await import(`${B}projectState.js`);
    db.prepare('UPDATE flashcards SET lapses = 30, front = ? WHERE id = ?').run('', id);
    const told = projectStateText(project);
    ok('the course summary for the assistant says a hard card asks for a part of a picture, not which', /one covered part of a picture/.test(told) && !/Apex/.test(told), told.slice(told.indexOf('forgotten most'), told.indexOf('forgotten most') + 300));
    db.prepare('UPDATE flashcards SET lapses = 0, front = ? WHERE id = ?').run('The heart', id);
    const { bulkCandidates } = await import(`${B}bulkGen.js`);
    same('a topic with only covered pictures counts as having no cards on its text', bulkCandidates(project).find(n => n.nodeId === other)?.flashcards, 0);
}

// ---------------------------------------------------------------------------
section('a course file');
{
    const credited = one('SELECT id, media FROM live_flashcards WHERE cover_set = ? ORDER BY id', set);
    const media = JSON.parse(credited.media);
    media.front[0].credit = { author: 'A. Vesal', licence: 'CC BY 4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/', sourceUrl: 'https://commons.wikimedia.org/wiki/File:Heart.png' };
    db.prepare('UPDATE flashcards SET media = ? WHERE cover_set = ?').run(JSON.stringify(media), set);

    const bundle = Buffer.from(await (await fetch(`${base}/api/export/${project}/bundle`)).arrayBuffer());
    const upload = async (path, field, bytes, name, extra = {}) => {
        const f = new FormData();
        f.set(field, new Blob([bytes]), name);
        for (const [k, v] of Object.entries(extra)) f.set(k, v);
        return call('POST', path, f);
    };
    const imported = await upload('/api/import/bundle', 'bundle', bundle, 'anatomy.zip');
    const copy = imported.body?.projectId ?? imported.body?.project?.id ?? imported.body?.id;
    ok('the full file imports', imported.status === 200 && Number.isInteger(copy), imported);
    const cardsOf = (p) => all(`SELECT f.* FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ? AND f.covers IS NOT NULL ORDER BY n.position, f.id`, p);
    const shape = (rows) => rows.map(r => ({ front: r.front, back: r.back, covers: parseCovers(r.covers), media: JSON.parse(r.media).front.map(m => [m.hash, m.prompt, m.credit ?? null]) }));
    same('every covered card came over: covers, mode, picture and credit', shape(cardsOf(copy)), shape(cardsOf(project)));
    ok('the cards of one picture are one picture there too', new Set(cardsOf(copy).map(c => c.cover_set)).size === new Set(cardsOf(project).map(c => c.cover_set)).size);
    ok('…all starting new', cardsOf(copy).every(c => !c.review_count && !c.stability));

    // Two copies of one course hold one set twice: an edit is of one.
    const theirs = cardsOf(copy)[0];
    const before = shape(cardsOf(project));
    const read = (await call('GET', `/api/covered-pictures/${theirs.id}`)).body;
    ok('the copy\'s editor opens the copy\'s cards only', read.cards.every(c => cardsOf(copy).some(x => x.id === c.id)), read);
    await call('PUT', `/api/covered-pictures/${theirs.id}`, { heading: 'Copy', hide: 'all', shapes: [box(1, 0.4, 'Only this')] });
    same('an edit in the copy leaves the first course as it was', shape(cardsOf(project)), before);

    // The same part added to each copy, on two computers: two cards wherever they meet.
    const added = [];
    for (const p of [project, copy]) {
        const page = (await call('GET', `/api/covered-pictures/${cardsOf(p)[0].id}`)).body;
        await call('PUT', `/api/covered-pictures/${page.cardId}`, { ...page, shapes: [...page.shapes, box(77, 0.6, 'Added to both')] });
        const row = cardsOf(p).find(c => c.back === 'Added to both');
        added.push(row.uuid);
        // As if it had been made where the other is not: nothing here to tell them apart by.
        db.prepare('DELETE FROM flashcards WHERE id = ?').run(row.id);
        await call('PUT', `/api/covered-pictures/${page.cardId}`, { ...page, revision: undefined });
    }
    ok('one part added to both copies has a card of its own in each', added.every(Boolean) && added[0] !== added[1], added);

    // The plain file has no pictures: a card that would ask nothing is not made.
    const json = (await call('GET', `/api/export/${project}`)).body;
    const plainImport = await call('POST', '/api/import', json);
    const plainId = plainImport.body?.projectId ?? plainImport.body?.project?.id ?? plainImport.body?.id;
    ok('the plain file imports', plainImport.status === 200 && Number.isInteger(plainId), plainImport);
    same('…its text card, and no card without its picture', all('SELECT f.front, f.covers FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ?', plainId), [{ front: 'What pumps blood?', covers: null }]);

    // A newer edition over the installed course.
    const { readFileCourse, readInstalledCourse, readBase, applyCourseUpdate } = await import(`${B}courseUpdate.js`);
    const { planCourseUpdate } = await import(`${B}courseMerge.js`);
    const { normalizeImportTree } = await import(`${B}curriculumSchema.js`);
    const { IMPORT_QUESTION_DEPS } = await import(`${B}courseFiles.js`);
    // Imported again so the installed copy stands exactly as its file.
    const fresh = await upload('/api/import/bundle', 'bundle', bundle, 'anatomy.zip');
    const freshId = fresh.body?.projectId ?? fresh.body?.project?.id ?? fresh.body?.id;
    const installed = readInstalledCourse(freshId);
    // The second copy's rows have ids of their own, so the edition is written from it.
    const edition = (await call('GET', `/api/export/${freshId}`)).body;
    const tree = (e) => normalizeImportTree(e.nodes ?? e.project?.nodes ?? e.curriculum?.nodes, IMPORT_QUESTION_DEPS);
    const plan = (e) => planCourseUpdate({ upstream: readFileCourse(installed.project.fields, tree(e).nodes, { withMedia: false }), local: installed, base: readBase(freshId) });
    const quiet = plan(edition);
    same('a newer plain file with the same covers changes and removes no covered card', quiet.ops?.filter(o => o.kind === 'card').map(o => o.op), []);
    const move = structuredClone(edition);
    const cardsIn = (nodes, out = []) => { for (const n of nodes) { out.push(...(n.flashcards ?? [])); cardsIn(n.children ?? [], out); } return out; };
    const target = cardsIn(move.nodes ?? move.project?.nodes ?? move.curriculum?.nodes).filter(c => c.covers);
    ok('the plain file still names the covered cards, so an update can tell they were not taken out', target.length === cardsOf(freshId).length, target.length);
    for (const c of target) for (const s of c.covers.shapes) if (s.n === 1 && s.kind === 'box') s.at = [0.01, 0.01, 0.2, 0.2];
    // A card the learner's copy has no base of keeps the learner's drawing with the learner's words.
    const orphan = installed.entities.find(e => e.kind === 'card' && e.fields.covers);
    const lacking = readBase(freshId);
    lacking.entities.delete(`card:${orphan.uuid}`);
    const asked = planCourseUpdate({ upstream: readFileCourse(installed.project.fields, tree(move).nodes, { withMedia: false }), local: installed, base: lacking });
    ok('covers of a card with no base are a question to the learner, never taken over', asked.conflicts.some(c => c.uuid === orphan.uuid && c.field === 'covers'), asked.conflicts);
    applyCourseUpdate(freshId, plan(move));
    ok('covers the author moved move here, the picture stays', cardsOf(freshId).every(c => parseCovers(c.covers).shapes.filter(s => s.n === 1).every(s => s.at[0] === 0.01) && JSON.parse(c.media).front.length === 1), shape(cardsOf(freshId)));

    // The author covers a card that had none, and uncovers one: the set goes with the drawing.
    {
        const again = await upload('/api/import/bundle', 'bundle', bundle, 'anatomy.zip');
        const at = again.body?.projectId ?? again.body?.project?.id ?? again.body?.id;
        const had = (await call('GET', `/api/export/${at}`)).body;
        const [card, , loose] = cardsOf(at);
        const known = one('SELECT hash, mime, kind, size, filename FROM media_files WHERE project_id = ?', at);
        const pictures = new Map([[JSON.parse(card.media).front[0].name, known]]);
        const run = (change, { withMedia, mediaByName = null }) => {
            const e = structuredClone(had), cards = cardsIn(e.nodes);
            change(uuid => cards.find(c => c.uuid === uuid), e);
            const nodes = tree(e).nodes;
            const p = planCourseUpdate({ upstream: readFileCourse(installed.project.fields, nodes, { withMedia }), local: readInstalledCourse(at), base: readBase(at) });
            applyCourseUpdate(at, p, { mediaByName });
            return p.summary;
        };
        const row = (id) => one('SELECT front, back, media, covers, cover_set FROM live_flashcards WHERE id = ?', id);
        const plainId = one("SELECT f.id FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ? AND f.covers IS NULL", at).id;
        const plainUuid = one('SELECT uuid FROM flashcards WHERE id = ?', plainId).uuid;
        const covered = { set: card.cover_set, ...parseCovers(card.covers), ask: 1 };
        const cover = (of) => { const c = of(plainUuid); Object.assign(c, { front: 'The heart', back: 'Covered now', covers: covered, media: { front: [{ name: [...pictures.keys()][0], kind: 'image' }], back: [] } }); };
        const extra = (e) => { e.nodes[0].flashcards = [...(e.nodes[0].flashcards ?? []), { uuid: '0d9f3a34-2f43-4d1c-8f0e-6a3f6b7a1c22', front: 'The heart', back: 'New part', covers: covered }]; };
        const before = row(plainId);
        same('a plain file that covers a card with no picture here leaves it as it is, and counts nothing done', [run((of, e) => { cover(of); extra(e); }, { withMedia: false }), row(plainId)].map(v => (v?.front === undefined ? [v.changed, v.added, v.nothing] : v)), [[0, 0, true], before]);
        const { undoLastUpdate } = await import(`${B}courseUpdate.js`);
        const inTopic = (id) => one('SELECT n.title FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE f.id = ?', id).title;
        const walk = (nodes) => nodes.flatMap(n => [n, ...walk(n.children ?? [])]);
        const moveTo = (e, moving, title) => {
            for (const n of walk(e.nodes)) n.flashcards = n.flashcards?.filter(c => c !== moving);
            const goal = walk(e.nodes).find(n => n.title === title);
            goal.flashcards = [...(goal.flashcards ?? []), moving];
        };
        const home = inTopic(plainId), baseOfCovers = () => readBase(at).entities.get(`card:${plainUuid}`).fields.covers, noCovers = baseOfCovers();
        run((of, e) => { cover(of); moveTo(e, of(plainUuid), 'The lungs'); }, { withMedia: false });
        same('…but goes to the topic the file has it in, and still waits for its picture', [home, inTopic(plainId), row(plainId), baseOfCovers()], ['The heart', 'The lungs', before, noCovers]);
        undoLastUpdate(at);
        run(cover, { withMedia: true, mediaByName: new Map() });
        same('…as does a full file whose picture is missing', row(plainId), before);
        run(cover, { withMedia: true, mediaByName: pictures });
        const after = row(plainId);
        same('…and the full file covers it then: its picture as the question, its drawing and the picture\'s set', [after.back, JSON.parse(after.media ?? 'null')?.front?.map(m => [m.hash, m.prompt]), parseCovers(after.covers)?.ask, after.cover_set], ['Covered now', [[known.hash, true]], 1, card.cover_set]);
        ok('…so the editor opens it', (await call('GET', `/api/covered-pictures/${plainId}`)).status === 200);
        same('undone, the set goes with the covers', [undoLastUpdate(at).ok, row(plainId)], [true, before]);
        // A file that names a new picture for a covered card and does not bring it.
        const kept = row(card.id);
        run((of) => { of(card.uuid).media = { front: [{ name: 'other.png', kind: 'image' }], back: [] }; }, { withMedia: true, mediaByName: new Map() });
        same('a covered card never loses its picture to a file that does not bring the new one', row(card.id), kept);
        run((of) => { of(card.uuid).media = null; }, { withMedia: true, mediaByName: new Map() });
        same('…nor to one that names none', row(card.id), kept);
        // A drawing made on another picture: the plain file cannot bring it, the full one does, also under the name of the old one.
        const redraw = (of) => { const c = of(card.uuid); c.covers.shapes[0].at = [0.4, 0.4, 0.6, 0.6]; return c; };
        const otherHash = 'ab'.repeat(32), wasCovers = readBase(at).entities.get(`card:${card.uuid}`).fields.covers.hash;
        const sizes = [];
        for (const other of [{ picture: otherHash }, { picture: undefined, w: 4321, h: 1234 }]) {
            const did = run((of) => Object.assign(redraw(of).covers, other), { withMedia: false });
            sizes.push(did.changed, row(card.id).covers === kept.covers, readBase(at).entities.get(`card:${card.uuid}`).fields.covers.hash === wasCovers);
        }
        same('a drawing made on another picture waits for a file that brings it', sizes, [0, true, true, 0, true, true]);
        const name = [...pictures.keys()][0], replacing = new Map([[name, { ...known, hash: otherHash }]]);
        const bring = (of) => { Object.assign(redraw(of).covers, { picture: otherHash }); of(card.uuid).media = { front: [{ name, kind: 'image' }], back: [] }; };
        run(bring, { withMedia: true, mediaByName: new Map() });
        same('…also when a full file misses it', row(card.id), kept);
        run(bring, { withMedia: true, mediaByName: replacing });
        same('…and comes with it', [JSON.parse(row(card.id).media).front[0].hash, parseCovers(row(card.id).covers).shapes.some(s => s.at[0] === 0.4)], [otherHash, true]);
        undoLastUpdate(at);
        same('…undone, both are as they were', row(card.id), kept);
        // The same on a card that shows the picture and has no covers yet.
        const { markLearnerEdit } = await import(`${B}courseUpdate.js`);
        const bare = JSON.stringify({ front: [{ hash: known.hash, kind: 'image', name }], back: [] });
        db.prepare('UPDATE flashcards SET media = ? WHERE id = ?').run(bare, plainId);
        const coverOther = (of) => { cover(of); of(plainUuid).covers = { ...covered, picture: otherHash }; };
        run(coverOther, { withMedia: false });
        same('…and a card with the old picture is not covered with a drawing of the new one', row(plainId), { ...before, media: bare });
        run(coverOther, { withMedia: true, mediaByName: replacing });
        same('…until its picture comes', [JSON.parse(row(plainId).media).front[0].hash, parseCovers(row(plainId).covers)?.ask], [otherHash, 1]);
        undoLastUpdate(at);
        db.prepare('UPDATE flashcards SET media = ? WHERE id = ?').run(before.media, plainId);
        // The learner's drawing stays, so the picture it was made on does too.
        const mineOnly = coversColumn({ ...parseCovers(kept.covers), hide: parseCovers(kept.covers).hide === 'one' ? 'all' : 'one' });
        db.prepare('UPDATE flashcards SET covers = ? WHERE id = ?').run(mineOnly, card.id);
        markLearnerEdit('card', card.uuid, ['covers']);
        const newName = new Map([['new.png', { ...known, hash: otherHash }]]);
        const renew = (of) => { Object.assign(redraw(of).covers, { picture: otherHash }); of(card.uuid).media = { front: [{ name: 'new.png', kind: 'image' }], back: [] }; };
        const unpicture = (of) => { const c = of(card.uuid); delete c.covers; c.media = null; c.front = 'As text'; c.back = 'Only'; };
        // The file has the whole picture new, with a part more: one drawing is true of one picture, so all its cards stay on the learner's.
        const picOf = () => cardsOf(at).filter(c => c.cover_set === card.cover_set).map(c => [c.back, c.media === kept.media, parseCovers(c.covers).shapes.some(s => s.at[1] === 0.77)]);
        run((of, e) => {
            const theirs = cardsIn(e.nodes).filter(c => c.covers?.set === card.cover_set);
            for (const c of theirs) {
                Object.assign(c.covers, { picture: otherHash, shapes: c.covers.shapes.map(s => ({ ...s, at: [s.at[0], 0.77, s.at[2], 0.87] })) });
                c.media = { front: [{ name: 'new.png', kind: 'image' }], back: [] };
            }
            e.nodes[0].flashcards = [...(e.nodes[0].flashcards ?? []), { ...structuredClone(theirs[0]), uuid: '6b0f4d1e-20a1-4a38-9d43-1f0c5d9be001', back: 'Only on the new one', covers: { ...structuredClone(theirs[0].covers), ask: 1_234_568 } }];
        }, { withMedia: true, mediaByName: newName });
        ok('a picture replaced by the file while the learner keeps a cover of theirs stays for all its cards', picOf().length > 1 && picOf().every(([back, same, moved]) => same && !moved && back !== 'Only on the new one'), picOf());
        const stays = [];
        for (const change of [renew, renew, unpicture]) {
            run(change, { withMedia: true, mediaByName: newName });
            stays.push(row(card.id).media === kept.media, parseCovers(row(card.id).covers)?.shapes[0].at.join() === parseCovers(kept.covers).shapes[0].at.join());
        }
        same('a drawing the learner keeps, keeps its picture, at every update', stays, [true, true, true, true, true, true]);
        db.prepare('UPDATE flashcards SET front = ?, back = ?, media = ?, covers = ? WHERE id = ?').run(kept.front, kept.back, kept.media, kept.covers, card.id);
        // The same file moves the card and drops the topic it was in.
        const whereIs = () => one('SELECT n.title, n.deleted_at FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE f.id = ?', card.id);
        const from = whereIs().title;
        run((of, e) => {
            const moving = of(card.uuid);
            moving.media = { front: [{ name: 'other.png', kind: 'image' }], back: [] };
            moveTo(e, moving, 'The lungs');
        }, { withMedia: true, mediaByName: new Map() });
        same('…and it still goes to the topic the file has it in', [from, whereIs(), row(card.id)], ['The heart', { title: 'The lungs', deleted_at: null }, kept]);
        same('…which the next file does not take for the learner\'s doing', readBase(at).entities.get(`card:${card.uuid}`).fields.parent.hash === readBase(at).entities.get(`card:${loose.uuid}`).fields.parent.hash, false);
        run((of) => { const c = of(loose.uuid); delete c.covers; c.front = 'Written now'; c.back = 'As text'; }, { withMedia: false });
        same('a card the author uncovers leaves the picture\'s set', [row(loose.id).front, row(loose.id).covers, row(loose.id).cover_set], ['Written now', null, null]);
    }

    // A part of the learner's and a part of the author's, each added since the last edition.
    const third = await upload('/api/import/bundle', 'bundle', bundle, 'anatomy.zip');
    const mine = third.body?.projectId ?? third.body?.project?.id ?? third.body?.id;
    const theirZip = await JSZip.loadAsync(Buffer.from(await (await fetch(`${base}/api/export/${mine}/bundle`)).arrayBuffer()));
    const courseName = Object.keys(theirZip.files).find(n => /\.json$/.test(n) && /flashcards/.test(n) === false && !/media\//.test(n));
    const newer = JSON.parse(await theirZip.file(courseName).async('string'));
    const theirCards = cardsIn(newer.nodes ?? newer.project?.nodes ?? newer.curriculum?.nodes).filter(c => c.covers);
    const theirSet = theirCards[0].covers.set, ofSet = theirCards.filter(c => c.covers.set === theirSet);
    const authorPart = box(1_234_567, 0.85, 'Of the author');
    for (const c of ofSet) c.covers.shapes.push(authorPart);
    const holder = (nodes) => { for (const n of nodes) { if (n.flashcards?.includes(ofSet[0])) return n; const f = holder(n.children ?? []); if (f) return f; } return null; };
    holder(newer.nodes ?? newer.project?.nodes ?? newer.curriculum?.nodes).flashcards.push({ ...structuredClone(ofSet[0]), uuid: '5b1f0a52-7c1e-4d3b-9a55-0d6f2f1b7c11', back: 'Of the author', covers: { ...structuredClone(ofSet[0].covers), ask: authorPart.n } });
    theirZip.file(courseName, JSON.stringify(newer));
    const mySet = () => cardsOf(mine).filter(c => c.cover_set === theirSet);
    const myPage = (await call('GET', `/api/covered-pictures/${mySet()[0].id}`)).body;
    await call('PUT', `/api/covered-pictures/${myPage.cardId}`, { ...myPage, shapes: [...myPage.shapes, box(myPage.highest + 1, 0.65, 'Of the learner')] });
    const updated = await upload('/api/course-updates/commit', 'file', await theirZip.generateAsync({ type: 'nodebuffer' }), 'anatomy.zip', { projectId: String(mine) });
    const names = mySet().map(c => c.back);
    ok('an update keeps the learner\'s part and brings the author\'s', updated.status === 200 && names.includes('Of the author') && names.includes('Of the learner'), { updated: updated.body, names });
    ok('…and every card of the picture covers both', mySet().every(c => { const v = parseCovers(c.covers); return ['Of the author', 'Of the learner'].every(n => v.shapes.some(s => s.name === n)) && v.shapes.length === mySet().length; }), mySet().map(c => parseCovers(c.covers).shapes.length));

    // The learner deletes a part for good, and the author moves another one: the drawing that comes does not bring it back.
    {
        const [stay, purged] = mySet().map(c => c.id), goneAs = one('SELECT back, covers FROM flashcards WHERE id = ?', purged);
        await call('DELETE', `/api/ai/flashcards/${purged}`);
        await call('DELETE', `/api/deleted/flashcards/${purged}`);
        const n = parseCovers(goneAs.covers).ask, movedPart = ofSet[0].covers.shapes.find(s => s.n !== n && s.kind === 'box').n;
        for (const c of [...ofSet, ...cardsIn(newer.nodes ?? newer.project?.nodes ?? newer.curriculum?.nodes).filter(x => x.back === 'Of the author')]) {
            c.covers.shapes = c.covers.shapes.map(s => (s.n === movedPart ? { ...s, at: [0.42, 0.42, 0.52, 0.52] } : s));
        }
        theirZip.file(courseName, JSON.stringify(newer));
        const once = await upload('/api/course-updates/commit', 'file', await theirZip.generateAsync({ type: 'nodebuffer' }), 'anatomy.zip', { projectId: String(mine) });
        const read = (await call('GET', `/api/covered-pictures/${stay}`)).body;
        const headed = await call('PUT', `/api/covered-pictures/${stay}`, { ...read, heading: 'Another heading' });
        same('a part deleted for good does not come back with the author\'s next drawing',
            [once.status, mySet().some(c => parseCovers(c.covers).shapes.some(s => s.at?.[0] === 0.42)), read.shapes.some(s => s.n === n), headed.status, headed.body?.added], [200, true, false, 200, 0]);
    }

    // The learner deletes a part, takes the author's newer one, and restores their own: two cards of one part.
    {
        const [stay, mineOnce] = mySet();
        await call('DELETE', `/api/ai/flashcards/${mineOnce.id}`);
        for (const c of cardsIn(newer.nodes ?? newer.project?.nodes ?? newer.curriculum?.nodes)) if (c.uuid === mineOnce.uuid) c.back = 'Renamed by the author';
        theirZip.file(courseName, JSON.stringify(newer));
        const zipped = new FormData();
        zipped.set('file', new Blob([await theirZip.generateAsync({ type: 'nodebuffer' })]), 'anatomy.zip');
        zipped.set('projectId', String(mine));
        zipped.set('choices', JSON.stringify({ [`card:${mineOnce.uuid}:deleted`]: 'file' }));
        const took = await call('POST', '/api/course-updates/commit', zipped);
        await call('POST', `/api/deleted/flashcards/${mineOnce.id}/restore`);
        const ask = parseCovers(mineOnce.covers).ask, twins = () => mySet().filter(c => parseCovers(c.covers).ask === ask);
        const page = (await call('GET', `/api/covered-pictures/${mineOnce.id}`)).body;
        const put = await call('PUT', `/api/covered-pictures/${mineOnce.id}`, { ...page, shapes: page.shapes.map(s => (s.n === ask ? { ...s, at: [0.33, 0.33, 0.44, 0.44] } : s)) });
        same('…and the one opened stands for it in the editor', page.cards.find(c => c.n === ask)?.id, mineOnce.id);
        same('a part with two cards is saved from either, on both', [took.status, twins().length, put.status, mySet().every(c => parseCovers(c.covers).shapes.some(s => s.n === ask && s.at[0] === 0.33))], [200, 2, 200, true]);
        same('…and the answer lists the one opened', put.body?.cards.find(c => c.n === ask)?.id, mineOnce.id);
        const off = await call('PUT', `/api/covered-pictures/${stay.id}`, { ...put.body, shapes: put.body.shapes.filter(s => s.n !== ask) });
        same('…and taken away with both, which the answer names', [off.status, off.body?.removed, off.body?.removedIds?.includes(mineOnce.id), twins().length], [200, 2, true, 0]);
    }

    // A file written by hand names no set: the cards of one drawing are one picture all the same.
    {
        const { setInFile } = await import(`${B}coverSets.js`);
        const drawing = (ask, x = 0.1) => ({ ask, hide: 'all', w: 800, h: 600, shapes: [box(1, x, 'One'), box(2, 0.3, 'Two')] });
        const ids = [setInFile(1, drawing(1), 'a'), setInFile(1, drawing(2), 'a'), setInFile(1, drawing(1, 0.2), 'a'), setInFile(1, drawing(1), 'b')];
        same('cards of a file without sets share one by drawing and picture', [ids[0] === ids[1], new Set(ids).size], [true, 3]);
    }

    // The file has another picture, drawn again. The one here stays, whole, while any card of it does.
    {
        const newHash = 'cd'.repeat(32);
        const course = async () => {
            const { set: from, projectId } = (await send(other, { heading: 'Whole', hide: 'all', shapes: [box(1, 0.1, 'P'), box(2, 0.3, 'Q'), box(3, 0.5, 'R')] }, picture(822, 600))).body;
            const added = await upload('/api/import/bundle', 'bundle', Buffer.from(await (await fetch(`${base}/api/export/${projectId}/bundle`)).arrayBuffer()), 'whole.zip');
            const id = added.body?.projectId ?? added.body?.project?.id ?? added.body?.id;
            const cards = () => cardsOf(id).filter(c => c.cover_set === from || c.front === 'Whole');
            const known = one('SELECT hash, mime, kind, size, filename FROM media_files WHERE project_id = ? AND hash = ?', id, JSON.parse(cards()[0].media).front[0].hash);
            const had = (await call('GET', `/api/export/${id}`)).body;
            for (const r of all('SELECT id FROM live_flashcards WHERE cover_set = ? AND node_id = ?', from, other)) db.prepare('DELETE FROM flashcards WHERE id = ?').run(r.id);
            const renewed = ({ drop = null, sets = true, change = () => {}, choices = {}, choose = null } = {}) => {
                const e = structuredClone(had), theirs = cardsIn(e.nodes).filter(c => c.front === 'Whole');
                for (const c of theirs) {
                    Object.assign(c.covers, { picture: newHash, shapes: c.covers.shapes.filter(s => s.name !== drop).map(s => ({ ...s, at: [s.at[0], 0.7, s.at[2], 0.8] })) });
                    if (!sets) delete c.covers.set;
                    c.media = { front: [{ name: 'whole-new.png', kind: 'image' }], back: [] };
                }
                const out = (nodes) => { for (const n of nodes) { if (n.flashcards) n.flashcards = n.flashcards.filter(c => !(c.front === 'Whole' && c.back === drop)); out(n.children ?? []); } };
                if (drop) out(e.nodes);
                change(theirs, e);
                const p = planCourseUpdate({ upstream: readFileCourse(installed.project.fields, tree(e).nodes, { withMedia: true }), local: readInstalledCourse(id), base: readBase(id), choices: choose ? { [`card:${choose}:covers`]: 'file' } : choices });
                applyCourseUpdate(id, p, { mediaByName: new Map([['whole-new.png', { ...known, hash: newHash }]]) });
                return p;
            };
            const open = async () => (await call('GET', `/api/covered-pictures/${cards()[0].id}`)).body;
            const save = async (shapes) => { const page = await open(); return call('PUT', `/api/covered-pictures/${page.cardId}`, { ...page, shapes: shapes(page) }); };
            const move = (names) => save(page => page.shapes.map(s => (names.includes(s.name) ? { ...s, at: [s.at[0] + 0.02, 0.1, s.at[2] + 0.02, 0.2] } : s)));
            const state = () => [cards().length, new Set(cards().map(c => JSON.parse(c.media).front[0].hash === newHash)).size, cards().some(c => parseCovers(c.covers).shapes.some(s => s.at[1] === 0.7))];
            return { id, had, known, cards, renewed, open, save, move, state };
        };
        const plainOne = await course();
        plainOne.renewed();
        same('a picture the file replaces is replaced on every card', [plainOne.cards().every(c => JSON.parse(c.media).front[0].hash === newHash), plainOne.state()], [true, [3, 1, true]]);
        const withOwn = await course();
        await withOwn.save(page => [...page.shapes, box(page.highest + 1, 0.8, 'Mine')]);
        const ownPlan = withOwn.renewed();
        same('…but stays whole when the learner added a part to it, and the preview says so', [withOwn.state(), ownPlan.summary.nothing, ownPlan.summary.keptRemoved], [[4, 1, false], false, 1]);
        const dropped = await course();
        await dropped.move(['P']);
        dropped.renewed({ drop: 'P' });
        same('…or changed a part the file no longer has', dropped.state(), [3, 1, false]);
        const studied = await course();
        db.prepare('UPDATE flashcards SET review_count = 3 WHERE id = ?').run(studied.cards()[0].id);
        studied.renewed({ drop: 'P' });
        same('…or studied one', studied.state(), [3, 1, false]);
        const unstudied = await course();
        unstudied.renewed({ drop: 'P' });
        same('…while a part the file no longer has and nobody studied goes, with the old picture', [unstudied.cards().map(c => c.back), unstudied.state()], [['Q', 'R'], [2, 1, true]]);
        const nameless = await course();
        await nameless.move(['P']);
        nameless.renewed({ sets: false });
        same('…and in a file that names no sets', nameless.state(), [3, 1, false]);
        const half = await course();
        await half.move(['P', 'Q']);
        const [, q] = half.cards();
        const answered = [half.renewed({ choose: q.uuid }), half.renewed({ choose: q.uuid })];
        same('…and the preview says the picture stays', answered.map(p => p.summary.keptRemoved), [1, 1]);
        const unmade = await course();
        await unmade.move(['P']);
        unmade.renewed({ change: (theirs) => { const c = theirs.find(x => x.back === 'P'); delete c.covers; } });
        same('a part the file makes a plain card of, and the learner moved, keeps the picture too', unmade.state(), [3, 1, false]);
        const lonely = await course();
        await lonely.save(page => [...page.shapes, box(page.highest + 1, 0.8, 'Mine')]);
        for (const c of lonely.cards().filter(c => c.back !== 'Mine')) await call('DELETE', `/api/ai/flashcards/${c.id}`);
        const lonelyPlan = lonely.renewed({ change: (theirs, e) => { e.nodes[0].flashcards = [...(e.nodes[0].flashcards ?? []), { ...structuredClone(theirs[0]), uuid: '7c1f4d1e-20a1-4a38-9d43-1f0c5d9be005', back: 'S', covers: { ...structuredClone(theirs[0].covers), ask: 1_234_570, shapes: [box(1_234_570, 0.7, 'S')] } }]; } });
        same('…and so does the learner\'s own part, the only one left', [lonely.cards().map(c => c.back), lonely.state()[2], lonelyPlan.summary.keptRemoved], [['Mine'], false, 1]);
        const joining = await course();
        await joining.save(page => [...page.shapes, box(page.highest + 1, 0.8, 'Mine')]);
        const plainCard = cardsOf(joining.id).find(c => !c.covers && !c.media) ?? one("SELECT f.* FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ? AND f.covers IS NULL AND f.media IS NULL", joining.id);
        const joinPlan = joining.renewed({ change: (theirs, e) => Object.assign(cardsIn(e.nodes).find(c => c.uuid === plainCard.uuid), { media: theirs[0].media, covers: { ...structuredClone(theirs[0].covers), ask: 1_234_571, shapes: [...theirs[0].covers.shapes, box(1_234_571, 0.7, 'T')] } }) });
        const plainNow = one('SELECT covers, media FROM flashcards WHERE id = ?', plainCard.id);
        same('…and a card with no picture that the file makes a part of the new one stays as it is', [joining.state(), plainNow, joinPlan.summary.keptRemoved], [[4, 1, false], { covers: null, media: null }, 1]);
        const unnamed = await course();
        db.prepare("UPDATE flashcards SET review_count = 3 WHERE cover_set = ? AND node_id IN (SELECT id FROM nodes WHERE project_id = ?)").run(unnamed.cards()[0].cover_set, unnamed.id);
        unnamed.renewed({ change: (theirs) => { for (const c of theirs) delete c.uuid; } });
        same('studied cards of a file without card ids are matched by their part, and take the new picture', [unnamed.state(), unnamed.cards().every(c => c.review_count === 3)], [[3, 1, true], true]);
        // Two pictures without a heading have the same numbers: only the names tell them apart.
        const otherPicture = await course();
        db.prepare("UPDATE flashcards SET review_count = 3 WHERE cover_set = ? AND node_id IN (SELECT id FROM nodes WHERE project_id = ?)").run(otherPicture.cards()[0].cover_set, otherPicture.id);
        const wasNamed = otherPicture.cards().map(c => c.back);
        otherPicture.renewed({ sets: false, change: (theirs) => { for (const c of theirs) { delete c.uuid; c.back = `Bone ${c.covers.ask}`; c.covers.shapes = c.covers.shapes.map(s => ({ ...s, name: `Bone ${s.n}` })); } } });
        same('…while another picture with the same numbers does not take their reviews', [wasNamed.every(name => otherPicture.cards().some(c => c.back === name && c.review_count === 3)), otherPicture.cards().some(c => /^Bone/.test(c.back) && c.review_count)], [true, false]);
        // The same file again, or with a part renamed, for cards without ids: each is still the card it was.
        // The plain export names no pictures; a full file does.
        const pictureOf = (c) => JSON.parse(c.media).front[0].name, withPicture = (f, name) => { f.media = { front: [{ name, kind: 'image' }], back: [] }; };
        for (const sets of [true, false]) {
            const says = `in a file that names ${sets ? 'its' : 'no'} sets`;
            const again = async (mine, theirs) => {
                const c = await course(), [first] = c.cards(), was = c.cards().length;
                db.prepare('UPDATE flashcards SET review_count = 3 WHERE id = ?').run(first.id);
                if (mine) await call('PUT', `/api/ai/flashcards/${first.id}`, { back: mine });
                const e = structuredClone(c.had);
                for (const f of cardsIn(e.nodes).filter(x => x.front === 'Whole')) {
                    delete f.uuid;
                    withPicture(f, pictureOf(first));
                    if (!sets) delete f.covers.set;
                    if (theirs && f.covers.ask === parseCovers(first.covers).ask) f.back = theirs;
                    if (theirs) f.covers.shapes = f.covers.shapes.map(s => (s.n === parseCovers(first.covers).ask ? { ...s, name: theirs } : s));
                }
                applyCourseUpdate(c.id, planCourseUpdate({ upstream: readFileCourse(installed.project.fields, tree(e).nodes, { withMedia: true }), local: readInstalledCourse(c.id), base: readBase(c.id) }), { mediaByName: new Map([[pictureOf(first), c.known]]) });
                const now = c.cards().find(x => x.id === first.id);
                return [c.cards().length - was, now?.review_count, now?.back];
            };
            same(`a part whose name the learner lengthened is not added again, ${says}`, await again('P, the long one', null), [0, 3, 'P, the long one']);
            same(`…and one the file renames keeps its reviews, ${says}`, await again(null, 'P put right'), [0, 3, 'P put right']);
        }
        const renamedToo = await course(), [old] = renamedToo.cards();
        renamedToo.renewed({ change: (theirs) => { for (const c of theirs) { delete c.uuid; if (c.covers.ask === parseCovers(old.covers).ask) c.back = 'Renamed'; } } });
        same('…also where its picture is another one now', [renamedToo.state(), renamedToo.cards().find(c => c.id === old.id)?.back], [[3, 1, true], 'Renamed']);
        const update = (c, change) => {
            const e = structuredClone(c.had), theirs = cardsIn(e.nodes).filter(x => x.front === 'Whole');
            for (const f of theirs) { delete f.uuid; withPicture(f, pictureOf(c.cards()[0])); }
            change(theirs, e);
            applyCourseUpdate(c.id, planCourseUpdate({ upstream: readFileCourse(installed.project.fields, tree(e).nodes, { withMedia: true }), local: readInstalledCourse(c.id), base: readBase(c.id) }), { mediaByName: new Map([[pictureOf(c.cards()[0]), c.known]]) });
        };
        for (const [what, other] of [['', (c) => { delete c.covers.set; }], [', in a file written by hand', (c) => { delete c.covers.set; delete c.covers.picture; }], [', in a set the file calls something else', (c) => { c.covers.set = '5b0c8d2e-6f1a-4c37-8a55-2d9e7f3b1a64'; }]]) {
            const both = await course(), [part] = both.cards(), its = parseCovers(part.covers).ask;
            db.prepare('UPDATE flashcards SET review_count = 3 WHERE id = ?').run(part.id);
            update(both, (theirs) => { for (const c of theirs) {
                other(c);
                if (c.covers.ask === its) c.back = 'Moved and renamed';
                c.covers.shapes = c.covers.shapes.map(s => (s.n === its ? { ...s, name: 'Moved and renamed', at: [0.7, 0.8, 0.8, 0.9] } : s));
            } });
            same(`…and one the file renames and moves at once${what}`, [both.cards().map(c => c.back), both.cards()[0].review_count], [['Moved and renamed', 'Q', 'R'], 3]);
        }
        // Another drawing that shares one name with this one: the other numbers are other parts there.
        for (const [what, other] of [['on another picture', (c) => { delete c.covers.set; delete c.covers.picture; }], ['in a set of its own', (c) => { c.covers.set = '5b0c8d2e-6f1a-4c37-8a55-2d9e7f3b1a64'; }]]) {
            const apart = await course(), [shared, ...others] = apart.cards(), stays = parseCovers(shared.covers).ask;
            db.prepare('UPDATE flashcards SET review_count = 3 WHERE cover_set = ? AND node_id IN (SELECT id FROM nodes WHERE project_id = ?)').run(shared.cover_set, apart.id);
            update(apart, (theirs) => { for (const c of theirs) {
                other(c);
                if (c.covers.ask !== stays) c.back = `Organ ${c.covers.ask}`;
                c.covers.shapes = c.covers.shapes.map(s => (s.n === stays ? s : { ...s, name: `Organ ${s.n}`, at: [s.at[0], 0.85, s.at[2], 0.95] }));
            } });
            const now = apart.cards(), organs = now.filter(c => /^Organ/.test(c.back));
            same(`…while the other parts of a drawing ${what} that shares one name do not take these reviews`, [others.map(o => now.find(c => c.id === o.id)?.back), organs.map(c => c.review_count || 0)], [others.map(o => o.back), [0, 0]]);
            // Where a card's own cover lies: one number for two parts in a set would give one of them the other's place.
            const places = (list) => list.map(c => { const k = parseCovers(c.covers); return k.shapes.filter(s => s.n === k.ask).map(s => s.at[1]); });
            same('…and every card asks its own place', [places(others.map(o => now.find(c => c.id === o.id))), places(organs), new Set(organs.map(c => c.cover_set)).size, organs[0].cover_set === shared.cover_set], [places(others), [[0.85], [0.85]], 1, false]);
        }
        {
            // The same with the learner's cards deleted, and brought back after the update. A later edition adds a part to the drawing.
            const back = await course(), [first, ...away] = back.cards(), only = parseCovers(first.covers).ask;
            const askedAt = (c) => { const k = parseCovers(c.covers); return k.shapes.filter(s => s.n === k.ask).map(s => s.at[1]); };
            db.prepare('UPDATE flashcards SET review_count = 3 WHERE cover_set = ? AND node_id IN (SELECT id FROM nodes WHERE project_id = ?)').run(first.cover_set, back.id);
            for (const c of away) await call('DELETE', `/api/ai/flashcards/${c.id}`);
            const organs = (more) => (theirs, e) => {
                for (const c of theirs) {
                    delete c.covers.set; delete c.covers.picture;
                    if (c.covers.ask !== only) c.back = `Organ ${c.covers.ask}`;
                    c.covers.shapes = c.covers.shapes.map(s => (s.n === only ? s : { ...s, name: `Organ ${s.n}`, at: [s.at[0], 0.85, s.at[2], 0.95] }));
                    if (more) c.covers.shapes.push(box(4, 0.7, 'Organ 4'));
                }
                if (more) e.nodes[0].flashcards = [...(e.nodes[0].flashcards ?? []), { ...structuredClone(theirs[0]), back: 'Organ 4', covers: { ...structuredClone(theirs[0].covers), ask: 4 } }];
            };
            update(back, organs(false));
            for (const c of away) await call('POST', `/api/deleted/flashcards/${c.id}/restore`);
            const now = back.cards(), theirs = now.filter(c => /^Organ/.test(c.back));
            same('…nor the numbers of cards the learner deleted and brings back', [away.map(o => askedAt(now.find(c => c.id === o.id) ?? o)), now.length, theirs.map(askedAt)], [away.map(askedAt), 5, [[0.85], [0.85]]]);
            update(back, organs(true));
            const later = back.cards(), fourth = later.find(c => c.back === 'Organ 4');
            same('…and a part a later edition adds goes to the drawing it is on', [later.length, fourth?.cover_set === theirs[0].cover_set], [6, true]);
        }
        const mineNamed = await course(), [own] = mineNamed.cards();
        await call('PUT', `/api/ai/flashcards/${own.id}`, { back: 'My own word' });
        mineNamed.renewed({ sets: false, change: (theirs) => { for (const c of theirs) delete c.uuid; } });
        same('…and one the learner renamed, where the file has another picture', mineNamed.cards().map(c => c.back).sort(), ['My own word', 'Q', 'R']);
        const joined = await course();
        await joined.save(page => [...page.shapes, box(page.highest + 1, 0.8, 'Mine')]);
        const mineN = parseCovers(joined.cards().find(c => c.back === 'Mine').covers).ask;
        update(joined, (theirs, e) => { e.nodes[0].flashcards = [...(e.nodes[0].flashcards ?? []), { ...structuredClone(theirs[0]), back: 'Theirs', covers: { ...structuredClone(theirs[0].covers), ask: mineN, shapes: [...theirs[0].covers.shapes, box(mineN, 0.65, 'Theirs')] } }]; });
        same('…while a part the learner added is not taken for the file\'s new one', joined.cards().map(c => c.back).sort(), ['Mine', 'P', 'Q', 'R', 'Theirs']);
        const redrawn = await course();
        db.prepare('UPDATE flashcards SET review_count = 3 WHERE id = ?').run(redrawn.cards()[0].id);
        const elsewhere = structuredClone(redrawn.had);
        for (const c of cardsIn(elsewhere.nodes).filter(x => x.front === 'Whole')) {
            delete c.uuid; delete c.covers.set;
            withPicture(c, pictureOf(redrawn.cards()[0]));
            c.back = `Muscle ${c.covers.ask}`;
            c.covers.shapes = c.covers.shapes.map(s => ({ ...s, name: `Muscle ${s.n}`, at: [s.at[0], 0.8, s.at[2], 0.9] }));
        }
        const drawnAgain = planCourseUpdate({ upstream: readFileCourse(installed.project.fields, tree(elsewhere).nodes, { withMedia: true }), local: readInstalledCourse(redrawn.id), base: readBase(redrawn.id) });
        same('…while another drawing on the same picture does not take its reviews', ['update', 'insert'].map(op => drawnAgain.ops.filter(o => o.op === op && (op === 'insert' || redrawn.cards().some(c => c.uuid === o.uuid))).length), [0, 3]);
        const ownDrawing = await course();
        for (const c of ownDrawing.cards()) db.prepare("DELETE FROM course_base WHERE project_id = ? AND kind = 'card' AND uuid = ?").run(ownDrawing.id, c.uuid);
        const drawnHere = ownDrawing.cards().map(c => [c.id, JSON.parse(c.media).front[0].hash]);
        ownDrawing.renewed({ change: (theirs) => { for (const c of theirs) delete c.uuid; } });
        same('…and a picture the learner covered here is never taken for the file\'s', drawnHere.filter(([id, hash]) => ownDrawing.cards().some(c => c.id === id && JSON.parse(c.media).front[0].hash === hash)).length, drawnHere.length);
        // A file without pictures moves a part; another part was deleted here for good.
        const bare = await course(), purged = bare.cards()[0].id;
        await call('DELETE', `/api/ai/flashcards/${purged}`);
        await call('DELETE', `/api/deleted/flashcards/${purged}`);
        const moved = structuredClone(bare.had);
        for (const c of cardsIn(moved.nodes).filter(c => c.front === 'Whole')) c.covers.shapes = c.covers.shapes.map(s => (s.name === 'Q' ? { ...s, at: [0.3, 0.6, 0.4, 0.7] } : s));
        applyCourseUpdate(bare.id, planCourseUpdate({ upstream: readFileCourse(installed.project.fields, tree(moved).nodes, { withMedia: false }), local: readInstalledCourse(bare.id), base: readBase(bare.id) }));
        same('a part deleted for good stays off the drawing a file without pictures brings', parseCovers(bare.cards()[0].covers).shapes.map(s => [s.name, s.at[1]]), [['Q', 0.6], ['R', 0.1]]);
        // Two drawings that fit alone, together more points than a synced text holds.
        const wide = await course();
        const ring = (n) => ({ n, kind: 'polygon', points: Array.from({ length: 70 }, (_, i) => [0.1234 + 0.7 * Math.abs(Math.cos(i / 11)) + n / 100_000, 0.1234 + 0.7 * Math.abs(Math.sin(i / 11)) + n / 100_000]) });
        const [first, second] = wide.cards();
        for (const [c, from] of [[first, 0], [second, 100]]) {
            const shapes = Array.from({ length: 100 }, (_, i) => ring(from + i + 1));
            db.prepare('UPDATE flashcards SET covers = ? WHERE id = ?').run(coversColumn({ ...parseCovers(c.covers), ask: from + 1, shapes }), c.id);
        }
        await call('DELETE', `/api/ai/flashcards/${wide.cards()[2].id}`);
        const { settleCoverSet: settle } = await import(`${B}coverSets.js`);
        settle(first.cover_set, wide.id);
        const points = parseCovers(wide.cards()[0].covers).shapes.reduce((n, s) => n + (s.points?.length ?? 0), 0);
        const written = JSON.parse(wide.cards()[0].covers).shapes.reduce((n, s) => n + (s.points?.length ?? 0), 0);
        same('drawings put together hold no more outline points than one picture may', [written <= 7000, written === points, settle(first.cover_set, wide.id)], [true, true, 0]);
        same('the file\'s cover chosen for one card of it is asked about again, not dropped unsaid', [half.state(), answered.map(p => p.conflicts.some(c => c.uuid === q.uuid && c.field === 'covers'))], [[3, 1, false], [true, true]]);

        // A part that is new in a file without sets is one of the picture here.
        const { projectId } = one('SELECT n.project_id AS projectId FROM nodes n WHERE n.id = ?', other), grow = await course();
        const e = (await call('GET', `/api/export/${grow.id}`)).body, theirs = cardsIn(e.nodes).filter(c => c.front === 'Whole');
        const fourth = { ...structuredClone(theirs[0]), uuid: '7c1f4d1e-20a1-4a38-9d43-1f0c5d9be004', back: 'S' };
        fourth.covers.ask = 1_234_569;
        const names = JSON.parse(grow.cards()[0].media).front[0];
        for (const c of [...theirs, fourth]) { c.media = { front: [{ name: names.name, kind: 'image' }], back: [] }; delete c.covers.set; c.covers.shapes = [...theirs[0].covers.shapes.filter(s => s.n < 1_000_000), box(1_234_569, 0.7, 'S')]; }
        e.nodes[0].flashcards = [...(e.nodes[0].flashcards ?? []), fourth];
        const file = one('SELECT hash, mime, kind, size, filename FROM media_files WHERE project_id = ? AND hash = ?', grow.id, names.hash);
        applyCourseUpdate(grow.id, planCourseUpdate({ upstream: readFileCourse(installed.project.fields, tree(e).nodes, { withMedia: true }), local: readInstalledCourse(grow.id), base: readBase(grow.id) }), { mediaByName: new Map([[names.name, file]]) });
        const page = await grow.open(), again = await call('PUT', `/api/covered-pictures/${page.cardId}`, { ...page, heading: 'Whole' });
        same('a part added by a file without sets joins the picture here', [projectId !== grow.id, new Set(grow.cards().map(c => c.cover_set)).size, page.cards.map(c => c.name), again.body?.added], [true, 1, ['P', 'Q', 'R', 'S'], 0]);
        for (const c of [plainOne, withOwn, dropped, studied, unstudied, nameless, half, unmade, lonely, joining, unnamed, otherPicture, ownDrawing, bare, wide, grow]) await call('DELETE', `/api/projects/${c.id}`);
    }

    // An update made before cards could hold covers, undone by this version. The stored
    // fingerprint named the card columns of that time, so it is worked out here from those.
    const undo = JSON.parse(one('SELECT undo FROM course_upstream WHERE project_id = ?', freshId).undo);
    db.prepare('UPDATE flashcards SET covers = NULL, cover_set = NULL WHERE node_id IN (SELECT id FROM nodes WHERE project_id = ?)').run(freshId);
    const then = createHash('sha256').update(JSON.stringify(one('SELECT name, description, content_language, learning_language, version FROM projects WHERE id = ?', freshId)));
    const topics = 'SELECT id FROM live_nodes nodes WHERE project_id = ?';
    for (const [t, sql, cols] of [
        ['nodes', 'SELECT * FROM live_nodes nodes WHERE project_id = ?', ['title', 'description', 'is_note', 'role', 'parent_id', 'position', 'generated_by']],
        ['resources', `SELECT * FROM live_resources resources WHERE node_id IN (${topics})`, ['node_id', 'title', 'url', 'type', 'position']],
        ['flashcards', `SELECT * FROM live_flashcards flashcards WHERE node_id IN (${topics}) AND photo_uuid IS NULL`, ['node_id', 'front', 'back', 'extra', 'extra_front', 'media', 'generated_by']],
        ['quizzes', `SELECT * FROM live_quizzes quizzes WHERE node_id IN (${topics})`, ['node_id', 'title', 'questions']],
    ]) for (const r of all(`${sql} ORDER BY id`, freshId)) then.update(JSON.stringify([t, r.id, ...cols.map(c => r[c] ?? null)]));
    db.prepare('UPDATE course_upstream SET undo = ? WHERE project_id = ?').run(JSON.stringify({ ...undo, after: then.digest('hex') }), freshId);
    same('an update made by an earlier version can still be undone', (await call('GET', `/api/course-updates/${freshId}/undo`)).body?.available, true);

    // The full file with its picture taken out.
    const zip = await JSZip.loadAsync(bundle);
    const pictures = Object.keys(zip.files).filter(n => /media\/.+/.test(n) && !zip.files[n].dir);
    for (const n of pictures) zip.remove(n);
    const without = await upload('/api/import/bundle', 'bundle', await zip.generateAsync({ type: 'nodebuffer' }), 'anatomy.zip');
    ok('a full file without its pictures: the cards are left out, counted out and said to be', pictures.length > 0 && without.body?.cardCount === 1
        && without.body.warnings.some(w => w.startsWith(`${cardsOf(project).length} card(s) that ask for a covered part`)), without.body);

    // To Anki: one note a picture, never the bare picture as a card's front.
    const { exportProjectApkg } = await import(`${B}ankiExport.js`);
    const { mediaStorage } = await import(`${B}vaultStorage.js`);
    const apkg = await exportProjectApkg({ db, mediaStorage }, project);
    const sets = new Set(cardsOf(project).map(c => c.cover_set)).size;
    same('an Anki file holds each covered picture as one note with its covers', [apkg.stats.notes, apkg.stats.cards], [sets + 1, cardsOf(project).length + 1]);

    // A file someone wrote or broke by hand.
    const bad = structuredClone(edition);
    const [first] = cardsIn(bad.nodes ?? bad.project?.nodes ?? bad.curriculum?.nodes).filter(c => c.covers);
    first.covers = { set: 'nope', ask: 9, shapes: 'none' };
    first.front = ''; first.back = '';
    const said = tree(bad);
    ok('covers that ask nothing drop their card with a reason', said.warnings.some(w => /cover/i.test(w)) && cardsIn(said.nodes).filter(c => c.covers).length === target.length - 1, said.warnings);
}

{
    const alone = (await send(other, { shapes: [box(1, 0.1, 'First'), box(2, 0.3, 'Second'), box(3, 0.5, 'Third')] }, picture(830, 600))).body.cards.map(c => c.id);
    for (const id of alone) await call('DELETE', `/api/ai/flashcards/${id}`);
    await call('POST', `/api/deleted/flashcards/${alone[1]}/restore`);
    same('a part restored while the others stay deleted covers only itself', parseCovers(one('SELECT covers FROM flashcards WHERE id = ?', alone[1]).covers).shapes.map(s => s.name), ['Second']);
    await call('POST', `/api/deleted/flashcards/${alone[0]}/restore`);
    same('…and the next one joins it', alone.slice(0, 2).map(id => parseCovers(one('SELECT covers FROM flashcards WHERE id = ?', id).covers).shapes.length), [2, 2]);
    for (const id of alone.slice(0, 2)) await call('DELETE', `/api/ai/flashcards/${id}`);
    for (const id of alone.slice(0, 2)) await call('DELETE', `/api/deleted/flashcards/${id}`);
    await call('POST', `/api/deleted/flashcards/${alone[2]}/restore`);
    same('…and one restored after the others went for good covers nothing of theirs', parseCovers(one('SELECT covers FROM flashcards WHERE id = ?', alone[2]).covers).shapes.map(s => s.name), ['Third']);
    await call('DELETE', `/api/ai/flashcards/${alone[2]}`);
}

// ---------------------------------------------------------------------------
section('sync');
{
    const { encodeByKey, readRow, wireContext } = await import(`${B}syncWire.js`);
    const card = one('SELECT uuid, covers, cover_set FROM live_flashcards WHERE cover_set = ? ORDER BY id', set);
    const ctx = wireContext(db);
    const sent = encodeByKey(ctx, 'flashcards', card.uuid);
    same('a card travels with its covers and its set', [JSON.stringify(parseCovers(sent?.v?.covers)), sent?.v?.cover_set], [JSON.stringify(parseCovers(card.covers)), card.cover_set]);
    ok('…and is taken back in', readRow(ctx, structuredClone(sent)).ok === true, readRow(ctx, structuredClone(sent)));
    // Two computers that each added a part: the rows meet, every card with the drawing of the one that wrote it.
    const { settleCoverSets } = await import(`${B}coverSets.js`);
    const rows = () => all('SELECT f.id, f.uuid, f.covers FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE f.cover_set = ? AND n.project_id = ? ORDER BY f.uuid', set, project);
    const tidy = rows();
    same('drawings that agree are left alone', settleCoverSets(), 0);
    const apart = (turn) => tidy.forEach((r, i) => {
        const v = parseCovers(r.covers), unknown = tidy.map(x => parseCovers(x.covers).ask).filter((n, j) => n !== v.ask && (i + j + turn) % 2);
        db.prepare('UPDATE flashcards SET covers = ? WHERE id = ?').run(coversColumn({ ...v, shapes: v.shapes.filter(s => !unknown.includes(s.n)) }), r.id);
    });
    const ends = [0, 1].map(turn => { apart(turn); const n = settleCoverSets(); return { n, rows: rows(), left: settleCoverSets() }; });
    ok('…and put together again when they part: each card covers every part', ends.every(e => e.n > 0 && e.rows.every(r => parseCovers(r.covers).shapes.length === tidy.length)), ends.map(e => e.n));
    ok('…with nothing left to change after it', ends.every(e => e.left === 0), ends.map(e => e.left));
    // A card deleted elsewhere: the drawings still agree, and still cover its part.
    const [gone, ...stay] = tidy;
    const { softDelete, restore } = await import(`${B}softDelete.js`);
    softDelete('flashcards', gone.id, { at: '2026-12-01T09:00:00.000Z' });
    const partOfGone = parseCovers(gone.covers).ask;
    ok('a part whose card was deleted goes from the drawings that still agree on it', settleCoverSets() === stay.length && rows().every(r => !parseCovers(r.covers).shapes.some(s => s.n === partOfGone)) && settleCoverSets() === 0, rows().map(r => parseCovers(r.covers).shapes.map(s => s.n)));
    restore('flashcards', gone.id);
    settleCoverSets();
    const lone = (await send(other, { hide: 'all', shapes: [box(1, 0.1, 'Kept'), box(2, 0.3, 'Dropped')] }, picture(820, 600))).body;
    softDelete('flashcards', lone.cards[1].id);
    settleCoverSets();
    same('…also from the one card left of a picture', parseCovers(one('SELECT covers FROM flashcards WHERE id = ?', lone.cards[0].id).covers).shapes.map(s => s.name), ['Kept']);

    // Without sync nothing puts the drawings together before the deleted card's row is gone.
    const emptied = (await send(other, { hide: 'all', shapes: [box(1, 0.1, 'Kept'), box(2, 0.3, 'Purged')] }, picture(822, 600))).body;
    await call('DELETE', `/api/ai/flashcards/${emptied.cards[1].id}`);
    await call('DELETE', `/api/deleted/flashcards/${emptied.cards[1].id}`);
    same('a part removed for good is not on the picture when it is opened again', (await call('GET', `/api/covered-pictures/${emptied.cards[0].id}`)).body.shapes?.map(s => s.name), ['Kept']);

    // One removed on another computer while it was edited here, with no word on it.
    const { restoreKept, restoreState } = await import(`${B}syncRestore.js`);
    const { ensureKept } = await import(`${B}syncProtocol.js`);
    const wordless = (await send(other, { hide: 'all', shapes: [box(1, 0.1)] }, picture(830, 600))).body.cards[0];
    const line = encodeByKey(wireContext(db), 'flashcards', one('SELECT uuid FROM flashcards WHERE id = ?', wordless.id).uuid);
    db.prepare('DELETE FROM flashcards WHERE id = ?').run(wordless.id);
    const entry = { id: 1, tbl: 'flashcards', row_key: line.k, reason: 'gone', data: line.v };
    same('a covered card without a word can be put back from sync\'s list', [restoreState(db, entry), restoreState(db, { ...entry, data: { ...line.v, covers: { ask: 4, shapes: [] } } })], ['ready', 'no_text']);
    (await import(`${B}syncChanges.js`)).enableSync(db);
    ensureKept(db);
    const keptAt = '2026-12-01T10:00:00.000Z';
    const cols = db.prepare("SELECT name FROM pragma_table_info('sync_kept')").pluck().all();
    const rowOfList = { tbl: 'flashcards', row_key: line.k, grp: 'row', reason: 'gone', kept_at: keptAt, data: JSON.stringify(line.v) };
    const use = Object.keys(rowOfList).filter(c => cols.includes(c));
    const list = (entry) => Number(db.prepare(`INSERT INTO sync_kept (${use.join(', ')}) VALUES (${use.map(() => '?').join(', ')})`).run(...use.map(c => entry[c])).lastInsertRowid);
    const listed = list(rowOfList);
    const put = restoreKept(db, listed, keptAt);
    same('…and is the same card again, with its picture', [put.ok, count('SELECT cover_set FROM live_flashcards WHERE uuid = ?', line.k)], [true, line.v.cover_set]);

    // …whose picture was drawn on without it meanwhile.
    const { syncRestoreHooks } = await import(`${B}routes/sync.js`);
    const two = (await send(other, { hide: 'all', shapes: [box(1, 0.1, 'Stays'), box(2, 0.3, 'Put back')] }, picture(834, 600))).body;
    const lost = encodeByKey(wireContext(db), 'flashcards', one('SELECT uuid FROM flashcards WHERE id = ?', two.cards[1].id).uuid);
    await call('DELETE', `/api/ai/flashcards/${two.cards[1].id}`);
    await call('DELETE', `/api/deleted/flashcards/${two.cards[1].id}`);
    const drawnOn = () => parseCovers(one('SELECT covers FROM flashcards WHERE id = ?', two.cards[0].id).covers).shapes.map(s => s.name);
    const without = drawnOn();
    const again = restoreKept(db, list({ ...rowOfList, row_key: lost.k, data: JSON.stringify(lost.v) }), keptAt, { hooks: syncRestoreHooks });
    same('…and the picture\'s other cards cover it again', [without, again.ok, drawnOn()], [['Stays'], true, ['Stays', 'Put back']]);

    ok('covers that are no drawing are refused at the door', readRow(ctx, { ...sent, v: { ...sent.v, covers: '[1]' } }).ok === false);
}

// ---------------------------------------------------------------------------
section('deleting the whole picture');
{
    const ids = all('SELECT f.id FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE f.cover_set = ? AND n.project_id = ?', set, project).map(r => r.id);
    const gone = await call('DELETE', `/api/covered-pictures/${ids[0]}`);
    same('every card of it goes', [gone.status, gone.body?.removed], [200, ids.length]);
    const listed = async () => (await call('GET', '/api/deleted')).body.items.filter(i => i.table === 'flashcards' && ids.includes(i.id));
    const bin = await listed();
    ok('…to Recently deleted as one entry that says how many', bin.length === 1 && bin[0].cards === ids.length && ids.length > 1, bin);
    ok('…and that has something to be told apart by', !!bin[0]?.title, bin);
    // Without a title it goes by its parts, as many whole names as a row has room for.
    const long = ['Brachiocephalic artery', 'Superior vena cava', 'Right pulmonary arteries', 'Right pulmonary veins'];
    const untitled = await send(other, { shapes: long.map((n, i) => box(i + 1, 0.05 + i * 0.2, n)), hide: 'all', heading: '', note: '' }, picture(810, 600));
    const bare = untitled.body.cards.map(c => c.id);
    await call('DELETE', `/api/covered-pictures/${bare[0]}`);
    same('a picture without a title goes by its first names, none cut in two', (await call('GET', '/api/deleted')).body.items.find(i => bare.includes(i.id))?.title, 'Brachiocephalic artery, Superior vena cava, …');
    await call('DELETE', `/api/deleted/flashcards/${bare[0]}`);
    same('one of them brought back brings all of them', [(await call('POST', `/api/deleted/flashcards/${ids[1]}/restore`)).status, (await call('GET', `/api/covered-pictures/${ids[1]}`)).body.cards.map(c => c.id).sort(), (await listed()).length], [200, [...ids].sort(), 0]);

    // Two parts taken off in one save, the others moved after it.
    const before = (await call('GET', `/api/covered-pictures/${ids[0]}`)).body;
    const extra = [box(before.highest + 1, 0.55, 'Extra one'), box(before.highest + 2, 0.7, 'Extra two')];
    const edit = (shapes) => call('PUT', `/api/covered-pictures/${ids[0]}`, { shapes, hide: before.hide, heading: before.heading, note: before.note });
    const grown = (await edit([...before.shapes, ...extra])).body;
    const pair = grown.cards.filter(c => c.name.startsWith('Extra')).map(c => c.id);
    await edit(before.shapes);
    const moved = before.shapes.map(s => ({ ...s, at: [s.at[0], s.at[1], s.at[2], Math.min(1, s.at[3] + 0.05)], kind: 'box' }));
    await edit(moved);
    await call('POST', `/api/deleted/flashcards/${pair[0]}/restore`);
    const joined = (await call('GET', `/api/covered-pictures/${ids[0]}`)).body;
    const drawings = joined.cards.map(c => JSON.parse(one('SELECT covers FROM flashcards WHERE id = ?', c.id).covers).shapes);
    ok('parts removed together come back together, onto the drawing as it is now', pair.every(id => joined.cards.some(c => c.id === id))
        && drawings.every(d => JSON.stringify(d) === JSON.stringify(drawings[0]) && moved.every(m => d.some(s => s.n === m.n && s.at[3] === m.at[3]))), { pair, drawings });

    // One card deleted, then a topic that holds another: what is left covers its own part only.
    const apart = (await send(other, { hide: 'all', shapes: [box(1, 0.1, 'Here'), box(2, 0.3, 'Alone'), box(3, 0.5, 'There')] }, picture(838, 600))).body;
    const elsewhere = Number(insNode.run(project, sectionNode, 'Moved to', 0, 7).lastInsertRowid);
    db.prepare('UPDATE flashcards SET node_id = ? WHERE id = ?').run(elsewhere, apart.cards[2].id);
    const covered = (i) => parseCovers(one('SELECT covers FROM flashcards WHERE id = ?', apart.cards[i].id).covers).shapes.map(s => s.name);
    await call('DELETE', `/api/ai/flashcards/${apart.cards[1].id}`);
    same('a part deleted by its own card leaves the others\' drawing at once', [covered(0), covered(2)], [['Here', 'There'], ['Here', 'There']]);
    await call('DELETE', `/api/nodes/${elsewhere}`);
    const alone = covered(0);
    const topicBack = await call('POST', `/api/deleted/nodes/${elsewhere}/restore`);
    same('…as does one whose topic is deleted, and the topic brings it back to all', [alone, topicBack.status, covered(0), covered(2)], [['Here'], 200, ['Here', 'There'], ['Here', 'There']]);
    const trash = await import(`${B}softDelete.js`);
    trash.softDelete('nodes', elsewhere);
    const off = covered(0);
    trash.restore('nodes', elsewhere);
    same('…also where the outline\'s own Undo brings it back', [off, covered(0)], [['Here'], ['Here', 'There']]);
    const there = (await call('GET', `/api/covered-pictures/${apart.cards[2].id}`)).body;
    const renamed = await call('PUT', `/api/covered-pictures/${apart.cards[2].id}`, { ...there, shapes: there.shapes.map(s => ({ ...s, name: `${s.name}!` })) });
    same('a picture edited in one of two topics answers with that topic\'s cards', renamed.body?.rows?.map(r => [r.id, r.back]), [[apart.cards[2].id, 'There!']]);

    // Another file under the cards that are left, as a course update writes it: what comes back is on that one.
    const another = one('SELECT media FROM flashcards WHERE cover_set <> ? AND cover_set IS NOT NULL AND media IS NOT NULL ORDER BY id LIMIT 1', apart.set).media;
    const pictures = () => all("SELECT media, json_extract(covers, '$.w') AS w FROM live_flashcards WHERE cover_set = ? ORDER BY id", apart.set).map(r => [r.media === another, r.w]);
    const replaced = async (gone) => {
        db.prepare("UPDATE flashcards SET media = (SELECT media FROM flashcards WHERE id = ?), covers = json_set(covers, '$.w', 838) WHERE cover_set = ?").run(before838, apart.set);
        await call('DELETE', `/api/ai/flashcards/${gone}`);
        db.prepare("UPDATE flashcards SET media = ?, covers = json_set(covers, '$.w', 999) WHERE cover_set = ? AND deleted_at IS NULL").run(another, apart.set);
    };
    // A card outside the set keeps the first file's name for the next round.
    const before838 = Number(db.prepare("INSERT INTO flashcards (node_id, front, back, media) SELECT node_id, 'keeps', 'keeps', media FROM flashcards WHERE id = ?").run(apart.cards[0].id).lastInsertRowid);
    await replaced(apart.cards[0].id);
    const restored = await call('POST', `/api/deleted/flashcards/${apart.cards[0].id}/restore`);
    const asRestored = pictures();
    const drawnThen = (await call('GET', `/api/covered-pictures/${apart.cards[0].id}`)).body;
    await replaced(apart.cards[0].id);
    const drawnNow = (await call('GET', `/api/covered-pictures/${apart.cards[2].id}`)).body;
    const coveredAgain = await call('PUT', `/api/covered-pictures/${apart.cards[2].id}`, { ...drawnNow, shapes: [...drawnNow.shapes, drawnThen.shapes.find(s => s.name === 'Here!')] });
    same('a part restored, or covered again, is on the picture the others have now', [restored.status, asRestored, coveredAgain.status, coveredAgain.body?.cards?.some(c => c.id === apart.cards[0].id), pictures()],
        [200, [[true, 999], [true, 999]], 200, true, [[true, 999], [true, 999]]]);
    // Only the opened part is still on the first file: the page shows all of them on that one, so a save puts them there, also one of words alone.
    db.prepare("UPDATE flashcards SET media = (SELECT media FROM flashcards WHERE id = ?), covers = json_set(covers, '$.w', 838) WHERE id = ?").run(before838, apart.cards[2].id);
    const onOld = (await call('GET', `/api/covered-pictures/${apart.cards[2].id}`)).body;
    const savedOld = await call('PUT', `/api/covered-pictures/${apart.cards[2].id}`, { ...onOld, heading: 'Name it' });
    const oneDrawing = () => new Set(all('SELECT covers FROM live_flashcards WHERE cover_set = ?', apart.set).map(r => JSON.stringify(parseCovers(r.covers).shapes))).size;
    same('…and a save puts every card on the picture that was open, with its size and one drawing', [savedOld.status, pictures(), oneDrawing()], [200, [[false, 838], [false, 838]], 1]);
    const splitAgain = () => db.prepare("UPDATE flashcards SET media = ?, covers = json_set(covers, '$.w', 999) WHERE id = ?").run(another, apart.cards[0].id);
    splitAgain();
    const here = savedOld.body.cards.find(c => c.id === apart.cards[0].id).n;
    const page838 = (await call('GET', `/api/covered-pictures/${apart.cards[2].id}`)).body;
    const movedThere = await call('PUT', `/api/covered-pictures/${apart.cards[2].id}`, { ...page838, shapes: page838.shapes.map(s => (s.n === here ? { ...s, at: [0.6, 0.6, 0.7, 0.7] } : s)) });
    same('…but a part drawn again is on the picture it was drawn on', [movedThere.status, pictures()], [200, [[false, 838], [false, 838]]]);
    // Drawn on the first file while the other card is on another: that card holds the new place too, so it goes along.
    splitAgain();
    db.prepare("INSERT OR REPLACE INTO course_base (project_id, kind, uuid, field, base_hash, edited) SELECT ?, 'card', uuid, 'covers', 'x', 0 FROM flashcards WHERE id = ?").run(project, apart.cards[0].id);
    const pageOpen = (await call('GET', `/api/covered-pictures/${apart.cards[2].id}`)).body;
    const ownPart = pageOpen.cards.find(c => c.id === apart.cards[2].id).n;
    const drawnOver = await call('PUT', `/api/covered-pictures/${apart.cards[2].id}`, { ...pageOpen, shapes: pageOpen.shapes.map(s => (s.n === ownPart ? { ...s, at: [0.2, 0.7, 0.3, 0.8] } : s)) });
    same('…and so is every card that shows it, which a course update then asks about', [drawnOver.status, pictures(), oneDrawing(),
        one("SELECT edited FROM course_base WHERE field = 'covers' AND uuid = (SELECT uuid FROM flashcards WHERE id = ?)", apart.cards[0].id)?.edited], [200, [[false, 838], [false, 838]], 1, 1]);
    // The other file has the same size, and only words change: nothing but the picture tells of the edit.
    db.prepare('UPDATE flashcards SET media = ? WHERE id = ?').run(another, apart.cards[0].id);
    db.prepare("UPDATE course_base SET edited = 0 WHERE field = 'covers' AND uuid = (SELECT uuid FROM flashcards WHERE id = ?)").run(apart.cards[0].id);
    const wordsOnly = await call('PUT', `/api/covered-pictures/${apart.cards[2].id}`, { ...(await call('GET', `/api/covered-pictures/${apart.cards[2].id}`)).body, heading: 'Name this' });
    same('…also where only its picture changed', [wordsOnly.status, pictures(), one("SELECT edited FROM course_base WHERE field = 'covers' AND uuid = (SELECT uuid FROM flashcards WHERE id = ?)", apart.cards[0].id)?.edited],
        [200, [[false, 838], [false, 838]], 1]);

    // A topic whose part the picture has no room for: nothing of it comes back.
    trash.softDelete('nodes', elsewhere);
    const last = one('SELECT covers FROM flashcards WHERE id = ?', apart.cards[0].id).covers;
    const insert = db.prepare('INSERT INTO flashcards (node_id, front, back, media, covers, cover_set) SELECT node_id, front, ?, media, ?, cover_set FROM flashcards WHERE id = ?');
    for (let i = 0; i < 199; i++) insert.run(`P${i}`, coversColumn({ ...parseCovers(last), ask: 5000 + i, shapes: [{ n: 5000 + i, kind: 'box', at: [0.01 + (i % 20) * 0.04, 0.3 + Math.floor(i / 20) * 0.05, 0.03 + (i % 20) * 0.04, 0.33 + Math.floor(i / 20) * 0.05] }] }), apart.cards[0].id);
    const undone = trash.restore('nodes', elsewhere), refusedTopic = await call('POST', `/api/deleted/nodes/${elsewhere}/restore`);
    same('a topic whose part the picture has no room for stays in Recently deleted whole, and a sentence says why',
        [undone, refusedTopic.status, /at most 200/.test(refusedTopic.body?.error), count('SELECT COUNT(*) FROM live_nodes WHERE id = ?', elsewhere), count('SELECT COUNT(*) FROM live_flashcards WHERE id = ?', apart.cards[2].id)],
        [{ refused: 'picture_full' }, 409, true, 0, 0]);
    db.prepare('DELETE FROM flashcards WHERE cover_set = ? OR id = ?').run(apart.set, before838);

    // Deleted one after the other, faster than the clock can tell: it stands still here.
    const { softDelete, restore } = await import(`${B}softDelete.js`);
    const plainDb = new db.constructor(':memory:');
    let stands = '2026-12-01T10:00:00.000Z';
    db.function('strftime', { varargs: true, deterministic: true }, (...a) => (stands && a[1] === 'now' ? stands : plainDb.prepare(`SELECT strftime(${a.map(() => '?').join()})`).pluck().get(...a)));
    const many = (await send(other, { hide: 'all', shapes: Array.from({ length: 40 }, (_, i) => box(i + 1, 0.02 + i * 0.02, `Part ${i}`)) }, picture(840, 600))).body;
    for (const c of many.cards) softDelete('flashcards', c.id);
    ok('cards deleted one by one are entries of their own, however fast', count('SELECT COUNT(DISTINCT deleted_at) FROM flashcards WHERE cover_set = ?', many.set) === 40 && restore('flashcards', many.cards[7].id).restored === 1,
        all('SELECT DISTINCT deleted_at FROM flashcards WHERE cover_set = ?', many.set).slice(0, 3));
    stands = null;
    // As many parts as a picture can have, drawn while one was deleted.
    const crowd = Array.from({ length: 200 }, (_, i) => ({ n: 1000 + i, kind: 'box', at: [0.01 + (i % 20) * 0.04, 0.3 + Math.floor(i / 20) * 0.05, 0.03 + (i % 20) * 0.04, 0.33 + Math.floor(i / 20) * 0.05] }));
    const packed = (await send(other, { hide: 'all', shapes: [box(1, 0.1, 'Stays'), box(2, 0.3, 'Deleted')] }, picture(850, 600))).body;
    await call('DELETE', `/api/ai/flashcards/${packed.cards[1].id}`);
    const filled = await call('PUT', `/api/covered-pictures/${packed.cards[0].id}`, { hide: 'all', heading: '', note: '', shapes: [box(1, 0.1, 'Stays'), ...crowd.slice(1)] });
    const drawingNow = one('SELECT covers FROM flashcards WHERE id = ?', packed.cards[0].id).covers;
    const tooMany = await call('POST', `/api/deleted/flashcards/${packed.cards[1].id}/restore`);
    same('a part the picture has no room for stays in Recently deleted, and a sentence says why', [filled.status, filled.body?.cards?.length, tooMany.status, /at most 200/.test(tooMany.body?.error), !!one('SELECT deleted_at FROM flashcards WHERE id = ?', packed.cards[1].id).deleted_at, one('SELECT covers FROM flashcards WHERE id = ?', packed.cards[0].id).covers === drawingNow], [200, 200, 409, true, true, true]);
    // Two devices drew them, and a sync brought them together: each card keeps its own drawing, and the editor says what is wrong.
    db.prepare('UPDATE flashcards SET deleted_at = NULL WHERE id = ?').run(packed.cards[1].id);
    const { settleCoverSets: settleAll } = await import(`${B}coverSets.js`);
    const packedDrawings = () => all('SELECT covers FROM flashcards WHERE cover_set = ? ORDER BY id', packed.set).map(r => r.covers).join();
    const drawnApart = packedDrawings();
    settleAll();
    const over = (await call('GET', `/api/covered-pictures/${packed.cards[0].id}`)).body;
    const saveOver = await call('PUT', `/api/covered-pictures/${packed.cards[0].id}`, { ...over, heading: 'Name it' });
    same('a picture with more parts than it can have opens with all of them, and a save says so', [over.shapes?.length, saveOver.status, /at most 200/.test(saveOver.body?.error), packedDrawings() === drawnApart], [201, 400, true, true]);
    db.prepare('DELETE FROM flashcards WHERE cover_set IN (?, ?)').run(many.set, packed.set);

    await edit([...moved, extra[0]]);
    same('a part removed alone goes by its own name', (await call('GET', '/api/deleted')).body.items.find(i => i.id === pair[1])?.title, 'Extra two');
    await call('DELETE', `/api/covered-pictures/${ids[0]}`);
    ok('removed for good as one', (await call('DELETE', `/api/deleted/flashcards/${ids[0]}`)).status === 200
        && !one(`SELECT 1 AS x FROM flashcards WHERE id IN (${ids.join(',')})`) && !!one('SELECT 1 AS x FROM flashcards WHERE id = ?', pair[1]));
}

// ---------------------------------------------------------------------------
section('the page: moving, stretching, listing');
{
    const page = await bundleTs('src/utils/covers.ts', scratch, { what: 'the page side of covers', needs: ['moveCover', 'fitCover', 'cardChange', 'coverParts', 'partOrder', 'drawnBox', 'cardRows', 'takeIn', 'stepBack', 'labelsLeft', 'withLabelsUnder', 'labelNear', 'withTwins', 'coversOn', 'leaveTwins', 'nameThere'] });
    if (page) {
        const near = (a, b) => JSON.stringify(a.flat().map(v => Math.round(v * 1e6))) === JSON.stringify(b.flat().map(v => Math.round(v * 1e6)));
        const box = { n: 1, kind: 'box', at: [0.6, 0.1, 0.9, 0.2], name: 'Aorta' };
        const moved = page.moveCover(box, 0.5, -0.5);
        ok('a cover pushed past the corner stops at it, its size kept', near(moved.at, [0.7, 0, 1, 0.1]) && moved.name === 'Aorta', moved);
        const poly = { n: 2, kind: 'polygon', at: [0.2, 0.2, 0.4, 0.6], points: [[0.2, 0.2], [0.4, 0.2], [0.3, 0.6]] };
        ok('an outline moves with its box', near(page.moveCover(poly, 0.1, 0.1).points, [[0.3, 0.3], [0.5, 0.3], [0.4, 0.7]]));
        const wide = page.fitCover(poly, [0.6, 0.6, 0.2, 0.2]);
        ok('…stretches with it, also when a corner is dragged past the other', near(wide.at, [0.2, 0.2, 0.6, 0.6]) && near(wide.points, [[0.2, 0.2], [0.6, 0.2], [0.4, 0.6]]), wide);
        same('two covers with one number are one part, named by either', page.coverParts([{ n: 3, at: [] }, { n: 1, at: [], name: 'a' }, { n: 3, at: [], name: 'b' }]), [{ n: 3, name: 'b' }, { n: 1, name: 'a' }]);
        same('a part\'s number is its place in the list, whatever was removed', [...page.partOrder([{ n: 2, at: [] }, { n: 7, at: [] }, { n: 2, at: [] }, { n: 9, at: [] }])], [[2, 1], [7, 2], [9, 3]]);
        same('a press draws nothing', page.drawnBox([0.5, 0.5, 0.503, 0.502], 1000, 800), null);
        const flat = page.drawnBox([0.2, 0.5, 0.4, 0.502], 1000, 800);
        ok('a flat swipe along a label covers a line of it', flat && near([flat[0], flat[2]], [0.2, 0.4]) && (flat[3] - flat[1]) * 800 >= 17.9 && flat[1] < 0.5 && flat[3] > 0.5, flat);
        const aorta = { at: [0.1, 0.1, 0.2, 0.14], name: 'Aorta', sure: true }, vein = { at: [0.1, 0.16, 0.2, 0.2], name: 'Vein', sure: true };
        same('a found label under a cover is not offered again', page.labelsLeft([aorta, vein], [{ n: 1, kind: 'box', at: [0.09, 0.09, 0.21, 0.145] }]).map(l => l.name), ['Vein']);
        same('…and is offered while a cover only touches it', page.labelsLeft([aorta], [{ n: 1, kind: 'box', at: [0.18, 0.1, 0.4, 0.14] }]).length, 1);
        const none = new Set();
        const drawn = (shapes, at) => { const all = page.withLabelsUnder(shapes, [aorta, vein], at, shapes, 5); return page.takeIn(all.shapes, at, null, none)?.shapes.map(s => [s.n, s.name ?? '']) ?? null; };
        same('a box drawn over one label takes its name', drawn([], [0.08, 0.09, 0.22, 0.15]), [[5, 'Aorta']]);
        same('…over two of them, both, as one part', drawn([], [0.08, 0.09, 0.22, 0.21]), [[5, `Aorta ${vein.name}`]]);
        same('…over the corner of one, none', page.withLabelsUnder([], [aorta], [0.18, 0.12, 0.4, 0.15], [], 5).under.length, 0);
        same('…beside them, none', drawn([], [0.5, 0.5, 0.6, 0.6]), null);
        same('…and over a covered one and one that is not, the cover\'s number stays', drawn([{ n: 2, kind: 'box', at: aorta.at, name: 'The aorta' }], [0.08, 0.09, 0.22, 0.21]), [[2, `The aorta ${vein.name}`]]);
        const over2 = [{ n: 1, kind: 'box', at: [0.08, 0.09, 0.22, 0.21], name: 'Aorta' }];
        same('a cover stretched over a label takes that one in, not the label it already had', page.withLabelsUnder(over2, [aorta, vein], over2[0].at, [{ ...over2[0], at: aorta.at }], 5).under.map(l => l.name), [vein.name]);

        // A hand with "Phalanges" printed at two places, and "Left" and "Right" each over a "Ventricle".
        const said = (name, x, y, sure = true) => ({ at: [x, y, x + 0.1, y + 0.04], name, sure });
        const hand = [said('Phalanges', 0.1, 0.1), said('Wrist', 0.1, 0.3), said('PHALANGES', 0.7, 0.1), said('phalanges', 0.7, 0.3, false)];
        same('a pressed label takes the one that says the same with it, not one read with doubt', page.withTwins([hand[2]], hand).map(l => hand.indexOf(l)), [2, 0]);
        same('…a name of its own comes alone', page.withTwins([hand[1]], hand).map(l => hand.indexOf(l)), [1]);
        same('…and two letters alike say nothing', page.withTwins([said('Na', 0, 0)], [said('Na', 0.5, 0.5)]).length, 1);
        same('…while two signs of a script without letters do', page.withTwins([said('心臓', 0, 0)], [said('心臓', 0.5, 0.5)]).length, 2);
        same('a name printed twice is one part with two covers', page.coversOn(hand, hand, [], 4).map(s => [s.n, s.name]), [[4, 'Phalanges'], [5, 'Wrist'], [4, 'Phalanges'], [6, 'phalanges']]);
        const fingers = [{ n: 2, kind: 'box', at: hand[0].at, name: 'Finger bones' }];
        same('…also when its twin was covered before, under the name that one has now', page.coversOn([hand[2]], hand, fingers, 4).map(s => [s.n, s.name]), [[2, 'Finger bones']]);
        same('…but a cover over much more than the word is not its twin', page.coversOn([hand[2]], hand, [{ n: 2, kind: 'box', at: [0.02, 0.02, 0.5, 0.28], name: 'Whole hand' }], 4).map(s => [s.n, s.name]), [[4, 'PHALANGES']]);
        same('…nor is one over two words of which one was read', page.coversOn([said('Left', 0.7, 0.7)], [said('Left', 0.1, 0.1), said('Left', 0.7, 0.7)], [{ n: 2, kind: 'box', at: [0.1, 0.1, 0.3, 0.14], name: 'Left atrium' }], 4).map(s => [s.n, s.name]), [[4, 'Left']]);
        same('…while one drawn by a finger, higher than the word, is', page.coversOn([hand[2]], hand, [{ n: 2, kind: 'box', at: [0.09, 0.04, 0.21, 0.2], name: 'Finger bones' }], 4).map(s => s.n), [2]);
        const twinOf = (word, cover) => page.coversOn([{ ...hand[2], name: word.name }], [word, { ...hand[2], name: word.name }], [{ n: 2, kind: 'box', at: cover, name: 'Mine' }], 4)[0].n;
        same('…a short word, one written upwards, and neither a piece of a longer one nor of a region', [
            twinOf({ at: [0.1, 0.1, 0.13, 0.125], name: 'Ear', sure: true }, [0.092, 0.095, 0.142, 0.13]),
            twinOf({ at: [0.05, 0.3, 0.08, 0.55], name: 'Temperature', sure: true }, [0.038, 0.29, 0.092, 0.56]),
            twinOf({ at: [0.1, 0.1, 0.13, 0.19], name: 'Left', sure: true }, [0.1, 0.1, 0.13, 0.55]),
            twinOf({ at: [0.1, 0.1, 0.2, 0.13], name: 'Aorta', sure: true }, [0.09, 0.09, 0.22, 0.33]),
        ], [2, 2, 4, 4]);
        const inPixels = (w, h, word, cover) => { const at = ([x, y, dx, dy]) => [x / w, y / h, (x + dx) / w, (y + dy) / h], ears = [word, [w * 0.8, h * 0.8, word[2], word[3]]].map(b => ({ at: at(b), name: 'Ear', sure: true })); return page.coversOn([ears[1]], ears, [{ n: 2, kind: 'box', at: at(cover), name: 'Mine' }], 4, [], { w, h })[0].n; };
        same('…the same in a wide picture and in a tall one', [[2000, 500], [600, 1800]].map(([w, h]) => [
            inPixels(w, h, [100, 100, 34, 20], [92, 90, 50, 40]), inPixels(w, h, [100, 100, 34, 20], [98, 98, 165, 24]), inPixels(w, h, [100, 100, 34, 20], [98, 96, 68, 28]),
        ]), [[2, 4, 4], [2, 4, 4]]);
        same('…and a part covered again has the name the learner gave it, not the one read there', page.coversOn([hand[1], hand[2]], hand, [], 4, [[{ n: 1, kind: 'box', at: hand[1].at, name: 'Carpus' }], fingers]).map(s => s.name), ['Carpus', 'PHALANGES']);
        // A province in large letters, broken around the town between its halves.
        const large = (name, x, y) => ({ at: [x, y, x + 0.12, y + 0.05], name, sure: true }), lake = [0.05, 0.05, 0.4, 0.4];
        const around = (...list) => page.withLabelsUnder([], list, lake, [], 1).shapes.map(s => s.name ?? '');
        same('a smaller name between the halves of a large one gives it no word', around(large('FLEVO', 0.1, 0.1), said('LELYSTAD', 0.12, 0.2), large('LAND', 0.1, 0.3)), ['FLEVO', '', 'LAND']);
        const flevo = large('FLEVO', 0.1, 0.1), lies = [{ n: 1, kind: 'box', at: flevo.at, name: 'FLEVO' }];
        same('…also when one of its halves is covered already', page.takeIn(page.withLabelsUnder(lies, [flevo, said('LELYSTAD', 0.12, 0.2), large('LAND', 0.1, 0.3)], lake, lies, 2).shapes, lake, null, none).shapes.map(s => s.name), ['FLEVO LAND']);
        same('…and one beside them does', around(large('FLEVO', 0.1, 0.1), large('LAND', 0.1, 0.2), said('LELYSTAD', 0.12, 0.3)), ['FLEVO', 'LAND', 'LELYSTAD']);
        const words = [said('Left', 0.1, 0.1), said('Ventricle', 0.1, 0.14), said('Right', 0.7, 0.1), said('Ventricle', 0.7, 0.14)];
        const halves = page.coversOn(words, words, [], 1), overLeft = [0.09, 0.09, 0.21, 0.19];
        const joinLeft = (shapes, labels) => page.takeIn(page.leaveTwins(shapes, labels, overLeft, null, 9), overLeft, null, none)?.shapes.map(s => [s.n, s.name]);
        same('a box over one of two that say the same leaves the other its name and its own card', joinLeft(halves, words), [[1, 'Left Ventricle'], [3, 'Right'], [9, 'Ventricle']]);
        same('…and a part of several covers with nothing printed under them stays one part', joinLeft(halves, []), [[1, 'Left Ventricle'], [3, 'Right'], [1, 'Left Ventricle']]);
        const joinedLeft = page.takeIn(page.withLabelsUnder([], words, overLeft, [], 1).shapes, overLeft, null, none).shapes;
        same('…and the other, covered after the join, is a part of its own', [joinedLeft.map(s => s.name), page.coversOn([words[2], words[3]], words, joinedLeft, 9).map(s => [s.n, s.name])], [['Left Ventricle'], [[9, 'Right'], [10, 'Ventricle']]]);
        const marker = (l) => ({ ...l, at: l.at.map((v, i) => (i % 2 ? v + 0.001 : v)) }), pair = [said('Aorta', 0.1, 0.1), marker(said('1', 0.1, 0.1)), said('Aorta', 0.6, 0.6)];
        same('a number printed under a cover does not hide what it covers', page.coversOn([pair[2]], pair, [{ n: 5, kind: 'box', at: pair[0].at, name: 'Aorta' }], 9).map(s => s.n), [5]);
        same('a box over both of them keeps them one part', page.leaveTwins(halves, words, [0, 0, 1, 1], null, 9).map(s => s.n), halves.map(s => s.n));
        same('a press means the nearest label within reach', [page.labelNear([aorta, vein], 0.15, 0.147, [0.02, 0.02])?.name, page.labelNear([aorta, vein], 0.15, 0.158, [0.02, 0.02])?.name, page.labelNear([aorta, vein], 0.25, 0.12, [0.02, 0.02])], ['Aorta', 'Vein', null]);
        const least = v => v[2] - v[0] >= 0.00499 && v[3] - v[1] >= 0.00499;
        ok('far zoomed in, a box is still no smaller than the server keeps', [[0.5, 0.5, 0.6, 0.5002], [0.999, 0.5, 1, 0.6], [0.5, 0.5, 0.501, 0.501]].every(d => least(page.drawnBox(d, 20_000, 60_000))),
            [[0.5, 0.5, 0.6, 0.5002], [0.999, 0.5, 1, 0.6], [0.5, 0.5, 0.501, 0.501]].map(d => page.drawnBox(d, 20_000, 60_000)));
        const plain = { id: 9 }, c1 = { id: 1, covers: '{}', cover_set: 's' }, c2 = { id: 2, covers: '{}', cover_set: 's' }, other = { id: 3, covers: '{}', cover_set: 't' };
        same('a picture is one row, where its first card stood', page.cardRows([c1, plain, other, c2]).map(r => [r.card.id, r.picture?.map(c => c.id) ?? null]), [[1, [1, 2]], [9, null], [3, [3]]]);
        const kept = { shapes: [{ n: 1, kind: 'box', at: [0.1, 0.1, 0.3, 0.2], name: 'Aorta' }, { n: 2, kind: 'box', at: [0.5, 0.1, 0.7, 0.2], name: 'Septum' }], cards: [{ n: 1, name: 'Aorta' }, { n: 2, name: 'Septum' }] };
        const off = (...drawn) => page.cardChange([kept.shapes[1], ...drawn], kept);
        same('the editor says what a save makes and deletes, and counts a part covered again as neither', [
            off(), off({ n: 3, kind: 'box', at: [0.12, 0.1, 0.33, 0.21], name: 'aorta' }), off({ n: 3, kind: 'box', at: [0.12, 0.6, 0.33, 0.7], name: 'Aorta' }), page.cardChange(kept.shapes, null),
        ], [{ added: 0, removed: 1 }, { added: 0, removed: 0 }, { added: 1, removed: 1 }, { added: 2, removed: 0 }]);
        const again = [0.12, 0.1, 0.31, 0.21], renamed = [{ ...kept.shapes[0], name: 'The aorta' }, kept.shapes[1]];
        same('a part covered again takes back the last name it had', [page.nameThere(again, [kept.shapes[1]], [renamed, kept.shapes]), page.nameThere(again, [], [[], kept.shapes])], ['The aorta', 'Aorta']);
        same('…not the name of a part that is still covered, nor of one that only touches it or is far larger', [
            page.nameThere(again, kept.shapes, [kept.shapes]), page.nameThere([0.25, 0.1, 0.45, 0.2], [], [kept.shapes]), page.nameThere([0.1, 0.1, 0.3, 0.12], [], [kept.shapes]),
        ], ['', '', '']);
        // "Superior" over "vena cava", found as two parts, and "Aorta" beside them.
        const two = [
            { n: 1, kind: 'box', at: [0.1, 0.24, 0.3, 0.28], name: 'vena cava' },
            { n: 2, kind: 'box', at: [0.5, 0.2, 0.6, 0.24], name: 'Aorta' },
            { n: 3, kind: 'box', at: [0.12, 0.2, 0.28, 0.24], name: 'Superior' },
        ];
        const over = page.takeIn(two, [0.09, 0.19, 0.29, 0.29], null, none);
        ok('a box drawn over two covers makes one part of them, named in reading order', over && JSON.stringify(over.shapes.map(s => [s.n, s.name])) === JSON.stringify([[1, 'Superior vena cava'], [2, 'Aorta']]) && over.place === 0, over);
        ok('…and covers all the two did', over && near(over.shapes[0].at, [0.09, 0.19, 0.3, 0.29]), over?.shapes[0].at);
        same('…a wide cover under a small box keeps its own edge', page.takeIn(two, [0.115, 0.19, 0.29, 0.29], null, none)?.shapes[0].at[0], 0.1);
        same('…under the number that has a card, so its reviews stay', page.takeIn(two, [0.09, 0.19, 0.31, 0.29], null, new Set([2, 3]))?.shapes.map(s => s.n), [3, 2]);
        same('a box over no cover, or over a corner of one, takes nothing in', [page.takeIn(two, [0.7, 0.7, 0.8, 0.8], null, none), page.takeIn(two, [0.55, 0.2, 0.9, 0.24], null, none)], [null, null]);
        const line = [{ n: 1, kind: 'box', at: [0.3, 0.5, 0.4, 0.54], name: 'ventricle' }, { n: 2, kind: 'box', at: [0.18, 0.505, 0.41, 0.545], name: 'Left' }];
        const grown = page.takeIn(line, line[1].at, 1, none);
        same('a cover stretched over its neighbour takes it in, and is the one left chosen', [grown?.shapes.length, grown?.place, grown?.shapes[0].name], [1, 0, 'Left ventricle']);
        same('a cover stretched over nothing stays as it is', page.takeIn(two, two[1].at, 1, none), null);
        const spread = page.takeIn([...two, { n: 3, kind: 'box', at: [0.8, 0.8, 0.9, 0.84], name: 'Superior' }], [0.09, 0.19, 0.31, 0.29], null, none);
        same('a part covered in two places stays one part, under its new number', spread?.shapes.map(s => [s.n, s.name]), [[1, 'Superior vena cava'], [2, 'Aorta'], [1, 'Superior vena cava']]);
        const names = (shapes) => shapes?.map(s => s.name) ?? null;
        const typed = over.shapes.map(s => (s.n === 2 ? { ...s, name: 'The aorta' } : s));
        same('Undo parts two joined covers again, each with its own name, and keeps what was typed elsewhere', names(page.stepBack([{ shapes: two, joined: 1 }], typed).shapes), ['vena cava', 'The aorta', 'Superior']);
        const shifted = two.map(s => ({ ...s, at: s.n === 1 ? [0.1, 0.4, 0.3, 0.44] : s.at, ...(s.n === 1 ? { name: 'Vena cava' } : {}) }));
        same('Undo of a moved cover keeps the name typed since', names(page.stepBack([{ shapes: two }], shifted).shapes), ['Vena cava', 'Aorta', 'Superior']);
        const first = [two[0]];
        same('Undo passes a step that changed nothing', [page.stepBack([{ shapes: first }, { shapes: two }], two), page.stepBack([{ shapes: two }], two)].map(s => [s.past, s.shapes]), [[[], first], [[], null]]);
        const doubted = (now, unsure, joined) => [...page.stepBack([{ shapes: two, unsure: new Set([1, 2]), joined }], now, new Set(unsure)).unsure];
        same('Undo brings a doubt about a name back with its part, not one that was looked at since', [doubted(over.shapes, [2], 1), doubted(over.shapes, [], 1), doubted(two.slice(1).map(s => ({ ...s, at: [0, 0, 0.1, 0.1] })), [2])], [[1, 2], [1], [1, 2]]);
    }
}

// ---------------------------------------------------------------------------
section('a picture found in the archive');
{
    const { setPhotoFetchForTest } = await import(`${B}topicPhotos.js`);
    const { closestFirst, forgetFound, foundFile, nameSearches, searchWords } = await import(`${B}pictureSources.js`);
    const page = (index, title, licence = 'CC BY-SA 4.0', artist = 'A. Author') => ({
        index, title: `File:${title}`,
        imageinfo: [{
            url: `https://upload.wikimedia.org/x/${index}.png`, thumburl: `https://upload.wikimedia.org/x/t${index}.png`, thumbwidth: 960, thumbheight: 720,
            descriptionurl: `https://commons.wikimedia.org/wiki/File:${index}`, width: 1200, height: 900, size: 90000, mime: 'image/png',
            extmetadata: {
                LicenseShortName: { value: licence }, ...(artist ? { Artist: { value: artist } } : {}),
                LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0' },
            },
        }],
    });
    const asked = [];
    let answer = () => ({ query: { pages: [page(1, 'Heart diagram-de.png'), page(2, 'Heart diagram-en.png'), page(3, 'Heart model.png'), page(4, 'Heart poster.png', 'CC BY-NC 4.0')] } });
    setPhotoFetchForTest(async (url) => {
        asked.push(String(url));
        return new URL(url).hostname === 'commons.wikimedia.org'
            ? new Response(JSON.stringify(answer()), { headers: { 'content-type': 'application/json' } })
            : new Response(picture(), { headers: { 'content-type': 'image/png' } });
    });
    const find = (words) => call('POST', '/api/covered-pictures/find', { nodeId: sectionNode, words });
    const hits = await find('heart "labels" -x');
    same('one drawing in two languages is shown once, in the course\'s; one that is not free is not shown', hits.body?.pictures?.map(p => p.name), ['Heart diagram', 'Heart model']);
    const searched = () => asked.map(u => new URL(u).searchParams.get('gsrsearch')?.replace(' filetype:bitmap|drawing', '') ?? `^${new URL(u).searchParams.get('gpssearch')}`);
    ok('only the archive was asked, for its light ranking', asked.every(u => new URL(u).hostname === 'commons.wikimedia.org' && new URL(u).searchParams.get('gsrqiprofile') === 'classic_noboostlinks'), asked);
    same('…for names that say the words, then, since few fit, for pages that do', searched(), ['intitle:heart intitle:x', 'intitle:heart* intitle:x -filemime:jpeg', 'heart labels x']);
    same('…and what it was asked is said', [hits.body?.searches, hits.body?.written], [['heart labels x'], false]);
    same('search syntax is taken out of the words', [searchWords('incategory:Hearts  a|b'), searchWords('  ')], ['Hearts a b', '']);
    const first = hits.body?.pictures?.[0];
    asked.length = 0;
    const file = await fetch(`${base}/api/covered-pictures/found/${first?.id}`);
    ok('its file comes through this server', file.status === 200 && file.headers.get('content-type') === 'image/png' && (await file.arrayBuffer()).byteLength > 0, file.status);
    await fetch(`${base}/api/covered-pictures/found/${first?.id}`).then(r => r.arrayBuffer());
    ok('…and is fetched from the archive once', asked.length === 1, asked);
    const instant = Date.now();
    const minutes = (n) => ({ now: instant + n * 60_000 });
    const [second] = (await find('heart')).body.pictures;
    ok('a picture asked for again stays longer', !!(await foundFile(second.id, minutes(50))) && !!(await foundFile(second.id, minutes(100))));
    same('…and one whose hour was over is not brought back by asking', [await foundFile(second.id, minutes(161)), await foundFile(second.id, minutes(100))], [null, null]);
    asked.length = 0;

    const drawing = { shapes: [box(1, 0.1, 'Aorta'), box(2, 0.4, 'Atrium')], heading: 'Heart' };
    const made = await send(topic, { ...drawing, credit: first?.credit });
    const credits = (made.body?.cards ?? []).map(c => JSON.parse(one('SELECT media FROM flashcards WHERE id = ?', c.id).media)).map(m => m?.front?.[0]?.credit);
    ok('every card made of it carries its author, licence and page', credits.length === 2 && credits.every(c => c?.author === 'A. Author' && c.licence === 'CC BY-SA 4.0' && c.sourceUrl === 'https://commons.wikimedia.org/wiki/File:2'), { made: made.status, credits });
    same('a picture the topic has cards from is marked in the next search there, and in no other topic\'s', [
        (await call('POST', '/api/covered-pictures/find', { nodeId: topic, words: 'heart' })).body?.pictures?.map(p => p.used), (await find('heart')).body?.pictures?.map(p => p.used),
    ], [[true, false], [false, false]]);
    const before = one('SELECT COUNT(*) AS n FROM flashcards').n;
    const refused = await Promise.all([
        { ...first?.credit, licence: 'CC BY-NC 4.0' }, { ...first?.credit, author: null }, { ...first?.credit, sourceUrl: 'https://example.com/a' },
    ].map(credit => send(topic, { ...drawing, credit })));
    same('a credit that is not free, names no author or no archive makes no card', [...refused.map(r => r.status), one('SELECT COUNT(*) AS n FROM flashcards').n], [400, 400, 400, before]);

    asked.length = 0;
    answer = () => ({ query: { pages: [page(1, 'Heart model in Spanish.png'), page(2, 'Heart unlabeled.png'), page(3, 'Heart parts.png'), page(4, 'Heart beat.gif'), page(5, 'Spanish heart drawing-ru.png')] } });
    same('labels nobody here can read, and pictures without any, come last', (await find('heart')).body?.pictures?.map(p => p.name), ['Heart parts', 'Spanish heart drawing-ru', 'Heart model in Spanish', 'Heart unlabeled', 'Heart beat']);
    same('…unless the learner asked for them', (await find('unlabeled heart in Spanish')).body?.pictures?.map(p => p.name)[1], 'Heart unlabeled');
    answer = () => ({ query: { pages: ['Volcano hummingbird.jpg', 'Volcano structure.png', 'Volcano diagram.jpg'].map((n, i) => page(i + 1, n)) } });
    same('a photo that only shares the word comes after the drawings', (await find('volcano')).body?.pictures?.map(p => p.name), ['Volcano diagram', 'Volcano structure', 'Volcano hummingbird']);
    same('…and not when a photo was asked for', (await find('volcano photo')).body?.pictures?.map(p => p.name)[0], 'Volcano hummingbird');
    // The archive finds a word anywhere on a picture's page.
    const about = (p, description, categories = '') => { Object.assign(p.imageinfo[0].extmetadata, { ImageDescription: { value: description }, Categories: { value: categories } }); return p; };
    const said = async (words, pages) => { answer = () => ({ query: { pages } }); return (await find(words)).body?.pictures?.map(p => (p.close ? '' : '~') + p.name); };
    same('a picture that has only a part of the words comes last, and is marked so', await said('integration by substitution', [
        about(page(1, 'Satellite integration.png'), 'A clean room'), about(page(2, 'Weierstrass.png'), 'Integration with a substitution'), page(3, 'Pascal triangle.png'),
    ]), ['Weierstrass', '~Satellite integration', '~Pascal triangle']);
    same('…and is left out when enough others have them all', await said('The lungs', [page(1, 'Lungshan temple.png'), page(2, 'Lung, front.png'), page(3, 'Lungs, back.png'), about(page(4, 'Chest.png'), 'Both lungs'), page(5, 'Lungs of a dog.png')]),
        ['Lung, front', 'Lungs, back', 'Lungs of a dog', 'Chest']);
    same('a drawing goes before a photo, and before a sign for the thing', await said('heart', [page(1, 'Heart drawing icon.svg'), page(2, 'Heart nebula.png'), page(3, 'Heart diagram.png')]), ['Heart diagram', 'Heart drawing icon', 'Heart nebula']);
    same('…unless a photo was asked for', await said('heart photo', [page(1, 'Heart model.png'), page(2, 'Heart diagram.png')]), ['Heart model', 'Heart diagram']);
    db.prepare('UPDATE projects SET name = ? WHERE id = (SELECT project_id FROM nodes WHERE id = ?)').run('Human anatomy', sectionNode);
    same('a picture from the course\'s own field goes before one that is not', await said('eye', [page(1, 'Eye diagram.png'), about(page(2, 'Eye chart.png'), '', 'Human anatomy|Eyes')]), ['Eye chart', 'Eye diagram']);
    same('accents and one or several make no other word', await said('Neurônes', [page(1, 'Muscle.png'), page(2, 'Neurone.png')]), ['Neurone', '~Muscle']);
    same('a name in a script without spaces is found inside a longer one', await said('心臓', [page(1, '脳の図.png'), page(2, '人間の心臓の図.png')]), ['人間の心臓の図', '~脳の図']);
    const order = (list, search, about) => closestFirst(list.map(([title, description = '']) => ({ title: `File:${title}.png`, description })), [search], about).map(c => (c.close ? '' : '~') + c.title.slice(5, -4));
    same('two of three words are close, one of two is not', order([['Left lung'], ['Lung']], 'left lung veins', []), ['Left lung', '~Lung']);
    same('a name as long as a sentence that has the words somewhere goes after a short one', order([['Pump control panel, wiring diagram, water collection system, Hawaii Volcanoes National Park, Volcano, sheet 39'], ['Volcano']], 'volcano', []).map(t => t.slice(0, 7)), ['Volcano', 'Pump co']);
    same('close comes before a better name of fewer words', order([['Eye anatomy drawing', 'front'], ['Plate 9', 'human eye muscles']], 'human eye muscles', ['Anatomy']), ['Plate 9', '~Eye anatomy drawing']);
    same('arteries are the arteries of an artery', order([['Vein'], ['Arteries']], 'artery', []), ['Arteries', '~Vein']);
    same('the words in the name count more than the course\'s field', order([['Plate 4', 'eye, anatomy'], ['Eye']], 'eye', ['Human anatomy']), ['Eye', 'Plate 4']);
    same('a word searched for is no sign of the course\'s field', order([['Plate 1', 'heart'], ['Plate 2', 'heart valves']], 'heart', ['Heart', 'Valves']), ['Plate 2', 'Plate 1']);
    const withCats = (title, categories, search, about = []) => closestFirst([{ title: `File:${title}`, description: '', categories }, { title: 'File:Heart.png', description: '' }], [search], about).map(c => c.title.slice(5));
    const near = (title, search) => closestFirst([{ title: `File:${title}`, description: 'In the Netherlands' }], [search])[0].close;
    same('a photo that only mentions the words is not close, a drawing that does is', [near('Bridge at Kampen.jpg', 'Netherlands map'), near('Provinces map.jpg', 'Netherlands map'), near('Plate 3.png', 'Netherlands map'), near('Netherlands, seen from the air.jpg', 'Netherlands map')], [false, true, true, true]);
    same('…also where the words only begin like photo', closestFirst([{ title: 'File:Leaf in the sun.jpg', description: 'Photosynthesis' }], ['photosynthesis map'])[0].close, false);
    same('…unless a photo was asked for', near('Bridge at Kampen.jpg', 'Netherlands photo'), true);
    same('a picture filed as nude is not shown', withCats('Sculpture.jpg', ['Nude women', 'Heart'], 'heart'), ['Heart.png']);
    same('…but a painting asked for by its name is', withCats('Birth of Venus.jpg', ['Nude women'], 'Birth of Venus')[0], 'Birth of Venus.jpg');
    same('…and so is any when the words ask for one', withCats('Heart study.jpg', ['Nude women'], 'nude heart').length, 2);
    same('a name with an intimate part goes last', withCats('Heart symbol vulva hypothesis diagram.png', [], 'heart'), ['Heart.png', 'Heart symbol vulva hypothesis diagram.png']);
    same('…not in a course about it', withCats('Heart symbol vulva hypothesis diagram.png', [], 'heart', ['Human reproduction'])[0], 'Heart symbol vulva hypothesis diagram.png');
    const { authorOf } = await import(`${B}topicPhotos.js`);
    same('a script\'s empty value is nobody\'s name', [authorOf({ Artist: { value: 'undefined' } }), authorOf({ Artist: { value: 'Ann Null' } })], [null, 'Ann Null']);

    const tooBusy = () => ({ error: { code: 'cirrussearch-too-busy-error', info: 'busy' } });
    // By what is searched for: files by their names, or anything on their pages.
    const archive = (byName, byPage) => () => { const q = searched().at(-1); return /intitle:/.test(q) ? byName(q) : byPage(q); };
    const pages = (...names) => ({ query: { pages: names.map((n, i) => page(i + 1, n)) } });
    asked.length = 0;
    answer = archive(() => pages('Hand bones.png', 'Bones of a hand.png', 'Bony hand, bones.png', 'Hand, 27 bones.png'), () => pages('Glove.png'));
    await find('The bones of the hand');
    same('one word alone is looked for as a diagram, then as any drawing, parts of a thing as such, a photo by its page', ['The heart', 'parts of a flower', 'heart diagram', 'heart photo', 'names'].map(w => nameSearches(w)).map(s => [s.strict, s.loose]), [
        ['intitle:heart intitle:diagram', 'intitle:heart -filemime:jpeg'], ['intitle:parts intitle:flower', 'intitle:flower intitle:diagram'], ['intitle:heart intitle:diagram', 'intitle:heart -filemime:jpeg'], [null, null], [null, null]]);
    same('names that say the words are enough: the archive is asked for nothing else', searched(), ['intitle:bones intitle:hand intitle:diagram', 'intitle:bones intitle:hand']);
    asked.length = 0;
    answer = archive(q => (/map/.test(q) ? pages() : pages('Provinces of the Netherlands.png', 'Netherlands, provinces.svg')), () => ({ query: { pages: [about(page(8, 'Mushroom.jpg'), 'Province Drenthe, the Netherlands')] } }));
    same('a map whose name does not say "map" is found, and the photo of a mushroom there is not shown beside it', [(await find('Netherlands map with province names')).body?.pictures?.map(p => p.name), searched()],
        [['Provinces of the Netherlands', 'Netherlands, provinces'], ['intitle:Netherlands intitle:map intitle:province', 'intitle:Netherland* intitle:province* -filemime:jpeg', 'Netherlands map with province names']]);
    answer = archive(() => pages('Netherlands provinces.png'), () => tooBusy());
    same('what was found stays when the full search is too busy', (await find('Netherlands provinces')).body?.pictures?.map(p => p.name), ['Netherlands provinces']);

    const byLookup = (titles, search) => () => (new URL(asked.at(-1)).searchParams.get('generator') === 'prefixsearch' ? { query: { pages: titles } } : search());
    asked.length = 0;
    const [one1, two, three, four] = ['Heart.png', 'Heart valves.png', 'Heart old.png', 'Valentine.png'].map((n, i) => page(i + 1, n));
    answer = archive(() => pages(), q => ({ query: { pages: /diagram/.test(q) ? [one1, two] : [{ ...three, index: 1 }, { ...one1, index: 2 }, { ...four, index: 3 }] } }));
    /** The full searches: each comes after the same words among the files' names. */
    const inFull = () => searched().filter(q => !/intitle:/.test(q));
    same('a bare thing is searched for with "diagram" first, then as typed, the two answers in turn and no file twice',
        [(await find('heart')).body?.pictures?.map(p => p.name), inFull()], [['Heart', 'Heart old', 'Heart valves', 'Valentine'], ['heart diagram', 'heart']]);
    asked.length = 0;
    answer = byLookup([page(1, 'Heart diagram.png')], tooBusy);
    same('a search too busy to answer finds files by the start of their name', [(await find('The heart diagram')).body?.pictures?.map(p => p.name), asked.length, new URL(asked[1]).searchParams.get('gpssearch')], [['Heart diagram'], 2, 'heart diagram']);
    asked.length = 0;
    let tries = 0;
    answer = byLookup([], () => (tries++ ? { query: { pages: [page(1, 'Vulcan.png')] } } : tooBusy()));
    same('…and is asked again when no name starts so', [(await find('Volcano diagram')).body?.pictures?.map(p => p.name), asked.length], [['Vulcan'], 3]);

    // The archive gives an answer for the first search and stops there.
    asked.length = 0;
    answer = () => { if (asked.length > 1) throw new Error('cut off'); return { query: { pages: [page(1, 'Heart.png')] } }; };
    same('an archive that stops answering halfway keeps what it gave', [(await find('heart')).body?.pictures?.map(p => p.name), asked.length > 1], [['Heart'], true]);

    same('no words is said plainly', (await find('  ')).status, 400);
    answer = () => ({ error: { code: 'cirrussearch-too-busy-error', info: 'busy' } });
    asked.length = 0;
    const busy = await find('heart');
    ok('a busy archive says to try again', busy.status === 503 && /busy/.test(busy.body?.error), busy);
    setPhotoFetchForTest(async () => { throw new Error('offline'); });
    const off = await find('heart');
    ok('no connection is said as such', off.status === 502 && /Could not reach/.test(off.body?.error), off);
    // ── A connected model writes the searches ──
    const { readSearches, PICTURE_SEARCH } = await import(`${B}pictureSearches.js`);
    same('a model\'s searches are read as short plain phrases, each once, three at most',
        readSearches('```json\n{"searches": ["human heart  diagram", "Human Heart Diagram", "https://evil.example/x", "", 7, "a b c d e f g h i j", "heart valves", "heart walls", "heart cells"]}\n```'),
        ['human heart diagram', 'heart valves', 'heart walls']);
    same('…and anything else as none', ['no', '{"searches": "heart"}', '{}', ''].map(readSearches), [[], [], [], []]);
    let reply = '{"searches": ["human heart diagram", "heart valves diagram"]}', prompts = [], hold = false;
    const model = createServer((req, res) => {
        let text = '';
        req.on('data', d => { text += d; }).on('end', () => {
            if (!req.url.endsWith('/chat/completions')) { res.writeHead(404).end('{}'); return; }
            const { messages } = JSON.parse(text);
            // The app also asks, in the background, for a new course's own search words.
            const background = JSON.stringify(messages).includes('Topic titles, in course order');
            if (!background) prompts.push(messages);
            if (hold && !background) return;
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ model: 'stub', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: background ? '{"words": ""}' : reply } }] }));
        });
    });
    await new Promise(r => model.listen(0, '127.0.0.1', r));
    const setting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    for (const [k, v] of Object.entries({ ai_enabled: 'true', ai_provider: 'openai', ai_openai_base_url: `http://127.0.0.1:${model.address().port}/v1`, ai_openai_model: 'stub', ai_model: 'stub' })) setting.run(k, v);
    setPhotoFetchForTest(async (url) => {
        asked.push(String(url));
        return new Response(JSON.stringify(answer()), { headers: { 'content-type': 'application/json' } });
    });
    asked.length = 0;
    answer = () => ({ query: { pages: [page(1, 'Heart.png')] } });
    const viaModel = await find('Het hart');
    same('words in another language are searched for in the archive\'s', [viaModel.body?.searches, viaModel.body?.written, inFull()], [['human heart diagram', 'heart valves diagram'], true, ['human heart diagram', 'heart valves diagram']]);
    const told = JSON.stringify(prompts[0] ?? '');
    ok('the model is told the words and where they stand in the course', prompts.length === 1 && told.includes('Het hart') && told.includes(one('SELECT title FROM nodes WHERE id = ?', sectionNode).title), told.slice(-400));
    const plainReply = reply, plainAnswer = answer;
    reply = '{"searches": ["naked heart", "nude_woman anatomy", "human heart diagram"]}';
    answer = () => ({ query: { pages: [about(page(1, 'Heart study.png'), '', 'Nude women'), page(2, 'Heart.png')] } });
    const kept = await find('Het hart');
    same('a model\'s searches cannot ask for explicit pictures', [kept.body?.searches, kept.body?.pictures?.map(p => p.name)], [['human heart diagram'], ['Heart']]);
    same('…only the learner\'s own words can', (await find('nude heart')).body?.searches, ['naked heart', 'nude_woman anatomy', 'human heart diagram']);
    reply = '{"searches": ["naked mole-rat diagram", "nude mouse anatomy", "naked virus structure", "naked woman"]}';
    answer = () => ({ query: { pages: [page(1, 'Naked mole rat.png'), page(2, 'Naked woman.png')] } });
    const mole = await find('Nacktmull');
    same('…and an animal or a virus that is called naked is not one', [mole.body?.searches, mole.body?.pictures?.map(p => p.name)], [['naked mole-rat diagram', 'nude mouse anatomy', 'naked virus structure'], ['Naked mole rat']]);
    [reply, answer] = [plainReply, plainAnswer];
    asked.length = 0;
    reply = 'I cannot help with that.';
    same('an answer that is no list of searches leaves the learner\'s own words', [(await find('Het hart')).body?.written, inFull()], [false, ['Het hart diagram', 'Het hart']]);
    asked.length = 0;
    hold = true;
    PICTURE_SEARCH.limitMs = 200;
    const slow = await find('Het hart');
    same('…and so does a model that takes too long', [slow.status, slow.body?.written, inFull()], [200, false, ['Het hart diagram', 'Het hart']]);
    setting.run('ai_enabled', 'false');
    model.closeAllConnections();
    model.close();

    forgetFound();
    same('a picture no longer known asks for a new search', (await call('GET', `/api/covered-pictures/found/${first?.id}`)).status, 404);
    same('…and so do its labels', (await call('GET', `/api/covered-pictures/found/${first?.id}/labels`)).status, 404);
    setPhotoFetchForTest(null);
}

// ---------------------------------------------------------------------------
section('the editor and the keyboard');
{
    const require = createRequire(import.meta.url), here = fileURLToPath(new URL('.', import.meta.url));
    const { JSDOM } = require('jsdom');
    const { window } = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
    for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage', 'MutationObserver', 'DOMParser']) {
        Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true, writable: true });
    }
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.ResizeObserver = window.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
    let mouse = false;
    window.matchMedia = (query) => ({ matches: mouse && query === '(pointer: fine)', addEventListener() { }, removeEventListener() { } });
    // jsdom lays nothing out: the stage has a size, or no cover is drawn on it.
    for (const [side, px] of [['clientWidth', 800], ['clientHeight', 600]]) Object.defineProperty(window.HTMLElement.prototype, side, { get: () => px, configurable: true });
    const outfile = join(scratch, 'editor.cjs');
    await require('esbuild').build({
        stdin: {
            contents: `import * as React from 'react'; import '../src/i18n'; import { createRoot } from 'react-dom/client'; import CoverEditor from '../src/components/covers/CoverEditor'; import CoverStage from '../src/components/covers/CoverStage'; import FindPictures from '../src/components/covers/FindPictures'; import { useTopicCardsRun } from '../src/components/feed/topicCardsRun'; import CoverFace from '../src/components/covers/CoverFace'; import { openFile } from '../src/utils/openPicture';
                globalThis.__openFile = openFile;
                globalThis.__act = React.act;
                const mount = node => { const el = document.body.appendChild(document.createElement('div')), root = createRoot(el); root.render(node); return { el, root }; };
                globalThis.__find = props => { const m = mount(React.createElement(FindPictures, props)); return { el: m.el, close: () => m.root.unmount() }; };
                const Topic = ({ cards }) => { const { offer, run } = useTopicCardsRun(cards); globalThis.__offer = offer; return React.createElement('div', null, run); };
                globalThis.__topic = cards => { const m = mount(React.createElement(Topic, { cards })); return { el: m.el, show: c => m.root.render(React.createElement(Topic, { cards: c })) }; };
                // A new picture with one name on it three times: a press on one covers them all.
                const petals = [0.1, 0.4, 0.7].map(x => ({ at: [x, 0.5, x + 0.1, 0.55], name: 'Petal', sure: true })), none = () => { };
                const Twins = () => { const [shapes, cover] = React.useState([]); return <CoverStage src="x" w={800} h={600} shapes={shapes} labels={shapes.length ? [] : petals} looking={false} chosen={null} canUndo={false} onChoose={none} onLabel={() => cover(petals.map(l => ({ n: 1, kind: 'box', ...l })))} onAdd={none} onStart={none} onShape={none} onShaped={none} onRemove={none} onUndo={none} onName={none} />; };
                globalThis.__twins = () => { const m = mount(<Twins />); return () => m.root.unmount(); };
                globalThis.__face = props => { const m = mount(React.createElement(CoverFace, props)); return { el: m.el, show: p => m.root.render(React.createElement(CoverFace, p)), close: () => m.root.unmount() }; };
                globalThis.__open = props => { const el = document.body.appendChild(document.createElement('div')), root = createRoot(el); root.render(React.createElement(CoverEditor, props)); return () => root.unmount(); };`,
            resolveDir: here, loader: 'tsx',
        },
        bundle: true, format: 'cjs', platform: 'browser', jsx: 'automatic', outfile, logLevel: 'silent',
        define: { 'process.env.NODE_ENV': '"development"' },
        loader: { '.css': 'empty', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty' },
        plugins: [{ name: 'stubs', setup(b) {
            b.onResolve({ filter: /\/overlays$/ }, () => ({ path: 'overlays', namespace: 'stub' }));
            b.onLoad({ filter: /^overlays$/, namespace: 'stub' }, () => ({ contents: 'import * as React from "react"; export const CardsOverPage = ({ cards }) => { const [id] = React.useState(() => String(Math.random())); return React.createElement("p", { "data-run": id, "data-cards": cards.map(c => c.id).join() }); };', resolveDir: here }));
            b.onResolve({ filter: /\/(store|api)$/ }, a => ({ path: a.path.split('/').pop(), namespace: 'stub' }));
            b.onLoad({ filter: /^store$/, namespace: 'stub' }, () => ({ contents: 'const s = globalThis.__store = { addToast() {}, showConfirm: async () => true, a11y: {}, feedScope: { kind: "node", id: 1 } }; export const useStore = Object.assign(f => f(s), { getState: () => s });' }));
            b.onLoad({ filter: /^api$/, namespace: 'stub' }, () => ({ contents: `export const api = new Proxy({}, { get: (_, k) => globalThis.__api[k] || (async () => ({})) }); export const newAttemptId = () => '0123456789abcdef';` }));
        } }],
    });
    const drawn = { cardId: 1, nodeId: 1, picture: { hash: 'x', w: 800, h: 600 }, hide: 'all', heading: '', note: '', revision: 'r1', highest: 2, shapes: [box(1, 0.1, 'Aorta'), box(2, 0.5, 'Septum')], cards: [{ id: 1, n: 1 }, { id: 2, n: 2 }] };
    const saves = [];
    let found;
    globalThis.__api = {
        getCoverSet: async () => drawn, savedLabels: () => new Promise(r => { found = r; }), getFlashcards: async () => { throw new Error('gone'); },
        updateCoverSet: async (_id, data) => { saves.push(data); return { ...drawn, ...data, rows: [{ id: 1 }, { id: 2 }] }; },
    };
    require(outfile);
    const act = globalThis.__act, doc = window.document;
    const settle = () => act(async () => { await new Promise(r => setTimeout(r, 5)); });
    let close, closed = 0, handed = null;
    await act(async () => { close = globalThis.__open({ card: { id: 1 }, onSaved(cards) { handed = cards; }, onClose() { closed++; } }); });
    await settle();
    /** Where a key pressed on `el` is typed: what has focus once every handler has run, and whether it is typed at all. */
    const press = async (el, init) => {
        let at = null;
        const last = e => { at = { field: doc.activeElement, typed: !e.defaultPrevented }; };
        window.addEventListener('keydown', last);
        await act(async () => { el.focus(); el.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); });
        window.removeEventListener('keydown', last);
        return at;
    };
    const cover = i => doc.querySelector(`[data-cover-at="${i}"]`);
    const looking = () => !!doc.querySelector('[role="dialog"] [role="status"] .animate-spin');
    const wasLooking = looking();
    await act(async () => { found([{ at: [0.1, 0.5, 0.2, 0.55], name: 'Left ventricle', sure: true }, { at: [0.5, 0.5, 0.6, 0.55], name: 'Right ventricle', sure: true }]); });
    const outlines = () => doc.querySelector('[role="listbox"]');
    same('saved cards say that labels are looked for, until they are outlined', [wasLooking, looking(), outlines()?.children.length], [true, false, 2]);
    const activeId = () => outlines()?.getAttribute('aria-activedescendant');
    await press(outlines(), { key: 'Home' });
    await press(outlines(), { key: 'Enter', ctrlKey: true });
    same('Ctrl+Enter on the outlines is the dialog\'s: it covers none', outlines()?.children.length, 2);
    await press(outlines(), { key: 'ArrowRight' });
    const onRight = activeId(), named = doc.getElementById(onRight)?.getAttribute('aria-label');
    await press(outlines(), { key: 'Enter' });
    ok('…and the label the arrows are on then has an id of its own, so a screen reader says it', activeId() && activeId() !== onRight && doc.getElementById(activeId())?.getAttribute('aria-label') === 'Left ventricle', [onRight, activeId()]);
    same('the arrow keys go along the outlines and Enter covers the one they are on', [named, doc.querySelector('[data-cover-part="3"] textarea')?.value, outlines()?.children.length, doc.activeElement === outlines()], ['Right ventricle', 'Right ventricle', 1, true]);
    await press(outlines(), { key: 'Enter', repeat: true });
    const stillOne = outlines()?.children.length;
    await press(outlines(), { key: 'Enter' });
    same('…once for a key held down, and the last one\'s cover takes the focus', [stillOne, outlines(), doc.activeElement?.dataset.coverAt], [1, null, '3']);
    await press(cover(3), { key: 'Delete' });
    await press(cover(2), { key: 'Delete' });
    await settle();
    const field = n => doc.querySelector(`[data-cover-part="${n}"] textarea`);
    ok('on a touch screen it opens without a keyboard over the picture', field(1) && doc.activeElement !== field(1), doc.activeElement?.outerHTML?.slice(0, 120));
    const into = await press(cover(1), { key: 'l' });
    ok('a letter typed on a cover lands in its name, in place of the old one', into?.field === field(2) && into.typed && field(2).selectionStart === 0 && field(2).selectionEnd === 'Septum'.length, into?.field?.outerHTML?.slice(0, 120));
    const enter = await press(cover(0), { key: 'Enter' });
    ok('…Enter goes to the name and types nothing', enter?.field === field(1) && !enter.typed);
    const held = await press(cover(1), { key: 'c', ctrlKey: true });
    ok('…and a shortcut stays on the cover', held?.field === cover(1) && held.typed);
    await press(field(1), { key: 'Enter', ctrlKey: true });
    await settle();
    same('Ctrl+Enter with nothing changed saves nothing', [saves.length, closed], [0, 0]);
    await press(cover(0), { key: 'ArrowRight' });
    const kept = await press(field(1), { key: 'Enter', ctrlKey: true });
    await settle();
    same('Ctrl+Enter in a name saves the cards and closes', [saves.length, closed, kept.field === field(1) || !field(1)], [1, 1, true]);
    same('…and hands on the cards the save answered with, though the topic\'s list cannot be read', handed, [{ id: 1 }, { id: 2 }]);
    await act(async () => { close(); });
    await act(async () => { close = globalThis.__twins(); });
    await press(outlines(), { key: 'Home' });
    const three = outlines()?.children.length;
    await press(outlines(), { key: 'Enter' });
    same('one press that covers every label left, as they say the same, puts the focus on the first of their covers', [three, outlines()?.children.length ?? 0, doc.activeElement?.dataset.coverAt], [3, 0, '0']);
    await act(async () => { close(); });

    // A name read with doubt: the line that says so goes only once a press elsewhere has landed.
    await act(async () => { close = globalThis.__open({ card: { id: 1 }, onSaved() { }, onClose() { } }); });
    await settle();
    await act(async () => { found([{ at: [0.1, 0.5, 0.2, 0.55], name: 'Ventricle', sure: false }]); });
    await press(outlines(), { key: 'Home' });
    await press(outlines(), { key: 'Enter' });
    const doubted = () => [...doc.querySelectorAll('[data-cover-part] p')].filter(p => /spelling/i.test(p.textContent)).length;
    const lines = [doubted()];
    const point = (type) => act(async () => { doc.body.dispatchEvent(new window.Event(type, { bubbles: true })); });
    await act(async () => { field(3).focus(); });
    await point('pointerdown');
    await act(async () => { field(1).focus(); });
    lines.push(doubted());
    await point('pointerup');
    await settle();
    lines.push(doubted());
    same('a name to check loses its line after the press that leaves it, not under it', lines, [1, 1, 0]);
    await act(async () => { close(); });

    // Ctrl+Z where that key types a letter of another alphabet.
    await act(async () => { close = globalThis.__open({ card: { id: 1 }, onSaved() { }, onClose() { } }); });
    await settle();
    const place = () => cover(0)?.getAttribute('style');
    const at = place();
    await press(cover(0), { key: 'ArrowRight' });
    const moved = place();
    await press(cover(0), { key: 'я', code: 'KeyZ', ctrlKey: true });
    ok('Ctrl+Z takes a move back on a Russian keyboard too', moved !== at && place() === at, { at, moved, now: place() });
    await act(async () => { close(); });

    // A cover stretched with the keys over another, which stands before it in the drawing.
    globalThis.__api.getCoverSet = async () => ({ ...drawn, shapes: [box(2, 0.5, 'Septum'), box(1, 0.1, 'Aorta')] });
    const letGo = (key) => act(async () => { doc.activeElement.dispatchEvent(new window.KeyboardEvent('keyup', { bubbles: true, cancelable: true, key })); });
    const names = () => [...doc.querySelectorAll('[data-cover-part] textarea')].map(f => f.value);
    for (const key of ['ArrowRight', 'Shift']) {
        await act(async () => { close = globalThis.__open({ card: { id: 1 }, onSaved() { }, onClose() { } }); });
        await settle();
        for (let i = 0; i < 42; i++) await press(cover(1), { key: 'ArrowRight', shiftKey: true, repeat: i > 0 });
        const during = names();
        await letGo(key);
        same(`a cover stretched over another with the keys takes it in once ${key} is let go, and keeps the focus`, [during, names(), doc.activeElement === cover(0)], [['Septum', 'Aorta'], ['Aorta Septum'], true]);
        await press(cover(0), { key: 'z', ctrlKey: true });
        same('…and one Undo takes back both', names(), ['Septum', 'Aorta']);
        await act(async () => { close(); });
    }
    globalThis.__api.getCoverSet = async () => drawn;

    // Saved with the cursor in a name; the answer takes its time, and is a refusal.
    const savesAtOnce = globalThis.__api.updateCoverSet;
    let refuse;
    globalThis.__api.updateCoverSet = () => new Promise((_, no) => { refuse = () => no(new Error('no')); });
    await act(async () => { close = globalThis.__open({ card: { id: 1 }, onSaved() { }, onClose() { } }); });
    await settle();
    await press(cover(0), { key: 'ArrowRight' });
    const sentAt = place();
    await press(field(1), { key: 'Enter', ctrlKey: true });
    const shut = () => [cover(0), field(1)].map(el => !!el.closest('[inert]'));
    const held2 = [shut(), field(1).contains(doc.activeElement)];
    await act(async () => { doc.querySelector('[role="dialog"]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })); });
    same('while a save is on its way nothing can be drawn, typed or taken back', [...held2, place() === sentAt], [[true, true], false, true]);
    await act(async () => { refuse(); }); await settle();
    same('…and after a refusal the cursor is back in the name', [shut(), doc.activeElement === field(1)], [[false, false], true]);
    await act(async () => { close(); });
    globalThis.__api.updateCoverSet = savesAtOnce;

    // Two found pictures: the first does not open and is asked for again; the learner goes back, and it comes after all.
    globalThis.Image = class { naturalWidth = 800; naturalHeight = 600; async decode() { } };
    const button = label => [...doc.querySelectorAll('button')].find(b => b.textContent.trim() === label || b.getAttribute('aria-label') === label);
    const click = label => act(async () => { button(label)?.click(); });
    const pictureOf = name => ({ id: name, name, close: true, credit: { author: `By ${name}`, licence: 'CC0', licenceUrl: null, sourceUrl: name } });
    const coming = { Heart: [], Lungs: [] };
    Object.assign(globalThis.__api, {
        foundPictureUrl: id => `/${id}`,
        findPictures: async () => ({ pictures: ['Heart', 'Lungs'].map(pictureOf), searches: ['heart'] }),
        foundLabels: async () => [],
        foundPicture: id => new Promise((give, refuse) => { coming[id].push({ give: () => give(new Blob(['x'], { type: 'image/png' })), refuse }); }),
    });
    await act(async () => { close = globalThis.__open({ nodeId: 1, topicTitle: 'The heart', onSaved() { }, onClose() { } }); });
    await click('Search'); await settle();
    await click('Heart'); await click('Lungs');
    globalThis.__api.findPictures = async () => { throw new Error('busy'); };
    await click('Search'); await settle();
    ok('pictures chosen before a search that found nothing can still be covered', button('Continue with 2 pictures')?.disabled === false, [...doc.querySelectorAll('button')].map(b => b.textContent));
    await click('Continue with 2 pictures');
    await act(async () => { coming.Heart[0].refuse(Object.assign(new Error('no'), { status: 502 })); }); await settle();
    await click('Try again');
    const asked = coming.Heart.length;
    await click('Choose another picture');
    await act(async () => { coming.Heart[1]?.give(); }); await settle();
    const late = !!doc.querySelector('[data-cover-stage]');
    await click('Heart'); await click('Continue with 1 picture');
    await act(async () => { coming.Lungs[0]?.give(); }); await settle();
    ok('a picture asked for again and left does not open when it comes late', asked === 2 && !late && !!doc.querySelector('[data-cover-stage]') && /By Lungs/.test(doc.body.textContent) && !/By Heart/.test(doc.body.textContent), { asked, late, text: doc.body.textContent.slice(0, 300) });
    await act(async () => { close(); });

    // A card on both its sides.
    const lying = { ask: 1, hide: 'all', w: 800, h: 600, shapes: [box(1, 0.1), { ...box(2, 0.15), kind: 'circle' }] };
    const side = { covers: lying, picture: { hash: 'x', kind: 'image' }, heading: '', name: 'A long name', flipped: false, size: 'feed' };
    let face;
    await act(async () => { face = globalThis.__face(side); });
    const over = () => face.el.querySelector('[data-cover="covered"]').parentElement.getAttribute('mask');
    const wordsShown = () => [...face.el.querySelectorAll('p')].map(p => [p.textContent, p.getAttribute('aria-hidden') !== 'true']);
    same('in the feed the name holds its lines before the card turns, and is not read out', wordsShown(), [['Which part is this?', true], ['A long name', false]]);
    const whole = over();
    await act(async () => { face.show({ ...side, flipped: true }); });
    same('…and the question after', wordsShown(), [['Which part is this?', false], ['A long name', true]]);
    const cut = face.el.querySelector('mask');
    ok('a neighbour\'s cover is cut where it lies over the answer, on the answer side only', whole === null && over() === `url(#${cut.id})` && cut.querySelectorAll('[fill="black"]').length === 1, { whole, now: over() });
    await act(async () => { face.close(); });

    // A drawing under a picture's name: the browser shows it, the server would refuse it at Save.
    globalThis.createImageBitmap = async (file) => { if (/<svg/.test(await file.text())) throw new Error('no bitmap'); return { width: 8, height: 6, close() { } }; };
    const file = (bytes) => new File([bytes], 'heart.png', { type: 'image/png' });
    const png = await globalThis.__openFile(file(picture(8, 6)));
    const usualImage = globalThis.Image;
    globalThis.Image = class { naturalWidth = 12_001; naturalHeight = 600; async decode() { } };
    same('…nor is one wider than the server takes opened', await globalThis.__openFile(file(picture(8, 6))), null);
    globalThis.Image = usualImage;
    same('a file the server would not keep is refused before anything is drawn on it', [png?.w, await globalThis.__openFile(file('<svg xmlns="http://www.w3.org/2000/svg"/>'))], [800, null]);

    // The picture search left while it looks.
    let search = { words: 'heart', state: 'looking', kept: [], pictures: [], picked: [] }, finder;
    await act(async () => { finder = globalThis.__find({ nodeId: 1, search, onSearch: change => { search = change(search); } }); });
    await act(async () => { finder.close(); });
    same('a search left behind is not found still looking on the way back', search.state, 'idle');

    // A run through a topic's cards, while the page behind it runs out of cards to offer.
    const cards = { nodeIds: [1], total: 2, waiting: 1, missed: [], title: 'The heart' };
    globalThis.__api.getFlashcards = async () => [{ id: 1, front: 'a', back: 'b' }, { id: 2, front: 'c', back: 'd', photo_uuid: 'p' }];
    let topicPage;
    await act(async () => { topicPage = globalThis.__topic(cards); });
    await act(async () => { await globalThis.__offer.open(); });
    const run = () => topicPage.el.querySelector('[data-run]')?.dataset.run;
    const running = run();
    same('a topic\'s run has the cards its offer counts: not the one asked with its photo', topicPage.el.querySelector('[data-run]')?.dataset.cards, '1');
    await act(async () => { topicPage.show(null); });
    ok('a run through the cards stays as it is when the page has none left to offer', running && run() === running && globalThis.__offer === null, { running, now: run() });
    // The learner goes on to another topic while the cards are on their way.
    let bring;
    globalThis.__api.getFlashcards = () => new Promise(r => { bring = () => r([{ id: 1, front: 'a', back: 'b' }]); });
    await act(async () => { topicPage = globalThis.__topic(cards); });
    let opening;
    await act(async () => { opening = globalThis.__offer.open(); });
    await settle();
    globalThis.__store.feedScope = { kind: 'node', id: 2 };
    await act(async () => { bring(); await opening; });
    ok('cards that come once the learner has gone on to another topic do not open over it', !run() && globalThis.__offer.busy === false, run());
    mouse = true;
    await act(async () => { close = globalThis.__open({ card: { id: 2 }, onSaved() { }, onClose() { } }); });
    await settle();
    ok('with a keyboard at hand it opens in the name of the card\'s own part, ready to type over', doc.activeElement === field(2) && field(2).selectionStart === 0 && field(2).selectionEnd === 'Septum'.length, doc.activeElement?.outerHTML?.slice(0, 120));
    await act(async () => { close(); });

    // A finger. The cover of the first part ends at 0.2 by 0.2; a label stands right under that corner.
    window.HTMLElement.prototype.setPointerCapture = () => { };
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0 });
    await act(async () => { close = globalThis.__open({ card: { id: 1 }, onSaved() { }, onClose() { } }); });
    await settle();
    await act(async () => { found([{ at: [0.2, 0.21, 0.3, 0.25], name: 'Left atrium', sure: true }]); });
    const pointer = (type, el, x, y) => act(async () => { el.dispatchEvent(Object.assign(new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }), { pointerId: 1, pointerType: 'touch' })); });
    /** Pressed on the chosen cover's last corner at the first place, let go at the last. */
    const drag = async (...way) => {
        const stage = doc.querySelector('[data-cover-stage]');
        await pointer('pointerdown', doc.querySelector('[data-corner="3"]'), ...way[0]);
        for (const p of way.slice(1)) await pointer('pointermove', stage, ...p);
        await pointer('pointerup', stage, ...way.at(-1));
    };
    const size = () => cover(0).style.cssText;
    const first = size();
    await drag([150, 112], [152, 113]);
    same('a finger that touches a corner without dragging it leaves the cover as it is', [size() === first, names()], [true, ['Aorta', 'Septum']]);
    await drag([168, 130], [169, 131]);
    same('…and covers the label it is on, within the corner\'s reach', [size() === first, names()], [true, ['Aorta', 'Septum', 'Left atrium']]);
    await act(async () => { cover(0).focus(); });
    await drag([160, 120], [176, 132]);
    ok('…while a drag still stretches the cover', size() !== first && names().length === 3, size());
    await act(async () => { close(); });
}

server.close();
db.close();
rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
