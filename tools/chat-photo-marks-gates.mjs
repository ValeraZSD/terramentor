// tools/chat-photo-marks-gates.mjs — a part of a photo marked when the learner asks.
//
// Run:  node tools/chat-photo-marks-gates.mjs
//
// "Where is the wing bar?" in the assistant is answered on the photo itself:
// the chat model calls `mark_photo` (server/chatPhotos.js), a model that sees
// places a box, an oval or an arrow the way lesson marks are placed
// (server/photoMarks.js), a second look checks them, and the answer shows the
// photo with the parts that passed. Against the real routes on a scratch
// library and a stub model on loopback (nothing billed, nothing leaves the
// machine), this asserts that:
//
//   1. a part of the open topic's photo is marked when asked, a large and
//      obvious one included, and the topic's own saved marks stay as they are;
//   2. so are a photo the learner sent and one an earlier answer showed;
//   3. an ordinary question makes no look and shows no mark;
//   4. a part that is not on the photo, a mark the second look turns down, a
//      failed look and a model that cannot see show no mark, and the chat
//      model is told which it was, to say so;
//   5. a model that only might see has to read a number off the picture first;
//   6. the shapes: a small part gets an arrow, crossing outlines become arrows;
//   7. the screen draws the marks with the lesson's drawing and names them;
//   8. SECURITY.md says which model the photo goes to.

import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'chat-photo-marks-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 600)}` : ''}`); }
};
const section = (s) => console.log(`\n=== ${s} ===`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- the stub model ------------------------------------------------------------
// `stub-vision` publishes image input, `stub-text` text only, `stub-quiet`
// publishes nothing. A chat round calls `script.call` once, then answers.
const requests = [];
const CODE = '4827';
const script = { call: null, answer: 'A stub answer.', place: () => ({ marks: [] }), check: null, code: CODE, lookStatus: 0 };
const promptOf = (b) => (b?.messages || []).flatMap(m => (Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }])).filter(p => p.type === 'text').map(p => p.text).join('\n');
const pictureOf = (b) => (b?.messages || []).flatMap(m => (Array.isArray(m.content) ? m.content : [])).find(p => p.type === 'image_url')?.image_url?.url || '';
const kindOf = (body) => {
    const text = promptOf(body);
    return /where the PARTS are/.test(text) ? 'place' : /You check marks drawn on a photo/.test(text) ? 'check' : 'chat';
};
const looks = () => requests.filter(b => kindOf(b) !== 'chat');
const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
        const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
        if (req.url.endsWith('/models')) return json(200, { data: [{ id: 'stub-vision' }, { id: 'stub-text' }, { id: 'stub-quiet' }] });
        const endpoints = req.url.match(/\/models\/([^/]+)\/endpoints$/);
        if (endpoints) {
            if (endpoints[1] === 'stub-quiet') return json(404, { error: { message: 'no such page' } });
            return json(200, { data: { architecture: { input_modalities: endpoints[1] === 'stub-vision' ? ['text', 'image'] : ['text'] } } });
        }
        const body = JSON.parse(raw || '{}');
        requests.push(body);
        const kind = kindOf(body);
        if (kind !== 'chat') {
            if (script.lookStatus) return json(script.lookStatus, { error: { message: script.lookError || 'The model is gone.' } });
            const parts = [...promptOf(body).matchAll(/^(\d)\. /gm)].map(m => Number(m[1]));
            const reply = kind === 'place' ? script.place(parts)
                : { code: script.code, ...(script.check ? script.check(parts) : { marks: parts.map(mark => ({ mark, ok: true })) }) };
            return json(200, { choices: [{ message: { content: typeof reply === 'string' ? reply : JSON.stringify(reply) }, finish_reason: 'stop' }] });
        }
        const msgs = body.messages || [];
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const send = (o) => res.write(`data: ${JSON.stringify({ choices: [o] })}\n\n`);
        if (script.call && body.tools?.length && !msgs.some(m => m.role === 'tool')) {
            send({ delta: { tool_calls: [script.call].flat().map((args, index) => ({ index, id: `call_${index}`, type: 'function', function: { name: 'mark_photo', arguments: JSON.stringify(args) } })) } });
            send({ delta: {}, finish_reason: 'tool_calls' });
        } else {
            send({ delta: { content: script.answer } });
            send({ delta: {}, finish_reason: 'stop' });
        }
        res.end('data: [DONE]\n\n');
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-vision';
process.env.AI_API_KEY = 'stub-key';

