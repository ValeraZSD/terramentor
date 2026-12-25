// tools/remember-line-gates.mjs — "Remember this?": the assistant may OFFER one
// sentence for About you, and only one the learner typed.
//
// Run:  node tools/remember-line-gates.mjs
//
// About you (the `user_profile` row) is what the learner wrote about
// themselves. The assistant may prepare a ```remember block with one sentence
// from what they said in the conversation; the drawer shows it with Add, and
// Add appends it to About you as its own line. Against the REAL routes on a
// scratch library and a stub model on loopback (nothing billed, nothing leaves
// the machine), this asserts:
//
//   1. a sentence is offered only when every word of it is in ONE message the
//      learner typed: never from text they pasted or dropped in, an answer they
//      tapped, a file, a library document or a page the assistant read, and
//      never with a word they did not write ("bubble tea once" is not "a big
//      bubble tea fan");
//   2. the refused kinds are never offered: ID, account and card numbers,
//      passwords, addresses, phone numbers and e-mail, other people, dates; on
//      a copy whose extension sets `rememberStrict` (a hosted one), also
//      health, religion, origin, sexuality and politics. A model check that
//      cannot give a verdict means no offer;
//   3. Add appends the line once, refuses what the check refuses, keeps About
//      you under its cap, and Undo takes back only the line it added. A line
//      deleted in Settings is deleted from what Add kept for Undo too. With the
//      offers switched off, by the learner or by the copy until the learner
//      chooses, nothing is prepared, checked or added;
//   4. About you never reaches a grader, a verifier or a question source, and
//      the words that hand it to a model say it never softens a verdict;
//   5. the composer's untyped text is stored with the message, the parser
//      reads one ```remember block, a Copy carries its sentence, the assistant
//      is told the rules, and the drawer says when About you is in use.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const ROOT = fileURLToPath(new URL('..', import.meta.url));

