// tools/word-list-deck-gates.mjs — a pasted or opened word list becomes a deck.
//
// Run:  node tools/word-list-deck-gates.mjs
//
// Asserted here, with a stub model on loopback (nothing billed) and a scratch
// library:
//   1. the reader (src/utils/wordList.ts): tab, semicolon and comma lists,
//      CSV quotes, the first comma only, Anki's `#separator:` line, a header
//      row, blank lines, a line with no word, a too-long line, a duplicate
//      (named with the line it repeats), the same word with another meaning
//      kept, and the row bound reported with its count, never dropped silently;
//   2. without a model: a pasted 50-word list makes a deck project with 50
//      cards (word on the front, translation on the back, the list's own
//      example under the answer), and no task; a row with no translation makes
//      no card and is counted as waiting;
//   3. with a model: a translation and an example sentence are written only
//      after the cold card check passes them; a sentence that uses the word in
//      another sense, a sentence with no bolded word, and a translation the
//      check disputes are left out; a check that cannot be had writes nothing
//      (fails closed) and is counted; every written line names its model and
//      which fields it wrote; the learner's own sentence is never replaced;
//   4. the work left survives a restart (resumed at boot); a cancel holds it,
//      words kept, until the deck page's Continue;
//   5. the route: POST /api/decks/word-list;
//   6. a list asked for in a chat (POST /api/assistant/word-lists): the words
//      are chosen by a model, without the ones the learner has; one press
//      makes one deck; what a cancel, an outage or a restart leaves;
//   7. a deck on any subject, with photos from a stand-in archive on the
//      question or the answer: which photo is taken, what no photo or no
//      archive leaves, and its credit through a course file and Anki;
//   8. the ```words and ```deck blocks, read by the page and the server.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'word-list-deck-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${detail})`}`);
};
const done = () => {
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
};

