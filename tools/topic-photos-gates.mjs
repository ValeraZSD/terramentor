// tools/topic-photos-gates.mjs — photos for topics learned by sight.
//
// Run:  node tools/topic-photos-gates.mjs [--server <dir>]
//
// A course about telling things apart by their look (buildings, species,
// artworks) used to get topics whose descriptions promised "a picture quiz",
// and no picture anywhere. Now the app finds real photos in Wikimedia Commons
// after the outline is written, keeps only freely licensed ones with their
// credit, stores them in the library, and the lesson writer places them by
// number. This asserts, against the REAL routes on a scratch library, a stub
// model on loopback and a stub photo archive (nothing billed, nothing leaves
// the machine), that:
//
//   1. the licence and shape filter keeps CC0, public domain, CC BY and
//      CC BY-SA photos of a sensible size and shape, and drops non-commercial,
//      no-derivatives, GFDL-only, non-free and restricted files, a CC BY file
//      with no author, a drawing the archive has not rendered as a PNG, thin
//      panoramas, tiny files and any address off the archive's two hosts;
//   2. a course created with the setting on (its default) finds photos for
//      the topics the model calls "by sight" and none for the rest: one
//      request at a time, an identifying User-Agent, only the archive's two
//      hosts, the standard 960 px width, never an address a model wrote;
//   3. every kept photo carries its author, licence and source page from the
//      archive, its file is in the library's media store for that course and
//      is served by the app, and the topic route returns them;
//   4. the activity log records the run with numbers only;
//   5. the lesson writer is given the photos by number and no address, a
//      topic with none is told not to point at pictures, any other topic's
//      prompt is unchanged; `[[photo:N]]` is stored as the photo's id, a
//      number not offered and an image the model wrote are dropped, and the
//      lesson card carries the photos with their credit;
//   7. both exports carry the credit, a bundle carries the files, and a
//      bundle imported again has its photos back;
//   8. a 429 is retried once and then the run stops, logged;
//      (section 29: a search the archive is too full for costs that example
//      its turn only; it is asked about again after the others, with growing
//      pauses, and what is still missing is looked for later by itself, three
//      times at most; the task, the topic and the page say the archive is busy);
//   9. with the setting off, creation asks the archive nothing and the model
//      no photo question; the setting is in the client's registry;
//  10. SECURITY.md names both hosts;
//  13. a photo past the 4 MB cap is dropped and its stream is not read past
//      the cap, with or without an announced length;
//  14. a run whose task cannot be registered returns instead of throwing
//      into course creation, and leaves nothing pending or marked running;
//  15. a course file's licence link must be a creativecommons.org deed and
//      its source a Commons file page (no other host, port, path, user name
//      or a link over 600 characters);
//  16. Look again on a topic while the course's run goes on is answered
//      "pending" and searched by a run of its own right after;
//  17. an imported photo naming a sound, a GIF or a file over 4 MB is not
//      kept as a photo and carries no credit;
//  23. a course made without photos gets them from its page (refused with
//      AI off, one run at a time, whatever creation's setting says), and a
//      sign comes as its drawing: only the archive's PNG rendering is
//      fetched, never the SVG, and it is kept laid on white;
//  24. a course longer than one plan call is asked about in slices to its
//      last topic, and an example one slice listed is not listed again;
//  25. a run where no search reached the archive ends failed and is offered
//      again; pressed again, it searches what the first run planned;
//  26. a lesson of several parts shows each photo in the part that teaches
//      what it shows, placed once before part 1 is written (part 1 does not
//      take them all; a photo found later goes to a part still to write; an
//      unusable answer spreads them in order); a part written again keeps
//      its photos, and a part's card shows none a later part waits for;
//  27. a model that sees (the catalogue lists it as taking images) marks each
//      photo with at most three boxes, ovals or arrows, each named, written in
//      thousandths and kept in fractions; a second look is shown the photo with
//      the marks drawn on it, and a mark it rejects or gives no verdict on is
//      never kept, nor one named after the whole subject; an answer that
//      cannot be read leaves the photo for the next run, which marks it
//      without searching again; a run the archive stops marks nothing; a
//      photo found again is marked afresh; the prompt names no subject and
//      asks for the course's language; a model that reads text only, or one
//      nothing is known about, is never asked; a course file carries the
//      marks with the models that placed and checked them, and an imported
//      one is held to the same shape; a photo whose call failed
//      waits behind the ones not tried; one course's marks hold up no other
//      course's search, and two courses' marks never run at once;
//  28. the marks layer keeps every label inside the photo at phone and wide
//      sizes, and draws the same in a page written right to left.
// Along the way: a model the catalogue only LISTS as seeing images is never
// sent a photo by an unattended run; a busy run's task reads failed; a kept
// or imported photo's file carries the course's words as its description.
//
// `--server <dir>` runs the same cases against another copy of server/ (the
// pre-change code, e.g. `git archive origin/main server src docs/SECURITY.md | tar -x -C temp/head`:
// the gate reads SECURITY.md and src/ beside it);
// that code is expected to FAIL.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const SERVER_DIR = argOf('--server') ? resolve(argOf('--server')) : null;
const B = SERVER_DIR ? pathToFileURL(SERVER_DIR + '/').href : new URL('../server/', import.meta.url).href;

const scratch = mkdtempSync(join(tmpdir(), 'topic-photos-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};
const section = (s) => console.log(`\n=== ${s} ===`);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---- the stub model -------------------------------------------------------------
const TOPICS = [
    { title: 'Chinese palace halls', description: 'How the halls of an imperial palace are laid out and roofed.' },
    { title: 'Korean temple roofs', description: 'The roof lines of Korean Buddhist temples.' },
    { title: 'Why roofs curve: the history', description: 'Where the curved roof came from and how it spread.' },
];
const kindOf = (system) => system.includes('You mark a photo for a lesson') ? 'photo_marks'
    : /^Is this a (photograph|clear drawing) of /.test(system) ? 'photo_look'
    : system.includes('You check marks drawn on a photo') ? 'photo_mark_check'
    : system.includes('You decide what shape a new course takes') ? 'shape'
    : /SHORT COURSE/.test(system) ? 'short'
        : system.includes('learned BY SIGHT') ? 'photo_plan'
            : system.includes('You pick photos for a lesson') ? 'photo_choice'
                : system.includes('curriculum designer') ? 'outline'
                    : system.includes('writing ONE segment') ? 'lesson'
                        // Which part of a lesson shows each photo (section 26).
                        : /"parts"/.test(system) && /photo/i.test(system) && !/question/i.test(system) ? 'photo_parts'
                            : 'other';
const LESSON = `An imperial hall is read from its roof first. The Hall of Supreme Harmony carries a double-eaved hip roof, the highest rank a building could hold, with yellow glazed tiles that only the emperor's buildings used.

[[photo:1]]

Look at the two eaves stacked one above the other and the gentle upward sweep at each corner. Count the small figures on the ridge ends too: their number tells the hall's rank.

![a hall](https://evil.example/c.jpg)

[[photo:5]]

Compare that with a temple hall, whose roof is lower and plainer and which sits on a far smaller platform than the palace hall does.`;
let calls = [];
// Every prompt for a part of a lesson. The feed writes ahead on its own, so a
// topic's lesson may be asked for before a check does, or beside it.
const lessonPrompts = [];
const promptFor = (topic, part) => lessonPrompts.findLast(c => c.topic === topic && c.part === part)?.system || '';
/** Section 27: how often "stub-slowcat"'s catalogue entry was asked for. */
let slowProbes = 0;
/** Section 26: the lesson writer's answer as a function of its system prompt,
 *  and the answer to "which part shows each photo" (null: by what each shows;
 *  a function of the user prompt may return null too, or `FAIL_CALL`: the
 *  call fails with an error no retry fixes). */
let lessonReply = null;
let partsReply = null;
const FAIL_CALL = Symbol('fail');
/** The photos a "which part" call lists, as the stub reads them. */
const listedPhotos = (user) => (String(user).split(/^PHOTOS\b.*$/m)[1] || '').split('\n').filter(l => /^\d+\. /.test(l));
/** When set, the stub's whole answer to a photo plan (section 19), or a
 *  function of the plan's user prompt that returns it (section 24). */
let planReply = null;
/** Runs while the model is answering the photo plan (section 20 deletes a topic there). */
let onPlan = null;
/** Section 20's chooser answer; null makes the chooser fail. */
let choiceReply;
/** Section 27: the marks a model places on a photo, and the second look's
 *  verdicts on them, each a function of the call's words; null answers none. */
let markReply = null;
let checkReply = null;
/** ...and, when set, what a marking call waits for before it is answered. */
let markHold = null;
/** ...and, when set, the status it is refused with: no answer comes back at all. */
let markDown = 0;
/** A marking answer that says nothing of the photo's subject or of whether a
 *  mark is needed gets both here: a subject that fills the photo, marks that are. */
const withSubject = (text, user) => {
    const said = /^LOOK AT: (.*)$/m.exec(user)?.[1];
    const line = said?.length > 20 ? said.slice(0, 60).replace(/\S+$/, '').trim() : said;
    let reply;
    try { reply = JSON.parse(text); } catch { return text; }
    if (!Array.isArray(reply?.marks) || !reply.marks.length) return text;
    const unit = reply.marks.every(m => [m.right, m.bottom, m.x, m.y].every(n => n == null || n <= 1)) ? 1 : 1000;
    return JSON.stringify({
        subject: { left: 0.05 * unit, top: 0.05 * unit, right: 0.95 * unit, bottom: 0.95 * unit }, ...reply,
        // ...and that the lesson's line names each part, in the first words of it (a short line whole).
        marks: reply.marks.map(m => ({ needed: true, words: line, ...m })),
    });
};
const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', async () => {
        if (req.url.endsWith('/models')) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
        }
        // The catalogue says the model takes images ('listed'), as OpenRouter's
        // does: enough for a photo the learner sends, not for an unattended run.
        // Section 27: "stub-blind" reads text only, "stub-nocat" has no entry.
        if (/\/models\/stub-blind\/endpoints$/.test(req.url)) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: { architecture: { input_modalities: ['text'] } } }));
        }
        if (/\/models\/stub-nocat\/endpoints$/.test(req.url)) {
            res.writeHead(404, { 'content-type': 'application/json' });
            return res.end('{"error":"no such model"}');
        }
        // "stub-slowcat": a catalogue that answers only after the probe gave up.
        if (/\/models\/stub-slowcat\/endpoints$/.test(req.url)) {
            slowProbes += 1;
            setTimeout(() => { if (!res.destroyed) res.writeHead(404).end(); }, 20_000).unref();
            return;
        }
        if (/\/models\/.+\/endpoints$/.test(req.url)) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: { architecture: { input_modalities: ['text', 'image'] } } }));
        }
        const body = JSON.parse(raw || '{}');
        // The same stub as an Ollama server, whose word on a model is its own:
        // it sees, so a search looks at each photo before it keeps it.
        if (req.url === '/api/show') {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ capabilities: ['completion', 'vision'] }));
        }
        const msgs = body.messages || [];
        const system = msgs.find(m => m.role === 'system')?.content || '';
        // A picture call carries its words beside the picture, in the user's message.
        const textOf = (c) => (Array.isArray(c) ? c.filter(p => p?.type === 'text').map(p => p.text).join('\n') : String(c ?? ''));
        const user = msgs.filter(m => m.role === 'user').map(m => textOf(m.content)).join('\n');
        const kind = kindOf(system || user);
        const picture = JSON.stringify(msgs).match(/data:image\/[a-z]+;base64,([A-Za-z0-9+/=]+)/)?.[1] ?? null;
        if (kind === 'lesson') lessonPrompts.push({ topic: user.split('\n')[0].replace(/^Topic: /, ''), part: Number(/^You are writing Part (\d+) of /m.exec(user)?.[1]), system });
        calls.push({ kind, system, user, image: JSON.stringify(msgs).includes('image_url'), picture });
        let content = null;
        if (kind === 'photo_marks' && markHold) await markHold;
        if (kind === 'photo_marks' && markDown) {
            res.writeHead(markDown, { 'content-type': 'application/json' });
            return res.end('{"error":{"message":"refused"}}');
        }
        if (kind === 'photo_look') content = '{"ok": true}';
        if (kind === 'photo_marks') content = markReply ? withSubject(markReply(user), user) : '{"marks": []}';
        else if (kind === 'photo_mark_check') content = checkReply ? checkReply(user) : '{"marks": []}';
        else if (kind === 'shape') content = '{"shape": "short"}';
        else if (kind === 'short') {
            content = JSON.stringify({
                name: 'Telling East Asian buildings apart',
                description: 'Recognise Chinese and Korean buildings by their roofs and halls.',
                topics: TOPICS.map((t, i) => ({ ...t, sections: [Math.min(i + 1, 3)] })),
            });
        } else if (kind === 'photo_plan' && planReply) {
            content = JSON.stringify(typeof planReply === 'function' ? planReply(user) : planReply);
        } else if (kind === 'photo_plan') {
            onPlan?.();
            content = JSON.stringify({ topics: [
                { topic: 1, examples: [
                    { name: 'Hall of Supreme Harmony', search: 'Hall of Supreme Harmony Forbidden City', shows: 'The double-eaved hip roof and the marble terrace.', answer: 'hall of supreme harmony' },
                    { name: 'Daibutsuden https://evil.example/pic.jpg', search: 'Todai-ji Daibutsuden', shows: 'A wooden hall on a huge scale.', answer: 'Temple hall' },
                ] },
                { topic: 2, examples: [
                    { name: 'Bulguksa', search: 'Bulguksa temple', shows: 'The roof lines over the stone terraces.', answer: '  temple   HALL ' },
                    // Listed under topic 1 already.
                    { name: 'The Hall of Supreme Harmony', search: 'Hall of Supreme Harmony Forbidden City', shows: 'Again.', answer: 'Palace hall' },
                ] },
                { topic: 9, examples: [{ name: 'Nowhere', search: 'Nowhere at all', shows: '' }] },
            ] });
        } else if (kind === 'photo_choice' && choiceReply !== undefined) {
            content = choiceReply;
        } else if (kind === 'photo_choice') {
            content = JSON.stringify({ picks: [
                { example: 1, candidates: [1] },
                { example: 2, candidates: ['https://evil.example/b.jpg', 7, 1] },
            ] });
        } else if (kind === 'outline') {
            content = JSON.stringify({ parts: [{ title: 'Reading a hall by its roof', focus: 'The roof tells the rank.' }] });
        } else if (kind === 'lesson') content = lessonReply ? lessonReply(system) : LESSON;
        else if (kind === 'photo_parts') {
            const own = typeof partsReply === 'function' ? partsReply(user) : partsReply;
            // By what each photo shows, as a model reading the parts' focus would.
            if (own !== FAIL_CALL) content = own ?? JSON.stringify({ parts: listedPhotos(user).map(l => (/hall/i.test(l) ? 1 : /tower|pagoda/i.test(l) ? 2 : 3)) });
        }
        if (content == null) {
            res.writeHead(400, { 'content-type': 'application/json' });
            return res.end('{"error":{"message":"stub: not part of this gate"}}');
        }
        if (req.url === '/api/chat') {
            res.writeHead(200, { 'content-type': 'application/x-ndjson' });
            return res.end(`${JSON.stringify({ model: 'stub-model', created_at: new Date().toISOString(), done: true, done_reason: 'stop', message: { role: 'assistant', content } })}\n`);
        }
        if (body.stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            return res.end();
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

// ---- the stub photo archive -----------------------------------------------------
const enc = (t) => encodeURIComponent(t.replace(/ /g, '_'));
const page = (index, title, o = {}) => {
    const w = o.w ?? 1600, h = o.h ?? 1000;
    const meta = {
        LicenseShortName: { value: o.lic ?? 'CC BY-SA 4.0' },
        License: { value: o.code ?? 'cc-by-sa-4.0' },
        LicenseUrl: { value: o.licUrl ?? 'https://creativecommons.org/licenses/by-sa/4.0' },
        Artist: { value: o.artist ?? '<a href="//commons.wikimedia.org/wiki/User:Ann">Ann Lee</a>' },
        ImageDescription: { value: `Photo of ${title}` },
        Categories: { value: 'Forbidden City|Halls' },
    };
    if (o.nonFree) meta.NonFree = { value: 'true' };
    if (o.restrictions) meta.Restrictions = { value: o.restrictions };
    return {
        pageid: index, ns: 6, title: `File:${title}`, index,
        imageinfo: [{
            url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${enc(title)}`,
            descriptionurl: `https://commons.wikimedia.org/wiki/File:${enc(title)}`,
            // As the archive answers since Nov 2026: thumbnails on their own
            // host, tagged with campaign parameters.
            thumburl: o.thumb ?? `https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/${enc(title)}/960px-${enc(title)}?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail`,
            thumbwidth: 960, thumbheight: Math.round(960 * h / w), width: w, height: h, mime: o.mime ?? 'image/jpeg', extmetadata: meta,
        }],
    };
};
const HALL = page(2, 'Hall of Supreme Harmony 2019.jpg');
// A file whose thumbnail is still on the upload host, as before Nov 2026.
const TODAIJI = page(1, 'Todaiji Daibutsuden.jpg', { lic: 'CC0', code: 'cc0', artist: '', licUrl: 'https://creativecommons.org/publicdomain/zero/1.0',
    thumb: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Todaiji_Daibutsuden.jpg/960px-Todaiji_Daibutsuden.jpg' });
const ARCHIVE = {
    'Hall of Supreme Harmony Forbidden City': [
        page(1, 'Taihedian NC.jpg', { lic: 'CC BY-NC-SA 2.0', code: 'cc-by-nc-sa-2.0' }),
        HALL,
        page(3, 'Taihedian plan.svg', { mime: 'image/svg+xml', lic: 'Public domain', code: 'pd' }),
        page(4, 'Forbidden City panorama.jpg', { w: 6000, h: 1500, lic: 'Public domain', code: 'pd' }),
        page(5, 'Taihedian no author.jpg', { lic: 'CC BY 2.0', code: 'cc-by-2.0', artist: '' }),
        page(6, 'Taihedian elsewhere.jpg', { lic: 'CC0', code: 'cc0', thumb: 'https://evil.example/x.jpg' }),
        page(7, 'Taihedian GFDL.jpg', { lic: 'GFDL', code: 'gfdl' }),
        page(8, 'Taihedian small.jpg', { w: 300, h: 200, lic: 'CC0', code: 'cc0' }),
    ],
    'Todai-ji Daibutsuden': [TODAIJI, page(2, 'Todaiji ND.jpg', { lic: 'CC BY-ND 4.0', code: 'cc-by-nd-4.0' })],
    'Bulguksa temple': [
        page(1, 'Bulguksa nonfree.jpg', { nonFree: true }),
        page(2, 'Bulguksa people.jpg', { restrictions: 'personality' }),
        page(3, 'Bulguksa ND.jpg', { lic: 'CC BY-ND 4.0', code: 'cc-by-nd-4.0' }),
    ],
};
/** A stand-in JPEG: its start and a frame header (960 x 600) a header reader
 *  takes, then filler no decoder can draw. */
const jpeg = (seed) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0xc0, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]),
    Buffer.from(`JFIF stub photo ${seed} `.repeat(20))]);
/** A red triangle on nothing, 960 x 823, as the archive renders a sign. */
const { createCanvas, loadImage } = await import('@napi-rs/canvas');
const signPng = async () => {
    const c = createCanvas(960, 823);
    const g = c.getContext('2d');
    g.fillStyle = '#d00000';
    g.beginPath(); g.moveTo(480, 20); g.lineTo(940, 800); g.lineTo(20, 800); g.closePath(); g.fill();
    return c.toBuffer('image/png');
};
/** A real photo-sized JPEG, its colours from its name, so two differ. */
const realJpeg = async (seed) => {
    const c = createCanvas(960, 600);
    const g = c.getContext('2d');
    const hue = [...String(seed)].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 360, 7);
    g.fillStyle = `hsl(${hue}, 45%, 55%)`;
    g.fillRect(0, 0, 960, 600);
    g.fillStyle = `hsl(${(hue + 120) % 360}, 60%, 35%)`;
    g.fillRect(120, 90, 420, 330);
    return c.toBuffer('image/jpeg');
};
/** A drawing as the archive answers for it: an SVG whose thumbnail is its PNG
 *  rendering at the standard width (the nominal size says little: 350 x 300). */
