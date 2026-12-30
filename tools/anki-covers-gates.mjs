// tools/anki-covers-gates.mjs — covered-picture cards from Anki and back.
//
// Run:  node tools/anki-covers-gates.mjs
//
// The packages in tools/fixtures/anki-covers/ were made with the real Anki
// library (`native.apkg`) or in the add-on's own form (`enhanced.apkg`), over
// drawings made for the purpose. `expected.json` is what the ANKI LIBRARY says
// is in them: the shapes in picture pixels, which card asks which shape, each
// card's due date and last review. Nothing expected here comes from this
// repository's code; the corners are worked out below, from Anki's own rule (a
// shape turns about its left top corner, in pixels).
//
//   1. Anki's own notes: the drawing, the grouping, gaps, one shape on two
//      cards, text labels, words, tags, schedule, review history;
//   2. the older add-on's notes: one picture per batch, polygons, groups;
//   3. other forms: the beta's pixels, renamed and reordered fields, a missing
//      card row, a missing picture, a turned photo;
//   4. hostile and broken mask files;
//   5. the preview, a refused picture, and what is said about what is lost;
//   6. export and back: the same drawing and the same schedule;
//   7. the refresh tool updates a drawing and keeps the reviews.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import * as zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import JSZip from 'jszip';
import { createCanvas } from '@napi-rs/canvas';

const scratch = mkdtempSync(join(tmpdir(), 'anki-covers-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra !== '' ? ` — ${(typeof extra === 'string' ? extra : JSON.stringify(extra))?.slice(0, 600)}` : ''}`); }
};
const same = (label, got, want) => ok(label, JSON.stringify(got) === JSON.stringify(want), { got, want });
const section = (s) => console.log(`\n=== ${s} ===`);

const B = new URL('../server/', import.meta.url).href;
const FIX = fileURLToPath(new URL('./fixtures/anki-covers/', import.meta.url));
const { default: db } = await import(`${B}database.js`);
const { parseApkg, buildPreview, commitImport, stageImport, releaseStaged } = await import(`${B}ankiImport.js`);
const { exportProjectApkg } = await import(`${B}ankiExport.js`);
const { coversOfEntries, drawingFor, readCoverEntries, readMasks } = await import(`${B}ankiCovers.js`);
const { finishCovers } = await import(`${B}ankiCoverImport.js`);
const { openCollection } = await import(`${B}ankiCollection.js`);
const { shownSize } = await import(`${B}imageHeader.js`);
const { readCoverSet, updateCoverSet } = await import(`${B}coverCards.js`);
const { coverState, coversColumn, parseCovers } = await import(`${B}pictureCovers.js`);
const { mediaStorage } = await import(`${B}vaultStorage.js`);
const { localDate, studyDay } = await import(`${B}studyDay.js`);

const expected = JSON.parse(readFileSync(join(FIX, 'expected.json'), 'utf8'));
const pkg = (name) => readFileSync(join(FIX, `${name}.apkg`));

// ---- the drawing, in picture pixels, by Anki's own rule ---------------------

const turn = ([x, y], [cx, cy], deg) => {
    const r = deg * Math.PI / 180, dx = x - cx, dy = y - cy;
    return [cx + dx * Math.cos(r) - dy * Math.sin(r), cy + dx * Math.sin(r) + dy * Math.cos(r)];
};
const corners = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
/** The points Anki draws a shape of expected.json through. */
const wanted = (s) => {
    if (s.type === 'polygon') return s.points;
    const box = s.type === 'ellipse' ? corners(s.x, s.y, s.rx * 2, s.ry * 2) : corners(s.x, s.y, s.w, s.h);
    return box.map(p => turn(p, [s.x, s.y], s.angle_deg ?? 0));
};
/** The points this app draws a cover through: a turn is about the middle. */
const drawn = (s, W, H) => {
    if (s.kind === 'polygon') return s.points.map(([x, y]) => [x * W, y * H]);
    const [a, b, c, d] = s.at;
    const px = corners(a * W, b * H, (c - a) * W, (d - b) * H);
    return px.map(p => turn(p, [(a + c) / 2 * W, (b + d) / 2 * H], s.angle ?? 0));
};
const KIND = { rect: 'box', ellipse: 'circle', polygon: 'polygon' };
/** Every point of one within `tol` px of a point of the other, both ways. */
const near = (a, b, tol) => a.length === b.length
    && a.every(p => b.some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) <= tol))
    && b.every(p => a.some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) <= tol));
const matches = (cover, shape, W, H, tol = 0.0006) => cover.kind === KIND[shape.type]
    && near(drawn(cover, W, H), wanted(shape), tol * Math.max(W, H));
/** Do the covers and the expected shapes pair off, whatever their order? */
const pairOff = (covers, shapes, W, H, tol) => {
    const left = [...covers];
    for (const s of shapes) {
        const i = left.findIndex(c => matches(c, s, W, H, tol));
        if (i < 0) return false;
        left.splice(i, 1);
    }
    return left.length === 0;
};

// ---- packages made from the fixtures ----------------------------------------

/** A legacy package opened: `edit(db)` on the collection, `files` replaces, adds or (null) drops media by name. */
async function variant(name, { edit, files = {} } = {}) {
    const zip = await JSZip.loadAsync(Buffer.isBuffer(name) ? name : pkg(name));
    const entry = zip.file('collection.anki21') ? 'collection.anki21' : 'collection.anki2';
    const c = new Database(await zip.file(entry).async('nodebuffer'));
    edit?.(c);
    zip.file(entry, c.serialize());
    c.close();
    const index = JSON.parse(await zip.file('media').async('string'));
    for (const [file, bytes] of Object.entries(files)) {
        let at = Object.keys(index).find(k => index[k] === file);
        if (bytes === null) { zip.remove(at); delete index[at]; continue; }
        at ??= String(Object.keys(index).length + 500);
        index[at] = file;
        zip.file(at, bytes);
    }
    zip.file('media', JSON.stringify(index));
    return zip.generateAsync({ type: 'nodebuffer' });
}
const setFields = (c, change, where = '') => {
    for (const n of c.prepare(`SELECT id, flds FROM notes ${where}`).all()) {
        c.prepare('UPDATE notes SET flds = ? WHERE id = ?').run(change(n.flds.split('\x1f')).join('\x1f'), n.id);
    }
};
const changeModel = (c, change) => {
    const models = JSON.parse(c.prepare('SELECT models FROM col').get().models);
    for (const m of Object.values(models)) change(m);
    c.prepare('UPDATE col SET models = ?').run(JSON.stringify(models));
};
const handmade = (occlusion, more = {}) => variant('handmade', {
    files: more.files,
    edit: (c) => { setFields(c, f => { f[0] = occlusion; return more.fields ? more.fields(f) : f; }); more.edit?.(c); },
});
const reasons = (p) => Object.keys(p.stats.skipReasons);
const all = (sql, ...a) => db.prepare(sql).all(...a);
const cardsOf = (projectId) => all('SELECT f.* FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ? ORDER BY f.id', projectId);
const picturePng = (w, h) => {
    const c = createCanvas(w, h), g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#345'; g.fillRect(w * 0.1, h * 0.1, w * 0.3, h * 0.3);
    return c.toBuffer('image/png');
};

// ---------------------------------------------------------------------------
section('Anki’s own notes');
const native = await parseApkg(pkg('native'));
{
    const total = expected.native.reduce((n, x) => n + x.cards.length, 0);
    same('every card of every picture came', native.cards.length, total);
    same('and nothing is said to be left behind', native.stats.skipped, 0);
    ok('each is a card with covers', native.cards.every(c => c.covers && c.cover_set));
    same('the report counts them', [native.stats.coverCards, native.stats.coverPictures], [total, expected.native.length]);
    for (const note of expected.native) {
        const { width: W, height: H } = note.picture;
        const cards = native.cards.filter(c => c.media.front[0]?.name === note.picture.file);
        same(`${note.slug}: one card per number`, cards.map(c => c.covers.ask), note.cards.map(c => c.number));
        same(`${note.slug}: one set`, new Set(cards.map(c => c.cover_set)).size, 1);
        same(`${note.slug}: the picture's size`, [cards[0].covers.w, cards[0].covers.h], [W, H]);
        ok(`${note.slug}: hides ${note.mode}`, cards.every(c => c.covers.hide === (note.mode === 'hide_all_guess_one' ? 'all' : 'one')));
        for (const want of note.cards) {
            const card = cards.find(c => c.covers.ask === want.number);
            const asked = card.covers.shapes.filter(s => s.n === want.number);
            ok(`${note.slug} c${want.number}: asks the parts Anki asks`, pairOff(asked, want.asked.map(i => note.shapes[i]), W, H), asked);
            // Text (number 0) is not a mask. The rest stays covered once each,
            // a shape on two cards included: a second copy over the asked part
            // would hide the answer.
            const others = note.shapes.filter((s, i) => s.type !== 'text' && !want.asked.includes(i));
            ok(`${note.slug} c${want.number}: the other covers`, pairOff(card.covers.shapes.filter(s => s.n !== want.number), others, W, H), card.covers.shapes);
            same(`${note.slug} c${want.number}: deck`, card.deck, want.deck);
        }
        same(`${note.slug}: tags`, [...cards[0].tags].sort(), [...note.tags].sort());
    }
    const turned = native.cards.find(c => c.media.front[0].name === 'tm_flower.png').covers.shapes.find(s => s.angle);
    ok('a turned box stays a turned box', turned && Math.abs(turned.angle - 20) < 0.11, turned);

    const flower = native.cards.filter(c => c.media.front[0].name === 'tm_flower.png');
    ok('the header is the heading, in plain text', flower.every(c => c.front === 'Parts of a flower'), flower[0]);
    ok('the back extra is the note, line breaks kept', flower.every(c => c.extra === 'The anther carries the pollen.\nSecond line.'), flower[0]);
    ok('a card comes without a name: the answer is the uncovered part', native.cards.every(c => c.back === ''));
    ok('no coordinate and no private comment is on any card', native.cards.every(c => !/image-occlusion|left=|Private comment/.test(`${c.front}${c.back}${c.extra}`)));
    const said = native.warnings.join(' ');
    ok('the report says the text labels were left out', /2 text labels/.test(said), said);
    ok('and the colour', /1 cover colour|colour of 1 cover/.test(said), said);
    ok('and the private comment', /comment/i.test(said), said);
}