// ---- the stub model ---------------------------------------------------------
// The TRUE meaning of each word, which the stub checker answers from. The
// writer gets some of them wrong on purpose.
const TRUTH = {
    fiets: 'bicycle', bank: 'bench', huis: 'house', kat: 'cat', hond: 'dog', boom: 'tree',
    zzz: 'sleep', vraag: 'question', hotel: 'hotel', lang: 'long', duur: 'not cheap',
};
// Decks on a subject. Peru's capital is written wrong, and so is the magpie's look.
const CAPITALS = { France: 'Paris', Spain: 'Madrid', Italy: 'Rome', Peru: 'Cusco', Chad: 'Ndjamena', Cuba: 'Havana' };
// Told apart by a sign or a letter alone, and five whose question holds the answer, in four scripts.
Object.assign(CAPITALS, { C: 'Dennis', 'C++': 'Bjarne', Мой: 'my', Мои: 'mine', 北京市: '北京', 分子DNA携带: 'DNA', 中国有23个省: '23', 서울은: '서울', हिन्दी: 'हिन्दी' }, Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`Land ${i}`, `City ${i}`])));
const LOOKS = { Blackbird: 'Black, with a yellow bill', Magpie: 'Small and wholly green' };
for (const [land, city] of Object.entries(CAPITALS)) TRUTH[`Capital of ${land}?`] = land === 'Peru' ? 'Lima' : city;
Object.assign(TRUTH, { [LOOKS.Blackbird]: 'Blackbird', [LOOKS.Magpie]: 'Siskin' });
// duur: the writer's meaning is a PART of the true one ("cheap" in "not
// cheap"), the reversal a containment match would let through.
// zzz: a wrong one, disputed; qqq: the same, in no other list of this file. hotel: a meaning spelled like its word. lang: too
// long for the cold pass, so never written.
const WRITES_TRANSLATION = { zzz: 'banana', qqq: 'banana', vraag: 'question', hotel: 'hotel', lang: 'a word that is said about a long thing', duur: 'cheap' };
// The word a check prompt asks about, in each of the shapes the module sends.
const askedWord = (text) => /form of "([^"]+)"/.exec(text)?.[1] ?? /^the word "([^"]+)"$/.exec(text)?.[1] ?? text.replace(/ \(.*\)$/, '').trim();
let checkerDown = false;
// Only the pass that shows no pool fails: the pool pass alone still answers.
let freePassDown = false;
// When set: the words the pass with no pool answers; it says nothing about the rest.
let freePassOnly = null;
// When set: every sentence the writer sends has no bolded word (unusable).
let unusableExamples = false;
// Called on every writing call (a test deletes a deck mid-run with it).
let onWrite = null;
// The words the chooser answers with, by round (the last one repeats); null = the call fails.
let chooses = [[]];
let onChoose = null; // called on every choosing call
// A model that is away: a status the app does not ask again on, so no run sits out the pauses between retries.
const DOWN = 403;
let garbledPicks = 0; // how many of the next photo picks come back as no JSON
let chooseFrom = 0;
const prompts = { write: [], check: [], arbiter: [], choose: [], pick: [] };
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        // The catalogue says the model takes images, and it can hardly see the raven.
        if (/\/endpoints$/.test(req.url)) { res.end('{"data":{"architecture":{"input_modalities":["text","image"]}}}'); return; }
        const msgs = (() => { try { return JSON.parse(body).messages || []; } catch { return []; } })();
        const system = msgs.find(m => m.role === 'system')?.content || '';
        const user = msgs.find(m => m.role === 'user')?.content || '';
        let content;
        if (Array.isArray(user)) content = `{"ok": ${!/Raven/.test(JSON.stringify(user.filter(p => p.type === 'text')))}}`;
        else if (/choose the words of a vocabulary list/.test(system)) {
            const words = chooses[Math.min(prompts.choose.length - chooseFrom, chooses.length - 1)];
            prompts.choose.push({ system, user });
            if (onChoose?.(res) === 'held') return;
            if (!words) { res.writeHead(DOWN); res.end('{"error":{"message":"stub: no model"}}'); return; }
            content = JSON.stringify({ words });
        } else if (/choose what the flashcards of a deck are about/.test(system)) {
            prompts.choose.push({ system, user });
            content = JSON.stringify({ things: chooses[0] });
        } else if (/pick photos for a lesson/.test(system)) {
            prompts.pick.push(user);
            content = garbledPicks-- > 0 ? 'I cannot help with that.' : JSON.stringify({ picks: [...user.matchAll(/^EXAMPLE (\d+)/gm)].map(m => ({ example: Number(m[1]), candidates: [1] })) });
        } else if (/one flashcard for each numbered|the answer side of each flashcard/.test(system)) {
            // A photo's card gets the line on how to tell the thing, any other a question.
            prompts.write.push({ system, user });
            content = JSON.stringify({ items: [...user.matchAll(/^(\d+)\. ([^(\n]+)/gm)].map(([, n, name]) => (/answer side/.test(system)
                ? { n: Number(n), note: LOOKS[name.trim()] ?? `It is a ${name.trim()}` } : { n: Number(n), question: `Capital of ${name.trim()}?`, answer: CAPITALS[name.trim()] })) });
        } else if (/study a vocabulary list/.test(system)) {
            prompts.write.push({ system, user });
            onWrite?.();
            const items = [];
            for (const m of user.matchAll(/^(\d+)\. (.+?)(?: = (.+)| \(translate\))$/gm)) {
                const [, n, word] = m;
                const item = { n: Number(n) };
                if (!m[3]) item.translation = WRITES_TRANSLATION[word] ?? TRUTH[word] ?? 'thing';
                if (/"example"/.test(system)) item.example = unusableExamples ? `Ik zie de ${word} vandaag.` // no bold: unusable
                    : word === 'boom' ? 'Er staat een boom in de tuin.' // no bold: unusable
                    : word === 'bank' ? 'Ik zet geld op de **bank**.' // the other sense
                        : `Ik zie de **${word}** vandaag.`;
                items.push(item);
            }
            content = JSON.stringify({ items });
        } else if (/checking a practice drill/.test(system)) {
            if (checkerDown || (freePassDown && !/POOL/.test(user))) { res.writeHead(DOWN); res.end('{"error":{"message":"stub: checker down"}}'); return; }
            prompts.check.push({ system, user });
            const answers = [];
            for (const m of user.matchAll(/^(\d+)\. (.+)$/gm)) {
                const text = m[2];
                const word = askedWord(text);
                if (freePassOnly && !/POOL/.test(user) && !freePassOnly.has(word)) continue;
                // A sentence about money uses "bank" as the institution.
                const answer = /geld op de \*\*bank\*\*/.test(text) ? 'financial institution' : (TRUTH[word] ?? 'thing');
                answers.push({ n: Number(m[1]), answer });
            }
            content = JSON.stringify({ answers });
        } else if (/settling disagreements/.test(system)) {
            prompts.arbiter.push({ system, user });
            const verdicts = [];
            for (const m of user.matchAll(/^(\d+)\. (.+)\n\s+A: (.+)\n\s+B: (.+)$/gm)) {
                const [, n, prompt, a, b] = m;
                const right = /geld op de \*\*bank\*\*/.test(prompt) ? 'financial institution'
                    : TRUTH[askedWord(prompt)];
                verdicts.push({ n: Number(n), correct: a === right ? 'A' : b === right ? 'B' : 'neither' });
            }
            content = JSON.stringify({ verdicts });
        } else {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end('{"error":{"message":"stub: not part of this gate"}}');
            return;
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

const root = new URL('../', import.meta.url);
let reader, deck, db;
try {
    reader = await import(new URL('src/utils/wordList.ts', root).href);
    ({ default: db } = await import(new URL('server/database.js', root).href));
    deck = await import(new URL('server/wordListDeck.js', root).href);
} catch (err) {
    check('the word-list reader and deck module load', false, err.message);
    done();
}
const setAi = (on) => db.prepare("INSERT INTO settings (key, value) VALUES ('ai_enabled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(on ? 'true' : 'false');

// ---------------------------------------------------------------------------
console.log('\n--- 1. the reader ---');
const { parseWordList, WORD_LIST_MAX_ROWS } = reader;
const rowsOf = (t) => parseWordList(t).rows.map(r => [r.word, r.translation, r.example]);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
check('tab: word, translation, example', same(rowsOf('huis\thouse\tHet huis is groot.'), [['huis', 'house', 'Het huis is groot.']]));
check('semicolon: a comma in the translation stays', same(rowsOf('huis;house, home\nkat;cat'), [['huis', 'house, home', ''], ['kat', 'cat', '']]));
check('comma: only the first comma splits', same(rowsOf('huis,house, home\nkat,cat'), [['huis', 'house, home', ''], ['kat', 'cat', '']]));
check('CSV quotes and a doubled quote', same(rowsOf('"huis, het",house\n"zeggen","to say ""hi"""'), [['huis, het', 'house', ''], ['zeggen', 'to say "hi"', '']]));
check('one word per line, blank lines skipped, CRLF and a BOM', same(rowsOf('\uFEFFhuis\r\n\r\n  kat  \r\n'), [['huis', '', ''], ['kat', '', '']]));
check('a separator inside a quoted field does not decide the list\'s separator',
    same(rowsOf('"huis","house; home"\n"kat","cat"'), [['huis', 'house; home', ''], ['kat', 'cat', '']]));
check("Anki's #separator:space splits at the space",
    same(rowsOf('#separator:space\nhuis house'), [['huis', 'house', '']]));
check('...an indented line or a doubled space is no empty field',
    same(rowsOf('#separator:space\n  huis house\nkat  cat'), [['huis', 'house', ''], ['kat', 'cat', '']]));
check('...and the spaces inside a quoted field are kept',
    same(rowsOf('#separator:space\n"ice  cream" ijs'), [['ice  cream', 'ijs', '']]), JSON.stringify(rowsOf('#separator:space\n"ice  cream" ijs')));
check('one meaning written "house; home" in a comma list does not make it a semicolon list',
    same(rowsOf('huis,house; home\nkat,cat'), [['huis', 'house; home', ''], ['kat', 'cat', '']]), JSON.stringify(rowsOf('huis,house; home\nkat,cat')));
check('a one-column list of quoted words reads them without their quotes',
    same(rowsOf('"huis, het"\n"kat, de"'), [['huis, het', '', ''], ['kat, de', '', '']]));
check("Anki's #separator line is obeyed and # lines are skipped",
    same(rowsOf('#separator:semicolon\n#html:false\nhuis;house,home'), [['huis', 'house,home', '']]));
check("Anki's tags column is not read as an example sentence",
    same(rowsOf('#separator:tab\n#html:false\n#tags column:3\nhuis\thouse\tnoun A1'), [['huis', 'house', '']]));
check("...nor its id column as the word",
    same(rowsOf('#separator:tab\n#guid column:1\nf8Kq2*x\thuis\thouse\tHet huis is groot.'), [['huis', 'house', 'Het huis is groot.']]));
check('a # line below the first word is a word, not a skipped comment',
    same(rowsOf('#separator:semicolon\nhuis;house\n#hashtag;hashtag'), [['huis', 'house', ''], ['#hashtag', 'hashtag', '']]));
const header = parseWordList('Word;Translation\nhuis;house');
check('a header row is reported, not made a card', same(header.rows.map(r => r.word), ['huis']) && header.problems[0]?.reason === 'header');
const odd = parseWordList(`huis;house\n;house\n${'x'.repeat(201)};long\nhuis;house\nbank;bench\nbank;bank (money)`);
check('a line with no word is reported', odd.problems.some(p => p.reason === 'no-word' && p.line === 2));
check('a too-long word is reported', odd.problems.some(p => p.reason === 'too-long' && p.line === 3));
check('a duplicate is reported with the line it repeats', odd.problems.some(p => p.reason === 'duplicate' && p.line === 4 && p.firstLine === 1));
check('the same word with another meaning is two cards', odd.rows.filter(r => r.word === 'bank').length === 2);
const big = parseWordList(Array.from({ length: WORD_LIST_MAX_ROWS + 7 }, (_, i) => `w${i};t${i}`).join('\n'));
check(`the row bound (${WORD_LIST_MAX_ROWS}) is reported with what it left out`,
    big.rows.length === WORD_LIST_MAX_ROWS && big.overLimit === 7 && big.problems.some(p => p.reason === 'over-limit'));

// ---------------------------------------------------------------------------
console.log('\n--- 2. without a model ---');
setAi(false);
const fifty = Array.from({ length: 50 }, (_, i) => `woord${i + 1};word ${i + 1}${i === 0 ? ';Dit is woord een.' : ''}`).join('\n');
const made = deck.createWordListDeck({ name: 'Fifty words', text: `${fifty}\nzonder` });
const project = db.prepare('SELECT kind, name FROM projects WHERE id = ?').get(made.projectId);
const cards = db.prepare('SELECT f.front, f.back, f.extra, f.generated_by FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ? ORDER BY f.id').all(made.projectId);
check('a pasted 50-word list makes a deck project', project?.kind === 'deck' && project?.name === 'Fifty words');
check('...with 50 cards, word on the front and translation on the back',
    cards.length === 50 && made.cards === 50 && cards[0].front === 'woord1' && cards[0].back === 'word 1' && cards[49].front === 'woord50');
check("...the list's own example under the answer, and no model stamp on the learner's words",
    cards[0].extra === 'Dit is woord een.' && cards.every(c => c.generated_by === null));
check('a row with no translation makes no card and is counted as waiting', made.waitingTranslation === 1 && !cards.some(c => c.front === 'zonder'));
check('no task starts without a model', deck.startWordListWork(made.projectId) === null);
{
    // The "lines left out" count, from what this list holds and nothing else:
    // 1 column-titles line, 250 lines with no word (more than the 200 the
    // problem list shows), 1 repeated row, and 5 rows past the 5,000-row limit.
    const noWord = Array.from({ length: 250 }, (_, i) => `;meaning ${i}`);
    const words = Array.from({ length: 5005 }, (_, i) => `w${i};t${i}`);
    // w0;t0 comes first on its own, so the w0;t0 that opens `words` is the repeat,
    // and w0..w5004 are 5,005 different rows: 5 past the limit.
    const text = ['Word;Translation', ...noWord, 'w0;t0', ...words].join('\n');
    const capped = deck.createWordListDeck({ name: 'Past the limit', text, examples: false });
    check('lines left out = 1 title line + 250 with no word + 1 repeat + 5 past the limit = 257',
        capped.skipped === 257 && capped.cards === 5000, JSON.stringify({ skipped: capped.skipped, cards: capped.cards }));
    const few = deck.createWordListDeck({ name: 'Two left out', text: 'huis;house\n;house\nkat;cat\nhuis;house', examples: false });
    check('...and with no limit reached, only the problem lines (2)', few.skipped === 2 && few.cards === 2, JSON.stringify(few.skipped));
}

// ---------------------------------------------------------------------------
console.log('\n--- 3. with a model ---');
setAi(true);
const list = deck.createWordListDeck({
    name: 'Mixed', wordLanguage: 'nl', translateTo: 'en',
    text: 'fiets;bicycle\nbank;bench\nboom;tree\nkat;cat;De kat slaapt.\nzzz\nvraag',
});
check('three cards need a sentence, two words a translation', list.waitingExample === 3 && list.waitingTranslation === 2, JSON.stringify(list));
const result = await deck.runWordListWork(list.projectId);
const byFront = Object.fromEntries(db.prepare('SELECT f.front, f.back, f.extra, f.generated_by FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ?').all(list.projectId).map(c => [c.front, c]));
check('a checked sentence is written under the answer, without its bold marks', byFront.fiets?.extra === 'Ik zie de fiets vandaag.', byFront.fiets?.extra);
check('...and names its model and that it wrote the sentence only',
    (() => { try { const g = JSON.parse(byFront.fiets.generated_by); return g.model === 'stub-model' && same(g.fields, ['extra']); } catch { return false; } })());
check('a sentence using the word in another sense is left out', byFront.bank && byFront.bank.extra === null && byFront.bank.generated_by === null);
check('a sentence with no bolded word is never written', byFront.boom && byFront.boom.extra === null);
check("the learner's own sentence is kept", byFront.kat?.extra === 'De kat slaapt.');
check('a written translation that passes the check makes a card', byFront.vraag?.back === 'question'
    && (() => { try { return JSON.parse(byFront.vraag.generated_by).fields.includes('back'); } catch { return false; } })());
check('a translation the check disputes makes no card', !byFront.zzz && result.translationsLeftOut === 1, JSON.stringify(result));
const zzzLeft = () => JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'word_list_pending_' || (SELECT uuid FROM projects WHERE id = ?)").pluck().get(list.projectId) || '{"items":[]}').items;
check("...but the learner's word is kept for the next run, not dropped",
    result.waiting === 1 && same(zzzLeft().map(i => [i.word, i.runs, !!i.parked]), [['zzz', 1, false]]), JSON.stringify(zzzLeft()));
check('the writing call lists each word with its meaning, or asks for one',
    prompts.write.length > 0 && /1\. fiets = bicycle/.test(prompts.write[0].user) && /zzz \(translate\)/.test(prompts.write[0].user));
check('the translation check ran its pool pass',
    prompts.check.some(p => /POOL/.test(p.user) && /words and their meaning/.test(p.user)));
check('only that word waits once the work is done', deck.pendingCount(list.projectId) === 1);
// The boom sentence came back unusable each round: retried, then counted.
check('an example sentence with no usable result is retried, then given up and counted', result.unchecked === 1, JSON.stringify(result));
await deck.runWordListWork(list.projectId);
await deck.runWordListWork(list.projectId);
check(`after ${deck.MAX_RUNS} runs the word is parked: still kept, no longer asked for`,
    same(zzzLeft().map(i => [i.word, i.runs, !!i.parked]), [['zzz', deck.MAX_RUNS, true]]) && deck.startWordListWork(list.projectId) === null,
    JSON.stringify(zzzLeft()));
check('...and the deck page is told it waits for the learner',
    same(deck.wordListStatus(list.projectId), { words: 1, sentences: 0, running: false, held: true }), JSON.stringify(deck.wordListStatus(list.projectId)));
deck.continueWordList(list.projectId);
check('Continue asks for a parked word again, its runs counted from zero',
    deck.wordListStatus(list.projectId)?.running === true && !zzzLeft().some(i => i.parked || i.runs), JSON.stringify(zzzLeft()));
{
    const { listTasks } = await import(new URL('server/tasks.js', root).href);
    for (let i = 0; i < 200 && listTasks().some(t => ['queued', 'running'].includes(t.status)); i++) await new Promise(r => setTimeout(r, 50));
}

// No language named: the check still never reads a cognate as an echo.
const auto = deck.createWordListDeck({ name: 'Automatic', text: 'hotel\nlang\nhuis\nhuis;house\nfiets;a bicycle, which has two wheels and pedals' });
const writesBeforeAuto = prompts.write.length;
const rAuto = await deck.runWordListWork(auto.projectId);
const autoCards = db.prepare('SELECT f.front, f.back, f.extra FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ? ORDER BY f.id').all(auto.projectId);
check('a meaning spelled like its word ("hotel") passes and makes a card',
    autoCards.some(c => c.front === 'hotel' && c.back === 'hotel'), JSON.stringify(autoCards));
check('a written meaning too long for the cold pass is never written', !autoCards.some(c => c.front === 'lang'), JSON.stringify(autoCards));
check('the same word and meaning twice in a list makes one card', autoCards.filter(c => c.front === 'huis').length === 1, JSON.stringify(autoCards));
check('a sentence for a meaning too long to check is left out, not retried',
    autoCards.find(c => c.front === 'fiets')?.extra === null && rAuto.examplesLeftOut >= 1
    && prompts.write.slice(writesBeforeAuto).filter(p => /fiets = a bicycle/.test(p.user)).length === 1, JSON.stringify(rAuto));

checkerDown = true;
const closed = deck.createWordListDeck({ name: 'Checker down', text: 'huis;house\nhond;dog\nvraag' });
const r2 = await deck.runWordListWork(closed.projectId);
const closedCards = db.prepare('SELECT f.front, f.extra FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ?').all(closed.projectId);
check('with no check to be had, no sentence is written (fails closed)', closedCards.every(c => c.extra === null), JSON.stringify(closedCards));
check('...and no unchecked translation makes a card', !closedCards.some(c => c.front === 'vraag'));
check("...the two sentences are counted and wait with the learner's word for the next run or a Continue",
    r2.unchecked === 2 && r2.waiting === 3 && deck.pendingCount(closed.projectId) === 3, JSON.stringify(r2));
checkerDown = false;

// Mixed rounds: the first sentence finds the checker down, the later ones come
// back unusable. The check never judged it, so the sentence still waits.
{
    let writes = 0;
    checkerDown = true;
    onWrite = () => { if (++writes === 2) { checkerDown = false; unusableExamples = true; } };
    const mixed = deck.createWordListDeck({ name: 'Down, then unusable', text: 'huis;house' });
    const rMixed = await deck.runWordListWork(mixed.projectId);
    onWrite = null;
    checkerDown = false;
    unusableExamples = false;
    check('a sentence the check could not judge once still waits, though later rounds came back unusable',
        writes >= 2 && rMixed.unchecked === 1 && rMixed.waiting === 1 && deck.pendingCount(mixed.projectId) === 1,
        JSON.stringify({ writes, rMixed }));
}

// One pass of the two failing is not a check: nothing it alone passed is written.
freePassDown = true;
const half = deck.createWordListDeck({ name: 'Half a check', text: 'huis;house\nkat' });
const r3 = await deck.runWordListWork(half.projectId);
const halfCards = db.prepare('SELECT f.front, f.extra FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ?').all(half.projectId);
check('with one of the two check passes down, no sentence and no written meaning goes in',
    halfCards.length === 1 && halfCards[0].extra === null && r3.waiting === 2, JSON.stringify({ halfCards, r3 }));
freePassDown = false;

// Both passes ran, but each answered a different word: no word had its two verdicts.
freePassOnly = new Set(['hond']);
const split = deck.createWordListDeck({ name: 'Split check', text: 'kat\nhond', examples: false });
await deck.runWordListWork(split.projectId);
const splitCards = db.prepare('SELECT f.front FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ?').pluck().all(split.projectId);
check('a meaning only one of the two passes answered is not written', !splitCards.includes('kat') && splitCards.includes('hond'), JSON.stringify(splitCards));
freePassOnly = null;

// The checker's "not cheap" contains the writer's "cheap": a reversal, sent to
// the second look, which keeps it out.
const reversal = deck.createWordListDeck({ name: 'Reversal', text: 'duur', examples: false });
await deck.runWordListWork(reversal.projectId);
const revCards = db.prepare('SELECT f.back FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ?').pluck().all(reversal.projectId);
check('a meaning the check answers the opposite of is not written', !revCards.includes('cheap'), JSON.stringify(revCards));

// The same word twice, once with its meaning and once with only a sentence:
// the sentence reaches the one card.
const dupSentence = deck.createWordListDeck({ name: 'Sentence twin', text: 'kat;cat\nkat;;De kat slaapt.', examples: false });
await deck.runWordListWork(dupSentence.projectId);
const twinCards = db.prepare('SELECT f.front, f.extra FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ?').all(dupSentence.projectId);
check("a duplicate row's own sentence goes on the card that had none",
    twinCards.length === 1 && twinCards[0].extra === 'De kat slaapt.', JSON.stringify(twinCards));

// The learner edits a card's meaning before its sentence is written: the
// sentence, checked against the old meaning, is not put beside the new one.
const edited = deck.createWordListDeck({ name: 'Edited back', text: 'huis;house' });
db.prepare("UPDATE flashcards SET back = 'home' WHERE node_id IN (SELECT id FROM nodes WHERE project_id = ?)").run(edited.projectId);
await deck.runWordListWork(edited.projectId);
const editedCard = db.prepare('SELECT f.back, f.extra FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ?').get(edited.projectId);
check('a sentence for a meaning the learner changed meanwhile is not written', editedCard.back === 'home' && editedCard.extra === null, JSON.stringify(editedCard));

check('a sentence in a script with no spaces between words is usable', !!deck.usableExample('毎朝**猫**に餌をやる。'));
check('...a bare bolded word still is not', deck.usableExample('**猫**') === null && deck.usableExample('**kat** slaapt') === null);

// The cards and the row of work left are one write: a failed row write
// leaves no card, so the next run cannot write one twice.
const twice = deck.createWordListDeck({ name: 'One write', text: 'huis\nkat', examples: false });
db.exec(`CREATE TEMP TRIGGER wl_no_ins BEFORE INSERT ON settings WHEN NEW.key LIKE 'word!_list!_pending!_%' ESCAPE '!' BEGIN SELECT RAISE(ABORT, 'row write failed'); END;
    CREATE TEMP TRIGGER wl_no_upd BEFORE UPDATE ON settings WHEN NEW.key LIKE 'word!_list!_pending!_%' ESCAPE '!' BEGIN SELECT RAISE(ABORT, 'row write failed'); END;
    CREATE TEMP TRIGGER wl_no_del BEFORE DELETE ON settings WHEN OLD.key LIKE 'word!_list!_pending!_%' ESCAPE '!' BEGIN SELECT RAISE(ABORT, 'row write failed'); END;`);
let threw = false;
try { await deck.runWordListWork(twice.projectId); } catch { threw = true; }
db.exec('DROP TRIGGER wl_no_ins; DROP TRIGGER wl_no_upd; DROP TRIGGER wl_no_del;');
const cardsOf = (id) => db.prepare('SELECT f.front FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ? ORDER BY f.front').pluck().all(id);
check('with sentences switched off, the writing call asks for none',
    prompts.write.length > 0 && !/"example"/.test(prompts.write.at(-1).system) && /translation/.test(prompts.write.at(-1).system));
check('a failed write of the work left writes no card either', threw && cardsOf(twice.projectId).length === 0, JSON.stringify(cardsOf(twice.projectId)));
await deck.runWordListWork(twice.projectId);
check('...and the next run writes each card once', same(cardsOf(twice.projectId), ['huis', 'kat']), JSON.stringify(cardsOf(twice.projectId)));

// A deck deleted while the model works costs no more calls.
const doomed = deck.createWordListDeck({ name: 'Deleted', text: Array.from({ length: 45 }, (_, i) => `d${i}`).join('\n'), examples: false });
const writesBefore = prompts.write.length;
const checksBefore = prompts.check.length;
onWrite = () => { db.prepare("UPDATE projects SET deleted_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(doomed.projectId); };
await deck.runWordListWork(doomed.projectId);
onWrite = null;
check('a deck deleted mid-run stops the run after the batch in flight', prompts.write.length - writesBefore === 1, `${prompts.write.length - writesBefore} writing calls`);
check('...and asks for no check of what that call wrote', prompts.check.length === checksBefore, `${prompts.check.length - checksBefore} check calls`);

// ---------------------------------------------------------------------------
console.log('\n--- 4. restart and cancel ---');
const later = deck.createWordListDeck({ name: 'Later', text: 'huis;house\nkat;cat' });
check('the work left is kept on disk per deck', deck.pendingCount(later.projectId) === 2);
const resumed = deck.resumeWordListWork();
check('boot resumes it as a task', resumed >= 1 && deck.wordListStatus(later.projectId)?.running === true);
const { listTasks, cancelTask } = await import(new URL('server/tasks.js', root).href);
const waitIdle = async () => { for (let i = 0; i < 1200 && listTasks().some(t => ['queued', 'running'].includes(t.status)); i++) await new Promise(r => setTimeout(r, 50)); };
await waitIdle();
check('...and finishes it', deck.pendingCount(later.projectId) === 0
    && db.prepare("SELECT COUNT(*) AS n FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ? AND f.extra IS NOT NULL").get(later.projectId).n === 2);
// Words with no meaning live only in the row: a cancel must not lose them.
const cancelled = deck.createWordListDeck({ name: 'Cancelled', text: Array.from({ length: 60 }, (_, i) => `w${i}`).join('\n') });
const writesBeforeCancel = prompts.write.length;
const task = deck.startWordListWork(cancelled.projectId);
cancelTask(task.id);
await waitIdle();
const cardsMade = (id) => db.prepare('SELECT COUNT(*) FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ?').pluck().get(id);
check('a cancel keeps every word: the ones not yet cards wait in the deck',
    deck.pendingCount(cancelled.projectId) + cardsMade(cancelled.projectId) === 60 && deck.pendingCount(cancelled.projectId) > 0,
    `${deck.pendingCount(cancelled.projectId)} waiting, ${cardsMade(cancelled.projectId)} cards`);
check('...stops the work: at most the call in flight', prompts.write.length - writesBeforeCancel <= 1, `${prompts.write.length - writesBeforeCancel} writing calls`);
deck.resumeWordListWork();
check('...and holds it: neither a start nor a boot resumes it',
    deck.wordListStatus(cancelled.projectId)?.held === true && deck.startWordListWork(cancelled.projectId) === null
    && deck.wordListStatus(cancelled.projectId)?.running === false);
await waitIdle();

// Cancelled while still queued behind another task: the same hold.
const { createTask } = await import(new URL('server/tasks.js', root).href);
let release;
const blocker = createTask({ kind: 'flashcards', label: 'blocker', origin: { surface: 'app' }, run: () => new Promise(r => { release = r; }) }).task;
const queuedDeck = deck.createWordListDeck({ name: 'Queued', text: 'huis\nkat', examples: false });
const queuedTask = deck.startWordListWork(queuedDeck.projectId);
const wasQueued = queuedTask?.status === 'queued';
cancelTask(queuedTask.id);
// The blocker's run starts on a later tick: wait for it before letting it go.
for (let i = 0; i < 100 && !release; i++) await new Promise(r => setTimeout(r, 10));
release({});
await waitIdle();
check('a cancel before the run started holds the words the same way',
    wasQueued && blocker.status !== 'queued' && deck.pendingCount(queuedDeck.projectId) === 2 && deck.wordListStatus(queuedDeck.projectId)?.held === true,
    JSON.stringify({ wasQueued, status: deck.wordListStatus(queuedDeck.projectId) }));

// ---------------------------------------------------------------------------
console.log('\n--- 5. the route ---');
const { createApp } = await import(new URL('server/app.js', root).href);
const server = createServer(createApp());
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (method, path, body) => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
};
setAi(false);
const posted = await call('POST', '/api/decks/word-list', { name: 'Posted', text: fifty, translateTo: 'nl' });
check('POST makes the deck and says no model work started', posted.status === 200 && posted.body.cards === 50 && posted.body.modelWork === false, JSON.stringify(posted.body).slice(0, 200));
const empty = await call('POST', '/api/decks/word-list', { text: '\n\n#only a comment\n' });
check('an empty list is refused in words', empty.status === 400 && /no words/i.test(empty.body?.error || empty.body?.message || ''), JSON.stringify(empty.body));
const badLang = await call('POST', '/api/decks/word-list', { text: 'a;b', translateTo: 'xx-nope' });
check('an unknown language is refused', badLang.status === 400);

// Words that waited for a model: connecting one starts them, without a restart.
const waiting = await call('POST', '/api/decks/word-list', { name: 'Waiting', text: 'huis;house\nkat', examples: false });
check('...a word with no meaning waits while there is no model', waiting.body?.waitingTranslation === 1 && deck.pendingCount(waiting.body.projectId) === 1);
const dump = await call('GET', '/api/settings');
check('...and its queue is not sent with every settings load', dump.status === 200 && 'ai_enabled' in dump.body
    && !Object.keys(dump.body).some(k => k.startsWith(deck.PENDING_PREFIX)));
const turnedOn = await call('PUT', '/api/settings/ai_enabled', { value: 'true' });
// The resume is debounced: wait for its effect, not for a fixed time.
for (let i = 0; i < 200 && deck.pendingCount(waiting.body.projectId) !== 0; i++) await new Promise(r => setTimeout(r, 50));
await waitIdle();
check('turning the model on writes the words that waited, with no restart',
    turnedOn.status === 200 && deck.pendingCount(waiting.body.projectId) === 0
    && db.prepare('SELECT f.back FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ? AND f.front = ?').pluck().get(waiting.body.projectId, 'kat') === 'cat',
    JSON.stringify(turnedOn));
const held = await call('GET', `/api/projects/${cancelled.projectId}/deck`);
check('the deck page reads what still waits, and that it is held',
    held.status === 200 && held.body?.wordList?.held === true && held.body.wordList.words === deck.pendingCount(cancelled.projectId), JSON.stringify(held.body?.wordList));
const plain = await call('GET', `/api/projects/${later.projectId}/deck`);
check('...and a deck with nothing waiting carries no such line', plain.status === 200 && !('wordList' in plain.body));
const rowKey = `${deck.PENDING_PREFIX}${db.prepare('SELECT uuid FROM projects WHERE id = ?').pluck().get(cancelled.projectId)}`;
const forged = await call('PUT', `/api/settings/${rowKey}`, { value: '{"v":1,"items":[]}' });
check('a client cannot write the work-left row', forged.status === 403 && deck.pendingCount(cancelled.projectId) > 0, String(forged.status));
setAi(false);
const noModel = await call('POST', `/api/projects/${cancelled.projectId}/deck/word-list/continue`);
check('Continue with no model is refused in words, the words kept', noModel.status === 409 && deck.wordListStatus(cancelled.projectId)?.held === true, JSON.stringify(noModel.body));
setAi(true);
const cont = await call('POST', `/api/projects/${cancelled.projectId}/deck/word-list/continue`);
for (let i = 0; i < 200 && deck.pendingCount(cancelled.projectId) !== 0; i++) await new Promise(r => setTimeout(r, 50));
await waitIdle();
check('Continue writes every word that waited', cont.status === 200 && !!cont.body?.taskId && deck.pendingCount(cancelled.projectId) === 0 && cardsMade(cancelled.projectId) === 60,
    `${cont.status} ${deck.pendingCount(cancelled.projectId)} waiting, ${cardsMade(cancelled.projectId)} cards`);
const none = await call('POST', `/api/projects/${later.projectId}/deck/word-list/continue`);
check('...and on a deck with nothing waiting it is a 404', none.status === 404);

// ---------------------------------------------------------------------------
console.log('\n--- 6. a list asked for in a chat ---');
const { setPhotoFetchForTest } = await import(new URL('server/topicPhotos.js', root).href); setPhotoFetchForTest(async () => Response.json({})); // an asked list looks for recordings: never the real archive
const { WORD_ASK_MAX } = reader;
const { softDelete } = await import(new URL('server/softDelete.js', root).href);
const setWords = (...rounds) => { chooses = rounds; chooseFrom = prompts.choose.length; };
const projects = () => db.prepare('SELECT COUNT(*) FROM live_projects projects').pluck().get();
const isLive = (id) => !!db.prepare('SELECT 1 FROM live_projects projects WHERE id = ?').get(id);
const frontsOf = (id) => db.prepare('SELECT f.front FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ? ORDER BY f.id').pluck().all(id);
let press = 0;
const ask = (over = {}) => call('POST', '/api/assistant/word-lists', { name: 'In the kitchen', about: 'words for cooking at home, level A2', count: 5, wordLanguage: 'nl', translateTo: 'en', source: `${9000 + press++}:words:0`, ...over });
const listOf = async (source) => (await call('GET', `/api/assistant/edits?source=${encodeURIComponent(source)}`)).body?.edit;

// What the learner has: a Dutch deck, one card the other way round, and a word still waiting in another list.
const mine = deck.createWordListDeck({ name: 'Mine', wordLanguage: 'nl', text: 'de lepel;spoon\nknife;het mes', examples: false });
setAi(false);
deck.createWordListDeck({ name: 'Mine, waiting', wordLanguage: 'nl', text: 'vork', examples: false });
const projectsBefore = projects();
const refused = await ask();
check('with no model connected the press is refused in words and makes nothing', refused.status === 409 && !!refused.body?.messageKey && projects() === projectsBefore, JSON.stringify(refused));
setAi(true);
const badLanguages = [await ask({ wordLanguage: 'klingon' }), await ask({ wordLanguage: '' })];
check('...and so is a language the app does not know, or none', badLanguages.every(r => r.status === 400) && projects() === projectsBefore, JSON.stringify(badLanguages));

const { ownedWords, wordKey } = await import(new URL('server/wordChoice.js', root).href);
for (const card of [['de ui、het ei，de kaas؛ de melk، de thee', 'food', null], ['de tandem', 'de bagagedrager', '{}']]) db.prepare('INSERT INTO flashcards (node_id, front, back, covers) VALUES ((SELECT id FROM nodes WHERE project_id = ? LIMIT 1), ?, ?, ?)').run(mine.projectId, ...card);
check('a card that lists its words with the commas of another script holds each of them, and a covered picture its part, not its heading', ['ui', 'ei', 'kaas', 'melk', 'thee', 'bagagedrager'].every(w => ownedWords('nl').has(w)) && !ownedWords('nl').has('tandem'), [...ownedWords('nl')].join('|'));
check('a Hebrew word is one word whichever hyphen it is written with, and with its vowel signs', wordKey('\u05D1\u05D9\u05EA\u05BE\u05E1\u05E4\u05E8', 'he') === wordKey('\u05D1\u05D9\u05EA-\u05E1\u05E4\u05E8', 'he') && wordKey('\u05E9\u05C1\u05B8\u05DC\u05D5\u05B9\u05DD', 'he') === wordKey('\u05E9\u05DC\u05D5\u05DD', 'he'));
setWords(['het mes', 'Lepel', 'de vork', 'de pan', 'de pan', 'pan', '**het bord**', 'het glas (glazen)', '', 7, 'de kom', 'zout', 'peper', 'olie']);
const src1 = '9500:words:0';
const [first, again] = await Promise.all([ask({ source: src1 }), ask({ source: src1 })]);
const kitchen = first.body?.projectId;
check('one press makes one deck, with its task', first.status === 200 && first.body.existed === false && !!first.body.taskId && projects() === projectsBefore + 1, JSON.stringify(first.body));
check('a second press at the same time finds that deck', again.status === 200 && again.body.existed === true && again.body.projectId === kitchen, JSON.stringify(again.body));
check('the task names the assistant as its place and the deck as its name',
    listTasks().some(t => t.id === first.body.taskId && t.label === 'In the kitchen' && t.origin?.surface === 'assistant' && t.kind === 'flashcards'), JSON.stringify(listTasks().find(t => t.id === first.body.taskId)));
await waitIdle();
check('the deck holds the asked number of new words: none the learner has on either side of a card or waiting in a list, none twice, written plainly',
    same(frontsOf(kitchen), ['de pan', 'het bord', 'het glas', 'de kom', 'zout']), JSON.stringify(frontsOf(kitchen)));
check('...as a deck in the language of its words, with nothing left to do',
    same(db.prepare('SELECT kind, learning_language FROM projects WHERE id = ?').get(kitchen), { kind: 'deck', learning_language: 'nl' }) && deck.wordListStatus(kitchen) === null);
check('...and every card names the model that wrote it', db.prepare('SELECT COUNT(*) FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ? AND f.generated_by IS NULL').pluck().get(kitchen) === 0);
const writtenFields = (raw) => JSON.parse(raw ?? '{}').fields;
check('...the word itself too, and the deck the one that named it', writtenFields(db.prepare('SELECT f.generated_by FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = ? LIMIT 1').pluck().get(kitchen))?.includes('front')
    && same(writtenFields(db.prepare('SELECT generated_by FROM projects WHERE id = ?').pluck().get(kitchen)), ['name']));
check('what the list is for reaches the model that chooses and the one that gives the meanings',
    /cooking at home/.test(prompts.choose.at(-1).user) && /cooking at home/.test(prompts.write.at(-1).user) && /cooking at home/.test(prompts.check.at(-1).user + prompts.check.at(-1).system),
    JSON.stringify([prompts.choose.at(-1).user, prompts.write.at(-1).user, prompts.check.at(-1).user]));
const seenAgain = await listOf(src1);
check('a conversation read again finds the deck and its cards', seenAgain?.kind === 'word_list' && seenAgain.targetId === kitchen
    && same(seenAgain.list, { live: true, cards: 5, words: 0, running: false, held: false, choosing: false }), JSON.stringify(seenAgain));

softDelete('projects', kitchen);
check('...and that it was deleted since', (await listOf(src1))?.list?.live === false);
setWords(['de ketel']);
const remade = await ask({ source: src1, count: 1 });
await waitIdle();
check('a deleted deck can be made again from the same proposal', remade.body?.existed === false && same(frontsOf(remade.body.projectId), ['de ketel']), JSON.stringify(remade.body));

setWords(Array.from({ length: 150 }, (_, i) => `keukenwoord${'abcdefghij'[i % 10]}${'abcdefghijklmnop'[Math.floor(i / 10)]}`));
const large = await ask({ count: 5000 });
await waitIdle();
check(`a list is never longer than ${WORD_ASK_MAX} words, whatever was asked`, frontsOf(large.body.projectId).length === WORD_ASK_MAX && WORD_ASK_MAX === 100, String(frontsOf(large.body.projectId).length));

setWords(['de lepel', 'het mes'], ['de rasp', 'de zeef']);
const rounds = await ask({ count: 2 });
await waitIdle();
check('when the first words are ones the learner has, it asks for others and names those', same(frontsOf(rounds.body.projectId), ['de rasp', 'de zeef'])
    && /lepel/.test(prompts.choose.at(-1).user) && /mes/.test(prompts.choose.at(-1).user), JSON.stringify(frontsOf(rounds.body.projectId)));

setWords(['de rolmops', 'de lepel'], null);
const cutShort = await ask({ count: 2 });
await waitIdle();
check('words chosen before the model went away still become the deck', same(frontsOf(cutShort.body.projectId), ['de rolmops']) && deck.wordListStatus(cutShort.body.projectId) === null, JSON.stringify(frontsOf(cutShort.body.projectId)));

setWords(['de lepel', 'het mes']);
const beforeOwned = projects();
const owned = await ask({ count: 2 });
await waitIdle();
const ownedTask = listTasks().find(t => t.id === owned.body?.taskId);
check('a list with only words the learner has leaves no deck, and the task says why', projects() === beforeOwned && ownedTask?.status === 'error' && !!ownedTask.errorKey, JSON.stringify(ownedTask));
check('...and the card in the chat can say so too', same((await listOf(`${9000 + press - 1}:words:0`))?.list?.ended, 'owned'));
check('...not among the recently deleted ones either', db.prepare('SELECT deleted_by FROM projects WHERE id = ?').pluck().get(owned.body.projectId) === 'app');

setWords(['qqq', 'de garde']);
const oneBad = await ask({ count: 2 });
await waitIdle();
check('a chosen word whose meaning is disputed is left out, not kept waiting', same(frontsOf(oneBad.body.projectId), ['de garde']) && deck.wordListStatus(oneBad.body.projectId) === null, JSON.stringify(deck.wordListStatus(oneBad.body.projectId)));
setWords(['qqq']);
const beforeBad = projects();
const allBad = await ask({ count: 1 });
await waitIdle();
check('...and when that leaves no card at all, no deck stays', projects() === beforeBad && listTasks().find(t => t.id === allBad.body.taskId)?.status === 'error'
    && (await listOf(`${9000 + press - 1}:words:0`))?.list?.ended === 'none');

// What the learner put in a deck being made keeps it, whatever becomes of its
// words. `touch` runs while the first call for the words is out.
const touchWhileChoosing = async (words, touch) => {
    onChoose = () => {
        onChoose = null;
        const id = db.prepare('SELECT MAX(id) FROM projects').pluck().get();
        touch(id, db.prepare('SELECT id FROM nodes WHERE project_id = ?').pluck().get(id));
    };
    setWords(words);
    const asked = await ask({ count: words.length });
    await waitIdle();
    return asked.body.projectId;
};
const puts = {
    'a link': (id, root) => db.prepare("INSERT INTO resources (node_id, title, url, type) VALUES (?, 'x', 'https://example.com', 'article')").run(root),
    'a note': (id, root) => db.prepare("INSERT INTO nodes (project_id, parent_id, title, is_note) VALUES (?, ?, 'mine', 1)").run(id, root),
    'a text on its topic': (id, root) => db.prepare("INSERT INTO documents (node_id, title, content, file_type) VALUES (?, 'x', 'mine', 'text')").run(root),
    'notes on it': (id, root) => db.prepare("UPDATE nodes SET notes = 'mine' WHERE id = ?").run(root), 'a topic they renamed': (id, root) => db.prepare("UPDATE nodes SET title = 'Mine' WHERE id = ?").run(root),
    'a name they gave it': (id) => db.prepare("UPDATE projects SET name = 'Mine now' WHERE id = ?").run(id),
    'a description': (id) => db.prepare("UPDATE projects SET description = 'for the holiday' WHERE id = ?").run(id),
    'a date': (id) => db.prepare("UPDATE projects SET deadline = '2027-09-01' WHERE id = ?").run(id),
    'a card they deleted since': (id, root) => softDelete('flashcards', Number(db.prepare("INSERT INTO flashcards (node_id, front, back) VALUES (?, 'eigen', 'own')").run(root).lastInsertRowid)),
};
for (const [what, put] of Object.entries(puts)) {
    const id = await touchWhileChoosing(['qqq'], put);
    const left = deck.wordListStatus(id);
    check(`a deck that holds ${what} stays, though no word got a meaning: held, and its task says why`, isLive(id) && left?.choosing === true && left.held === true
        && listTasks().find(t => t.projectId === id)?.errorKey === 'Nothing came back that could be used. The deck stays, because you put something in it.', JSON.stringify(left));
}
const secondTry = await touchWhileChoosing(['qqq'], puts['a link']);
setWords(['de soeplepel']);
await call('POST', `/api/projects/${secondTry}/deck/word-list/continue`);
await waitIdle();
check('...and Continue asks for its words again', same(frontsOf(secondTry), ['de soeplepel']) && deck.wordListStatus(secondTry) === null, JSON.stringify(frontsOf(secondTry)));
// Stages made for words that all failed go with them, but not one the learner used.
const allDisputed = Array.from({ length: 60 }, (_, i) => `qqq ${'abcdefghij'[i % 10]}${'abcdef'[Math.floor(i / 10)]}`);
for (const w of allDisputed) { WRITES_TRANSLATION[w] = WRITES_TRANSLATION.qqq; TRUTH[w] = TRUTH.qqq; }
const staged = await touchWhileChoosing(allDisputed, puts['a link']);
const stagesOf = (id) => db.prepare('SELECT title FROM live_nodes n WHERE project_id = ? AND parent_id IS NOT NULL ORDER BY id').pluck().all(id);
check('...and none of the stages made for them stays empty', deck.wordListStatus(staged)?.held === true && same(stagesOf(staged), []), JSON.stringify([deck.wordListStatus(staged), stagesOf(staged)]));
// ...and one that holds a card they deleted since: it can come back only there.
const usedStage = deck.createAskedDeck({ name: 'Stages', count: 1, wordLanguage: 'nl' }).projectId;
const stageRow = JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(`${deck.PENDING_PREFIX}${db.prepare('SELECT uuid FROM projects WHERE id = ?').pluck().get(usedStage)}`));
const [usedPart, ...otherParts] = ['used', 'described', 'filed', 'empty'].map(title => Number(db.prepare('INSERT INTO nodes (project_id, parent_id, title) VALUES (?, ?, ?)').run(usedStage, parseInt(stageRow.parts[0], 10), title).lastInsertRowid));
db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify({ ...stageRow, parts: [...stageRow.parts, ...[usedPart, ...otherParts].map((id, i) => `${id}\n${['used', 'described', 'filed', 'empty'][i]}\n`)] }), `${deck.PENDING_PREFIX}${db.prepare('SELECT uuid FROM projects WHERE id = ?').pluck().get(usedStage)}`);
softDelete('flashcards', Number(db.prepare("INSERT INTO flashcards (node_id, front, back) VALUES (?, 'eigen', 'own')").run(usedPart).lastInsertRowid));
db.prepare("UPDATE nodes SET description = 'mine' WHERE id = ?").run(otherParts[0]); puts['a text on its topic'](usedStage, otherParts[1]); setWords(['qqq']);
deck.startWordListWork(usedStage);
await waitIdle();
check('a stage with a card they deleted since, their description or a text stays with the deck, the empty one goes', same(stagesOf(usedStage), ['used', 'described', 'filed']), JSON.stringify(stagesOf(usedStage)));
// A card of the learner's own that a model wrote is not one of the list's.
const theirCard = await touchWhileChoosing(['qqq'], (id, root) => db.prepare("INSERT INTO flashcards (node_id, front, back, generated_by) VALUES (?, 'eigen', 'own', '{}')").run(root));
check('...and a card the assistant added there is not taken for one of the list', deck.wordListStatus(theirCard)?.held === true && deck.wordListStatus(theirCard).choosing === true, JSON.stringify(deck.wordListStatus(theirCard)));
// Deleted while the words were chosen, then brought back: nothing failed.
const broughtBack = await touchWhileChoosing(['de deegroller'], (id) => softDelete('projects', id));
db.prepare('UPDATE projects SET deleted_at = NULL, deleted_by = NULL WHERE id = ?').run(broughtBack);
check('a deck deleted while its words are chosen waits when it is brought back', deck.wordListStatus(broughtBack)?.held === true && deck.wordListStatus(broughtBack).choosing === true, JSON.stringify(deck.wordListStatus(broughtBack)));
// Another list took the same word while this one was being chosen.
const lateTwin = await touchWhileChoosing(['de theepot', 'de pollepel'], () => deck.createWordListDeck({ name: 'Meanwhile', wordLanguage: 'nl', text: 'de theepot;teapot', examples: false }));
check('a word another list took meanwhile is left out', same(frontsOf(lateTwin), ['de pollepel']), JSON.stringify(frontsOf(lateTwin)));
const keptOwned = await touchWhileChoosing(['de lepel'], puts['a link']);
check('...and though the learner has every word: held, its words not chosen', listTasks().find(t => t.projectId === keptOwned)?.errorKey?.startsWith('You already have every word') && isLive(keptOwned) && deck.wordListStatus(keptOwned)?.choosing === true && deck.wordListStatus(keptOwned).held === true);
const untouched = await touchWhileChoosing(['qqq'], () => { });
check('...and one with nothing of theirs in it goes', !isLive(untouched));
const chooseBefore = prompts.choose.length;
const goneMid = await touchWhileChoosing(['de lepel'], (id) => softDelete('projects', id));
check('a deck deleted while its words are chosen asks for no more of them', !isLive(goneMid) && prompts.choose.length === chooseBefore + 1, `${prompts.choose.length - chooseBefore} calls`);
checkerDown = true;
setWords(['de spatel']);
const unjudged = await ask({ count: 1 });
await waitIdle();
check('a chosen word nothing could check waits for the next run', deck.wordListStatus(unjudged.body.projectId)?.words === 1 && frontsOf(unjudged.body.projectId).length === 0, JSON.stringify(deck.wordListStatus(unjudged.body.projectId)));
checkerDown = false;

// The model is away: the deck and the wish stay, and a start or Continue goes on.
setWords(null);
const away = await ask({ source: '9600:words:0', count: 1 });
await waitIdle();
const awayId = away.body.projectId;
const awayPage = await call('GET', `/api/projects/${awayId}/deck`);
check('with the model away the deck stays and says its words are not chosen yet',
    isLive(awayId) && awayPage.body?.wordList?.choosing === true && awayPage.body.wordList.running === false && (await listOf('9600:words:0'))?.list?.choosing === true, JSON.stringify(awayPage.body?.wordList));
const { loadProjectSummaries } = await import(new URL('server/projectSummary.js', root).href);
const waits = (id) => loadProjectSummaries().find(p => p.id === id)?.list_waiting;
check('...and the course list says it waits, so it opens as a deck', waits(awayId) === 1 && waits(mine.projectId) === 0);
setWords(['de deegrol']);
check('a restart has it next, so it is not called failed meanwhile', (deck.scheduleWordListResume({ delay: 0 }), deck.wordListStatus(awayId).running === true));
await new Promise(r => setTimeout(r, 60)); await waitIdle();
check('...and makes its cards', same(frontsOf(awayId), ['de deegrol']) && deck.wordListStatus(awayId) === null);
setWords(null);
const away2 = await ask({ count: 1 });
await waitIdle();
setWords(['de vergiet']);
const goOn = await call('POST', `/api/projects/${away2.body.projectId}/deck/word-list/continue`);
await waitIdle();
check('...and the failed run is no longer listed as failed', !listTasks().some(t => t.projectId === away2.body.projectId && t.status === 'error'));
check('Continue on the deck page does the same', goOn.status === 200 && !!goOn.body.taskId && same(frontsOf(away2.body.projectId), ['de vergiet']), JSON.stringify(goOn));

// A cancel while the words are being chosen: there is nothing to keep.
const cancelWhileChoosing = async (touch) => { // `touch` runs just before the cancel
    let held;
    onChoose = (res) => { held = res; return 'held'; };
    const asked = await ask({ count: 1 });
    for (let i = 0; i < 200 && !held; i++) await new Promise(r => setTimeout(r, 25));
    touch?.(asked.body.projectId);
    cancelTask(asked.body.taskId);
    onChoose = null;
    await waitIdle();
    held?.destroy();
    return asked.body.projectId;
};
setWords(['de schaal']);
const dropped = await cancelWhileChoosing();
check('a cancel while the words are chosen leaves no deck', !isLive(dropped) && deck.wordListStatus(dropped) === null
    && JSON.parse(db.prepare("SELECT after FROM assistant_edits WHERE kind = 'word_list' AND target_id = ?").pluck().get(dropped)).ended === 'stopped');
const touched = await cancelWhileChoosing((id) => db.prepare('INSERT INTO flashcards (node_id, front, back) VALUES ((SELECT id FROM nodes WHERE project_id = ?), ?, ?)').run(id, 'eigen', 'own'));
check('...unless the learner put something in it: then it stays, held', isLive(touched) && same(frontsOf(touched), ['eigen']) && deck.wordListStatus(touched)?.held === true, JSON.stringify(deck.wordListStatus(touched)));
const deletedFirst = await cancelWhileChoosing((id) => softDelete('projects', id));
db.prepare('UPDATE projects SET deleted_at = NULL, deleted_by = NULL WHERE id = ?').run(deletedFirst);
check('...and one deleted before the cancel still knows its wish when it is restored', deck.wordListStatus(deletedFirst)?.choosing === true && deck.wordListStatus(deletedFirst).held === true, JSON.stringify(deck.wordListStatus(deletedFirst)));

let releaseAsk;
createTask({ kind: 'flashcards', label: 'blocker', origin: { surface: 'app' }, run: () => new Promise(r => { releaseAsk = r; }) });
const queuedAsk = await ask({ count: 1 });
cancelTask(queuedAsk.body.taskId);
for (let i = 0; i < 100 && !releaseAsk; i++) await new Promise(r => setTimeout(r, 10));
releaseAsk({});
await waitIdle();
check('a cancel before the run started leaves no deck either', !isLive(queuedAsk.body.projectId));

// ---------------------------------------------------------------------------
console.log('\n--- 7. a deck on any subject ---');
// The archive: what it says of its photo of each thing. It files the wren's search under another bird.
const FILES = { 'Turdus merula': 'Turdus merula male.jpg', 'Pica pica': 'Pica pica in Utrecht.jpg', 'Troglodytes troglodytes': 'Garden bird.jpg', 'Corvus corax': 'Corvus corax.jpg', France: 'France, Paris.jpg', Spain: 'Spain, Madrid.jpg' };
let archive = 'up', searches = [], onSearch = null, text = (value) => ({ value });
const SPOKEN = { 'Nl-raam.ogg': ['cc0', 'Ann Lee'], 'Nl-dak.ogg': ['cc-by-sa-4.0', 'Ann Lee'], 'Nl-zolder.ogg': ['gfdl', 'Ann Lee'], 'LL-Q7411 (nld)-Bo Ek-trap.wav': ['cc0', 'Speaker: Bo Ek Recorder: Bo Ek'], 'LL-Q7411 (nld)-Bo Ek-boter-stroop.wav': ['cc0', 'Bo Ek'], 'Nl-kelder.ogg': ['cc0', 'Ann Lee', 9], 'Nl-vloer.ogg': ['cc0', 'Ann Lee'] }; // recordings: under the usual file name, or Lingua Libre's
function recordings(u) {
    const word = /intitle:"([^"]+)"$/.exec(u.searchParams.get('gsrsearch') ?? '')?.[1];
    searches.push(word ?? u.searchParams.get('titles')), onSearch?.();
    const titles = word ? Object.keys(SPOKEN).filter(t => t.startsWith('LL-') && t.endsWith(`${word}.wav`)) : u.searchParams.get('titles').split('|').map(t => t.slice(5)).filter(t => SPOKEN[t]);
    return Response.json({ query: { pages: titles.map(t => ({ title: `File:${t}`, videoinfo: [{ ...(u.searchParams.get('viprop').includes('size') && { duration: SPOKEN[t][2] ?? 1.2 }), descriptionurl: `https://commons.wikimedia.org/wiki/File:${t.replace(/ /g, '_')}`, mime: 'audio/wav',
        derivatives: [{ type: 'audio/mpeg', src: `https://upload.wikimedia.org/wikipedia/commons/transcoded/a/ab/x/x.mp3?f=${encodeURIComponent(t)}` }],
        extmetadata: { License: text(SPOKEN[t][0]), Artist: text(SPOKEN[t][1]) } }] })) } });
}
setPhotoFetchForTest(async (url) => {
    const u = new URL(url);
    if (archive === 'away') throw new Error('offline');
    if (u.pathname.endsWith('.mp3')) return new Response(Buffer.from(`ID3${u.search}`.padEnd(64, ' ')), { headers: { 'content-type': 'audio/mpeg' } });
    if (u.searchParams.has('titles') || u.searchParams.get('gsrsearch')?.startsWith('filetype:audio')) return recordings(u);
    if (u.hostname !== 'commons.wikimedia.org') return new Response(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 0x11, 8, 2, 0x58, 3, 0xc0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]), Buffer.from(u.pathname)]), { headers: { 'content-type': 'image/jpeg' } });
    const byTitle = u.searchParams.has('gpssearch');
    const q = (u.searchParams.get('gpssearch') ?? u.searchParams.get('gsrsearch')).replace(/ filetype:.*$/, ''), file = FILES[q]?.replace(/ /g, '_');
    searches.push(q);
    if (archive === 'refuses') return Response.json({ error: { code: 'cirrussearch-regex-syntax-error' } });
    if (archive === 'full' && (!byTitle || q === 'Pica pica')) return Response.json({ error: { code: 'cirrussearch-too-busy-error' } });
    return Response.json({ query: { pages: file ? [{ title: `File:${FILES[q]}`, index: 1, imageinfo: [{
        url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${file}`, descriptionurl: `https://commons.wikimedia.org/wiki/File:${file}`,
        thumburl: `https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/${file}/960px-${file}`, thumbwidth: 960, thumbheight: 600, width: 1600, height: 1000, mime: 'image/jpeg',
        extmetadata: { LicenseShortName: text('CC BY-SA 4.0'), License: text('cc-by-sa-4.0'), LicenseUrl: text('https://creativecommons.org/licenses/by-sa/4.0'), Artist: text('Ann Lee'), ImageDescription: text('A photo'), Categories: text('Birds') },
    }] }] : [] } });
});
const askDeck = async (things, over = {}) => {
    setWords(things); searches = [];
    const res = await ask({ subject: true, name: 'Capitals', about: 'capitals of the world', wordLanguage: 'nl', count: things.length, ...over });
    await waitIdle();
    return res.body?.projectId;
};
const askWords = (name, ...words) => askDeck(words, { subject: undefined, about: undefined, name });
const named = (...names) => names.map(name => ({ name }));
const cardsIn = (id) => db.prepare('SELECT f.front, f.back, f.extra, f.media, f.generated_by FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ? ORDER BY f.id').all(id)
    .map(c => ({ ...c, media: JSON.parse(c.media ?? 'null') }));