const drawingPage = (index, title, o = {}) => {
    const p = page(index, title, { mime: 'image/svg+xml', lic: 'Public domain', code: 'pd', artist: '', w: o.w ?? 350, h: o.h ?? 300, ...o });
    const ii = p.imageinfo[0];
    if (o.thumb === undefined) ii.thumburl = `https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/${enc(title)}/960px-${enc(title)}.png?utm_source=commons.wikimedia.org`;
    return p;
};
const archive = { requests: [], inflight: 0, maxInflight: 0, foreign: [], busy: 0, oversize: false, streamed: 0, hold: null, later: {}, broken: false, full: false, refuse: null, onSearch: null };
const OVERSIZE = 32 * 1024 * 1024;
async function fakeArchive(url, init = {}) {
    const u = new URL(url);
    archive.inflight++;
    archive.maxInflight = Math.max(archive.maxInflight, archive.inflight);
    try {
        await sleep(3);
        const ua = init.headers?.['User-Agent'] || init.headers?.['user-agent'] || '';
        archive.requests.push({ url: u, ua, redirectChecked: typeof init.allowRedirect === 'function' });
        if (archive.busy > 0) {
            archive.busy--;
            return new Response('slow down', { status: 429, headers: { 'retry-after': '1' } });
        }
        if (u.hostname === 'commons.wikimedia.org' && u.pathname === '/w/api.php') {
            // `broken`: the archive fails every search (section 25).
            if (archive.broken) return new Response('server error', { status: 500 });
            // `full`: only the lookup by a file's name answers, with a file that is something else.
            if (archive.full) return Response.json(u.searchParams.has('gpssearch') ? { query: { pages: archive.full } } : { error: { code: 'cirrussearch-too-busy-error' } });
            // `refuse`: the searches it is too full for (section 29).
            if (archive.refuse?.(u)) return Response.json({ error: { code: 'cirrussearch-too-busy-error' } });
            const q =(u.searchParams.get('gsrsearch') || '').replace(/ filetype:[a-z|]+$/, '');
            // `hold` keeps a search waiting, so a run is still going while the
            // gate asks for more; `later` answers a search asked a second time.
            if (archive.hold) await archive.hold;
            // `onSearch` looks at the app while it searches (section 27).
            archive.onSearch?.(q);
            const askedBefore = archive.requests.filter(r => r.url.searchParams.get('gsrsearch')?.startsWith(q)).length > 1;
            const pages = (askedBefore && archive.later[q]) || ARCHIVE[q] || [];
            return new Response(JSON.stringify({ batchcomplete: true, query: { pages } }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if ((u.hostname === 'upload.wikimedia.org' || u.hostname === 'thumb.wikimedia.org') && archive.oversize) {
            // A photo far past the cap, streamed in 256 KB pieces: on the
            // thumbnail host with its length announced, on the upload host
            // without one. `streamed` counts what the app pulled.
            const piece = Buffer.alloc(256 * 1024, 7);
            let sent = 0;
            const body = new ReadableStream({
                pull(c) {
                    if (sent >= OVERSIZE) return c.close();
                    sent += piece.length;
                    archive.streamed += piece.length;
                    c.enqueue(new Uint8Array(piece));
                },
            });
            const headers = { 'content-type': 'image/jpeg' };
            if (u.hostname === 'thumb.wikimedia.org') headers['content-length'] = String(OVERSIZE);
            return new Response(body, { status: 200, headers });
        }
        // A drawing's rendering: a PNG with see-through corners, as the
        // archive renders a round or triangular sign; one named "notpng"
        // comes back as something else.
        if ((u.hostname === 'upload.wikimedia.org' || u.hostname === 'thumb.wikimedia.org') && /\.svg\.png$/.test(u.pathname)) {
            if (/notpng/.test(u.pathname)) return new Response(jpeg(u.pathname), { status: 200, headers: { 'content-type': 'image/png' } });
            return new Response(await signPng(), { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (u.hostname === 'upload.wikimedia.org' || u.hostname === 'thumb.wikimedia.org') {
            // The marks pass decodes a photo before any model is sent it, so the
            // photos it marks are real pictures: section 27's, and the hall the
            // course of section 2 keeps.
            if (/\/960px-(Marked_|Hall_of_Supreme_Harmony_2019)/.test(u.pathname)) return new Response(await realJpeg(u.pathname), { status: 200, headers: { 'content-type': 'image/jpeg' } });
            return new Response(jpeg(u.pathname), { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        archive.foreign.push(url);
        throw new Error(`gate: no such host ${u.hostname}`);
    } finally {
        archive.inflight--;
    }
}

// ---- the real app on a scratch library ------------------------------------------
const { default: db } = await import(`${B}database.js`);
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
setSetting.run('ai_enabled', 'true');
setSetting.run('creation_find_resources', 'false');
setSetting.run('embedding_enabled', 'false');
setSetting.run('ui_language', 'en');
// A library with a limit on its files, off until section 22 turns it on.
// `roomFor`: how many more files fit.
let noRoom = false;
let roomFor = Infinity;
globalThis.__photoRoom = () => (noRoom || roomFor-- <= 0 ? { error: 'Gate: full.', messageKey: 'Gate: full.' } : null);
writeFileSync(join(scratch, 'room.mjs'), 'export default { fileRefusal: () => globalThis.__photoRoom() };\n');
const roomHook = await import(`${B}extension.js`).then(m => m.loadExtension(join(scratch, 'room.mjs'))).then(() => true, () => false);
const { createApp } = await import(`${B}app.js`);
const tasks = await import(`${B}tasks.js`);
const photos = await import(`${B}topicPhotos.js`).catch(() => null);
photos?.setPhotoFetchForTest(fakeArchive);

const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const hasTable = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'node_photos'").get();
const photoRows = (nodeId) => hasTable ? db.prepare('SELECT * FROM node_photos WHERE node_id = ? ORDER BY position, id').all(nodeId) : [];

async function create(name) {
    calls = [];
    const res = await fetch(`${base}/api/ai/create-project`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, description: 'Learn to tell the buildings apart by their look.', content_language: 'en' }),
    });
    const frames = [];
    for (const chunk of (await res.text()).split('\n\n')) if (chunk.startsWith('data: ')) frames.push(JSON.parse(chunk.slice(6)));
    const done = frames.find(f => f.phase === 'complete');
    return { done, id: done?.projectId ?? null, frames };
}
const photoTask = () => tasks.listTasks().filter(t => t.kind === 'find_photos').at(-1);
async function settle(ms = 15_000) {
    const until = Date.now() + ms;
    await sleep(50);
    while (Date.now() < until) {
        const t = photoTask();
        if (!t || t.status !== 'running') return t;
        await sleep(50);
    }
    return photoTask();
}
const topicsOf = (projectId) => projectId
    ? db.prepare('SELECT id, title FROM nodes WHERE project_id = ? AND is_note = 0 ORDER BY position, id').all(projectId)
    : [];

// ---- 1. the licence and shape filter --------------------------------------------
section('1. only free licences, sensible sizes, the archive\'s own hosts');
const kept = (p) => !!photos?.candidateOf(p);
ok('CC BY-SA 4.0 with an author is kept', kept(HALL));
ok('CC0 with no author is kept', kept(TODAIJI));
ok('public domain is kept', kept(page(1, 'pd.jpg', { lic: 'Public domain', code: 'pd', artist: '' })));
ok('CC BY 2.0 with an author is kept', kept(page(1, 'by.jpg', { lic: 'CC BY 2.0', code: 'cc-by-2.0' })));
const oddLabel = photos?.licenceOf({ License: { value: 'cc-by-4.0' }, LicenseShortName: { value: 'CC-BY 4.0' } });
ok('a short label the course file importer refuses is stored in the form it accepts', oddLabel?.name === 'CC BY 4.0', JSON.stringify(oddLabel));
const dropped = [
    ['non-commercial', page(1, 'a.jpg', { lic: 'CC BY-NC-SA 2.0', code: 'cc-by-nc-sa-2.0' })],
    ['no-derivatives', page(1, 'b.jpg', { lic: 'CC BY-ND 4.0', code: 'cc-by-nd-4.0' })],
    ['GFDL only', page(1, 'c.jpg', { lic: 'GFDL', code: 'gfdl' })],
    ['marked non-free', page(1, 'd.jpg', { nonFree: true })],
    ['restricted (personality rights)', page(1, 'e.jpg', { restrictions: 'personality' })],
    ['CC BY with no author', page(1, 'f.jpg', { lic: 'CC BY 2.0', code: 'cc-by-2.0', artist: '' })],
    ['a drawing with no rendering', drawingPage(1, 'g.svg', { thumb: '' })],
    ['a drawing whose "rendering" is the SVG itself', (() => { const p = drawingPage(1, 'g2.svg'); p.imageinfo[0].thumburl = p.imageinfo[0].url; return p; })()],
    ['a drawing rendered as a thin strip', drawingPage(1, 'g3.svg', { w: 100, h: 400 })],
    ['a drawing under a non-commercial licence', drawingPage(1, 'g4.svg', { lic: 'CC BY-NC 4.0', code: 'cc-by-nc-4.0', artist: 'Ann' })],
    ['a thin panorama', page(1, 'h.jpg', { w: 6000, h: 1500 })],
    ['a tall strip', page(1, 'i.jpg', { w: 800, h: 2400 })],
    ['a tiny file', page(1, 'j.jpg', { w: 300, h: 200 })],
    ['a thumbnail on another host', page(1, 'k.jpg', { thumb: 'https://evil.example/x.jpg' })],
    ['a thumbnail over http', page(1, 'l.jpg', { thumb: 'http://upload.wikimedia.org/x.jpg' })],
    ['a page that is not a file', { ...HALL, title: 'Hall of Supreme Harmony' }],
];
for (const [what, p] of dropped) ok(`dropped: ${what}`, !!photos && !kept(p));
// A sign: the archive keeps it as SVG at a nominal 350 x 300 and renders it
// as a PNG at the standard width.
const sign = photos?.candidateOf(drawingPage(1, 'Nederlands verkeersbord B6.svg'));
ok('kept: a drawing (a sign) through its PNG rendering, marked as a drawing', sign?.drawing === true
    && /^https:\/\/thumb\.wikimedia\.org\/.*\/960px-Nederlands_verkeersbord_B6\.svg\.png$/.test(sign?.thumb || ''), JSON.stringify(sign));
ok('...its size is the rendering\'s, not the nominal one', sign?.width === 960 && sign?.height === 823, sign && `${sign.width}x${sign.height}`);
ok('kept: a tall sign (taller than a photo may be)', kept(drawingPage(1, 'tall sign.svg', { w: 240, h: 300 })));
ok('a photo is not marked as a drawing', photos?.candidateOf(HALL)?.drawing === false);
const credit = photos?.candidateOf(HALL);
ok('the author is the archive\'s, as plain text', credit?.author === 'Ann Lee', JSON.stringify(credit?.author));
ok('the source is the file\'s page on the archive', /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/.test(credit?.source || ''), credit?.source);
const ASSUMED = 'No machine-readable author provided. <a href="//commons.wikimedia.org/wiki/User:Kev">Kev Lyfellow</a> assumed (based on copyright claims).';
const assumed = photos?.candidateOf(page(1, 'm.jpg', { artist: ASSUMED }));
ok('the archive\'s note around an assumed uploader is cut: the credit is the name', assumed?.author === 'Kev Lyfellow', JSON.stringify(assumed?.author));
ok('...and the note alone is no author: CC BY with only it is dropped', !!photos
    && !kept(page(1, 'n.jpg', { lic: 'CC BY 2.0', code: 'cc-by-2.0', artist: 'No machine-readable author provided.' })));
// A course file refuses a source past 600 characters, so a photo kept with
// one would be dropped on import: 108 Cyrillic letters escape to 648.
const longTitle = `${'Храм'.repeat(27)}xx.jpg`;
const longPage = page(1, longTitle);
ok('dropped: a file whose page address is longer than a course file takes', !!photos && !kept(longPage), longPage.imageinfo[0].descriptionurl.length);
const noPage = page(1, longTitle);
delete noPage.imageinfo[0].descriptionurl;
ok('...also when the address is built from the title', !!photos && !kept(noPage));
const shortNoPage = page(1, 'Храм Неба.jpg');
delete shortNoPage.imageinfo[0].descriptionurl;
ok('a short title with no page address still gets one on the archive', /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/.test(photos?.candidateOf(shortNoPage)?.source || ''));

// ---- 2-4. creation with the setting on ------------------------------------------
section('2. a course created with the setting on finds photos for by-sight topics');
const made = await create('Telling East Asian buildings apart');
ok('the course is created (short)', !!made.done, JSON.stringify(made.frames.at(-1)));
const t = await settle();
ok('a "find_photos" task ran and finished', t?.status === 'done', JSON.stringify(t && { status: t.status, error: t.errorMessage }));
const [hallsTopic, roofsTopic, historyTopic] = topicsOf(made.id);
ok('the model was asked once which topics are learned by sight', calls.filter(c => c.kind === 'photo_plan').length === 1, JSON.stringify(calls.map(c => c.kind)));
ok('...and once to pick, for the one topic with candidates left', calls.filter(c => c.kind === 'photo_choice').length === 1);
// The look that confirms a photo waits for a model known to see ('yes'): a
// photo it cannot look at is kept unchecked. Marks take the catalogue's word
// ('listed'), or no cloud model would ever mark a photo; each mark still has
// to pass a second look at the marked picture before a learner sees it (27).
ok('no photo is sent for its look to a model the catalogue only lists as seeing images (an unattended run)', calls.length > 0
    && !calls.some(c => c.image && !String(c.kind).startsWith('photo_mark')), JSON.stringify(calls.filter(c => c.image).map(c => c.kind)));
ok('...while marking takes the catalogue\'s word', calls.some(c => c.kind === 'photo_marks' && c.image), JSON.stringify(calls.map(c => c.kind)));
const choice = calls.find(c => c.kind === 'photo_choice');
ok('the picker sees only the candidates that passed the filter', !!choice && choice.user.includes('Hall of Supreme Harmony 2019') && !/Taihedian (NC|no author|elsewhere|GFDL|small)/.test(choice.user), choice?.user);
ok('...a drawing among them marked as one, so a plan is not taken for the hall', !!choice && /Taihedian plan \(drawing\)/.test(choice.user), choice?.user);
ok('...by number, with no address in its prompt', !!choice && !/https?:\/\//.test(choice.user));
const api = archive.requests.filter(r => r.url.hostname === 'commons.wikimedia.org');
const downloads = archive.requests.filter(r => r.url.hostname === 'upload.wikimedia.org' || r.url.hostname === 'thumb.wikimedia.org');
ok('the photos came from both file hosts the archive uses', downloads.some(r => r.url.hostname === 'thumb.wikimedia.org')
    && downloads.some(r => r.url.hostname === 'upload.wikimedia.org'), JSON.stringify(downloads.map(r => r.url.hostname)));
ok('a download carries none of the archive\'s campaign tags', downloads.length > 0 && downloads.every(r => ![...r.url.searchParams.keys()].some(k => /^utm_/i.test(k))),
    JSON.stringify(downloads.map(r => r.url.search)));
ok(`three searches, one per example (got ${api.length})`, api.length === 3);
ok('every request names the app and a contact address in its User-Agent',
    archive.requests.length > 0 && archive.requests.every(r => /^Terramentor\/\S+ \(https:\/\/\S+[;)]/.test(r.ua)), archive.requests[0]?.ua);
ok('...and nothing about the learner or the course', archive.requests.length > 0 && archive.requests.every(r => !/East Asian|buildings|Chinese|Korean|@/i.test(r.ua)));
ok('every search asks for the 960 px thumbnail, with maxlag', api.length > 0 && api.every(r => r.url.searchParams.get('iiurlwidth') === '960' && r.url.searchParams.get('maxlag') === '5'));
ok('every search is a file search for photos and drawings', api.length > 0 && api.every(r => r.url.searchParams.get('gsrnamespace') === '6' && / filetype:bitmap\|drawing$/.test(r.url.searchParams.get('gsrsearch') || '')));
ok('one request at a time', archive.maxInflight === 1, `max in flight ${archive.maxInflight}`);
ok('only the archive\'s own hosts were asked, never an address a model wrote', archive.requests.length > 0 && archive.foreign.length === 0 && archive.requests.every(r => /^(commons|upload|thumb)\.wikimedia\.org$/.test(r.url.hostname)), JSON.stringify(archive.foreign));
ok('a redirect is checked against those hosts', archive.requests.length > 0 && archive.requests.every(r => r.redirectChecked));
ok(`two downloads, both the chosen 960 px thumbnails (got ${downloads.length})`,
    downloads.length === 2 && downloads.every(r => /\/960px-/.test(r.url.pathname)), downloads.map(r => r.url.pathname).join(', '));

section('3. every kept photo is credited, stored for the course and served');
const hallRows = hallsTopic ? photoRows(hallsTopic.id) : [];
const roofRows = roofsTopic ? photoRows(roofsTopic.id) : [];
ok('the palace topic has its two examples, both found', hallRows.length === 2 && hallRows.every(r => r.status === 'found'), JSON.stringify(hallRows.map(r => r.status)));
ok('the temple topic has its example and no photo (nothing free was left)', roofRows.length === 1 && roofRows[0].status === 'none', JSON.stringify(roofRows.map(r => r.status)));
ok('the history topic is not learned by sight: no rows', historyTopic && photoRows(historyTopic.id).length === 0);
const hall = hallRows[0] || {};
ok('credit: the licence and its address', hall.licence === 'CC BY-SA 4.0' && hall.licence_url === 'https://creativecommons.org/licenses/by-sa/4.0', `${hall.licence} ${hall.licence_url}`);
ok('an address inside a name the model wrote is dropped, never fetched', hallRows[1]?.subject === 'Daibutsuden' && archive.foreign.length === 0, hallRows[1]?.subject);
ok('each example keeps what the learner names it by', hallRows[0]?.answer === 'Hall of Supreme Harmony' && hallRows[1]?.answer === 'Temple hall',
    JSON.stringify(hallRows.map(r => r.answer)));
ok('...in one spelling across the course: the first one written', roofRows[0]?.answer === 'Temple hall', JSON.stringify(roofRows[0]?.answer));
ok('an example the plan lists under a second topic is kept under the first only', roofRows.length === 1 && roofRows[0]?.subject === 'Bulguksa',
    JSON.stringify(roofRows.map(r => r.subject)));
ok('the model that named the examples is recorded', hallRows.length > 0 && hallRows.every(r => /stub-model/.test(r.generated_by || '')));
const media = hall.hash ? db.prepare('SELECT * FROM media_files WHERE hash = ? AND project_id = ?').get(hall.hash, made.id) : null;
ok('the file is in the library\'s media store, for this course', !!media && media.mime === 'image/jpeg' && media.kind === 'image');
ok('...described in the course\'s words, so it reads aloud and is not queued as undescribed',
    media?.description === 'Hall of Supreme Harmony. The double-eaved hip roof and the marble terrace.' && media?.described_by === 'author', media && `${media.description} / ${media.described_by}`);
const served = hall.hash ? await fetch(`${base}/api/media/${hall.hash}`) : null;
const servedBytes = served ? Buffer.from(await served.arrayBuffer()) : Buffer.alloc(0);
ok('the app serves it', served?.status === 200 && servedBytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])), served?.status);
const route = hallsTopic ? await (await fetch(`${base}/api/nodes/${hallsTopic.id}/photos`)).json().catch(() => ({})) : {};
ok('the topic route returns them with their credit', route.state === 'found' && route.photos?.length === 2
    && route.photos[0].author === 'Ann Lee' && route.photos[0].licence === 'CC BY-SA 4.0' && /commons\.wikimedia\.org/.test(route.photos[0].sourceUrl || ''), JSON.stringify(route).slice(0, 300));
const none = roofsTopic ? await (await fetch(`${base}/api/nodes/${roofsTopic.id}/photos`)).json().catch(() => ({})) : {};
ok('..."none" for the topic with no photo', none.state === 'none' && none.photos?.length === 0, JSON.stringify(none));
const notSight = historyTopic ? await (await fetch(`${base}/api/nodes/${historyTopic.id}/photos`)).json().catch(() => ({})) : {};
ok('...and no state for a topic not learned by sight', notSight.state === null, JSON.stringify(notSight));
// The run's own end makes a card per kept photo (server/photoCards.js), with no startup pass in between.
const cardCols = db.prepare("SELECT name FROM pragma_table_info('flashcards')").all().map(c => c.name);
const runCards = cardCols.includes('photo_uuid') && hallsTopic
    ? db.prepare('SELECT photo_uuid, back FROM flashcards WHERE node_id = ? AND photo_uuid IS NOT NULL').all(hallsTopic.id) : [];
ok('each photo the run kept has its card when the run ends, its back what the photo is named by', runCards.length === hallRows.length && hallRows.length > 0
    && hallRows.every(r => runCards.some(c => c.photo_uuid === r.uuid && c.back === r.answer)) && runCards.map(c => c.back).join() === 'Hall of Supreme Harmony,Temple hall',
    JSON.stringify(runCards));

section('4. the activity log records the run with numbers only');
const logRow = db.prepare(`SELECT * FROM activity_log WHERE event LIKE 'photos.%' ORDER BY id DESC LIMIT 1`).get();
ok('a "photos.done" row', logRow?.event === 'photos.done', JSON.stringify(logRow));
ok('its detail is counts, no titles, names or searches', !!logRow && /^\d+ topics · \d+ found · \d+ none · \d+ requests/.test(logRow.detail || '')
    && !/Hall|Harmony|Bulguksa|Chinese|palace|Todai/i.test(logRow.detail || ''), logRow?.detail);

// ---- 5. the lesson writer --------------------------------------------------------
section('5. lessons place photos by number; the card carries them with credit');
const { generateForNode } = await import(`${B}feedGen.js`);
async function writePartOne(nodeId) {
    calls = [];
    const ac = new AbortController();
    try {
        await generateForNode(nodeId, { signal: ac.signal, onStep: (l) => { if (l !== 'outline' && l !== 'lesson 1') ac.abort(); } });
    } catch { /* the abort, by design */ }
    const lesson = db.prepare(`SELECT content, meta FROM feed_items WHERE node_id = ? AND kind = 'lesson' ORDER BY seq LIMIT 1`).get(nodeId);
    const { title } = db.prepare('SELECT title FROM nodes WHERE id = ?').get(nodeId);
    return { prompt: promptFor(title, 1), lesson };
}
const w1 = hallsTopic ? await writePartOne(hallsTopic.id) : { prompt: '', lesson: null };
ok('the writer is given the photos by number', w1.prompt.includes('PHOTOS:') && w1.prompt.includes('[[photo:1]] Hall of Supreme Harmony') && w1.prompt.includes('[[photo:2]]'), w1.prompt.slice(-600));
ok('...with no address of any photo', !/wikimedia|https?:\/\/\S+\.(jpe?g|png)/i.test(w1.prompt));
const stored = w1.lesson?.content || '';
ok('[[photo:1]] is stored as the photo\'s id, on a line of its own', !!hall.uuid && new RegExp(`^\\[\\[photo:${hall.uuid}\\]\\]$`, 'm').test(stored), stored.slice(0, 400));
ok('a number not offered is dropped', !stored.includes('[[photo:5]]') && !/\[\[photo:\d+\]\]/.test(stored));
ok('an image the model wrote is dropped', !stored.includes('evil.example') && !/!\[[^\]]*\]\(/.test(stored));
ok('the prose around them is kept', stored.includes('double-eaved hip roof') && stored.includes('Compare that with a temple hall'));
// A photo a part already shows is not offered to the topic's other parts:
// every part was given the whole list and the same two photos came back in
// each part of a three-part lesson.
const { lessonPhotoBlock } = await import(`${B}ai.js`);
const allHall = hallsTopic ? photos?.lessonPhotos(hallsTopic.id) : null;
const part2 = hallsTopic && photos?.photosForPart ? photos.photosForPart(hallsTopic.id, allHall, 2) : null;
ok('part 2 is offered only the photo part 1 did not show', part2?.offer?.length === 1 && part2.offer[0].uuid === hallRows[1]?.uuid && part2.shown === 1,
    JSON.stringify(part2 && { offer: part2.offer.map(p => p.uuid), shown: part2.shown }));
const again1 = hallsTopic && photos?.photosForPart ? photos.photosForPart(hallsTopic.id, allHall, 1) : null;
ok('part 1 written again is offered both: its own old marker does not count', again1?.offer?.length === 2 && again1.shown === 0,
    JSON.stringify(again1 && { offer: again1.offer.length, shown: again1.shown }));
if (hallsTopic && photos?.photosForPart && hallRows[1]?.uuid) {
    // Part 2's row in the stream alone (seq 3; its saved record removed), so
    // only the seq = part * 2 - 1 reading can tell which part it is.
    const row = db.prepare(`INSERT INTO feed_items (node_id, kind, seq, content, meta) VALUES (?, 'lesson', 3, ?, '{}')`)
        .run(hallsTopic.id, `Now the temple.\n\n[[photo:${hallRows[1].uuid}]]`).lastInsertRowid;
    db.prepare('DELETE FROM lessons WHERE node_id = ? AND part_index = 2').run(hallsTopic.id);
    const own2 = photos.photosForPart(hallsTopic.id, allHall, 2);
    const p3 = photos.photosForPart(hallsTopic.id, allHall, 3);
    db.prepare('UPDATE feed_items SET result = ? WHERE id = ?').run(JSON.stringify({ reported: true }), row);
    const p3Reported = photos.photosForPart(hallsTopic.id, allHall, 3);
    db.prepare('DELETE FROM feed_items WHERE id = ?').run(row);
    db.prepare('DELETE FROM lessons WHERE node_id = ? AND part_index = 2').run(hallsTopic.id);
    ok('the stream row at seq 3 is part 2: part 2 written again keeps its photo', own2.offer.length === 1 && own2.offer[0].uuid === hallRows[1].uuid,
        JSON.stringify(own2.offer.map(p => p.uuid)));
    ok('...and part 3 is offered neither, told both were shown', p3.offer.length === 0 && p3.shown === 2, JSON.stringify({ offer: p3.offer.length, shown: p3.shown }));
    ok('a photo placed only by a part reported wrong is offered again', p3Reported.offer.length === 1 && p3Reported.offer[0].uuid === hallRows[1].uuid,
        JSON.stringify(p3Reported.offer.map(p => p.uuid)));
}
if (hallsTopic && hallRows[1]?.uuid) {
    // Part 2 written by the generator itself, so the path from the choice to
    // the prompt and back to the stored id is covered, not photosForPart alone.
    // The plan gains a second part for this write only; everything it adds is
    // taken out again so the card checks below see the one-part lesson.
    // Part 1's question is marked skipped so part 2 is the next thing written.
    const plan = db.prepare(`SELECT id, content, meta FROM feed_items WHERE node_id = ? AND kind = 'plan'`).get(hallsTopic.id);
    const twoParts = JSON.parse(plan.content);
    twoParts.parts.push({ title: 'A temple hall beside it', focus: 'Lower, plainer, a smaller platform.' });
    const planMeta = JSON.parse(plan.meta || '{}');
    db.prepare('UPDATE feed_items SET content = ?, meta = ? WHERE id = ?').run(JSON.stringify(twoParts), JSON.stringify({ ...planMeta, skippedQ: [1] }), plan.id);
    const before = new Set(db.prepare('SELECT id FROM feed_items WHERE node_id = ?').all(hallsTopic.id).map(r => r.id));
    calls = [];
    const ac = new AbortController();
    const steps = [];
    try {
        await generateForNode(hallsTopic.id, { signal: ac.signal, onStep: (l) => { steps.push(l); if (l !== 'lesson 2') ac.abort(); } });
    } catch { /* the abort, by design */ }
    const w2 = promptFor(hallsTopic.title, 2);
    const row2 = db.prepare(`SELECT content FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND seq = 3`).get(hallsTopic.id);
    for (const r of db.prepare('SELECT id FROM feed_items WHERE node_id = ?').all(hallsTopic.id)) if (!before.has(r.id)) db.prepare('DELETE FROM feed_items WHERE id = ?').run(r.id);
    db.prepare('DELETE FROM lessons WHERE node_id = ? AND part_index = 2').run(hallsTopic.id);
    db.prepare('UPDATE feed_items SET content = ?, meta = ? WHERE id = ?').run(plan.content, plan.meta, plan.id);
    ok('the generator writes part 2 next', steps[0] === 'lesson 2', steps.join(', '));
    ok('...offering only the photo part 1 did not place, as [[photo:1]]', w2.includes('[[photo:1]] Daibutsuden') && !w2.includes('[[photo:2]]') && !w2.includes('Hall of Supreme Harmony Forbidden'),
        w2.slice(w2.indexOf('PHOTOS:'), w2.indexOf('PHOTOS:') + 700));
    ok('...and telling it one other is shown with another part', /One other photo of this topic is shown with another part/.test(w2), w2.slice(w2.indexOf('PHOTOS:'), w2.indexOf('PHOTOS:') + 500));
    const stored2 = row2?.content || '';
    ok('part 2 stores [[photo:1]] as that remaining photo\'s id, never part 1\'s', new RegExp(`^\\[\\[photo:${hallRows[1].uuid}\\]\\]$`, 'm').test(stored2) && !stored2.includes(hall.uuid),
        stored2.slice(0, 400));
}
ok('a topic not learned by sight stays null',photos?.photosForPart?.(hallsTopic?.id ?? -1, null, 2)?.offer === null);
const allShown = lessonPhotoBlock([], { shown: 2 });
ok('when every photo is shown with another part, the writer places none and is not told the topic has no pictures',
    allShown.includes('other parts') && !allShown.includes('NO PICTURES') && !allShown.includes('[[photo:1]]'), allShown);
const partShown = lessonPhotoBlock([{ subject: 'Bulguksa' }], { shown: 1 });
ok('...and with some left, it hears that the others are shown with another part', partShown.includes('[[photo:1]] Bulguksa') && /another part/.test(partShown), partShown);
const feed = hallsTopic ? await (await fetch(`${base}/api/feed?nodeId=${hallsTopic.id}`)).json().catch(() => ({})) : {};
const card = (feed.items || []).find(c => c.kind === 'lesson' && c.nodeId === hallsTopic?.id);
ok('the lesson card carries the photo it places, with its credit', card?.photos?.length === 1 && card.photos[0].uuid === hall.uuid
    && card.photos[0].author === 'Ann Lee' && card.photos[0].hash === hall.hash, JSON.stringify(card?.photos));
ok('...and the photo no part places, after the text', card?.photoStrip?.length === 1 && card.photoStrip[0].uuid === hallRows[1]?.uuid, JSON.stringify(card?.photoStrip));
if (hallsTopic) {
    // A finished topic shows its saved lesson again (feed.js revisitQueue): with the same photos.
    const was = db.prepare('SELECT status FROM nodes WHERE id = ?').get(hallsTopic.id).status;
    db.prepare(`UPDATE nodes SET status = 'completed' WHERE id = ?`).run(hallsTopic.id);
    const again = await (await fetch(`${base}/api/feed?nodeId=${hallsTopic.id}`)).json().catch(() => ({}));
    db.prepare('UPDATE nodes SET status = ? WHERE id = ?').run(was, hallsTopic.id);
    const savedCard = (again.items || []).find(c => c.kind === 'lesson' && c.saved && c.nodeId === hallsTopic.id);
    ok('a finished topic\'s saved lesson still carries its photos', savedCard?.photos?.[0]?.uuid === hall.uuid
        && savedCard?.photoStrip?.[0]?.uuid === hallRows[1]?.uuid, JSON.stringify(savedCard && { photos: savedCard.photos, strip: savedCard.photoStrip, saved: savedCard.saved }));
    // Skipped after part 1 of three: the strip goes on the part that was saved.
    db.prepare(`UPDATE nodes SET status = 'skipped' WHERE id = ?`).run(hallsTopic.id);
    db.prepare(`UPDATE lessons SET part_count = 3 WHERE node_id = ?`).run(hallsTopic.id);
    const skipped = await (await fetch(`${base}/api/feed?nodeId=${hallsTopic.id}`)).json().catch(() => ({}));
    db.prepare(`UPDATE lessons SET part_count = 1 WHERE node_id = ?`).run(hallsTopic.id);
    db.prepare('UPDATE nodes SET status = ? WHERE id = ?').run(was, hallsTopic.id);
    const skippedCard = (skipped.items || []).find(c => c.kind === 'lesson' && c.saved && c.nodeId === hallsTopic.id);
    ok('a topic skipped after part 1 of three shows the unplaced photo on the part it has', skippedCard?.partCount === 3
        && skippedCard?.photoStrip?.[0]?.uuid === hallRows[1]?.uuid, JSON.stringify(skippedCard && { partCount: skippedCard.partCount, strip: skippedCard.photoStrip }));
    // A part reported wrong places nothing: its photo joins the strip.
    const partRow = db.prepare(`SELECT id, result FROM feed_items WHERE node_id = ? AND kind = 'lesson' ORDER BY seq LIMIT 1`).get(hallsTopic.id);
    db.prepare(`UPDATE feed_items SET result = ? WHERE id = ?`).run(JSON.stringify({ reported: true }), partRow.id);
    db.prepare(`UPDATE lessons SET reported = 1 WHERE node_id = ?`).run(hallsTopic.id);
    const afterReport = photos?.lessonPhotoFields(hallsTopic.id, '', { partIndex: 1, partCount: 1 });
    db.prepare(`UPDATE feed_items SET result = ? WHERE id = ?`).run(partRow.result, partRow.id);
    db.prepare(`UPDATE lessons SET reported = 0 WHERE node_id = ?`).run(hallsTopic.id);
    ok('a photo placed only by a part reported wrong is shown in the strip', afterReport?.photoStrip?.length === 2
        && afterReport.photoStrip.some(p => p.uuid === hall.uuid), JSON.stringify(afterReport?.photoStrip?.map(p => p.uuid)));
}
const w2 = roofsTopic ? await writePartOne(roofsTopic.id) : { prompt: '' };
ok('a by-sight topic with no photo is told not to point at pictures', w2.prompt.includes('NO PICTURES') && !w2.prompt.includes('PHOTOS:'));
const w3 = historyTopic ? await writePartOne(historyTopic.id) : { prompt: '' };
ok('a topic not learned by sight gets the prompt it always had', !!w3.prompt && !w3.prompt.includes('NO PICTURES') && !w3.prompt.includes('PHOTOS:'));

// ---- 7. exports and a bundle round trip ------------------------------------------
section('7. exports carry the credit; a bundle carries the files and brings them back');
const exported = made.id ? await (await fetch(`${base}/api/export/${made.id}`)).json().catch(() => ({})) : {};
const exHall = (exported.nodes || []).find(n => n.title === TOPICS[0].title);
ok('the JSON export carries each example and its credit', exHall?.photos?.length === 2 && exHall.photos[0].author === 'Ann Lee'
    && exHall.photos[0].licence === 'CC BY-SA 4.0' && /commons\.wikimedia\.org/.test(exHall.photos[0].source_url || ''), JSON.stringify(exHall?.photos));
const require = createRequire(import.meta.url);
const JSZip = require('jszip');
const bundleRes = made.id ? await fetch(`${base}/api/export/${made.id}/bundle`) : null;
const bundleBuf = bundleRes?.ok ? Buffer.from(await bundleRes.arrayBuffer()) : null;
const zip = bundleBuf ? await JSZip.loadAsync(bundleBuf) : null;
const manifest = zip ? JSON.parse(await zip.file('manifest.json').async('string')) : {};
const bHall = (manifest.nodes || []).find(n => n.title === TOPICS[0].title);
const bName = bHall?.photos?.[0]?.media;
ok('the bundle names each photo\'s file', !!bName && bHall.photos[0].author === 'Ann Lee', JSON.stringify(bHall?.photos));
ok('...and carries it under media/', !!bName && !!zip?.file(`media/${bName}`));
let imported = null;
if (bundleBuf) {
    const form = new FormData();
    form.append('bundle', new Blob([bundleBuf]), 'course.studyvault');
    const r = await fetch(`${base}/api/import/bundle`, { method: 'POST', body: form });
    imported = r.ok ? await r.json() : null;
}
const newProject = db.prepare(`SELECT id FROM projects WHERE name = ? AND id != ? ORDER BY id DESC LIMIT 1`).get('Telling East Asian buildings apart', made.id ?? -1);
const newTopics = topicsOf(newProject?.id);
const backRows = newTopics[0] ? photoRows(newTopics[0].id) : [];
ok('the imported course has its photos back, with their credit', backRows.length === 2 && backRows.every(r => r.status === 'found')
    && backRows[0].hash === hall.hash && backRows[0].author === 'Ann Lee' && backRows[0].licence === 'CC BY-SA 4.0', JSON.stringify({ imported: !!imported, rows: backRows.map(r => r.status) }));
ok('...the file in the new course\'s media store', !!newProject && !!db.prepare('SELECT 1 FROM media_files WHERE project_id = ? AND hash = ?').get(newProject.id, hall.hash));
const backMedia = newProject ? db.prepare('SELECT description, described_by FROM media_files WHERE project_id = ? AND hash = ?').get(newProject.id, hall.hash) : null;
ok('...described in the course\'s words there too', backMedia?.description === 'Hall of Supreme Harmony. The double-eaved hip roof and the marble terrace.'
    && backMedia?.described_by === 'author', JSON.stringify(backMedia));
ok('...and the example with no photo keeps its example', newTopics[1] && photoRows(newTopics[1].id).length === 1 && photoRows(newTopics[1].id)[0].status === 'none');
ok('a course file carries what each photo is named by, and brings it back', exHall?.photos?.[0]?.answer === 'Hall of Supreme Harmony'
    && bHall?.photos?.[1]?.answer === 'Temple hall' && backRows.map(r => r.answer).join() === 'Hall of Supreme Harmony,Temple hall'
    && newTopics[1] && photoRows(newTopics[1].id)[0]?.answer === 'Temple hall', JSON.stringify({ ex: exHall?.photos?.map(p => p.answer), back: backRows.map(r => r.answer) }));

// ---- 8. a busy archive -----------------------------------------------------------
section('8. a 429 is retried once, then the run stops');
const BUSY_LINE = 'The photo archive was too busy to answer. Your course is fine, and the app will look for its photos again by itself.';
archive.requests = [];
archive.busy = 2;
const again = roofsTopic ? await fetch(`${base}/api/nodes/${roofsTopic.id}/photos/find`, { method: 'POST' }) : null;
ok('"look again" on a topic with no photo starts a run', again?.status === 200);
const againBody = again?.ok ? await again.json() : null;
ok('...and its answer already says pending, so the screen keeps checking', againBody?.state === 'pending', againBody?.state);
await settle();
ok('the search was asked twice and no more', archive.requests.length === 2, archive.requests.length);
const busyLog = db.prepare(`SELECT event FROM activity_log WHERE event LIKE 'photos.%' ORDER BY id DESC LIMIT 1`).get();
ok('the run is logged as stopped by the archive', busyLog?.event === 'photos.busy', busyLog?.event);
const busyTask = photoTask();
ok('...and its task says the archive is busy, not that it finished', busyTask?.status === 'error' && busyTask.errorKey === BUSY_LINE,
    JSON.stringify(busyTask && { status: busyTask.status, error: busyTask.error }));
ok('nothing is left waiting', roofsTopic && photoRows(roofsTopic.id).every(r => r.status !== 'pending'));

archive.full = [HALL];
choiceReply = JSON.stringify({ picks: [] });
if (roofsTopic) await fetch(`${base}/api/nodes/${roofsTopic.id}/photos/find`, { method: 'POST' });
await settle();
ok('a full search answered by file names alone is no proof that no photo fits', photoTask()?.status === 'error' && photoTask().errorKey === BUSY_LINE, JSON.stringify(photoTask()));
archive.full = false; choiceReply = undefined;

// ---- 9. the setting off ----------------------------------------------------------
section('9. with the setting off, nothing is asked');
const put = await fetch(`${base}/api/settings/creation_find_photos`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: 'false' }),
});
ok('the setting is one a client may write', put.status === 200, put.status);
archive.requests = [];
const off = await create('Telling East Asian buildings apart, off');
await sleep(300);
ok('the course is created', !!off.done);
ok('no request to the archive', archive.requests.length === 0, archive.requests.length);
ok('no photo question to the model', !calls.some(c => c.kind === 'photo_plan' || c.kind === 'photo_choice'));

// ---- 10. SECURITY.md -------------------------------------------------------------
section('10. SECURITY.md names the new outbound hosts');
const securityMd = readFileSync(SERVER_DIR ? join(SERVER_DIR, '..', 'docs', 'SECURITY.md') : new URL('../docs/SECURITY.md', import.meta.url), 'utf8');
ok('commons.wikimedia.org', securityMd.includes('commons.wikimedia.org'));
ok('upload.wikimedia.org', securityMd.includes('upload.wikimedia.org'));
ok('thumb.wikimedia.org', securityMd.includes('thumb.wikimedia.org'));

// ---- 11. the screen reads the markers the server writes --------------------------
section('11. the lesson card finds each placed photo; other renderers drop the line');
const srcRoot = SERVER_DIR ? join(SERVER_DIR, '..', 'src') : fileURLToPath(new URL('../src/', import.meta.url));
let markers = null;
try {
    const esbuild = require('esbuild');
    const out = join(scratch, 'photoMarkers.mjs');
    await esbuild.build({ entryPoints: [join(srcRoot, 'utils/photoMarkers.ts')], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
    markers = await import(pathToFileURL(out).href);
} catch { markers = null; }
const twoPhotos = [{ uuid: '11111111-2222-4333-8444-555555555555' }, { uuid: '66666666-7777-4888-9999-000000000000' }];
const written = photos?.placePhotoMarkers
    ? photos.placePhotoMarkers('Look at the roof.\n[[photo:2]]\nNow the hall. [[photo:1]] And its eaves.', twoPhotos).text
    : '';
const segs = markers?.photoSegments ? markers.photoSegments(written) : [];
ok('each placed photo comes back as its own segment, in the order written', segs.length > 0
    && JSON.stringify(segs.filter(s => 'photo' in s).map(s => s.photo)) === JSON.stringify([twoPhotos[1].uuid, twoPhotos[0].uuid]), JSON.stringify(segs));
ok('no segment of text still carries a marker', segs.length > 0 && segs.every(s => !('text' in s) || !s.text.includes('[[photo:')));
const stripped = markers?.stripPhotoMarkers ? markers.stripPhotoMarkers(written) : written;
ok('any other renderer drops the marker lines and keeps the words', written.length > 0 && !stripped.includes('[[photo:')
    && stripped.includes('Look at the roof.') && stripped.includes('And its eaves.'), JSON.stringify(stripped));

// ---- 12. the task says where its result lands ------------------------------------
section('12. the photo task names its course');
const appRun = tasks.listTasks().find(x => x.kind === 'find_photos' && x.origin?.surface === 'app');
ok('a run started by course creation carries the course in its origin', !!appRun && appRun.origin?.job === 'find_photos'
    && Number.isInteger(appRun.origin?.projectId), JSON.stringify(appRun?.origin));

// ---- 13. a photo past the size cap ----------------------------------------------
section('13. a photo past the size cap is dropped, and never read whole');
setSetting.run('creation_find_photos', 'true');
archive.requests = [];
archive.oversize = true;
archive.streamed = 0;
const big = await create('Telling East Asian buildings apart, big');
const bigTask = await settle();
archive.oversize = false;
const [bigHalls] = topicsOf(big.id);
const bigDownloads = archive.requests.filter(r => r.url.hostname === 'upload.wikimedia.org' || r.url.hostname === 'thumb.wikimedia.org');
ok('the run went on to download both photos', bigTask?.status === 'done' && bigDownloads.length === 2, JSON.stringify({ status: bigTask?.status, downloads: bigDownloads.length }));
ok('neither is kept: the topic has no photo and the course no file', !!bigHalls && photoRows(bigHalls.id).length === 2
    && photoRows(bigHalls.id).every(r => r.status === 'none' && !r.hash)
    && !db.prepare('SELECT 1 FROM media_files WHERE project_id = ?').get(big.id ?? -1), JSON.stringify(bigHalls && photoRows(bigHalls.id).map(r => r.status)));
ok(`the app stopped reading at the cap (pulled ${(archive.streamed / 1048576).toFixed(1)} MB of two ${OVERSIZE / 1048576} MB photos)`,
    archive.streamed > 0 && archive.streamed <= 6 * 1024 * 1024, archive.streamed);

// ---- 14. starting a run never throws into its caller ----------------------------
section('14. a run that cannot be registered fails quietly and leaves nothing stuck');
let threw = null, refused = null;
try {
    refused = photos?.startPhotos(big.id, { nodeIds: bigHalls ? [bigHalls.id] : [], origin: { get surface() { throw new Error('the task list broke'); } } });
} catch (err) { threw = err; }
ok('startPhotos returns instead of throwing (course creation calls it)', !threw && refused?.started === false && refused?.reason === 'failed',
    threw ? threw.message : JSON.stringify(refused));
ok('...and logs the failure as facts, not text', db.prepare(`SELECT detail FROM activity_log WHERE event = 'photos.failed' ORDER BY id DESC LIMIT 1`).get()?.detail?.includes('the task list broke') === false);
ok('...and no topic was left pending', !!bigHalls && photoRows(bigHalls.id).every(r => r.status === 'none'));
const retry = bigHalls ? await fetch(`${base}/api/nodes/${bigHalls.id}/photos/find`, { method: 'POST' }) : null;
const retryBody = retry?.ok ? await retry.json() : null;
ok('the course is not left marked as running: Look again starts a run', retryBody?.started === true, JSON.stringify(retryBody));
await settle();

// ---- 15. a course file's links ---------------------------------------------------
section('15. an imported photo keeps only a licence deed and an archive file page');
const schema = await import(`${B}curriculumSchema.js`);
const goodPhoto = {
    subject: 'Hall', media: 'hall.jpg', licence: 'CC BY-SA 4.0', author: 'Ann Lee',
    licence_url: 'https://creativecommons.org/licenses/by-sa/4.0', source_url: 'https://commons.wikimedia.org/wiki/File:Hall.jpg',
};
const importOne = (p) => {
    try { return schema.normalizeImportTree([{ title: 'T', photos: [p] }]).nodes[0].photos[0]; } catch (err) { return { error: err.message }; }
};
const spaced = importOne({ ...goodPhoto, media: 'Hall  west.jpg' });
ok('a photo\'s file name is kept as written, inner spaces and all', spaced?.media === 'Hall  west.jpg', JSON.stringify(spaced?.media));
const climbing = importOne({ ...goodPhoto, media: '../hall.jpg' });
ok('...while a name that climbs out of the folder loses the photo', climbing?.media === null, JSON.stringify(climbing?.media));
const keptImport = importOne(goodPhoto);
ok('a photo with both links on their hosts is kept, links as written', keptImport?.media === 'hall.jpg'
    && keptImport.credit?.licence_url === goodPhoto.licence_url && keptImport.credit?.source_url === goodPhoto.source_url, JSON.stringify(keptImport));
for (const [label, url] of [
    ['on another host', 'https://evil.example/wiki/File:Hall.jpg'],
    ['on the archive outside its file pages', 'https://commons.wikimedia.org/w/index.php?title=Special:Upload'],
    ['on another port', 'https://commons.wikimedia.org:8443/wiki/File:Hall.jpg'],
    ['carrying a user name', 'https://u:p@commons.wikimedia.org/wiki/File:Hall.jpg'],
    ['over 600 characters', `https://commons.wikimedia.org/wiki/File:${'a'.repeat(700)}.jpg`],
]) {
    const p = importOne({ ...goodPhoto, source_url: url });
    ok(`a source page ${label} loses the photo, keeps the example`, p?.subject === 'Hall' && p.media === null && p.credit === null, JSON.stringify(p));
}
for (const [label, url] of [
    ['on another host', 'https://evil.example/licenses/by-sa/4.0'],
    ['on another port', 'https://creativecommons.org:8443/licenses/by-sa/4.0'],
]) {
    const p = importOne({ ...goodPhoto, licence_url: url });
    ok(`a licence link ${label} is dropped, the photo kept`, p?.media === 'hall.jpg' && p.credit?.licence_url === null, JSON.stringify(p?.credit));
}

// ---- 16. Look again while the course's run goes on ------------------------------
section('16. Look again while the course\'s run goes on is searched right after it');
const until = async (check, ms = 15_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = check(); if (v) return v; await sleep(25); }
    return check();
};
let release = () => { };
archive.requests = [];
// The temple's search finds nothing while the course is created, and a free
// photo when it is asked again.
archive.later['Bulguksa temple'] = [page(9, 'Bulguksa free.jpg', { lic: 'CC0', code: 'cc0', artist: 'Kim Min' })];
const busyCourse = await create('Telling East Asian buildings apart, busy');
await settle();
const [busyHalls, busyRoofs] = topicsOf(busyCourse.id);
ok('the temple topic starts with no photo', !!busyRoofs && photoRows(busyRoofs.id).every(r => r.status === 'none'));
// A run for the halls that waits at its first search...
if (busyHalls && hasTable) db.prepare(`UPDATE node_photos SET status = 'none', hash = NULL WHERE node_id = ?`).run(busyHalls.id);
const templeAsks = () => archive.requests.filter(r => r.url.searchParams.get('gsrsearch')?.startsWith('Bulguksa temple')).length;
const templeAtCreation = templeAsks();
const askedSoFar = archive.requests.length;
archive.hold = new Promise(r => { release = r; });
const hallsRes = busyHalls ? await fetch(`${base}/api/nodes/${busyHalls.id}/photos/find`, { method: 'POST' }) : null;
const hallsRun = hallsRes?.ok ? await hallsRes.json() : null;
await until(() => archive.requests.length > askedSoFar, hallsRun?.started ? 15_000 : 0);
// ...and Look again on the temple while it waits.
const asked = busyRoofs ? await fetch(`${base}/api/nodes/${busyRoofs.id}/photos/find`, { method: 'POST' }) : null;
const askedBody = asked?.ok ? await asked.json() : null;
ok('the topic is taken while the run goes on, and its answer says pending', hallsRun?.started === true
    && askedBody?.started === true && askedBody?.state === 'pending', JSON.stringify({ hallsRun, askedBody }));
const tasksAtAsk = tasks.listTasks().filter(x => x.kind === 'find_photos').length;
release();
archive.hold = null;
const foundAfter = await until(() => busyRoofs && photoRows(busyRoofs.id).some(r => r.status === 'found') && photoRows(busyRoofs.id));
const templeSearches = templeAsks();
ok('the topic is searched again after the run, and its photo found', !!foundAfter && templeAtCreation === 1 && templeSearches === 2
    && foundAfter[0].status === 'found' && foundAfter[0].author === 'Kim Min', JSON.stringify({ templeSearches, rows: busyRoofs && photoRows(busyRoofs.id).map(r => r.status) }));
const followUp = tasks.listTasks().filter(x => x.kind === 'find_photos').at(-1);
ok('...by a run of its own, started from the topic', tasks.listTasks().filter(x => x.kind === 'find_photos').length === tasksAtAsk + 1
    && followUp?.origin?.surface === 'topic' && followUp.origin.nodeId === busyRoofs?.id, JSON.stringify(followUp?.origin));
await settle();
ok('nothing is left waiting in the course', topicsOf(busyCourse.id).every(n => photoRows(n.id).every(r => r.status !== 'pending')));
archive.later = {};

// ---- 18. one picture once per course --------------------------------------------
section('18. a picture the course already keeps under one topic is not kept under another');
// Look again on the temple topic of the first course, whose search now offers
// only the palace hall's file: a free photo, but the palace topic holds it.
archive.later['Bulguksa temple'] = [HALL];
const hallFile = (r) => (r.url.hostname === 'upload.wikimedia.org' || r.url.hostname === 'thumb.wikimedia.org') && r.url.pathname.includes('Hall_of_Supreme_Harmony_2019');
const hallFetchesBefore = archive.requests.filter(hallFile).length;
const againRes = roofsTopic ? await fetch(`${base}/api/nodes/${roofsTopic.id}/photos/find`, { method: 'POST' }) : null;
await settle();
ok('a file the course already keeps is not even downloaded again', hallFetchesBefore > 0 && archive.requests.filter(hallFile).length === hallFetchesBefore,
    JSON.stringify({ before: hallFetchesBefore, after: archive.requests.filter(hallFile).length }));
const againRows = roofsTopic ? photoRows(roofsTopic.id) : [];
const madeHashes = topicsOf(made.id).flatMap(n => photoRows(n.id)).map(r => r.hash).filter(Boolean);
ok('the temple topic stays without a photo rather than repeat the palace hall', againRes?.ok && againRows.length === 1
    && againRows[0].status === 'none' && !againRows[0].hash, JSON.stringify({ s: againRes?.status, rows: againRows.map(r => r.status) }));
ok('...so no picture sits twice in the course', madeHashes.length > 0 && new Set(madeHashes).size === madeHashes.length, madeHashes.length);
// A deleted topic's pictures are out of the course: they no longer hold a file back.
const palaceGone = hallsTopic ? await fetch(`${base}/api/nodes/${hallsTopic.id}`, { method: 'DELETE' }) : null;
const thirdRes = roofsTopic ? await fetch(`${base}/api/nodes/${roofsTopic.id}/photos/find`, { method: 'POST' }) : null;
await settle();
const thirdRows = roofsTopic ? photoRows(roofsTopic.id) : [];
ok('once the palace topic is deleted, the temple topic may keep that picture', palaceGone?.ok && thirdRes?.ok
    && thirdRows[0]?.status === 'found' && thirdRows[0]?.hash === hallRows[0]?.hash, JSON.stringify({ del: palaceGone?.status, rows: thirdRows.map(r => r.status) }));
archive.later = {};

// ---- 19. the plan reuses the course's answers and keeps no unnamed example --------
section('19. the plan reuses the course\'s answers; an example it gives no answer is dropped');
const planTopics = [{ id: -1, title: 'Palace halls' }, { id: -2, title: 'Temple halls' }];
const planProject = { id: made.id, name: 'Telling East Asian buildings apart', description: '' };
planReply = { topics: [{ topic: 1, examples: [{ name: 'Bulguksa', search: 'Bulguksa temple', shows: 'Roofs.', answer: 'temple  HALL' }] }] };
calls = [];
const reused = photos?.planPhotos ? await photos.planPhotos(planProject, planTopics, { known: ['Temple Hall', 'Palace hall'] }) : [];
const planCall = calls.find(c => c.kind === 'photo_plan');
ok('the plan is shown the answers the course already uses', /ANSWERS ALREADY USED IN THIS COURSE[^\n]*Temple Hall; Palace hall/.test(planCall?.user || ''),
    (planCall?.user || '').split('\n').find(l => l.includes('ANSWERS')) ?? 'no such line');
ok('...and an answer of the same kind takes the course\'s spelling', reused[0]?.examples?.[0]?.answer === 'Temple Hall', JSON.stringify(reused));
planReply = { topics: [
    { topic: 1, examples: [
        { name: 'Hall of Supreme Harmony', search: 'Hall of Supreme Harmony', shows: '', answer: 'Palace hall' },
        { name: 'Hall of Central Harmony', search: 'Hall of Central Harmony', shows: '' },
    ] },
    { topic: 2, examples: [{ name: 'Bulguksa', search: 'Bulguksa temple', shows: '', answer: '' }] },
] };
const unnamed = photos?.planPhotos ? await photos.planPhotos(planProject, planTopics) : [];
ok('an example with no answer is not kept once others have one, and a topic left empty is dropped', unnamed.length === 1
    && unnamed[0].examples.length === 1 && unnamed[0].examples[0].answer === 'Palace hall', JSON.stringify(unnamed));
planReply = { topics: [{ topic: 1, examples: [{ name: 'Hall of Supreme Harmony', search: 'Hall of Supreme Harmony', shows: '' }] }] };
const noneNamed = photos?.planPhotos ? await photos.planPhotos(planProject, planTopics) : [];
ok('...while a plan that names none keeps its examples, named by their topic as before', noneNamed.length === 1
    && noneNamed[0].examples.length === 1 && noneNamed[0].examples[0].answer === null, JSON.stringify(noneNamed));
planReply = null;

// ---- 17. a course file naming a file the app does not keep as a photo ------------
section('17. an imported photo naming a sound, a GIF or an oversize file loses the photo');
let oddImport = null;
if (zip && bHall?.photos?.length === 2) {
    const odd = await JSZip.loadAsync(bundleBuf);
    const m = JSON.parse(await odd.file('manifest.json').async('string'));
    const hallNode = (m.nodes || []).find(n => n.title === TOPICS[0].title);
    const credit = { ...hallNode.photos[0] };
    hallNode.photos = [
        { ...credit, media: 'clip.mp3' },
        { ...credit, media: 'moving.gif' },
        { ...credit, media: 'huge.jpg' },
    ];
    odd.file('manifest.json', JSON.stringify(m));
    odd.file('media/clip.mp3', Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2000, 1)]));
    odd.file('media/moving.gif', Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(2000, 2)]));
    odd.file('media/huge.jpg', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(5 * 1024 * 1024, 3)]));
    const form = new FormData();
    form.append('bundle', new Blob([await odd.generateAsync({ type: 'nodebuffer' })]), 'odd.studyvault');
    const r = await fetch(`${base}/api/import/bundle`, { method: 'POST', body: form });
    oddImport = r.ok ? await r.json() : { status: r.status, body: await r.text() };
}
const oddProject = db.prepare('SELECT id FROM projects ORDER BY id DESC LIMIT 1').get();
const oddRows = oddProject ? photoRows(topicsOf(oddProject.id)[0]?.id ?? -1) : [];
ok('the course is imported with its three examples', oddRows.length === 3, JSON.stringify({ oddImport, rows: oddRows.length }));
ok('...none of them kept as a photo, and no credit carried', oddRows.length === 3 && oddRows.every(r => r.status === 'none' && !r.hash && !r.author),
    JSON.stringify(oddRows.map(r => ({ s: r.status, h: !!r.hash }))));