section('written to the library');
const nativeProject = commitImport(native, { projectName: 'Native' });
{
    const rows = cardsOf(nativeProject.projectId);
    same('every card is a row', rows.length, native.cards.length);
    ok('with its covers, its set and its picture marked as the question', rows.every(r => parseCovers(r.covers) && r.cover_set && JSON.parse(r.media).front[0].prompt === true && JSON.parse(r.media).back.length === 0));
    let good = 0, days = 0, answers = 0, history = 0, wantedDays = 0, wantedHistory = 0;
    for (const note of expected.native) for (const want of note.cards) {
        const row = rows.find(r => JSON.parse(r.media).front[0].name === note.picture.file && parseCovers(r.covers).ask === want.number);
        const count = db.prepare('SELECT COUNT(*) FROM review_log WHERE card_id = ?').pluck().get(row.id);
        if (count === want.reviews) history++; else console.log('     ', note.slug, want.number, 'reviews', count, 'not', want.reviews);
        wantedHistory++;
        if (row.review_count === want.reps && row.lapses === want.lapses) good++;
        if (want.dueDate === null ? row.next_review === null : localDate(Date.parse(row.next_review)) === want.dueDate) days++;
        else console.log('     ', note.slug, want.number, row.next_review, 'not', want.dueDate);
        wantedDays++;
        if (want.lastReview === null ? row.last_reviewed === null : Math.floor(Date.parse(row.last_reviewed) / 1000) === want.lastReview) answers++;
    }
    same('the counts of reviews and lapses', good, wantedDays);
    same('the day each card is due', days, wantedDays);
    same('the moment it was last answered', answers, wantedDays);
    same('and its review history, answer by answer', history, wantedHistory);

    const flower = rows.find(r => JSON.parse(r.media).front[0].name === 'tm_flower.png');
    const set = readCoverSet(flower.id);
    same('the picture opens in the editor with its cards', set.cards.map(c => c.n), [1, 2, 3]);
    updateCoverSet(flower.id, { shapes: set.shapes.map(s => (s.n === 1 ? { ...s, name: 'Petal' } : s)), hide: set.hide, heading: set.heading, note: set.note });
    const after = db.prepare('SELECT back, review_count FROM flashcards WHERE id = ?').get(flower.id);
    same('an edit there keeps the reviews that came from Anki', [after.back, after.review_count], ['Petal', flower.review_count]);
    const swapped = commitImport(await parseApkg(pkg('native')), { projectName: 'Swapped', swapFrontBack: true });
    ok('a swap of the sides leaves a covered picture the way it is', cardsOf(swapped.projectId).every(r => r.back === '' && JSON.parse(r.media).front.length === 1));
    // The same deck brought in on another computer of a synced library: nothing there says the uuids are taken.
    const uuids = cardsOf(swapped.projectId).map(r => r.uuid);
    db.prepare('DELETE FROM flashcards WHERE node_id IN (SELECT id FROM nodes WHERE project_id = ?)').run(swapped.projectId);
    const elsewhere = commitImport(await parseApkg(pkg('native')), { projectName: 'Elsewhere' });
    ok('a deck brought in on two computers is two courses, not one row twice', uuids.length > 0 && cardsOf(elsewhere.projectId).every(r => r.uuid && !uuids.includes(r.uuid)));
    ok('a second copy of the deck is a second course, its cards not mixed up with the first', uuids.every(u => u && !rows.some(o => o.uuid === u)));

    // A part two cards ask: once saved here, neither card's cover may stay over the other's answer.
    const others = cardsOf(elsewhere.projectId);
    const both = others.find(r => expected.native.some(x => x.picture.file === JSON.parse(r.media).front[0].name
        && x.cards.some(c => c.number === parseCovers(r.covers).ask && c.asked.some(i => x.cards.some(o => o !== c && o.asked.includes(i))))));
    const two = readCoverSet(both.id);
    updateCoverSet(both.id, { ...two, heading: 'Saved here' });
    const kept = others.filter(r => r.cover_set === both.cover_set).map(r => parseCovers(db.prepare('SELECT covers FROM flashcards WHERE id = ? AND deleted_at IS NULL').get(r.id)?.covers));
    ok('a part two cards ask is uncovered on both, saved here or not', kept.length > 1 && kept.every(c => c && c.shapes.filter(s => coverState(s, c, true) === 'answer')
        .every(a => !c.shapes.some(s => coverState(s, c, true) === 'covered' && JSON.stringify([s.at, s.points]) === JSON.stringify([a.at, a.points])))), kept);
}

// ---------------------------------------------------------------------------
section('the older add-on’s notes');
{
    const p = await parseApkg(pkg('enhanced'));
    same('every note is a card', p.cards.length, expected.enhanced.length);
    same('one picture per batch', new Set(p.cards.map(c => c.cover_set)).size, 2);
    const num = (v) => Number(v);
    const asShapes = (o) => (o.tag === 'g' ? o.children.flatMap(asShapes)
        : o.tag === 'rect' ? [{ type: 'rect', x: num(o.x), y: num(o.y), w: num(o.width), h: num(o.height) }]
            : o.tag === 'ellipse' ? [{ type: 'ellipse', x: num(o.cx) - num(o.rx), y: num(o.cy) - num(o.ry), rx: num(o.rx), ry: num(o.ry) }]
                // `m720,222l180,298l-385,0l125,-180z`, added up by hand.
                : [{ type: 'polygon', points: [[720, 222], [900, 520], [515, 520], [640, 340]] }]);
    for (const note of expected.enhanced) {
        const n = Number(note.id.split('-').pop());
        const uniq = note.id.slice(0, 32);
        const { width: W, height: H } = note.picture;
        const card = p.cards.find(c => c.covers.ask === n && c.media.front[0].name === note.picture.file);
        ok(`${uniq.slice(0, 6)} mask ${n}: is there`, !!card);
        const asked = note.cards[0].asked;
        ok(`${uniq.slice(0, 6)} mask ${n}: asks its mask`, pairOff(card.covers.shapes.filter(s => s.n === n), asked.flatMap(i => asShapes(note.original[i])), W, H), card.covers.shapes);
        ok(`${uniq.slice(0, 6)} mask ${n}: covers the others`, pairOff(card.covers.shapes.filter(s => s.n !== n), note.original.flatMap((o, i) => (asked.includes(i) ? [] : asShapes(o))), W, H), card.covers.shapes);
        same(`${uniq.slice(0, 6)} mask ${n}: hides`, card.covers.hide, note.mode === 'hide_all_guess_one' ? 'all' : 'one');
    }
    const water = p.cards.find(c => c.media.front[0].name === 'tm_water_cycle.png');
    same('the words over the picture are the heading', water.front, 'Water cycle');
    same('the words under it are the note', water.extra, 'Name the covered part\nLine one\nLine two\ndrawn for this test\nextra');
    ok('no mask file is counted or stored as a picture', p.stats.mediaFiles === 2 && p.stats.mediaUnresolved === 0 && !p.warnings.some(w => /svg|not an image/.test(w)), p.warnings);
    const { projectId } = commitImport(p, { projectName: 'Enhanced' });
    const rows = cardsOf(projectId);
    ok('due days and counts', expected.enhanced.every(note => {
        const n = Number(note.id.split('-').pop()), want = note.cards[0];
        const row = rows.find(r => parseCovers(r.covers).ask === n && JSON.parse(r.media).front[0].name === note.picture.file);
        return row.review_count === want.reps && (want.dueDate === null ? row.next_review === null : localDate(Date.parse(row.next_review)) === want.dueDate)
            && db.prepare('SELECT COUNT(*) FROM review_log WHERE card_id = ?').pluck().get(row.id) === want.reviews;
    }));

    const ID = 'a4262121d928458c8d4042dce7a5bfef-ao';
    const gone = await parseApkg(await variant('enhanced', { edit: c => { const id = c.prepare("SELECT id FROM notes WHERE flds LIKE ?").get(`${ID}-2%`).id; c.prepare('DELETE FROM notes WHERE id = ?').run(id); c.prepare('DELETE FROM cards WHERE nid = ?').run(id); } }));
    const left = gone.cards.filter(c => c.media.front[0].name === 'tm_water_cycle.png');
    const { projectId: goneProject } = commitImport(gone, { projectName: 'Gone' });
    const row = cardsOf(goneProject).find(r => JSON.parse(r.media).front[0].name === 'tm_water_cycle.png');
    const opened = readCoverSet(row.id);
    updateCoverSet(row.id, { ...opened, heading: 'Water' });
    const saved = parseCovers(db.prepare('SELECT covers FROM flashcards WHERE id = ?').get(row.id).covers);
    const place = JSON.stringify(parseCovers(row.covers).shapes.find(s => s.n === 2).at);
    // The group's card may ask the same place: one cover there is enough.
    ok('…also after a save here', saved.shapes.some(s => JSON.stringify(s.at) === place && coverState(s, saved, false) === 'covered'), saved);
    ok('a mask whose note was deleted makes no card and still covers its part', left.length === 4 && left.every(c => c.covers.shapes.some(s => s.n === 2)), left.length);
    const noO = await parseApkg(await variant('enhanced', { files: { [`${ID}-O.svg`]: null } }));
    const fromQ = noO.cards.filter(c => c.media.front[0].name === 'tm_water_cycle.png');
    ok('without the shared file each note’s own file says its mask', fromQ.length === 5 && fromQ.every(c => c.covers.shapes.length >= 5), fromQ.map(c => c.covers.shapes.length));
    const none = await parseApkg(await variant('enhanced', { files: Object.fromEntries(['O', '1-Q', '2-Q', '3-Q', '4-Q', '5-Q'].map(k => [`${ID}-${k}.svg`, null])) }));
    ok('no mask file at all: counted, with its reason', none.cards.length === 3 && none.stats.skipped === 5 && reasons(none).some(r => /covers file/.test(r)), none.stats.skipReasons);
    const twice = await parseApkg(await variant('enhanced', { edit: c => setFields(c, f => { f[0] = `${ID}-1`; return f; }, `WHERE flds LIKE '${ID}-2%'`) }));
    ok('two notes for one mask: one card, the other counted', twice.stats.skipped === 1 && reasons(twice).some(r => /second card/.test(r)), twice.stats.skipReasons);
    for (const [label, studied] of [['first', 1], ['second', 2]]) {
        const p = await parseApkg(await variant('enhanced', { edit: c => {
            const ids = [1, 2].map(n => c.prepare('SELECT id FROM notes WHERE flds LIKE ?').get(`${ID}-${n}%`).id);
            setFields(c, f => { f[0] = `${ID}-1`; return f; }, `WHERE id = ${ids[1]}`);
            ids.forEach((id, i) => c.prepare('UPDATE cards SET type = 2, queue = 2, ivl = 9, reps = ? WHERE nid = ?').run(i + 1 === studied ? 40 : 3, id));
        } }));
        same(`…the one studied most, here the ${label}`, p.cards.find(c => c.covers.ask === 1 && c.media.front[0].name === 'tm_water_cycle.png')?.sched?.reps, 40);
    }
}