const capitals = await askDeck(named('France', 'Peru', 'Spain', 'Italy'), { count: 2 });
check('a deck with no photos is the asked number of checked questions, a wrong answer left out and the spare things gone, and asks the archive nothing',
    same(cardsIn(capitals).map(c => [c.front, c.back, c.media]), [['Capital of France?', 'Paris', null], ['Capital of Spain?', 'Madrid', null]]) && deck.wordListStatus(capitals) === null && !searches.length, JSON.stringify(cardsIn(capitals)));
check('...is a deck in the language of its cards that teaches no language', same(db.prepare('SELECT kind, learning_language, content_language FROM projects WHERE id = ?').get(capitals), { kind: 'deck', learning_language: null, content_language: 'en' }));
const more = await askDeck(named('Chad', 'Cuba'), { besides: capitals });
check('...and another beside it is told what the first one asks', /Capital of France\? = Paris/.test(prompts.choose.at(-1).user) && cardsIn(more).length === 2, prompts.choose.at(-1).user);

const signs = await askDeck(named('C', 'C++', 'Мой', 'Мои', '北京市', '分子DNA携带', '中国有23个省', '서울은', 'हिन्दी'));
check('...names that differ by a sign or a letter are two cards, and a question that holds its answer is none, in a script with no spaces too', same(cardsIn(signs).map(c => c.back), ['Dennis', 'Bjarne', 'my', 'mine']), JSON.stringify(cardsIn(signs)));