// ---- 20. a topic deleted while the model plans gets no examples ------------------
section('20. a topic deleted while the plan is asked for is neither planned nor searched');
setSetting.run('creation_find_photos', 'true');
archive.requests = [];
let goneTopic = null;
let whilePlanning = null;
onPlan = () => {
    const course = db.prepare('SELECT id FROM projects ORDER BY id DESC LIMIT 1').get();
    goneTopic = course ? topicsOf(course.id)[0] ?? null : null;
    const other = course ? topicsOf(course.id)[1] : null;
    whilePlanning = other ? photos?.topicPhotos(other.id) : null;
    if (goneTopic) db.prepare(`UPDATE nodes SET deleted_at = ? WHERE id = ?`).run(new Date().toISOString(), goneTopic.id);
};
const midDelete = await create('Telling East Asian buildings apart, trimmed');
await settle();
onPlan = null;
const [, keptTopic] = topicsOf(midDelete.id);
ok('the plan was asked for, and the topic deleted meanwhile', !!goneTopic && calls.some(c => c.kind === 'photo_plan'), JSON.stringify(goneTopic));
ok('...that topic has no example rows', !!goneTopic && photoRows(goneTopic.id).length === 0, JSON.stringify(goneTopic && photoRows(goneTopic.id)));
ok('...and its searches were never sent', !archive.requests.some(r => /Hall of Supreme Harmony|Todai-ji/.test(r.url.searchParams.get('gsrsearch') || '')));
ok('the other topic is still planned and searched', !!keptTopic && photoRows(keptTopic.id).length === 1
    && archive.requests.some(r => (r.url.searchParams.get('gsrsearch') || '').startsWith('Bulguksa temple')));
ok('while the plan is asked for, a topic page is told to check back (planning)', whilePlanning?.state === null
    && whilePlanning?.planning === true, JSON.stringify(whilePlanning));