// ---- the real app on a scratch library -----------------------------------------
const { default: db } = await import('../server/database.js');
if (!/chat-photo-marks-gates-/.test(process.env.DB_PATH)) throw new Error('refusing to run against a library that is not the scratch one');
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
for (const [k, v] of [['ai_enabled', 'true'], ['embedding_enabled', 'false'], ['ui_language', 'en'], ['ai_web_search', 'off']]) setSetting.run(k, v);
const setModel = (m) => { process.env.AI_MODEL = m; setSetting.run('ai_model', m); };
setModel('stub-vision');
const photoMarks = await import('../server/photoMarks.js');
photoMarks.setSightCodeForTest?.(() => CODE);
const chatPhotos = await import('../server/chatPhotos.js');
const { parseToolCalls } = await import('../server/aiTools.js');
const { createApp } = await import('../server/app.js');
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

async function ask(message, { conversationId, nodeId, attachments } = {}) {
    requests.length = 0;
    const res = await fetch(`${base}/api/ai/assistant/stream`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message, conversationId, attachments, context: nodeId ? { nodeId, projectId: project } : undefined, timeZone: 'UTC' }),
    });
    const frames = (await res.text()).split('\n').filter(l => l.startsWith('data: ')).map(l => { try { return JSON.parse(l.slice(6)); } catch { return {}; } });
    const conv = frames.find(f => typeof f.conversationId === 'number')?.conversationId ?? conversationId ?? null;
    const answer = db.prepare("SELECT * FROM chat_messages WHERE conversation_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1").get(conv);
    return {
        status: res.status, frames, done: frames.find(f => f.done || f.cancelled) || {}, conversationId: conv, answer,
        photos: answer ? db.prepare('SELECT * FROM chat_photos WHERE message_id = ? ORDER BY id').all(answer.id) : [],
        row: (frames.findLast(f => Array.isArray(f.actions)) || {}).actions?.find(a => a.tool === 'mark_photo'),
        told: requests.flatMap(b => b.messages || []).filter(m => m.role === 'tool').map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n'),
    };
}
const marksOf = (p) => { try { return JSON.parse(p?.marks || '[]').map(({ kind, at, label }) => ({ kind, at, label })); } catch { return null; } };

const { createCanvas } = await import('@napi-rs/canvas');
const picture = (colour, w = 960, h = 640) => {
    const c = createCanvas(w, h), g = c.getContext('2d');
    g.fillStyle = colour; g.fillRect(0, 0, w, h);
    g.fillStyle = '#222'; g.fillRect(w / 4, h / 4, w / 2, h / 2);
    return c.toBuffer('image/jpeg');
};
const { mediaStorage } = await import('../server/vaultStorage.js');
const project = Number(db.prepare("INSERT INTO projects (name) VALUES ('Garden birds')").run().lastInsertRowid);
const node = (title, pos) => Number(db.prepare("INSERT INTO nodes (project_id, parent_id, title, position, status) VALUES (?, NULL, ?, ?, 'not_started')").run(project, title, pos).lastInsertRowid);
const topic = node('Finches', 0), bare = node('Songs', 1);
const bytes = picture('#7a9a60');
const kept = mediaStorage.put(bytes);
db.prepare('INSERT INTO media_files (project_id, hash, filename, mime, kind, size) VALUES (?, ?, ?, ?, ?, ?)').run(project, kept.hash, 'Chaffinch.jpg', 'image/jpeg', 'image', bytes.length);
const OWN_MARKS = JSON.stringify([{ kind: 'arrow', at: [0.1, 0.1, 0.4, 0.4], label: 'Grey cap' }]);
const KEPT_UUID = '0f4c5e8a-1b2c-4d3e-8f9a-0b1c2d3e4f5a';
db.prepare(`INSERT INTO node_photos (uuid, node_id, position, subject, search, shows, status, hash, width, height, file_title, author, licence, licence_url, source_url, answer, marks)
    VALUES (?, ?, 0, 'Chaffinch', 'Fringilla coelebs', 'The grey cap.', 'found', ?, 960, 640, 'File:Chaffinch.jpg', 'Bea Smit', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0', 'https://commons.wikimedia.org/wiki/File:Chaffinch.jpg', 'Chaffinch', ?)`)
    .run(KEPT_UUID, topic, kept.hash, OWN_MARKS);
const ownRow = () => db.prepare('SELECT marks, marked_by FROM node_photos WHERE uuid = ?').get(KEPT_UUID);
const ownBefore = ownRow();

const SUBJECT = { left: 100, top: 100, right: 900, bottom: 900 };
const box = (part, left, top, right, bottom, extra = {}) => ({ part, found: true, kind: 'box', left, top, right, bottom, from: 'left', ...extra });

// ---- 1. the open topic's photo --------------------------------------------------
section('1. a part of the open topic\'s photo');
script.call = { photo: '1', parts: 'wing bar' };
script.answer = 'Here it is.\n\n[[photo:1|Chaffinch]]';
script.place = () => ({ subject: SUBJECT, marks: [box(1, 300, 300, 700, 700)] });
let r = await ask('Where is the wing bar?', { nodeId: topic });
ok('the photo is shown with the part marked and named, one large enough to be plain to see too',
    r.photos.length === 1 && same(marksOf(r.photos[0]), [{ kind: 'box', at: [0.3, 0.3, 0.7, 0.7], label: 'wing bar' }]), JSON.stringify({ photos: r.photos.map(p => p.marks), told: r.told, err: r.frames.find(f => f.error) }));