const BIRDS = [{ name: 'Blackbird', search: 'Turdus merula' }, { name: 'Magpie', search: 'Pica pica' }, { name: 'Wren', search: 'Troglodytes troglodytes' }];
const birds = await askDeck(BIRDS, { name: 'Birds', pictures: 'front' });
const credit = { author: 'Ann Lee', licence: 'CC BY-SA 4.0', licenceUrl: 'https://creativecommons.org/licenses/by-sa/4.0', sourceUrl: 'https://commons.wikimedia.org/wiki/File:Turdus_merula_male.jpg' };
const [blackbird, magpie] = cardsIn(birds);
check('a photo as the question: nothing else on the front, the name behind it with the credit', blackbird?.front === '' && blackbird.back === 'Blackbird' && blackbird.media.front[0].prompt === true && !blackbird.media.front[0].credit && same(blackbird.media.back[0].credit, credit), JSON.stringify(blackbird));
check('...a photo the archive does not name as the thing is not even offered, and its card is left out', cardsIn(birds).length === 2 && searches.includes('Troglodytes troglodytes') && !prompts.pick.some(p => /Garden bird/.test(p)) && deck.wordListStatus(birds) === null, JSON.stringify(cardsIn(birds)));
check('...the line on how to tell it only when the check names the thing from it', blackbird?.extra === LOOKS.Blackbird && magpie?.extra === null, JSON.stringify([blackbird?.extra, magpie?.extra]));
const unseen = await askDeck([BIRDS[0], { name: 'Raven', search: 'Corvus corax' }], { name: 'Birds', pictures: 'front' });
check('...and a photo the model looks at and can hardly see the thing in is left out as well', same(cardsIn(unseen).map(c => c.back), ['Blackbird']) && deck.wordListStatus(unseen) === null, JSON.stringify(cardsIn(unseen)));
const beside = await askDeck(named('France', 'Italy'), { pictures: 'back' });
const [france, italy] = cardsIn(beside);
check('a photo on the answer: the checked question with the photo behind it, and with none found the card stays text', france?.front === 'Capital of France?' && france.media?.front.length === 0 && !!france.media.back[0].credit && france.media.back[0].alt === 'France'
    && italy?.back === 'Rome' && italy.media === null && deck.wordListStatus(beside) === null, JSON.stringify([france, italy]));
