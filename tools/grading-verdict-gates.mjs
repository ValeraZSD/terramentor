#!/usr/bin/env node
// tools/grading-verdict-gates.mjs — a verdict made without the model calls an
// answer right only when it says the same thing as the key.
//
// Run:  node tools/grading-verdict-gates.mjs [--root <dir>]
//
// Two string comparisons give verdicts with no model behind them: the quick
// accept in `checkAnswerWithAI` (a short answer that matches the key is right
// before the grader is asked) and `sameAnswer` in feedQuality.js (the whole
// verdict of the answer-key verifier on a closed question). Both used to accept
// containment: a `\W` boundary with no `u` flag reads every Cyrillic or Greek
// letter as a boundary, so `кот` was found inside `котлета`; any extra word was
// forgiven, so `oxygen` was found inside `not oxygen`; and operators were
// dropped or read as boundaries, so `2x+3` agreed with `2x-3` and `2x+3-1`.
// Now both compare whole Unicode words, numbers and operator signs, and forgive
// only a small shared set of articles and copulas around them. Anything else
// goes to the model (the quick accept) or reads as disagreement (the verifier).
//
// Asserted here, with a stub model on loopback (nothing billed):
//   1. the quick accept: words in any script, negators, operators, a key that
//      negates, alternatives, articles; every pass that must stay a pass;
//   2. sameAnswer: operators and relations, negators, script, combining
//      marks, and the packaging that stays forgiven;
//   3. the grader asks at a low temperature on every path, and the code grader
//      sees the task's test inputs, through the route too.
//
// `--root <dir>` runs it against another checkout (the pre-fix code) to prove
// it fails there.

import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createServer } from 'node:http';

const argv = process.argv.slice(2);
const ri = argv.indexOf('--root');
const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = ri >= 0 ? resolve(argv[ri + 1]) : here;
const B = pathToFileURL(join(root, 'server') + '/').href;

const scratch = mkdtempSync(join(tmpdir(), 'grading-verdict-gates-'));
let db = null;
process.on('exit', () => {
    try { db?.close(); } catch { /* not opened */ }
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the WAL */ }
});
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;
mkdirSync(process.env.VAULT_ROOT, { recursive: true });

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  (${detail})`}`);
};
const section = (s) => console.log(`\n--- ${s} ---`);