// ---------------------------------------------------------------------------
section('other forms of the same notes');
{
    const R = 'left=.42:top=.08:width=.16:height=.088';
    const at = (p, n = 1) => p.cards.find(c => c.covers.ask === n)?.covers.shapes.find(s => s.n === n);
    const base = await parseApkg(pkg('handmade'));
    same('the hand-made package', [base.cards.length, at(base).at], [3, [0.42, 0.08, 0.58, 0.168]]);
    same('its words', [base.cards[0].front, base.cards[0].extra], ['Header text', 'Back text']);
    same('a note id that is a uuid is the picture’s own set', base.cards[0].cover_set, '5785a5b6-89ed-4ee4-84ba-dc3cca8bf018');

    // The beta wrote pixels of a picture scaled down to a million at most, and
    // `hideinactive`, which says the opposite of `oi`. 1000x500 is not scaled.
    const beta = await parseApkg(await handmade('{{c1::image-occlusion:rect:left=420:top=40:width=160:height=44:hideinactive=true}}<br>{{c2::image-occlusion:ellipse:left=690:top=228:rx=55:ry=22:hideinactive=true}}<br>{{c3::image-occlusion:polygon:left=200:top=228:points=200,228 330,228 330,272:hideinactive=true}}',
        { fields: f => { f[1] = "<img src='tm_circuit.png'>"; return f; } }));
    same('the beta’s pixels', [at(beta).at, at(beta, 2).kind, at(beta, 2).at], [[0.42, 0.08, 0.58, 0.168], 'circle', [0.69, 0.456, 0.8, 0.544]]);
    same('its polygon', at(beta, 3).points, [[0.2, 0.456], [0.33, 0.456], [0.33, 0.544]]);
    same('hideinactive=true hides one', beta.cards[0].covers.hide, 'one');
    const big = await parseApkg(await handmade('{{c1::image-occlusion:rect:left=707:top=353:width=353:height=176:hideinactive=false}}', { files: { 'tm_circuit.png': picturePng(2000, 1000) } }));
    // 2,000,000 pixels: scaled by 1/sqrt(2) to 1414 x 707.
    ok('a large picture’s pixels are of the scaled copy', near([[at(big).at[0], at(big).at[1]], [at(big).at[2], at(big).at[3]]], [[0.5, 0.4993], [0.7496, 0.7482]], 0.0003), at(big));
    same('hideinactive=false hides all', big.cards[0].covers.hide, 'all');

    const renamed = await parseApkg(await variant('handmade', { edit: c => changeModel(c, m => { m.flds.forEach((f, i) => { f.name = ['遮蔽', '画像', '見出し', '裏面', 'コメント'][i]; }); }) }));
    same('fields under translated names', renamed.cards.map(c => [c.front, c.extra]), base.cards.map(c => [c.front, c.extra]));
    // Reordered by the learner: the tag says which is which.
    const order = [2, 1, 3, 0, 4];
    const moved = await parseApkg(await variant('handmade', { edit: c => {
        changeModel(c, m => { m.flds = order.map((o, i) => ({ ...m.flds[o], tag: o, ord: i })); });
        setFields(c, f => order.map(o => f[o]));
    } }));
    same('fields in another order are found by their tag', moved.cards.map(c => [c.front, c.extra, c.covers.ask]), base.cards.map(c => [c.front, c.extra, c.covers.ask]));
    const untagged = await parseApkg(await variant('handmade', { edit: c => changeModel(c, m => m.flds.forEach(f => delete f.tag)) }));
    same('and by place when there is no tag', untagged.cards.map(c => [c.front, c.extra]), base.cards.map(c => [c.front, c.extra]));

    const one = await parseApkg(await variant('handmade', { edit: c => c.prepare('DELETE FROM cards WHERE ord > 0').run() }));
    ok('a cover with no card row is a new card', one.cards.length === 3 && one.cards.filter(c => c.sched === null).length === 2, one.cards.map(c => c.sched));
    const noPic = await parseApkg(await variant('handmade', { files: { 'tm_circuit.png': null } }));
    ok('no picture: no card, and why', noPic.cards.length === 0 && noPic.stats.skipped === 1 && reasons(noPic).every(r => /picture/.test(r)), noPic.stats.skipReasons);
    const blank = await parseApkg(await handmade(''));
    ok('no cover left: counted, and why', blank.cards.length === 0 && blank.stats.skipped === 1 && reasons(blank).every(r => /no cover/.test(r)), blank.stats.skipReasons);
    const orphan = await parseApkg(await handmade(`{{c1::image-occlusion:rect:${R}}}`));
    ok('a note that still makes a card is not counted as left behind; the cards it lost are said', orphan.cards.length === 1 && orphan.stats.skipped === 0
        && orphan.warnings.some(w => /^2 cards of pictures/.test(w)), [orphan.stats.skipped, orphan.warnings]);
    const many = await parseApkg(await handmade(Array.from({ length: 201 }, (_, i) => `{{c${i + 1}::image-occlusion:rect:left=${(i % 20) / 20}:top=${Math.floor(i / 20) / 20}:width=.04:height=.04}}`).join('<br>')));
    ok('more covers than a picture may have: refused with its reason, not cut short', many.cards.length === 0 && reasons(many).some(r => /covers/.test(r)), many.stats.skipReasons);
    const slope = await parseApkg(await handmade(`{{c1::image-occlusion:rect:left=.5:top=.5:angle=1250:width=.2:height=.1}}`));
    ok('45 degrees on a wide picture, about the corner and in pixels', matches(at(slope), { type: 'rect', x: 500, y: 250, w: 200, h: 50, angle_deg: 45 }, 1000, 500), at(slope));
    const quarter = await parseApkg(await handmade(`{{c1::image-occlusion:rect:left=.5:top=.5:angle=2500:width=.1:height=.1}}`));
    // A quarter turn about (500,250) puts 100x50 at x 450..500, y 250..350.
    same('a quarter turn is an upright box', [at(quarter).at, at(quarter).angle], [[0.45, 0.5, 0.5, 0.7], undefined]);
    const edge = await parseApkg(await handmade(`{{c1::image-occlusion:rect:left=-.05:top=.1:width=.2:height=.1}}<br>{{c2::image-occlusion:rect:left=.95:top=.9:angle=9000:width=.2:height=.1}}`));
    same('a cover past the edge ends at the edge', at(edge).at, [0, 0.1, 0.15, 0.2]);
    ok('a turned one becomes its outline inside the picture', at(edge, 2)?.kind === 'polygon' && at(edge, 2).points.every(p => p.every(v => v >= 0 && v <= 1)), at(edge, 2));
    const dots = await parseApkg(await handmade('{{c1::image-occlusion:rect:left=.:top=.0000:width=1.:height=.5:oi=1}}'));
    same('“.” is zero and “1.” is one', at(dots).at, [0, 0, 1, 0.5]);
    const junk = await parseApkg(await handmade(`{{c1::image-occlusion:rect:${R}}}<br>{{c2::image-occlusion:rect:left=x:top=NaN:width=:height=.1}}<br>{{c3::image-occlusion:blob:left=.1}}`));
    ok('a shape that says nothing usable is counted, the others come', junk.cards.length === 1 && junk.warnings.some(w => /^2 cards of pictures/.test(w)) && junk.warnings.some(w => /could not be read/.test(w)), junk.warnings);
    {
        // A shape of number 0 is covered on every card and asked by none.
        const always = await parseApkg(await handmade(`{{c1::image-occlusion:rect:${R}}}<br>{{c0::image-occlusion:rect:left=.6:top=.6:width=.2:height=.2}}`,
            { fields: f => { f[2] = 'H'.repeat(500); f[3] = 'long note '.repeat(300).trim(); return f; } }));
        const { projectId } = commitImport(always, { projectName: 'Always covered' });
        const [card] = cardsOf(projectId), opened = readCoverSet(card.id);
        same('a part no card asks is on the picture, and is no card', [cardsOf(projectId).length, opened.shapes.length, opened.cards.length], [1, 2, 1]);
        const named = opened.shapes.map(s => (s.n === opened.cards[0].n ? { ...s, name: 'Aorta' } : s));
        const first = updateCoverSet(card.id, { ...opened, shapes: named });
        same('a save about another part makes no card of it', [first.added, cardsOf(projectId).length, first.shapes.length], [0, 1, 2]);
        ok('…and cuts neither a long heading nor a long note', cardsOf(projectId).every(c => c.front.length === 500 && c.extra === 'long note '.repeat(300).trim()), cardsOf(projectId).map(c => [c.front.length, c.extra?.length]));
        ok('…which a longer one typed here cannot do either', (() => { updateCoverSet(card.id, { ...first, revision: undefined, heading: 'x'.repeat(900) }); return cardsOf(projectId)[0].front.length <= 500; })());
        const now = readCoverSet(card.id), free = now.shapes.find(s => s.n !== now.cards[0].n).n;
        let refused = null;
        try { updateCoverSet(card.id, { ...now, shapes: now.shapes.filter(s => s.n === free) }); } catch (e) { refused = e.status; }
        same('a picture is not saved with that part alone', [refused, cardsOf(projectId).length], [400, 1]);
        const asked = updateCoverSet(card.id, { ...now, shapes: now.shapes.map(s => (s.n === free ? { ...s, name: 'Vein' } : s)) });
        same('named here, it becomes a card', [asked.added, cardsOf(projectId).map(c => c.back).sort()], [1, ['Aorta', 'Vein']]);
    }
    {
        const loop = (k) => Array.from({ length: 100 }, (_, i) => `${(0.5 + 0.3 * Math.cos(i / 100 * 6.283) + k / 10000).toFixed(4)},${(0.5 + 0.3 * Math.sin(i / 100 * 6.283)).toFixed(4)}`).join(' ');
        const traced = await parseApkg(await handmade(Array.from({ length: 150 }, (_, k) => `{{c${k + 1}::image-occlusion:polygon:left=.2:top=.2:points=${loop(k)}}}`).join('<br>')));
        const longest = Math.max(...traced.cards.map(c => coversColumn(c.covers).length));
        ok('150 traced outlines are short enough to reach the learner’s other devices', traced.cards.length === 150 && traced.cards[0].covers.shapes.length === 150 && longest < 200_000, [traced.cards.length, longest]);
    }
    // A label over 100 points is drawn through fewer, never cut off half way.
    const ring = Array.from({ length: 300 }, (_, i) => `${(0.5 + 0.3 * Math.cos(i / 300 * 2 * Math.PI)).toFixed(4)},${(0.5 + 0.3 * Math.sin(i / 300 * 2 * Math.PI)).toFixed(4)}`).join(' ');
    const round = await parseApkg(await handmade(`{{c1::image-occlusion:polygon:left=.2:top=.2:points=${ring}}}`));
    ok('a polygon of 300 points keeps its whole outline', at(round).points.length <= 100 && Math.abs(at(round).at[2] - 0.8) < 0.002 && Math.abs(at(round).at[1] - 0.2) < 0.002, at(round).at);
    const words = await parseApkg(await handmade(`{{c1::image-occlusion:rect:${R}}}`, { fields: f => { f[2] = 'See <img src="tm_circuit.png">[sound:a.mp3]'; f[3] = '<script>alert(1)</script>Read <a href="https://example.org/x">this</a>'; return f; } }));
    ok('markup in the words is cleaned like any other card’s', words.cards[0].front === 'See' && words.cards[0].extra === 'Read [this](https://example.org/x)', words.cards[0]);
    const marked = await parseApkg(await handmade(`{{c1::image-occlusion:rect:${R}}}`, { fields: f => { f[2] = 'The <b>left</b> <a href="https://example.org/x">heart</a>'; f[3] = 'See the <b>valve</b>'; return f; } }));
    same('a heading is plain text, a note keeps its emphasis', [marked.cards[0].front, marked.cards[0].extra], ['The left heart', 'See the **valve**']);
    ok('another picture or clip beside the words is said to be left out', words.warnings.some(w => /2 other pictures or clips/.test(w)), words.warnings);

    // A photo stored on its side: the browser stands it up, so covers are placed on the upright one.
    const upright = createCanvas(300, 600); upright.getContext('2d').fillRect(0, 0, 10, 10);
    const jpg = createCanvas(600, 300).toBuffer('image/jpeg');
    const exif = Buffer.from('ffe1002245786966000049492a00080000000100120103000100000006000000000000000000', 'hex');
    exif.writeUInt16BE(exif.length - 2, 2);
    const side = Buffer.concat([jpg.subarray(0, 2), exif, jpg.subarray(2)]);
    const photo = await parseApkg(await handmade('{{c1::image-occlusion:rect:left=.5:top=.5:angle=1250:width=.2:height=.1}}', { files: { 'tm_circuit.png': side } }));
    same('a photo on its side has its upright size', [photo.cards[0].covers.w, photo.cards[0].covers.h], [300, 600]);
    const avif = await createCanvas(1000, 500).encode('avif');
    const newer = await parseApkg(await handmade('{{c1::image-occlusion:rect:left=.5:top=.5:angle=1250:width=.2:height=.1}}', { files: { 'tm_circuit.png': avif } }));
    ok('an AVIF picture has a size too, so a turned cover has its place', newer.cards.length === 1 && newer.cards[0].covers.w === 1000 && matches(at(newer), { type: 'rect', x: 500, y: 250, w: 200, h: 50, angle_deg: 45 }, 1000, 500), newer.cards[0]?.covers ?? newer.stats.skipReasons);
    // One of its properties made a quarter turn: the browser swaps the sides.
    const box = (type, ...bytes) => { const b = Buffer.alloc(8 + bytes.length); b.writeUInt32BE(b.length); b.write(type, 4, 'latin1'); b.set(bytes, 8); return b; };
    const u32 = (n) => [n >>> 24, n >> 16 & 255, n >> 8 & 255, n & 255];
    const sized = (w, h) => box('ispe', 0, 0, 0, 0, ...u32(w), ...u32(h));
    const file = (turn) => Buffer.concat([box('ftyp', ...Buffer.from('avif'), 0, 0, 0, 0), box('meta', 0, 0, 0, 0, ...box('pitm', 0, 0, 0, 0, 0, 2), ...box('iprp', ...box('ipco', ...sized(64, 64), ...sized(1000, 500), ...box('irot', turn)), ...box('ipma', 0, 0, 0, 0, ...u32(2), 0, 1, 1, 0x81, 0, 2, 2, 0x82, 0x83)))]);
    same('…the main picture’s, not a tile’s, and a turned one stands up', [0, 1, 2, 3].map(t => Object.values(shownSize(file(t)))), [[1000, 500], [500, 1000], [1000, 500], [500, 1000]]);
    same('…and one cut short has none', shownSize(file(0).subarray(0, 60)), { width: null, height: null });
    const moving = file(0); moving.write('avis', 8, 'latin1');
    same('…one that moves is read the same way', Object.values(shownSize(moving)), [1000, 500]);
    // 40 MB of empty boxes pack into almost nothing.
    const hollow = Buffer.alloc(40 * 1024 * 1024); hollow.write('\0\0\0\x10ftypavif', 0, 'latin1');
    for (let p = 16; p < hollow.length; p += 8) { hollow[p + 3] = 8; hollow[p + 4] = 120; }
    const began = performance.now();
    ok('…and a file of empty boxes holds nothing up', shownSize(hollow).width === null && performance.now() - began < 500, performance.now() - began);

    // Anki makes no card above 500, so such a shape is one that could not come, not a text label.
    const above = await parseApkg(await handmade(`{{c1::image-occlusion:rect:${R}}}<br>{{c501::image-occlusion:rect:left=.5:top=.5:width=.1:height=.1}}`));
    ok('a cover numbered above Anki’s highest is not called a label', above.cards.length === 1 && !above.warnings.some(w => /label/.test(w)), above.warnings);
    same('…but one that could not be read', [readCoverEntries(`{{c501::image-occlusion:rect:${R}}}`), readCoverEntries(`{{c0::image-occlusion:rect:${R}}}`)].map(x => [x.unread, x.labels]), [[1, 0], [0, 0]]);
    const loose = readCoverEntries(`{{c2::image-occlusion:rect:${R}:oi=1}}<br>{{c0::image-occlusion:rect:left=.1:top=.1:width=.1:height=.1:oi=1}}<br>{{c0::image-occlusion:text:left=.1:top=.1:text=x}}`);
    same('a cover of number 0 covers and asks nothing, a text of number 0 is a label', [loose.shapes.map(s => s.numbers), coversOfEntries(loose, 900, 700).list.map(x => x.numbers), loose.labels], [[[2], []], [[2], [3]], 1]);
}