const many = await askDeck(named('France', ...Array.from({ length: 24 }, (_, i) => `Land ${i}`)), { count: 20, pictures: 'back' });
check('...also when the first batch makes every card that was asked for', cardsIn(many).length === 20 && !!cardsIn(many)[0].media && deck.wordListStatus(many) === null, JSON.stringify(deck.wordListStatus(many)));
garbledPicks = 2;
const unread = await askDeck(BIRDS.slice(0, 2), { name: 'Birds', pictures: 'front' });
check('a photo pick that cannot be read is asked again, and is not taken for no photo', cardsIn(unread).length === 2, JSON.stringify([cardsIn(unread), garbledPicks]));
archive = 'refuses';
const unasked = await askDeck(named('Spain'), { pictures: 'back' });
check('a search the archive refuses is not the archive being away', !/did not answer/.test(listTasks().find(t => t.projectId === unasked)?.errorKey ?? ''), JSON.stringify(listTasks()[0]));

archive = 'away';
const waitingBack = await askDeck(named('Spain'), { pictures: 'back' });
const waitingFront = await askDeck(BIRDS.slice(0, 2), { name: 'Birds', pictures: 'front' });
const waits2 = [waitingBack, waitingFront].map(id => ({ cards: cardsIn(id).length, photos: deck.wordListStatus(id)?.photos, words: deck.wordListStatus(id)?.words }));
check('with the archive away the text cards are there, every photo waits, and the task says who did not answer', same(waits2, [{ cards: 1, photos: 1, words: 0 }, { cards: 0, photos: 2, words: 2 }])
    && listTasks().filter(t => [waitingBack, waitingFront].includes(t.projectId)).every(t => /^Wikimedia Commons did not answer/.test(t.errorKey)), JSON.stringify(waits2));