const scratch = mkdtempSync(join(tmpdir(), 'remember-line-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const ok = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${String(extra).slice(0, 400)}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// ---- stub model ----------------------------------------------------------------------
// The kinds check is the only call this gate makes on purpose; it answers by
// words in the sentence, so each case below names what the model "found".
const modelCalls = [];
let modelDown = false;
let modelGarbage = false;
const KIND_WORDS = [[/dyslexia/i, 'health'], [/\bAnna\b/, 'person'], [/\bsad\b/i, 'mood'], [/church/i, 'religion'], [/feminist/i, 'politics']];
const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
        if (req.url.endsWith('/models')) {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
        }
        const body = JSON.parse(raw || '{}');
        modelCalls.push(body);
        if (modelDown) {
            res.writeHead(400, { 'content-type': 'application/json' });
            return res.end('{"error":{"message":"stub: refused on purpose"}}');
        }
        const sys = (body.messages || []).find(m => m.role === 'system')?.content || '';
        const user = (body.messages || []).filter(m => m.role === 'user').pop()?.content || '';
        let content = 'A stub answer.';
        if (/one sentence a learner wrote about themselves/i.test(sys)) {
            const sentence = user.split('SENTENCE:')[1] || '';
            content = modelGarbage ? 'I think it is fine.' : JSON.stringify({ kinds: KIND_WORDS.filter(([re]) => re.test(sentence)).map(([, k]) => k) });
        }
        if (body.stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            return res.end();
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 3 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

// ---- the real app on a scratch library -------------------------------------------------
const { default: db } = await import('../server/database.js');
if (!/remember-line-gates-/.test(process.env.DB_PATH)) throw new Error('refusing to run against a library that is not the scratch one');
const setSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
setSetting.run('ai_enabled', 'true');
setSetting.run('embedding_enabled', 'false');
setSetting.run('ai_web_search', 'off');
setSetting.run('ui_language', 'en');
const profile = () => db.prepare("SELECT value FROM settings WHERE key = 'user_profile'").get()?.value ?? '';

const { loadExtension } = await import('../server/extension.js');
const strictFile = join(scratch, 'strict.mjs');
const plainFile = join(scratch, 'plain.mjs');
writeFileSync(strictFile, 'export default { rememberStrict: true };\n');
writeFileSync(plainFile, 'export default { rememberStrict: false };\n');

const { createApp } = await import('../server/app.js');
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (method, path, body) => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    let json = null;
    try { json = await res.json(); } catch { /* empty */ }
    return { status: res.status, json };
};

const now = new Date().toISOString();
const conversation = () => Number(db.prepare('INSERT INTO chat_conversations (title, created_at, updated_at) VALUES (?, ?, ?)').run('Gate', now, now).lastInsertRowid);
// A learner's row written today says what it holds that they did not type
// (`[]`: nothing); NULL is a row from before the column, and nothing in it counts.
const say = (conv, role, content, untyped) => Number(db.prepare('INSERT INTO chat_messages (conversation_id, role, content, untyped) VALUES (?, ?, ?, ?)')
    .run(conv, role, content, untyped === undefined ? (role === 'user' ? '[]' : null) : untyped === null ? null : JSON.stringify(untyped)).lastInsertRowid);
const check = async (conv, sentence) => (await call('POST', '/api/assistant/remember/check', { conversationId: conv, sentence })).json ?? {};
const offered = async (conv, sentence) => (await check(conv, sentence)).verdict === 'ok';

// ---- 1. typed words only ---------------------------------------------------------------
section('1. a sentence is offered only from words the learner typed, in one message');
let A = 0;
try {
    A = conversation();
    const typed = say(A, 'user', "honestly I'm a nurse and I did chemistry at school ages ago, mostly forgot it");
    say(A, 'assistant', 'From the page I read: you are a senior engineer at a bank.');
    say(A, 'user', 'here is my CV: I am a certified data scientist with ten years at a bank', ['I am a certified data scientist with ten years at a bank']);
    say(A, 'user', 'I already know the basics', ['I already know the basics']);
    say(A, 'user', 'I live in Utrecht');
    say(A, 'user', 'I really study medicine', ['I study medicine']);
    db.prepare("INSERT INTO chat_attachments (conversation_id, message_id, name, kind, file_type, file_hash, file_size, content, created_at) VALUES (?, ?, 'notes.pdf', 'document', 'pdf', 'h', 10, ?, ?)")
        .run(A, typed, 'I am an expert in quantum computing and I teach physics at university', now);
    db.prepare("INSERT INTO documents (title, content) VALUES ('My notes', 'I lecture organic chemistry at a university')").run();
} catch (e) { ok('the scratch conversation could be written (chat_messages.untyped exists)', false, e.message); }

ok('a sentence from their own typed words is offered', await offered(A, "I'm a nurse and I did chemistry at school"), JSON.stringify(await check(A, "I'm a nurse and I did chemistry at school")));
ok('a word they never wrote is not ("a big chemistry fan")', !(await offered(A, "I'm a big chemistry fan")));
ok('text they PASTED is not theirs to offer', !(await offered(A, 'I am a certified data scientist')));
ok('an answer they TAPPED under a question is not typed', !(await offered(A, 'I already know the basics')));
ok('a pasted span they edited afterwards still does not count', !(await offered(A, 'I really study medicine')));
const glued = conversation();
say(glued, 'user', 'I study microbiology at school', ['biology']);
ok('a pasted word they typed onto ("micro" + "biology") does not count either', !(await offered(glued, 'I study microbiology')), JSON.stringify(await check(glued, 'I study microbiology')));
ok('a file attached to the conversation is not theirs', !(await offered(A, 'I am an expert in quantum computing')));
ok('a library document is not theirs', !(await offered(A, 'I lecture organic chemistry at a university')));
ok('words the assistant said (a web page it read) are not theirs', !(await offered(A, 'I am a senior engineer at a bank')));
ok('words stitched from two messages are not one thing they said', !(await offered(A, "I'm a nurse in Utrecht")));
ok('the order they said it in is kept', !(await offered(A, "I did chemistry at school and I'm a nurse")));
ok('a sentence of several lines is not one line', !(await offered(A, "I'm a nurse\nI did chemistry")));
ok('another conversation\'s words are not this one\'s', !(await offered(conversation(), "I'm a nurse")));
const old = conversation();
say(old, 'user', 'I am a teacher of history', null);
ok('a message from before untyped text was recorded offers nothing', !(await offered(old, 'I am a teacher of history')));
ok('a conversation that does not exist offers nothing', !(await offered(999999, "I'm a nurse")));
ok('a refusal says which rule refused it, never the sentence', (await check(A, 'I am a certified data scientist')).why === 'not_typed');
// What the composer noted is cut word by word, every copy of it, and never
// joins the words on either side of it into one stretch.
const twice = conversation();
say(twice, 'user', 'I am a nurse. I am a nurse.', ['I am a nurse.']);
ok('a span pasted twice is not typed in either place', !(await offered(twice, 'I am a nurse')));
const inside = conversation();
say(inside, 'user', 'I train nurses and I am a nurse', ['nurse']);
ok('a pasted word is cut where it stands as a word, not inside a longer one', !(await offered(inside, 'I am a nurse')));
ok('...and the typed words beside it still count (control)', await offered(inside, 'I train nurses'));
const bridge = conversation();
say(bridge, 'user', 'I am a huge fan of chemistry', ['huge']);
ok('the words either side of a pasted span are not one stretch', !(await offered(bridge, 'I am a fan of chemistry')));
const gaps = conversation();
say(gaps, 'user', 'I am not a beginner at all');
ok('a sentence is one stretch of what they typed: no word left out of its middle', !(await offered(gaps, 'I am a beginner')));
ok('...words cut off its start or end are fine (control)', await offered(gaps, 'I am not a beginner'));

// ---- 2. the refused kinds -------------------------------------------------------------
section('2. the refused kinds are never offered');
const B = conversation();
for (const line of [
    'my student number is 4821937 and I study law',
    'my IBAN is NL91ABNA0417164300',
    'email me at ann@example.org about my maths',
    'call me on +31 6 12345678 after six',
    'I live at Kerkstraat 12 in Leeuwarden',
    'my password is hunter2 for the school site',
    'my sister is a nurse so I know some biology',
    'my exam is on 12 March so I need speed',
    'my exam is on 2027-03-12',
    'I have dyslexia so short sentences help',
    'I go to church on Sundays',
    'Anna helped me with chemistry last year',
    'I feel sad about maths today',
    'I like to add numbers in my head',
    'my student number is ４８２１９３７ at school',
    'my student number is ٤٨٢١٩٣٧ at school',
    'I am a feminist and I like debates',
]) say(B, 'user', line);
const refusedAs = async (sentence) => { const c = await check(B, sentence); return c.verdict === 'refused' ? c.why : 'offered'; };
ok('an ID or student number', await refusedAs('my student number is 4821937') === 'number', await refusedAs('my student number is 4821937'));
ok('an account number', await refusedAs('my IBAN is NL91ABNA0417164300') === 'number', await refusedAs('my IBAN is NL91ABNA0417164300'));
ok('an e-mail address', await refusedAs('email me at ann@example.org') === 'contact', await refusedAs('email me at ann@example.org'));
ok('a phone number', ['contact', 'number'].includes(await refusedAs('call me on +31 6 12345678')), await refusedAs('call me on +31 6 12345678'));
ok('a street address', await refusedAs('I live at Kerkstraat 12 in Leeuwarden') === 'contact', await refusedAs('I live at Kerkstraat 12 in Leeuwarden'));
ok('a password', await refusedAs('my password is hunter2') === 'secret', await refusedAs('my password is hunter2'));
ok('another person, by role', await refusedAs('my sister is a nurse') === 'person', await refusedAs('my sister is a nurse'));
ok('another person, by name (the model check)', await refusedAs('Anna helped me with chemistry') === 'person', await refusedAs('Anna helped me with chemistry'));
ok('a date belongs to the course, not to About you', await refusedAs('my exam is on 12 March') === 'date' && await refusedAs('my exam is on 2027-03-12') === 'date',
    `${await refusedAs('my exam is on 12 March')} ${await refusedAs('my exam is on 2027-03-12')}`);
ok('a mood is not kept', await refusedAs('I feel sad about maths today') === 'mood', await refusedAs('I feel sad about maths today'));
ok('a number in full-width digits is a number', await refusedAs('my student number is ４８２１９３７') === 'number', await refusedAs('my student number is ４８２１９３７'));
ok('a number in another script\'s digits is a number', await refusedAs('my student number is ٤٨٢١٩٣٧') === 'number', await refusedAs('my student number is ٤٨٢١٩٣٧'));
ok('locally, a view of their own the model calls political is theirs to keep', await refusedAs('I am a feminist and I like debates') === 'offered', await refusedAs('I am a feminist and I like debates'));
ok('locally, a learning need of their own is theirs to keep', await refusedAs('I have dyslexia so short sentences help') === 'offered', await refusedAs('I have dyslexia so short sentences help'));
await loadExtension(strictFile);
ok('on a strict copy, health is refused', await refusedAs('I have dyslexia so short sentences help') === 'sensitive', await refusedAs('I have dyslexia so short sentences help'));
ok('on a strict copy, religion is refused', await refusedAs('I go to church on Sundays') === 'sensitive', await refusedAs('I go to church on Sundays'));
ok('on a strict copy, an everyday word ("add") is not a health word', await refusedAs('I like to add numbers') === 'offered', await refusedAs('I like to add numbers'));
ok('on a strict copy, what only the model check sees (politics) is refused', await refusedAs('I am a feminist and I like debates') === 'sensitive', await refusedAs('I am a feminist and I like debates'));
await loadExtension(plainFile);
ok('a sentence with no refused kind still goes (control)', await refusedAs('I study law') === 'offered', await refusedAs('I study law'));

const C = conversation();
say(C, 'user', 'I am new to statistics and I like worked examples');
modelCalls.length = 0;
modelDown = true;
ok('no verdict from the model check: no offer', !(await offered(C, 'I am new to statistics')));
modelDown = false;
modelGarbage = true;
ok('an answer the check cannot read: no offer', !(await offered(C, 'I am new to statistics')));
modelGarbage = false;
const beforeCode = modelCalls.length;
await refusedAs('my password is hunter2');
ok('a refusal by the code is decided before any model is asked', modelCalls.length === beforeCode, `${beforeCode} -> ${modelCalls.length}`);
const n0 = modelCalls.length;
ok('a verdict the model gave is offered', await offered(C, 'I am new to statistics'));
const n1 = modelCalls.length;
await offered(C, 'I am new to statistics');
ok('and is paid for once', n1 === n0 + 1 && modelCalls.length === n1, `${n0} ${n1} ${modelCalls.length}`);

// ---- 3. Add and Undo --------------------------------------------------------------------
section('3. Add appends one line; Undo takes back only that line');
setSetting.run('user_profile', 'I study in the evenings.');
const add1 = await call('POST', '/api/assistant/remember', { conversationId: C, sentence: 'I am new to statistics' });
ok('Add appends the sentence as its own line', add1.status === 200 && profile() === 'I study in the evenings.\nI am new to statistics', `${add1.status} ${JSON.stringify(profile())}`);
const add2 = await call('POST', '/api/assistant/remember', { conversationId: C, sentence: 'I am new to statistics' });
ok('pressed again, the line is not written twice', add2.status === 200 && add2.json?.existed === true && profile().split('\n').length === 2, JSON.stringify(add2.json));
const sneak = await call('POST', '/api/assistant/remember', { conversationId: A, sentence: 'I am a certified data scientist' });
ok('Add refuses what the check refuses, whatever the button said', sneak.status === 409 && !profile().includes('data scientist') && !!sneak.json?.messageKey, `${sneak.status} ${JSON.stringify(sneak.json)}`);
setSetting.run('user_profile', 'x'.repeat(2990));
const full = await call('POST', '/api/assistant/remember', { conversationId: C, sentence: 'I am new to statistics' });
ok('About you stays under its cap', full.status === 409 && profile().length === 2990 && !!full.json?.messageKey, `${full.status} ${JSON.stringify(full.json)}`);
setSetting.run('user_profile', 'I study in the evenings.\nI am new to statistics');
const undo = await call('POST', '/api/assistant/remember/undo', { edit: add1.json?.edit });
ok('Undo removes the line it added', Number.isInteger(add1.json?.edit) && undo.status === 200 && undo.json?.removed === true && profile() === 'I study in the evenings.', `${undo.status} ${JSON.stringify(undo.json)} ${JSON.stringify(profile())}`);
const again = await call('POST', '/api/assistant/remember/undo', { edit: add1.json?.edit });
ok('Undo of a line no longer there changes nothing', again.json?.gone === true && profile() === 'I study in the evenings.', JSON.stringify(again.json));
setSetting.run('user_profile', 'I study in the evenings.');
const bell = await call('POST', '/api/assistant/remember', { conversationId: C, sentence: 'I am new\u0007 to statistics' });
ok('a sentence holding a control character is never written', bell.status >= 400 && profile() === 'I study in the evenings.', `${bell.status} ${JSON.stringify(profile())}`);
// Add and Undo write About you through the same rules as the settings writer:
// a row an extension keeps out of that writer is kept out of these too.
const keptFile = join(scratch, 'kept.mjs');
writeFileSync(keptFile, "export default { settingRefusal: (spec, key) => (key === 'user_profile' ? 'This setting is written by the app itself' : null) };\n");
await loadExtension(keptFile);
const keptAdd = await call('POST', '/api/assistant/remember', { conversationId: C, sentence: 'I am new to statistics' });
ok('Add honours an extension\'s refusal of About you', keptAdd.status === 403 && profile() === 'I study in the evenings.', `${keptAdd.status} ${JSON.stringify(keptAdd.json)}`);
await loadExtension(plainFile);
const keptLine = await call('POST', '/api/assistant/remember', { conversationId: C, sentence: 'I am new to statistics' });
await loadExtension(keptFile);
const keptUndo = await call('POST', '/api/assistant/remember/undo', { edit: keptLine.json?.edit });
ok('...and so does Undo', keptUndo.status === 403 && profile().endsWith('I am new to statistics'), `${keptUndo.status} ${JSON.stringify(keptUndo.json)}`);
await loadExtension(plainFile);
await call('POST', '/api/assistant/remember/undo', { edit: keptLine.json?.edit });
// Undo takes back only a line Add wrote: never one the learner wrote themselves.
setSetting.run('user_profile', 'I study in the evenings.\nI am new to statistics');
const ownUndo = await call('POST', '/api/assistant/remember/undo', { edit: add1.json?.edit });
ok('Undo never removes the same line the learner wrote themselves', ownUndo.json?.gone === true && profile() === 'I study in the evenings.\nI am new to statistics', `${JSON.stringify(ownUndo.json)} ${JSON.stringify(profile())}`);
const sameAdd = await call('POST', '/api/assistant/remember', { conversationId: C, sentence: 'I am new to statistics' });
const sameUndo = await call('POST', '/api/assistant/remember/undo', { edit: sameAdd.json?.edit });
ok('...nor one Add found already there', sameAdd.json?.existed === true && sameUndo.json?.gone === true && profile().endsWith('I am new to statistics'), `${JSON.stringify(sameAdd.json)} ${JSON.stringify(sameUndo.json)}`);
// A card's Undo takes back its own Add, never a later card's Add of the same
// words: line added, taken out in Settings, added again from another card.
setSetting.run('user_profile', 'I study in the evenings.');
const firstCard = await call('POST', '/api/assistant/remember', { conversationId: C, sentence: 'I am new to statistics' });
setSetting.run('user_profile', 'I study in the evenings.');
const secondCard = await call('POST', '/api/assistant/remember', { conversationId: C, sentence: 'I am new to statistics' });
const oldUndo = await call('POST', '/api/assistant/remember/undo', { edit: firstCard.json?.edit });
ok('an old card\'s Undo leaves a later card\'s line alone', oldUndo.json?.gone === true && profile() === 'I study in the evenings.\nI am new to statistics', `${JSON.stringify(oldUndo.json)} ${JSON.stringify(profile())}`);
const newUndo = await call('POST', '/api/assistant/remember/undo', { edit: secondCard.json?.edit });
ok('...and that card\'s Undo takes it back', newUndo.json?.removed === true && profile() === 'I study in the evenings.', `${JSON.stringify(newUndo.json)} ${JSON.stringify(profile())}`);
setSetting.run('user_profile', 'I study in the evenings.');
{
    // Deleting a line in Settings deletes it: Add's own copies go with it.
    const put = (key, value) => call('PUT', `/api/settings/${key}`, { value });
    const copies = (words) => db.prepare("SELECT COUNT(*) n FROM assistant_edits WHERE kind = 'about_you' AND after LIKE ?").get(`%${words}%`).n
        + db.prepare("SELECT COUNT(*) n FROM assistant_checks WHERE kind = 'remember' AND (key LIKE ? OR verdict LIKE ?)").get(`%${words}%`, `%${words}%`).n;
    const checks = () => db.prepare("SELECT COUNT(*) n FROM assistant_checks WHERE kind = 'remember'").get().n;
    const held = await call('POST', '/api/assistant/remember', { conversationId: C, sentence: 'I am new to statistics' });
    const before = checks();
    ok('(a line Add wrote is kept for its Undo)', copies('new to statistics') >= 1 && before >= 1, `${copies('new to statistics')} ${before}`);
    await put('user_profile', 'I study in the evenings, mostly.\nI am new to statistics');
    ok('an edit that leaves the line keeps its Undo', copies('new to statistics') >= 1);
    await put('user_profile', 'I study in the evenings, mostly.');
    ok('a line deleted in Settings is gone from what Add kept, and so is the verdict on it', copies('new to statistics') === 0 && checks() === before - 1, `${copies('new to statistics')} copies, ${checks()} verdicts of ${before}`);
    const late = await call('POST', '/api/assistant/remember/undo', { edit: held.json?.edit });
    ok('...and the card\'s Undo then finds nothing to take back', late.json?.gone === true && profile() === 'I study in the evenings, mostly.', JSON.stringify(late.json));

    // The switch.
    const shown = async () => (await call('GET', '/api/settings')).json?.remember_offers;
    const offeredNow = () => check(C, 'I am new to statistics');
    ok('offers are on until switched off', await shown() === 'true' && (await offeredNow()).verdict === 'ok', await shown());
    await put('remember_offers', 'false');
    const calls = modelCalls.length;
    const off = await offeredNow();
    const offAdd = await call('POST', '/api/assistant/remember', { conversationId: C, sentence: 'I am new to statistics' });
    ok('switched off, no sentence is checked, added or sent to a model', off.verdict === 'refused' && off.why === 'off' && offAdd.status === 409 && modelCalls.length === calls && !profile().includes('statistics'), `${JSON.stringify(off)} ${offAdd.status}`);
    db.prepare("DELETE FROM settings WHERE key = 'remember_offers'").run();
    const quietFile = join(scratch, 'quiet.mjs');
    writeFileSync(quietFile, 'export default { rememberOffers: false };\n');
    await loadExtension(quietFile);
    ok('a copy can start with the offers off, and Settings shows them off', await shown() === 'false' && (await offeredNow()).why === 'off', await shown());
    const { readSettings } = await import('../server/settingsTools.js');
    ok('...and the assistant reads them as off there', readSettings('remember-offers').context.includes('remember_offers = off'));
    await put('remember_offers', 'true');
    ok('...until the learner turns them on', await shown() === 'true' && (await offeredNow()).verdict === 'ok', await shown());
    db.prepare("DELETE FROM settings WHERE key = 'remember_offers'").run();
    await loadExtension(plainFile);
    setSetting.run('user_profile', 'I study in the evenings.');
}
const proposals = read('src/components/AssistantProposals.tsx');
ok('the card tells an Undo of a line already gone apart from a removal', /\.gone\b/.test(proposals.slice(proposals.indexOf('function RememberPreview'))));
ok('a check that could not run keeps the card; only a refusal takes it away', /why\s*!==\s*'unchecked'/.test(proposals.slice(proposals.indexOf('function RememberPreview'))));
{
    // A docked drawer stays open beside Settings: a save there must make an
    // "Already in About you" card ask again, and the card's Undo names its edit.
    const card = proposals.slice(proposals.indexOf('function RememberPreview'));
    const store = read('src/utils/aboutYou.ts');
    ok('a save of About you, or offers turned on again, makes the card ask again; Undo sends the card\'s own edit',
        /saves: s\.saves \+ 1/.test(store) && /useAboutYou\(s => s\.saves\)/.test(card)
        && /\[key, conversationId, sentence, saves, offers\]/.test(card) && /api\.undoRememberLine\(edit\)/.test(card));
}

// ---- 4. About you never reaches a grader, a verifier or a question source ------------
section('4. About you never reaches a grader, a verifier or a question source');
const { CONTRACT } = await import('../server/promptContract.js');
const judging = Object.entries(CONTRACT).filter(([, r]) => r.family === 'VERIFY' || r.family === 'GRADE');
ok(`every grader and verifier row forbids the profile (${judging.length} rows)`, judging.length >= 10 && judging.every(([, r]) => r.pieces.profile === false),
    judging.filter(([, r]) => r.pieces.profile !== false).map(([id]) => id).join(', '));
const marker = 'ZQABOUTYOU';
setSetting.run('user_profile', `${marker}: I am a nurse.`);
const course = Number(db.prepare("INSERT INTO projects (name) VALUES ('Chemistry')").run().lastInsertRowid);
const topic = Number(db.prepare("INSERT INTO nodes (project_id, parent_id, title, description, position, status) VALUES (?, NULL, 'Moles', 'What a mole is.', 0, 'not_started')").run(course).lastInsertRowid);
const pc = await import('../server/promptContext.js');
ok('control: a teaching context carries it', pc.buildNodeContext(topic).includes(marker));
ok('the answer check\'s question source does not', !pc.questionSource(topic).includes(marker));
ok('a checker\'s source does not', !pc.sourceFor(topic, { lessons: 'A lesson.', passages: 'A passage.' }).text.includes(marker));
ok('the mastery check, the quiz and placement do not', ['material.check', 'quiz.write', 'placement.write'].every(c => !pc.buildNodeContext(topic, { call: c }).includes(marker)));
const label = pc.buildNodeContext(topic).split('\n').find(l => /About the learner/.test(l)) || '';
ok('the words that hand it to a teaching model say it never softens a verdict', /never soften/i.test(label) && /verdict/i.test(label), label);
setSetting.run('user_profile', 'I study in the evenings.');

// ---- 5. the composer, the parser, the prompt, the drawer --------------------------------
section('5. the composer marks untyped text; the block, the prompt and the drawer');
const turn = async (body) => {
    const res = await fetch(`${base}/api/ai/assistant/stream`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ context: { view: 'today' }, timeZone: 'UTC', ...body }),
    });
    await res.text();
};
modelCalls.length = 0;
await turn({ message: 'My CV says: senior chemist. I want help with moles.', untyped: ['senior chemist'] });
const stored = db.prepare("SELECT untyped FROM chat_messages WHERE role = 'user' ORDER BY id DESC LIMIT 1").get();
ok('a message with pasted text keeps which text was pasted', stored?.untyped === JSON.stringify(['senior chemist']), JSON.stringify(stored));
await turn({ message: 'I know the basics', picked: true });
const tapped = db.prepare("SELECT untyped FROM chat_messages WHERE role = 'user' ORDER BY id DESC LIMIT 1").get();
ok('a tapped answer is stored as untyped, whole', tapped?.untyped === JSON.stringify(['I know the basics']), JSON.stringify(tapped));
await turn({ message: 'Plain typed words', untyped: [42, '', '   '] });
const plain = db.prepare("SELECT untyped FROM chat_messages WHERE role = 'user' ORDER BY id DESC LIMIT 1").get();
ok('a span that is not text is not kept; a message all typed says so', plain?.untyped === '[]', JSON.stringify(plain));
await turn({ message: 'I really study medicine now', untyped: ['I study medicine'] });
const edited = db.prepare("SELECT untyped FROM chat_messages WHERE role = 'user' ORDER BY id DESC LIMIT 1").get();
ok('a paste edited afterwards is still kept as untyped', edited?.untyped === JSON.stringify(['I study medicine']), JSON.stringify(edited));
// The same text pasted twice, one copy edited afterwards: the edited copy's
// words are all pasted, so nothing from either copy may be offered.
await turn({ message: 'I study physics at school. I study physics at home.', untyped: ['I study physics at school.', 'I study physics at school.'] });
const twiceRow = db.prepare("SELECT conversation_id, untyped FROM chat_messages WHERE role = 'user' ORDER BY id DESC LIMIT 1").get();
ok('a text pasted twice is kept twice', JSON.parse(twiceRow?.untyped ?? '[]').length === 2, JSON.stringify(twiceRow));
ok('pasted twice and one copy edited: nothing from it is offered', !(await offered(twiceRow.conversation_id, 'I study physics')), JSON.stringify(await check(twiceRow.conversation_id, 'I study physics')));
await turn({ message: 'A client that says nothing about typing' });
const silent = db.prepare("SELECT untyped FROM chat_messages WHERE role = 'user' ORDER BY id DESC LIMIT 1").get();
ok('a message sent without the field is not taken as typed (NULL)', silent && silent.untyped === null, JSON.stringify(silent));