section('fields in another order');
{
    // Anki's Fields dialog moves a field, and the field keeps its tag. In the
    // modern file the tag stands behind an id of 64 random bits.
    const zip = await JSZip.loadAsync(pkg('native'));
    const file = join(scratch, 'reordered.db');
    writeFileSync(file, zlib.zstdDecompressSync(await zip.file('collection.anki21b').async('nodebuffer')));
    openCollection(file).close();            // makes its own sort order one this can write with
    const c = new Database(file);
    const type = c.prepare("SELECT id FROM notetypes WHERE name = 'Image Occlusion'").pluck().get();
    const move = c.prepare('UPDATE fields SET ord = ? WHERE ntid = ? AND ord = ?');
    for (const [to, from] of [[90, 3], [3, 4], [4, 90]]) move.run(to, type, from);
    setFields(c, f => { [f[3], f[4]] = [f[4], f[3]]; return f; }, `WHERE mid = ${type}`);
    c.close();
    zip.file('collection.anki21b', zlib.zstdCompressSync(readFileSync(file)));
    const moved = await parseApkg(await zip.generateAsync({ type: 'nodebuffer' }));
    const said = (p) => p.cards.map(x => [x.media.front[0].name, x.covers.ask, x.front, x.extra]);
    same('the note stays the note, and the private comment stays out', said(moved), said(native));
}

// ---------------------------------------------------------------------------
section('mask files are data, and may be hostile');
{
    const ID = 'a4262121d928458c8d4042dce7a5bfef-ao';
    const svg = (masks, open = '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="700">') => `${open}<g><title>Labels</title></g><g><title>Masks</title>${masks}</g></svg>`;
    const refused = (label, text, why) => { let said = null; try { readMasks(text); } catch (e) { said = e.message; } ok(`${label}: refused`, why.test(said ?? ''), said); };
    // The reason is checked too: a file refused for another one leaves its own limit untested.
    refused('entities', `<!DOCTYPE svg [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]>${svg('<rect id="x" width="&b;"/>')}`, /document type/);
    refused('an external entity', `<!DOCTYPE svg SYSTEM "http://127.0.0.1:1/x.dtd">${svg('')}`, /document type/);
    refused('100,000 elements', svg('<rect x="1"/>'.repeat(100_000)), /too many elements/);
    refused('4,000 groups in each other', svg('<g>'.repeat(4000) + '</g>'.repeat(4000)), /too deep/);
    refused('three megabytes', svg(`<!--${'x'.repeat(3_000_000)}-->`), /too large/);
    // A few letters a curve: small as a file, millions of points as outlines.
    const curves = (n) => svg(`<path id="x" d="M0,0"/>${`<path d="M0,0t${'1 1 '.repeat(4000)}"/>`.repeat(n)}`);
    refused('curves that unfold to millions of points', curves(100), /too many points/);
    ok('…and a drawing with many curves is read', readMasks(curves(2)).masks.length === 2, readMasks(curves(2)).points);
    // A deck of such files, each within its own limit.
    const heavy = Buffer.from(curves(2)), deck = { cards: [], pictures: [] };
    for (let i = 0; i < 60; i++) {
        deck.cards.push({ noteId: i, deck: 'd', picture: i, ask: 1 });
        deck.pictures.push({ noteId: i, batch: `b${i}`, image: { file: 'p.png' }, hide: 'all', comments: 0, otherMedia: 0, masks: [{ noteId: i, number: 1, original: `${i}-O.svg`, question: `${i}-Q.svg` }] });
    }
    let opened = 0;
    await finishCovers({ ...deck, skipped: [], deckCounts: new Map(), files: new Map([['p.png', { mime: 'image/png', width: 900, height: 700 }]]), mode: 'stored', read: async () => { opened++; return heavy; } });
    ok('a deck of files with a million points each way stops being read', opened > 10 && opened < 30, opened);
    // Drawings of 200 long outlines, each asked by 500 numbers: more than one deck may hold, from the first picture on.
    const outline = Array.from({ length: 400 }, (_, i) => [0.5 + 0.3 * Math.cos(i / 63.7), 0.5 + 0.3 * Math.sin(i / 63.7)].map(v => v.toFixed(4)).join()).join(' ');
    const entries = readCoverEntries(Array.from({ length: 200 }, () => `{{c1::image-occlusion:polygon:points=${outline}}}`).join(' '));
    const huge = { cards: [], pictures: [], skipped: [], deckCounts: new Map() };
    for (let i = 0; i < 200; i++) {
        for (let ask = 1; ask <= 500; ask++) huge.cards.push({ noteId: i, deck: 'd', picture: i, ask });
        huge.pictures.push({ noteId: i, image: { file: 'p.png' }, hide: 'all', comments: 0, otherMedia: 0, masks: [], entries });
    }
    let turns = 0, drawing = true;
    const tick = () => { if (drawing) { turns++; setImmediate(tick); } };
    setImmediate(tick);
    const spent = process.cpuUsage();
    await finishCovers({ ...huge, files: new Map([['p.png', { mime: 'image/png', width: 900, height: 700 }]]), mode: 'stored', read: async () => null });
    drawing = false;
    const seconds = process.cpuUsage(spent).user / 1e6;
    ok('a deck of drawings too large to hold leaves the server its turns, and stops being drawn', huge.cards.length <= 500 && huge.cards.length + huge.skipped.length === 100_000 && huge.skipped.some(s => /covers in one deck/.test(s.reason)) && turns >= 5 && turns <= 60, { turns, seconds, left: huge.cards.length, skipped: huge.skipped.length });
    // Outlines on one line cover nothing, so nothing of them is stored; thinning them is the work.
    const flat = readCoverEntries(Array.from({ length: 200 }, (_, n) => `{{c${n + 1}::image-occlusion:polygon:left=0:top=.5:points=${Array.from({ length: 400 }, (_, i) => `${(i / 400).toFixed(3)},.5`).join(' ')}}}`).join(''));
    const idle = { cards: [], pictures: [], skipped: [], deckCounts: new Map() };
    for (let i = 0; i < 50; i++) {
        idle.cards.push({ noteId: i, deck: 'd', picture: i, ask: 1 });
        idle.pictures.push({ noteId: i, image: { file: 'p.png' }, hide: 'all', comments: 0, otherMedia: 0, masks: [], entries: flat });
    }
    await finishCovers({ ...idle, files: new Map([['p.png', { mime: 'image/png', width: 900, height: 700 }]]), mode: 'stored', read: async () => null });
    const tooMuch = idle.skipped.filter(s => /deck/i.test(s.reason)).length;
    ok('long outlines that cover nothing stop being thinned too', idle.skipped.length === 50 && tooMuch >= 40 && tooMuch < 50, { tooMuch, reasons: [...new Set(idle.skipped.map(s => s.reason))] });
    const long = readCoverEntries(`{{c1::image-occlusion:polygon:points=${Array.from({ length: 6000 }, (_, i) => `${(i % 100) / 100},${(i % 97) / 97}`).join(' ')}}}`);
    ok('an outline of thousands of points in a note is thinned as it is read', JSON.stringify(long.shapes).match(/\[[\d.]+,[\d.]+\]/g)?.length === 2000, JSON.stringify(long).slice(0, 200));
    refused('not an SVG', '<html><body>no</body></html>', /not an SVG/);
    for (const [label, text] of [['a tag never closed', `<svg ${'a'.repeat(1_000_000)}`], ['a million quotes', svg(`<rect ${'"'.repeat(1_000_000)}/>`)], ['a million spaces', svg(`<rect${' '.repeat(1_000_000)}`)], ['a path of numbers', svg(`<path id="x" d="m${'1,1 '.repeat(400_000)}"/>`)]]) {
        const t0 = Date.now(); try { readMasks(text); } catch { /* refusing is fine */ }
        // Read in one pass this is under a second anywhere; tried from every letter it takes many minutes.
        ok(`${label}: over in one pass`, Date.now() - t0 < 30_000, `${Date.now() - t0} ms`);
    }
    {
        // Under the size a file may have, and against the same file with digits, so a slow machine is slow at both.
        const took = (/** @type {string} */ c) => {
            const text = svg(`<g transform="${c.repeat(1000)}"/>`.repeat(1900)), t0 = performance.now();
            let refusal = '';
            try { readMasks(text); } catch (err) { refusal = err.message; }
            return { ms: performance.now() - t0, refusal };
        };
        const digits = took('1'), letters = took('a');
        ok('transforms of nothing but letters: read as fast as digits', letters.ms < digits.ms * 5 + 600 && !/too large/.test(letters.refusal), { digits, letters });
    }
    // One long outline drawing asked by 500 numbers is a small file and 500 copies.
    const loop = (k) => Array.from({ length: 100 }, (_, i) => `${(0.5 + 0.3 * Math.cos(i / 100 * 6.283) + k / 100000).toFixed(4)},${(0.5 + 0.3 * Math.sin(i / 100 * 6.283)).toFixed(4)}`).join(' ');
    const everyNumber = Array.from({ length: 500 }, (_, i) => i + 1).join();
    const longDrawing = Array.from({ length: 200 }, (_, k) => `{{c${k ? 1 : everyNumber}::image-occlusion:polygon:left=.2:top=.2:points=${loop(k)}}}`).join('<br>');
    const swollen = await parseApkg(await handmade(longDrawing, { edit: (c) => {
        const card = c.prepare('SELECT * FROM cards LIMIT 1').get(), cols = Object.keys(card);
        const add = c.prepare(`INSERT INTO cards (${cols}) VALUES (${cols.map(() => '?')})`);
        for (let i = 10; i < 500; i++) add.run(cols.map(k => (k === 'id' ? card.id + i : k === 'ord' ? i : card[k])));
    } }));
    const held = swollen.cards.reduce((n, x) => n + JSON.stringify(x.covers).length, 0);
    ok('a small file cannot unfold into hundreds of megabytes of drawings', held < 70 * 1024 * 1024 && swollen.cards.every(x => coversColumn(x.covers).length < 200_000), [held, swollen.cards.length, swollen.stats.skipReasons]);

    const plain = await parseApkg(await variant('enhanced', { files: { [`${ID}-O.svg`]: svg(`<image id="${ID}-2" href="http://127.0.0.1:1/a.png" width="9" height="9"/><script>x</script><use href="http://127.0.0.1:1/#a"/><rect id="${ID}-1" x="100" y="100" width="90" height="70"/>`), ...Object.fromEntries([2, 3, 4, 5].map(n => [`${ID}-${n}-Q.svg`, null])) } }));
    ok('links, scripts and pictures in it are no masks', plain.cards.filter(c => c.media.front[0].name === 'tm_water_cycle.png').length === 1, plain.stats.skipReasons);
    ok('and none of its text is on a card', !JSON.stringify(plain.cards).includes('127.0.0.1'));

    const read = async (shape, open) => {
        const p = await parseApkg(await variant('enhanced', { files: { [`${ID}-O.svg`]: svg(shape.replace('ID', `id="${ID}-1"`), open) } }));
        return p.cards.find(c => c.covers.ask === 1 && c.media.front[0].name === 'tm_water_cycle.png')?.covers.shapes.find(s => s.n === 1);
    };
    const spun = await read('<rect ID x="300" y="200" width="200" height="100" transform="rotate(30 400 250)"/>');
    ok('a mask turned by the drawing program', spun?.angle === 30 && near(drawn(spun, 900, 700), corners(300, 200, 200, 100).map(p => turn(p, [400, 250], 30)), 0.6), spun);
    const nudged = await read('<g ID transform="translate(50, 20) scale(2)"><rect x="100" y="100" width="100" height="50"/></g>');
    ok('a mask moved and scaled', nudged && near(drawn(nudged, 900, 700), corners(250, 220, 200, 100), 0.2), nudged);
    const viewed = await read('<rect ID x="45" y="35" width="90" height="70"/>', '<svg width="100%" height="100%" viewBox="0 0 450 350">');
    same('a file that names its own space', viewed?.at, [0.1, 0.1, 0.3, 0.3]);
    const curve = await read('<path ID d="M100 100 C 100 200, 300 200, 300 100 Z"/>');
    // The curve's lowest point is at t = 1/2: y = 100/8 + 3*200/8 + 3*200/8 + 100/8 = 175.
    ok('a curved outline is followed', curve?.kind === 'polygon' && Math.abs(curve.at[3] * 700 - 175) < 1.5, curve?.at);
    const abs = await read('<path ID d="M100,100H300V200H100Z"/>');
    ok('straight lines given whole', abs && near(drawn(abs, 900, 700), corners(100, 100, 200, 100), 0.2), abs);
}