ok('placed by one look and checked by a second at the marked picture', same(looks().map(kindOf), ['place', 'check']) && pictureOf(looks()[0]).startsWith('data:image/') && pictureOf(looks()[1]) !== pictureOf(looks()[0]), JSON.stringify(looks().map(kindOf)));
ok('the look is asked for the learner\'s own part', /^1\. wing bar$/m.test(promptOf(looks()[0])));
ok('the photo keeps the course\'s credit', r.photos[0]?.author === 'Bea Smit' && r.photos[0]?.licence === 'CC BY 4.0');
ok('the topic\'s own saved marks are as they were', same(ownRow(), ownBefore), JSON.stringify(ownRow()));
ok('the finished turn hands the marks to the screen', r.done.photos?.[0]?.photoMarks?.[0]?.label === 'wing bar', JSON.stringify(r.done.photos));
const reread = await (await fetch(`${base}/api/ai/conversations/${r.conversationId}/messages`)).json();
ok('and so does the conversation read back', reread.at(-1)?.photos?.[0]?.photoMarks?.[0]?.kind === 'box' && !reread.at(-1).photos[0].marks?.length, JSON.stringify(reread.at(-1)?.photos));
ok('the lookup row names the part and counts it', r.row?.label === 'wing bar' && r.row?.count === 1 && !r.row?.failed, JSON.stringify(r.row));
ok('the mark records the model that placed it', /stub-vision/.test(r.photos[0]?.marks || ''), r.photos[0]?.marks);
const first = r;
script.answer = 'It is on the folded wing.';
r = await ask('Where is the wing bar?', { nodeId: topic });
ok('an answer that forgets the photo still shows it', r.photos.length === 1 && marksOf(r.photos[0]).length === 1 && /^It is on the folded wing\.\n\n\[\[photo:[0-9a-f-]{36}\]\]$/.test(r.answer?.content || ''), r.answer?.content);
script.answer = 'Here.\n\n[[photo:1|Chaffinch|10,10,200,200|wing bar]]';
r = await ask('Where is the wing bar?', { nodeId: topic });
ok('a box the answer draws itself does not stand beside the checked mark', same(marksOf(r.photos[0]), [{ kind: 'box', at: [0.3, 0.3, 0.7, 0.7], label: 'wing bar' }]) && !/"box":\[/.test(r.photos[0]?.marks || ''), r.photos[0]?.marks);
script.call = { photo: '1', parts: 'throat; bill' };
script.place = () => ({ subject: SUBJECT, marks: [box(1, 300, 300, 400, 400), { part: 2, found: true, kind: 'arrow', x: 600, y: 300, from: 'right' }] });
r = await ask('Mark the throat and the bill.', { nodeId: topic });
ok('two parts are marked in one ask', same(marksOf(r.photos[0])?.map(m => [m.kind, m.label]), [['box', 'throat'], ['arrow', 'bill']]), r.photos[0]?.marks);
const turn = chatPhotos.createPhotoTurn({ nodeId: topic, canSee: () => true });
const inText = parseToolCalls('mark_photo: 1 | throat; bill', [turn.markTool].filter(Boolean));
ok('the text protocol asks for it in one line, and is told the photos by number', same(inText, [{ tool: 'mark_photo', arg: '1 | throat; bill' }]) && /1 “Chaffinch”/.test(turn.markTool?.arg || ''), JSON.stringify([inText, turn.markTool?.arg]));

// ---- 2. a sent photo and an earlier answer's ------------------------------------
section('2. a photo the learner sent, and one an earlier answer showed');
async function upload(buf, name, type) {
    const form = new FormData();
    form.append('file', new Blob([buf], { type }), name);
    form.append('files', new Blob([buf], { type }), name);
    let res = await fetch(`${base}/api/ai/attachments`, { method: 'POST', body: form });
    if (!res.ok) {
        const one = new FormData();
        one.append('files', new Blob([buf], { type }), name);
        res = await fetch(`${base}/api/ai/attachments`, { method: 'POST', body: one });
    }
    const body = await res.json();
    return [body.files, body.attachments, body.results, body].flat().find(x => x?.id)?.id;
}
const sent = await upload(picture('#446688', 800, 600), 'my bike.jpg', 'image/jpeg');
script.call = { photo: `attachment ${sent}`, parts: 'front brake' };
script.place = () => ({ subject: SUBJECT, marks: [box(1, 200, 200, 400, 400, { kind: 'circle' })] });
script.answer = `It is here.\n\n[[img:${sent}|1,1,90,90|front brake]]\n\nSqueeze the lever.`;
r = await ask('Mark the front brake.', { attachments: [sent] });
ok('a photo the learner sent comes back with the part marked', Number.isInteger(sent) && r.photos.length === 1 && same(marksOf(r.photos[0]), [{ kind: 'circle', at: [0.2, 0.2, 0.4, 0.4], label: 'front brake' }]) && r.photos[0].width === 800, JSON.stringify({ sent, photos: r.photos, told: r.told }));
ok('in place of the answer\'s own unchecked box on it', !/\[\[img:/.test(r.answer?.content || '') && /Squeeze the lever\./.test(r.answer?.content || ''), r.answer?.content);
ok('it carries no credit of an archive', r.photos[0] && !r.photos[0].author && !r.photos[0].source_url && !r.photos[0].licence);
ok('the file\'s name is not told to the model that looks', looks().length === 2 && looks().every(b => !promptOf(b).includes('my bike')));
const sentConv = r.conversationId;
script.answer = 'Here.';
r = await ask('And again?', { conversationId: sentConv });
ok('an older sent photo can be asked about later', marksOf(r.photos[0])?.length === 1, r.told);
const other = await ask('Mark the front brake.', { nodeId: topic });
ok('a photo of another conversation is not in reach', other.photos.length === 0 && looks().length === 0 && /no such photo/i.test(other.told), other.told);
script.call = { photo: '1', parts: 'tail' };
script.place = () => ({ subject: SUBJECT, marks: [box(1, 200, 200, 400, 400)] });
r = await ask('Mark the tail on the photo you showed.', { conversationId: first.conversationId, nodeId: bare });
ok('a photo an earlier answer showed is marked, on a page without photos', r.photos.length === 1 && marksOf(r.photos[0])[0]?.label === 'tail' && r.photos[0].author === 'Bea Smit', JSON.stringify({ p: r.photos, told: r.told }));
ok('the earlier answer\'s own marks stay', marksOf(db.prepare('SELECT marks FROM chat_photos WHERE message_id = ?').get(first.answer?.id))[0]?.label === 'wing bar');
// The reader of claimed changes is given the answer as it is stored; it is no turn of the chat.
const history = requests.filter(b => kindOf(b) === 'chat' && !/In that answer the app changed NOTHING/.test(promptOf(b))).map(promptOf).join('\n');
ok('a later turn is told what was marked, in words', /Marked on it: “wing bar”\./.test(history) && !/\[\[photo:[0-9a-f]{8}-/.test(history));

const named = await upload(picture('#884466', 640, 480), 'passport scan.jpg', 'image/jpeg');
script.call = { photo: `attachment ${named}`, parts: 'corner' };
script.place = () => ({ subject: SUBJECT, marks: [box(1, 200, 200, 400, 400)] });
script.answer = 'Here.';
r = await ask('Mark the corner.', { attachments: [named] });
script.call = { photo: '1', parts: 'edge' };
script.answer = `Here.\n\n[[img:${named}|1,1,90,90|edge]]`;
r = await ask('Now the edge.', { conversationId: r.conversationId });
ok('nor when the photo is asked about again from the answer that showed it', looks().length === 2 && !looks().some(b => /passport/i.test(promptOf(b))), looks().map(promptOf).join('\n').slice(-300));
ok('and its other marker brings no unchecked box beside the checked mark', r.photos.length === 1 && marksOf(r.photos[0])?.[0]?.label === 'edge' && !/\[\[img:/.test(r.answer?.content || ''), r.answer?.content);
script.call = { photo: `attachment ${named}`, parts: 'crest' };
script.place = () => ({ subject: SUBJECT, marks: [{ part: 1, found: false }] });
script.answer = `Your photo: [[img:${named}|1,1,90,90|crest]] shows none.`;
r = await ask('Mark the crest.', { conversationId: r.conversationId });
ok('a sent photo with nothing found stays where the answer shows it, without the answer\'s box', r.answer?.content === `Your photo: [[img:${named}]] shows none.`, r.answer?.content);
// A picture's own marker, taken out of the middle of a setting's, would leave a setting nobody judged.
{
    const kept = () => JSON.parse(r.answer?.settings_before || 'null');
    script.place = () => ({ subject: SUBJECT, marks: [box(1, 200, 200, 400, 400)] });
    script.call = { photo: `attachment ${sent}`, parts: 'front brake' };
    const loose = [];
    for (const around of [`[[s[[img:${sent}]]\net:theme:dark]]`, `[[set:theme:d[[img:${sent}]]\nark]]`]) {
        script.answer = `[[img:${sent}]]\n\n${around}`;
        r = await ask('Mark the front brake.', { conversationId: sentConv });
        if (!/\[\[set:theme:dark\]\]/.test(r.answer?.content || '') || kept()?.held !== true || r.done.settingsBefore?.held !== true) loose.push([r.answer?.content, r.answer?.settings_before, r.done.settingsBefore]);
    }
    ok('a setting put together around a picture\'s marker waits for a press', loose.length === 0, JSON.stringify(loose));
    // The photo is placed, then cannot be kept: its marker goes after the answer was judged.
    db.exec("CREATE TEMP TRIGGER no_photo BEFORE INSERT ON chat_photos BEGIN SELECT RAISE(ABORT, 'no room'); END");
    script.call = null;
    script.answer = '[[set:theme:[[photo:1]]dark]]';
    r = await ask('Show me the bird.', { nodeId: topic });
    db.exec('DROP TRIGGER no_photo');
    ok('...and one put together when a photo could not be kept', /\[\[set:theme:\s*dark\]\]/.test(r.answer?.content || '') && kept()?.held === true && r.done.settingsBefore?.held === true, JSON.stringify([r.answer?.content, r.answer?.settings_before, r.done.settingsBefore]));
    // "I marked it" is no claim of a changed setting: the reader is told, and so is the second answer.
    const { claimsChange } = await import('../server/changeClaims.js');
    requests.length = 0;
    await claimsChange({ text: 'I marked the bell.', message: 'Mark the bell.', marked: ['bell'] });
    const reader = () => requests.map(promptOf).find(t => /In that answer the app changed NOTHING/.test(t)) ?? '';
    const told = reader();
    script.call = { photo: '1', parts: 'tail; bell' };
    script.place = () => ({ subject: SUBJECT, marks: [box(1, 200, 200, 400, 400), { part: 2, found: false }] });
    script.answer = 'I marked it. See your photos. [[go:settings:theme]]';
    r = await ask('Mark the tail and the bell on the photo.', { nodeId: topic });
    ok('...only what is on the photo, not a part that was not found', /"marked":\["tail"\]/.test(reader()), reader().slice(-300));
    ok('the check for a claimed change is told what was marked', /"marked":\["bell"\]/.test(told) && /"marked" names[^\n]*NOT a claim/.test(told), told.slice(-300));
}

// ---- 3. an ordinary question -----------------------------------------------------
section('3. an ordinary question');
script.call = null;
script.answer = 'It is a chaffinch.\n\n[[photo:1|Chaffinch]]';
r = await ask('What bird is this?', { nodeId: topic });
ok('makes no look and shows no mark', r.photos.length === 1 && r.photos[0].marks === null && looks().length === 0, r.photos[0]?.marks);
const spec = requests.find(b => b.tools)?.tools?.find(t => t.function.name === 'mark_photo')?.function;
ok('the lookup says it is only for a learner who asks', /only when the learner asks/i.test(spec?.description || '') && /never/i.test(spec?.description || ''), spec?.description);
ok('it takes the photo and the parts as two fields', same(Object.keys(spec?.parameters?.properties || {}), ['photo', 'parts']) && same(spec?.parameters?.required, ['photo', 'parts']));
db.prepare("UPDATE node_photos SET status = 'none' WHERE uuid = ?").run(KEPT_UUID);
await ask('Hello.', { nodeId: bare });
ok('a turn with no photo in reach is not offered it', requests.some(b => b.tools) && !requests.find(b => b.tools).tools.some(t => t.function.name === 'mark_photo'));
db.prepare("UPDATE node_photos SET status = 'found' WHERE uuid = ?").run(KEPT_UUID);

// ---- 4. what cannot be marked ----------------------------------------------------
section('4. no wrong mark, and the reason said');
script.call = { photo: '1', parts: 'crest; bill' };
script.answer = 'There is no crest to see.\n\n[[photo:1|Chaffinch|100,100,300,300|crest]]';
script.place = () => ({ subject: SUBJECT, marks: [{ part: 1, found: false }, box(2, 300, 300, 400, 400)] });
r = await ask('Mark the crest and the bill.', { nodeId: topic });
ok('a part that is not there gets no mark, the other does', same(marksOf(r.photos[0])?.map(m => m.label), ['bill']), r.photos[0]?.marks);
ok('and the model is told to say which was not found', /Not found on the photo: “crest”/.test(r.told) && /do not see it on this photo/i.test(r.told) && !/could not point it out/i.test(r.told), r.told);
script.place = () => ({ subject: SUBJECT, marks: [{ part: 1, found: false }, { part: 2, found: false }] });
r = await ask('Mark the crest and the bill.', { nodeId: topic });
ok('with none found, no second look is made, and the answer\'s own box is not drawn', same(looks().map(kindOf), ['place']) && r.photos[0]?.marks === null, JSON.stringify([looks().map(kindOf), r.photos[0]?.marks]));
ok('the row says nothing was marked', r.row?.count === 0, JSON.stringify(r.row));
script.place = () => ({ subject: SUBJECT, marks: [box(1, 300, 300, 400, 400), box(2, 500, 500, 600, 600)] });
script.check = () => ({ marks: [{ mark: 1, ok: false }, { mark: 2, ok: true }] });
r = await ask('Mark the crest and the bill.', { nodeId: topic });
ok('a mark the second look turns down never shows', same(marksOf(r.photos[0])?.map(m => m.label), ['bill']) && /could not be confirmed: “crest”/i.test(r.told) && !/do not see it/i.test(r.told), r.told);
script.check = null;
script.answer = 'I cannot.';
script.lookStatus = 500;
r = await ask('Mark the crest.', { nodeId: topic });
ok('a look that fails marks nothing and says it failed', r.photos.length === 0 && /gave no usable answer/i.test(r.told) && /no other cause/i.test(r.told) && r.answer?.content === 'I cannot.', r.told);
script.lookStatus = 400;
for (const said of ['image exceeds the maximum size', 'You uploaded an unsupported image. Please make sure your image has of one the following formats: png, jpeg']) {
    script.lookError = said;
    r = await ask('Mark the crest.', { nodeId: topic });
    ok('a picture refused for its size or format is not called a model that cannot see', /gave no usable answer/i.test(r.told) && !/cannot see pictures/i.test(r.told), r.told);
}
for (const said of ['image input is not supported by this model. For more information see the docs', 'Invalid request format: image content is not supported']) {
    script.lookError = said;
    r = await ask('Mark the crest.', { nodeId: topic });
    ok('nor is one that cannot see excused by a word in its refusal', /cannot see pictures/i.test(r.told), r.told);
}
script.lookError = 'image input is not supported';
r = await ask('Mark the crest.', { nodeId: topic });
ok('one refused because it is a picture is', /cannot see pictures/i.test(r.told), r.told);
script.lookError = null;
script.lookStatus = 0;
script.place = () => 'I see a bird.';
r = await ask('Mark the crest.', { nodeId: topic });
ok('so does an answer that cannot be read', r.photos.length === 0 && /gave no usable answer/i.test(r.told) && /no other cause/i.test(r.told), r.told);
script.place = () => ({ subject: SUBJECT, marks: [box(1, 300, 300, 400, 400)] });
setModel('stub-text');
r = await ask('Mark the crest.', { nodeId: topic });
ok('with a model that cannot see pictures no photo is sent, and it says so', r.photos.length === 0 && looks().length === 0 && /cannot see pictures/i.test(r.told), r.told);
setModel('stub-vision');
script.call = { photo: '9', parts: 'crest' };
r = await ask('Mark the crest.', { nodeId: topic });
ok('a number not on the list is refused in words, with what is', looks().length === 0 && /1 “Chaffinch”/.test(r.told), r.told);
script.call = [1, 2, 3, 4].map(n => ({ photo: '1', parts: `part ${n}` }));
r = await ask('Mark them.', { nodeId: topic });
const placed4 = looks().filter(b => kindOf(b) === 'place').length;
ok('one answer asks for at most three looks', placed4 >= 1 && placed4 <= 3, String(placed4));

script.call = [{ photo: '1', parts: 'throat; bill; eye' }, { photo: '1', parts: 'tail' }];
script.place = (parts) => ({ subject: SUBJECT, marks: parts.map(n => box(n, n * 200, 200, n * 200 + 100, 300)) });
script.answer = 'Here.\n\n[[photo:1|Chaffinch]]';
r = await ask('Mark the throat, bill, eye and tail.', { nodeId: topic });
ok('a fourth part pushes out none the answer was told of: every mark told is on the photo', (() => {
    const told = [...r.told.matchAll(/Marked on Photo 1: ([^.]+)\./g)].flatMap(m => [...m[1].matchAll(/“([^”]+)”/g)].map(x => x[1])).sort();
    return told.length === 3 && same(told, marksOf(r.photos[0]).map(m => m.label).sort()) && /can ask for them next/.test(r.told);
})(), JSON.stringify([r.told, r.photos[0]?.marks]));
script.call = { photo: '1', parts: 'the small white patch just above the base of the upper tail; bill' };
script.place = () => ({ subject: SUBJECT, marks: [box(1, 300, 300, 400, 400)] });
r = await ask('Mark the white patch and the bill.', { nodeId: topic });
ok('a part named in too many words is said to be left out', /too long for a label: “the small white patch/.test(r.told) && marksOf(r.photos[0])?.length === 1, r.told);
script.call = { photo: '1', parts: 'bill' };
script.code = '1111';
r = await ask('Mark the bill.', { nodeId: topic });
ok('a model known to see is not asked for a number', marksOf(r.photos[0])?.length === 1 && !/four digits/i.test(promptOf(looks()[1])), r.told);
script.code = CODE;

// ---- 5. sight has to be shown ----------------------------------------------------
section('5. a model nothing is known about');
script.answer = 'I cannot.';
setModel('stub-quiet');
script.call = { photo: '1', parts: 'bill' };
r = await ask('Mark the bill.', { nodeId: topic });
ok('is asked, and reads the number on the checked picture', marksOf(r.photos[0])?.[0]?.label === 'bill' && /four digits/i.test(promptOf(looks()[1])), r.told);
ok('the number itself is only on the picture', looks().length === 2 && !looks().some(b => promptOf(b).includes(CODE)));
script.code = '1111';
r = await ask('Mark the bill.', { nodeId: topic });
ok('one that reads another number has not seen it: no mark, and it says so', r.photos.length === 0 && /cannot see pictures/i.test(r.told), r.told);
script.place = () => ({ subject: SUBJECT, marks: [{ part: 1, found: false }] });
r = await ask('Mark the bill.', { nodeId: topic });
ok('nor is its word taken that the photo shows no such part', /cannot see pictures/i.test(r.told) && !/Not found/.test(r.told), r.told);
script.code = CODE;
r = await ask('Mark the bill.', { nodeId: topic });
ok('one that reads the number is believed when it finds none', /Not found on the photo: “bill”/.test(r.told), r.told);
setModel('stub-vision');

// ---- 6. the shapes ----------------------------------------------------------------
section('6. shapes');
const { askedMarks } = await import('../server/photoMarkShapes.js');
if (!askedMarks) ok('askedMarks exists', false);
else {
    const at = (reply, parts) => askedMarks(reply, parts, { width: 1000, height: 1000 });
    const tiny = at({ subject: SUBJECT, marks: [box(1, 500, 500, 510, 510)] }, ['eye']);
    ok('a part too small for an outline gets an arrow to its middle', tiny.marks[0]?.kind === 'arrow' && same(tiny.marks[0].at.slice(2), [0.505, 0.505]), JSON.stringify(tiny));
    const SMALL = { left: 400, top: 400, right: 600, bottom: 600 };
    const small = at({ subject: SMALL, marks: [box(1, 450, 450, 500, 500)] }, ['bill']);
    const tail = small.marks[0]?.at || [0.5, 0.5];
    ok('a part of a small subject is pointed at from outside it', small.marks[0]?.kind === 'arrow' && !(tail[0] > 0.4 && tail[0] < 0.6 && tail[1] > 0.4 && tail[1] < 0.6), JSON.stringify(small));
    // A bird facing left: its eye stands a little under the crown, behind the bill.
    const eye = at({ subject: SMALL, marks: [{ part: 1, found: true, kind: 'arrow', x: 450, y: 420, from: 'left' }] }, ['eye']);
    ok('its arrow comes the shortest way over the subject, not across the bill', eye.marks[0]?.at[1] < 0.4, JSON.stringify(eye));
    const whole = at({ subject: SMALL, marks: [box(1, 395, 395, 605, 605)] }, ['the bird']);
    ok('the small subject itself is outlined when it is what was asked for', whole.marks[0]?.kind === 'box', JSON.stringify(whole));
    const crossed = at({ subject: SUBJECT, marks: [box(1, 200, 200, 500, 500), box(2, 400, 400, 700, 700)] }, ['wing', 'back']);
    ok('two outlines that cross become arrows, both kept', same(crossed.marks.map(m => m.kind), ['arrow', 'arrow']), JSON.stringify(crossed));
    const nested = at({ subject: SUBJECT, marks: [box(1, 200, 200, 700, 700), box(2, 400, 400, 500, 500)] }, ['head', 'eye']);
    ok('one inside another stays as it is', same(nested.marks.map(m => m.kind), ['box', 'box']), JSON.stringify(nested));
    const off = at({ subject: SUBJECT, marks: [{ part: 2, found: true, kind: 'box', left: 9000, top: 1, right: 9100, bottom: 50 }] }, ['wing', 'back']);
    ok('a part left out or placed off the photo has no sure place, and is not called absent', off.marks.length === 0 && same(off.missing, []) && same([...off.unsure].sort(), ['back', 'wing']), JSON.stringify(off));
    const unsaid = at({ subject: SUBJECT, marks: [{ ...box(1, 200, 200, 300, 300), found: undefined }] }, ['wing']);
    ok('a part it does not say it found is not marked', unsaid.marks.length === 0, JSON.stringify(unsaid));
    const huge = at({ subject: SUBJECT, marks: [box(1, 0, 0, 1000, 1000)] }, ['bird']);
    ok('an outline around the whole photo becomes an arrow', huge.marks[0]?.kind === 'arrow', JSON.stringify(huge));
    // Every shape the drawing is handed is one the stored form keeps.
    const { storedMarks } = await import('../server/photoMarkShapes.js');
    ok('what is placed is what the stored form reads back', [tiny, small, whole, crossed, nested, huge].every(x => same(storedMarks(x.marks), x.marks.map(({ kind, at: a, label }) => ({ kind, at: a, label })))));
}

// ---- 7. the screen -----------------------------------------------------------------
{
    const five = [1, 2, 3, 4, 5].map(n => ({ title: `p${n}`, ...(n === 5 && { asked: true, photoMarks: [{ kind: 'box', at: [0.1, 0.1, 0.3, 0.3], label: 'bill' }] }) }));
    let id = 0;
    const shown = chatPhotos.placeChatPhotos([1, 2, 3, 4, 5].map(n => `[[photo:${n}]]`).join('\n\n'), five, { uuid: () => `0000000${++id}-0000-4000-8000-000000000000` }).placed.map(p => p.title);
    ok('a marked photo written past the limit keeps its place', shown.length === 4 && shown.includes('p5'), JSON.stringify(shown));
    const { photoName } = chatPhotos;
    const line = 'Chaffinch — Look for the bright red breast and face in males, with grey wings and two bars';
    ok('a name copied with its whole caption keeps the name', photoName(`|${line}`) === 'Chaffinch', photoName(`|${line}`));
    const long = photoName(`|${'wing '.repeat(30)}`);
    ok('a name too long is cut between words, and says so', /wing…$/.test(long) && long.length <= 80, long);
    ok('a name that fits keeps its dash', photoName('|Rook — adult') === 'Rook — adult');
}

section('7. the screen');
const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = join(root, 'temp', `chat-photo-marks-gates-${process.pid}`);
mkdirSync(outDir, { recursive: true });
try {
    const { build } = await import('vite');
    writeFileSync(join(outDir, 'entry.tsx'), [
        "export { ChatPhotoFigure } from '../../src/components/ChatPhoto';",
        "export { default as AiActions, describeLookups } from '../../src/components/AiActions';",
        "import i18n from 'i18next'; import { initReactI18next } from 'react-i18next';",
        "i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: {} } }, keySeparator: false, nsSeparator: false, interpolation: { escapeValue: false } });",
        '',
    ].join('\n'));
    await build({
        root, configFile: false, logLevel: 'silent',
        build: { ssr: join(outDir, 'entry.tsx'), outDir: join(outDir, 'out'), emptyOutDir: true, rollupOptions: { output: { entryFileNames: 'entry.mjs' } } },
    });
    const client = await import(`file://${join(outDir, 'out', 'entry.mjs').replace(/\\/g, '/')}`);
    const need = createRequire(import.meta.url);
    const React = need('react');
    const { renderToStaticMarkup } = need('react-dom/server');
    const photo = { uuid: KEPT_UUID, src: `/api/ai/photos/${KEPT_UUID}`, title: 'Chaffinch', alt: 'Chaffinch', width: 960, height: 640, author: null, licence: null, licenceUrl: null, sourceUrl: null };
    const html = renderToStaticMarkup(React.createElement(client.ChatPhotoFigure, { photo: { ...photo, photoMarks: [{ kind: 'arrow', at: [0.1, 0.1, 0.4, 0.4], label: 'wing bar' }] } }));
    ok('marks are drawn by the lesson\'s drawing and named for a screen reader', /data-photo-marks/.test(html) && !/data-marked-box/.test(html) && /alt="[^"]*wing bar[^"]*"/.test(html), html);
    const rowOf = (count) => renderToStaticMarkup(React.createElement(client.AiActions, { actions: [{ tool: 'mark_photo', arg: '1 | wing bar', label: 'wing bar', state: 'done', count }] }));
    ok('the lookup row is in words, not the tool\'s name', /wing bar/.test(rowOf(1)) && !/mark_photo|1 \|/.test(rowOf(1)), rowOf(1));
    ok('one part marked is no count: the photo below shows it', !/1 marked/.test(rowOf(1)), rowOf(1));
    ok('one that marked nothing says so', /not marked/i.test(rowOf(0)), rowOf(0));
    const unsearched = renderToStaticMarkup(React.createElement(client.AiActions, { actions: [{ tool: 'find_photos', arg: 'Hue', label: 'Hue', state: 'done', count: 0, summary: 'not run' }] }));
    ok('a photo lookup that was never run does not say it found nothing, and has no tick', /not searched/.test(unsearched) && !/nothing|Looked for|lucide-check/.test(unsearched), unsearched);
    ok('and the reasoning panel\'s header is in words too', !/mark_photo/.test(client.describeLookups([{ tool: 'mark_photo', arg: 'x', state: 'done' }], (k) => k).join('')));
} catch (e) { ok('the client half builds', false, e.message); }
rmSync(outDir, { recursive: true, force: true });

// ---- 8. SECURITY.md -----------------------------------------------------------------
section('8. SECURITY.md');
const security = readFileSync(new URL('../docs/SECURITY.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
const part = security.slice(security.indexOf("## Photos in the assistant's answers")).slice(0, 6000);
ok('says a photo asked to be marked goes to the vision model, twice', /`mark_photo`/.test(part) && /sent twice/.test(part));

server.close(); stub.close();
try { db.close(); } catch { /* closed */ }
rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