ok('...and once the run is over it is not', !!keptTopic && photos?.topicPhotos(keptTopic.id).planning === false);
// ---- 21. a follow-up that cannot start leaves nothing pending ---------------------
section('21. Look again queued behind a run, then AI turned off: nothing is left pending');
if (busyHalls && busyRoofs && hasTable) {
    db.prepare(`UPDATE node_photos SET status = 'none', hash = NULL WHERE node_id IN (?, ?)`).run(busyHalls.id, busyRoofs.id);
}
let free = () => { };
archive.hold = new Promise(r => { free = r; });
const before19 = archive.requests.length;
const run19 = busyHalls ? await fetch(`${base}/api/nodes/${busyHalls.id}/photos/find`, { method: 'POST' }).then(r => r.ok ? r.json() : null) : null;
await until(() => archive.requests.length > before19, run19?.started ? 15_000 : 0);
const tasksAtRun19 = tasks.listTasks().filter(x => x.kind === 'find_photos').length;
const queued19 = busyRoofs ? await fetch(`${base}/api/nodes/${busyRoofs.id}/photos/find`, { method: 'POST' }).then(r => r.ok ? r.json() : null) : null;
const tasks19 = tasks.listTasks().filter(x => x.kind === 'find_photos').length;
setSetting.run('ai_enabled', 'false');
free();
archive.hold = null;
await settle();
await until(() => busyRoofs && photoRows(busyRoofs.id).every(r => r.status !== 'pending'), 3_000);
ok('the topic was queued behind the run (pending, no task of its own yet)', run19?.started === true && queued19?.started === true
    && queued19?.state === 'pending' && tasks19 === tasksAtRun19, JSON.stringify({ run19, queued19, tasks19, tasksAtRun19 }));
ok('...no follow-up run started with AI off', tasks.listTasks().filter(x => x.kind === 'find_photos').length === tasks19);
ok('...and its rows are not left pending', !!busyRoofs && photoRows(busyRoofs.id).length > 0 && photoRows(busyRoofs.id).every(r => r.status === 'none'),
    JSON.stringify(busyRoofs && photoRows(busyRoofs.id).map(r => r.status)));
setSetting.run('ai_enabled', 'true');

// ---- 22. how a run ends -----------------------------------------------------------
section('22. a run says how it ended, and the chooser\'s picks stay within the limit');
const lookAgain = async (node) => node
    ? fetch(`${base}/api/nodes/${node.id}/photos/find`, { method: 'POST' }).then(r => r.ok ? r.json() : null) : null;
const reset20 = (node) => { if (node && hasTable) db.prepare(`UPDATE node_photos SET status = 'none', hash = NULL WHERE node_id = ?`).run(node.id); };
// The chooser names the same example twice, four photos in all, and every
// download is dropped (past the size cap): only two are ever fetched.
const HALL_Q = 'Hall of Supreme Harmony Forbidden City';
archive.later[HALL_Q] = [1, 2, 3, 4].map(i => page(20 + i, `Taihedian ${i}.jpg`, { lic: 'CC0', code: 'cc0' }));
choiceReply = JSON.stringify({ picks: [{ example: 1, candidates: [1, 2] }, { example: 1, candidates: [3, 4] }] });
reset20(busyHalls);
const from20 = archive.requests.length; // kept: `later` answers a search asked before
archive.oversize = true;
const twice = await lookAgain(busyHalls);
const twiceTask = await settle();
archive.oversize = false;
const fetched = archive.requests.slice(from20).filter(r => r.url.hostname === 'upload.wikimedia.org' || r.url.hostname === 'thumb.wikimedia.org');
ok('an example named twice by the chooser gets no more than two downloads', twice?.started === true && twiceTask?.status === 'done'
    && fetched.length === 2, JSON.stringify({ twice, status: twiceTask?.status, fetched: fetched.map(r => r.url.pathname) }));
archive.later = {};
// A photo that does not fit: the topic says why it has none, until it is searched again.
{
    ok('the app can be given a limit on its files (server/extension.js fileRefusal)', roomHook);
    const photosOf = (node) => fetch(`${base}/api/nodes/${node.id}/photos`).then(r => r.json());
    archive.later[HALL_Q] = [31, 32].map(i => page(i, `Taihedian full ${i}.jpg`, { lic: 'CC0', code: 'cc0' }));
    choiceReply = JSON.stringify({ picks: [{ example: 1, candidates: [1, 2] }] });
    reset20(busyHalls);
    noRoom = true;
    await lookAgain(busyHalls);
    const fullTask = await settle();
    const full = await photosOf(busyHalls);
    ok('a photo with no room for it ends the search as failed, and the topic says why it has none', fullTask?.status === 'error'
        && full.state === 'none' && full.refusal?.messageKey === 'Gate: full.' && full.refusal?.reason === 'no_room', JSON.stringify({ status: fullTask?.status, full }));
    noRoom = false;
    // Asked again behind another course's run, and stopped before it starts.
    let freeFull = () => { };
    archive.hold = new Promise(r => { freeFull = r; });
    const askedFull = archive.requests.length;
    reset20(keptTopic);
    const ahead = await lookAgain(keptTopic);
    await until(() => archive.requests.length > askedFull, ahead?.started ? 15_000 : 0);
    await lookAgain(busyHalls);
    const behind = photoTask();
    const cut = behind?.origin?.nodeId === busyHalls?.id ? tasks.cancelTask(behind.id) : null;
    freeFull();
    archive.hold = null;
    await until(() => tasks.listTasks().every(t => t.kind !== 'find_photos' || t.status !== 'running'));
    const unsaid = await photosOf(busyHalls);
    ok('...nor does it say so once it was asked again, even if that search was stopped before it started', ahead?.started === true && cut?.ok === true && unsaid.state === 'none' && !unsaid.refusal, JSON.stringify({ ahead, cut, unsaid }).slice(0, 300));
    await lookAgain(busyHalls);
    await settle();
    const again = await photosOf(busyHalls);
    ok('...and once there is room the next search finds it and says nothing of it', again.state !== 'none' && again.photos.length > 0 && !again.refusal, JSON.stringify(again).slice(0, 300));
    archive.later = {};
}
// The chooser fails for the only topic searched: the task says failed.
choiceReply = null;
reset20(busyHalls);
const broken = await lookAgain(busyHalls);
const brokenTask = await settle();
ok('a run where the chooser failed for every topic is a failed task, not a finished one', broken?.started === true
    && brokenTask?.status === 'error', JSON.stringify({ broken, status: brokenTask?.status }));
ok('...and its topic is not left pending', !!busyHalls && photoRows(busyHalls.id).every(r => r.status === 'none'));
choiceReply = undefined;
// A run stopped while it waits behind another, its course deleted meanwhile.
reset20(busyHalls);
reset20(keptTopic);
let free20 = () => { };
archive.hold = new Promise(r => { free20 = r; });
const asked20 = archive.requests.length;
const first20 = await lookAgain(busyHalls);
await until(() => archive.requests.length > asked20, first20?.started ? 15_000 : 0);
const second20 = await lookAgain(keptTopic);
const waiting = photoTask();
const stopped = waiting && waiting.origin?.nodeId === keptTopic?.id ? tasks.cancelTask(waiting.id) : null;
if (midDelete.id) db.prepare('UPDATE projects SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), midDelete.id);
free20();
archive.hold = null;
await until(() => photoTask()?.status !== 'running' && tasks.listTasks().every(t => t.kind !== 'find_photos' || t.status !== 'running'));
const after20 = tasks.listTasks().find(t => t.id === waiting?.id);
ok('a run stopped while it waited, its course deleted meanwhile, says stopped, not finished', second20?.started === true
    && stopped?.ok === true && after20?.status === 'cancelled', JSON.stringify({ second20, stopped, status: after20?.status }));
// A process stopped mid-run leaves rows waiting; the next start settles them.
if (busyHalls && hasTable) db.prepare(`UPDATE node_photos SET status = 'pending', hash = NULL WHERE node_id = ?`).run(busyHalls.id);
const settled = photos?.settleStalePhotos?.();
ok('at startup, rows a stopped process left waiting read as none', settled > 0 && !!busyHalls
    && photoRows(busyHalls.id).every(r => r.status === 'none'), JSON.stringify({ settled, rows: busyHalls && photoRows(busyHalls.id).map(r => r.status) }));
const indexSrc = readFileSync(SERVER_DIR ? join(SERVER_DIR, 'index.js') : new URL('../server/index.js', import.meta.url), 'utf8');
ok('...which the server does as it starts', /settleStalePhotos\(\)/.test(indexSrc));

// ---- 23. a course made without photos gets them from its page ---------------------
section('23. a course made without photos gets them from its page; signs come as drawings on white');
const findCourse = (id) => fetch(`${base}/api/projects/${id}/photos/find`, { method: 'POST' })
    .then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
const practice = (id) => fetch(`${base}/api/projects/${id}/photo-practice`).then(r => r.json()).catch(() => null);
const SIGN_Q = 'Netherlands road sign B6';
const STOP_Q = 'Netherlands road sign B7';
ARCHIVE[SIGN_Q] = [drawingPage(1, 'Nederlands verkeersbord B6.svg')];
ARCHIVE[STOP_Q] = [drawingPage(1, 'Nederlands verkeersbord B7 notpng.svg')];
// The course from 9, made with the setting off: it has no photos at all.
const [signTopic] = topicsOf(off.id);
planReply = { topics: [{ topic: 1, examples: [
    { name: 'Voorrang verlenen', search: SIGN_Q, shows: 'A triangle with a red edge, point down.', answer: 'Give way' },
    { name: 'Stop', search: STOP_Q, shows: 'A red octagon.', answer: 'Stop' },
] }] };
choiceReply = JSON.stringify({ picks: [{ example: 1, candidates: [1] }, { example: 2, candidates: [1] }] });
setSetting.run('creation_find_photos', 'false');
ok('an unknown course is refused', (await findCourse(999_999)).status === 404);
setSetting.run('ai_enabled', 'false');
const aiOff = await findCourse(off.id);
setSetting.run('ai_enabled', 'true');
ok('with AI off the press is refused, in words the learner reads', aiOff.status === 409 && aiOff.body?.messageKey === 'AI features are disabled', JSON.stringify(aiOff));
const before23 = await practice(off.id);
ok('the course says it has no photos, none is being looked for, and no run has been through it', before23?.photos === 0 && before23?.finding === false
    && before23?.looked === false, JSON.stringify(before23));
const madeState = await practice(made.id);
ok('...while a course whose creation run went through says so (its page offers no second look)', madeState?.looked === true, JSON.stringify(madeState));
calls = [];
const asked23 = archive.requests.length;
let free23 = () => { };
archive.hold = new Promise(r => { free23 = r; });
const tasks23 = tasks.listTasks().filter(x => x.kind === 'find_photos').length;
const press = await findCourse(off.id);
await until(() => archive.requests.length > asked23, press.body?.started ? 15_000 : 0);
const during = await practice(off.id);
const again23 = await findCourse(off.id);
const task23 = photoTask();
free23();
archive.hold = null;
await settle();
const after23 = await practice(off.id);
ok('the press starts a run for the course, with creation\'s setting off (it is the learner\'s own ask)', press.status === 200 && press.body?.started === true
    && press.body?.finding === true, JSON.stringify(press));
ok('...the course reads as finding while it runs, and not once it is over', during?.finding === true && after23?.finding === false, JSON.stringify({ during, after23 }));
ok('...then says what came of it, and that a run has been through it', after23?.looked === true && after23?.lastRun?.outcome === 'done'
    && after23?.lastRun?.topics === 1 && after23?.lastRun?.found === 1, JSON.stringify(after23));
ok('...a second press while it runs starts nothing', again23.status === 200 && again23.body?.started === false && again23.body?.finding === true
    && tasks.listTasks().filter(x => x.kind === 'find_photos').length === tasks23 + 1, JSON.stringify(again23));
ok('...its task says it came from the course\'s page', task23?.origin?.surface === 'project' && task23?.origin?.projectId === off.id, JSON.stringify(task23?.origin));
const choice23 = calls.find(c => c.kind === 'photo_choice');
ok('the picker is told a sign\'s drawing beats a photo of it, and sees which candidates are drawings', !!choice23
    && /candidate marked "\(drawing\)"/.test(choice23.system) && /Nederlands verkeersbord B6 \(drawing\)/.test(choice23.user), choice23?.user);
const signRows = signTopic ? photoRows(signTopic.id) : [];
ok('the sign is kept; the one whose rendering was not a PNG is not', signRows.length === 2 && signRows[0].status === 'found' && signRows[1].status === 'none',
    JSON.stringify(signRows.map(r => [r.subject, r.status])));
ok('...with the archive\'s credit and file page', signRows[0]?.licence === 'Public domain'
    && signRows[0]?.source_url === 'https://commons.wikimedia.org/wiki/File:Nederlands_verkeersbord_B6.svg', JSON.stringify(signRows[0]));
const svgAsked = archive.requests.slice(asked23).filter(r => /\.svg$/i.test(r.url.pathname));
ok('the SVG itself is never fetched, only its rendering', svgAsked.length === 0
    && archive.requests.slice(asked23).some(r => /960px-Nederlands_verkeersbord_B6\.svg\.png$/.test(r.url.pathname)), JSON.stringify(svgAsked.map(r => r.url.pathname)));
const signMedia = signRows[0]?.hash ? db.prepare('SELECT mime FROM media_files WHERE hash = ? AND project_id = ?').get(signRows[0].hash, off.id) : null;
const signFile = signRows[0]?.hash ? Buffer.from(await (await fetch(`${base}/api/media/${signRows[0].hash}`)).arrayBuffer()) : null;
let corner = null, middle = null;
if (signFile?.length) {
    const img = await loadImage(signFile);
    const c = createCanvas(img.width, img.height);
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    corner = [...g.getImageData(2, 2, 1, 1).data];
    middle = [...g.getImageData(480, 600, 1, 1).data];
}
ok('the kept drawing is a PNG laid on white: its see-through corner is white, the sign still red', signMedia?.mime === 'image/png'
    && corner?.join() === '255,255,255,255' && middle?.[0] > 200 && middle?.[1] < 40 && middle?.[3] === 255, JSON.stringify({ mime: signMedia?.mime, corner, middle }));
planReply = null;
choiceReply = undefined;
setSetting.run('creation_find_photos', 'true');

// ---- 24. a long course is asked about to its end ----------------------------------
section('24. a course longer than one plan call is asked about to its last topic');
const longId = Number(db.prepare('INSERT INTO projects (name) VALUES (?)').run('A long course').lastInsertRowid);
const insLong = db.prepare('INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, NULL, ?, ?)');
for (let i = 1; i <= 70; i++) insLong.run(longId, `Long topic ${i}`, i);
const LATE_Q = 'Netherlands road sign J1';
ARCHIVE[LATE_Q] = [drawingPage(1, 'Nederlands verkeersbord J1.svg')];
const EARLY_Q = 'Long course hall';
ARCHIVE[EARLY_Q] = [HALL];
// Topics 5 and 65 are learned by sight, under whatever number their call
// gives them; the second call lists topic 5's example again, for topic 65.
planReply = (user) => {
    const listed = [...user.matchAll(/^(\d+)\. Long topic (\d+)$/gm)];
    const at = (n) => Number(listed.find(m => m[2] === String(n))?.[1]);
    const hall = (name) => ({ name, search: EARLY_Q, shows: 'The double roof.', answer: 'Palace hall' });
    if (at(5)) return { topics: [{ topic: at(5), examples: [hall('The hall')] }] };
    if (at(65)) return { topics: [{ topic: at(65), examples: [
        { name: 'Gevaarlijke bocht', search: LATE_Q, shows: 'A triangle with a bend in it.', answer: 'Dangerous bend' },
        hall('The hall, again'),
    ] }] };
    return { topics: [] };
};
choiceReply = JSON.stringify({ picks: [{ example: 1, candidates: [1] }] });
calls = [];
const long24 = await findCourse(longId);
await settle();
const plans24 = calls.filter(c => c.kind === 'photo_plan');
ok('a 70-topic course is asked about in two plan calls, the second from topic 61', plans24.length === 2
    && /^60\. Long topic 60$/m.test(plans24[0].user) && !/Long topic 61$/m.test(plans24[0].user)
    && /^1\. Long topic 61$/m.test(plans24[1].user) && /^10\. Long topic 70$/m.test(plans24[1].user),
    JSON.stringify(plans24.map(c => c.user.slice(-120))));
const lateTopic = db.prepare('SELECT id FROM nodes WHERE project_id = ? AND title = ?').get(longId, 'Long topic 65');
const lateRows = lateTopic ? photoRows(lateTopic.id) : [];
ok('...and topic 65 gets its drawing', long24.body?.started === true && lateRows[0]?.subject === 'Gevaarlijke bocht' && lateRows[0].status === 'found',
    JSON.stringify({ long24: long24.body, lateRows: lateRows.map(r => [r.subject, r.status]) }));
const earlyTopic = db.prepare('SELECT id FROM nodes WHERE project_id = ? AND title = ?').get(longId, 'Long topic 5');
const earlyRows = earlyTopic ? photoRows(earlyTopic.id) : [];
ok('an example the first call listed is not listed again by the second', earlyRows.length === 1 && earlyRows[0].status === 'found'
    && lateRows.length === 1, JSON.stringify({ early: earlyRows.map(r => [r.subject, r.status]), late: lateRows.map(r => r.subject) }));
planReply = null;
choiceReply = undefined;

// ---- 25. a run that reached no archive, then the press again ---------------------
section('25. a run where no search reached the archive fails; pressing again searches what it planned');
const offlineId = Number(db.prepare('INSERT INTO projects (name) VALUES (?)').run('An offline course').lastInsertRowid);
const insOffline = db.prepare('INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, NULL, ?, ?)');
insOffline.run(offlineId, 'Offline topic 1', 1);
insOffline.run(offlineId, 'Offline topic 2', 2);
const OFFLINE_Q = 'Offline course hall';
ARCHIVE[OFFLINE_Q] = [HALL];
planReply = (user) => /^1\. Offline topic 1$/m.test(user)
    ? { topics: [{ topic: 1, examples: [{ name: 'The offline hall', search: OFFLINE_Q, shows: 'The double roof.', answer: 'Palace hall' }] }] }
    : { topics: [] };
choiceReply = JSON.stringify({ picks: [{ example: 1, candidates: [1] }] });
archive.broken = true;
const offline25 = await findCourse(offlineId);
await settle();
archive.broken = false;
const offlineTopic = db.prepare('SELECT id FROM nodes WHERE project_id = ? AND title = ?').get(offlineId, 'Offline topic 1');
const failed25 = await practice(offlineId);
ok('a run where every search failed ends failed, and the course is offered the press again', offline25.body?.started === true
    && failed25?.lastRun?.outcome === 'failed' && failed25?.looked === false && failed25?.photos === 0,
    JSON.stringify({ offline25: offline25.body, failed25 }));
ok('...its topic is not left waiting', !!offlineTopic && photoRows(offlineTopic.id).length === 1
    && photoRows(offlineTopic.id).every(r => r.status === 'none'), JSON.stringify(offlineTopic && photoRows(offlineTopic.id)));
calls = [];
const again25 = await findCourse(offlineId);
await settle();
const done25 = await practice(offlineId);
const plans25 = calls.filter(c => c.kind === 'photo_plan');
ok('pressed again, the topic the first run planned is searched again, as planned, and keeps its photo', again25.body?.started === true
    && done25?.lastRun?.outcome === 'done' && done25?.looked === true && !!offlineTopic
    && photoRows(offlineTopic.id).length === 1 && photoRows(offlineTopic.id)[0].status === 'found',
    JSON.stringify({ again25: again25.body, done25, rows: offlineTopic && photoRows(offlineTopic.id).map(r => [r.subject, r.status]) }));
ok('...and only the topics it never planned are asked about', plans25.length === 1
    && !/Offline topic 1$/m.test(plans25[0].user) && /Offline topic 2$/m.test(plans25[0].user), JSON.stringify(plans25.map(c => c.user.slice(-80))));
planReply = null;
choiceReply = undefined;

// ---- 29. an archive whose search is often full ------------------------------------
section('29. a search the archive is too full for costs that example its turn, not the run');
const searchOf = (u) => (u.searchParams.get('gsrsearch') || '').replace(/ filetype:[a-z|]+$/, '');
const wayOf = (u) => (u.searchParams.has('gpssearch') ? 'names' : u.searchParams.has('gsrqiprofile') ? 'words' : 'ranked');
const TEN = ['Himeji Castle', 'Golden Pavilion', 'Supreme Harmony', 'Temple of Heaven', 'Gyeongbokgung', 'Bulguksa Hall', 'One Pillar Pagoda', 'Wat Arun', 'Angkor Wat', 'Borobudur'];
for (const [i, name] of TEN.entries()) ARCHIVE[`${name} seen from outside`] = [page(1, `${name} 2020.jpg`, { lic: 'CC0', code: 'cc0', artist: `Author ${i}` })];
planReply = (user) => ({ topics: [...user.matchAll(/^(\d+)\. (.+?)(?: — .*)?$/gm)].filter(m => TEN.some(n => m[2].startsWith(n)))
    .map(m => { const name = TEN.find(n => m[2].startsWith(n)); return { topic: Number(m[1]), examples: [{ name, search: `${name} seen from outside`, shows: 'Its roof.', answer: name }] }; }) });
choiceReply = JSON.stringify({ picks: [{ example: 1, candidates: [1] }] });
const tenTopics = (name) => {
    const id = Number(db.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid);
    TEN.forEach((t, i) => db.prepare('INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, NULL, ?, ?)').run(id, t, i + 1));
    return id;
};
const rowsIn = (id) => topicsOf(id).flatMap(n => photoRows(n.id));
const foundIn = (id) => rowsIn(id).filter(r => r.status === 'found').length;
const lastPhotoLog = () => db.prepare(`SELECT event, detail FROM activity_log WHERE event LIKE 'photos.%' ORDER BY id DESC LIMIT 1`).get();
const owedOf = (id) => {
    const mine = Object.entries(JSON.parse(db.prepare(`SELECT value FROM settings WHERE key = 'photos_owed'`).get()?.value || '{}')).filter(([, o]) => o.p === id);
    return mine.length ? { rows: mine.map(([row]) => Number(row)), tries: mine[0][1].tries, each: Object.fromEntries(mine) } : undefined;
};
const photosOf = (node) => fetch(`${base}/api/nodes/${node.id}/photos`).then(r => r.json());
const look = async (id) => { await findCourse(id); return settle(); };

// Half of the ranked searches refused, three of four by the words alone, no file name that starts so: as measured.
let ranked = 0, worded = 0;
archive.refuse = (u) => (wayOf(u) === 'ranked' ? ranked++ % 2 === 0 : wayOf(u) === 'words' && worded++ % 4 !== 3);
archive.requests = [];
archive.maxInflight = 0;
const half = tenTopics('Half refused');
const halfTask = await look(half);
ok('an archive that refuses half of the searches still gives a photo for every topic', foundIn(half) === 10, JSON.stringify({ found: foundIn(half), log: lastPhotoLog() }));
ok('...one request at a time, and the run ends finished', archive.maxInflight === 1 && halfTask?.status === 'done' && lastPhotoLog()?.event === 'photos.done', JSON.stringify({ at: archive.maxInflight, task: halfTask?.status, log: lastPhotoLog() }));
const askedAt = (i) => archive.requests.flatMap((r, at) => (searchOf(r.url).startsWith(TEN[i]) ? [at] : []));
ok('...a refused topic is asked about again once the others had their turn', askedAt(0).at(-1) > askedAt(9)[0], JSON.stringify([askedAt(0), askedAt(9)]));

// One topic the archive never answers for.
archive.refuse = (u) => searchOf(u).startsWith(TEN[3]);
archive.requests = [];
const one = tenTopics('One never answered');
const oneTask = await look(one);
const heaven = topicsOf(one)[3];
ok('a topic that got no answer does not end the run: the other nine have their photo', foundIn(one) === 9, foundIn(one));
ok('...which reads as finished, not as photos that were not added', oneTask?.status === 'done', JSON.stringify(oneTask && { s: oneTask.status, e: oneTask.error }));
const askedFor = archive.requests.filter(r => searchOf(r.url).startsWith(TEN[3])).length;
ok('...it is asked about again in the same run, a few times and no more', askedFor > 2 && askedFor <= 8, askedFor);
ok('...its file names are looked up once, the last time by the example\'s own name', (() => {
    const names = archive.requests.map(r => r.url.searchParams.get('gpssearch')).filter(Boolean);
    return names.length === 2 && names[1] === TEN[3];
})(), JSON.stringify(archive.requests.map(r => r.url.searchParams.get('gpssearch')).filter(Boolean)));
ok('...nothing is left waiting, and the topic says why it has none', rowsIn(one).every(r => r.status !== 'pending')
    && (await photosOf(heaven))?.refusal?.messageKey === BUSY_LINE, JSON.stringify(await photosOf(heaven)));
ok('...it is kept to be looked for later, and nothing else is', owedOf(one)?.rows?.length === 1 && owedOf(one).rows[0] === photoRows(heaven.id)[0].id, JSON.stringify(owedOf(one)));
archive.refuse = null;
archive.requests = [];
const LATER = Date.now() + 7 * 3_600_000;
photos?.lookForOwed?.(Date.now());
await settle();
ok('not before its time', archive.requests.length === 0, archive.requests.length);
photos?.lookForOwed?.(LATER);
await settle();
ok('looked for again later, by itself: only that one is searched, and its photo found', foundIn(one) === 10
    && archive.requests.filter(r => searchOf(r.url)).every(r => searchOf(r.url).startsWith(TEN[3])), JSON.stringify({ found: foundIn(one), asked: archive.requests.map(r => searchOf(r.url)) }));
ok('...and then nothing is kept for later', !owedOf(one));

// An archive whose search is full all day.
archive.refuse = (u) => wayOf(u) !== 'names';
archive.requests = [];
const day = tenTopics('Full all day');
const dayTask = await look(day);
ok('a run with no photo says the archive is busy, in a sentence of the app\'s own', dayTask?.status === 'error' && dayTask.errorKey === BUSY_LINE
    && dayTask.failure?.messageKey === BUSY_LINE && lastPhotoLog()?.event === 'photos.busy', JSON.stringify({ task: dayTask && { e: dayTask.error, k: dayTask.errorKey }, log: lastPhotoLog() }));
ok('...the same one to the button that asked, which stays', await (async () => {
    const s = await practice(day);
    return s?.lastRun?.outcome === 'busy' && s.lastRun.refusal?.messageKey === BUSY_LINE && s.looked === false;
})(), JSON.stringify(await practice(day)));
ok('...within a bound on requests', archive.requests.length <= 240, archive.requests.length);
let laterRuns = 0;
for (let i = 1; i <= 6; i++) {
    const before = archive.requests.length;
    photos?.lookForOwed?.(Date.now() + i * 24 * 3_600_000);
    await settle();
    if (archive.requests.length > before) laterRuns++;
}
ok('it is looked for again three times, then no more', laterRuns === 3 && !owedOf(day), JSON.stringify({ laterRuns, owed: owedOf(day) }));
ok('...a try nobody asked for that finds nothing leaves the task list', photoTask()?.id === dayTask?.id && lastPhotoLog()?.event === 'photos.busy', JSON.stringify([photoTask()?.id, dayTask?.id, lastPhotoLog()]));
ok('...and Look again on a topic still works, and starts the count anew', await (async () => {
    await lookAgain(topicsOf(day)[0]);
    await settle();
    return owedOf(day)?.rows?.length === 1 && owedOf(day).tries === 0;
})(), JSON.stringify(owedOf(day)));
setSetting.run('creation_find_photos', 'false');
archive.refuse = null;
archive.requests = [];
photos?.lookForOwed?.(Date.now() + 24 * 3_600_000);
await settle();
ok('a search the learner asked for goes on with the photo setting off', archive.requests.length > 0 && !owedOf(day), archive.requests.length);
setSetting.run('creation_find_photos', 'true');

// What is owed is kept by example: Look again on one topic leaves the others as they were.
archive.refuse = (u) => wayOf(u) !== 'names';
const mixed = tenTopics('Owed by the creation');
await photos?.startPhotos(mixed)?.done;
await lookAgain(topicsOf(mixed)[0]);
await settle();
const firstRow = photoRows(topicsOf(mixed)[0].id)[0].id;
ok('Look again on one topic marks that one as asked for, and no other', owedOf(mixed)?.rows?.length === 10
    && Object.entries(owedOf(mixed).each).every(([id, o]) => o.asked === (Number(id) === firstRow)), JSON.stringify(owedOf(mixed)));
setSetting.run('creation_find_photos', 'false');
archive.refuse = null;
archive.requests = [];
photos?.lookForOwed?.(Date.now() + 24 * 3_600_000);
await settle();
ok('...so with the setting off only that one is searched', !owedOf(mixed) && archive.requests.filter(r => searchOf(r.url)).every(r => searchOf(r.url).startsWith(TEN[0])) && foundIn(mixed) === 1,
    JSON.stringify(archive.requests.map(r => searchOf(r.url))));
setSetting.run('creation_find_photos', 'true');

// The model fails once, on a topic whose other example was refused: the later round makes it good.
const pair = Number(db.prepare('INSERT INTO projects (name) VALUES (?)').run('One model error').lastInsertRowid);
const pairTopic = Number(db.prepare('INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, NULL, ?, 1)').run(pair, 'Two roofs').lastInsertRowid);
for (const [i, name] of TEN.slice(0, 2).entries()) {
    db.prepare(`INSERT INTO node_photos (node_id, position, subject, search, shows, answer, status) VALUES (?, ?, ?, ?, 'Its roof.', ?, 'none')`).run(pairTopic, i, name, `${name} seen from outside`, name);
}
let refusals = 0;
archive.refuse = (u) => searchOf(u).startsWith(TEN[1]) && refusals++ < 2;
const goodReply = choiceReply;
choiceReply = null;
let waited = 0;
photos?.setPhotoFetchForTest(fakeArchive, { wait: async () => { waited++; choiceReply = JSON.stringify({ picks: [{ example: 1, candidates: [1] }, { example: 2, candidates: [1] }] }); } });
await photos?.startPhotos(pair, { nodeIds: [pairTopic], origin: { surface: 'topic', nodeId: pairTopic } })?.done;
ok('a model error made good in a later round is not a run that failed', waited > 0 && foundIn(pair) >= 1 && photoTask()?.status === 'done' && !/topics failed/.test(lastPhotoLog()?.detail), JSON.stringify({ waited, found: foundIn(pair), task: photoTask()?.status, log: lastPhotoLog() }));
photos?.setPhotoFetchForTest(fakeArchive);
choiceReply = goodReply;

// A retry of the app's own that the model fails: said as what it is, and what is owed stays.
archive.refuse = (u) => wayOf(u) !== 'names';
const ill = tenTopics('The model fails later');
await look(ill);
archive.refuse = null;
choiceReply = null;
const before29 = photoTask()?.id;
photos?.lookForOwed?.(LATER + 24 * 3_600_000);
await settle();
ok('a model that fails the app\'s own retry is no busy archive, and asks nothing of the learner', lastPhotoLog()?.event === 'photos.failed' && photoTask()?.id === before29
    && owedOf(ill)?.rows?.length === 10 && owedOf(ill).tries === 1, JSON.stringify({ log: lastPhotoLog(), owed: owedOf(ill)?.tries }));
choiceReply = goodReply;

// What happens during a pause: a topic deleted is searched no more, and Look again ends the pause.
archive.refuse = (u) => searchOf(u).startsWith(TEN[2]) || searchOf(u).startsWith(TEN[3]);
const gone = tenTopics('Deleted in a pause');
const [, , third, fourth] = topicsOf(gone);
let atPause = 0;
photos?.setPhotoFetchForTest(fakeArchive, { wait: async () => {
    if (waited !== -1 && !archive.requests.some(r => searchOf(r.url).startsWith(TEN[9]))) return;
    waited = -1;
    if (atPause) return;
    atPause = archive.requests.length;
    db.prepare("UPDATE nodes SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), third.id);
} });
archive.requests = [];
await look(gone);
ok('a topic deleted during a pause is not searched for after it', atPause > 0 && archive.requests.slice(atPause).some(r => searchOf(r.url).startsWith(TEN[3]))
    && !archive.requests.slice(atPause).some(r => searchOf(r.url).startsWith(TEN[2])) && photoRows(third.id).every(r => r.status === 'none'), JSON.stringify({ atPause, after: archive.requests.slice(atPause).map(r => searchOf(r.url)) }));
ok('...nor kept for later', owedOf(gone)?.rows?.length === 1 && owedOf(gone).rows[0] === photoRows(fourth.id)[0].id, JSON.stringify(owedOf(gone)));
const pressed = tenTopics('Look again in a pause');
const ninth = topicsOf(pressed)[8];
let pressedAt = 0;
photos?.setPhotoFetchForTest(fakeArchive, { wait: (ms, signal) => {
    if (pressedAt || !archive.requests.some(r => searchOf(r.url).startsWith(TEN[9]))) return Promise.resolve();
    return new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('woken')), { once: true });
        setTimeout(resolve, 3000);
        void lookAgain(ninth).then(() => { pressedAt ||= archive.requests.length; });
    });
} });
archive.requests = [];
const t29 = Date.now();
await look(pressed);
await settle();
ok('Look again during a pause ends it', pressedAt > 0 && Date.now() - t29 < 2500, JSON.stringify({ pressedAt, ms: Date.now() - t29 }));
archive.refuse = null;
photos?.setPhotoFetchForTest(fakeArchive);