// ---------------------------------------------------------------------------
section('the preview, and the picture refused');
{
    const p = buildPreview(await parseApkg(pkg('native')));
    ok('a sample carries its covers', p.samples.some(s => s.covers?.shapes.length && s.media.front[0].hash));
    // One covered card among many others is shown.
    const mixed = await parseApkg(await variant('handmade', { edit: c => {
        const models = JSON.parse(c.prepare('SELECT models FROM col').get().models);
        const m = structuredClone(Object.values(models)[0]);
        Object.assign(m, { id: 77, name: 'Basic', type: 0, originalStockKind: 1, flds: m.flds.slice(0, 2).map((f, i) => ({ name: ['Front', 'Back'][i], ord: i })), tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr>{{Back}}' }] });
        models[77] = m;
        c.prepare('UPDATE col SET models = ?').run(JSON.stringify(models));
        const did = c.prepare('SELECT did FROM cards LIMIT 1').get().did;
        const covered = c.prepare('SELECT id, flds FROM notes LIMIT 1').get();
        c.prepare('UPDATE notes SET flds = ? WHERE id = ?').run(covered.flds.split('\x1f').map((f, i) => (i === 3 ? '<a href="https://example.org/picture">more</a>' : f)).join('\x1f'), covered.id);
        for (let i = 0; i < 40; i++) {
            c.prepare("INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data) VALUES (?, ?, 77, 0, 0, '', ?, '', 0, 0, '')").run(i + 1, `b${i}`, `word ${i}\x1fanswer ${i}${i ? '' : ' <a href="https://example.org/word">more</a>'}`);
            c.prepare("INSERT INTO cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data) VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, 0, 0, 0, 0, 0, 0, 0, 0, '')").run(i + 1, i + 1, did, i);
        }
    } }));
    const view = buildPreview(mixed);
    ok('three covered cards among forty others: one of them is a sample', view.samples.length === 3 && view.samples.some(s => s.covers) && view.samples.some(s => !s.covers), view.samples.map(s => !!s.covers));
    same('the counts say how many ask about a picture', [view.stats.cards, view.stats.coverCards], [43, 3]);
    const bare = commitImport(mixed, { projectName: 'No media', includeMedia: false });
    same('…and what each deck holds with the pictures and without', [view.stats.decks, view.stats.withoutPictures.decks].map(d => d.reduce((n, x) => n + x.count, 0)), [43, bare.imported]);
    same('…which is nothing new for a deck without such cards', buildPreview(await parseApkg(pkg('native'), { importMedia: false })).stats.withoutPictures, undefined);
    same('without the pictures the covered cards stay out, and are counted', [bare.imported, bare.skipped], [40, 1]);
    ok('with the reason', Object.keys(bare.skipReasons).some(r => /picture/.test(r)), bare.skipReasons);
    ok('and none is in the library without its picture', cardsOf(bare.projectId).every(c => !c.covers && !c.cover_set));
    ok('the course’s own text counts what came', /^40 cards/.test(db.prepare('SELECT description FROM projects WHERE id = ?').pluck().get(bare.projectId)));
    {
        // The importer's own screen: it promises what its button imports.
        const require = createRequire(import.meta.url), { JSDOM } = require('jsdom');
        const { window } = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' });
        for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage', 'MutationObserver', 'DOMParser', 'NodeFilter', 'SVGElement']) {
            Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true, writable: true });
        }
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        globalThis.ResizeObserver = window.ResizeObserver = class { observe() { } unobserve() { } disconnect() { } };
        window.matchMedia = () => ({ matches: false, addEventListener() { }, removeEventListener() { } });
        const outfile = join(scratch, 'importer.cjs');
        await require('esbuild').build({
            stdin: {
                contents: `import * as React from 'react'; import '../src/i18n'; import { createRoot } from 'react-dom/client'; import AnkiImportModal from '../src/components/AnkiImportModal';
                    globalThis.__act = React.act;
                    globalThis.__importer = () => { const root = createRoot(document.body.appendChild(document.createElement('div'))); root.render(<AnkiImportModal open onClose={() => { }} />); return () => root.unmount(); };`,
                resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'tsx',
            },
            bundle: true, format: 'cjs', platform: 'browser', jsx: 'automatic', outfile, logLevel: 'silent',
            define: { 'process.env.NODE_ENV': '"development"' },
            loader: { '.css': 'empty', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty' },
            plugins: [{ name: 'stubs', setup(b) {
                b.onResolve({ filter: /\/(store|api)$/ }, x => ({ path: x.path.split('/').pop(), namespace: 'stub' }));
                b.onLoad({ filter: /^store$/, namespace: 'stub' }, () => ({ contents: "const s = { projects: [], addToast() {}, consumeAnkiImportFile: () => ({ name: 'deck.apkg' }), loadProjects: async () => {}, openProject() {}, a11y: {} }; export const useStore = Object.assign(f => f(s), { getState: () => s });" }));
                b.onLoad({ filter: /^api$/, namespace: 'stub' }, () => ({ contents: 'export const api = new Proxy({}, { get: (_, k) => globalThis.__api[k] || (async () => ({})) }); export const newAttemptId = () => "0123456789abcdef";' }));
            } }],
        });
        globalThis.__api = { inspectAnkiDeck: async () => ({ ...view, stagingId: 'x' }) };
        require(outfile);
        const settle = () => globalThis.__act(async () => { await new Promise(r => setTimeout(r, 5)); });
        const close = globalThis.__importer();
        await settle(); await settle();
        const dialog = () => window.document.querySelector('[role="dialog"]');
        const line = (/** @type {RegExp} */ re) => Number([...dialog().querySelectorAll('p')].map(p => re.exec(p.textContent.trim())?.[1]).find(Boolean) ?? 0);
        const said = () => ({
            top: Number(/(\d+) cards/.exec(dialog().textContent)?.[1]),
            decks: [...dialog().querySelectorAll('details li span:last-child')].reduce((n, x) => n + Number.parseInt(x.textContent, 10), 0),
            button: Number(/Import (\d+) cards/.exec(dialog().textContent)?.[1]),
            links: line(/(\d+) links? c[ao]me across/),
            left: line(/^(\d+) notes? will not become/),
        });
        const withThem = said();
        const box = [...dialog().querySelectorAll('input[type="checkbox"]')].find(x => /pictures and audio/.test(x.closest('label')?.textContent ?? ''));
        await globalThis.__act(async () => { box.click(); });
        same('the top line, the deck rows and the button say one number, with the pictures and without', [withThem, said()], [{ top: 43, decks: 43, button: 43, links: 2, left: 0 }, { top: 40, decks: 40, button: 40, links: 1, left: bare.skipped }]);
        await globalThis.__act(async () => { close(); });
    }
    const noMedia = await parseApkg(pkg('handmade'), { importMedia: false });
    ok('a deck read without media makes no covered card', noMedia.cards.length === 0 && noMedia.stats.skipped === 1, noMedia.stats);
    const staged = stageImport(await parseApkg(pkg('handmade')));
    releaseStaged(staged);
}