const answerCall = modelCalls.find(r => r.stream) || modelCalls[modelCalls.length - 1];
const sys = (answerCall?.messages || []).find(m => m.role === 'system')?.content || '';
ok('the assistant is taught the ```remember block', sys.includes('```remember'), sys.slice(0, 120));
ok('...and to copy one stretch of what they typed, cut only at its ends', sys.includes('Copy one stretch of what they typed in this conversation word for word: you may cut words off its start or its end, never leave out, add, change or reorder a word inside it'));
ok('...and the kinds it never offers', sys.includes('Never offer an ID, account or card number, a password, an address, a phone number or an e-mail, anything about another person, a date or a deadline'));
ok('...and that About you never softens a verdict', /learnerProfile[^\n]*never soften/i.test(sys) || /About you[^\n]*never soften/i.test(sys));

modelCalls.length = 0;
setSetting.run('remember_offers', 'false');
await turn({ message: 'Another plain question' });
const quietSys = (modelCalls.find(r => r.stream)?.messages || []).find(m => m.role === 'system')?.content || '';
ok('with the offers off, the assistant is not taught the block', quietSys.length > 1000 && !quietSys.includes('```remember'), `${quietSys.length} characters`);
db.prepare("DELETE FROM settings WHERE key = 'remember_offers'").run();