// A real "slow down" part of the way: stops at once, and says so only where nothing was found.
archive.requests = [];
const cut = tenTopics('Cut by a 429');
let asks = 0;
archive.onSearch = () => { if (++asks === 3) archive.busy = 2; };
const cutTask = await look(cut);
archive.onSearch = null;
archive.busy = 0;
ok('a real 429 still stops the run at its second answer, and what it found stands', foundIn(cut) === 2 && lastPhotoLog()?.event === 'photos.busy'
    && archive.requests.length === 7 && cutTask?.status === 'done', JSON.stringify({ found: foundIn(cut), n: archive.requests.length, log: lastPhotoLog(), task: cutTask?.status }));
ok('...the topics it did not reach are looked for later', owedOf(cut)?.rows?.length === 8, JSON.stringify(owedOf(cut)));
const tenth = photos?.startPhotos(cut, { nodeIds: [topicsOf(cut)[9].id], origin: { surface: 'topic', nodeId: topicsOf(cut)[9].id } });
await tenth?.done;
ok('a topic found meanwhile is taken off them', owedOf(cut)?.rows?.length === 7, JSON.stringify(owedOf(cut)));
ok('the server looks for them again after a restart', /startsModelWork\) .*resumeOwedPhotos\(\)/.test(indexSrc));
planReply = null;
choiceReply = undefined;

