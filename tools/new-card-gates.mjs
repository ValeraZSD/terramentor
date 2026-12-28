#!/usr/bin/env node
/**
 * tools/new-card-gates.mjs: a card the learner writes is kept, once, with its files. The server over HTTP, then the dialog in the app page.
 */
import { mkdtempSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, finish, json, page } from './lib/answerPage.mjs';
export const SOURCES = ['server/newCard.js', 'src/utils/newCard.ts', 'src/utils/unsavedFiles.ts', 'src/components/flashcards/NewCard.tsx'];
const scratch = mkdtempSync(join(tmpdir(), 'new-card-gates-'));
Object.assign(process.env, { DB_PATH: join(scratch, 'test.db'), VAULT_ROOT: join(scratch, 'vault'), DATA_DIR: scratch });

{
    const { default: db } = await import('../server/database.js');
    const { createApp } = await import('../server/app.js');
    const app = createServer(createApp());
    await new Promise(r => app.listen(0, '127.0.0.1', r));
    const add = (sql, ...v) => Number(db.prepare(sql).run(...v).lastInsertRowid);
    const course = add('INSERT INTO projects (name) VALUES (?)', 'Canberra');
    const section = add('INSERT INTO nodes (project_id, title) VALUES (?, ?)', course, 'Section');
    const topic = add('INSERT INTO nodes (project_id, parent_id, title) VALUES (?, ?, ?)', course, section, 'Topic');
    const base = `http://127.0.0.1:${app.address().port}/api`;
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(40)]);
    const send = async (card, files = {}, node = topic) => {
        const form = new FormData();
        form.append('data', JSON.stringify(card));
        for (const [field, [bytes, name]] of Object.entries(files)) form.append(field, new Blob([bytes]), name);
        const res = await fetch(`${base}/nodes/${node}/flashcards`, { method: 'POST', body: form });
        return { status: res.status, ...await res.json() };
    };
    const cards = () => db.prepare('SELECT * FROM live_flashcards ORDER BY id').all();
    const stored = () => readdirSync(scratch, { recursive: true }).filter(f => /[a-f0-9]{64}/.test(f)).length;
    const words = await send({ front: ' Where? ', back: 'There' });
    check('a card of words is saved as the learner\'s own and new', words.card?.front === 'Where?' && words.card.generated_by == null && words.card.next_review == null, JSON.stringify(words));
    const again = await send({ front: 'Where?', back: 'There' });
    check('...sent twice after a lost answer, it is one card', again.existed === true && again.card.id === words.card.id && cards().length === 1);
    const other = await send({ front: 'where? ', back: 'Here' });
    check('...the same question with another answer is asked about first', other.status === 409 && other.same?.id === words.card.id && cards().length === 1, JSON.stringify(other));
    check('...and added when the learner says so', (await send({ front: 'where?', back: 'Here', again: true })).card?.back === 'Here' && cards().length === 2);
    const sendFull = () => send({ front: '', back: 'Fiets' }, { front_image: [PNG, 'fiets.png'], back_audio: [MP3, 'fiets.mp3'] });
    const full = await sendFull();
    const media = JSON.parse(full.card?.media ?? '{}');
    check('a picture can be the whole question, and nothing reads its name out', media.front?.[0]?.kind === 'image' && media.front[0].prompt === true, full.card?.media ?? JSON.stringify(full));
    check('...it stays beside the answer, and the card sent twice is still one', media.back?.some(m => m.hash === media.front[0].hash && !m.prompt) && (await sendFull()).existed === true, full.card?.media);
    // The cards of a covered picture have an empty question too, over the same picture: they are not this card.
    const covers = add('INSERT INTO flashcards (node_id, front, back, media, cover_set) VALUES (?, ?, ?, ?, ?)', topic, '', 'Wiel', full.card.media, 'one-picture');
    db.prepare('UPDATE flashcards SET front = ? WHERE id = ?').run('A bike', full.card.id);
    const beside = await sendFull();
    check('...and a covered picture of the topic is not taken for it', beside.existed === false && !beside.same, JSON.stringify(beside));
    db.prepare('DELETE FROM flashcards WHERE id IN (?, ?)').run(covers, beside.card?.id ?? 0);
    db.prepare('UPDATE flashcards SET front = ? WHERE id = ?').run('', full.card.id);
    const { studyQueue } = await import('../server/decks.js');
    check('...and it is not in a review that shows only words', studyQueue(course, { photoCards: false }).fresh.length === 2 && studyQueue(course).fresh.length === 3);
    const served = await Promise.all([media.front[0].hash, media.back[0].hash].map(h => fetch(`${base}/media/${h}`)));
    check('...both files are served', served.map(r => r.headers.get('content-type')).join() === 'image/png,audio/mpeg', served.map(r => r.status).join());
    const before = [cards().length, stored()].join();
    const refused = [
        await send({ front: 'Only a question', back: ' ' }), await send({ front: 'x', back: 'y' }, {}, section), await send({ front: 'x', back: 'y' }, {}, 999),
        await send({ front: 'x', back: 'y' }, { front_image: [Buffer.from('<svg onload="alert(1)"></svg>'), 'x.png'] }),
        await send({ front: 'x', back: 'y' }, { back_audio: [PNG, 'x.mp3'] }),
    ];
    check('an empty side, a section, no topic and a file that is not what it says are refused, and leave nothing behind',
        refused.every(r => r.status === 400 && r.error) && [cards().length, stored()].join() === before, JSON.stringify(refused.map(r => [r.status, r.error])));
    db.exec("CREATE TRIGGER full BEFORE INSERT ON flashcards BEGIN SELECT RAISE(ABORT, 'full'); END");
    const failed = await send({ front: 'x', back: 'y' }, { back_audio: [Buffer.concat([MP3, PNG]), 'x.mp3'] });
    check('a card that cannot be written leaves no file behind', failed.status === 500 && [cards().length, stored()].join() === before, failed.status);
    app.close();
}
const ROUTE = '/api/nodes/5/flashcards';
const open = async (options = {}) => {
    const p = page(options);
    const c = p.mount(p.h(p.g.M.StudyTools, { nodeId: 5, topicTitle: 'Words' }));
    await p.wait();
    await p.click(p.buttons(c.host, 'New card')[0]);
    await p.wait();
    const dialog = () => p.w.document.querySelector('[role="dialog"]');
    const field = (i) => dialog().querySelectorAll('textarea')[i];
    const press = async (el, init = {}) => {
        await p.g.act(async () => { el.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })); });
        await p.wait(60);
    };
    return { p, c, dialog, field, press, sent: () => p.sent(ROUTE).map(r => JSON.parse(r.body.get('data'))) };
};
const LISTS = { '/api/ai/quizzes/5': () => json([]), '/api/ai/flashcards/5': () => json([]) };
const saves = () => { let id = 100; return { ...LISTS, [ROUTE]: (init) => json({ card: { ...JSON.parse(init.body.get('data')), id: ++id, node_id: 5, media: null }, existed: false }) }; };
{
    const { p, c, dialog, field, press, sent } = await open({ routes: { ...saves(), '/api/assistant/cards/102': () => json({ removed: true }), '/api/projects/1/nodes': () => json([]) } });
    p.g.useStore.setState({ currentProjectId: 1 });
    for (const [q, a] of [['one', 'een'], ['two', 'twee']]) {
        p.typeInto(field(0), q);
        await press(field(0));
        check(`Enter in the question goes to the answer (${q})`, p.w.document.activeElement === field(1));
        p.typeInto(field(1), a);
        for (const not of [{ shiftKey: true }, { isComposing: true }]) await press(field(1), not);
        await press(field(1));
    }
    check('Enter in the answer adds the card and the form is ready for the next, by keyboard alone',
        sent().map(s => `${s.front}=${s.back}`).join() === 'one=een,two=twee' && !field(0).value && !field(1).value && p.w.document.activeElement === field(0), JSON.stringify(sent()));
    check('...and the topic lists both', /one/.test(c.host.textContent) && /twee/.test(c.host.textContent));
    await p.click(p.buttons(p.w.document, 'Undo')[0]);
    check('Undo takes the card back into the form', field(0).value === 'two' && field(1).value === 'twee' && !/twee/.test(c.host.textContent));
    p.typeInto(field(1), ''); p.typeInto(field(0), 'Canberra was founded in 1913.');
    field(0).setSelectionRange(24, 28); await p.click(p.buttons(p.w.document, 'Hide a word')[0]);
    field(0).setSelectionRange(2, 2); await p.click(p.buttons(p.w.document, 'Hide a word')[0]);
    check('hidden words go to the answer in the order of the sentence', field(0).value === '[...] was founded in [...].' && field(1).value === 'Canberra, 1913', `${field(0).value} / ${field(1).value}`);
    await p.click(dialog().querySelector('button'));
    check('closing it has the course count its cards again', p.sent('/api/projects/1/study-dashboard', 'GET').length > 0);
    p.close();
}
{
    const { p, dialog, field, press } = await open({ routes: LISTS });
    p.typeInto(field(0), 'half');
    await press(field(0), { ctrlKey: true });
    check('a side left empty is said and nothing is sent', !!dialog().querySelector('[role="alert"]') && p.sent(ROUTE).length === 0);
    p.typeInto(field(1), 'written');
    p.net.mode = 'gone'; await press(field(1));
    check('a failed send says so and keeps every word', !!dialog().querySelector('[role="alert"]') && field(0).value === 'half' && field(1).value === 'written');
    await p.g.act(async () => { p.w.document.activeElement.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    await p.wait();
    const storage = p.storageCopy();
    p.close();
    const later = await open({ routes: { ...LISTS, [ROUTE]: () => json({ card: { id: 7, node_id: 5, front: 'half', back: 'written', media: null }, existed: true }) }, storage });
    check('...and a reload later it is there again', later.field(0).value === 'half' && later.field(1).value === 'written');
    await later.press(later.field(1));
    check('...until it is added, also when the lost send had arrived', later.sent().length === 1 && !later.field(0).value && !Object.keys(later.p.storageCopy()).some(k => k.includes('newCard')));
    check('...and gets no Undo, which could delete a card this form did not make', !later.p.buttons(later.p.w.document, 'Undo').length);
    later.p.close();
    // Its files cannot be read (this page has no IndexedDB): they stay counted, so nothing takes them for gone.
    const [key, kept] = Object.entries(storage).find(([k]) => k.includes('newCard'));
    const blocked = await open({ routes: LISTS, storage: { ...storage, [key]: JSON.stringify({ ...JSON.parse(kept), files: 1 }) } });
    blocked.p.typeInto(blocked.field(0), 'more'); await blocked.press(blocked.field(1));
    check('files that cannot be read now are kept, and the first Add says so', blocked.sent().length === 0 && JSON.parse(blocked.p.storageCopy()[key]).files === 1 && JSON.parse(blocked.p.storageCopy()[key]).front === 'more');
    blocked.p.close();
}
{
    const taken = (init) => (JSON.parse(init.body.get('data')).again ? saves()[ROUTE](init) : json({ error: 'taken', same: { id: 9, node_id: 5, front: 'Where?', back: 'There', media: null } }, 409));
    const { p, dialog, field, press, sent } = await open({ routes: { ...LISTS, [ROUTE]: taken } });
    p.typeInto(field(0), 'Where?'); p.typeInto(field(1), 'Here');
    await press(field(1));
    check('a question the topic has shows the card that is there, and offers no press that would fail again',
        /There/.test(dialog().querySelector('[role="alert"]')?.textContent) && !p.buttons(p.w.document, 'Add card').length);
    await p.click(p.buttons(p.w.document, 'Add anyway')[0]);
    check('...and it is added on the learner\'s word', sent().at(-1).again === true && !field(0).value);
    p.close();
}
finish();