archive = 'full';
const crowded = await askDeck(BIRDS.slice(0, 2), { name: 'Birds', pictures: 'front' });
check('a search the archive is too full for is asked another way, and costs one photo and not the deck', same(cardsIn(crowded).map(c => c.back), ['Blackbird']) && deck.wordListStatus(crowded)?.photos === 1, JSON.stringify([cardsIn(crowded), deck.wordListStatus(crowded), searches]));
archive = 'up';
for (const id of [waitingBack, waitingFront]) { await call('POST', `/api/projects/${id}/deck/word-list/continue`); await waitIdle(); }
check('...and Continue brings them, on the cards that were there', cardsIn(waitingBack).length === 1 && !!cardsIn(waitingBack)[0].media && cardsIn(waitingFront).length === 2 && [waitingBack, waitingFront].every(id => deck.wordListStatus(id) === null));

const carry = async (from, to, field, source = birds, media = null) => {
    const body = new FormData();
    body.append(field, new Blob([await (await fetch(`${base}/api/export/${source}/${from}`)).arrayBuffer()]), `birds.${from}`);
    const got = await (await fetch(`${base}${to}`, { method: 'POST', body })).json();
    const id = got.stagingId ? (await call('POST', '/api/import/anki/commit', { stagingId: got.stagingId })).body?.projectId : got.projectId ?? got.id;
    return media ? db.prepare(media).pluck().all(id).map(m => JSON.parse(m ?? 'null')) : cardsIn(id).map(c => [c.front, c.back, c.media?.back.map(m => m.credit)]);
};
const kept = [['', 'Blackbird', [credit]], ['', 'Magpie', [cardsIn(birds)[1]?.media.back[0].credit]]];
for (const [what, ...way] of [['a course file', 'bundle', '/api/import/bundle', 'bundle'], ['Anki and back', 'anki', '/api/import/anki/inspect', 'deck']]) {
    const there = await carry(...way);
    check(`who made a photo goes along through ${what}, and is no words on the card`, same(there, kept), JSON.stringify(there));
}
const wrongPhoto = `card:${db.prepare('SELECT f.id FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ? LIMIT 1').pluck().get(waitingFront)}`;
const reported = await call('POST', '/api/item-reports', { ref: wrongPhoto, reason: 'wrong', surface: 'review' });
check('a wrong photo is reported and its card goes, with no new version offered: it has no words to write again', reported.status === 201 && cardsIn(waitingFront).length === 1 && reported.body.report.canRewrite === false, JSON.stringify(reported.body));

