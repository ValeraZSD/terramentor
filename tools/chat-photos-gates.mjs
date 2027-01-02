// tools/chat-photos-gates.mjs — photos in the assistant's answers.
//
// Run:  node tools/chat-photos-gates.mjs
//
// The assistant could only link to a picture: a road sign, a part of a
// machine, a species or a building was described in words. Now it has a
// `find_photos` lookup (server/chatPhotos.js): the photos a course already
// keeps (no network), and, with web search on, freely licensed photos from
// Wikimedia Commons through the same licence filter, download and credit the
// course photos use (server/topicPhotos.js). Results are numbered for the
// turn; a model that sees is shown them; the answer places one by NUMBER
// (`[[photo:N]]`) and the server turns that into a photo the conversation
// keeps, with its credit. This asserts, against the REAL routes on a scratch
// library, a stub model on loopback and a stub photo archive (nothing billed,
// nothing leaves the machine), that:
//
//   1. placing: a number on the turn's list becomes the photo's id on a line
//      of its own; a number not offered, a second use, one past the cap and
//      an id the model copied are dropped; a lookup row after a photo keeps
//      its place in the stored text;
//   2. a turn has the lookup only where it can find something: web search on,
//      or a library that keeps photos; never in a library with neither;
//   3. with web search on: only the archive's hosts, a named User-Agent, one
//      request at a time, the standard 960 px width; the licence filter drops
//      non-commercial, no-author and off-host files; the model is told the
//      photos by number with no address, and a model that sees is shown them;
//   4. the photo the answer places is kept with its credit (author, licence
//      and its deed, the archive's page), its bytes in the library, served by
//      the app; the stored answer and the conversation carry it, and the
//      finished turn hands it to the screen at once;
//   5. with web search off the archive is asked nothing, even when the model
//      calls the lookup: it searches the library's kept photos and says why;
//   6. a topic's kept photos are offered on its page with no lookup and no
//      network, and placed with the course's credit;
//   7. a model that cannot see is sent no photo, only their descriptions;
//   8. a deleted conversation takes its photos and their bytes with it;
//   9. the client: Copy and Read aloud drop the markers, a number still
//      arriving never shows, and a photo is drawn with the parts the answer boxed;
//  8b. an archive that breaks keeps the library's photos and lists nothing
//      the model was not shown; two lookups never list one photo twice; no
//      search operator reaches the archive; a marker cut off by Stop goes;
//      the route serves only an image type, cached for a day; a course
//      removed for good takes its chats' photos at once;
//  10. SECURITY.md names the assistant's photo lookup and its switch.
//
// Red on origin/main: there is no `find_photos`, no `server/chatPhotos.js`,
// no photo route and no `[[photo:N]]` in a chat answer.

import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Writable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'chat-photos-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 500)}` : ''}`); }
};
const section = (s) => console.log(`\n=== ${s} ===`);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STORED = /\[\[photo:([0-9a-f-]{36})\]\]/g;