const outWrites = join(scratch, 'assistantWrites.mjs');
await esbuild.build({ entryPoints: [join(ROOT, 'src/utils/assistantWrites.ts')], bundle: true, format: 'esm', platform: 'node', outfile: outWrites, logLevel: 'silent' });
const { splitWriteBlocks, writeBlocksAsText } = await import(pathToFileURL(outWrites).href);
const msg = 'Good to know.\n\n```remember\nI\'m a nurse and I did chemistry at school\n```';
const w = splitWriteBlocks(msg);
ok('a ```remember block becomes one sentence to offer, out of the prose', JSON.stringify(w.remembers) === JSON.stringify(["I'm a nurse and I did chemistry at school"]) && w.body === 'Good to know.', JSON.stringify(w));
ok('at most one a message', splitWriteBlocks('```remember\nI study law\n```\n```remember\nI study maths\n```').remembers?.length === 1);
ok('a block of several lines offers nothing', splitWriteBlocks('```remember\nI study law\nand maths\n```').remembers?.length === 0);
ok('a Copy carries the sentence', writeBlocksAsText(msg).includes("I'm a nurse and I did chemistry at school") && !writeBlocksAsText(msg).includes('```'));
ok('a conversation search reads the block as words', /'remember'/.test(read('server/chatSearch.js').match(/WRITE_FENCES = new Set\(\[[^\]]*\]/)?.[0] || ''));
const drawer = read('src/components/AssistantDrawer.tsx');
ok('the drawer says when About you is in use, with a way to edit it', /Uses About you/.test(drawer) && /\bEdit\b/.test(drawer.slice(drawer.indexOf('Uses About you') - 400, drawer.indexOf('Uses About you') + 1200)));
const handler = (name) => { const at = drawer.indexOf(`${name}={`, drawer.indexOf('ref={inputRef}')); return at < 0 ? '' : drawer.slice(at, drawer.indexOf('}}', at)); };
ok('text an Undo puts back in the composer counts as not typed', /historyUndo/.test(handler('onChange')) && /noteUntyped\(/.test(handler('onChange')), handler('onChange').slice(0, 300));
ok('the composer notes pasted text as untyped', /noteUntyped\(/.test(handler('onPaste')), handler('onPaste').slice(0, 200));
ok('...and dropped text', /noteUntyped\(/.test(handler('onDrop')), handler('onDrop').slice(0, 200));
ok('every send says what it did not type', /untyped: sentUntyped/.test(drawer) && /sentUntyped = untypedOfSend\(/.test(drawer));
const appSends = [...drawer.matchAll(/send\(tr\([^)]*\)[^)]*\)/g)].map(m => m[0]);
ok(`a starter chip is sent as not typed (${appSends.length} sends of the app's own text)`, appSends.length >= 1 && appSends.every(s => /untyped:/.test(s)), appSends.join(' | '));
ok('..."Continue generating" too', /const ask = tr\("Please continue[^"]*"\); withModel\(\(\) => send\(ask, \{ untyped: \[ask\] \}\)\)/.test(drawer));
const { untypedOfSend } = await import(pathToFileURL(outWrites).href);
ok('a send from the composer carries what the composer noted', JSON.stringify(untypedOfSend({ message: 'I said x', composer: ['x'] })) === '["x"]');
ok('a screen\'s own text (a chip) is untyped whole', JSON.stringify(untypedOfSend({ message: 'Plan my week', composer: [], given: ['Plan my week'] })) === '["Plan my week"]');
ok('a retry whose spans are lost counts as not typed at all', JSON.stringify(untypedOfSend({ message: 'Hi there', retry: true })) === '["Hi there"]');
ok('a tapped answer leaves the composer\'s notes alone (the server marks it whole)', JSON.stringify(untypedOfSend({ message: 'Yes', picked: true, composer: ['x'] })) === '[]');

server.close(); stub.close();
try { db.close(); } catch { /* closing */ }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the file a moment */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