// ---- the stub model: loopback only, set BEFORE any module can call out ------
const seen = [];
const CHECKER = /You mark a learner's (?:answer|CODE)/;
const stub = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
        const parsed = (() => { try { return JSON.parse(body); } catch { return {}; } })();
        const msgs = parsed.messages || [];
        const system = msgs.find(m => m.role === 'system')?.content || '';
        const user = msgs.find(m => m.role === 'user')?.content || '';
        if (!CHECKER.test(system)) {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end('{"error":{"message":"stub: not part of this gate"}}');
            return;
        }
        seen.push({ system, user, temperature: parsed.temperature });
        // Every answer that reaches the model is marked wrong: a row that
        // must not be accepted without the model then reads as not right too.
        const content = JSON.stringify({ correct: false, explanation: 'stub: marked by the model' });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { completion_tokens: 20 } }));
    });
});
await new Promise(r => stub.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${stub.address().port}/v1`;
process.env.AI_MODEL = 'stub-model';
process.env.AI_API_KEY = 'stub-key';

db = (await import(B + 'database.js')).default;
const { checkAnswerWithAI } = await import(B + 'ai.js');
const { sameAnswer } = await import(B + 'feedQuality.js');
db.prepare("INSERT INTO settings (key, value) VALUES ('ai_enabled', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();

/** One call: its result, and whether it reached the model. */
const asked = async (fn) => {
    const before = seen.length;
    const r = await fn();
    return { r, asked: seen.length > before, call: seen.length > before ? seen.at(-1) : null };
};
const Q = 'Answer in a word or two.';

// ---------------------------------------------------------------------------
section('1. the quick accept');
// Each answer below says something other than its key. Every one was accepted
// with no model before: the key was found inside the answer, or the answer
// inside the key, at a "word boundary" that was not one.
const MUST_ASK = [
    ['a longer Cyrillic word holding the key', 'кот', 'котлета'],
    ['a longer Greek word holding the key', 'εδώ', 'εδώθε'],
    ['a Cyrillic key inside a longer word typed', 'котлета', 'кот'],
    ['"not" before the key', 'oxygen', 'not oxygen'],
    ['"no" before the key', 'oxygen', 'no oxygen'],
    ['"не" before the key (Russian)', 'дом', 'не дом'],
    ['"geen" before the key (Dutch)', 'hond', 'geen hond'],
    ['"kein" before the key (German)', 'Hund', 'kein Hund'],
    ['a key that negates, answered without the negation', 'not cold', 'cold'],
    ['"only" before the key', 'gold', 'only gold'],
    ['an expression with a term added', '2x+3', '2x+3-1'],
    ['an expression with the sign flipped', '2x+3', '2x-3'],
    ['a relation reversed', 'x<3', 'x>3'],
    ['a minus sign dropped', '-3', '3'],
    ['a listed key answered with one item', 'red, blue', 'blue'],
    ['one side of a unit', 'km/h', 'km'],
    ['one side of a two-word unit', 'mg/kg', 'mg'],
    ['one side of a paired name', 'tcp/ip', 'tcp'],
    ['a short alternative, which may be a unit', 'gold/au', 'au'],
    ['half of a pair of words', 'push/pull', 'push'],
    ['the other half', 'acid/base', 'base'],
    ['the article swapped (gender)', 'la tour', 'le tour'],
    ['the copula swapped', 'they are', 'they is'],
    ['brackets dropped', '2(x+3)', '2x+3'],
    ['a prime dropped', "f'(x)", 'f(x)'],
    ['a factorial dropped', '5!', '5'],
    ['a degree sign dropped', '90°', '90'],
    ['union for intersection', 'A∪B', 'A∩B'],
];
for (const [label, key, answer] of MUST_ASK) {
    const t = await asked(() => checkAnswerWithAI(Q, key, answer));
    check(`${label}: "${answer}" for "${key}" goes to the model`, t.asked && t.r?.correct === false, JSON.stringify(t.r));
}
// Each answer below says the key: the same words with an article or a copula
// around them, other capitals or a full stop, or one of the key's
// alternatives. They stay right with no model.
const QUICK = [
    ['an article the key has and the answer leaves out', 'the axon', 'axon'],
    ['a Dutch article the answer leaves out (content task)', 'de hond', 'hond'],
    ['an article the answer adds', 'oxygen', 'the oxygen'],
    ['a copula the answer adds', 'oxygen', 'is oxygen'],
    ['capitals and a full stop', 'Oxygen', 'oxygen.'],
    ['one of a slash key\'s alternatives', 'gold/au', 'gold'],
    ['a spelling variant in a slash key', 'gray/grey', 'grey'],
    ['a question mark after the answer', 'oxygen', 'oxygen?'],
    ['an apostrophe joining an article', "l'eau", 'eau'],
    ['a Cyrillic answer equal to its key word for word', 'кот', 'Кот.'],
    ['an expression typed with spaces', '2x+3', '2x + 3'],
];
for (const [label, key, answer] of QUICK) {
    const t = await asked(() => checkAnswerWithAI(Q, key, answer));
    check(`${label}: "${answer}" for "${key}" is right with no model`, !t.asked && t.r?.correct === true, JSON.stringify(t.r));
}
// An article at the end of a key is no article: "vitamin a" is a name.
let t = await asked(() => checkAnswerWithAI(Q, 'vitamin a', 'vitamin'));
check('a letter at the end of a key is kept ("vitamin" for "vitamin a" goes to the model)', t.asked && t.r?.correct === false, JSON.stringify(t.r));

// ---------------------------------------------------------------------------
section('2. sameAnswer');
// Invisible characters, built from their code points so the fixture shows them.
const RLM = String.fromCharCode(0x200f), SHY = String.fromCharCode(0xad), ZWNJ = String.fromCharCode(0x200c);
const IPLUS = String.fromCharCode(0x2064);
const SAME = [
    // Rows feed-gates.mjs pins too: packaging stays forgiven.
    ['the same answer, differently packaged', '525 Hz', 'The answer is 525 Hz', true],
    ['LaTeX delimiters', '$525$ Hz', '525 Hz', true],
    ['a trailing full stop', '525 Hz', '525 Hz.', true],
    ['a decimal comma', '1,5 m', '1.5 m', true],
    ['the option number the verifier copied with the option', '3. 525 Hz', '525 Hz', true],
    ['an article the key leaves out', 'the mitochondria', 'mitochondria', true],
    ['"<=" for "≤"', 'x <= 3', 'x ≤ 3', true],
    ['an expression written with and without spaces', '2x + 3', '2x+3', true],
    // Different answers.
    ['plus and minus', '2x+3', '2x-3', false],
    ['less and greater', 'x<3', 'x>3', false],
    ['at most and at least', 'x≤3', 'x≥3', false],
    ['a term added', '2x+3', '2x+3-1', false],
    ['times and divided by', 'a×b', 'a/b', false],
    ['"not" before the answer', 'not oxygen', 'oxygen', false],
    ['"no" before the answer', 'no oxygen', 'oxygen', false],
    ['"не" before the answer', 'не дом', 'дом', false],
    ['"geen" before the answer', 'geen hond', 'hond', false],
    ['a word added that is not an article', 'only gold', 'gold', false],
    ['a longer Cyrillic word', 'котлета', 'кот', false],
    ['Arabic vowel marks are part of the word', 'كَتَبَ', 'كُتِبَ', false],
    ['an option number is no answer by itself', '3', '3. 525 Hz', false],
    ['an article swapped', 'le livre', 'la livre', false],
    ['a copula swapped', 'They is happy', 'They are happy', false],
    ['brackets are part of an expression', '(a+b)^2', 'a+b^2', false],
    ['an interval\'s brackets', '(1,3)', '[1,3]', false],
    ['set membership negated', 'x∈A', 'x∉A', false],
    ['an ion\'s charge', 'Cl⁻', 'Cl⁺', false],
    ['an "a" inside a name is no article', 'vitamin A deficiency', 'vitamin deficiency', false],
    ['two ordinals, the number cut off neither', '1. Weltkrieg', '2. Weltkrieg', false],
    ['a letter after a copula, at the end, is the answer', 'Her blood type is A', 'Her blood type is', false],
    ['a hyphenated prefix is part of the name', 'L-glucose', 'glucose', false],
    ['a hyphenated letter is part of the word', 'A-level', 'level', false],
    ['a minus before a one-letter variable', 'x-y', 'xy', false],
    ['a number written ".5" is not 5', '.5', '5', false],
    ['German "was" asks "what"; it is no copula', 'Was ist das', 'ist das', false],
    ['a hyphen is a sign of its own', '--dry-run', '--dryrun', false],
    ['a hyphen is no product', 'a-bc', 'abc', false],
    ['"**" inside an answer is a power', '2**3', '23', false],
    ['underscores are part of a name', '__init__', 'init', false],
    ['a quoted value is a string', "'5'", '5', false],
    ['a dot product is not a cross product', 'a·b', 'a×b', false],
    ['a factorial after a letter', 'n!', 'n', false],
    ['a closing colon in code', 'else:', 'else', false],
    ['a dot after a letter is no decimal point', 'x.5', 'x0.5', false],
    ['an invisible plus in a mixed number', `2${IPLUS}1/2`, '21/2', false],
    ['a dot between letters is part of a name', 'file.txt', 'file txt', false],
    ['a dot between identifiers', 'os.path', 'os path', false],
    ['a Roman numeral in brackets is part of the answer', 'copper (I)', 'copper', false],
    ['brackets with no space before them are part of the answer', 'g(t)', 'g', false],
    // Same answers.
    ['an invisible direction mark', `${RLM}oxygen`, 'oxygen', true],
    ['a soft hyphen inside a word', `oxy${SHY}gen`, 'oxygen', true],
    ['a zero-width non-joiner parts words as a space does', `می${ZWNJ}خواهم`, 'می خواهم', true],
    ['markdown bold around an option', '**mitochondria**', 'mitochondria', true],
    ['code ticks around an expression', '`x+1`', 'x+1', true],
    ['a closing ellipsis', 'oxygen…', 'oxygen', true],
    ['a full-width question mark', 'кот？', 'кот', true],
    ['an Arabic question mark', 'قط؟', 'قط', true],
    ['an invisible plus reads as a plus', `2${IPLUS}1/2`, '2+1/2', true],
    ['a unit\'s symbol in brackets restates it', 'The ohm (Ω)', 'ohm', true],
    ['a formula in brackets restates the name', 'nitrogen', 'Nitrogen (N₂)', true],
    ['a dotted name agrees with itself', 'os.path', 'os.path', true],
    ['a Hebrew maqaf parts two words', 'בית־ספר', 'בית ספר', true],
    ['".5" is 0.5', '.5', '0.5', true],
    ['a one-word copula option agrees with itself', 'is', 'is', true],
    ['"Option 3:" packaging', 'Option 3: 5', '5', true],
    ['an ordinal agrees with itself', '1. Weltkrieg', '1. Weltkrieg', true],
];
for (const [label, a, b, want] of SAME) {
    const got = sameAnswer(a, b);
    check(`${label}: sameAnswer("${a}", "${b}") is ${want}`, got === want, `got ${got}`);
}

// ---------------------------------------------------------------------------
section('3. the grader\'s temperature and the code grader\'s tests');
t = await asked(() => checkAnswerWithAI('What gas do plants give off?', 'oxygen', 'carbon dioxide'));
check('the prose grader asks at temperature 0.1', t.call?.temperature === 0.1, `temperature ${t.call?.temperature}`);
t = await asked(() => checkAnswerWithAI('Vervoeg "lopen" bij "hij".', 'loopt', 'lopen', { testsForm: true }));
check('the form grader asks at temperature 0.1', t.call?.temperature === 0.1, `temperature ${t.call?.temperature}`);
const TESTS = [{ call: 'double(2)', expect: '4' }, { call: 'double(-3)', expect: '-6' }];
t = await asked(() => checkAnswerWithAI('Write double(x).', 'def double(x):\n    return 2 * x', 'def double(x):\n    return x + x', { format: 'code', language: 'python', tests: TESTS }));
check('the code grader asks at temperature 0.1', t.call?.temperature === 0.1, `temperature ${t.call?.temperature}`);
check('the code grader is shown the task\'s test inputs', /double\(2\)/.test(t.call?.user || '') && /double\(-3\)/.test(t.call?.user || ''), (t.call?.user || '').slice(0, 400));
t = await asked(() => checkAnswerWithAI('Write double(x).', 'def double(x):\n    return 2 * x', 'def double(x):\n    return x + x', { format: 'code', language: 'python' }));
check('...and with none, no empty test list is shown', t.asked && !/TEST INPUTS/i.test(t.call?.user || ''));

const { createApp } = await import(B + 'app.js');
const appServer = createServer(createApp());
await new Promise(r => appServer.listen(0, '127.0.0.1', r));
const before = seen.length;
const res = await fetch(`http://127.0.0.1:${appServer.address().port}/api/ai/check-answer`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
        question: 'Write double(x).', correctAnswer: 'def double(x):\n    return 2 * x', userAnswer: 'def double(x):\n    return x + x',
        // A test with both a call and an input, a bare string and an
        // oversized call: none of them is a test a stored question could hold.
        format: 'code', language: 'python', tests: [...TESTS, { call: 'double(0)', stdin: '1' }, 'double(5)', { call: `double(${'9'.repeat(5000)})` }],
    }),
}).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
appServer.close();
const routed = seen.length > before ? seen.at(-1).user : '';
check('POST /api/ai/check-answer hands the code grader the task\'s tests', res.status === 200 && /double\(2\)/.test(routed) && /double\(-3\)/.test(routed), JSON.stringify(res));
check('...read through the same limits as a stored question\'s (malformed and oversized entries dropped)',
    !/double\(0\)|double\(5\)|undefined|9{100}/.test(routed), routed.slice(0, 400));

stub.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