// ---- the stub model ------------------------------------------------------------
// `stub-vision` publishes image input; `stub-text` publishes text only (a
// verdict: no pictures). `script.query` makes the first round call
// find_photos; the round after the tool (or the only round) answers
// `script.answer`.
const requests = [];
const script = { query: null, answer: 'A stub answer.', refusePictures: false, leadIn: '', reasoning: '', failAfterRefusal: false, dieAfterTool: false };
let refusals = 0;
const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
        if (req.url.endsWith('/models')) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: [{ id: 'stub-vision' }, ...['b', 'c', 'd', 'e'].map(k => ({ id: `stub-vision-${k}` })), { id: 'stub-text' }] }));
        }
        const endpoints = req.url.match(/\/models\/([^/]+)\/endpoints$/);
        if (endpoints) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: { architecture: { input_modalities: endpoints[1].startsWith('stub-vision') ? ['text', 'image'] : ['text'] } } }));
        }
        const body = JSON.parse(raw || '{}');
        requests.push(body);
        const msgs = body.messages || [];
        if (script.refusePictures && msgs.some(m => Array.isArray(m.content) && m.content.some(c => c.type === 'image_url'))) {
            refusals += 1;
            if (script.lookOnce) script.query = null;
            res.writeHead(400, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ error: { message: 'This model does not support image input.' } }));
        }
        if (script.failAfterRefusal && refusals) {
            res.writeHead(401, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ error: { message: 'No such key.' } }));
        }
        if (script.dieAfterTool && msgs.some(m => m.role === 'tool')) {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ error: { message: 'The vision worker went away.' } })}\n\n`);
            return res.end();
        }
        const toolRound = script.query && body.tools?.length && !msgs.some(m => m.role === 'tool');
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        if (toolRound) {
            if (script.reasoning) res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: script.reasoning } }] })}\n\n`);
            // As a real model does, it goes on from a lead-in it is told it wrote.
            if (script.leadIn && !JSON.stringify(msgs.at(-1)).includes(script.leadIn)) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: script.leadIn } }] })}\n\n`);
            const call = { index: 0, id: 'call_photos', type: 'function', function: { name: 'find_photos', arguments: JSON.stringify({ query: script.query }) } };
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        } else {
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: script.answer } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        }
        res.write('data: [DONE]\n\n');
        res.end();
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-vision';
process.env.AI_API_KEY = 'stub-key';

// ---- the stub photo archive ----------------------------------------------------
const enc = (t) => encodeURIComponent(t.replace(/ /g, '_'));
const page = (index, title, o = {}) => {
    const w = o.w ?? 1600, h = o.h ?? 1000;
    const meta = {
        LicenseShortName: { value: o.lic ?? 'CC BY-SA 4.0' },
        License: { value: o.code ?? 'cc-by-sa-4.0' },
        LicenseUrl: { value: o.licUrl ?? 'https://creativecommons.org/licenses/by-sa/4.0' },
        Artist: { value: o.artist ?? '<a href="//commons.wikimedia.org/wiki/User:Ann">Ann Lee</a>' },
        ImageDescription: { value: `Photo of ${title}` },
        Categories: { value: 'Road signs of the Netherlands' },
    };
    const thumbName = o.mime === 'image/svg+xml' ? `960px-${enc(title)}.png` : `960px-${enc(title)}`;
    return {
        pageid: index, ns: 6, title: `File:${title}`, index,
        imageinfo: [{
            url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${enc(title)}`,
            descriptionurl: `https://commons.wikimedia.org/wiki/File:${enc(title)}`,
            thumburl: o.thumb ?? `https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/${enc(title)}/${thumbName}?utm_source=commons.wikimedia.org`,
            thumbwidth: 960, thumbheight: Math.round(960 * h / w), width: w, height: h, mime: o.mime ?? 'image/jpeg', extmetadata: meta,
        }],
    };
};
const ARCHIVE = {
    'Dutch give way sign': [
        page(1, 'Haaientanden NC.jpg', { lic: 'CC BY-NC-SA 2.0', code: 'cc-by-nc-sa-2.0' }),
        page(2, 'Haaientanden Utrecht.jpg'),
        page(3, 'Give way no author.jpg', { lic: 'CC BY 2.0', code: 'cc-by-2.0', artist: '' }),
        page(4, 'Nederlands verkeersbord B6.svg', { mime: 'image/svg+xml', lic: 'Public domain', code: 'pd', artist: '', w: 350, h: 300 }),
        page(5, 'Give way elsewhere.jpg', { lic: 'CC0', code: 'cc0', thumb: 'https://evil.example/x.jpg' }),
    ],
};
const jpeg = (seed) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`JFIF stub photo ${seed} `.repeat(20))]);
const { createCanvas } = await import('@napi-rs/canvas');
const signPng = () => {
    const c = createCanvas(960, 823);
    const g = c.getContext('2d');
    g.fillStyle = '#d00000';
    g.beginPath(); g.moveTo(480, 20); g.lineTo(940, 800); g.lineTo(20, 800); g.closePath(); g.fill();
    return c.toBuffer('image/png');
};
const archive = { requests: [], inflight: 0, maxInflight: 0 };
async function fakeArchive(url, init = {}) {
    const u = new URL(url);
    archive.inflight++;
    archive.maxInflight = Math.max(archive.maxInflight, archive.inflight);
    try {
        await sleep(3);
        archive.requests.push({ url: u, ua: init.headers?.['User-Agent'] || '' });
        if (u.hostname === 'commons.wikimedia.org' && u.pathname === '/w/api.php') {
            const q = (u.searchParams.get('gsrsearch') || '').replace(/ filetype:[a-z|]+$/, '');
            return new Response(JSON.stringify({ batchcomplete: true, query: { pages: ARCHIVE[q] || [] } }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (u.hostname === 'upload.wikimedia.org' || u.hostname === 'thumb.wikimedia.org') {
            if (/\.png$/.test(u.pathname)) return new Response(signPng(), { status: 200, headers: { 'content-type': 'image/png' } });
            return new Response(jpeg(u.pathname), { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        return new Response('not found', { status: 404 });
    } finally {
        archive.inflight--;
    }
}

// ---- the real app on a scratch library -----------------------------------------
const { default: db } = await import('../server/database.js');
if (!/chat-photos-gates-/.test(process.env.DB_PATH)) throw new Error('refusing to run against a library that is not the scratch one');
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
setSetting.run('ai_enabled', 'true');
setSetting.run('embedding_enabled', 'false');
setSetting.run('ui_language', 'en');
setSetting.run('ai_web_search', 'off');
const setModel = (m) => { process.env.AI_MODEL = m; setSetting.run('ai_model', m); };

const topicPhotos = await import('../server/topicPhotos.js');
topicPhotos.setPhotoFetchForTest(fakeArchive);
const { createApp } = await import('../server/app.js');
const { streamFile } = await import('../server/routes/attachments.js');
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

/** One assistant turn, read to its end. */
async function ask(message, { conversationId, context, picked } = {}) {
    requests.length = 0;
    const res = await fetch(`${base}/api/ai/assistant/stream`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message, conversationId, context, ...(picked && { picked, untyped: [] }), timeZone: 'UTC' }),
    });
    const text = await res.text();
    const frames = text.split('\n').filter(l => l.startsWith('data: ')).map(l => { try { return JSON.parse(l.slice(6)); } catch { return {}; } });
    const done = frames.find(f => f.done || f.cancelled) || {};
    return { status: res.status, frames, done, conversationId: frames.find(f => typeof f.conversationId === 'number')?.conversationId ?? null };
}
const chatCalls = () => requests.filter(r => r.stream);
const toolNames = (body) => (body?.tools || []).map(t => t.function?.name);
const systemOf = (body) => (body?.messages || []).find(m => m.role === 'system')?.content || '';
const textOf = (content) => (Array.isArray(content) ? content.filter(p => p.type === 'text').map(p => p.text).join('\n') : String(content ?? ''));
const picturesIn = (content) => (Array.isArray(content) ? content.filter(p => p.type === 'image_url') : []);
const lastAnswer = (conversationId) => db.prepare("SELECT * FROM chat_messages WHERE conversation_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1").get(conversationId);
const messagesOf = async (conversationId) => (await (await fetch(`${base}/api/ai/conversations/${conversationId}/messages`)).json());

// A course with a topic that keeps a photo, as a by-sight course run leaves it.
const { mediaStorage } = await import('../server/vaultStorage.js');
const vault = (await import('../server/vaultStorage.js')).default;
const project = Number(db.prepare("INSERT INTO projects (name) VALUES ('Garden birds')").run().lastInsertRowid);
const topic = Number(db.prepare("INSERT INTO nodes (project_id, parent_id, title, position, status) VALUES (?, NULL, 'Tits and finches', 0, 'not_started')").run(project).lastInsertRowid);
const KEPT_BYTES = jpeg('kept great tit');
const kept = mediaStorage.put(KEPT_BYTES);
const KEPT_UUID = '0f4c5e8a-1b2c-4d3e-8f9a-0b1c2d3e4f5a';
const KEPT_SOURCE = 'https://commons.wikimedia.org/wiki/File:Parus_major_garden.jpg';

// ---- 1. placing ----------------------------------------------------------------
section('1. placing by number');
let chatPhotos = null;
try { chatPhotos = await import('../server/chatPhotos.js'); } catch (e) { ok('server/chatPhotos.js loads', false, e.message); }
if (chatPhotos) {
    const list = [1, 2, 3, 4, 5].map(n => ({ title: `Photo ${n}` }));
    let next = 0;
    const uuid = () => `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`;
    const text = 'Look.\n\n[[photo:2]]\n\nAgain [[photo:2]], not offered [[photo:9]], copied [[photo:11111111-2222-4333-8444-555555555555]].\n[[photo:1]] [[photo:3]] [[photo:4]] [[photo:5]]';
    const out = chatPhotos.placeChatPhotos(text, list, { uuid });
    const ids = [...out.text.matchAll(STORED)].map(m => m[1]);
    ok('a number on the list becomes its photo\'s id, on a line of its own', /\n\n\[\[photo:00000000-0000-4000-8000-000000000001\]\]\n\n/.test(out.text) && out.placed[0]?.title === 'Photo 2', out.text);
    ok(`a second use, a number not offered and an id the model copied are dropped; at most ${chatPhotos.PHOTOS_PER_ANSWER} photos`,
        ids.length === chatPhotos.PHOTOS_PER_ANSWER && out.placed.length === ids.length && !out.text.includes('11111111-') && !/\[\[photo:\d{1,3}\]\]/.test(out.text),
        JSON.stringify({ ids, text: out.text }));
    const raw = 'First part.\n\n[[photo:1]]\n\nSecond part, after a lookup.';
    const placed = chatPhotos.placeChatPhotos(raw, list, { uuid });
    const at = raw.indexOf('Second');
    ok('an offset in the streamed text maps to the same place in the stored one', placed.text.slice(placed.mapOffset(at)).startsWith('Second'), `${placed.mapOffset(at)} in ${JSON.stringify(placed.text)}`);
    ok('text with no photo marker is left as it was', chatPhotos.placeChatPhotos('Plain [[src:1]] text.', list, { uuid }).text === 'Plain [[src:1]] text.');
}

// ---- 2. which turns have the lookup --------------------------------------------
section('2. the lookup only where it can find something');
setModel('stub-vision');
let r = await ask('What does a give way sign look like in the Netherlands?');
ok('no web search and no kept photo: the turn has no find_photos', r.status === 200 && chatCalls().length > 0 && !chatCalls().some(b => toolNames(b).includes('find_photos')),
    JSON.stringify(chatCalls().map(toolNames)));
db.prepare('INSERT INTO media_files (project_id, hash, filename, mime, kind, size) VALUES (?, ?, ?, ?, ?, ?)').run(project, kept.hash, 'Parus_major_garden.jpg', 'image/jpeg', 'image', KEPT_BYTES.length);
db.prepare(`INSERT INTO node_photos (uuid, node_id, position, subject, search, shows, status, hash, width, height, file_title, author, licence, licence_url, source_url, answer)
    VALUES (?, ?, 0, 'Koolmees', 'Parus major', 'The black cap and the yellow breast.', 'found', ?, 960, 640, 'File:Parus major garden.jpg', 'Bea Smit', 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0', ?, 'Great tit')`)
    .run(KEPT_UUID, topic, kept.hash, KEPT_SOURCE);
r = await ask('Show me a great tit.');
const offTools = chatCalls().map(toolNames);
ok('web search off, a library that keeps photos: the turn has find_photos', offTools.some(t => t.includes('find_photos')), JSON.stringify(offTools));
const offTool = (chatCalls()[0]?.tools || []).find(t => t.function?.name === 'find_photos');
ok('…and it says it searches the library only', /library/i.test(offTool?.function?.description || '') && !/wikimedia|commons|web\b/i.test(offTool?.function?.description || ''), offTool?.function?.description);
setSetting.run('ai_web_search', 'on');
r = await ask('Hello.');
const onTool = (chatCalls()[0]?.tools || []).find(t => t.function?.name === 'find_photos');
ok('web search on: the turn has find_photos, and it names the archive', /Commons/.test(onTool?.function?.description || ''), onTool?.function?.description);

// ---- 3 + 4. a photo from the archive -------------------------------------------
section('3. the archive, with web search on');
archive.requests.length = 0;
script.query = 'Dutch give way sign';
script.answer = 'This is the Dutch give way sign.\n\n[[photo:2]]\n\nOn the road it is painted as a row of triangles:\n\n[[photo:1|100,400,900,600|shark teeth]]\n\nNot offered: [[photo:7]].';
r = await ask('What does a give way sign look like in the Netherlands?');
const hosts = new Set(archive.requests.map(q => q.url.hostname));
ok('the archive is asked, on its own hosts only', archive.requests.length >= 2 && [...hosts].every(h => ['commons.wikimedia.org', 'upload.wikimedia.org', 'thumb.wikimedia.org'].includes(h)), [...hosts].join(' '));
ok('every request names the app', archive.requests.every(q => /^Terramentor\//.test(q.ua)), archive.requests.map(q => q.ua).join(' | '));
ok('one request at a time', archive.maxInflight === 1, String(archive.maxInflight));
const search = archive.requests.find(q => q.url.pathname === '/w/api.php');
ok('the search asks for the standard 960 px thumbnail and searches the model\'s words', search?.url.searchParams.get('iiurlwidth') === '960' && /^Dutch give way sign/.test(search?.url.searchParams.get('gsrsearch') || ''), search?.url.toString());
ok('no file the licence or host filter drops is fetched', !archive.requests.some(q => /NC|no_author|evil/.test(q.url.toString())), archive.requests.map(q => q.url.pathname).join(' '));
const second = chatCalls().find(b => (b.messages || []).some(m => m.role === 'tool'));
const toolMsg = (second?.messages || []).find(m => m.role === 'tool');
const toolText = textOf(toolMsg?.content);
ok('the model is told the photos by number', /Photo 1\b/.test(toolText) && /Photo 2\b/.test(toolText) && !/Photo 3\b/.test(toolText), toolText);
ok('…with their credit and no address', /CC BY-SA 4\.0/.test(toolText) && !/https?:\/\//.test(toolText) && !/wikimedia\.org/.test(toolText), toolText);
ok('…and, seeing them, how to box a part of one', toolText.includes('[[photo:N|name|x0,y0,x1,y1|short label]]'), toolText);
ok('…and how to place and name one', toolText.includes('[[photo:N|name]]'), toolText);
const shown = (second?.messages || []).filter(m => m.role === 'user').flatMap(m => picturesIn(m.content));
ok('a model that sees is shown the two photos after the lookup', shown.length === 2, String(shown.length));
ok('the drawing is shown as the archive\'s PNG, the photo as its JPEG', shown.some(p => p.image_url.url.startsWith('data:image/png;base64,')) && shown.some(p => p.image_url.url.startsWith('data:image/jpeg;base64,')),
    shown.map(p => p.image_url.url.slice(0, 30)).join(' '));

section('4. the placed photo is kept, credited and served');
const conv = r.conversationId;
const stored = lastAnswer(conv);
const ids = [...String(stored?.content).matchAll(STORED)].map(m => m[1]);
ok('the stored answer places two photos by id, on lines of their own', ids.length === 2 && ids.every(id => UUID.test(id)) && /\n\n\[\[photo:[0-9a-f-]{36}\]\]\n\n/.test(stored.content), stored?.content);
ok('the number not offered is gone', !/\[\[photo:\d+\]\]/.test(stored?.content || ''), stored?.content);
let rows = [];
try { rows = db.prepare('SELECT * FROM chat_photos WHERE message_id = ? ORDER BY id').all(stored?.id); } catch (e) { ok('chat_photos exists', false, e.message); }
const sign = rows.find(x => x.uuid === ids[0]);
const road = rows.find(x => x.uuid === ids[1]);
ok('the sign is the drawing, kept with the archive\'s credit', sign?.source_url === 'https://commons.wikimedia.org/wiki/File:Nederlands_verkeersbord_B6.svg' && sign?.licence === 'Public domain' && sign?.mime === 'image/png', JSON.stringify(sign));
ok('the road photo carries its author, licence and deed', road?.author === 'Ann Lee' && road?.licence === 'CC BY-SA 4.0' && road?.licence_url === 'https://creativecommons.org/licenses/by-sa/4.0'
    && road?.source_url === 'https://commons.wikimedia.org/wiki/File:Haaientanden_Utrecht.jpg', JSON.stringify(road));
ok('the part the answer boxed is kept with its photo, in fractions, and nothing on the other', road?.marks === '[{"box":[0.1,0.4,0.9,0.6],"label":"shark teeth"}]' && sign?.marks === null, `${road?.marks} ${sign?.marks}`);
ok('only the placed photos are kept', rows.length === 2, String(rows.length));
ok('their bytes are in the library', rows.length > 0 && rows.every(x => { try { return vault.readBuffer(x.file_hash).length > 0; } catch { return false; } }));
const file = await fetch(`${base}/api/ai/photos/${road?.uuid}`);
const fileBytes = Buffer.from(await file.arrayBuffer());
ok('the app serves the photo, typed by what it is, sniffing off', file.status === 200 && file.headers.get('content-type') === 'image/jpeg' && file.headers.get('x-content-type-options') === 'nosniff' && fileBytes[0] === 0xff,
    `${file.status} ${file.headers.get('content-type')}`);
const signFile = await fetch(`${base}/api/ai/photos/${sign?.uuid}`);
const signBytes = Buffer.from(await signFile.arrayBuffer());
ok('the drawing is served as a PNG laid on white', signFile.status === 200 && signFile.headers.get('content-type') === 'image/png' && signBytes.readUInt32BE(0) === 0x89504e47);
ok('an unknown photo is not found', (await fetch(`${base}/api/ai/photos/00000000-0000-4000-8000-000000000000`)).status === 404);
const listed = (await messagesOf(conv)).find(m => m.id === stored?.id);
ok('the conversation hands each photo to the screen with its credit and address', listed?.photos?.length === 2
    && listed.photos.every(p => UUID.test(p.uuid) && p.src === `/api/ai/photos/${p.uuid}` && p.sourceUrl && p.licence && p.width > 0 && p.height > 0)
    && listed.photos.find(p => p.uuid === road?.uuid)?.author === 'Ann Lee'
    && listed.photos.find(p => p.uuid === road?.uuid)?.marks?.[0]?.label === 'shark teeth', JSON.stringify(listed?.photos));
ok('the finished turn hands them over too, before any reload', Array.isArray(r.done.photos) && r.done.photos.length === 2 && r.done.photos.every(p => ids.includes(p.uuid)), JSON.stringify(r.done));
const row = (r.frames.findLast?.(f => Array.isArray(f.actions)) || {}).actions?.find(a => a.tool === 'find_photos');
ok('the lookup is a row in the conversation, its words and count', row?.arg === 'Dutch give way sign' && row?.count === 2, JSON.stringify(row));
// A later turn's history: the photo is named, never its id.
script.query = null;
script.answer = 'A stub answer.';
await ask('Thanks!', { conversationId: conv });
const hist = (chatCalls()[0]?.messages || []).filter(m => m.role === 'assistant').map(m => textOf(m.content)).join('\n');
ok('a later turn\'s history names the photos it showed, quoted, never their ids', /A photo was shown here, named “[^”]+”/.test(hist) && !STORED.test(hist) && !/\[\[photo/.test(hist), hist);
ok('and what it boxed on them', hist.includes('Boxed on it: “shark teeth”.'), hist);

// ---- 5. web search off ----------------------------------------------------------
section('5. web search off: the library only');
setSetting.run('ai_web_search', 'off');
archive.requests.length = 0;
script.query = 'great tit';
// A change to a setting beside the photo: the answer carries both.
script.answer = 'Here is one from your course.\n\n[[photo:1]] [[set:theme:dark]]';
setSetting.run('theme', 'light');
r = await ask('Show me a great tit, and make it dark.');
ok('the archive is asked nothing', archive.requests.length === 0, archive.requests.map(q => q.url.toString()).join(' '));
const offSecond = chatCalls().find(b => (b.messages || []).some(m => m.role === 'tool'));
const offText = textOf((offSecond?.messages || []).find(m => m.role === 'tool')?.content);
ok('the kept photo is found in the library, by its answer', /Photo 1\b/.test(offText) && /Koolmees/.test(offText) && /Garden birds/.test(offText), offText);
ok('the model is told web search is off, so the archive was not searched', /web search is off/i.test(offText), offText);
const offStored = lastAnswer(r.conversationId);
const offRow = db.prepare('SELECT * FROM chat_photos WHERE message_id = ?').get(offStored?.id);
ok('placed, it is kept with the course\'s credit and its own copy of the bytes', offRow?.source_url === KEPT_SOURCE && offRow?.author === 'Bea Smit' && offRow?.licence === 'CC BY 4.0'
    && vault.readBuffer(offRow.file_hash).equals(KEPT_BYTES), JSON.stringify(offRow));

const offListed = (await messagesOf(r.conversationId)).find(m => m.id === offStored?.id);
ok('a setting change beside a photo: the stored answer holds both, and the turn and the history hand over the photo and what the setting was',
    offStored?.content.includes(`[[photo:${offRow?.uuid}]]`) && offStored.content.includes('[[set:theme:dark]]')
    && [[r.done.photos, r.done.settingsBefore], [offListed?.photos, offListed?.settings_before]].every(([p, before]) => p?.length === 1 && p[0].uuid === offRow?.uuid && before?.theme === 'light'),
    JSON.stringify({ content: offStored?.content, done: r.done, listed: offListed }));

// ---- 6. a topic's kept photos on its page ---------------------------------------
section('6. a topic\'s kept photos, offered on its page');
archive.requests.length = 0;
script.query = null;
script.answer = 'This is the bird.\n\n[[photo:1]]';
r = await ask('What does it look like?', { context: { view: 'project', projectId: project, nodeId: topic } });
const sys = systemOf(chatCalls()[0]);
ok('the topic\'s photo is offered by number, with what it shows and no address', /Photo 1\b[^\n]*Koolmees/.test(sys) && /black cap/.test(sys) && !sys.includes(KEPT_SOURCE), sys.slice(sys.indexOf('PHOTOS'), sys.indexOf('PHOTOS') + 600));
const pageRow = db.prepare('SELECT * FROM chat_photos WHERE message_id = ?').get(lastAnswer(r.conversationId)?.id);
ok('placed with no lookup and no network', pageRow?.source_url === KEPT_SOURCE && archive.requests.length === 0, JSON.stringify(pageRow));

// ---- 7. a model that cannot see --------------------------------------------------
section('7. a model that cannot see');
setSetting.run('ai_web_search', 'on');
setModel('stub-text');
script.query = 'Dutch give way sign';
script.answer = 'Described, not seen.\n\n[[photo:1]]';
r = await ask('Show me the give way sign.');
const blind = chatCalls().find(b => (b.messages || []).some(m => m.role === 'tool'));
const blindPics = (blind?.messages || []).flatMap(m => picturesIn(m.content));
const blindText = textOf((blind?.messages || []).find(m => m.role === 'tool')?.content);
ok('it is sent no photo', blind && blindPics.length === 0, String(blindPics.length));
ok('…and told to pick from the descriptions alone', /Photo 1\b/.test(blindText) && /cannot see|descriptions/i.test(blindText), blindText);
setModel('stub-vision');

// ---- 8. a deleted conversation ----------------------------------------------------
section('8. deleting a conversation');
const goneHashes = db.prepare('SELECT file_hash FROM chat_photos WHERE conversation_id = ?').all(conv).map(x => x.file_hash);
const del = await fetch(`${base}/api/ai/conversations/${conv}`, { method: 'DELETE' });
ok('its photo rows go with it', del.status === 200 && db.prepare('SELECT COUNT(*) AS n FROM chat_photos WHERE conversation_id = ?').get(conv).n === 0);
// The bytes are content-addressed: section 7's conversation placed the same
// archive photo, so its copy is one file held by both conversations.
const onDisk = (h) => { try { vault.readBuffer(h); return true; } catch { return false; } };
const heldElsewhere = (h) => !!db.prepare('SELECT 1 FROM chat_photos WHERE file_hash = ?').get(h);
const freed = goneHashes.filter(h => !heldElsewhere(h));
const shared = goneHashes.filter(heldElsewhere);
ok('and their bytes, which nothing else holds', goneHashes.length === 2 && freed.length > 0 && freed.every(h => !onDisk(h)),
    JSON.stringify({ photos: goneHashes.length, freed: freed.length, stillOnDisk: freed.filter(onDisk).length }));
ok('bytes another conversation\'s photo holds stay', shared.length > 0 && shared.every(onDisk), JSON.stringify({ shared: shared.length }));

// ---- 8b. failures and leftovers --------------------------------------------------
section('8b. failures and leftovers');
setSetting.run('ai_web_search', 'on');
const noSight = { canSee: () => false };
// The archive breaks after the library found a photo: the library's photo is
// still listed (and the model told why), and only what the result names is
// placeable.
topicPhotos.setPhotoFetchForTest(async () => { throw new Error('offline'); });
let turn = chatPhotos.createPhotoTurn(noSight);
let res = await turn.tool.run('great tit').catch(e => ({ threw: e.message }));
ok('an archive that cannot be reached keeps the library\'s photos, and says so',
    res.count >= 1 && /did not answer in full/.test(res.context) && turn.list.length === res.count && turn.list.every(e => res.context.includes(`Photo ${e.n}:`)),
    JSON.stringify({ count: res.count, threw: res.threw, listed: turn.list.length }));
turn = chatPhotos.createPhotoTurn(noSight);
res = await turn.tool.run('Dutch give way sign').then(() => ({}), e => ({ threw: e.message }));
ok('with nothing from the library either, the lookup fails and lists nothing', !!res.threw && turn.list.length === 0, JSON.stringify(res));
topicPhotos.setPhotoFetchForTest(fakeArchive);
// Two lookups side by side never list one photo twice.
turn = chatPhotos.createPhotoTurn(noSight);
await Promise.all([turn.tool.run('Dutch give way sign'), turn.tool.run('Dutch give way sign')]);
const sources = turn.list.map(e => e.sourceUrl);
ok('two lookups at once never list one photo twice', sources.length > 0 && new Set(sources).size === sources.length, JSON.stringify(sources));
// The archive is sent words, never its search operators.
archive.requests.length = 0;
await chatPhotos.createPhotoTurn(noSight).tool.run('intitle:Haaientanden -NC (insource:Utrecht)').catch(() => null);
const sent = archive.requests.map(q => q.url.searchParams.get('gsrsearch')).filter(Boolean);
ok('no search operator reaches the archive', sent.length === 1 && !/intitle:|(^|\s)-|~/.test(sent[0]) && /Haaientanden NC Utrecht/.test(sent[0]), JSON.stringify(sent));
// Every download refused: the archive did not answer, which is not "no photo exists".
topicPhotos.setPhotoFetchForTest(async (url, init) => (new URL(url).hostname === 'commons.wikimedia.org'
    ? fakeArchive(url, init) : new Response('down', { status: 500 })));
turn = chatPhotos.createPhotoTurn(noSight);
res = await turn.tool.run('Dutch give way sign').then(r => r, e => ({ threw: e.message }));
ok('an archive whose downloads all fail makes the lookup fail, not "none found"', !!res.threw && turn.list.length === 0, JSON.stringify(res).slice(0, 200));
// Stop ends a lookup waiting behind another job's archive requests.
let release;
const held = new Promise(r => { release = r; });
topicPhotos.setPhotoFetchForTest(async (url, init) => { await held; return fakeArchive(url, init); });
const first = topicPhotos.searchCommons('Dutch give way sign', { stats: { requests: 0, waited: 0 } });
const stopper = new AbortController();
const queued = topicPhotos.searchCommons('Dutch give way sign', { signal: stopper.signal, stats: { requests: 0, waited: 0 } }).then(() => 'finished', e => e?.name || 'error');
await sleep(20);
stopper.abort();
const raced = await Promise.race([queued, sleep(500).then(() => 'still waiting')]);
release();
await first;
ok('Stop ends a lookup queued behind another archive job at once', raced === 'AbortError', raced);
topicPhotos.setPhotoFetchForTest(fakeArchive);
setSetting.run('ai_web_search', 'off');
// The library half matches whole words: two words both, a short ending allowed.
ok('a kept photo matches its whole words, with a short ending', chatPhotos.keptPhotosMatching('great tits').length === 1, '');
{
    // Thai writes vowels and tones as marks: a word is not cut at them ("bee" is not "water spinach").
    const thai = '0f4c5e8a-1b2c-4d3e-8f9a-0b1c2d3e4f6b';
    db.prepare(`INSERT INTO node_photos (uuid, node_id, position, subject, status, hash, width, height, file_title, source_url)
        VALUES (?, ?, 9, 'ผักบุ้ง', 'found', ?, 960, 640, 'File:x.jpg', 'https://commons.wikimedia.org/wiki/File:x.jpg')`).run(thai, topic, kept.hash);
    const bee = chatPhotos.keptPhotosMatching('ผึ้ง'), spinach = chatPhotos.keptPhotosMatching('ผักบุ้ง');
    db.prepare('DELETE FROM node_photos WHERE uuid = ?').run(thai);
    ok('a Thai word is matched whole, its vowel marks with it', bee.length === 0 && spinach.length === 1, JSON.stringify({ bee: bee.length, spinach: spinach.length }));
}
ok('one word of two, or a word inside another, does not match', chatPhotos.keptPhotosMatching('major title').length === 0 && chatPhotos.keptPhotosMatching('cap ellow').length === 0, '');
// An answer stopped inside a marker keeps none of it.
{
    const { photoMarks, placeChatPhotos } = chatPhotos;
    const id = '00000000-0000-4000-8000-000000000007';
    const place = (text, seen = true) => placeChatPhotos(text, [{ title: 'x', seen }], { uuid: () => id });
    ok('several parts, each with its label or without', JSON.stringify(photoMarks('0,0,500,500|a|100,100,200,200|500,500,1000,1000|b')) === JSON.stringify([
        { box: [0, 0, 0.5, 0.5], label: 'a' }, { box: [0.1, 0.1, 0.2, 0.2], label: null }, { box: [0.5, 0.5, 1, 1], label: 'b' }]), JSON.stringify(photoMarks('0,0,500,500|a|100,100,200,200|500,500,1000,1000|b')));
    ok('a box that is not one (words, three numbers, inverted, empty) boxes nothing', ['', 'here|a', '1,2,3|a', '500,500,100,100|a', '5,5,5,5|a', ',,,|a'].every(t => photoMarks(t).length === 0));
    ok('no more parts than the most a photo may have', photoMarks('0,0,9,9|a|0,0,9,9|b|0,0,9,9|c|0,0,9,9|d').length === chatPhotos.MARKS_PER_PHOTO);
    const out = place('See the bird: [[photo:1|10,20,300,400|red patch]] It drums.');
    ok('a marker with a box is placed like any other, its numbers and label out of the text', out.text === `See the bird:\n\n[[photo:${id}]]\n\nIt drums.` && out.placed[0].marks[0].label === 'red patch', JSON.stringify(out));
    ok('a photo the model was not shown is placed with no box: where the part is would be a guess', place('[[photo:1|10,20,300,400|red patch]]', false).placed[0].marks.length === 0);
    const bracket = place('See:\n\n[[photo:1|10,20,300,400|red [top]]]\n\nIt drums.');
    ok('a label may end in a bracket: none of it is left in the text', bracket.text === `See:\n\n[[photo:${id}]]\n\nIt drums.` && bracket.placed[0]?.marks[0]?.label === 'red [top]', JSON.stringify(bracket));
    const broken = place('See:\n\n[[photo:1|10,20,300,400|red patch|\n500,20,700,400|beak]]\n\nIt drums.');
    ok('a marker written over two lines is one marker', broken.text === `See:\n\n[[photo:${id}]]\n\nIt drums.` && broken.placed[0]?.marks.length === 2, JSON.stringify(broken));
    const breaks = ['1,2,30,40|a\n|1,2,30,50|c', '1,2,30,40|a\n', '1,2,30,40|a| \n1,2,30,50|c', '1,2,30,40|\r\na', '1,2,30,40\n|a', 'Give way\nsign|\n1,2,30,40|a', 'Sign\n|\n1,2,30,40|\na\n'];
    const brokenBy = breaks.map(b => place(`See:\n\n[[photo:1|${b}]]\n\nIt drums.`));
    ok('…wherever its lines break', brokenBy.every(o => o.text === `See:\n\n[[photo:${id}]]\n\nIt drums.` && o.placed[0]?.marks[0]?.label === 'a'), JSON.stringify(brokenBy.map(o => [o.text, o.placed[0]?.marks])));
    const open = placeChatPhotos('A [[photo:1|10,20 and so on.\nB [[photo:2|sign]]', [{ title: 'x' }, { title: 'y' }], { uuid: () => id });
    ok('one never closed does not swallow the next', open.placed.length === 1 && open.placed[0].title === 'sign', JSON.stringify(open));
    // The photo is named by the answer, in its own words; the archive's file name stays only where it gives none.
    const named = t => place(`See:\n\n[[photo:1|${t}]]`).placed[0];
    ok('a photo takes the name the answer gives it, for the eye and for a screen reader', named('Street with a give way sign').title === 'Street with a give way sign' && named('Street with a give way sign').alt === 'Street with a give way sign');
    ok('…and its boxes are read behind the name', JSON.stringify(named('A street|10,20,300,400|sign').marks) === '[{"box":[0.01,0.02,0.3,0.4],"label":"sign"}]' && named('A street|10,20,300,400|sign').title === 'A street');
    ok('…in any language', named('Улица со знаком').title === 'Улица со знаком' && named('道路標識').title === '道路標識');
    ok('no name, or numbers for one: it keeps the archive\'s', ['10,20,300,400|sign', '', '1,2,3|a', ' | '].every(t => named(t).title === 'x') && place('[[photo:1]]').placed[0].title === 'x');
    ok('a long name is cut, markup in it taken out', named('w '.repeat(90)).title.length <= 81 && named('A <b>street</b>').title === 'A street', named('w '.repeat(90)).title);
    // A marker closed by half, or never, takes none of the answer's own words with it.
    const half = ['Look:\n\n- [[photo:1|A sign]\n- It means give way.\n- Slow down.', '[[photo:1|A sign|10,20,300,400|sign]\nSecond sentence.\nThird.', '| a | b |\n|---|---|\n| [[photo:1|x] | c |\n| d | e |', '[[photo:1|A sign|\n| d | e |', 'See [[photo:1|A sign\nSlow down here.\nThe index is a[b[0]] always.', '- [[photo:1|A sign\n- Slow down here ]]', 'See [[photo:1|A sign\n\nSlow [[x]].',
        // Brackets of the answer's own are not the marker's, in a sentence, a table or behind a half-closed one; nor is what stands on the line after its last `|`.
        'See [[photo:1|A sign\nSlow down here. The array is a[b[0]] ok.', '看[[photo:1|标志\n请减速。注意数组a[b[0]]。', '[[photo:1|A sign].\nSlow a[b[0]] now', 'See [[photo:1|A sign\n| a | b |\n|---|---|\n| m[i[0]] | keep |', 'See [[photo:1|A sign. The array is a[b[0]] ok.',
        'Look:\n\n[[photo:1|A sign|\n- Slow down.', '[[photo:1|A sign|\n## Braking', '[[photo:1|A sign|\nSlow down here.'].flatMap(t => [t, t.replace(/\n/g, '\r\n')]);
    ok('a marker left open takes no words of the answer with it', half.every(t => place(t).text === t && place(t).placed.length === 0), JSON.stringify(half.map(t => place(t).text)));
    const cited = place('See:\n\n[[photo:1|Street sign [[src:3]]|10,20,300,400|red [[src:2]]]]\n\nEnd.');
    ok('a citation inside a name or a label goes, and the photo stands', cited.placed[0]?.title === 'Street sign' && cited.placed[0].marks[0]?.label === 'red' && /^See:\n\n\[\[photo:[0-9a-f-]{36}\]\]\n\nEnd\.$/.test(cited.text), JSON.stringify(cited));
    ok('nor does one beside the numbers unbox the part', JSON.stringify(photoMarks('name|100,100,500,500 [[src:2]]|label')) === '[{"box":[0.1,0.1,0.5,0.5],"label":"label"}]');
    const held = performance.now();
    for (const t of [`[[photo:1|${'<'.repeat(80000)}x]]`, `[[photo:1|1,2,30,40|${'<'.repeat(80000)}x]]`, `\`\`\`\n${' '.repeat(80000)}x [[photo:1]]\n\`\`\``, '[[p|'.repeat(20000) + ']x', '[[photo:1|a '.repeat(10000) + ']x']) place(t);
    chatPhotos.photosAsWords(`[[photo:${id}]]\n\n\`\`\`\n${' '.repeat(80000)}x\n\`\`\``, new Map());
    ok('nor does a name of markup, a marker over and over or a wide code block hold the server', performance.now() - held < 1000, `${Math.round(performance.now() - held)} ms`);
    // The server is one thread: a marker with a long run of spaces behind it must not hold it.
    const slow = ['[[photo:', '[[photo:1', '[[photo:1|', '[[photo:1|a', '[[photo'].flatMap(m => [' ', '\n', ' \n'].map(w => m + w.repeat(20000) + 'x'));
    const t0 = performance.now();
    for (const s of slow) { place(s); }
    ok('thousands of spaces inside a marker take no time', performance.now() - t0 < 2000, `${Math.round(performance.now() - t0)} ms`);
    ok('one the answer stopped inside goes whole', ['Here.\n\n[[photo:1|10,20', 'Here.\n\n[[photo:1|10,20,300,400|red pa', 'Here.\n\n[[photo:1|10,20,300,400|red]', 'Here.\n\n[[photo ', 'Here.\n\n[[photo:1|A street|\n', 'Here.\n\n[[photo:1 ]', 'Here.\n\n[[photo:1|Sign [[src:3]]|10,20', 'Here.\n\n[[photo:1|A street|\n10,20,30'].every(t => place(t).text.trimEnd() === 'Here.'));
    ok('one in a list item or a table row leaves both whole', place('- Red [[photo:1|1,2,30,40|x]]\n- Blue').text.startsWith('- Red\n') && place('| a | b |\n|---|---|\n| c [[photo:1|1,2,30,40|x]] | d |').text.replace(/ +/g, ' ').startsWith('| a | b |\n|---|---|\n| c | d |'),
        JSON.stringify([place('- Red [[photo:1|1,2,30,40|x]]\n- Blue').text, place('| a | b |\n|---|---|\n| c [[photo:1|1,2,30,40|x]] | d |').text]));
}
ok('a marker the answer stopped inside is dropped', ['Here it is.\n\n[[photo:1', 'Here it is. [[pho', 'Here it is.\n[[photo:00000000-0000-4'].every(t => chatPhotos.placeChatPhotos(t, []).text.trimEnd() === 'Here it is.'));
ok('a whole marker is not taken for a cut-off one', chatPhotos.placeChatPhotos('See:\n\n[[photo:1]]', [{ title: 'x' }], { uuid: () => '00000000-0000-4000-8000-000000000009' }).text.includes('[[photo:00000000-0000-4000-8000-000000000009]]'));
// The route serves only an image type, whatever the row says.
const left = db.prepare('SELECT p.uuid, p.mime, p.message_id FROM chat_photos p JOIN chat_messages m ON m.id = p.message_id LIMIT 1').get();
db.prepare('UPDATE chat_photos SET mime = ? WHERE uuid = ?').run('text/html', left.uuid);
const served = await fetch(`${base}/api/ai/photos/${left.uuid}`);
await served.arrayBuffer();
db.prepare('UPDATE chat_photos SET mime = ? WHERE uuid = ?').run(left.mime, left.uuid);
ok('a row naming another type is served as plain bytes', served.status === 200 && served.headers.get('content-type') === 'application/octet-stream', served.headers.get('content-type'));
ok('and cached for a day, like an attachment', /max-age=86400/.test(served.headers.get('cache-control') || '') && !/immutable/.test(served.headers.get('cache-control') || ''), served.headers.get('cache-control'));
// A photo that could not be kept leaves no marker, and what follows keeps its place.
{
    const list = [{ n: 1, title: 'one' }, { n: 2, title: 'two' }];
    let k = 0;
    const raw = 'One.\n\n[[photo:1]]\n\nTwo.\n\n[[photo:2]]\n\nThree.';
    const first = chatPhotos.placeChatPhotos(raw, list, { uuid: () => `00000000-0000-4000-8000-00000000000${++k}` });
    const keptId = first.placed[1].uuid;
    const again = chatPhotos.placeKeptOnly(raw, list, first.placed, [keptId]);
    ok('a photo that could not be kept leaves no marker; the kept one keeps its id',
        again.text === `One.\n\nTwo.\n\n[[photo:${keptId}]]\n\nThree.` && again.placed.length === 1 && again.placed[0].uuid === keptId, JSON.stringify(again.text));
    ok('a place after the dropped photo maps to the same words', again.text.slice(again.mapOffset(raw.indexOf('Two.'))).startsWith('Two.')
        && again.text.slice(again.mapOffset(raw.indexOf('Three.'))).startsWith('Three.'), '');
}
// A lookup whose photos an earlier one listed names them by number, never "none found".
setSetting.run('ai_web_search', 'on');
turn = chatPhotos.createPhotoTurn(noSight);
await turn.tool.run('Dutch give way sign');
res = await turn.tool.run('Dutch give way sign');
ok('a lookup finding only listed photos names their numbers', res.count > 0 && /Already listed for this answer: Photo 1/.test(res.context) && !/No photo was found/.test(res.context), res.context);
// The archive asked to slow down: the next lookup this turn does not ask again.
topicPhotos.setPhotoFetchForTest(async (url, init) => (new URL(url).hostname === 'commons.wikimedia.org'
    ? fakeArchive(url, init) : new Response('slow down', { status: 429, headers: { 'retry-after': '1' } })));
turn = chatPhotos.createPhotoTurn(noSight);
await turn.tool.run('Dutch give way sign').catch(() => null);
archive.requests.length = 0;
res = await turn.tool.run('Dutch give way sign').then(r => r, e => ({ threw: e.message }));
ok('after the archive asks to slow down, a second lookup this turn sends nothing', archive.requests.length === 0 && !!res.threw, JSON.stringify({ sent: archive.requests.length, res }));
topicPhotos.setPhotoFetchForTest(fakeArchive);
// An answer retried without pictures numbers its photos afresh, but its
// lookups stay spent: the same searches send nothing, and no fifth one runs.
turn = chatPhotos.createPhotoTurn(noSight);
{
    const start = turn.mark();
    await turn.tool.run('Dutch give way sign');
    for (const q of ['great tit', 'Dutch stop sign', 'Dutch yield']) await turn.tool.run(q);
    const firstSent = archive.requests.length;
    turn.rewind(start);
    archive.requests.length = 0;
    const again = await turn.tool.run('Dutch give way sign');
    const fifth = await turn.tool.run('Dutch road');
    ok('a retried answer\'s lookups send the archive nothing, its photos numbered from 1 again',
        firstSent > 0 && archive.requests.length === 0 && /Photo 1:/.test(again.context) && !/Already listed/.test(again.context) && turn.list[0]?.n === 1,
        JSON.stringify({ firstSent, sent: archive.requests.length, context: again.context.slice(0, 160) }));
    ok('and a new search on the retry is past the turn\'s four lookups, and is told it was not searched', fifth.summary === 'not run' && /NOT searched/.test(fifth.context), JSON.stringify(fifth));
}
// Two searches find the same photo: retried, the second still has it, with no request.
ARCHIVE.Haaientanden = ARCHIVE['Dutch give way sign'];
turn = chatPhotos.createPhotoTurn(noSight);
{
    const start = turn.mark();
    await turn.tool.run('Dutch give way sign');
    const second = await turn.tool.run('Haaientanden');
    turn.rewind(start);
    archive.requests.length = 0;
    const again = await turn.tool.run('Haaientanden');
    ok('a search whose photos another listed still has them when the answer is retried',
        /Already listed/.test(second.context) && /Photo 1:/.test(again.context) && !/No photo was found/.test(again.context) && archive.requests.length === 0,
        JSON.stringify({ second: second.context.slice(0, 120), again: again.context.slice(0, 160), sent: archive.requests.length }));
}
// The archive's search is full for the first three asks, as it is for every second one: the
// lookup asks again and finds its photos, and the one beside it is not stopped.
{
    let full = 0;
    const waits = [];
    topicPhotos.setPhotoFetchForTest(async (url, init) => {
        const q = new URL(url).searchParams;
        if (/^Full words/.test(q.get('gsrsearch') || '') && ++full <= 3) return Response.json({ error: { code: 'cirrussearch-too-busy-error' } });
        return fakeArchive(url, init);
    }, { wait: async (ms) => { waits.push(ms); } });
    ARCHIVE['Full words'] = [page(1, 'Full words.jpg')];
    turn = chatPhotos.createPhotoTurn(noSight);
    const [busy, beside] = await Promise.all(['Full words', 'Dutch give way sign'].map(q => turn.tool.run(q).catch(e => ({ threw: e.message }))));
    ok('a search that is only full is asked again after a pause, and stops no other lookup', busy.count === 1 && beside.count > 0 && waits.join() === '2000', JSON.stringify({ busy, beside, waits }));
    full = -Infinity;
    waits.length = 0;
    turn = chatPhotos.createPhotoTurn(noSight);
    res = await turn.tool.run('Full words').catch(e => ({ threw: e.message }));
    const after = await turn.tool.run('great tit');
    ok('one that stays full is given up after four pauses, as not searched, and the next lookup still runs',
        !!res.threw && waits.join() === '2000,4000,8000,12000' && after.count > 0, JSON.stringify({ res, waits, after: after.summary }));
    // Not full any more, and nothing is filed under these words.
    full = 3;
    archive.requests.length = 0;
    res = await chatPhotos.createPhotoTurn(noSight).tool.run('Full words nobody filed');
    const asked = archive.requests.map(q => q.url.searchParams.get('gsrsearch')?.split(' filetype:')[0]);
    ok('words that find nothing are tried once more as the name they begin with', res.count === 0 && asked.join('|') === 'Full words nobody filed|Full words nobody', asked.join('|'));
    topicPhotos.setPhotoFetchForTest(fakeArchive);
}
// The archive says "wait" twice to one lookup: the other, already running, sends nothing more.
{
    const sent = [];
    let busyAt = -1, waits = 0;
    topicPhotos.setPhotoFetchForTest(async (url, init) => {
        const u = new URL(url);
        if (/^Busy words/.test(u.searchParams.get('gsrsearch') || '')) {
            sent.push('busy');
            if (++waits === 2) busyAt = sent.length;
            return new Response('slow down', { status: 429, headers: { 'retry-after': '1' } });
        }
        sent.push(u.hostname);
        return fakeArchive(url, init);
    }, { gapMs: 20 }); // requests spaced, as the app spaces them (a second apart)
    turn = chatPhotos.createPhotoTurn(noSight);
    const runs = [turn.tool.run('Dutch give way sign'), turn.tool.run('Busy words')].map(p => p.catch(e => ({ threw: e.message })));
    await Promise.all(runs);
    const after = busyAt < 0 ? -1 : sent.length - busyAt;
    ok('once the archive said "wait" twice, the answer\'s other lookup sends it nothing more', busyAt > 0 && after === 0, JSON.stringify({ sent, busyAt }));
    topicPhotos.setPhotoFetchForTest(fakeArchive);
}
// Stop while the lookup asks whether the model sees pictures: it ends at once.
{
    const ctl = new AbortController();
    let asked;
    const asking = new Promise(r => { asked = r; });
    const waiting = chatPhotos.createPhotoTurn({ signal: ctl.signal, canSee: () => { asked(); return new Promise(() => { }); } });
    const ran = waiting.tool.run('Dutch give way sign').then(() => 'finished', e => e?.name || 'error');
    const reached = await Promise.race([asking.then(() => true), sleep(5000).then(() => false)]);
    ctl.abort();
    const ended = await Promise.race([ran, sleep(500).then(() => 'still waiting')]);
    ok('Stop ends a lookup waiting to learn whether the model sees', reached && ended === 'AbortError', JSON.stringify({ reached, ended }));
    ok('and it numbers no photo the model was never shown', waiting.list.length === 0, String(waiting.list.length));
}
// Web search turned off while the answer is written: its next lookup asks the archive nothing.
{
    turn = chatPhotos.createPhotoTurn(noSight);
    setSetting.run('ai_web_search', 'off');
    archive.requests.length = 0;
    const off = await turn.tool.run('Dutch give way sign').catch(e => ({ context: e.message }));
    setSetting.run('ai_web_search', 'on');
    ok('web search turned off during the turn stops the archive at once, and the model is told', turn.web && archive.requests.length === 0 && /^Web search is off/.test(off.context), JSON.stringify({ sent: archive.requests.length, off: off.context }));
}
// Turned off while a request waits its turn behind another job's: that request never goes.
{
    let go;
    const gate = new Promise(r => { go = r; });
    topicPhotos.setPhotoFetchForTest(async (url, init) => { await gate; return fakeArchive(url, init); });
    archive.requests.length = 0;
    const other = topicPhotos.searchCommons('Dutch give way sign', { stats: { requests: 0, waited: 0 } });
    turn = chatPhotos.createPhotoTurn(noSight);
    const waits = turn.tool.run('Dutch give way sign').catch(e => ({ context: e.message }));
    await sleep(20);
    setSetting.run('ai_web_search', 'off');
    go();
    await other;
    const told = await waits;
    ok('web search turned off while a search is queued: it is never sent', archive.requests.length === 1 && /^Web search is off/.test(told.context), JSON.stringify({ sent: archive.requests.length, told: told.context }));
    setSetting.run('ai_web_search', 'on');
    topicPhotos.setPhotoFetchForTest(fakeArchive);
    const later = await turn.tool.run('Dutch give way sign').catch(e => ({ context: e.message }));
    ok('…and switched on again, the same search is run, not answered as one that found nothing', /Photo 1:/.test(later.context), later.context.slice(0, 200));
    // Off once the search has answered: none of its photos is fetched.
    setSetting.run('ai_web_search', 'on');
    topicPhotos.setPhotoFetchForTest(async (url, init) => { const res = await fakeArchive(url, init); setSetting.run('ai_web_search', 'off'); return res; });
    archive.requests.length = 0;
    turn = chatPhotos.createPhotoTurn(noSight);
    const late = await turn.tool.run('Dutch give way sign').catch(e => ({ context: e.message }));
    ok('turned off after the search answered: no photo of it is fetched, and the model is told', archive.requests.length === 1 && turn.list.length === 0 && /^Web search was turned off/.test(late.context), JSON.stringify({ sent: archive.requests.length, late: late.context }));
    // Off and on again, through the settings writer, while a request waits: it stays unsent.
    const setSwitch = (value) => fetch(`${base}/api/settings/ai_web_search`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value }) }).then(r => r.status);
    await setSwitch('on');
    let open;
    const shut = new Promise(r => { open = r; });
    topicPhotos.setPhotoFetchForTest(async (url, init) => { await shut; return fakeArchive(url, init); });
    archive.requests.length = 0;
    const first = topicPhotos.searchCommons('Dutch give way sign', { stats: { requests: 0, waited: 0 } });
    turn = chatPhotos.createPhotoTurn(noSight);
    const queued = turn.tool.run('Dutch give way sign').catch(e => ({ context: e.message }));
    await sleep(20);
    const wrote = [await setSwitch('off'), await setSwitch('on')];
    open();
    await first;
    const unsent = await queued;
    ok('web search turned off and on again while a search is queued: it is still never sent', wrote.every(s => s === 200) && archive.requests.length === 1 && /^Web search was turned off for a moment/.test(unsent.context) && !/with web search on/.test(unsent.context), JSON.stringify({ wrote, sent: archive.requests.length, unsent: unsent.context }));
    // Off while the archive's name is being resolved: `safeFetch` asks once more before it connects.
    setSetting.run('ai_web_search', 'on');
    const connects = async (url, init) => { init.beforeConnect?.(); return fakeArchive(url, init); };
    topicPhotos.setPhotoFetchForTest(async (url, init) => { setSetting.run('ai_web_search', 'off'); return connects(url, init); });
    archive.requests.length = 0;
    turn = chatPhotos.createPhotoTurn(noSight);
    const resolving = await turn.tool.run('Dutch give way sign').catch(e => ({ context: e.message }));
    ok('web search turned off during the name lookup: the search is not sent, and the model is told so', archive.requests.length === 0 && /^Web search is off/.test(resolving.context), JSON.stringify({ sent: archive.requests.length, resolving: resolving.context }));
    // Off between a redirect and the address it names: that address is not asked.
    setSetting.run('ai_web_search', 'on');
    topicPhotos.setPhotoFetchForTest(async (url, init) => { init.beforeConnect?.(); setSetting.run('ai_web_search', 'off'); return connects(url, init); });
    turn = chatPhotos.createPhotoTurn(noSight);
    const hopped = await turn.tool.run('Dutch give way sign').catch(e => ({ context: e.message }));
    ok('turned off before a redirect is followed: it is not followed, and the model hears the search was cut off', archive.requests.length === 0 && /^Web search was turned off/.test(hopped.context), JSON.stringify({ sent: archive.requests.length, hopped: hopped.context }));
    setSetting.run('ai_web_search', 'on');
    // Off once one photo is here: the answer retried without pictures still has that photo.
    topicPhotos.setPhotoFetchForTest(async (url, init) => { const res = await fakeArchive(url, init); if (archive.requests.length === 2) setSetting.run('ai_web_search', 'off'); return res; });
    archive.requests.length = 0;
    turn = chatPhotos.createPhotoTurn(noSight);
    const start = turn.mark();
    const partly = await turn.tool.run('Dutch give way sign').catch(e => ({ context: e.message }));
    await turn.tool.run('a second search').catch(() => null);
    const had = turn.list.length;
    turn.rewind(start);
    const again = await turn.tool.run('Dutch give way sign').catch(e => ({ context: e.message }));
    ok('a search cut off after its first photo keeps that photo when the answer is retried', had === 1 && turn.list.length === 1 && archive.requests.length === 2 && /^Web search was turned off/.test(again.context), JSON.stringify({ had, now: turn.list.length, sent: archive.requests.length, partly: partly.context.slice(0, 120), again: again.context.slice(0, 200) }));
    // The same, switched on again: searched afresh, and a search that then fails keeps the photo too.
    archive.requests.length = 0;
    setSetting.run('ai_web_search', 'on');
    turn = chatPhotos.createPhotoTurn(noSight);
    await turn.tool.run('Dutch give way sign').catch(() => null);
    const kept1 = turn.list.length;
    turn.rewind(start);
    setSetting.run('ai_web_search', 'on');
    let failed = 0;
    topicPhotos.setPhotoFetchForTest(async () => { failed++; return new Response('no', { status: 500 }); });
    const broken = await turn.tool.run('Dutch give way sign').catch(e => ({ context: e.message }));
    const kept2 = turn.list.length;
    turn.rewind(start);
    await turn.tool.run('Dutch give way sign').catch(() => null);
    ok('…and a second search that fails still lists the photo the first one brought', kept1 === 1 && failed === 1 && kept2 === 1 && turn.list.length === 1, JSON.stringify({ kept1, failed, kept2, last: turn.list.length, broken: broken.context.slice(0, 200) }));
    topicPhotos.setPhotoFetchForTest(fakeArchive);
    // What the model is told stays true when the same words are asked again.
    const lookUp = (query) => turn.tool.run(query).then(r => r.context, e => e.message);
    turn = chatPhotos.createPhotoTurn(noSight);
    setSetting.run('ai_web_search', 'off');
    archive.requests.length = 0;
    await lookUp('Dutch give way sign');
    setSetting.run('ai_web_search', 'on');
    const really = await lookUp('Dutch give way sign');
    ok('a search never sent, web search being off, is really run once it is on', archive.requests.length > 0 && /Photo 1:/.test(really), really.slice(0, 200));
    topicPhotos.setPhotoFetchForTest(async () => new Response(JSON.stringify({ query: { pages: [] } }), { headers: { 'content-type': 'application/json' } }));
    turn = chatPhotos.createPhotoTurn(noSight);
    const nothing = await lookUp('unheard of thing');
    setSetting.run('ai_web_search', 'off');
    const still = await lookUp('unheard of thing');
    ok('an archive searched in full is not called unasked after web search goes off', /^No photo was found/.test(nothing) && still === nothing, still);
    turn = chatPhotos.createPhotoTurn(noSight);
    setSetting.run('ai_web_search', 'on');
    const since = await lookUp('unheard of thing');
    ok('web search turned on after the answer began is not called off', /^Web search was off when this answer began/.test(since) && /web search is on now/.test(since) && !/Web search is off|with web search on/.test(since), since);
    topicPhotos.setPhotoFetchForTest(fakeArchive);
}
setSetting.run('ai_web_search', 'off');
// A photo placed inside a code block goes after the block, which stays whole.
{
    const id = '00000000-0000-4000-8000-00000000000a';
    const one = [{ n: 1, title: 'one' }];
    const fenced = chatPhotos.placeChatPhotos('Code:\n\n```js\nx = 1 [[photo:1]]\n```\n\nAfter.', one, { uuid: () => id });
    ok('a photo marked inside a code block is placed after it, the block whole',
        fenced.text === `Code:\n\n\`\`\`js\nx = 1\n\`\`\`\n\n[[photo:${id}]]\n\nAfter.` && fenced.placed.length === 1, JSON.stringify(fenced.text));
    const open = chatPhotos.placeChatPhotos('Code:\n\n~~~\nx [[photo:1]]\ny', one, { uuid: () => id });
    ok('and after a block the answer never closed, at its end', open.text === `Code:\n\n~~~\nx\ny\n\n[[photo:${id}]]`, JSON.stringify(open.text));
    const quoted = chatPhotos.placeChatPhotos('> ```js\n> x = 1; // [[photo:1]]\n> ```\n>\n> After.', one, { uuid: () => id });
    ok('a block inside a quote is kept whole too', quoted.text === `> \`\`\`js\n> x = 1; //\n> \`\`\`\n\n[[photo:${id}]]\n\n>\n> After.`, JSON.stringify(quoted.text));
    const listed = chatPhotos.placeChatPhotos('- Step:\n  ```js\n  x = 1 [[photo:1]]\n  ```\n- Next.', one, { uuid: () => id });
    const numbered = chatPhotos.placeChatPhotos('1. ```js\n   x [[photo:1]]\n   ```\n2. Next.', one, { uuid: () => id });
    ok('and one inside a list item, indented or on the item\'s own line',
        listed.text === `- Step:\n  \`\`\`js\n  x = 1\n  \`\`\`\n\n[[photo:${id}]]\n\n- Next.` && numbered.text === `1. \`\`\`js\n   x\n   \`\`\`\n\n[[photo:${id}]]\n\n2. Next.`,
        JSON.stringify([listed.text, numbered.text]));
    // Nested either way round: a quote in a list item, a list item in a quote.
    const nested = ['- > ```js\n  > x = 1; // [[photo:1]]\n  > ```\n  >\n  > After.', '> 1. ~~~\n>    x [[photo:1]]\n>    ~~~\n> 2. After.']
        .map(t => chatPhotos.placeChatPhotos(t, one, { uuid: () => id }).text);
    ok('and one nested in both, either way round',
        nested[0] === `- > \`\`\`js\n  > x = 1; //\n  > \`\`\`\n\n[[photo:${id}]]\n\n  >\n  > After.` && nested[1] === `> 1. ~~~\n>    x\n>    ~~~\n\n[[photo:${id}]]\n\n> 2. After.`,
        JSON.stringify(nested));
    const outside = chatPhotos.placeChatPhotos('```\na\n```\n\nSee:\n\n[[photo:1]]\n\nThat is it.', one, { uuid: () => id });
    ok('one outside a block stays where it was put', outside.text === `\`\`\`\na\n\`\`\`\n\nSee:\n\n[[photo:${id}]]\n\nThat is it.`, JSON.stringify(outside.text));
    // A backtick fence's info string holds no backtick: that line is inline code, no block.
    const span = chatPhotos.placeChatPhotos('```x``` is inline code.\n\n[[photo:1]]\n\nThe caption.', one, { uuid: () => id });
    ok('a line opening with an inline code span starts no block', span.text === `\`\`\`x\`\`\` is inline code.\n\n[[photo:${id}]]\n\nThe caption.`, JSON.stringify(span.text));
    // A lookup row's place: inside a block whose photo moved below it, and inside a marker.
    const raw = 'Code:\n\n```js\nx = 1 [[photo:1]]\ny = 2\n```\n\nAfter.';
    const moved = chatPhotos.placeChatPhotos(raw, one, { uuid: () => id });
    ok('a place inside a block whose photo moved after it maps to the same words', moved.text.slice(moved.mapOffset(raw.indexOf('y = 2'))).startsWith('y = 2'),
        JSON.stringify({ at: moved.mapOffset(raw.indexOf('y = 2')), text: moved.text }));
    const prose = 'A [[photo:1]] B';
    const inProse = chatPhotos.placeChatPhotos(prose, one, { uuid: () => id });
    const mid = inProse.mapOffset(prose.indexOf('[[photo:1]]') + 4);
    const marker = inProse.text.indexOf('[[photo:');
    ok('a place inside a marker maps outside the placed photo', !(mid > marker && mid < marker + `[[photo:${id}]]`.length), JSON.stringify({ mid, text: inProse.text }));
    // Spaces the rewrite drops, before and after a marker, in and out of a block:
    // no offset lands inside the placed photo, and none runs backwards.
    const spaces = ' '.repeat(30);
    const spaced = [
        '```\n[[photo:1]]' + spaces + '\n```\n\nAfter.',
        '```\nx' + spaces + '\n' + spaces + '[[photo:1]]\n\n\n\ny\n```\nAfter.',
        '\n\n\n' + spaces + '\nSee:' + spaces + '\n\n\n\n[[photo:1]]' + spaces + '\n\n\nAfter.  \n\n',
    ].map(t => {
        const p = chatPhotos.placeChatPhotos(t, one, { uuid: () => id });
        const from = p.text.indexOf('[[photo:'), to = from + `[[photo:${id}]]`.length;
        const all = Array.from({ length: t.length + 1 }, (_, o) => p.mapOffset(o));
        return { from, bad: all.findIndex((v, o) => (v > from && v < to) || v > p.text.length || (o > 0 && v < all[o - 1])), after: p.text.slice(p.mapOffset(t.indexOf('After.'))).startsWith('After.') };
    });
    ok('no place maps inside a photo when the spaces around it are dropped', spaced.every(x => x.from >= 0 && x.bad === -1 && x.after), JSON.stringify(spaced));
}
// What stands beside a marker: the line the screen looks for stays a line of its own.
{
    const id = '00000000-0000-4000-8000-00000000000a';
    const two = [{ n: 1, title: 'one' }, { n: 2, title: 'two' }];
    const ids = () => { let k = 0; return () => (k++ ? '00000000-0000-4000-8000-00000000000b' : id); };
    const put = (t) => chatPhotos.placeChatPhotos(t, two, { uuid: ids() });
    const { resolveCitations } = await import('../server/citations.js');
    const sources = [{ n: 1, title: 'Signs', kind: 'document' }];
    const alone = (t) => new RegExp(`(^|\\n)\\[\\[photo:${id}\\]\\](\\n|$)`).test(t);
    const cited = ['The sign.\n\n[[photo:1]]\n[[src:1]] It is red.', 'The sign. [[photo:1]] [[src:1]][[src:1]]\n\nIt is red.', 'The sign.\n\n[[photo:1]] [[src:9]] It is red.', '- [[photo:1]] [[src:1]]\n\nIt is red.']
        .map(t => resolveCitations(put(t).text, sources).text);
    ok('a citation right after a photo leaves the photo alone on its line', cited.every(t => alone(t) && /(^|\n)It is red\./.test(t)), JSON.stringify(cited));
    const raw = 'The sign.\n\n[[photo:1]]\n[[src:1]] It is red.';
    const p = put(raw);
    const at = p.mapOffset(raw.indexOf('It is'));
    ok('and what follows the citation is measured behind the photo', p.text.slice(at).startsWith('It is') && at > p.text.indexOf('[[photo:') && p.text.indexOf('[[src:1]]') < p.text.indexOf('[[photo:'), JSON.stringify(p.text));
    const half = resolveCitations(put('A.\n\n[[photo:1]] [[src:1').text, sources).text;
    ok('a citation cut off after a photo never shows', half === `A.\n\n[[photo:${id}]]`, JSON.stringify(half));
    const words = ['When did it end?\n\n1945.\n\n[[photo:1]]', 'It ended in\n1945.\n[[photo:1]]', 'A.\n\n* * *\n\n[[photo:1]]'].map(t => put(t).text);
    ok('a line of its own above a photo stays', words[0].includes('\n1945.\n') && words[1].includes('\n1945.\n') && words[2].includes('\n* * *\n'), JSON.stringify(words));
    const bare = ['Look here:\n- [[photo:9]]', 'Look here:\n- [ ] [[photo:9]]', 'Look here:\n\n### [[photo:9]]', 'Look here:\n> - [[photo:9]]'].map(t => put(t).text);
    ok('a dropped photo takes its bare list, task, quote or heading marker along', bare.every(t => t === 'Look here:'), JSON.stringify(bare));
    const listed = put('The two birds:\n- [[photo:1]]\n- [[photo:2]]\n\nBoth sing.').text;
    ok('photos in a list leave no lone list marker behind', listed === `The two birds:\n\n[[photo:${id}]]\n\n[[photo:00000000-0000-4000-8000-00000000000b]]\n\nBoth sing.`, JSON.stringify(listed));
    const table = '| Sign | Photo |\n| --- | --- |\n| Give way |  |\n| Stop | none |';
    const tabled = put('Signs:\n\n' + table.replace('|  |', '| [[photo:1]] |') + '\n\nAfter.').text;
    ok('a photo in a table goes after it, the table whole', tabled === `Signs:\n\n${table}\n\n[[photo:${id}]]\n\nAfter.`, JSON.stringify(tabled));
    const kinds = {
        'Signs:\n- [[photo:1]] Stop sign\n- next': `Signs:\n- Stop sign\n\n[[photo:${id}]]\n\n- next`,
        'Signs:\n- **[[photo:1]]**\n\nEnd.': `Signs:\n\n[[photo:${id}]]\n\nEnd.`,
        '1. [[photo:1]] Eiffel Tower\n    - Built 1889\n2. Louvre': `1. Eiffel Tower\n    - Built 1889\n\n[[photo:${id}]]\n\n2. Louvre`,
        '- [[photo:1]] The Nile is\n  the longest river.': `- The Nile is\n  the longest river.\n\n[[photo:${id}]]`,
        '- [[photo:1]]\n    The Nile is long.\n    It floods.': `- The Nile is long.\n    It floods.\n\n[[photo:${id}]]`,
        '- [[photo:1]] Example:\n\n    ```py\n    x = 1\n\n    y = 2\n    ```\n\nAfter.': `- Example:\n\n    \`\`\`py\n    x = 1\n\n    y = 2\n    \`\`\`\n\n[[photo:${id}]]\n\nAfter.`,
        '- [[photo:1]] The Nile\n\n    Para one.\n\n    Para two.\n\n- next': `- The Nile\n\n    Para one.\n\n    Para two.\n\n[[photo:${id}]]\n\n- next`,
        '*   **Stop sign**\n[[photo:1]]\n    *   Eight sides.\n    *   Red.': `*   **Stop sign**\n\n    *   Eight sides.\n    *   Red.\n\n[[photo:${id}]]`,
        '1. Stop\n2. [[photo:1]]\n   - Yield\n3. Go': `1. Stop\n2. - Yield\n\n[[photo:${id}]]\n\n3. Go`,
        '1. [[photo:1]]\n   - Eight sides\n   - Red\n2. Yield': `   - Eight sides\n   - Red\n\n[[photo:${id}]]\n\n2. Yield`,
        '## Signs\n\n- [[photo:1]]\n  - red': `## Signs\n\n  - red\n\n[[photo:${id}]]`,
        'Signs:\n- [[photo:1]]\n  - red\n  - white': `Signs:\n\n  - red\n  - white\n\n[[photo:${id}]]`,
        'Signs:\n- [[photo:1]] [[photo:9]]\n  [[photo:9]]\n  A red octagon.': `Signs:\n- A red octagon.\n\n[[photo:${id}]]`,
        '- Birds\n    - a tit [[photo:1]]\n    - a finch\n\nEnd.': `- Birds\n    - a tit\n    - a finch\n\n[[photo:${id}]]\n\nEnd.`,
        '- Birds\n  - a tit [[photo:1]]\n  - a finch': `- Birds\n  - a tit\n\n[[photo:${id}]]\n\n  - a finch`,
        '- [[photo:1]] Code\n  ```\nx = 1\n\ny = 2\n  ```\n- next': `- Code\n  \`\`\`\nx = 1\n\ny = 2\n  \`\`\`\n\n[[photo:${id}]]\n\n- next`,
        '- [[photo:1]] The Nile is long [[src:1': `- The Nile is long\n\n[[photo:${id}]]`,
        'It was finished in\n1889. [[photo:1]]': `It was finished in\n1889.\n\n[[photo:${id}]]`,
    };
    const got = Object.keys(kinds).map(t => put(t).text);
    const ordered = '1. Warning signs [[photo:1]]\n   - Curve [[photo:2]]\n   - Slippery road\n2. Mandatory signs';
    const inOrder = chatPhotos.placeChatPhotos(ordered, two, { uuid: ids() }).text;
    const each = chatPhotos.placeChatPhotos('1. Warning signs:\n   - **Curve** ahead\n     [[photo:1]]\n   - **Slippery** road\n     [[photo:2]]\n2. Mandatory signs', two, { uuid: ids() }).text;
    ok('a photo indented under a point stays with that point', each.indexOf('Curve') < each.indexOf(id) && each.indexOf(id) < each.indexOf('Slippery') && each.indexOf('Slippery') < each.indexOf('00000000000b'), JSON.stringify(each));
    ok('photos keep the order the answer names them in', inOrder.indexOf(id) > 0 && inOrder.indexOf(id) < inOrder.indexOf('00000000000b'), JSON.stringify(inOrder));
    ok('a caption behind a photo keeps its list item, emphasis around one goes, a year stays', got.every((t, i) => t === Object.values(kinds)[i]), JSON.stringify(got));
    const citedFirst = resolveCitations(put('Signs:\n- [[src:1]] [[photo:1]]\n- next').text, sources);
    ok('a citation in front of a photo in a list still counts', citedFirst.cited.length === 1 && alone(citedFirst.text), JSON.stringify(citedFirst));
    const citedAlone = resolveCitations(put('Signs:\n- [[photo:1]] [[src:1]]\n  A red octagon.').text, sources).text;
    ok('nor does a citation alone beside the photo leave a lone dash', citedAlone.startsWith('Signs:\n- A red octagon.\n\n[[photo:'), JSON.stringify(citedAlone));
    const dashed = ['[[src:1]] - [[photo:1]]', 'Signs:\n[[src:1]] - [[photo:1]]\n\nNext.', '[[src:1]] 1. [[photo:1]]'].map(t => { try { return put(t).text; } catch (e) { return e.message; } });
    ok('a citation, a dash and a photo on one line are stored, the citation kept', dashed.every(t => t.includes('[[src:1]]') && t.includes(`\n\n[[photo:${id}]]`)), JSON.stringify(dashed));
    const under = ['| a |\n|---|\n| 1 |\n## Next\nText [[photo:1]]\n## Last\nmore', '| a |\n|---|\n| 1 |\n- [[photo:1]]\n- more'].map(t => put(t).text);
    ok('a heading or list right under a table is not part of it', under[0].includes(`Text\n\n[[photo:${id}]]\n\n## Last`) && under[1] === `| a |\n|---|\n| 1 |\n\n[[photo:${id}]]\n\n- more`, JSON.stringify(under));
    const slow = performance.now();
    for (const t of ['#'.repeat(20000), '- '.repeat(20000), '> '.repeat(20000), '_'.repeat(20000), '|-'.repeat(20000), '[[photo:1]] '.repeat(2000), '- a\n'.repeat(4000), '\n'.repeat(20000)]) put(`${t}x [[photo:1]]`);
    ok('long runs of markup are placed quickly', performance.now() - slow < 5000, `${Math.round(performance.now() - slow)} ms`);
    const windows = put(table.replace('|  |', '| [[photo:1]] |').replace(/\n/g, '\r\n')).text;
    ok('and one with Windows line ends', /\| Stop \| none \|\s+\[\[photo:/.test(windows), JSON.stringify(windows));
    const codeUnder = '```\nx = 1\n\ny = 2\n```';
    const both = put(`${table.replace('|  |', '| [[photo:1]] |')}\n${codeUnder}`).text;
    ok('a code block right under the table stays whole', both.includes(codeUnder), JSON.stringify(both));
    const code = '```py\na = 1  \n\n\n\nb = 2\n```';
    const kept = put(`${code}\n\nOne line  \nand the next.\n\n[[photo:1]]`).text;
    ok('a code block and a line break elsewhere in the answer stay as written', kept === `${code}\n\nOne line  \nand the next.\n\n[[photo:${id}]]`, JSON.stringify(kept));
}
// A read that fails after the first bytes went ends the response, cut short, never left hanging.
{
    const mid = join(scratch, 'mid.bin');
    writeFileSync(mid, Buffer.alloc(4 * 1024 * 1024, 7));
    // Takes the first chunk and no more, so the read is still going when it fails.
    const res = new Writable({ highWaterMark: 1, write(_chunk, _enc, _done) { /* slow reader */ } });
    Object.assign(res, { headersSent: true, status: () => res });
    const file = streamFile(mid, res);
    await sleep(30);
    const going = !res.destroyed && !res.writableFinished;
    file.emit('error', new Error('read failed'));
    await sleep(10);
    ok('a file that fails mid-read ends its response', going && res.destroyed, JSON.stringify({ going, destroyed: res.destroyed }));
}
// A photo or attachment the browser stops reading closes its file.
{
    const big = join(scratch, 'big.bin');
    writeFileSync(big, Buffer.alloc(4 * 1024 * 1024, 7));
    const res = new Writable({ highWaterMark: 1, write(_chunk, _enc, _done) { /* never drains: a reader that went */ } });
    Object.assign(res, { headersSent: true, status: () => res });
    const file = streamFile(big, res);
    await sleep(30);
    const openBefore = !file.destroyed;
    res.destroy();
    await sleep(30);
    ok('a file whose reader goes away is closed', openBefore && file.destroyed, JSON.stringify({ openBefore, destroyed: file.destroyed }));
}
// A conversation outlives its course and topic: its photos stay until it is deleted.
{
    const still = db.prepare('SELECT p.uuid, p.conversation_id FROM chat_photos p JOIN chat_messages m ON m.id = p.message_id WHERE m.project_id IS NULL AND m.node_id IS NULL LIMIT 1').get();
    const course = Number(db.prepare("INSERT INTO projects (name) VALUES ('Signs for a while')").run().lastInsertRowid);
    const page = Number(db.prepare("INSERT INTO nodes (project_id, title) VALUES (?, 'Give way')").run(course).lastInsertRowid);
    db.prepare('UPDATE chat_conversations SET node_id = ? WHERE id = ?').run(page, still?.conversation_id);
    const bin = await fetch(`${base}/api/projects/${course}`, { method: 'DELETE' });
    const purge = await fetch(`${base}/api/deleted/projects/${course}`, { method: 'DELETE' });
    const served = still && await fetch(`${base}/api/ai/photos/${still.uuid}`);
    await served?.arrayBuffer();
    ok('a conversation opened on a course removed for good keeps its photos', !!still && bin.status === 200 && purge.status === 200
        && !!db.prepare('SELECT 1 FROM chat_photos WHERE uuid = ?').get(still.uuid) && served.status === 200,
        JSON.stringify({ still: !!still, bin: bin.status, purge: purge.status, served: served?.status }));
}
// An older chat whose messages name their course (ON DELETE CASCADE) goes with it, and its photos at once.
const gone = Number(db.prepare("INSERT INTO projects (name) VALUES ('Road signs')").run().lastInsertRowid);
db.prepare('UPDATE chat_messages SET project_id = ? WHERE id = ?').run(gone, left.message_id);
const binned = await fetch(`${base}/api/projects/${gone}`, { method: 'DELETE' });
const removed = await fetch(`${base}/api/deleted/projects/${gone}`, { method: 'DELETE' });
ok('an older chat tied to its course goes with it, its photos at once', binned.status === 200 && removed.status === 200 && !db.prepare('SELECT 1 FROM chat_photos WHERE uuid = ?').get(left.uuid),
    JSON.stringify({ binned: binned.status, removed: removed.status }));

// An endpoint that refuses the photos a lookup attached: the turn is answered
// again without pictures, its lookups run over, and the answer keeps its photo.
setSetting.run('ai_web_search', 'on');
setModel('stub-vision');
script.query = 'Dutch give way sign';
script.answer = 'Here it is.\n\n[[photo:1]]';
script.refusePictures = true;
r = await ask('Show me the give way sign.');
script.refusePictures = false;
const retried = lastAnswer(r.conversationId);
ok('a refused photo is answered again without pictures, the photo still placed', r.status === 200 && !r.done.error && /\[\[photo:[0-9a-f-]{36}\]\]/.test(retried?.content || '')
    && !!db.prepare('SELECT 1 FROM chat_photos WHERE message_id = ?').get(retried?.id), JSON.stringify({ done: r.done, content: retried?.content }));
const retryTool = textOf((chatCalls().at(-1)?.messages || []).find(m => m.role === 'tool')?.content);
ok('the retry is shown its photos afresh, by number, not as already listed', /Photo 1:/.test(retryTool) && !/Already listed/.test(retryTool), retryTool);
ok('the retry was not shown a picture', chatCalls().some(b => (b.messages || []).some(m => Array.isArray(m.content) && m.content.some(c => c.type === 'image_url')))
    && !chatCalls().at(-1).messages.some(m => Array.isArray(m.content) && m.content.some(c => c.type === 'image_url')), '');

// The same refusal once the model has reasoned and written a lead-in: its
// endpoint is not remembered yet, so another model name asks afresh.
setModel('stub-vision-b');
script.leadIn = 'Let me find a photo.';
script.reasoning = 'A photo would help here.';
script.refusePictures = true;
r = await ask('Show me the give way sign, please.');
const afterLeadIn = lastAnswer(r.conversationId);
ok('a refusal after a lead-in is answered too, without the lead-in twice', r.status === 200 && !r.done.error && /^Here it is\.\n\n\[\[photo:[0-9a-f-]{36}\]\]$/.test((afterLeadIn?.content || '').replace(/^Let me find a photo\.\s*/, ''))
    && (String(afterLeadIn?.content).match(/Let me find/g) || []).length <= 1, JSON.stringify({ done: r.done, content: afterLeadIn?.content }));
r = await ask('And once more?');
ok('and the endpoint is remembered: the next turn sends it no picture', chatCalls().length > 0 && !chatCalls().some(b => (b.messages || []).some(m => Array.isArray(m.content) && m.content.some(c => c.type === 'image_url'))), '');
// What the screen builds up from the frames is what gets stored.
setModel('stub-vision-c');
r = await ask('The give way sign again, please.');
const live = r.frames.filter(f => typeof f.chunk === 'string').map(f => f.chunk).join('');
ok('the answer grows on screen as it is stored, the lead-in once and a paragraph of its own', live === 'Let me find a photo.\n\nHere it is.\n\n[[photo:1]]'
    && /^Let me find a photo\.\n\nHere it is\.\n\n\[\[photo:[0-9a-f-]{36}\]\]$/.test(lastAnswer(r.conversationId)?.content || ''), JSON.stringify({ live, stored: lastAnswer(r.conversationId)?.content }));
// A setting named beside that lookup was written with a photo's description in
// front of the model: the retry forgets the lookup, not that it was read.
setModel('stub-vision-held');
const [leadInWas, queryWas, refusedWas] = [script.leadIn, script.query, refusals];
script.lookOnce = true;
script.leadIn = 'Dark it is.\n\n[[set:theme:dark]]';
r = await ask('Dark', { picked: true });
ok('a setting written before a photo was refused still waits for a press', refusals === refusedWas + 1 && r.done.content?.includes('[[set:theme:dark]]') && r.done.settingsBefore?.held === true, JSON.stringify({ refusals, done: r.done }));
script.lookOnce = false;
[script.leadIn, script.query] = [leadInWas, queryWas];
// The retry fails too: the question and what was shown stay.
setModel('stub-vision-d');
refusals = 0;
script.failAfterRefusal = true;
r = await ask('And the stop sign?');
ok('a retry that fails keeps the question and what was shown', !!r.frames.find(f => f.error) && lastAnswer(r.conversationId)?.content === 'Let me find a photo.'
    && !!db.prepare("SELECT 1 FROM chat_messages WHERE conversation_id = ? AND role = 'user'").get(r.conversationId), JSON.stringify(lastAnswer(r.conversationId)));
script.failAfterRefusal = false;
script.refusePictures = false;
// An error that only mentions pictures, after the answer began, is no refusal.
setModel('stub-vision-e');
script.dieAfterTool = true;
r = await ask('And the yield sign?');
const toolRoundsRun = chatCalls().filter(b => !(b.messages || []).some(m => m.role === 'tool')).length;
ok('a broken-off answer is not answered again over a word in the error', !!r.frames.find(f => f.error) && toolRoundsRun === 1 && lastAnswer(r.conversationId)?.content === 'Let me find a photo.', JSON.stringify({ toolRoundsRun, content: lastAnswer(r.conversationId)?.content }));
script.dieAfterTool = false;
script.leadIn = '';
script.reasoning = '';
setModel('stub-vision');

server.close();
stub.close();

// ---- 9. the client ---------------------------------------------------------------
section('9. the client');
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const cacheRoot = join(repoRoot, 'node_modules', '.cache');
mkdirSync(cacheRoot, { recursive: true });
const cacheDir = mkdtempSync(join(cacheRoot, 'chat-photos-gates-'));
process.once('exit', () => rmSync(cacheDir, { recursive: true, force: true }));
const stubs = {
    i18n: "export const useTranslation = () => ({ t: (k, o) => o ? k.replace(/{{(\\w+)}}/g, (_, n) => String(o[n])) : k }); export const Trans = () => null; export const initReactI18next = { type: '3rdParty', init() {} };",
    store: "export const THEME_IDS=['light','dark'];export const THEME_CHOICES=['light','dark','system'];export const MIN_UI_SCALE=80;export const MAX_UI_SCALE=160;export const useStore = () => ({});",
};
const bundle = join(cacheDir, 'client.cjs');
let client = null;
try {
    await esbuild.build({
        stdin: {
            contents: "export { readableAnswer } from './src/utils/answerText.ts'; export * from './src/utils/chatPhotos.ts'; export { ChatPhotoFigure } from './src/components/ChatPhoto.tsx';",
            resolveDir: repoRoot, loader: 'ts',
        },
        bundle: true, format: 'cjs', platform: 'node', outfile: bundle, jsx: 'automatic', packages: 'external', logLevel: 'silent',
        plugins: [{
            name: 'stubs',
            setup(b) {
                b.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
                b.onResolve({ filter: /\/store$/ }, () => ({ path: 'store', namespace: 'stub' }));
                b.onLoad({ filter: /.*/, namespace: 'stub' }, a => ({ contents: stubs[a.path], loader: 'js', resolveDir: repoRoot }));
            },
        }],
    });
    client = require(bundle);
} catch (e) {
    ok('the client half builds', false, e.message);
}
if (client) {
    const storedText = 'The sign.\n\n[[photo:0f4c5e8a-1b2c-4d3e-8f9a-0b1c2d3e4f5a]]\n\nOn the road.';
    const copied = client.readableAnswer(storedText);
    ok('Copy and Read aloud drop a stored photo\'s line', copied === 'The sign.\n\nOn the road.', JSON.stringify(copied));
    ok('a number not yet resolved never shows', client.readableAnswer('The sign.\n\n[[photo:2]]\n\nMore.') === 'The sign.\n\nMore.');
    ok('nor one still arriving', client.withoutPhotoDrafts('The sign.\n\n[[pho', true) === 'The sign.\n\n' && client.withoutPhotoDrafts('The sign.\n\n[[photo:1', true) === 'The sign.\n\n');
    const breaks = ['1,2,30,40|a\n|1,2,30,50|c', '1,2,30,40|a\n', '1,2,30,40|a| \n1,2,30,50|c', '1,2,30,40|\r\na', '1,2,30,40\n|a', 'Give way\nsign|\n1,2,30,40|a', 'Sign\n|\n1,2,30,40|\na\n'];
    const tail = performance.now();
    for (const w of [' ', '\n']) for (const m of ['[[photo:', '[[photo:1', '[[photo:1|a']) client.withoutPhotoDrafts(m + w.repeat(20000) + 'x', true);
    ok('nor do thousands of spaces in one hold the page', performance.now() - tail < 500, `${Math.round(performance.now() - tail)} ms`);
    const side = client.withoutPhotoDrafts('Two: [[photo:1|Sign]] [[photo:2|Street [[src:1]]]] [[photo:3]] end');
    ok('markers side by side all go, one with a citation in its name too', !/photo|\[\[/.test(side) && /^Two: ?end$/.test(side), JSON.stringify(side));
    const inline = ['Before [[photo:1]] after', 'Before [[photo:1]]\nafter', 'See it [[photo:1|Sign]].', 'One [[photo:1]] two [[photo:2]] three'].map(s => client.withoutPhotoDrafts(s, true));
    ok('one inside a sentence never joins the words around it', JSON.stringify(inline) === JSON.stringify(['Before after', 'Before\nafter', 'See it.', 'One two three']), JSON.stringify(inline));
    ok('nor does one whose citation is still arriving show', client.withoutPhotoDrafts('Two:\n\n[[photo:1|Street [[src:', true) === 'Two:\n\n');
    ok('a marker broken over lines never shows while the answer arrives', breaks.every(b => client.withoutPhotoDrafts(`See:\n\n[[photo:1|${b}]]\n\nIt drums.`) === 'See:\n\nIt drums.'), JSON.stringify(breaks.map(b => client.withoutPhotoDrafts(`See:\n\n[[photo:1|${b}]]\n\nIt drums.`))));
    ok('a finished stored marker is not a draft', client.withoutPhotoDrafts(storedText, false) === storedText);
    // The server reads any digits ("0001" is photo 1): so does the screen while the answer arrives.
    ok('a number written with leading zeros never shows either', client.withoutPhotoDrafts('The sign.\n\n[[photo:0001]]\n\nMore.', true) === 'The sign.\n\nMore.'
        && client.withoutPhotoDrafts('The sign.\n\n[[photo:0001', true) === 'The sign.\n\n', JSON.stringify(client.withoutPhotoDrafts('The sign.\n\n[[photo:0001]]\n\nMore.', true)));
    const { renderToStaticMarkup } = require('react-dom/server');
    const React = require('react');
    const photo = { uuid: KEPT_UUID, src: `/api/ai/photos/${KEPT_UUID}`, title: 'Haaientanden Utrecht', width: 960, height: 600,
        author: 'Ann Lee', licence: 'CC BY-SA 4.0', licenceUrl: 'https://creativecommons.org/licenses/by-sa/4.0', sourceUrl: 'https://commons.wikimedia.org/wiki/File:Haaientanden_Utrecht.jpg' };
    const html = renderToStaticMarkup(React.createElement(client.ChatPhotoFigure, { photo }));
    ok('the photo is drawn from the app\'s own address, never the archive\'s', html.includes(`src="/api/ai/photos/${KEPT_UUID}"`) && !/src="https?:/.test(html), html.slice(0, 300));
    ok('no credit is written under it: a press opens it with the credit (photo-viewer-gates)', !/Ann Lee|CC BY|Wikimedia|<figcaption|<a /.test(html) && /aria-haspopup="dialog"/.test(html), html);
    const boxed = renderToStaticMarkup(React.createElement(client.ChatPhotoFigure, { photo: { ...photo, marks: [{ box: [0.1, 0.2, 0.4, 0.5], label: 'shark teeth' }] } }));
    ok('a part the answer pointed at is boxed on it, and named for a screen reader', /data-marked-box/.test(boxed) && />shark teeth</.test(boxed) && /alt="[^"]*shark teeth"/.test(boxed), boxed);
    ok('nor one whose parts run over two lines, whole or arriving', client.withoutPhotoDrafts('The sign.\n\n[[photo:1|1,2,30,40|a|\n5,6,70,80|b [c]]]\n\nMore.', true) === 'The sign.\n\nMore.'
        && client.withoutPhotoDrafts('The sign.\n\n[[photo:1|1,2,30,40|a|\n5,6', true) === 'The sign.\n\n');
    ok('a number still arriving with its boxes never shows', client.withoutPhotoDrafts('The sign.\n\n[[photo:1|100,200,3', true) === 'The sign.\n\n'
        && client.withoutPhotoDrafts('The sign.\n\n[[photo:1|100,200,300,400|red [top] patch]', true) === 'The sign.\n\n'
        && client.withoutPhotoDrafts('The sign.\n\n[[photo:1|100,200,300,400|red patch]]\n\nMore.') === 'The sign.\n\nMore.');
    const unsafe = renderToStaticMarkup(React.createElement(client.ChatPhotoFigure, { photo: { ...photo, src: 'https://evil.example/x.jpg', sourceUrl: 'javascript:alert(1)' } }));
    ok('an address that is not the app\'s draws nothing, and an unsafe link is not linked', !unsafe.includes('evil.example') && !unsafe.includes('javascript:'), unsafe);
}

// ---- 10. SECURITY.md -----------------------------------------------------------------
section('10. SECURITY.md');
const security = readFileSync(new URL('../docs/SECURITY.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
{
    // The outbound list and the section both put the archive under the switch.
    const outbound = security.split('\n').find(l => l.includes('`find_photos`') && /only while/i.test(l)) || '';
    const part = security.slice(security.indexOf("## Photos in the assistant's answers"));
    const section = part.slice(0, part.indexOf('\n## ', 1) > 0 ? part.indexOf('\n## ', 1) : undefined).replace(/\s+/g, ' ');
    ok('the outbound list names the assistant\'s photo lookup only while web search is on', /only while \(e\) is on/.test(outbound), outbound);
    ok('its section says the archive is searched only while web search is on, and nothing is sent with it off',
        /Only while "Let answers use the web" is on does it also search Wikimedia Commons/.test(section) && /With the switch off, no connection is made/.test(section), '');
    ok('and that a conversation\'s photos go when the conversation does, not with its course',
        /photos stay with it until the conversation itself is deleted/.test(section) && !/so does removing for good/.test(section), '');
}

try { db.close(); } catch { /* closed */ }
rmSync(scratch, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