// ---- a deck of words: what each line says, and a person's recording of a single word ----
const sayOf = (id) => db.prepare('SELECT f.front, f.say, f.media FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ? ORDER BY f.id').all(id)
    .map(c => ({ front: c.front, say: JSON.parse(c.say ?? 'null')?.map(m => m.text) ?? null, clips: JSON.parse(c.media ?? 'null')?.front.map(m => [m.kind, m.at, m.say, m.credit?.author]) ?? null }));
const spoken = await askWords('Table', 'het dak', 'de trap', 'de zolder', 'stroop', 'tot ziens', 'de kelder');
const clip = (front, word, who) => [['audio', front, word, who]];
const [dak, trap, zolder, stroop, ziens, kelder] = sayOf(spoken);
check('every card of an asked list marks what it says: the word, and its example sentence', sayOf(spoken).every(c => c.say?.length === 2 && c.say[0] === c.front && c.say[1].includes(c.front)), JSON.stringify(sayOf(spoken)));
check('a single word gets a person\'s recording of it, its article left out: by its usual file name, or else from Lingua Libre', same(dak.clips, clip('het dak', 'dak', 'Ann Lee')) && same(trap.clips, clip('de trap', 'trap', 'Bo Ek')), JSON.stringify([dak, trap]));
check('...none under a licence the app does not take, none of another word that ends alike, none longer than a word takes, none asked for two words', !zolder.clips && !stroop.clips && !kelder.clips && !ziens.clips && !searches.some(q => /ziens/.test(q)), JSON.stringify([zolder, stroop, kelder, ziens, searches]));
const carriedSay = await carry('anki', '/api/import/anki/inspect', 'deck', spoken, 'SELECT f.media FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ? ORDER BY f.id');
check('...and who spoke, the licence and the page go along through Anki and back', same(carriedSay.map(m => m?.front[0]?.credit), db.prepare('SELECT f.media FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ? ORDER BY f.id').pluck().all(spoken).map(m => JSON.parse(m ?? 'null')?.front[0].credit)), JSON.stringify(carriedSay));
for (const [was, now] of [['het dak', 'dak'], ['de trap', 'de ladder'], ['dak', '']]) await call('PUT', `/api/ai/flashcards/${db.prepare('SELECT f.id FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ? AND f.front = ?').pluck().get(spoken, was)}`, { front: now });
check('a corrected word loses the recording of the old one, and keeps it where the word is the same or the sound becomes the question', same(sayOf(spoken).slice(0, 2).map(c => c.clips), [clip('', 'dak', 'Ann Lee'), null]), JSON.stringify(sayOf(spoken).slice(0, 2)));
onSearch = () => { if (searches.length > 1) throw new Error('timed out'); };
check('a search that gets no answer keeps the recordings found before it', same(sayOf(await askWords('Half', 'het raam', 'de deur')).map(c => c.clips), [clip('het raam', 'raam', 'Ann Lee'), null]), JSON.stringify(searches));
onSearch = () => db.prepare('UPDATE projects SET deleted_at = ? WHERE id = (SELECT MAX(id) FROM projects)').run(new Date().toISOString());
await askWords('Gone', 'de stoel', 'de tafel', 'de kast');
check('a deck deleted while recordings are looked for asks for nothing more', searches.length === 1 && !(onSearch = null), JSON.stringify(searches));
searches = [];
const pasted = deck.createWordListDeck({ name: 'Pasted', wordLanguage: 'nl', text: 'het huis (the house)\thouse\tHet huis is groot (big).', examples: false });
check('a pasted list marks the learned words only, and asks the archive nothing', same(sayOf(pasted.projectId), [{ front: 'het huis (the house)', say: ['het huis', 'Het huis is groot .'.replace(' .', '.')], clips: null }]) && !searches.length, JSON.stringify(sayOf(pasted.projectId)));
archive = 'away';
const unheard = await askWords('Lamp', 'de lamp');
check('with the archive away the words are written all the same, with no recording', same(sayOf(unheard).map(c => [c.front, c.clips]), [['de lamp', null]]) && deck.wordListStatus(unheard) === null, JSON.stringify(sayOf(unheard)));
archive = 'up';
const stopped = deck.createAskedDeck({ name: 'Stopped', count: 30, translateTo: 'en', pictures: 'back' }).projectId;
const row = (pictures) => db.prepare("UPDATE settings SET value = ? WHERE key = 'word_list_pending_' || (SELECT uuid FROM projects WHERE id = ?)")
    .run(JSON.stringify({ subject: true, pictures, want: 30, made: 1, paused: true, items: [{ cardId: 1, word: 'a' }, { cardId: null, word: 'b' }] }), stopped) && deck.wordListStatus(stopped);