// ---- 26. the plan gives each part its own photos ---------------------------------
section('26. a lesson of several parts: each part shows the photos the plan gives it');
// A part's writer is offered only the photos the plan gives that part. The
// writer here places every photo it is offered, so what a part shows is what
// it was offered: a writer offered every photo would put them all in part 1.
const { backOffLessonsForTest } = await import(`${B}feedGen.js`);
backOffLessonsForTest(10 * 60_000); // no background burst writes these topics meanwhile
const PLAIN_LESSON = LESSON.replace(/\n\n(?:\[\[photo:\d+\]\]|!\[[^\n]*)(?=\n\n)/g, '');
lessonReply = (system) => [PLAIN_LESSON, ...[...system.matchAll(/^\[\[photo:(\d+)\]\] /gm)].map(m => `[[photo:${m[1]}]]`)].join('\n\n');
const SPREAD_PARTS = [
    { title: 'Palace halls', focus: 'How a palace hall shows its rank in its roof and terrace.' },
    { title: 'Temple towers', focus: 'How a temple tower rises in tiers.' },
    { title: 'Garden gates', focus: 'How a garden gate frames the view behind it.' },
];
const spreadCourse = Number(db.prepare('INSERT INTO projects (name) VALUES (?)').run('Reading Chinese buildings').lastInsertRowid);
const insSpread = db.prepare(`INSERT INTO node_photos (node_id, position, subject, search, shows, answer, status, hash, width, height, author, licence)
    VALUES (?, ?, ?, ?, ?, ?, 'found', ?, 1600, 1000, 'Ann Lee', 'CC BY-SA 4.0')`);
const addSpreadPhoto = (nodeId, position, [subject, shows]) => insSpread.run(nodeId, position, subject, subject, shows, subject, `${nodeId}-${position}`.padStart(64, '0'));
/** A topic outlined in three parts, no question or paper between them, with these photos in this order. */
const spreadTopic = (title, examples) => {
    const id = Number(db.prepare('INSERT INTO nodes (project_id, parent_id, title, description, position) VALUES (?, NULL, ?, ?, 1)')
        .run(spreadCourse, title, 'Palace halls, temple towers and garden gates, told apart by their look.').lastInsertRowid);
    db.prepare(`INSERT INTO feed_items (node_id, kind, seq, content, meta, status) VALUES (?, 'plan', 0, ?, ?, 'internal')`)
        .run(id, JSON.stringify({ parts: SPREAD_PARTS }), JSON.stringify({ skippedQ: [1, 2, 3], skippedPractice: true }));
    examples.forEach((e, i) => addSpreadPhoto(id, i, e));
    return id;
};
/** What each written part places, by the photos' subjects: `{ 1: [...], 2: [...] }`. */
const shownByPart = (nodeId) => {
    const name = new Map(photoRows(nodeId).map(r => [r.uuid, r.subject]));
    const out = {};
    for (const r of db.prepare(`SELECT seq, content FROM feed_items WHERE node_id = ? AND kind = 'lesson' ORDER BY seq`).all(nodeId)) {
        out[(r.seq + 1) / 2] = (photos?.placedPhotoIds(r.content) || []).map(u => name.get(u) || u);
    }
    return out;
};
const planMetaOf = (nodeId) => JSON.parse(db.prepare(`SELECT meta FROM feed_items WHERE node_id = ? AND kind = 'plan'`).get(nodeId)?.meta || '{}');
/** Write the topic's parts named (`lesson 2`...), and no other step; the "which part" calls made. */
async function writeParts(nodeId, labels) {
    calls = [];
    const ac = new AbortController();
    try {
        await generateForNode(nodeId, { signal: ac.signal, onStep: (l) => { if (!labels.includes(l)) ac.abort(); } });
    } catch { /* the abort, by design */ }
    return calls.filter(c => c.kind === 'photo_parts');
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Listed tower first: a photo goes where its subject is taught, not by its place in the list.
const sights = spreadTopic('Chinese buildings by their look', [
    ['Tower of Buddhist Incense', 'The tower rising in tiers above the hill.'],
    ['Hall of Supreme Harmony', 'The double-eaved roof over the marble terrace.'],
    ['Moon gate in a Suzhou garden', 'The round opening framing the garden behind it.'],
]);
const asked1 = await writeParts(sights, ['lesson 1']);
const after1 = shownByPart(sights);
ok('part 1 shows the photo of its own focus, not every photo', same(after1, { 1: ['Hall of Supreme Harmony'] }), JSON.stringify(after1));
const map1 = planMetaOf(sights).photoParts;
ok('...placed by one call before part 1, for all three photos, the plan naming the model that placed them', asked1.length === 1
    && listedPhotos(asked1[0].user).length === 3 && Object.keys(map1?.map || {}).length === 3 && /stub-model/.test(map1?.model || ''),
    JSON.stringify({ asked: asked1.length, map1 }));
// A photo found after part 1 was written, of what part 3 teaches.
addSpreadPhoto(sights, 3, ['Lattice window in a garden wall', 'The patterned window framing the plants behind it.']);
const asked2 = await writeParts(sights, ['lesson 2', 'lesson 3']);
const after3 = shownByPart(sights);
ok('parts 2 and 3 each show their own; a photo found after part 1 goes to the part still to write that teaches it',
    same(after3, { 1: ['Hall of Supreme Harmony'], 2: ['Tower of Buddhist Incense'], 3: ['Moon gate in a Suzhou garden', 'Lattice window in a garden wall'] }),
    JSON.stringify(after3));
ok('...placed by one more call, for that photo alone', asked2.length === 1 && listedPhotos(asked2[0].user).length === 1,
    JSON.stringify(asked2.map(c => listedPhotos(c.user))));
// Part 2 asked for again (a new version): it keeps its photo, and nothing is asked again.
const row2 = db.prepare(`SELECT id, meta FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND seq = 3`).get(sights);
if (row2) db.prepare('UPDATE feed_items SET meta = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(row2.meta || '{}'), newVersionAsked: new Date().toISOString() }), row2.id);
const asked3 = await writeParts(sights, ['lesson 2']);
const rewritten = shownByPart(sights);
const newRow2 = db.prepare(`SELECT id FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND seq = 3`).get(sights);
ok('part 2 written again keeps its own photo', !!row2 && newRow2?.id !== row2.id && same(rewritten[2], ['Tower of Buddhist Incense']) && asked3.length === 0,
    JSON.stringify({ rewritten, asked: asked3.length, same: newRow2?.id === row2?.id }));

// No photo of the hall: part 1 shows none, and its card does not show the
// photos parts 2 and 3 wait for.
const later = spreadTopic('Towers and gates', [
    ['Pagoda of Six Harmonies', 'The tiers of eaves, one per storey.'],
    ['Moon gate in a Shanghai garden', 'The round opening framing the garden behind it.'],
]);
await writeParts(later, ['lesson 1']);
const later1 = shownByPart(later);
const laterCard = photos?.lessonPhotoFields(later, db.prepare(`SELECT content FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND seq = 1`).get(later)?.content || '',
    { partIndex: 1, partCount: 3 }) || {};
ok('a part whose focus no photo shows places none, and its card shows none of the photos later parts wait for',
    same(later1, { 1: [] }) && !laterCard.photos && !laterCard.photoStrip, JSON.stringify({ later1, laterCard }));

// An answer the app cannot use, twice: the photos are spread over the parts in their order.
partsReply = 'Part 1 suits them all.';
const unusable = spreadTopic('Buildings, unplaced', [
    ['Bell tower of Xi\'an', 'The tiers of roofs on the brick base.'],
    ['Hall of Prayer for Good Harvests', 'The round triple roof.'],
    ['Garden gate in Beijing', 'The frame of the view behind it.'],
]);
const asked4 = await writeParts(unusable, ['lesson 1']);
const unusable1 = shownByPart(unusable);
ok('an answer that places no photo, asked twice, spreads them over the parts in order: part 1 does not take them all',
    asked4.length === 2 && same(unusable1, { 1: ['Bell tower of Xi\'an'] }) && planMetaOf(unusable).photoParts?.spread === true,
    JSON.stringify({ asked: asked4.length, unusable1, meta: planMetaOf(unusable).photoParts }));
// A later answer that places its photo by part: the plan no longer says spread.
partsReply = null;
addSpreadPhoto(unusable, 3, ['Moon gate of the Yu Garden', 'The round opening framing the rockery behind it.']);
await writeParts(unusable, ['lesson 2']);
const unusableMeta = planMetaOf(unusable).photoParts || {};
ok('...and a later call that places its photo by part leaves the plan no longer marked spread', unusableMeta.spread !== true
    && Object.keys(unusableMeta.map || {}).length === 4 && /stub-model/.test(unusableMeta.model || ''), JSON.stringify(unusableMeta));

// The first call fails with an error no retry fixes: the second is asked, and its answer places them.
let partsCalls = 0;
partsReply = () => (++partsCalls === 1 ? FAIL_CALL : null);
const failedOnce = spreadTopic('Buildings, asked again', [
    ['Bell tower of Nanjing', 'The tiers of roofs on the brick base.'],
    ['Hall of Mental Cultivation', 'The low roof over the side hall.'],
    ['Gate of the Lingering Garden', 'The frame of the view behind it.'],
]);
const asked5 = await writeParts(failedOnce, ['lesson 1']);
const failedMeta = planMetaOf(failedOnce).photoParts || {};
ok('a call that fails is asked once more, and that answer places the photos by part, not spread', asked5.length === 2
    && same(shownByPart(failedOnce), { 1: ['Hall of Mental Cultivation'] }) && failedMeta.spread !== true && /stub-model/.test(failedMeta.model || ''),
    JSON.stringify({ asked: asked5.length, shown: shownByPart(failedOnce), failedMeta }));
partsReply = null;

// A part written before plans gave photos parts keeps the photo it shows, and is not offered the rest.
const pinnedTopic = spreadTopic('Buildings, part 1 written before', [
    ['Hall of Central Harmony', 'The square hall with its pyramid roof.'],
    ['Small Wild Goose Pagoda', 'The tiers of eaves narrowing to the top.'],
    ['Gate of the Master of Nets Garden', 'The frame of the courtyard behind it.'],
]);
await writeParts(pinnedTopic, ['lesson 1']);
const noMap = planMetaOf(pinnedTopic);
delete noMap.photoParts;
db.prepare(`UPDATE feed_items SET meta = ? WHERE node_id = ? AND kind = 'plan'`).run(JSON.stringify(noMap), pinnedTopic);
const asked6 = await writeParts(pinnedTopic, ['lesson 2']);
const hallUuid = photoRows(pinnedTopic).find(r => /Central Harmony/.test(r.subject))?.uuid;
const pinnedMap = planMetaOf(pinnedTopic).photoParts?.map || {};
ok('a part written before the plan placed photos keeps its own, and the next call asks only about the others',
    asked6.length === 1 && listedPhotos(asked6[0].user).length === 2 && pinnedMap[hallUuid] === 1
    && same(shownByPart(pinnedTopic), { 1: ['Hall of Central Harmony'], 2: ['Small Wild Goose Pagoda'] }),
    JSON.stringify({ asked: asked6.map(c => listedPhotos(c.user)), pinnedMap, hallUuid, shown: shownByPart(pinnedTopic) }));

// A new photo while parts 2 and 3 are asked for again: it may go to part 3,
// written already, since part 3 is written anew too.
addSpreadPhoto(sights, 4, ['Moon gate of the Humble Administrator\'s Garden', 'The round opening framing the pond behind it.']);
for (const seq of [3, 5]) {
    const r = db.prepare(`SELECT id, meta FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND seq = ?`).get(sights, seq);
    if (r) db.prepare('UPDATE feed_items SET meta = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(r.meta || '{}'), newVersionAsked: new Date().toISOString() }), r.id);
}
const asked7 = await writeParts(sights, ['lesson 2']);
const newGate = photoRows(sights).find(r => /Humble Administrator/.test(r.subject))?.uuid;
await writeParts(sights, ['lesson 3']);
const again3 = shownByPart(sights)[3] || [];
ok('a part asked for again can be given a new photo: the plan gives it to the part that teaches it, and that part shows it',
    asked7.length === 1 && planMetaOf(sights).photoParts?.map?.[newGate] === 3 && again3.includes('Moon gate of the Humble Administrator\'s Garden'),
    JSON.stringify({ asked: asked7.length, map: planMetaOf(sights).photoParts?.map?.[newGate], again3 }));

// Part 1 of "Towers and gates" written: a photo found now that no part has yet
// waits for a part still to be written, not in part 1's card.
addSpreadPhoto(later, 2, ['Moon gate of the Yu Garden in Shanghai', 'The round opening framing the rockery behind it.']);
const laterContent = db.prepare(`SELECT content FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND seq = 1`).get(later)?.content || '';
const laterCard2 = photos?.lessonPhotoFields(later, laterContent, { partIndex: 1, partCount: 3 }) || {};
ok('a photo found before any part still to write has it does not show in a written part\'s card meanwhile',
    !laterCard2.photoStrip, JSON.stringify(laterCard2));
// The topic finished (or skipped) with parts 2 and 3 never written: every photo shows on the one written.
const laterWas = db.prepare('SELECT status FROM nodes WHERE id = ?').get(later).status;
const stripWhen = (status) => {
    db.prepare('UPDATE nodes SET status = ? WHERE id = ?').run(status, later);
    return (photos?.lessonPhotoFields(later, laterContent, { partIndex: 1, partCount: 3 })?.photoStrip || []).length;
};
const stripDone = stripWhen('completed');
const stripSkipped = stripWhen('skipped');
db.prepare('UPDATE nodes SET status = ? WHERE id = ?').run(laterWas, later);
ok('a topic finished or skipped before its later parts shows their photos on the part it has', stripDone === 3 && stripSkipped === 3,
    JSON.stringify({ stripDone, stripSkipped }));
// One part left to write: its photos need no call.
await writeParts(later, ['lesson 2']);
addSpreadPhoto(later, 3, ['Hall of Preserving Harmony', 'The roof over the hall behind the throne hall.']);
const asked8 = await writeParts(later, ['lesson 3']);
const later3 = shownByPart(later)[3] || [];
ok('with one part left to write, a new photo goes to it with no call', asked8.length === 0 && later3.includes('Hall of Preserving Harmony'),
    JSON.stringify({ asked: asked8.length, later3 }));

// Before the plan has given any photo a part (none was found while part 1 was
// written), a photo found now still waits for the parts to come.
const mapless = spreadTopic('Gates and towers, no map yet', [
    ['Pagoda of the Temple of Six Banyan Trees', 'The tiers of eaves, one per storey.'],
]);
await writeParts(mapless, ['lesson 1']);
const maplessMeta = planMetaOf(mapless);
delete maplessMeta.photoParts;
db.prepare(`UPDATE feed_items SET meta = ? WHERE node_id = ? AND kind = 'plan'`).run(JSON.stringify(maplessMeta), mapless);
addSpreadPhoto(mapless, 1, ['Moon gate of the Garden of Harmony', 'The round opening framing the pond behind it.']);
const maplessContent = db.prepare(`SELECT content FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND seq = 1`).get(mapless)?.content || '';
const maplessCard = photos?.lessonPhotoFields(mapless, maplessContent, { partIndex: 1, partCount: 3 }) || {};
ok('with no photo given a part yet, a photo found while parts are still to write waits for them, not in part 1\'s card',
    !maplessCard.photoStrip, JSON.stringify(maplessCard));

// Parts written before plans gave photos parts, both asked for again: the
// part being written keeps the photo it shows, so another part's call cannot take it.
const rewriteBoth = spreadTopic('Buildings, both parts asked again', [
    ['Hall of Supreme Harmony in the Forbidden City', 'The double-eaved roof over the marble terrace.'],
    ['Iron Pagoda of Kaifeng', 'The tiers of eaves narrowing to the top.'],
]);
await writeParts(rewriteBoth, ['lesson 1', 'lesson 2']);
const rbMeta = planMetaOf(rewriteBoth);
delete rbMeta.photoParts;
db.prepare(`UPDATE feed_items SET meta = ? WHERE node_id = ? AND kind = 'plan'`).run(JSON.stringify(rbMeta), rewriteBoth);
const rbHall = photoRows(rewriteBoth).find(r => /Supreme Harmony/.test(r.subject))?.uuid;
const rbTodo = photos?.photoPartsTodo(rewriteBoth, photoRows(rewriteBoth), 1, 3) || {};
ok('the part being written again keeps the photo it shows: pinned to it, not left for a call to place elsewhere',
    !!rbHall && rbTodo.pinned?.[rbHall] === 1 && !(rbTodo.todo || []).some(p => p.uuid === rbHall) && !rbTodo.shownIn?.[1],
    JSON.stringify({ rbHall, pinned: rbTodo.pinned, todo: (rbTodo.todo || []).map(p => p.subject), shownIn: rbTodo.shownIn }));

// Part 2 of three reported wrong. While its rewrite is asked for, it is still
// to be written: a new photo may go to it, and waits for it meanwhile. A part
// reported with no rewrite asked is not: its photo is not held for it forever.
const reportedTopic = spreadTopic('Buildings, part 2 reported', [
    ['Hall of Supreme Harmony seen from the square', 'The double-eaved roof over the marble terrace.'],
    ['Big Wild Goose Pagoda', 'The tiers of eaves narrowing to the top.'],
    ['Moon gate of the Lion Grove Garden', 'The round opening framing the rockery behind it.'],
]);
await writeParts(reportedTopic, ['lesson 1', 'lesson 2', 'lesson 3']);
const rep2 = db.prepare(`SELECT id, result FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND seq = 3`).get(reportedTopic);
db.prepare('UPDATE feed_items SET result = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(rep2?.result || '{}'), reported: 1 }), rep2?.id);
const repReport = Number(db.prepare(`INSERT INTO item_reports (kind, item_key, node_id, reason, item, undo, rewrite, created_at)
    VALUES ('lesson', ?, ?, 'wrong', '{}', ?, ?, ?)`).run(`lesson:${rep2?.id}`, reportedTopic, JSON.stringify({ feedRow: { id: rep2?.id, seq: 3 } }),
    JSON.stringify({ state: 'requested' }), new Date().toISOString()).lastInsertRowid);
addSpreadPhoto(reportedTopic, 3, ['Pagoda of the Temple of Heaven', 'The tiers of roofs on the round base.']);
const repNew = photoRows(reportedTopic).find(r => /Temple of Heaven/.test(r.subject))?.uuid;
const repTodo = photos?.photoPartsTodo(reportedTopic, photoRows(reportedTopic), 3, 3) || {};
ok('a reported part whose rewrite is asked for is open to a new photo', same(repTodo.open, [2, 3]), JSON.stringify(repTodo.open));
const repPlan = planMetaOf(reportedTopic);
repPlan.photoParts = { ...(repPlan.photoParts || {}), map: { ...(repPlan.photoParts?.map || {}), [repNew]: 2 } };
db.prepare(`UPDATE feed_items SET meta = ? WHERE node_id = ? AND kind = 'plan'`).run(JSON.stringify(repPlan), reportedTopic);
const repLast = db.prepare(`SELECT content FROM feed_items WHERE node_id = ? AND kind = 'lesson' AND seq = 5`).get(reportedTopic)?.content || '';
const repStrip = (photos?.lessonPhotoFields(reportedTopic, repLast, { partIndex: 3, partCount: 3 })?.photoStrip || []).map(p => p.uuid);
ok('...and the photo the plan gives it waits for the new version, not in the strip meanwhile', !!repNew && !repStrip.includes(repNew), JSON.stringify(repStrip));
db.prepare('UPDATE item_reports SET rewrite = NULL WHERE id = ?').run(repReport);
const repTodoNo = photos?.photoPartsTodo(reportedTopic, photoRows(reportedTopic), 3, 3) || {};
const repStripNo = (photos?.lessonPhotoFields(reportedTopic, repLast, { partIndex: 3, partCount: 3 })?.photoStrip || []).map(p => p.uuid);
ok('a part reported with no rewrite asked for gets no new photo, and its photo shows in the strip', same(repTodoNo.open, [3]) && repStripNo.includes(repNew),
    JSON.stringify({ open: repTodoNo.open, repStripNo }));
partsReply = null;
lessonReply = null;
backOffLessonsForTest(0);

// ---- 27. marks on photos ---------------------------------------------------------
section('27. marks on photos: placed by a model that sees, shown only where a second look agrees');
const MARKS_Q = { 'Great tit': 'Marked great tit', 'Blue tit': 'Marked blue tit', 'Coal tit': 'Marked coal tit' };
ARCHIVE[MARKS_Q['Great tit']] = [page(1, 'Marked great tit.jpg', { w: 1600, h: 1000 })];
ARCHIVE[MARKS_Q['Blue tit']] = [page(1, 'Marked blue tit.jpg', { w: 1000, h: 1000 })];
ARCHIVE[MARKS_Q['Coal tit']] = [page(1, 'Marked coal tit.jpg', { w: 1500, h: 1000 })];
const subjectOf = (user) => /^SUBJECT: (.+)$/m.exec(user)?.[1]?.trim() ?? '';
const birdPlan = (names) => ({ topics: [{ topic: 1, examples: names.map(n => ({ name: n, search: MARKS_Q[n] ?? `Marked ${n}`, shows: `The head and breast of the ${n.toLowerCase()}.`, answer: n })) }] });
const pickFirst = (n) => JSON.stringify({ picks: Array.from({ length: n }, (_, i) => ({ example: i + 1, candidates: [1] })) });
// The photo cards there are when the first photo is marked.
let cardsWhileMarking = null;
// ...and what the topic's page reads then.
let viewWhileMarking = null;
const photoCardCount = (nodeId) => db.prepare('SELECT COUNT(*) AS n FROM flashcards WHERE node_id = ? AND photo_uuid IS NOT NULL').get(nodeId).n;
markReply = (user) => {
    const s = subjectOf(user);
    if (cardsWhileMarking == null && birdTopic) {
        cardsWhileMarking = photoCardCount(birdTopic.id);
        viewWhileMarking = photos?.topicPhotos?.(birdTopic.id) ?? null;
    }
    if (s === 'Great tit') {
        return JSON.stringify({ marks: [
            { kind: 'box', left: 100, top: 120, right: 320, bottom: 400, label: 'Black cap' },
            { kind: 'arrow', x: 640, y: 520, label: 'Yellow  breast' },
            { kind: 'circle', left: 700, top: 100, right: 820, bottom: 260, label: 'White cheek' },
            { kind: 'star', left: 10, top: 10, right: 500, bottom: 500, label: 'A star' },
            { kind: 'box', left: 600, top: 600, right: 500, bottom: 700, label: 'Backwards' },
            { kind: 'box', left: 0, top: 0, right: 1000, bottom: 1000, label: 'The whole photo' },
            { kind: 'box', left: 200, top: 200, right: 300, bottom: 300, label: 'https://evil.example/x.jpg' },
            { kind: 'box', left: 500, top: 700, right: 600, bottom: 800, label: 'Wing bar' },
        ] });
    }
    // Fractions instead of thousandths: read as fractions.
    if (s === 'Blue tit') return JSON.stringify({ marks: [{ kind: 'box', left: 0.2, top: 0.25, right: 0.4, bottom: 0.5, label: 'Blue cap' }] });
    if (s === 'Coal tit') return '```json\n{"marks": [{"kind": "box", "left": 300, "top": 300, "right": 500, "bottom": 600, "label": "White nape", "words": "head and breast", "needed": true}, {"kind": "circle", "left": 620, "top": 200, "right": 760, "bottom": 380, "label": "Black cap", "words": "head and breast", "needed": true}], "subject": {"left": 50, "top": 50, "right": 950, "bottom": 950}}\n```';
    return '{"marks": []}';
};
checkReply = (user) => {
    const s = subjectOf(user);
    if (s === 'Great tit') return JSON.stringify({ marks: [{ mark: 1, ok: true }, { mark: 2, ok: true }, { mark: 3, ok: false }] });
    if (s === 'Blue tit') return JSON.stringify({ marks: [{ mark: 1, ok: true }] });
    // A no on the second mark and nothing on the first: neither is shown.
    return JSON.stringify({ marks: [{ mark: 2, ok: false }] });
};
setSetting.run('creation_find_photos', 'false');
const birds = await create('Garden birds by sight');
const [birdTopic] = topicsOf(birds.id);
planReply = birdPlan(['Great tit', 'Blue tit', 'Coal tit']);
choiceReply = pickFirst(3);
calls = [];
if (birds.id) { await findCourse(birds.id); await settle(); }
const birdRows = birdTopic ? photoRows(birdTopic.id) : [];
const rowOf = (subject) => birdRows.find(r => r.subject === subject) || {};
const marksOf = (r) => { try { return JSON.parse(r?.marks ?? 'null'); } catch { return 'unreadable'; } };
const placeCalls = calls.filter(c => c.kind === 'photo_marks');
const checkCalls = calls.filter(c => c.kind === 'photo_mark_check');
ok('the three photos are found', birdRows.length === 3 && birdRows.every(r => r.status === 'found'), JSON.stringify(birdRows.map(r => [r.subject, r.status])));
ok('a model that sees is asked to mark each photo, once, with the photo', placeCalls.length === 3 && placeCalls.every(c => c.image)
    && same(placeCalls.map(c => subjectOf(c.user)).sort(), ['Blue tit', 'Coal tit', 'Great tit']), JSON.stringify(placeCalls.map(c => [subjectOf(c.user), c.image])));
ok('...and the labels are asked for in the course\'s language', placeCalls.every(c => c.user.includes('Language of this course: English')), placeCalls[0]?.user.slice(-400));
const great = marksOf(rowOf('Great tit'));
const ARROW_TIP = [0.64, 0.52];
const arrow = Array.isArray(great) ? great.find(m => m.kind === 'arrow') : null;
ok('marks are kept in fractions of the photo, from the thousandths the model writes', Array.isArray(great)
    && same(great.find(m => m.kind === 'box'), { kind: 'box', at: [0.1, 0.12, 0.32, 0.4], label: 'Black cap' }), JSON.stringify(great));
ok('...an arrow keeps the point the model gave as its tip, and its tail inside the photo', !!arrow && arrow.label === 'Yellow breast'
    && arrow.at[2] === ARROW_TIP[0] && arrow.at[3] === ARROW_TIP[1]
    && arrow.at.every(n => n >= 0 && n <= 1) && Math.hypot(arrow.at[0] - arrow.at[2], arrow.at[1] - arrow.at[3]) > 0.05, JSON.stringify(arrow));
ok('...a shape the app does not draw, a box drawn backwards, one over the whole photo and a label that is an address are dropped, and at most three are offered',
    checkCalls.some(c => subjectOf(c.user) === 'Great tit') && (() => {
        const u = checkCalls.find(c => subjectOf(c.user) === 'Great tit').user;
        return /Black cap/.test(u) && /Yellow breast/.test(u) && /White cheek/.test(u)
            && !/A star|Backwards|The whole photo|evil\.example|Wing bar/.test(u);
    })(), checkCalls.find(c => subjectOf(c.user) === 'Great tit')?.user);
ok('a model\'s fractions are read as fractions', same(marksOf(rowOf('Blue tit')), [{ kind: 'box', at: [0.2, 0.25, 0.4, 0.5], label: 'Blue cap' }]), rowOf('Blue tit').marks);
const storedFiles = new Set(birdRows.map(r => r.hash));
const pictureHash = (b64) => (b64 ? createHash('sha256').update(Buffer.from(b64, 'base64')).digest('hex') : null);
ok('the second look is shown the photo WITH the marks drawn on it, not the photo as kept', checkCalls.length === 3 && checkCalls.every(c => c.image && c.picture)
    && checkCalls.every(c => !storedFiles.has(pictureHash(c.picture))), JSON.stringify(checkCalls.map(c => [subjectOf(c.user), !!c.picture])));
ok('...and is told what each numbered mark should point at', checkCalls.every(c => /^1\. .+$/m.test(c.user)), checkCalls[0]?.user);
ok('a mark the second look rejects is not kept', Array.isArray(great) && great.length === 2 && !great.some(m => m.label === 'White cheek'), JSON.stringify(great));
ok('...nor one it gave no verdict on', same(marksOf(rowOf('Coal tit')), []), rowOf('Coal tit').marks);
const markedBy = (() => { try { return JSON.parse(rowOf('Great tit').marked_by || 'null'); } catch { return null; } })();
ok('the marks name the model that placed them and the one that checked them', markedBy?.placed?.model === 'stub-model'
    && markedBy?.checked?.model === 'stub-model', rowOf('Great tit').marked_by);
const birdView = birdTopic ? await (await fetch(`${base}/api/nodes/${birdTopic.id}/photos`)).json().catch(() => null) : null;
const viewOf = (subject) => birdView?.photos?.find(p => p.subject === subject);
ok('the topic\'s photos carry their marks to the screen, the rejected ones left out', same(viewOf('Great tit')?.marks?.map(m => m.label), ['Black cap', 'Yellow breast'])
    && same(viewOf('Coal tit')?.marks, []), JSON.stringify(birdView?.photos?.map(p => [p.subject, p.marks])));
const birdLog = db.prepare(`SELECT detail FROM activity_log WHERE event LIKE 'photos.%' ORDER BY id DESC LIMIT 1`).get()?.detail || '';
ok('the photos found are cards before the first one is marked: no lesson waits on the marks',
    cardsWhileMarking > 0 && birdTopic && cardsWhileMarking === photoCardCount(birdTopic.id), JSON.stringify({ cardsWhileMarking, after: birdTopic && photoCardCount(birdTopic.id) }));
const viewAfter = birdTopic ? photos?.topicPhotos?.(birdTopic.id) : null;
ok('while the run marks a topic\'s photos its page is told so, and checks back until the marks are in; after, it is not',
    viewWhileMarking?.marking === true && viewWhileMarking.photos?.length === 3 && viewAfter?.marking === false,
    JSON.stringify({ during: viewWhileMarking && { marking: viewWhileMarking.marking, photos: viewWhileMarking.photos?.length }, after: viewAfter?.marking }));
ok('the run\'s log line counts the marks kept and refused, in numbers only', /\b3 marks kept\b/.test(birdLog) && /\b3 marks refused\b/.test(birdLog), birdLog);

// The copy the second look sees has each mark in its own colour at its place
// (the first mark orange, the second blue), and the arrow's head at its tip.
const greatCheck = checkCalls.find(c => subjectOf(c.user) === 'Great tit');
const drawn = greatCheck?.picture ? await loadImage(Buffer.from(greatCheck.picture, 'base64')).catch(() => null) : null;
const colourAt = (() => {
    if (!drawn) return () => [0, 0, 0];
    const c = createCanvas(drawn.width, drawn.height);
    const g = c.getContext('2d');
    g.drawImage(drawn, 0, 0);
    const d = g.getImageData(0, 0, drawn.width, drawn.height).data;
    // The mean of a 3 x 3 patch, against the JPEG's blur.
    return (x, y) => {
        const sum = [0, 0, 0];
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const i = ((Math.round(y) + dy) * drawn.width + Math.round(x) + dx) * 4;
            for (let k = 0; k < 3; k++) sum[k] += d[i + k];
        }
        return sum.map(v => v / 9);
    };
})();
const W = drawn?.width ?? 0, H = drawn?.height ?? 0;
const boxEdge = colourAt(0.1 * W, 0.29 * H);
ok('the drawn copy has the first mark in orange on its left edge, at the photo\'s scale', !!drawn && boxEdge[0] > 200 && boxEdge[1] > 50 && boxEdge[1] < 170 && boxEdge[2] < 90,
    JSON.stringify({ size: [W, H], boxEdge }));

// An answer that cannot be read is a failed call, never "nothing to mark":
// the photo stays unmarked, and the next run marks it, with any other photo
// of the course still unmarked, without searching for photos again.
ARCHIVE['Marked Marsh tit'] = [page(1, 'Marked marsh tit.jpg', { w: 1200, h: 1000 })];
ARCHIVE['Marked Willow tit'] = [page(1, 'Marked willow tit.jpg', { w: 1200, h: 1000 })];
ARCHIVE['Marked Crested tit'] = [page(1, 'Marked crested tit.jpg', { w: 1200, h: 1000 })];
ARCHIVE['Marked Long-tailed tit'] = [page(1, 'Marked long-tailed tit.jpg', { w: 1200, h: 1000 })];
const BOX = (label) => ({ kind: 'box', left: 200, top: 200, right: 440, bottom: 440, label, needed: true });
const BIB = (label) => JSON.stringify({ marks: [BOX(label)] });
const birdMark = markReply, birdCheck = checkReply;
let unreadable = true;
let crestLabel = 'Crest';
markReply = (user) => {
    const s = subjectOf(user);
    if (s === 'Marsh tit') return unreadable ? 'A small brown bird on a branch.' : BIB('Black bib');
    if (s === 'Willow tit') return BIB('Pale wing panel');
    // The list on its own, without the object around it: first a box named
    // after the whole bird (small enough to pass the size rule), then the
    // part. Only the part is a mark, so the check's "1" is it.
    if (s === 'Crested tit') return `Here: ${JSON.stringify([{ kind: 'box', left: 600, top: 600, right: 800, bottom: 800, label: 'Crested  Tit', needed: true, words: 'head and breast' }, { ...BOX(crestLabel), words: 'head and breast' }])}`;
    if (s === 'Long-tailed tit') return BIB('Long tail');
    return birdMark(user);
};
checkReply = (user) => {
    const s = subjectOf(user);
    if (s === 'Willow tit' && unreadable) return 'Looks right to me.';
    // The marks echoed back without their numbers: no verdict on any of them.
    if (s === 'Long-tailed tit' && unreadable) return JSON.stringify({ marks: [{ kind: 'box', label: 'Long tail' }] });
    if (['Marsh tit', 'Willow tit', 'Crested tit', 'Long-tailed tit'].includes(s)) return JSON.stringify({ marks: [{ mark: 1, ok: true }] });
    return birdCheck(user);
};
const tits = await create('Garden birds, answers not read');
const [titTopic] = topicsOf(tits.id);
planReply = birdPlan(['Marsh tit', 'Willow tit', 'Crested tit', 'Long-tailed tit']);
choiceReply = pickFirst(4);
calls = [];
if (tits.id) { await findCourse(tits.id); await settle(); }
const titOf = (s) => (titTopic ? photoRows(titTopic.id) : []).find(r => r.subject === s) || {};
const titState = () => JSON.stringify((titTopic ? photoRows(titTopic.id) : []).map(r => [r.subject, r.status, r.marks]));
ok('a placing answer that cannot be read leaves the photo unmarked, not marked with nothing', titOf('Marsh tit').status === 'found'
    && titOf('Marsh tit').marks == null && calls.some(c => c.kind === 'photo_marks' && subjectOf(c.user) === 'Marsh tit'), titState());
ok('...and so does a check answer that cannot be read', titOf('Willow tit').status === 'found' && titOf('Willow tit').marks == null
    && calls.some(c => c.kind === 'photo_mark_check' && subjectOf(c.user) === 'Willow tit'), titState());
ok('...or one that echoes the marks back without their numbers', titOf('Long-tailed tit').status === 'found' && titOf('Long-tailed tit').marks == null
    && calls.some(c => c.kind === 'photo_mark_check' && subjectOf(c.user) === 'Long-tailed tit'), titState());
ok('...while a photo whose answers read is marked, never with a mark named after the whole subject',
    same(marksOf(titOf('Crested tit'))?.map?.(m => m.label), ['Crest']), titState());
ok('...even when that answer is the bare list of marks', titOf('Crested tit').marks != null, titState());
unreadable = false;
planReply = { topics: [] };
calls = [];
archive.requests = [];
if (tits.id) { await findCourse(tits.id); await settle(); }
ok('pressing Find photos again marks the photos left unmarked, without searching the archive again',
    same(marksOf(titOf('Marsh tit')), [{ kind: 'box', at: [0.2, 0.2, 0.44, 0.44], label: 'Black bib' }])
    && same(marksOf(titOf('Willow tit'))?.map?.(m => m.label), ['Pale wing panel'])
    && same(marksOf(titOf('Long-tailed tit'))?.map?.(m => m.label), ['Long tail'])
    && archive.requests.length === 0 && !calls.some(c => c.kind === 'photo_choice'),
    JSON.stringify({ rows: titState(), requests: archive.requests.length, kinds: calls.map(c => c.kind) }));
ok('...and the photos marked the first time are not sent again', calls.some(c => c.kind === 'photo_marks')
    && !calls.some(c => c.kind === 'photo_marks' && subjectOf(c.user) === 'Crested tit'),
    JSON.stringify(calls.map(c => [c.kind, subjectOf(c.user)])));

// A run the archive stops marks nothing, not even a photo it kept earlier.
const resetTit = (s) => { if (titTopic && hasTable) db.prepare(`UPDATE node_photos SET status = 'none', hash = NULL WHERE node_id = ? AND subject = ?`).run(titTopic.id, s); };
// Code without marks has no such column: the checks below then fail, not crash.
const hasMarkCol = hasTable && !!db.prepare(`SELECT 1 FROM pragma_table_info('node_photos') WHERE name = 'marks'`).get();
if (titTopic && hasMarkCol) db.prepare(`UPDATE node_photos SET marks = NULL, marked_by = NULL WHERE node_id = ? AND subject = 'Willow tit'`).run(titTopic.id);
resetTit('Marsh tit');
archive.busy = 2;
calls = [];
await lookAgain(titTopic);
await settle();
ok('a run the archive stops marks nothing, even a photo of the course still unmarked',
    archive.busy < 2 && titOf('Willow tit').marks == null && !calls.some(c => c.kind === 'photo_marks' || c.kind === 'photo_mark_check'),
    JSON.stringify({ rows: titState(), kinds: calls.map(c => c.kind), busy: archive.busy }));
archive.busy = 0;

// A photo found again is marked again: its old marks were for the old file.
if (titTopic && hasMarkCol) {
    db.prepare(`UPDATE node_photos SET marks = ? WHERE node_id = ? AND subject = 'Crested tit'`)
        .run(JSON.stringify([{ kind: 'box', at: [0.1, 0.1, 0.3, 0.3], label: 'Old crest' }]), titTopic.id);
}
resetTit('Crested tit');
crestLabel = 'Crest and nape';
calls = [];
await lookAgain(titTopic);
await settle();
ok('a photo found again loses the marks it had and is marked afresh',
    titOf('Crested tit').status === 'found' && same(marksOf(titOf('Crested tit'))?.map?.(m => m.label), ['Crest and nape'])
    && same(marksOf(titOf('Willow tit'))?.map?.(m => m.label), ['Pale wing panel']),
    JSON.stringify({ rows: titState(), kinds: calls.map(c => [c.kind, subjectOf(c.user)]) }));

// A photo whose marking call keeps failing is sent three times at most while
// the app runs: it never costs a call in every run.
ARCHIVE['Marked Bearded tit'] = [page(1, 'Marked bearded tit.jpg', { w: 1200, h: 1000 })];
markReply = (user) => (subjectOf(user) === 'Bearded tit' ? 'A small brown bird in the reeds.' : birdMark(user));
const stubborn = await create('Garden birds, one that keeps failing');
planReply = birdPlan(['Bearded tit']);
choiceReply = pickFirst(1);
calls = [];
if (stubborn.id) { await findCourse(stubborn.id); await settle(); }
const stubbornLog = db.prepare(`SELECT detail FROM activity_log WHERE event LIKE 'photos.%' ORDER BY id DESC LIMIT 1`).get()?.detail || '';
planReply = { topics: [] };
for (let i = 0; i < 3 && stubborn.id; i++) { await findCourse(stubborn.id); await settle(); }
const stubbornTries = calls.filter(c => c.kind === 'photo_marks' && subjectOf(c.user) === 'Bearded tit').length;
ok('a photo whose marking call keeps failing is sent three times at most while the app runs, each failure counted in the run\'s log',
    stubbornTries === 3 && /\b1 not marked \(a call failed\)/.test(stubbornLog), JSON.stringify({ stubbornTries, stubbornLog }));

// The looks are shown a photo past SHOWN_EDGE as a copy that fits it; one too
// large to decode is marked with none from its header, and no model is sent it.
{
    const photoMarks = await import(B + 'photoMarks.js').catch(() => null);
    const vault = await import(B + 'vaultStorage.js').catch(() => null);
    const big = createCanvas(3200, 2000);
    const bg = big.getContext('2d');
    bg.fillStyle = '#6b8e5a'; bg.fillRect(0, 0, 3200, 2000);
    bg.fillStyle = '#2b2b2b'; bg.fillRect(400, 300, 900, 700);
    const bigHash = vault?.mediaStorage?.put(big.toBuffer('image/jpeg')).hash;
    markReply = () => BIB('Cap');
    checkReply = () => JSON.stringify({ marks: [{ mark: 1, ok: true }] });
    calls = [];
    const bigRow = { id: -1, hash: bigHash, subject: 'Great tit', shows: 'The cap.', width: 3200, height: 2000 };
    const bigResult = photoMarks?.markPhoto && bigHash ? await photoMarks.markPhoto(bigRow).catch(() => null) : null;
    const shown = [];
    for (const c of calls.filter(c => c.picture)) {
        const img = await loadImage(Buffer.from(c.picture, 'base64')).catch(() => null);
        shown.push([c.kind, img?.width, img?.height]);
    }
    ok('both looks are shown a photo larger than the app sends as a copy 1600 px on its long side, its marks still in fractions',
        same(shown, [['photo_marks', 1600, 1000], ['photo_mark_check', 1600, 1000]])
        && same(bigResult?.marks, [{ kind: 'box', at: [0.2, 0.2, 0.44, 0.44], label: 'Cap' }]), JSON.stringify({ shown, bigResult }));
    // Marks in a form the app does not know (another key for the box, pixels)
    // are an answer that cannot be read; marks it can read and turns down are not.
    const answerTo = async (marks) => {
        markReply = () => JSON.stringify({ marks });
        return photoMarks?.markPhoto && bigHash ? (await photoMarks.markPhoto(bigRow).catch(() => null))?.marks ?? null : 'no photo';
    };
    const otherKeys = await answerTo([{ type: 'box', bbox_2d: [100, 100, 300, 300], label: 'Beak' }]);
    const inPixels = await answerTo([{ kind: 'box', left: 1200, top: 1100, right: 1500, bottom: 1400, label: 'Beak' }]);
    const wholeBird = await answerTo([{ kind: 'box', left: 200, top: 200, right: 440, bottom: 440, label: 'Great tit' }]);
    ok('marks in a form the app cannot read leave the photo for a later run; readable ones it turns down mark it with none',
        otherKeys === null && inPixels === null && same(wholeBird, []), JSON.stringify({ otherKeys, inPixels, wholeBird }));
    // The lesson's line says "The cap.": a mark on another part goes, and an
    // answer that leaves the words out of every mark was not understood.
    const tail = (words) => ({ kind: 'arrow', x: 640, y: 520, label: 'Tail', words });
    const words = { other: await answerTo([tail('long tail')]), named: (await answerTo([tail('cap')]))?.length,
        none: await answerTo([tail(null)]), unsaid: await answerTo([{ ...tail('cap'), needed: null }]), dots: await answerTo([tail('...')]), one: (await answerTo([tail(null), { ...tail('cap'), label: 'Cap' }]))?.map?.(m => m.label) };
    ok('a mark on a part the lesson does not name is dropped; an answer that names no part in the lesson\'s words, or says of none whether it is needed, leaves the photo for a later run',
        same(words, { other: [], named: 1, none: null, unsaid: null, dots: null, one: ['Cap'] }), JSON.stringify(words));
    // A part the model calls plain to see gets no mark, and no second look is paid for.
    calls = [];
    const plain = await answerTo([{ kind: 'arrow', x: 640, y: 520, label: 'Breast', needed: false }]);
    ok('a part that is plain to see gets no mark, and no second look is made', same(plain, []) && !calls.some(c => c.kind === 'photo_mark_check'),
        JSON.stringify({ plain, kinds: calls.map(c => c.kind) }));
    // The model answers, only not about this photo: a refusal of its size or
    // picture is no sign that it is down, nor is an answer that cannot be read.
    const downWith = async (status, reply = null) => {
        markDown = status;
        markReply = () => reply;
        const r = photoMarks?.markPhoto && bigHash ? await photoMarks.markPhoto(bigRow).catch(() => null) : null;
        markDown = 0;
        return [r?.marks, r?.down];
    };
    const downs = { refused: await downWith(413), key: await downWith(401), unread: await downWith(0, 'A bird.') };
    ok('a photo the model refuses or answers in words leaves it unmarked but does not count as the model being down; a refused key does',
        same(downs, { refused: [null, false], key: [null, true], unread: [null, false] }), JSON.stringify(downs));
    // Only calls about a photo count: the app may describe a picture meanwhile.
    const photoCalls = () => calls.filter(c => c.kind.startsWith('photo_'));
    // A PNG header that claims 30000 x 30000 pixels, with nothing behind it.
    const huge = Buffer.alloc(64);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(huge, 0);
    huge.writeUInt32BE(13, 8);
    huge.write('IHDR', 12, 'latin1');
    huge.writeUInt32BE(30000, 16);
    huge.writeUInt32BE(30000, 20);
    const hugeHash = vault?.mediaStorage?.put(huge).hash;
    calls = [];
    const hugeResult = photoMarks?.markPhoto && hugeHash ? await photoMarks.markPhoto({ ...bigRow, id: -2, hash: hugeHash, width: 30000, height: 30000 }).catch(() => null) : null;
    const hugeDrawn = photoMarks?.drawMarked ? await photoMarks.drawMarked(huge, bigResult?.marks || []).then(() => 'drawn', (e) => e.message) : null;
    ok('...while one too large to decode is marked with none from its header, no model sent it, and never drawn',
        same(hugeResult?.marks, []) && !photoCalls().length && /larger than the app decodes/.test(hugeDrawn || ''), JSON.stringify({ hugeResult, calls: photoCalls().length, hugeDrawn }));
    // A PNG header that promises 800 x 600 pixels, with nothing a decoder can draw behind it.
    const hollow = Buffer.from(huge);
    hollow.writeUInt32BE(800, 16);
    hollow.writeUInt32BE(600, 20);
    const hollowHash = vault?.mediaStorage?.put(hollow).hash;
    calls = [];
    const hollowResult = photoMarks?.markPhoto && hollowHash ? await photoMarks.markPhoto({ ...bigRow, id: -3, hash: hollowHash, width: 800, height: 600 }).catch(() => null) : null;
    ok('...and one whose header promises a picture its bytes do not hold is marked with none, no model sent it',
        same(hollowResult?.marks, []) && !photoCalls().length, JSON.stringify({ hollowResult, calls: calls.map(c => c.kind) }));
}
markReply = birdMark;
checkReply = birdCheck;
planReply = null;
choiceReply = undefined;
{
    // From the server copy under test; code without marks has no such module.
    const shapes = await import(B + 'photoMarkShapes.js').catch(() => null);
    const cleanMarks = shapes?.cleanMarks ?? (() => null);
    const markLabel = shapes?.markLabel ?? (() => null);
    const gaps = cleanMarks({ marks: [
        { kind: 'arrow', x: null, y: 500, label: 'Beak' },
        { kind: 'box', left: '', top: ' ', right: 300, bottom: 300, label: 'Wing' },
        { kind: 'circle', left: false, top: 100, right: 300, bottom: 300, label: 'Tail' },
    ] });
    const numerals = cleanMarks({ marks: [{ kind: 'box', left: '100', top: ' 120 ', right: 420, bottom: 460, label: 'Cap' }] });
    ok('a coordinate left empty, null or true/false is missing, never the photo\'s edge; a numeral in a string still counts',
        same(gaps, []) && same(numerals, [{ kind: 'box', at: [0.1, 0.12, 0.42, 0.46], label: 'Cap' }]), JSON.stringify({ gaps, numerals }));
    // A breast box cut through by a head box: the larger goes, whichever came first.
    const head = { kind: 'box', left: 300, top: 100, right: 500, bottom: 300, label: 'Head' };
    const breast = { kind: 'circle', left: 250, top: 250, right: 650, bottom: 650, label: 'Breast' };
    const eye = { kind: 'circle', left: 380, top: 150, right: 420, bottom: 190, label: 'Eye' };
    const foot = { kind: 'box', left: 640, top: 640, right: 700, bottom: 700, label: 'Foot' };
    const labels = (r) => (r || []).map(m => m.label);
    const breastFirst = labels(cleanMarks({ marks: [breast, head] }));
    const headFirst = labels(cleanMarks({ marks: [head, breast, foot] }));
    const nested = labels(cleanMarks({ marks: [head, eye] }));
    ok('of two outlines that cut through each other the larger is dropped, wherever it stands in the answer',
        same(breastFirst, ['Head']) && same(headFirst, ['Head', 'Foot']), JSON.stringify({ breastFirst, headFirst }));
    ok('...while a part inside another, or one that only grazes it, keeps both outlines',
        same(nested, ['Head', 'Eye']) && same(labels(cleanMarks({ marks: [breast, foot] })), ['Breast', 'Foot']),
    JSON.stringify({ nested }));
    // An oval is its own shape, not its bounds: a box or oval poking out past
    // its line crosses it, though it sits inside the oval's bounds.
    const body = { kind: 'circle', left: 100, top: 100, right: 700, bottom: 700, label: 'Body' };
    const cases = {
        boxPokes: [{ kind: 'box', left: 150, top: 150, right: 350, bottom: 350, label: 'Wing' }, ['Wing']],
        boxInside: [{ kind: 'box', left: 300, top: 300, right: 500, bottom: 500, label: 'Wing' }, ['Body', 'Wing']],
        ovalPokes: [{ kind: 'circle', left: 50, top: 350, right: 150, bottom: 450, label: 'Eye' }, ['Eye']],
        ovalInside: [{ kind: 'circle', left: 120, top: 350, right: 220, bottom: 450, label: 'Eye' }, ['Body', 'Eye']],
    };
    const ovals = Object.fromEntries(Object.entries(cases).map(([k, [m]]) => [k, labels(cleanMarks({ marks: [body, m] }))]));
    ok('a box or an oval poking out past an oval\'s line crosses it, so the oval goes; one wholly inside it keeps both',
        Object.entries(cases).every(([k, [, want]]) => same(ovals[k], want)), JSON.stringify(ovals));
    // An oval in a box on the very same bounds touches the box's lines and
    // crosses none. On these bounds one of its outline points is computed a
    // rounding step past the box's edge.
    const frame = { kind: 'box', left: 19, top: 493, right: 148, bottom: 704, label: 'Frame' };
    const framed = labels(cleanMarks({ marks: [frame, { ...frame, kind: 'circle', label: 'Inner' }] }));
    ok('...and an oval in a box on the same bounds keeps both', same(framed, ['Frame', 'Inner']), JSON.stringify(framed));
    const [rlo, zwsp, zwnj] = [0x202e, 0x200b, 0x200c].map(c => String.fromCharCode(c));
    const flipped = markLabel(`Black${rlo} cap${zwsp}`);
    const joined = markLabel(`Kop${zwnj}je`);
    ok('a label loses a direction override or a zero-width space, and keeps a joiner a script spells with',
        flipped === 'Black cap' && joined === `Kop${zwnj}je`, JSON.stringify({ flipped, joined: joined && [...joined].map(c => c.charCodeAt(0)) }));
    const linked = ['javascript:alert(1)', 'Wing bar mailto:a@b.example', 'Cap bit.ly/abc', 'Nape, see evil.example/x.jpg', 'Bib me@evil.example', 'Ratio 3:1 stripes', 'T.rex skull']
        .map(markLabel);
    ok('a label loses a link in any form (a scheme, a host with a path, an e-mail address) and keeps a ratio or a dotted name',
        same(linked, [null, 'Wing bar', 'Cap', 'Nape, see', 'Bib', 'Ratio 3:1 stripes', 'T.rex skull']), JSON.stringify(linked));
    // Read back, a label is cleaned again: it must come out as it was stored.
    const hidden = [`Cap www${zwsp}.evil.example`, 'Cap x_www.evil.example', `Bib me@evil${zwsp}.example`].map(markLabel);
    ok('...a link hidden behind a zero-width space or an underscore goes the first time, so a stored label reads back unchanged',
        same(hidden, hidden.map(l => (l === null ? null : markLabel(l)))) && hidden.every(l => !/evil/.test(l ?? '')), JSON.stringify(hidden));
    const split = ['www\u200c.evil.example', 'Cap w\u200dww.evil.example'].map(markLabel);
    ok('...and one split by a joiner goes too, while a word spelled with a joiner keeps it',
        split.every(l => !/evil/.test(l ?? '')) && markLabel('\u0645\u06cc\u200c\u0634\u0648\u062f') === '\u0645\u06cc\u200c\u0634\u0648\u062f', JSON.stringify(split));
    const petal = '\u06af\u0644\u200c\u0628\u0631\u06af';
    const nextToLink = [`${petal} www.example.org`, `www.exam\u200cple.org ${petal}`, `${petal}\u060cwww.example.org`].map(markLabel);
    ok('...and a word beside a link, or run together with one, keeps its joiner when the link goes', same(nextToLink, [petal, petal, `${petal}\u060c`]), JSON.stringify(nextToLink));
    const sun = labels(cleanMarks({ marks: [{ kind: 'box', left: 100, top: 100, right: 200, bottom: 200, label: 'Great tit \u2600\ufe0f' }] }, { subject: 'Great tit' }));
    ok('the subject\'s own name with an emoji after it is still the subject\'s name', same(sun, []), JSON.stringify(sun));
    // Marks only where the learner needs one.
    const { neededMarks } = shapes;
    const need = (subject, marks) => {
        if (!neededMarks) return 'no rule';
        const { marks: kept, ...held } = neededMarks({ subject, marks });
        return cleanMarks({ marks: kept }, { ...held, width: 1000, height: 1000 });
    };
    const part = (label, left, top, side, more) => ({ kind: 'box', left, top, right: left + side, bottom: top + side, label, needed: true, ...more });
    const whole = { left: 100, top: 100, right: 900, bottom: 900 }, tiny = { left: 440, top: 400, right: 560, bottom: 640 };
    const near = need(whole, [part('Head', 200, 200, 300), part('Eye ring', 300, 300, 60), part('Leg', 400, 700, 100, { needed: undefined })]);
    ok('on a subject that fills the photo a large part gets no mark, nor one not said to be needed; a small one keeps its box',
        same(near, [{ kind: 'box', at: [0.3, 0.3, 0.36, 0.36], label: 'Eye ring' }]), JSON.stringify(near));
    // Only the parts the lesson's line names, whatever the label calls them.
    const line = 'Look for the massive roof with intricate dougong bracket-sets, and \u5c4b\u6839\u306e\u98fe\u308a.';
    const said = (words, shows = line) => neededMarks?.({ subject: whole, marks: [part('Soporte', 300, 300, 60, { words })] }, { shows }).marks.length;
    const named = ['dougong bracket-sets', 'Bracket sets', 'the roof', '\u98fe\u308a', 'green window panel', 'roof gate', '', '...', undefined, 7].map(w => said(w));
    ok('a part the lesson\'s line does not name gets no mark; one it names keeps it, in any language',
        same(named, [1, 1, 1, 1, 0, 0, 0, 0, 0, 0]) && said(undefined, '') === 1, JSON.stringify(named));
    const jaLine = '\u53cd\u308a\u8fd4\u3063\u305f\u5c4b\u6839\u3068\u8ed2\u4e0b\u306e\u7d44\u7269\u3001\u77f3\u306e\u57fa\u58c7\u3001\u6731\u8272\u306e\u67f1\u306b\u6ce8\u76ee\u3057\u307e\u3057\u3087\u3046\u3002';
    const wholeWords = [said('ear', 'The crest appears dark.'), said('ear', 'The dark ear.'), said('mass'), said(line), said('\u7d44\u7269', jaLine), said(jaLine, jaLine),
        said('\uc9c0\ubd95', '\uc9c0\ubd95\uc758 \uace1\uc120\uc744 \ubcf4\uc138\uc694.')];
    ok('...a word is matched whole where the script sets spaces, and the whole line names no one part',
        same(wholeWords, [0, 1, 0, 0, 1, 0, 1]), JSON.stringify(wholeWords));
    const short = ['Black cap, white cheeks.', '\u5c4b\u6839\u3001\u67f1\u3001\u57fa\u58c7\u3002',
        'The distinctive yellow wing bar.', '\u6731\u8272\u306b\u5857\u3089\u308c\u305f\u5927\u304d\u306a\u9ce5\u5c45\u3002', 'The pale throat,'].map(l => said(l, l));
    ok('...nor does a short line that lists several parts, copied whole; a line that is one part\'s name does', same(short, [0, 0, 1, 1, 1]), JSON.stringify(short));
    const scripts = [
        ['USB', '\u6ce8\u610fUSB\u63a5\u53e3\u548c\u91d1\u5c5e\u5916\u58f3\u3002'], ['30', '\u5074\u9762\u306e30\u306e\u6570\u5b57\u306b\u6ce8\u76ee\u3057\u307e\u3057\u3087\u3046\u3002'], ['USB', 'USB\ub97c \ubcf4\uc138\uc694.'],
        ['dougong (\u6597\u62f1) bracket sets', 'The dougong (\u6597\u62f1) bracket sets under the eaves.'],
        ['\u0e41\u0e16\u0e1a\u0e2a\u0e35\u0e40\u0e2b\u0e25\u0e37\u0e2d\u0e07\u0e17\u0e35\u0e48\u0e14\u0e49\u0e32\u0e19\u0e02\u0e49\u0e32\u0e07\u0e25\u0e33\u0e15\u0e31\u0e27', '\u0e14\u0e39\u0e41\u0e16\u0e1a\u0e2a\u0e35\u0e40\u0e2b\u0e25\u0e37\u0e2d\u0e07\u0e17\u0e35\u0e48\u0e14\u0e49\u0e32\u0e19\u0e02\u0e49\u0e32\u0e07\u0e25\u0e33\u0e15\u0e31\u0e27\u0e41\u0e25\u0e30\u0e2b\u0e31\u0e27\u0e2a\u0e35\u0e14\u0e33'],
        ['SB', '\u6ce8\u610fUSB\u63a5\u53e3\u3002'],
    ].map(([w, l]) => said(w, l));
    ok('...a Latin word or a number among unspaced letters is found whole, and a name of mixed scripts or in Thai is not too long', same(scripts, [1, 1, 1, 1, 1, 0]), JSON.stringify(scripts));
    const far = need(tiny, [part('Spots', 450, 480, 100), part('Throat', 460, 410, 50)]);
    const [tailX, tailY, tipX, tipY] = far?.[0]?.at ?? [];
    ok('on a small subject nothing is drawn over it: one arrow, from outside it, to the part\'s middle',
        far.length === 1 && far[0].kind === 'arrow' && tipX === 0.5 && tipY === 0.53
        && (tailX < 0.44 || tailX > 0.56 || tailY < 0.4 || tailY > 0.64), JSON.stringify(far));
    // A long subject, one in the middle and one in a corner: the arrow never lies along them.
    const outside = ([x, y], s) => x < s.left / 1000 || x > s.right / 1000 || y < s.top / 1000 || y > s.bottom / 1000;
    const subjects = [
        [{ left: 100, top: 400, right: 900, bottom: 600 }, part('Fin', 330, 480, 40)],
        [{ left: 300, top: 300, right: 700, bottom: 700 }, part('Navel', 480, 480, 40)],
        [{ left: 0, top: 0, right: 450, bottom: 450 }, part('Tip', 20, 20, 50)],
    ];
    const tails = subjects.map(([s, m]) => { const a = need(s, [m])?.[0]; return [a?.kind, a?.at, !!a && outside(a.at, s)]; });
    ok('...also when the subject is long, central or in a corner: the arrow starts outside it', tails.every(t => t[0] === 'arrow' && t[2]), JSON.stringify(tails));
    const mixed = need({ left: 0.1, top: 0.1, right: 0.9, bottom: 0.9 }, [part('Eye ring', 300, 300, 60)]);
    ok('a subject given in fractions beside marks in thousandths is read by its own numbers', mixed?.[0]?.kind === 'box', JSON.stringify(mixed));
    const dot = need(whole, [part('Eye', 300, 300, 12, { needed: 'true' })]);
    ok('a part too small for an outline gets an arrow', dot?.[0]?.kind === 'arrow', JSON.stringify(dot));
    ok('an answer that says no part needs a mark is read, not asked again', shapes.readableMarks?.([{ label: 'Head', needed: false }]) === true);
    const lost = need(undefined, [part('Spots', 450, 480, 100)]);
    ok('...and so when the answer does not say where the subject is', lost?.[0]?.kind === 'arrow', JSON.stringify(lost));
    // Two words that differ only in their vowel signs: nose and tip.
    const vowels = labels(cleanMarks({ marks: [
        { kind: 'box', left: 100, top: 100, right: 200, bottom: 200, label: '\u0928\u093e\u0915' },
        { kind: 'box', left: 400, top: 400, right: 500, bottom: 500, label: '\u0928\u094b\u0915' },
    ] }));
    ok('two part names that differ only in a vowel sign are two parts', vowels.length === 2, JSON.stringify(vowels));
    const [nel, pu1] = [0x85, 0x91].map(c => String.fromCharCode(c));
    const c1 = markLabel(`Black${nel}cap${pu1}`);
    ok('...and a control character from the second range too', c1 === 'Black cap', JSON.stringify(c1 && [...c1].map(c => c.charCodeAt(0))));
    // A course file may carry any label: a long run of brackets once took a
    // pattern seconds, with the server waiting on it. Only the length bound
    // refuses this one: past the patterns it would be cleaned to "Cap".
    const brackets = markLabel(`${'<'.repeat(20000)}Cap`);
    ok('a label far longer than a part\'s name is refused before any pattern reads it', brackets === null, String(brackets));
    const storedOf = shapes?.storedMarks ?? (() => null);
    // A course file may carry a list of any length: entries with no usable name
    // count too, or each of them would be cleaned with the server waiting.
    let looked = 0;
    const junk = Array.from({ length: 5000 }, () => ({ kind: 'box', at: [0.1, 0.1, 0.2, 0.2], get label() { looked++; return '...'; } }));
    const longList = storedOf(junk);
    const afterJunk = storedOf([{ kind: 'star' }, { kind: 'box', at: [0.1, 0.1, 0.2, 0.2], label: 'Cap' }]);
    ok('a stored list far longer than a photo\'s marks is read only at its start', same(longList, []) && looked > 0 && looked <= 100 && afterJunk?.[0]?.label === 'Cap',
        JSON.stringify({ longList, looked, afterJunk }));
    const wideArrow = cleanMarks({ marks: [{ kind: 'arrow', x: 100, y: 500, label: 'Beak' }] }, { width: 2500, height: 100 });
    ok('an arrow placed on a photo far wider than tall is kept when stored, and one of no length is not',
        wideArrow?.length === 1 && same(storedOf(wideArrow), wideArrow) && same(storedOf([{ kind: 'arrow', at: [0.3, 0.3, 0.3, 0.3], label: 'Nowhere' }]), []),
        JSON.stringify({ wideArrow, stored: storedOf(wideArrow) }));
}

// Not a model that cannot see, nor one nothing is known about.
for (const [model, what] of [['stub-blind', 'a model whose catalogue says it reads text only'], ['stub-nocat', 'a model the endpoint publishes nothing about']]) {
    process.env.AI_MODEL = model;
    const course = await create(`Garden birds, ${model}`);
    const [topic] = topicsOf(course.id);
    planReply = birdPlan(['Great tit']);
    choiceReply = pickFirst(1);
    calls = [];
    if (course.id) { await findCourse(course.id); await settle(); }
    const rows = topic ? photoRows(topic.id) : [];
    ok(`${what} is never asked to mark a photo, and the photo stays unmarked`, rows.length === 1 && rows[0].status === 'found'
        && rows[0].marks == null && !calls.some(c => c.kind === 'photo_marks' || c.kind === 'photo_mark_check'),
    JSON.stringify({ rows: rows.map(r => [r.status, r.marks]), kinds: calls.map(c => c.kind) }));
}
// A run stopped while it asks whether its model sees: both probes end with
// the run, so the runs queued behind it are not held for the probe's timeout.
{
    process.env.AI_MODEL = 'stub-slowcat';
    const course = await create('Garden birds, a slow catalogue');
    planReply = birdPlan(['Great tit']);
    choiceReply = pickFirst(1);
    const probesBefore = slowProbes;
    const started = course.id ? await findCourse(course.id) : null;
    await until(() => slowProbes > probesBefore, 5_000);
    const task = photoTask();
    const stopped = task?.status === 'running' ? tasks.cancelTask(task.id) : null;
    const stoppedAt = Date.now();
    const ended = await settle(25_000);
    const took = Date.now() - stoppedAt;
    ok('a run stopped while it asks whether its model sees ends at once, cancelled', started?.status === 200
        && slowProbes > probesBefore && stopped?.ok === true && ended?.status === 'cancelled' && took < 3_000,
    JSON.stringify({ started: started?.status, probes: slowProbes - probesBefore, stopped, status: ended?.status, took }));
}
process.env.AI_MODEL = 'stub-model';
planReply = null;
choiceReply = undefined;

// A course file carries the marks; an imported mark is held to the same shape.
// A model's name past 200 characters, as long as a name may be (256): kept
// whole out and back in.
const LONG_MODEL = `vendor/${'m'.repeat(213)}`;
/** ...and the model of the second look, another one. */
const CHECK_MODEL = `vendor/${'c'.repeat(213)}`;
try {
    if (birdTopic) db.prepare(`UPDATE node_photos SET marked_by = ? WHERE node_id = ? AND subject = 'Great tit'`)
        .run(JSON.stringify({ placed: { model: LONG_MODEL }, checked: { model: CHECK_MODEL } }), birdTopic.id);
} catch { /* a library with no marks column */ }
const birdExport = birds.id ? await (await fetch(`${base}/api/export/${birds.id}`)).json().catch(() => ({})) : {};
const exGreat = (birdExport.nodes || []).flatMap(n => n.photos || []).find(p => p.subject === 'Great tit');
ok('the course file carries each photo\'s marks', same(exGreat?.marks, great), JSON.stringify(exGreat));
const exCoal = (birdExport.nodes || []).flatMap(n => n.photos || []).find(p => p.subject === 'Coal tit');
ok('...and a photo marked with none as an empty list, so no model is asked about it again', same(exCoal?.marks, []), JSON.stringify(exCoal));
const birdBundle = birds.id ? await fetch(`${base}/api/export/${birds.id}/bundle`) : null;
const birdZip = birdBundle?.ok ? await JSZip.loadAsync(Buffer.from(await birdBundle.arrayBuffer())) : null;
const birdManifest = birdZip ? JSON.parse(await birdZip.file('manifest.json').async('string')) : null;
const mGreat = birdManifest ? birdManifest.nodes.flatMap(n => n.photos || []).find(p => p.subject === 'Great tit') : null;
ok('the course file names the model that placed the marks, its whole name', exGreat?.marked_by === LONG_MODEL && mGreat?.marked_by === LONG_MODEL,
    JSON.stringify({ file: exGreat?.marked_by?.length, bundle: mGreat?.marked_by?.length }));
ok('...and the one that checked them', exGreat?.marks_checked_by === CHECK_MODEL && mGreat?.marks_checked_by === CHECK_MODEL,
    JSON.stringify({ file: exGreat?.marks_checked_by, bundle: mGreat?.marks_checked_by }));
if (mGreat) {
    mGreat.marks = [...(mGreat.marks || []),
        { kind: 'star', at: [0.1, 0.1, 0.2, 0.2], label: 'A star' },
        { kind: 'box', at: [0.5, 0.5, 1.4, 0.9], label: 'Past the edge' },
        { kind: 'box', at: [0.5, 0.5, 0.6, 0.6], label: 'x'.repeat(300) },
        { kind: 'circle', at: [0.5, 0.5, 0.6, 0.6], label: '<img src=x onerror=alert(1)>' }];
    birdZip.file('manifest.json', JSON.stringify(birdManifest));
}
let birdImport = null;
if (birdZip) {
    const form = new FormData();
    form.append('bundle', new Blob([await birdZip.generateAsync({ type: 'nodebuffer' })]), 'birds.studyvault');
    const r = await fetch(`${base}/api/import/bundle`, { method: 'POST', body: form });
    birdImport = r.ok ? await r.json() : await r.text();
}
let birdsBack = null;
try {
    birdsBack = db.prepare(`SELECT p.marks, p.marked_by FROM node_photos p JOIN nodes n ON n.id = p.node_id
        WHERE p.subject = 'Great tit' AND n.project_id = ?`).get(birdImport?.id ?? -1);
} catch { /* a library with no marks column */ }
ok('a bundle imported again has the marks back, and a mark of a shape the app does not draw, past the photo\'s edge or with an overlong label is not taken in',
    same(marksOf(birdsBack), great), JSON.stringify({ birdImport: typeof birdImport === 'string' ? birdImport.slice(0, 200) : !!birdImport, back: birdsBack }));
const placedBy = (() => { try { return JSON.parse(birdsBack?.marked_by || 'null')?.placed?.model; } catch { return null; } })();
ok('...and the imported marks name the model the file says placed them, its whole name', placedBy === LONG_MODEL, birdsBack?.marked_by);
const passedBy = (() => { try { return JSON.parse(birdsBack?.marked_by || 'null')?.checked?.model; } catch { return null; } })();
ok('...and the model it says checked them', passedBy === CHECK_MODEL, birdsBack?.marked_by);
let coalBack = null;
try {
    coalBack = db.prepare(`SELECT p.marks FROM node_photos p JOIN nodes n ON n.id = p.node_id
        WHERE p.subject = 'Coal tit' AND n.project_id = ?`).get(birdImport?.id ?? -1);
} catch { /* a library with no marks column */ }
ok('...and the photo marked with none comes back marked with none, not left to mark', coalBack?.marks === '[]', JSON.stringify(coalBack));

// A topic searched early in a run is found long before the marks pass, which
// starts once every topic is searched: its page keeps checking back meanwhile.
ARCHIVE['Marked robin'] = [page(1, 'Marked robin.jpg', { w: 1200, h: 900 })];
ARCHIVE['Marked wren'] = [page(1, 'Marked wren.jpg', { w: 1200, h: 900 })];
const early = await create('Garden birds in two topics');
const [earlyFirst, earlySecond] = topicsOf(early.id);
planReply = { topics: [
    { topic: 1, examples: [{ name: 'Robin', search: 'Marked robin', shows: 'The red breast of the robin.', answer: 'Robin' }] },
    { topic: 2, examples: [{ name: 'Wren', search: 'Marked wren', shows: 'The raised tail of the wren.', answer: 'Wren' }] },
] };
choiceReply = pickFirst(1);
let earlyView = null;
archive.onSearch = (q) => {
    if (q.startsWith('Marked wren') && earlyFirst && !earlyView) earlyView = photos?.topicPhotos?.(earlyFirst.id) ?? null;
};
if (early.id && earlySecond) { await findCourse(early.id); await settle(); }
archive.onSearch = null;
const earlyAfter = earlyFirst ? photos?.topicPhotos?.(earlyFirst.id) : null;
ok('a topic found while a later topic is still searched keeps its page checking back for the marks; once they are in, it stops',
    earlyView?.state === 'found' && earlyView.photos?.length === 1 && earlyView.marking === true
    && earlyAfter?.marking === false && Array.isArray(earlyAfter?.photos?.[0]?.marks),
    JSON.stringify({ during: earlyView && { state: earlyView.state, photos: earlyView.photos?.length, marking: earlyView.marking },
        after: earlyAfter && { marking: earlyAfter.marking, marks: earlyAfter.photos?.[0]?.marks } }));

// ...and from the moment a run is started: while it waits behind another run,
// or asks whether its model sees, it may still mark a photo a page shows. Read
// before the run has taken a step, so whether it marks is not known yet.
if (earlyFirst && hasMarkCol) db.prepare('UPDATE node_photos SET marks = NULL, marked_by = NULL WHERE node_id = ?').run(earlyFirst.id);
planReply = { topics: [] };
const queuedRun = early.id ? photos?.startPhotos?.(early.id) : null;
const queuedView = earlyFirst ? photos?.topicPhotos?.(earlyFirst.id) : null;
await queuedRun?.done;
const queuedAfter = earlyFirst ? photos?.topicPhotos?.(earlyFirst.id) : null;
const queuedRow = earlyFirst ? photoRows(earlyFirst.id)[0] : null;
ok('...a topic page showing a photo with no marks checks back from the moment a run is started, and stops once it is marked',
    queuedRun?.started === true && queuedView?.marking === true && queuedAfter?.marking === false && queuedRow?.marks != null,
    JSON.stringify({ started: queuedRun?.started, during: queuedView?.marking, after: queuedAfter?.marking, marks: queuedRow?.marks }));

// A topic moved to Recently deleted during the marks pass: its photos are not
// sent to the model, nor written to.
ARCHIVE['Marked Dunnock'] = [page(1, 'Marked dunnock.jpg', { w: 1200, h: 900 })];
ARCHIVE['Marked Nuthatch'] = [page(1, 'Marked nuthatch.jpg', { w: 1200, h: 900 })];
const trashed = await create('Garden birds, one topic deleted while marked');
const [liveTopic, trashedTopic] = topicsOf(trashed.id);
planReply = { topics: [
    { topic: 1, examples: [{ name: 'Dunnock', search: 'Marked Dunnock', shows: 'The grey head of the dunnock.', answer: 'Dunnock' }] },
    { topic: 2, examples: [{ name: 'Nuthatch', search: 'Marked Nuthatch', shows: 'The black eye stripe of the nuthatch.', answer: 'Nuthatch' }] },
] };
choiceReply = pickFirst(1);
markReply = (user) => {
    // The first photo is being marked: the other topic goes now.
    if (subjectOf(user) === 'Dunnock' && trashedTopic) db.prepare('UPDATE nodes SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), trashedTopic.id);
    return birdMark(user);
};
calls = [];
if (trashed.id && trashedTopic) { await findCourse(trashed.id); await settle(); }
const trashedRow = trashedTopic ? photoRows(trashedTopic.id)[0] : null;
const keptRow = liveTopic ? photoRows(liveTopic.id)[0] : null;
const markedSubjects = calls.filter(c => c.kind === 'photo_marks').map(c => subjectOf(c.user));
ok('a topic moved to Recently deleted while the marks pass runs has its photo neither sent to the model nor marked',
    trashedRow?.status === 'found' && trashedRow.marks == null && keptRow?.marks != null && same(markedSubjects, ['Dunnock']),
    JSON.stringify({ markedSubjects, trashed: trashedRow && [trashedRow.status, trashedRow.marks], kept: keptRow?.marks }));

// ...and one moved there while its own photo's first look is out: the photo
// with the marks drawn on it is not sent for the second look, and the pass
// goes on to the next topic's photo. (Two names whose stub photos share a
// colour would be one photo, kept once per course: these two differ.)
ARCHIVE['Marked Blackcap'] = [page(1, 'Marked blackcap.jpg', { w: 1200, h: 900 })];
ARCHIVE['Marked Siskin'] = [page(1, 'Marked siskin.jpg', { w: 1200, h: 900 })];
const midLook = await create('Garden birds, a topic deleted mid-look');
const [deletedTopic, afterTopic] = topicsOf(midLook.id);
planReply = { topics: [
    { topic: 1, examples: [{ name: 'Blackcap', search: 'Marked Blackcap', shows: 'The black cap of the blackcap.', answer: 'Blackcap' }] },
    { topic: 2, examples: [{ name: 'Siskin', search: 'Marked Siskin', shows: 'The yellow wing bars of the siskin.', answer: 'Siskin' }] },
] };
choiceReply = pickFirst(1);
markReply = (user) => {
    if (subjectOf(user) === 'Blackcap' && deletedTopic) db.prepare('UPDATE nodes SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), deletedTopic.id);
    // A mark the app keeps, so a second look is due.
    return BIB(subjectOf(user) === 'Blackcap' ? 'Cap' : 'Wing bars');
};
checkReply = () => JSON.stringify({ marks: [{ mark: 1, ok: true }] });
calls = [];
if (midLook.id && deletedTopic && afterTopic) { await findCourse(midLook.id); await settle(); }
const deletedRow = deletedTopic ? photoRows(deletedTopic.id)[0] : null;
const afterRow = afterTopic ? photoRows(afterTopic.id)[0] : null;
const looksAt = (kind) => calls.filter(c => c.kind === kind).map(c => subjectOf(c.user));
ok('...and one moved there while its photo\'s first look is out gets no second look, and the next topic\'s photo is still marked',
    same(looksAt('photo_marks'), ['Blackcap', 'Siskin']) && same(looksAt('photo_mark_check'), ['Siskin'])
    && deletedRow?.marks == null && same(JSON.parse(afterRow?.marks ?? 'null')?.map(m => m.label), ['Wing bars']),
    JSON.stringify({ placed: looksAt('photo_marks'), checked: looksAt('photo_mark_check'), deleted: deletedRow && [deletedRow.status, deletedRow.marks],
        after: afterRow && [afterRow.status, afterRow.marks], calls: calls.map(c => c.kind), task: photoTask()?.status }));

// A run with more photos than one pass marks: those whose call failed before
// go behind one of a later topic that was never tried.
if (hasMarkCol && photos?.startPhotos) {
    const crowded = await create('Garden birds, more than one pass marks');
    const [fullTopic, lateTopic] = topicsOf(crowded.id);
    const { MAX_MARKED } = await import(B + 'photoMarks.js');
    const file = afterRow?.hash;
    const add = db.prepare(`INSERT INTO node_photos (node_id, position, subject, search, shows, status, hash, width, height)
        VALUES (?, ?, ?, '', 'The head.', 'found', ?, 960, 600)`);
    for (let i = 0; i < MAX_MARKED; i++) add.run(fullTopic.id, i, `Failing bird ${i}`, file);
    markReply = (user) => (subjectOf(user).startsWith('Failing') ? 'A bird.' : '{"marks": []}');
    await photos.startPhotos(crowded.id, { nodeIds: [fullTopic.id] }).done;
    add.run(lateTopic.id, 0, 'Late bird', file);
    calls = [];
    await photos.startPhotos(crowded.id, { nodeIds: [fullTopic.id, lateTopic.id] }).done;
    const asked = calls.filter(c => c.kind === 'photo_marks').map(c => subjectOf(c.user));
    ok('a photo never tried is marked before the ones whose call failed, when a run has more than one pass marks',
        photoRows(lateTopic.id)[0]?.marks === '[]' && asked[0] === 'Late bird', JSON.stringify({ first: asked.slice(0, 2), n: asked.length, late: photoRows(lateTopic.id)[0]?.marks }));
}

// Look again while the course's photos are marked: the topic is searched after
// the photo being marked, not after all of them, and the rest are marked then.
if (hasMarkCol && photos?.startPhotos) {
    const { MAX_MARKED_BESIDE } = await import(B + 'photoMarks.js');
    const busy = await create('Garden birds, look again while marking');
    const [fullTopic, askedTopic] = topicsOf(busy.id);
    const many = MAX_MARKED_BESIDE + 4;
    const add = db.prepare(`INSERT INTO node_photos (node_id, position, subject, search, shows, status, hash, width, height)
        VALUES (?, ?, ?, '', 'The head.', 'found', ?, 960, 600)`);
    for (let i = 0; i < many; i++) add.run(fullTopic.id, i, `Bird ${i}`, afterRow?.hash);
    const besideTopic = topicsOf(busy.id)[2];
    ARCHIVE['Marked Linnet'] = [page(1, 'Marked linnet.jpg', { w: 1200, h: 900 })];
    db.prepare(`INSERT INTO node_photos (node_id, position, subject, search, shows, status) VALUES (?, 0, 'Linnet', 'Marked Linnet', 'The head.', 'none')`).run(askedTopic.id);
    choiceReply = pickFirst(1);
    markReply = () => '{"marks": []}';
    let letGo = () => { };
    markHold = new Promise(r => { letGo = r; });
    calls = [];
    const first = photos.startPhotos(busy.id, { nodeIds: [fullTopic.id] });
    await until(() => calls.some(c => c.kind === 'photo_marks'));
    const again = photos.startPhotos(busy.id, { nodeIds: [askedTopic.id] });
    markHold = null;
    letGo();
    await first.done;
    await until(() => photoRows(fullTopic.id).every(r => r.marks != null), 15_000);
    await settle();
    const kinds = calls.map(c => c.kind);
    const before = kinds.slice(0, kinds.indexOf('photo_choice')).filter(k => k === 'photo_marks').length;
    ok('Look again while the course\'s photos are marked is searched after the photo being marked, not after all of them',
        again?.queued === true && kinds.includes('photo_choice') && before === 1, JSON.stringify({ again, before, kinds }));
    ok('...and every photo that waited is marked after it', photoRows(fullTopic.id).every(r => r.marks === '[]')
        && photoRows(askedTopic.id)[0]?.marks === '[]', JSON.stringify([...photoRows(fullTopic.id), ...photoRows(askedTopic.id)].map(r => [r.subject, r.status, r.marks])));

    // The same, but the archive stops the search asked for: the photos left to
    // that run need no search, and no later run owes them.
    db.prepare('UPDATE node_photos SET marks = NULL WHERE node_id = ?').run(fullTopic.id);
    db.prepare(`UPDATE node_photos SET status = 'none', hash = NULL, marks = NULL WHERE node_id = ?`).run(askedTopic.id);
    markHold = new Promise(r => { letGo = r; });
    calls = [];
    const second = photos.startPhotos(busy.id, { nodeIds: [fullTopic.id] });
    await until(() => calls.some(c => c.kind === 'photo_marks'));
    photos.startPhotos(busy.id, { nodeIds: [askedTopic.id] });
    archive.busy = 2;
    markHold = null;
    letGo();
    await second.done;
    // Kept once the first run is over, so it is not among the photos left to the next.
    if (besideTopic) add.run(besideTopic.id, 9, 'Bystander', afterRow?.hash);
    await until(() => photoRows(fullTopic.id).every(r => r.marks != null), 15_000);
    await settle();
    ok('...and when the archive stops that search, they are marked all the same, and no other', archive.busy < 2 && besideTopic
        && photoRows(besideTopic.id).at(-1)?.marks == null
        && photoRows(askedTopic.id)[0]?.status === 'none' && photoRows(fullTopic.id).every(r => r.marks === '[]'),
        JSON.stringify({ busy: archive.busy, rows: [...photoRows(fullTopic.id), ...photoRows(askedTopic.id)].map(r => [r.subject, r.status, r.marks]) }));
    archive.busy = 0;

    // The same, but one photo of the search asked for fits and the next does
    // not: the photos left to that run and the one it kept are marked, and it
    // still ends as failed.
    db.prepare('UPDATE node_photos SET marks = NULL WHERE node_id = ?').run(fullTopic.id);
    db.prepare(`UPDATE node_photos SET status = 'none', hash = NULL, marks = NULL WHERE node_id = ?`).run(askedTopic.id);
    // Not the file kept above: one the store holds takes no room.
    ARCHIVE['Marked Linnet'] = [page(1, 'Marked linnet two.jpg', { w: 1210, h: 900 })];
    ARCHIVE['Marked Twite'] = [page(1, 'Marked twite.jpg', { w: 1100, h: 900 })];
    db.prepare(`INSERT INTO node_photos (node_id, position, subject, search, shows, status) VALUES (?, 1, 'Twite', 'Marked Twite', 'The head.', 'none')`).run(askedTopic.id);
    db.prepare(`INSERT INTO node_photos (node_id, position, subject, search, shows, status) VALUES (?, 10, 'Siskin', 'Marked Siskin', 'The head.', 'none')`).run(besideTopic.id);
    choiceReply = pickFirst(2);
    // What the page of a topic never reached says once the search has stopped.
    const unreached = new Set();
    markReply = () => {
        if (roomFor < 0) unreached.add(photos.topicPhotos(besideTopic.id).state);
        return '{"marks": []}';
    };
    markHold = new Promise(r => { letGo = r; });
    calls = [];
    const third = photos.startPhotos(busy.id, { nodeIds: [fullTopic.id] });
    await until(() => calls.some(c => c.kind === 'photo_marks'));
    photos.startPhotos(busy.id, { nodeIds: [askedTopic.id, besideTopic.id] });
    roomFor = 1;
    markHold = null;
    letGo();
    await third.done;
    await until(() => photoRows(fullTopic.id).every(r => r.marks != null), 15_000);
    const fullTask = await settle();
    roomFor = Infinity;
    const askedRows = photoRows(askedTopic.id);
    ok('...and when a photo of that search does not fit, they are marked all the same, with the one it kept, and it ends as failed',
        fullTask?.status === 'error' && photoRows(fullTopic.id).every(r => r.marks === '[]')
        && same(askedRows.map(r => r.status).sort(), ['found', 'none']) && askedRows.find(r => r.status === 'found')?.marks === '[]',
        JSON.stringify({ task: fullTask?.status, rows: [...photoRows(fullTopic.id), ...askedRows].map(r => [r.subject, r.status, r.marks]) }));
    ok('...while a topic it never reached is not said to be searched for any more', same([...unreached], ['found']), JSON.stringify([...unreached]));
}

// A model that answers no call at all is not asked about every photo.
if (hasMarkCol && photos?.startPhotos) {
    const down = await create('Garden birds, the model is down');
    const [topic] = topicsOf(down.id);
    const add = db.prepare(`INSERT INTO node_photos (node_id, position, subject, search, shows, status, hash, width, height)
        VALUES (?, ?, ?, '', 'The head.', 'found', ?, 960, 600)`);
    for (let i = 0; i < 6; i++) add.run(topic.id, i, `Down ${i}`, afterRow?.hash);
    markDown = 401;
    calls = [];
    const result = await photos.startPhotos(down.id, { nodeIds: [topic.id] }).done;
    markDown = 0;
    const tried = new Set(calls.filter(c => c.kind === 'photo_marks').map(c => subjectOf(c.user)));
    ok('three photos in a row whose call failed end the marks pass: the rest wait for a later run', tried.size === 3 && result?.markFailed === 3,
        JSON.stringify({ tried: [...tried], failed: result?.markFailed }));
}

// One course's photos being marked hold up no other course's search; its
// marks wait their turn, and a run stopped in that wait ends at once and
// lets nobody past it.
if (hasMarkCol && photos?.startPhotos) {
    const courses = [];
    for (const name of ['slow marks', 'stopped behind it', 'last in line']) courses.push(await create(`Garden birds, ${name}`));
    const names = ['Goldcrest', 'Firecrest', 'Treecreeper'];
    const topicIds = courses.map(c => topicsOf(c.id)[0]?.id);
    const addPending = db.prepare(`INSERT INTO node_photos (node_id, position, subject, search, shows, status) VALUES (?, 0, ?, ?, 'The head.', 'none')`);
    names.forEach((n, i) => {
        ARCHIVE[`Marked ${n}`] = [page(1, `Marked ${n}.jpg`, { w: 1200, h: 900 })];
        addPending.run(topicIds[i], n, `Marked ${n}`);
    });
    choiceReply = pickFirst(1);
    markReply = () => '{"marks": []}';
    let letGo = () => { };
    markHold = new Promise(r => { letGo = r; });
    calls = [];
    const sent = () => calls.filter(c => c.kind === 'photo_marks').map(c => subjectOf(c.user));
    const foundOf = (i) => photoRows(topicIds[i])[0]?.status === 'found';
    const slowRun = photos.startPhotos(courses[0].id, { nodeIds: [topicIds[0]] });
    await until(() => sent().length === 1);
    const stoppedRun = photos.startPhotos(courses[1].id, { nodeIds: [topicIds[1]] });
    const stoppedTask = photoTask();
    const lastRun = photos.startPhotos(courses[2].id, { nodeIds: [topicIds[2]] });
    const bothFound = await until(() => foundOf(1) && foundOf(2));
    ok('while one course\'s photos are marked, the next courses\' searches go on', bothFound && same(sent(), ['Goldcrest']),
        JSON.stringify({ found: names.map((_, i) => foundOf(i)), sent: sent() }));
    tasks.cancelTask(stoppedTask.id);
    const stoppedResult = await Promise.race([stoppedRun.done, sleep(3_000).then(() => null)]);
    await sleep(300);
    ok('...a run stopped while its marks wait their turn ends at once, and the one behind it still waits', stoppedResult?.outcome === 'cancelled' && same(sent(), ['Goldcrest']),
        JSON.stringify({ outcome: stoppedResult?.outcome, sent: sent() }));
    markHold = null;
    letGo();
    await Promise.all([slowRun.done, stoppedRun.done, lastRun.done]);
    ok('...and once the first is marked the last one is, the stopped one never sent', same(sent(), ['Goldcrest', 'Treecreeper'])
        && photoRows(topicIds[0])[0]?.marks === '[]' && photoRows(topicIds[1])[0]?.marks == null && photoRows(topicIds[2])[0]?.marks === '[]',
    JSON.stringify({ sent: sent(), marks: topicIds.map(id => photoRows(id)[0]?.marks) }));

    // On a model that looks at each photo found, too, a search's look and
    // another course's marking take turns: sent together, a server answering
    // one call at a time would let the look time out and the photo in unseen.
    process.env.AI_PROVIDER = 'ollama';
    process.env.AI_OLLAMA_URL = process.env.AI_BASE_URL.replace(/\/v1$/, '');
    db.prepare('UPDATE node_photos SET marks = NULL, marked_by = NULL WHERE node_id = ?').run(topicIds[0]);
    const looker = await create('Garden birds, looked at');
    const lookTopic = topicsOf(looker.id)[0]?.id;
    ARCHIVE['Marked Waxwing'] = [page(1, 'Marked Waxwing.jpg', { w: 1200, h: 900 })];
    addPending.run(lookTopic, 'Waxwing', 'Marked Waxwing');
    markHold = new Promise(r => { letGo = r; });
    calls = [];
    const kinds = () => calls.map(c => c.kind).filter(k => k === 'photo_look' || k === 'photo_marks');
    const marking = photos.startPhotos(courses[0].id, { nodeIds: [topicIds[0]] });
    await until(() => sent().length === 1);
    const looking = photos.startPhotos(looker.id, { nodeIds: [lookTopic] });
    await until(() => calls.some(c => c.kind === 'photo_choice'));
    await sleep(500);
    const whileHeld = kinds();
    markHold = null;
    letGo();
    await Promise.all([marking.done, looking.done]);
    const waxwing = photoRows(lookTopic)[0];
    ok('a search\'s look at a photo waits for the photo another course is marking, then is made', same(whileHeld, ['photo_marks'])
        && kinds()[1] === 'photo_look' && waxwing?.status === 'found' && !!waxwing.checked_by && waxwing.marks === '[]',
    JSON.stringify({ whileHeld, kinds: kinds(), row: waxwing && [waxwing.status, waxwing.checked_by, waxwing.marks] }));
    process.env.AI_PROVIDER = 'openai';
    delete process.env.AI_OLLAMA_URL;
}
planReply = null;
choiceReply = undefined;
markReply = null;
checkReply = null;

// ---- 28. the marks layer on screen -----------------------------------------------
section('28. the marks layer: every label inside the photo, the same in right to left');
let layout = null;
try {
    const esbuild = require('esbuild');
    const out = join(scratch, 'photoMarks.mjs');
    await esbuild.build({ entryPoints: [join(srcRoot, 'utils/photoMarks.ts')], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent' });
    layout = await import(pathToFileURL(out).href);
} catch { layout = null; }
const inside = (p, s, f) => p.x >= 0 && p.y >= 0 && p.x + s.w <= f.w + 0.001 && p.y + s.h <= f.h + 0.001;
const overlaps = (a, sa, b, sb) => a.x < b.x + sb.w && b.x < a.x + sa.w && a.y < b.y + sb.h && b.y < a.y + sa.h;
// Marks in every corner and on every edge, labels long and short, on a phone's
// photo (320 x 200) and a wide one (760 x 475).
const EDGE_MARKS = [
    { kind: 'box', at: [0, 0, 0.2, 0.15], label: 'Top left' },
    { kind: 'box', at: [0.8, 0.85, 1, 1], label: 'Bottom right corner, a longer label' },
    { kind: 'circle', at: [0.85, 0, 1, 0.12], label: 'Top right' },
    { kind: 'arrow', at: [0.02, 0.98, 0.25, 0.7], label: 'Tail in the bottom left corner' },
    { kind: 'arrow', at: [0.99, 0.5, 0.75, 0.5], label: 'Tail on the right edge' },
    { kind: 'box', at: [0.3, 0.3, 0.7, 0.7], label: 'Middle' },
];
let worst = null;
for (const frame of [{ w: 320, h: 200 }, { w: 760, h: 475 }]) {
    for (let n = 1; n <= EDGE_MARKS.length; n++) {
        const marks = EDGE_MARKS.slice(0, n);
        const sizes = marks.map(m => ({ w: Math.min(frame.w - 8, 7 * m.label.length + 12), h: 7 * m.label.length + 12 > frame.w - 8 ? 36 : 20 }));
        const places = layout?.layoutMarkLabels ? layout.layoutMarkLabels(marks, frame, sizes) : [];
        const bad = places.length !== marks.length || places.some((p, i) => !inside(p, sizes[i], frame));
        if (bad && !worst) worst = { frame, n, places };
    }
}
ok('a label is never cut at the photo\'s edge, at phone or wide size, wherever its mark sits', !!layout?.layoutMarkLabels && !worst, JSON.stringify(worst));
const three = EDGE_MARKS.slice(0, 3);
const threeSizes = three.map(m => ({ w: 7 * m.label.length + 12, h: 20 }));
const threePlaces = layout?.layoutMarkLabels ? layout.layoutMarkLabels(three, { w: 760, h: 475 }, threeSizes) : [];
ok('...and labels with room for each do not sit on each other', threePlaces.length === 3
    && threePlaces.every((p, i) => threePlaces.every((q, j) => i === j || !overlaps(p, threeSizes[i], q, threeSizes[j]))), JSON.stringify(threePlaces));
// The layer itself, drawn in a page written right to left: the photo is not
// mirrored, so every shape and label sits where it does left to right.
let marksLayer = null;
let marksDir = null;
try {
    const esbuild = require('esbuild');
    // Beside the repo's node_modules, so the bundle finds React when required.
    const cache = fileURLToPath(new URL('../node_modules/.cache', import.meta.url));
    mkdirSync(cache, { recursive: true });
    marksDir = mkdtempSync(join(cache, 'topic-photos-gates-'));
    const out = join(marksDir, 'PhotoMarks.cjs');
    await esbuild.build({
        entryPoints: [join(srcRoot, 'components/PhotoMarks.tsx')], bundle: true, format: 'cjs', platform: 'node', outfile: out,
        jsx: 'automatic', external: ['react', 'react-dom', 'react/jsx-runtime'], nodePaths: [fileURLToPath(new URL('../node_modules', import.meta.url))], logLevel: 'silent',
    });
    marksLayer = require(out);
} catch { marksLayer = null; }
ok('the marks layer loads (src/components/PhotoMarks.tsx)', typeof marksLayer?.default === 'function');
if (typeof marksLayer?.default === 'function') {
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<!doctype html><html><body><div id="ltr" dir="ltr"></div><div id="rtl" dir="rtl"></div><div id="grow" dir="ltr"></div></body></html>', { pretendToBeVisual: true });
    const saved = { window: globalThis.window, document: globalThis.document };
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    // Observers are kept, so a check can tell them a size changed.
    const observers = [];
    dom.window.ResizeObserver = globalThis.ResizeObserver = class { constructor(cb) { this.cb = cb; this.els = []; observers.push(this); } observe(el) { this.els.push(el); } unobserve() { } disconnect() { this.gone = true; } };
    // jsdom lays nothing out: the layer is 320 x 200, a label `letter` px a letter.
    let letter = 7;
    Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', { get() { return this.hasAttribute('data-photo-marks') ? 320 : 0; } });
    Object.defineProperty(dom.window.HTMLElement.prototype, 'clientHeight', { get() { return this.hasAttribute('data-photo-marks') ? 200 : 0; } });
    Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', { get() { return this.hasAttribute('data-mark-label') ? letter * this.textContent.length + 12 : 0; } });
    Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetHeight', { get() { return this.hasAttribute('data-mark-label') ? 20 : 0; } });
    const React = require('react');
    const { createRoot } = require('react-dom/client');
    const drawn = {};
    try {
        for (const side of ['ltr', 'rtl']) {
            const host = dom.window.document.getElementById(side);
            const root = createRoot(host);
            await React.act(async () => { root.render(React.createElement(marksLayer.default, { marks: EDGE_MARKS.slice(0, 3) })); });
            const layer = host.querySelector('[data-photo-marks]');
            drawn[side] = {
                dir: layer?.getAttribute('dir'),
                hidden: layer?.getAttribute('aria-hidden'),
                shapes: host.querySelectorAll('[data-mark-shape]').length,
                labels: [...host.querySelectorAll('[data-mark-label]')].map(l => [l.textContent, l.style.left, l.style.top, l.style.right, l.getAttribute('dir')]),
                svg: host.querySelector('svg')?.outerHTML ?? '',
            };
            await React.act(async () => { root.unmount(); });
        }
        // Larger text set while the photo is open: the labels grow, the layer does not.
        {
            const host = dom.window.document.getElementById('grow');
            const root = createRoot(host);
            const right = [EDGE_MARKS[2]];
            await React.act(async () => { root.render(React.createElement(marksLayer.default, { marks: right })); });
            const before = host.querySelector('[data-mark-label]')?.style.left;
            letter = 14;
            // Only an observer that watches a label hears of it.
            await React.act(async () => { observers.filter(o => !o.gone && o.els.some(el => el.hasAttribute('data-mark-label'))).forEach(o => o.cb([])); });
            const label = host.querySelector('[data-mark-label]');
            drawn.grown = { before, after: label?.style.left, width: label?.offsetWidth };
            letter = 7;
            await React.act(async () => { root.unmount(); });
        }
    } finally {
        // Put back, and the bundle gone, even when a render throws.
        globalThis.window = saved.window;
        globalThis.document = saved.document;
        try { if (marksDir) rmSync(marksDir, { recursive: true, force: true }); } catch { }
    }
    ok('one shape and one label for each mark, the layer hidden from a screen reader (the photo\'s text names the marks)', drawn.ltr.shapes === 3
        && drawn.ltr.labels.length === 3 && drawn.ltr.hidden === 'true', JSON.stringify(drawn.ltr));
    ok('in right to left the layer stays left to right: every shape and label where it is left to right, each label reading its own way',
        drawn.rtl.dir === 'ltr' && drawn.rtl.svg === drawn.ltr.svg && same(drawn.rtl.labels, drawn.ltr.labels)
        && drawn.rtl.labels.every(l => l[1] && !l[3] && l[4] === 'auto'), JSON.stringify(drawn));
    const grownLeft = parseFloat(drawn.grown?.after ?? 'NaN');
    ok('a label that grows while the photo is open (larger text) is placed again, still inside the photo',
        drawn.grown?.before !== drawn.grown?.after && grownLeft >= 0 && grownLeft + drawn.grown.width <= 320, JSON.stringify(drawn.grown));
}
try { if (marksDir) rmSync(marksDir, { recursive: true, force: true }); } catch { }

await new Promise(r => server.close(r));
await new Promise(r => stub.close(r));
try { db.close(); } catch { }
try { rmSync(scratch, { recursive: true, force: true }); } catch { }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