// ---------------------------------------------------------------------------
section('export, and back');
// Before the first due day of any card here: one due before its collection's first day has no day of its own in Anki.
const day = studyDay({ now: Date.UTC(2020, 0, 1) });
const out = (id, options) => exportProjectApkg({ db, mediaStorage, day }, id, options);
const openExport = async (buffer) => {
    const zip = await JSZip.loadAsync(buffer);
    return { c: new Database(await zip.file('collection.anki2').async('nodebuffer')), media: JSON.parse(await zip.file('media').async('string')) };
};
{
    const { buffer, stats } = await out(nativeProject.projectId);
    writeFileSync(join(scratch, 'out.apkg'), buffer);
    if (process.env.KEEP_EXPORT) writeFileSync(process.env.KEEP_EXPORT, buffer);
    same('one note per picture, one card per number', [stats.notes, stats.cards, stats.skipped], [expected.native.length, native.cards.length, 0]);
    const { c, media } = await openExport(buffer);
    const models = JSON.parse(c.prepare('SELECT models FROM col').get().models);
    const notes = c.prepare('SELECT * FROM notes').all();
    const model = models[notes[0].mid];
    same('the note type Anki opens in its mask editor', [model.type, model.originalStockKind, model.flds.map(f => f.tag), model.tmpls.length], [1, 6, [0, 1, 2, 3, 4, 5], 1]);
    ok('its template asks Anki to draw', /\{\{cloze:Occlusion\}\}/.test(model.tmpls[0].qfmt) && /id="image-occlusion-canvas"/.test(model.tmpls[0].qfmt) && /anki\.imageOcclusion\.setup\(/.test(model.tmpls[0].qfmt));
    ok('the picture is named in double quotes and is in the package', notes.every(n => { const m = /^<img src="([^"]+)">$/.exec(n.flds.split('\x1f')[1]); return m && Object.values(media).includes(m[1]); }));
    ok('a card row for every number, its place one below', notes.every(n => {
        const numbers = new Set([...n.flds.split('\x1f')[0].matchAll(/\{\{c([\d,]+)::/g)].flatMap(m => m[1].split(',').map(Number)).filter(n => n > 0));
        const ords = c.prepare('SELECT ord FROM cards WHERE nid = ?').pluck().all(n.id);
        return ords.length === numbers.size && ords.every(o => numbers.has(o + 1));
    }));
    const again = JSON.parse((await openExport((await out(nativeProject.projectId)).buffer)).c.prepare('SELECT models FROM col').get().models);
    ok('the note type has the same id every time', Object.keys(again).includes(String(notes[0].mid)));
    c.close();

    const forOthers = await openExport((await out(nativeProject.projectId, { progress: false })).buffer);
    const states = (x) => x.prepare('SELECT DISTINCT type, queue, ivl, reps, lapses FROM cards').all();
    same('without the learner’s schedule every card leaves as a new one', states(forOthers.c), [{ type: 0, queue: 0, ivl: 0, reps: 0, lapses: 0 }]);
    same('…with the same notes', forOthers.c.prepare('SELECT flds FROM notes ORDER BY id').pluck().all(), notes.map(n => n.flds));
    forOthers.c.close();

    const back = await parseApkg(buffer);
    same('every card comes back', [back.cards.length, back.stats.skipped], [native.cards.length, 0]);
    const first = cardsOf(nativeProject.projectId);
    let worst = 0;
    const lost = [];
    for (const row of first) {
        const a = parseCovers(row.covers);
        const card = back.cards.find(x => x.cover_set === row.cover_set && x.covers.ask === a.ask);
        if (!card) { lost.push([row.id, 'no card']); continue; }
        if (card.covers.hide !== a.hide || card.front !== row.front || card.back !== row.back || (card.extra || null) !== row.extra || card.covers.shapes.length !== a.shapes.length) lost.push([row.id, card.back, row.back, card.covers.shapes.length, a.shapes.length]);
        for (const s of a.shapes) {
            const p = drawn(s, a.w, a.h);
            const far = Math.min(...card.covers.shapes.filter(t => t.n === s.n && t.kind === s.kind).map(t => Math.max(...drawn(t, a.w, a.h).map((q, i) => Math.hypot(q[0] - p[i][0], q[1] - p[i][1]) / Math.max(a.w, a.h)))));
            worst = Math.max(worst, far);
        }
    }
    same('with its set, words, name and mode', lost, []);
    ok(`the drawing within 0.001 of the picture (furthest corner ${worst.toFixed(5)})`, worst < 0.001);
    const second = cardsOf(commitImport(back, { projectName: 'Back' }).projectId);
    const key = (r) => `${r.cover_set}:${parseCovers(r.covers).ask}`;
    // A learning step leaves as a review card, like every other card's.
    const dueDay = (r) => localDate(Date.parse(r.next_review));
    const sched = (r) => [r.next_review && dueDay(r), r.next_review ? r.last_interval : 0, r.review_count, r.lapses];
    const wrong = first.filter(r => r.last_interval > 0 && r.next_review && JSON.stringify(sched(r)) !== JSON.stringify(sched(second.find(x => key(x) === key(r)))));
    ok(`the same day, interval, reviews and lapses (${first.filter(r => r.next_review).length} studied cards)`, wrong.length === 0 && first.every(r => !r.next_review || localDate(Date.parse(r.next_review)) > localDate(day.startMs)), wrong.map(r => [sched(r), sched(second.find(x => key(x) === key(r)))]));
}
{
    // What the app itself makes: names, a turned box, words that would mean something to Anki.
    const node = db.prepare("INSERT INTO nodes (project_id, title) VALUES ((SELECT id FROM projects WHERE name = 'Back'), 'Own')").run().lastInsertRowid;
    const project = db.prepare("SELECT id FROM projects WHERE name = 'Back'").pluck().get();
    db.prepare('UPDATE flashcards SET deleted_at = ? WHERE node_id IN (SELECT id FROM nodes WHERE project_id = ?)').run(new Date().toISOString(), project);
    const { createCoverSet, keepCoverPicture } = await import(`${B}coverCards.js`);
    const shapes = [
        { n: 1, kind: 'box', at: [0.1, 0.1, 0.3, 0.2], angle: 33.3, name: 'Left {{c9::ventricle}} :: a}}' },
        { n: 2, kind: 'circle', at: [0.5, 0.5, 0.7, 0.6], name: 'Aorta & <valve>' },
        { n: 4, kind: 'polygon', points: [[0.8, 0.1], [0.9, 0.3], [0.7, 0.25]] },
    ];
    const made = createCoverSet({ nodeId: node, keep: () => keepCoverPicture(project, picturePng(1200, 500), { filename: 'my heart.png' }), body: { shapes, hide: 'all', heading: 'The {{c8::heart}}', note: 'Two\nlines' } });
    db.prepare("UPDATE flashcards SET extra = 'Only this one' WHERE id = ?").run(made.cards[1].id);
    db.prepare("UPDATE flashcards SET back = 'Mitral\nvalve' WHERE id = ?").run(made.cards[2].id);
    const { buffer, stats } = await out(project);
    if (process.env.KEEP_OWN) writeFileSync(process.env.KEEP_OWN, buffer);
    same('a picture made here leaves as one note', [stats.notes, stats.cards], [1, 3]);
    const { c } = await openExport(buffer);
    const note = c.prepare('SELECT * FROM notes').get();
    same('its id in Anki is the set’s', note.guid, made.set);
    const numbers = new Set([...note.flds.matchAll(/\{\{c([\d,]+)::/g)].map(m => m[1]));
    same('no word on it makes a card of its own', [...numbers].sort(), ['1', '2', '4']);
    c.close();
    const back = await parseApkg(buffer);
    same('names and words come back', back.cards.map(x => [x.covers.ask, x.front, x.back, x.extra]), [
        [1, 'The {{c8::heart}}', 'Left {{c9::ventricle}} :: a}}', 'Two\nlines'],
        [2, 'The {{c8::heart}}', 'Aorta & <valve>', 'Only this one'],
        // A name of two lines is one line in Anki, and no note.
        [4, 'The {{c8::heart}}', 'Mitral valve', 'Two\nlines'],
    ]);
    ok('a turned box is the same box', Math.abs(back.cards[0].covers.shapes[0].angle - 33.3) < 0.11 && near(drawn(back.cards[0].covers.shapes[0], 1200, 500), drawn(shapes[0], 1200, 500), 1.2), back.cards[0].covers.shapes[0]);
    same('a picture of the learner’s own names nobody', [note.flds.split('\x1f')[5], back.cards[0].media.front[0].credit], ['', undefined]);
    ok('and its names are said nowhere else', !back.warnings.some(w => /comment/i.test(w)), back.warnings);

    // A part added later has a number far above Anki's highest. Three here ask for one place: 1,000,300 % 400 = 300.
    {
        const { updateCoverSet, readCoverSet } = await import(`${B}coverCards.js`);
        const page = readCoverSet(made.cards[0].id);
        const later = ['Septum', 'Apex', 'Vena cava'].map((name, i) => ({ n: page.highest + 1 + i, kind: 'box', at: [(1 + i * 2) / 10, 0.8, (2 + i * 2) / 10, 0.9], name }));
        const grown = updateCoverSet(made.cards[0].id, { ...page, shapes: [...page.shapes, ...later] });
        const given = grown.cards.filter(x => !page.cards.some(o => o.id === x.id));
        ok('a part added later has a number Anki has no card for', given.length === 3 && given.every(x => x.n > 500), given);
        const wanted = new Map([[given[0].n, 1_000_700], [given[1].n, 1_000_300], [given[2].n, 1_001_100]]);
        for (const { id } of grown.cards) {
            const v = parseCovers(db.prepare('SELECT covers FROM flashcards WHERE id = ?').pluck().get(id));
            const as = (n) => wanted.get(n) ?? n;
            db.prepare('UPDATE flashcards SET covers = ? WHERE id = ?').run(JSON.stringify({ ...v, ask: as(v.ask), shapes: v.shapes.map(s => ({ ...s, n: as(s.n) })) }), id);
        }
        const numbered = async () => {
            const file = (await out(project)).buffer;
            const { c } = await openExport(file);
            const ords = c.prepare('SELECT ord FROM cards ORDER BY ord').pluck().all();
            c.close();
            const cards = (await parseApkg(file)).cards;
            return { file, ords, words: Object.fromEntries(cards.map(x => [x.back, x.covers.ask])), cards };
        };
        const full = await numbered();
        if (process.env.KEEP_LATER) writeFileSync(process.env.KEEP_LATER, full.file);
        same('it leaves under one Anki has, two never under the same', full.ords, [0, 1, 3, 400, 401, 402]);
        same('…with its own name and place on it', later.map(s => { const x = full.cards.find(k => k.back === s.name); return [x?.covers.ask, x?.covers.shapes.find(t => t.n === x.covers.ask)?.at]; }), later.map((s, i) => [[402, 401, 403][i], s.at]));
        db.prepare('DELETE FROM flashcards WHERE id = ?').run(given[2].id);
        const less = await numbered();
        ok('…and under the same one on the next export', ['Septum', 'Apex'].every(name => less.words[name] === full.words[name]) && !('Vena cava' in less.words), [full.words, less.words]);
        // The two that are left ask for one place no more: then nothing that goes moves another.
        const row = db.prepare('SELECT covers FROM flashcards WHERE id = ?').pluck();
        for (const id of [...grown.cards.map(x => x.id)].filter(id => id !== given[2].id)) {
            const v = parseCovers(row.get(id)), as = (n) => (n === 1_000_700 ? 1_000_705 : n);
            db.prepare('UPDATE flashcards SET covers = ? WHERE id = ?').run(JSON.stringify({ ...v, ask: as(v.ask), shapes: v.shapes.map(s => ({ ...s, n: as(s.n) })) }), id);
        }
        const apart = await numbered();
        db.prepare('DELETE FROM flashcards WHERE id = ?').run(given[1].id);
        const left = await numbered();
        same('…also when an older part is deleted', [apart.words.Septum, apart.words.Apex, left.words.Septum, left.words.Apex], [406, 401, 406, undefined]);
        // Two that do ask for one place: with the lower one deleted here, its reviews are still on its number there.
        for (const id of [...grown.cards.map(x => x.id)].filter(id => ![given[1].id, given[2].id].includes(id))) {
            const v = parseCovers(row.get(id)), as = (n) => ({ 1_000_705: 1_000_700 })[n] ?? n;
            db.prepare('UPDATE flashcards SET covers = ? WHERE id = ?').run(JSON.stringify({ ...v, ask: as(v.ask), shapes: v.shapes.map(s => ({ ...s, n: as(s.n) })) }), id);
        }
        db.prepare('INSERT INTO flashcards (node_id, front, back, covers, cover_set, media, deleted_at) SELECT node_id, front, ?, ?, cover_set, media, ? FROM flashcards WHERE id = ?')
            .run('Apex', JSON.stringify({ ask: 1_000_300, hide: 'all', w: 1200, h: 500, shapes: [{ n: 1_000_300, kind: 'box', at: [0.3, 0.8, 0.4, 0.9] }] }), '2026-12-01T10:00:00.000Z', given[0].id);
        const alone = await numbered();
        same('…and one that made room keeps its number when the other goes to Recently deleted', [alone.words.Septum, 'Apex' in alone.words], [402, false]);
        db.prepare("DELETE FROM flashcards WHERE back = 'Apex'").run();
        db.prepare(`DELETE FROM flashcards WHERE id IN (${given.map(x => x.id).join()})`).run();
        for (const { id } of made.cards) {
            const v = parseCovers(row.get(id));
            db.prepare('UPDATE flashcards SET covers = ? WHERE id = ?').run(JSON.stringify({ ...v, shapes: v.shapes.filter(s => s.n < 500) }), id);
        }
    }

    // More parts than Anki has numbers (a course file can say so): a second note, and an end.
    {
        const { coverNotes } = await import(`${B}ankiCoverExport.js`);
        const media = JSON.stringify({ front: [{ kind: 'image', hash: 'h', name: 'a.png' }], back: [] });
        const cards = Array.from({ length: 501 }, (_, i) => ({ front: '', back: `p${i + 1}`, extra: '', cover_set: 'set', media, covers: JSON.stringify({ ask: i + 1, hide: 'all', w: 10, h: 10, shapes: [{ n: i + 1, kind: 'box', at: [0.1, 0.1, 0.2, 0.2] }] }) }));
        const notes = [...coverNotes(cards, { html: String, nameFor: () => 'a.png' }).values()];
        same('501 parts of one picture leave as two notes, none under a number twice', notes.map(n => [n.cards.length, new Set(n.cards.map(c => c.n)).size]), [[500, 500], [1, 1]]);
        const gone = new Map([['set', Array.from({ length: 499 }, (_, i) => ({ n: 2_000_000 + i, hash: 'h', node: '' }))]]);
        same('…and 499 deleted ones take no number from those that are left', [...coverNotes(cards.slice(0, 3), { html: String, nameFor: () => 'a.png', gone }).values()][0].cards.map(c => c.n), [1, 2, 3]);

        // One set in several notes: each covers the whole picture, and each keeps its name.
        const { coverMedia, coverState, coversColumn } = await import(`${B}pictureCovers.js`);
        const set = '11111111-1111-4111-8111-111111111111';
        const box = (n) => ({ n, kind: 'box', at: [n / 10, 0.1, n / 10 + 0.05, 0.2] }), shapes = [1, 2, 3].map(box);
        const part = (id, ask, { hash = 'a', node = 'n1', hide = 'all' } = {}) => ({ id, uuid: `u${ask}${node}`, node_id: id, node_uuid: node, front: 'H', back: `p${ask}`, extra: null, cover_set: set, covers: coversColumn({ ask, hide, w: 800, h: 600, shapes }), media: JSON.stringify(coverMedia({ hash: hash.repeat(64), name: 'x.png' })) });
        const split = (list, lost) => [...coverNotes(list, { html: String, nameFor: () => 'x.png', gone: lost ? new Map([[set, lost]]) : undefined }).values()];
        const numbersOn = (note) => [...note.fields[0].matchAll(/\{\{c(\d+)::[^}]*left=\.?([\d.]+)/g)].map(m => Number(m[1])).sort();
        const names = (list, lost) => Object.fromEntries(split(list, lost).map(n => [n.cards.map(c => c.n).join(), n.guid]));
        const wholeOn = (note) => note.cards.every(({ n }) => {
            const list = coversOfEntries(readCoverEntries(note.fields[0]), 800, 600).list, own = drawingFor(list, n);
            return own.length === 3 && own.filter(s => coverState(s, { ask: n, hide: 'all', shapes: own }, false) === 'covered').length === 2;
        });
        const b = { hash: 'b' };
        const [onA, onB] = split([part(1, 1), part(2, 2), part(3, 3, b)]);
        same('a part on another picture is a second note, the other parts still covered on each', [numbersOn(onA), numbersOn(onB), wholeOn(onA), wholeOn(onB)], [[0, 1, 2], [0, 0, 3], true, true]);
        const copied = split([part(1, 1), part(2, 2), part(3, 3), part(4, 2, { node: 'n2' })]);
        same('…so is a number a copied topic has again', [copied.map(numbersOn), copied.every(wholeOn)], [[[1, 2, 3], [0, 0, 2]], true]);
        same('a cover that never had a card leaves too', numbersOn(split([part(1, 1), part(2, 2)])[0]), [0, 1, 2]);
        const before = names([part(10, 1), part(11, 2, b), part(12, 3)]);
        same('the note with the lowest number has the name of the set', [before['1,3'] === set, before['2'] !== set], [true, true]);
        const after = names([part(11, 2, b), part(12, 3)], [{ n: 1, hash: 'a'.repeat(64), node: 'n1' }]);
        same('…also after that part is deleted', [after['3'], after['2']], [set, before['2']]);
        same('…and on a device that holds the cards in another order', names([part(5, 2, b), part(6, 1), part(7, 3)]), before);
        // A copied topic's cards have the same numbers: no deletion, picture or way of hiding hands one note's name to the other.
        const both = [part(1, 1), part(2, 2), part(3, 1, { node: 'n2' }), part(4, 2, { node: 'n2' })];
        const byTopic = (list, lost) => split(list, lost).map(n => [n.cards[0].card.node_uuid, n.guid]);
        const [[, first], [, second]] = byTopic(both), lost = (n, node = 'n1') => ({ n, hash: 'a'.repeat(64), node });
        same('a copied topic has a note with a name of its own', [first === set, second === set], [true, false]);
        same('…also when the first topic\'s cards are deleted', byTopic(both.slice(2), [lost(1), lost(2)]), [['n2', second]]);
        same('…when the picture is another one', byTopic([part(1, 1, b), part(2, 2, b), part(3, 1, { ...b, node: 'n2' })]), [['n1', set], ['n2', second]]);
        same('…when it is replaced after the lowest part is deleted', byTopic([part(2, 2, b), part(4, 2, { ...b, node: 'n2' })], [lost(1), lost(1, 'n2')]), [['n1', set], ['n2', second]]);
        same('…and when it hides one part instead of all', byTopic([part(1, 1, { hide: 'one' }), part(3, 1, { hide: 'one', node: 'n2' })]), [['n1', set], ['n2', second]]);
        // A course update that has the topic, or one card of it, made anew elsewhere takes the old cards back: no copy.
        const taken = (n, node) => ({ ...lost(n, node), withdrawn: true });
        same('a topic the course made anew keeps its note, whichever of the two ids is lower', ['n0', 'n2'].map(old => byTopic([part(1, 1), part(2, 2)], [taken(1, old), taken(2, old)])), [[['n1', set]], [['n1', set]]]);
        same('…and a card it made anew in another topic stays on it', names([part(1, 1), part(3, 3), part(4, 2, { node: 'n2' })], [taken(2)]), { '1,2,3': set });
        same('…while a real copy keeps its own name beside it', byTopic(both.slice(2), [lost(1), lost(2), taken(1, 'n0')]), [['n2', second]]);
        const two = [part(1, 1), part(2, 2), part(3, 2, { node: 'n2' })];
        same('…two topics too', names(two.map((c, i) => ({ ...c, id: 9 - i, node_id: 9 - i })).reverse()), names(two));
    }

    // One card with a heading of its own is still a card of this picture: as a note
    // of its own, neither note would cover the parts the other one asks.
    {
        const heading = db.prepare('UPDATE flashcards SET front = ? WHERE id = ?');
        const was = db.prepare('SELECT front FROM flashcards WHERE id = ?').pluck().get(made.cards[0].id);
        heading.run('The valves', made.cards[0].id);
        const { buffer: file, stats: counts } = await out(project);
        same('a card with another heading stays on the picture’s note', [counts.notes, counts.cards], [1, 3]);
        const cards = (await parseApkg(file)).cards;
        ok('…every card with every cover', cards.every(x => x.covers.shapes.length === 3), cards.map(x => x.covers.shapes.length));
        same('…the common heading on the note, the other beside its own card', cards.map(x => [x.front, x.extra]), [['The {{c8::heart}}', 'The valves\nTwo\nlines'], ['The {{c8::heart}}', 'Only this one'], ['The {{c8::heart}}', 'Two\nlines']]);
        // The note they all share is Anki's for the whole picture; with the heading beside its card, both come back.
        const extras = db.prepare('SELECT id, extra FROM flashcards WHERE cover_set = ?').all(made.set), say = db.prepare('UPDATE flashcards SET extra = ? WHERE id = ?');
        for (const x of extras) say.run('Source: p. 12', x.id);
        same('…and a note all of them have is lost on none', (await parseApkg((await out(project)).buffer)).cards.map(x => x.extra), ['The valves\nSource: p. 12', 'Source: p. 12', 'Source: p. 12']);
        for (const x of extras) say.run(x.extra, x.id);
        heading.run(was, made.cards[0].id);
    }

    // A picture found on the web leaves with its credit, and comes back with it.
    const credit = { author: 'Ann "A" {{c7::Lee}} & Sons', licence: 'CC BY-SA 4.0', licenceUrl: 'https://creativecommons.org/licenses/by-sa/4.0', sourceUrl: 'https://commons.wikimedia.org/w/index.php?title=File:My_heart.png&oldid=7' };
    const media = db.prepare('SELECT media FROM flashcards WHERE id = ?').pluck().get(made.cards[0].id);
    const credited = (value) => db.prepare('UPDATE flashcards SET media = ? WHERE cover_set = ? AND deleted_at IS NULL').run(JSON.stringify({ front: [{ ...JSON.parse(media).front[0], ...value }], back: [] }), made.set);
    credited({ credit });
    const named = await out(project);
    if (process.env.KEEP_CREDIT) writeFileSync(process.env.KEEP_CREDIT, named.buffer);
    const { c: n } = await openExport(named.buffer);
    const told = n.prepare('SELECT flds FROM notes').pluck().get();
    const asked = Object.values(JSON.parse(n.prepare('SELECT models FROM col').pluck().get())).find(m => m.originalStockKind === 6).tmpls[0];
    n.close();
    ok('the credit names the author, the licence and the page', /Ann "A" &#123;/.test(told.split('\x1f')[5]) && told.includes('>CC BY-SA 4.0</a>') && told.includes('href="https://commons.wikimedia.org/w/index.php?title=File:My_heart.png&amp;oldid=7"'), told.split('\x1f')[5]);
    ok('shown with the answer, never with the question', asked.afmt.includes('{{Picture credit}}') && !asked.qfmt.includes('Picture credit'));
    ok('and no word of it makes a card', !/\{\{c7::/.test(told));
    const known = await parseApkg(named.buffer);
    same('every card comes back with it, and its note without it', known.cards.map(x => [x.media.front[0].credit, x.extra]), ['Two\nlines', 'Only this one', 'Two\nlines'].map(e => [credit, e]));
    // Somebody else's file may say anything there.
    const zip = await JSZip.loadAsync(named.buffer);
    const bad = new Database(await zip.file('collection.anki2').async('nodebuffer'));
    setFields(bad, f => { f[5] = '<a class="source" href="javascript:alert(1)">x</a><span class="author"></span>'; return f; });
    zip.file('collection.anki2', bad.serialize());
    bad.close();
    same('a link that is no web page is no credit', (await parseApkg(await zip.generateAsync({ type: 'nodebuffer' }))).cards.map(x => x.media.front[0].credit), [undefined, undefined, undefined]);

    // A card deleted on its own: Anki would make it anew from its cover.
    db.prepare('UPDATE flashcards SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), made.cards[0].id);
    const less = await openExport((await out(project)).buffer);
    ok('a deleted card’s cover does not leave without a card', !/\{\{c1::/.test(less.c.prepare('SELECT flds FROM notes').get().flds) && less.c.prepare('SELECT COUNT(*) FROM cards').pluck().get() === 2);
    less.c.close();

    // A copied topic holds the same numbers of the same picture again. One note
    // can say each number once, so the copy is a note of its own.
    const copy = db.prepare("INSERT INTO nodes (project_id, title) VALUES (?, 'Own, copied')").run(project).lastInsertRowid;
    db.prepare('INSERT INTO flashcards (node_id, front, back, extra, media, covers, cover_set) SELECT ?, front, back, extra, media, covers, cover_set FROM flashcards WHERE node_id = ? AND deleted_at IS NULL').run(copy, node);
    const twice = await out(project);
    same('a copied topic leaves as a second note', [twice.stats.notes, twice.stats.cards, twice.stats.skipped], [2, 4, 0]);
    const { c: t } = await openExport(twice.buffer);
    same('with an id of its own', t.prepare('SELECT COUNT(DISTINCT guid) FROM notes').pluck().get(), 2);
    same('two topics are two decks, not three with the course around them', twice.stats.decks, 2);
    same('and no card row twice', t.prepare('SELECT COUNT(*) FROM (SELECT DISTINCT nid, ord FROM cards)').pluck().get(), 4);
    t.close();
    same('all of them come back', (await parseApkg(twice.buffer)).cards.map(x => x.covers.ask).sort(), [2, 2, 4, 4]);
    // A part the first topic has no more is not filled in from the copy.
    db.prepare('UPDATE flashcards SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), made.cards[1].id);
    const { c: apart } = await openExport((await out(project)).buffer);
    same('…and each note holds the cards of one topic', apart.prepare('SELECT COUNT(*) AS cards, COUNT(DISTINCT did) AS decks FROM cards GROUP BY nid ORDER BY cards').all(), [{ cards: 1, decks: 1 }, { cards: 2, decks: 1 }]);
    apart.close();
    // A course update takes the first topic back: its cards are no copy, not even those the learner had deleted before.
    const { softDelete } = await import(`${B}softDelete.js`);
    db.prepare("UPDATE nodes SET uuid = '00000000-0000-4000-8000-000000000001' WHERE id = ?").run(node);
    softDelete('nodes', node, { by: 'app' });
    const { c: anew } = await openExport((await out(project)).buffer);
    same('…and one made anew by the course has the name of the set', anew.prepare('SELECT guid FROM notes').pluck().all(), [made.set]);
    anew.close();
}

// ---------------------------------------------------------------------------
section('a deck that arrives studied');
{
    const { arrivedFinished, projectCompletion } = await import(`${B}completion.js`);
    const done = await parseApkg(await variant('handmade', { edit: c => c.exec('UPDATE cards SET type = 2, queue = 2, ivl = 10, factor = 2500, reps = 3, due = 1') }));
    const state = (id) => { const x = projectCompletion(id); return [x.complete, x.celebrated]; };
    const arrive = (parsed, options) => { const { projectId: id } = commitImport(parsed, options); arrivedFinished(id); return id; };
    const projectId = arrive(done, { projectName: 'Studied' });
    same('is finished, and its finished screen does not come up for the import', state(projectId), [true, true]);
    same('one that comes as new is not finished', state(arrive(done, { projectName: 'New here', keepSchedule: false })), [false, false]);
    db.prepare('INSERT INTO flashcards (node_id, front, back) SELECT node_id, ?, ? FROM flashcards WHERE id = ?').run('One more', 'x', cardsOf(projectId)[0].id);
    const open = state(projectId);
    db.prepare("UPDATE flashcards SET review_count = 1, last_reviewed = '2026-12-01T10:00:00.000Z' WHERE front = 'One more'").run();
    same('a card added here and learned here finishes it for real', [open, state(projectId)], [[false, false], [true, false]]);
}

// ---------------------------------------------------------------------------
section('the refresh tool');
{
    const { projectId } = commitImport(await parseApkg(pkg('handmade')), { projectName: 'Refresh' });
    const before = cardsOf(projectId);
    db.prepare("UPDATE flashcards SET review_count = 7, last_interval = 12, next_review = '2027-01-01T00:00:00.000Z', back = 'My name' WHERE id = ?").run(before[1].id);
    const drawing = parseCovers(before[1].covers), namedShape = drawing.shapes.find(s => s.n === 2);
    namedShape.name = 'My name';
    db.prepare('UPDATE flashcards SET covers = ? WHERE id = ?').run(coversColumn(drawing), before[1].id);
    const deck = join(scratch, 'moved.apkg');
    writeFileSync(deck, await variant('handmade', { edit: c => setFields(c, f => { f[0] = f[0].replace('left=.69', 'left=.6'); f[2] = 'New header'; return f; }) }));
    const run = (...a) => spawnSync(process.execPath, [fileURLToPath(new URL('./anki-refresh-text.mjs', import.meta.url)), '--project', String(projectId), '--deck', deck, ...a], { env: process.env, encoding: 'utf8' });
    const dry = run();
    ok('says what it would change, and changes nothing', /changed: 3/.test(dry.stdout) && JSON.stringify(cardsOf(projectId)[0]) === JSON.stringify(before[0]), dry.stdout + dry.stderr);
    const wrote = run('--write');
    const after = cardsOf(projectId);
    ok('the drawing moved on every card of the picture', after.length === 3 && after.every(r => parseCovers(r.covers).shapes.find(s => s.n === 2).at[0] === 0.6), wrote.stdout + wrote.stderr);
    ok('the heading too', after.every(r => r.front === 'New header'));
    same('the reviews, the date and the learner’s name for the part stay', [after[1].review_count, after[1].last_interval, after[1].next_review, after[1].back], [7, 12, '2027-01-01T00:00:00.000Z', 'My name']);
    same('its name is on the drawing too', parseCovers(after[1].covers).shapes.find(s => s.n === 2).name, 'My name');

    // A part added here since is in no deck; it stays, unless the deck has one in its place by now.
    const page = readCoverSet(after[0].id);
    updateCoverSet(after[0].id, { ...page, shapes: [...page.shapes, { n: page.highest + 1, kind: 'box', at: [0.8, 0.8, 0.9, 0.9], name: 'Added' }, { n: page.highest + 2, kind: 'box', at: [0.1, 0.8, 0.2, 0.9], name: 'Twin' }] });
    writeFileSync(deck, await variant('handmade', { edit: c => setFields(c, f => { f[0] = `${f[0].replace('left=.69', 'left=.61')}<br>{{c1::image-occlusion:rect:left=.1:top=.8:width=.1:height=.1}}`; f[2] = 'New header'; return f; }) }));
    const added = run('--write');
    const all = cardsOf(projectId), grown = all.map(r => parseCovers(r.covers).shapes);
    ok('the card of a part added here is on the new drawing too', all.length === 5 && all.every(r => parseCovers(r.covers).shapes.some(s => s.n === parseCovers(r.covers).ask)), grown);
    ok('a part added here stays on the refreshed drawing', grown.every(s => s.find(x => x.n === 2).at[0] === 0.61 && s.some(x => x.name === 'Added')), added.stdout + added.stderr);
    ok('…once where the deck has the same one now', grown.every(s => s.filter(x => x.at[0] === 0.1 && x.at[1] === 0.8).length === 1), grown[0]);
    // Out to Anki, moved there and read back: the same part, where Anki has it now, not a second one beside it.
    const place = (r, name) => parseCovers(r.covers).shapes.filter(s => s.name === name).map(s => s.at);
    writeFileSync(deck, await variant((await out(projectId)).buffer, { edit: c => setFields(c, f => { f[0] = f[0].replaceAll('left=0.8:top=0.8', 'left=0.7:top=0.8'); return f; }) }));
    const home = run('--write');
    ok('a part added here and moved in Anki moves here, once, on every card', cardsOf(projectId).every(r => { const at = place(r, 'Added'); return at.length === 1 && at[0][0] === 0.7; }), [home.stdout + home.stderr, cardsOf(projectId).map(r => place(r, 'Added'))]);
    // A cover whose card was deleted goes out without a number: back at its place, it is the same cover.
    db.prepare(`DELETE FROM flashcards WHERE id = ?`).run(cardsOf(projectId)[1].id);
    writeFileSync(deck, (await out(projectId)).buffer);
    run('--write');
    const still = run();
    ok('a cover without a card is not taken for a moved one', /changed: 0/.test(still.stdout) && cardsOf(projectId).every(r => new Set(parseCovers(r.covers).shapes.map(s => s.n)).has(2)), still.stdout + still.stderr);
    db.prepare(`DELETE FROM flashcards WHERE id IN (${cardsOf(projectId).slice(3).map(r => r.id).join()})`).run();
    after.splice(0, 3, ...cardsOf(projectId));

    // The deck's picture was replaced by one of other proportions: its covers would stand elsewhere on ours.
    writeFileSync(deck, await variant('handmade', { edit: c => setFields(c, f => { f[2] = 'Third header'; return f; }), files: { 'tm_circuit.png': picturePng(500, 500) } }));
    const other = run('--write');
    ok('another picture under the same name: the cards are left alone, and it says so', /other picture \(skipped\): 3/.test(other.stdout) && JSON.stringify(cardsOf(projectId)) === JSON.stringify(after), other.stdout + other.stderr);
}

db.close();
try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* temp dir */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