check('a stopped deck says which cards wait for a photo and which are not written: two counts with photos on the answer, one with a photo as the question',
    same([row('back'), row('front')].map(s => [s.photos, s.unwritten]), [[1, 1], [2, 0]]), JSON.stringify([row('back'), row('front')]));
// ---- a server with a voice (the `speech` hook) reads the lines no recording says ----
const voiceFile = join(scratch, 'voice.mjs');
writeFileSync(voiceFile, "export default { speech: async (texts, language) => (globalThis.spoken.push([language, ...texts]), globalThis.mute ? null : texts.map(t => Buffer.from(`ID3${t}`.padEnd(64, ' ')))) };\n");
const ext = await import(new URL('server/extension.js', root).href);
await ext.loadExtension(voiceFile);
globalThis.spoken = [];
const clipsOf = (id) => db.prepare('SELECT f.media FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ? ORDER BY f.id').pluck().all(id)
    .map(m => ['front', 'back'].flatMap(side => (JSON.parse(m ?? 'null')?.[side] ?? []).map(c => [side, c.at, c.name.startsWith('voice-nl-') ? 'voice' : 'person'])));
const voiced = await askWords('Voiced', 'de vloer');
const example = sayOf(voiced)[0].say[1];
const line = db.prepare('SELECT f.id, f.extra FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ?').get(voiced);
check('a server voice reads only the lines with no recording, and each clip sits beside its line', same(globalThis.spoken, [['nl', example]]) && same(clipsOf(voiced)[0].map(c => [c[0], c[2]]), [['front', 'person'], ['back', 'voice']]), JSON.stringify([globalThis.spoken, clipsOf(voiced)]));
check('...travels through Anki with its line', (await carry('anki', '/api/import/anki/inspect', 'deck', voiced, 'SELECT f.media FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id WHERE n.project_id = ? ORDER BY f.id'))[0].back[0].at === clipsOf(voiced)[0][1][1]);
await call('PUT', `/api/ai/flashcards/${line.id}`, { extra: `${line.extra} Nu.` });
check('...and goes when its line is edited, the recording staying', same(clipsOf(voiced)[0].map(c => c[2]), ['person']), JSON.stringify(clipsOf(voiced)));
db.prepare("UPDATE flashcards SET media = json_insert(media, '$.front[#]', json_object('kind', 'audio', 'name', 'voice-memo.mp3')) WHERE id = ?").run(line.id);
await call('PUT', `/api/ai/flashcards/${line.id}`, { extra: 'Nu niet.' });
check('a person\'s own file that happens to start with voice- stays through an edit', clipsOf(voiced)[0].length === 2, JSON.stringify(clipsOf(voiced)));
globalThis.mute = true;
check('a voice with nothing to say leaves the deck as written', same(clipsOf(await askWords('Mute', 'de gang')), [[]]));
server.close();

// ---------------------------------------------------------------------------
console.log('\n--- 8. the ```words and ```deck blocks ---');
const { build } = await import('esbuild');
const bundled = join(scratch, 'assistantWrites.mjs');
await build({ entryPoints: [fileURLToPath(new URL('src/utils/assistantWrites.ts', root))], bundle: true, format: 'esm', platform: 'node', outfile: bundled, logLevel: 'silent' });
const { splitWriteBlocks, writeBlocksAsText } = await import(pathToFileURL(bundled).href);
const { pageDraws } = await import(new URL('server/drawnBlocks.js', root).href);
const { boxesIn } = await import(new URL('server/changeClaims.js', root).href);
const block = (lines) => `Here is a list to check.\n\n\`\`\`words\n${lines.join('\n')}\n\`\`\``;
const FULL = ['name: Kitchen words', 'about: cooking at home, level A2', 'words in: nl', 'meaning in: en', 'count: 40'];
const read = (lines) => splitWriteBlocks(block(lines)).wordLists;
check('a whole block is one proposal and leaves the answer', same(read(FULL), [{ name: 'Kitchen words', about: 'cooking at home, level A2', wordLanguage: 'nl', translateTo: 'en', count: 40 }])
    && splitWriteBlocks(block(FULL)).body === 'Here is a list to check.', JSON.stringify(read(FULL)));
check('a language may be named instead of coded', read(['name: A', 'words in: Dutch', 'meaning in: Nederlands'])[0]?.wordLanguage === 'nl' && read(['name: A', 'words in: Dutch', 'meaning in: українська'])[0]?.translateTo === 'uk');
check('with no number it is 30, and never over the most a list holds', read(FULL.slice(0, 4))[0]?.count === 30 && read([...FULL.slice(0, 4), 'count: 500'])[0]?.count === WORD_ASK_MAX && read([...FULL.slice(0, 4), 'count: 0'])[0]?.count === 30);
check('with no language for the meanings the page decides', read(['name: A', 'words in: nl'])[0]?.translateTo === null);
check('only one list a message', splitWriteBlocks(`${block(FULL)}\n\n${block(FULL)}`).wordLists.length === 1);
check('a copied answer says what was proposed', /Kitchen words/.test(writeBlocksAsText(block(FULL))) && !/```/.test(writeBlocksAsText(block(FULL))));
const shapes = [FULL, ['name: A', 'words in: xx'], ['name: A'], ['words in: nl'], ['about: only this', 'words in: nl'], ['name: A', 'words in: nl (Dutch)'], []];
check('the server and the page agree on what is drawn', shapes.every(s => pageDraws('words', s.join('\n')) === (read(s).length === 1)) && boxesIn(block(FULL)).length === 1,
    JSON.stringify(shapes.map(s => [pageDraws('words', s.join('\n')), read(s).length])));
const deckBlock = (lines) => block(lines).replace('```words', '```deck');
const readDeck = (...lines) => splitWriteBlocks(deckBlock(lines)).wordLists;
check('a deck block is one proposal: the side of its photos, what it goes beside, and fewer cards when each needs a photo', same(readDeck('name: Birds', 'about: of Europe', 'written in: Dutch', 'photos: question', 'besides: #12', 'count: 90'),
    [{ subject: true, name: 'Birds', about: 'of Europe', translateTo: 'nl', pictures: 'front', besides: 12, count: reader.DECK_PHOTO_MAX }])
    && same(readDeck('name: Dates', 'photos: none', 'count: 90').map(d => [d.pictures, d.count]), [[null, 90]]) && readDeck('name: A', 'photos: answer')[0]?.pictures === 'back', JSON.stringify(readDeck('name: Birds')));
check('...and the server draws the same ones', [['name: A'], ['about: b'], []].every(l => pageDraws('deck', l.join('\n')) === (readDeck(...l).length === 1)) && boxesIn(deckBlock(['name: A'])).length === 1);

stub.close();
done();
