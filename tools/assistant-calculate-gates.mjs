#!/usr/bin/env node
/**
 * The assistant's own calculator, its look at the learner's past wrong answers,
 * and what its snapshot says about time and pace.
 *
 * The calculator (server/calculator.js, the `calculate_exact` lookup) is pure:
 * fractions stay exact, a one-unknown equation is solved and its small roots
 * checked exactly, an equation with no unknown is checked TRUE or FALSE, and
 * what it cannot do it says in words instead of printing a wrong number.
 *
 * Then a scratch library: `past_mistakes` lists graded wrong answers (feed and
 * kept check reviews), never a right or reported one, scoped to a topic's
 * subtree or a project; `project_state` carries card statistics; the page
 * context's recent misses carry the answer key a feed question actually
 * stores; the snapshot carries measured study time and reports days behind
 * only for a pace that IS behind. A source half pins the wiring: the chat turn
 * asks for study time, tells a model that sees that a photo can be attached,
 * and offers the arithmetic rule only when the calculator is in the turn.
 *
 * Deterministic: a scratch database, no model, no network.
 *
 *   node tools/assistant-calculate-gates.mjs
 */
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'assistant-calculate-gates-'));
// In-process, before any import reaches database.js (never a shell prefix).
process.env.DB_PATH = join(scratch, 'gate.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
for (const k of ['AI_PROVIDER', 'AI_BASE_URL', 'AI_MODEL', 'AI_OLLAMA_URL', 'AI_API_KEY', 'OPENAI_API_KEY']) delete process.env[k];

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(join(repo, p), 'utf8');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};

// ---------------------------------------------------------------------------
console.log('\nCalculator\n');
// ---------------------------------------------------------------------------
const { calculate, calculationText, CALC_INPUT_MAX } = await import('../server/calculator.js');
const line = (input) => calculationText(input).text.split('\n').slice(1).join('\n');

check('fractions stay exact', /= 31\/36\b/.test(line('7/12 + 5/18')), line('7/12 + 5/18'));
check('a decimal is read exactly (0.1 + 0.2 is 3/10)', /= 3\/10\b/.test(line('0.1 + 0.2')), line('0.1 + 0.2'));
check('a big power stays exact', line('2^100').includes('1267650600228229401496703205376'), line('2^100'));
check('an odd root of a negative is real', /= -2\b/.test(line('(-8)^(1/3)')), line('(-8)^(1/3)'));
check('a rational power of a perfect power is exact', /= 4\b/.test(line('8^(2/3)')), line('8^(2/3)'));
check('round keeps the digits asked for', /= 47\/20\b/.test(line('round(2.345, 2)')), line('round(2.345, 2)'));
check('mod is never negative for a positive divisor', /= 2\b/.test(line('mod(-7, 3)')), line('mod(-7, 3)'));
check('log_b(x) reads its base', /= 3\b/.test(line('log_2(8)')), line('log_2(8)'));
check('ln(1) is exactly 0, not "≈ 0"', /= 0\b/.test(line('ln(1)')) && !line('ln(1)').includes('≈'), line('ln(1)'));
check('sin(pi) is 0, not a float crumb', !/e-1\d/.test(line('sin(pi)')), line('sin(pi)'));
check('a name given a value is used by the next statement', /2x \+ 1 = 7\b/.test(line('x = 3; 2x + 1')), line('x = 3; 2x + 1'));
check('LaTeX is read (\\frac, \\cdot)', /= 7\/6\b/.test(line(String.raw`\frac{1}{2} + \frac{2}{3}`)) && /= 6\b/.test(line(String.raw`2 \cdot 3`)), line(String.raw`\frac{1}{2} + \frac{2}{3}`));
{
    const t = line('log2(x + 3) - log2(x) = 2');
    check('a log equation is solved and its root checked exactly', /x = 1 \(checked exactly\)/.test(t), t);
}
{
    const t = line('x^2 - 5x + 6 = 0');
    check('a quadratic gives both roots, exactly', /x = 2 \(checked exactly\)/.test(t) && /x = 3 \(checked exactly\)/.test(t), t);
}
{
    const t = line('7^x = 150');
    check('an exponential equation is solved numerically', /x ≈ 2\.574957171855/.test(t), t);
}
{
    const t = line('7 * log(150) = log(150)/log(7)');
    check('the base-as-coefficient slip is checked FALSE', /FALSE/.test(t), t);
    check('…and log\'s base is named, since it is base 10 here', /log\(x\) is base 10/.test(t), t);
}
check('an equation with no unknown is checked TRUE exactly', /TRUE \(exactly/.test(line('2^10 = 1024')), line('2^10 = 1024'));
{
    const t = line('tan(x) = 1');
    check('a periodic equation lists the 12 roots nearest 0 and says there are more', /more than 12 real solutions/.test(t) && (t.match(/x ≈/g) || []).length === 12, t.slice(0, 160));
    check('…and says the angles are radians', /radians/.test(t));
}
check('division by zero is said, not printed as a number', calculationText('1/0').ok === false && /division by zero/.test(line('1/0')), line('1/0'));
check('% is refused with what to write instead', /mod\(a, b\)/.test(line('5 % 3')), line('5 % 3'));
check('a missing ")" is closed, and shown closed', /sqrt\(2\) ≈ 1\.414/.test(line('sqrt(2')), line('sqrt(2'));
{
    let threw = null, out = null;
    try { out = calculate('9'.repeat(5000)); } catch (e) { threw = e; }
    check('an over-long input is refused in words, never a throw', !threw && out && out.ok === false, threw?.message);
    try { out = calculate('1000000!'); } catch (e) { threw = e; }
    check('a huge factorial is refused, never computed', !threw && out && out.ok === false, threw?.message);
    try { out = calculate('2^(2^(2^(2^10)))'); } catch (e) { threw = e; }
    check('a tower of powers ends in words, without a throw', !threw && out?.ok === false && /too large to represent/.test(out.lines.join(' ')), threw?.message || out?.lines.join(' '));
    // Under the character ceiling, past the nesting one.
    try { out = calculate('('.repeat(300) + '1' + ')'.repeat(300)); } catch (e) { threw = e; }
    check('deep nesting ends in words, without a throw', !threw && out?.ok === false && /nested too deeply/.test(out.lines.join(' ')), threw?.message || out?.lines.join(' '));
}
check('the input ceiling is a calculation\'s length, not a search line', CALC_INPUT_MAX >= 500);

// Names: only the calculator's own functions and constants, never Object's.
check('"constructor(1)" is an unknown name, never Object\'s constructor', /constructor\(1\): could not calculate — "constructor" has no value/.test(line('constructor(1)')), line('constructor(1)'));
check('…and a name like "valueOf" can be given a value', /valueOf \+ 1 = 4\b/.test(line('valueOf = 3; valueOf + 1')), line('valueOf = 3; valueOf + 1'));

// Equal means equal to the size of the numbers in play, with no absolute floor.
for (const [input, want] of [['exp(-25) = 0', 'FALSE'], ['sin(1e-10) = 0', 'FALSE'], ['0.1^400 = 0', 'FALSE'], ['sqrt(2)^2 = 2', 'TRUE'], ['sqrt(2)^2 - 2 = 0', 'TRUE'], ['tan(pi/4) = 1', 'TRUE']]) {
    check(`${input} is ${want}`, line(input).includes(`: ${want} (`), line(input));
}

// Values no float holds are written from their digits; underflow is said.
{
    const t = line('300!');
    check('300! is written with its digit count and a real exponent, never Infinity', /615 digits, ≈ 3\.06057512216\d*e614/.test(t) && !/Infinity|too large/.test(t), t);
    check('1/1000! keeps its exponent, never "≈ 0"', /≈ 2\.485168143\d*e-2568/.test(line('1/1000!')), line('1/1000!'));
    check('a literal past the float range stays exact (1e-400)', /≈ 1e-400/.test(line('1e-400')), line('1e-400'));
    check('ln of a number past the float range is still worked out (ln(1000!))', /≈ 5912\.128178488/.test(line('ln(1000!)')), line('ln(1000!)'));
    check('a power that underflows says so, never 0 (0.5^5000)', /too small to represent/.test(line('0.5^5000')), line('0.5^5000'));
    check('exp that underflows says so, never 0 (exp(-1000))', /too small to represent/.test(line('exp(-1000)')), line('exp(-1000)'));
}

// The solver: touches, the roots nearest 0, identities, stretches, nothing.
for (const input of ['x^2 - 2x + 1 = 0', '(x-1)^2 = 0', 'abs(x-1) = 0', '1e6*(x^2 - 2x + 1) = 0']) {
    const t = line(input);
    check(`a root where both sides only touch is found and checked: ${input}`, /x = 1 \(checked exactly; the two sides touch there without crossing\)/.test(t) && /\b1 real solution found/.test(t), t);
}
{
    const t = line('sin(10x) = 0');
    const xs = [...t.matchAll(/x [≈=] (-?[\d.]+(?:e-?\d+)?)/g)].map(m => Number(m[1]));
    check('a periodic equation lists the 12 roots nearest 0, 0 itself exactly', xs.length === 12 && /x = 0 \(checked exactly\)/.test(t) && Math.max(...xs.map(Math.abs)) < 2 && /more than 12/.test(t), t.slice(0, 300));
}
check('an equation that holds everywhere is called an identity (x/x = 1)', /holds for every value of x tried[\s\S]*leaving out 1 where a side is not defined: an identity/.test(line('x/x = 1')), line('x/x = 1'));
check('…and (x+1)^2 = x^2 + 2x + 1 too', /an identity/.test(line('(x+1)^2 = x^2 + 2x + 1')), line('(x+1)^2 = x^2 + 2x + 1'));
check('a run of exact zeros is a stretch, not a root (floor(x) = 0)', /every x from about 0 to about 0\.99\d* \(it holds at each value tried there\)/.test(line('floor(x) = 0')), line('floor(x) = 0'));
for (const input of ['exp(x) = 0', 'x^2 + 1 = 0', 'x^2 + 1e-13 = 0']) {
    check(`no real solution where there is none: ${input}`, /no real solution for x found/.test(line(input)) && /only touch/.test(line(input)), line(input));
}

// Reading: numbers written with spaces, "not equal", |…| after a factor.
for (const input of ['1 000 000*2', '12 345 + 1', '1.2.3']) {
    check(`two numbers in a row are refused, never multiplied: ${input}`, /two numbers in a row/.test(line(input)), line(input));
}
check('"5 != 120" is a not-equal check, never 5! = 120', /read as "not equal"\): TRUE, they differ/.test(line('5 != 120')), line('5 != 120'));
check('"5! = 120" is still a factorial', /5! = 120: TRUE \(exactly/.test(line('5! = 120')), line('5! = 120'));
check('"≠" reads as not equal', /FALSE, the two sides are equal/.test(line('2 ≠ 2')), line('2 ≠ 2'));
check('"2|x| = 6" reads |x| after a factor', /x = -3 \(checked exactly\); x = 3 \(checked exactly\)/.test(line('2|x| = 6')), line('2|x| = 6'));
check('"4!=120" is asked about, never read as 4 ≠ 120', /reads two ways/.test(line('4!=120')) && !/TRUE/.test(line('4!=120')), line('4!=120'));
check('…while "2≠3" with no spaces is still not-equal', /read as "not equal"\): TRUE, they differ/.test(line('2≠3')), line('2≠3'));

// Each of these was once a wrong answer.
const first = (input) => line(input).split('\n')[0];
for (const [input, want] of [['ceil(ln(16)/ln(2))', '≈ 4'], ['floor(sqrt(3)^2)', '≈ 3'], ['ceil(sqrt(2)^2)', '≈ 2'], ['floor(2 - sqrt(2)^2)', '≈ 0'], ['sign(sqrt(2)^2 - 2)', '≈ 0'], ['ceil(exp(-30))', '≈ 1']]) {
    check(`floor, ceil and sign see through rounding: ${input} ${want}`, first(input) === `- ${input} ${want}`, first(input));
}
for (const [input, want] of [['1e10 + sqrt(2) - 1e10 = 5', 'FALSE'], ['1e10 + sqrt(2) - 1e10 = sqrt(2)', 'TRUE'], ['pi + 10^9 = 1000000004', 'FALSE'], ['sin(1e20) = 0', 'FALSE']]) {
    check(`a cancellation loosens "equal" only by its own rounding: ${input} is ${want}`, line(input).includes(`: ${want} (`), line(input));
}
check('the sine of a big exact number is worked out, never "≈ 0" (sin(10^15))', /≈ 0\.85827279317/.test(first('sin(10^15)')), first('sin(10^15)'));
check('…and tan(10^16) has a value', /≈ -1\.2451734357/.test(first('tan(10^16)')), first('tan(10^16)'));
check('…while a rounded angle past 1e14 is refused', /no reliable sine/.test(first('sin(10^15 * pi)')), first('sin(10^15 * pi)'));
check('a root of a number past the float range is worked out ((10^401)^(1/2))', /≈ 3\.16227766016843e200/.test(first('(10^401)^(1/2)')), first('(10^401)^(1/2)'));
check('an odd root of a negative is real past 1/64 too ((-8)^(1/101))', /≈ -1\.0208019359/.test(first('(-8)^(1/101)')), first('(-8)^(1/101)'));
for (const input of ['(x^2-1)/(x-1) = 2', '(x^2-4)/(x-2) = 4', '(x-1)^2 + 1e-14 = 0', 'x + 10^13 = x + 10^13 + 1']) {
    check(`no solution where the only candidate is a hole, a near miss or rounding: ${input}`, /no real solution for x found/.test(line(input)), line(input));
}
check('…while a root beside a pole stays (1/(x-3) = 2)', /x = 7\/2 \(≈ 3\.5\) \(checked exactly\)/.test(line('1/(x-3) = 2')), line('1/(x-3) = 2'));
check('tiny roots are found to their own size (x^2 = 1e-20)', /x ≈ -1e-10; x ≈ 1e-10 — 2 real solutions/.test(line('x^2 = 1e-20')), line('x^2 = 1e-20'));
check('…and x - 1e-20 = 0 at 1e-20', /x ≈ 1e-20 —/.test(line('x - 1e-20 = 0')), line('x - 1e-20 = 0'));
check('a root right beside an exact zero is found, and the zero is a crossing', /x = 0 \(checked exactly\); x ≈ 0\.0001 — 2 real solutions/.test(line('x*(x-0.0001) = 0')), line('x*(x-0.0001) = 0'));
check('roots are narrowed to the last digit (sin(x) = 0 at pi)', /x ≈ 3\.14159265358979;/.test(line('sin(x) = 0')), line('sin(x) = 0').slice(0, 200));
check('"the 12 nearest" says it means the ones found', /the 12 found nearest to 0 shown/.test(line('tan(x) = 1')), line('tan(x) = 1').slice(-260));

// Work is bounded: constants are worked out once, and a budget stops the rest.
{
    let t0 = Date.now();
    const t = line('binom(1000, 500)*x = binom(1000, 500)*3');
    const ms = Date.now() - t0;
    check(`a solve with a huge constant is quick (${ms} ms) and exact`, ms < 2000 && /x = 3 \(checked exactly\)/.test(t), t);
    t0 = Date.now();
    const heavy = line('x*0 + (x*0 + 1000)! = 1');
    const heavyMs = Date.now() - t0;
    check(`a solve that would run on is stopped by the step budget (${heavyMs} ms)`, heavyMs < 5000 && /needs more work than one calculation may do/.test(heavy), heavy);
    t0 = Date.now();
    const folded = line(`a = (10^1400 + 1)/10^1400; x*${Array(200).fill('a').join('*')} = 1`);
    const foldedMs = Date.now() - t0;
    check(`a long-digit constant met at every point is converted once (${foldedMs} ms)`, foldedMs < 2000 && /x ≈ 1 —/.test(folded), folded.slice(-200));
}

// Whatever a model writes, the lookup answers in lines, never a throw.
{
    const odd = ['constructor(1)', '|', '||x||', 'x in [1]', ')(', '!=', '1e999999', 'log_(', 'x = x + 1', '2^^3', 'sin()', 'max()', '1/0 = 1/0', 'x != 1'];
    const threw = [];
    for (const input of odd) {
        try { const r = calculate(input); if (!Array.isArray(r.lines)) threw.push(`${input}: no lines`); } catch (e) { threw.push(`${input}: ${e.message}`); }
    }
    check('odd input is answered in lines, never thrown', threw.length === 0, threw.join(' | '));
}

// ---------------------------------------------------------------------------
console.log('\nThe lookups in the chat turn\n');
// ---------------------------------------------------------------------------
const db = (await import('../server/database.js')).default;
const aiTools = await import('../server/aiTools.js');
const lib = aiTools.chatTools({ library: true });
const names = lib.map(t => t.name);
const calcTool = lib.find(t => t.name === 'calculate_exact');
const mistakesTool = lib.find(t => t.name === 'past_mistakes');
check('the library tools include calculate_exact and past_mistakes', !!calcTool && !!mistakesTool, names.join(', '));
check('no library tool is named a bare English word a reply line could start with', !names.some(n => /^(calculate|calculator|calc|compute|solve)$/i.test(n)), names.join(', '));
{
    const long = `x in [0, 10]; ${'1 + '.repeat(80)}1 = x`;
    const calls = aiTools.parseToolCalls(`calculate_exact: ${long}`, lib);
    check('a text-protocol calculation longer than a search line is kept', calls.length === 1 && calls[0].arg.length > 200, JSON.stringify(calls).slice(0, 120));
    const tail = aiTools.extractToolTail(`The answer follows.\ncalculate_exact: ${long}`, lib);
    check('…as the last line of an answer too', tail.calls.length === 1 && tail.calls[0].tool === 'calculate_exact');
    const search = aiTools.parseToolCalls(`find_in_library: ${'word '.repeat(60)}`, lib);
    check('a search query is still capped at a line', search.length === 0);
    const native = aiTools.parseToolArgs(JSON.stringify({ expression: long }), calcTool);
    check('a native call keeps the whole calculation', native === long, `${native.length} of ${long.length}`);
    const prose = aiTools.extractToolTail('Step 2.\nCalculate: the area of the triangle', lib);
    check('a reply ending "Calculate: …" is prose, never a lookup', prose.calls.length === 0, JSON.stringify(prose.calls));
}
{
    const r = await calcTool.run('7^x = 150');
    check('the lookup answers in text with one result', r.count === 1 && /CALCULATOR/.test(r.context) && /x ≈ 2\.57/.test(r.context), r.context.slice(0, 120));
}

// ---------------------------------------------------------------------------
console.log('\nPast mistakes\n');
// ---------------------------------------------------------------------------
const { pastMistakes } = await import('../server/pastMistakes.js');
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const DAY = 86400_000;
const pid = Number(db.prepare("INSERT INTO projects (name) VALUES ('Math B exam')").run().lastInsertRowid);
const other = Number(db.prepare("INSERT INTO projects (name) VALUES ('Physics')").run().lastInsertRowid);
const addNode = (project, title, parent = null) => Number(db.prepare('INSERT INTO nodes (project_id, parent_id, title, position) VALUES (?, ?, ?, 0)').run(project, parent, title).lastInsertRowid);
const section = addNode(pid, 'Exponents and logarithms');
const logs = addNode(pid, 'Solving exponential equations', section);
const quad = addNode(pid, 'Quadratic equations');
const decay = addNode(other, 'Radioactive decay');
let seq = 0;
const feed = (node, q, result, msAgo) => db.prepare("INSERT INTO feed_items (node_id, kind, seq, content, status, result, consumed_at) VALUES (?, 'question', ?, ?, 'consumed', ?, ?)")
    .run(node, ++seq, JSON.stringify(q),result == null ? null : (typeof result === 'string' ? result : JSON.stringify(result)), iso(msAgo));
const evidence = (node, score, msAgo) => db.prepare("INSERT INTO mastery_evidence (node_id, evidence_type, score, total, metadata, created_at) VALUES (?, 'quiz', ?, 1, ?, ?)")
    .run(node, score, JSON.stringify({ source: 'feed' }), iso(msAgo).replace('T', ' ').slice(0, 19));
const q1 = { question: 'Solve 7^x = 150.', type: 'multiple_choice', options: ['x = 7 · log 150', 'x = log 150 / log 7'], correct_answer: 'x = log 150 / log 7', explanation: 'Take logs of both sides: x log 7 = log 150.' };
feed(logs, q1, { correct: false, answer: 'x = 7 · log 150' }, 2 * DAY); evidence(logs, 0, 2 * DAY);
feed(logs, { ...q1, question: 'Solve 2^x = 9.' }, { correct: true, answer: 'x = log 9 / log 2' }, 1 * DAY); evidence(logs, 1, 1 * DAY);
feed(logs, { ...q1, question: 'A reported question.' }, { correct: false, answer: 'x', reported: true }, 1 * DAY);
feed(logs, { ...q1, question: 'Unreadable result.' }, '{not json', 1 * DAY);
feed(logs, { ...q1, question: 'Too old to be kept.' }, { correct: false, answer: 'x' }, 45 * DAY);
feed(quad, { question: 'Order the steps.', type: 'sequence', correct_answer: JSON.stringify(['factor', 'set to zero', 'solve']) }, { correct: false, answer: JSON.stringify(['solve', 'factor', 'set to zero']) }, 3 * DAY); evidence(quad, 0, 3 * DAY);
feed(decay, { question: 'Half-life of N = N0 · 2^(-t/5)?', correct_answer: '5' }, { correct: false, answer: '2' }, 4 * DAY); evidence(decay, 0, 4 * DAY);
// An open answer the grader never judged (feed.js writes it no evidence).
feed(logs, { ...q1, question: 'Explain why log turns a power into a product.' }, { correct: false, answer: 'because', gradedBy: 'fallback' }, 1 * DAY);
// Wrong after asking for an explanation: listed, and said so. Like feed.js,
// it writes no evidence, so the count line says it is not counted there.
feed(logs, { ...q1, question: 'Solve 5^x = 40.' }, { correct: false, answer: 'x = 5 · log 40', helped: true }, 1.5 * DAY);
// A recall (ghost) answer's evidence counts toward neither side of the rate.
db.prepare("INSERT INTO mastery_evidence (node_id, evidence_type, score, total, metadata, created_at) VALUES (?, 'quiz', 0, 1, ?, ?)")
    .run(logs, JSON.stringify({ source: 'feed', ghost: true }), iso(DAY).replace('T', ' ').slice(0, 19));
// A practice quiz kept its review: its miss is listed, its right answer not;
// a sitting with every answer right is not read at all.
{
    const { saveSittingReview } = await import('../server/sittingReview.js');
    const sitting = (score, total, msAgo, items) => {
        const id = Number(db.prepare("INSERT INTO mastery_evidence (node_id, evidence_type, score, total, metadata, created_at) VALUES (?, 'quiz', ?, ?, '{}', ?)")
            .run(quad, score, total, iso(msAgo).replace('T', ' ').slice(0, 19)).lastInsertRowid);
        saveSittingReview(id, items);
    };
    const mc = (question, key) => ({ question, type: 'multiple_choice', options: [key, 'something else'], correct_answer: key, explanation: `Because ${key}.` });
    sitting(1, 2, 5 * DAY, [
        { question: mc('What is the discriminant of x^2 + 4x + 4?', '0'), answer: '16', correct: false },
        { question: mc('How many roots does a negative discriminant give?', 'none'), answer: 'none', correct: true },
    ]);
    sitting(1, 1, 6 * DAY, [{ question: mc('A sitting answered all right.', 'yes'), answer: 'yes', correct: true }]);
}

{
    const all = pastMistakes('all');
    check('the whole library lists every graded wrong answer', all.count === 5, `${all.count}: ${all.context.slice(0, 200)}`);
    check('…never a right one, a reported one, an unreadable one, one past the kept window or one the grader never judged',
        !/Solve 2\^x = 9|A reported question|Unreadable result|Too old|Explain why log|How many roots|answered all right/.test(all.context), all.context);
    check('…an answer given after asking for an explanation is listed and said so',
        /· feed question, answered after asking for an explanation\n {3}Asked: Solve 5\^x = 40\./.test(all.context),
        all.context.split('\n').filter(l => /nodeId|5\^x/.test(l)).join(' | '));
    check('…a kept quiz review\'s miss, with what they answered and the key',
        /practice quiz \(1 of 2\)/.test(all.context) && all.context.includes('Asked: What is the discriminant of x^2 + 4x + 4?')
        && all.context.includes('They answered: 16') && all.context.includes('Right answer: 0'), all.context.slice(-600));
    check('…what they answered and the right answer, as the result screen showed them',
        all.context.includes('They answered: x = 7 · log 150') && all.context.includes('Right answer: x = log 150 / log 7'), all.context);
    check('…a sequence as its steps, not raw JSON', all.context.includes('solve → factor → set to zero') && all.context.includes('factor → set to zero → solve'), all.context);
    const order = ['Solve 5^x', 'Solve 7^x', 'Order the steps', 'Half-life', 'What is the discriminant'].map(s => all.context.indexOf(s));
    check('…newest first, feed and quiz review together', order.every((p, i) => p >= 0 && (i === 0 || p > order[i - 1])), order.join(' < '));
    check('…with the feed\'s rate over its kept window, a recall answer counted neither way', /counted toward mastery over the last 30 days: 3 wrong of 4\./.test(all.context), all.context.split('\n')[1]);
    check('…and says a listed answer given after an explanation is not in that count', /listed below but not counted there/.test(all.context.split('\n')[1]), all.context.split('\n')[1]);
    check('…and never says some went unlisted when the helped one is the difference', !/fewer are listed/.test(all.context), all.context.slice(-300));
}
{
    const sec = pastMistakes(`topic ${section}`);
    check('a section covers the topics under it, and only those', sec.count === 2 && sec.context.includes('Solve 7^x') && sec.context.includes('Solve 5^x') && !sec.context.includes('discriminant'), sec.context.slice(0, 200));
    const proj = pastMistakes(String(other));
    check('a project by id covers only that project', proj.count === 1 && proj.context.includes('Half-life'), proj.context.slice(0, 200));
    const byName = pastMistakes('Physics');
    check('a project by name works too', byName.count === 1);
    const none = pastMistakes('topic 999999');
    check('an unknown topic is said, not guessed', none.count === 0 && /no topic/i.test(none.context));
    const empty = pastMistakes(`topic ${addNode(pid, 'Untouched topic')}`);
    check('no wrong answers says so and forbids inventing them', empty.count === 0 && /do not invent/.test(empty.context), empty.context);
}
{
    const r = await mistakesTool.run('all');
    check('the lookup returns the list with its count', r.count === 5 && /WRONG ANSWERS/.test(r.context), `${r.count}`);
}
{
    // Two courses each with a topic of the same name: counted apart, by id.
    const twin = addNode(other, 'Solving exponential equations');
    feed(twin, { question: 'Solve e^t = 3.', correct_answer: 'ln 3' }, { correct: false, answer: '3/e' }, 0.5 * DAY); evidence(twin, 0, 0.5 * DAY);
    const all = pastMistakes('all');
    const line = all.context.split('\n').find(l => l.startsWith('Wrong answers on record')) || '';
    check('the per-topic count keeps two topics of one name apart', line.includes(`Solving exponential equations (nodeId ${logs}) 2`) && line.includes(`Solving exponential equations (nodeId ${twin}) 1`), line);
}

// ---------------------------------------------------------------------------
console.log('\nCard statistics and the page\'s recent misses\n');
// ---------------------------------------------------------------------------
{
    const { projectStateText } = await import('../server/projectState.js');
    const card = (front, lapses) => Number(db.prepare('INSERT INTO flashcards (node_id, front, back, lapses) VALUES (?, ?, ?, ?)').run(quad, front, 'back', lapses).lastInsertRowid);
    const hard = card('<b>discriminant</b>&nbsp;of ax² + bx + c', 6);
    const easy = card('vertex form', 0);
    const review = db.prepare('INSERT INTO review_log (card_id, reviewed_at, rating) VALUES (?, ?, ?)');
    review.run(hard, iso(2 * DAY), 1); review.run(hard, iso(1 * DAY), 3); review.run(easy, iso(1 * DAY), 3); review.run(easy, iso(DAY / 2), 4);
    review.run(easy, iso(60 * DAY), 1); // outside the window
    const text = projectStateText(pid);
    check('project_state counts recent reviews and how many were remembered', /Card reviews in the last 30 days: 4, remembered 75%/.test(text), text.split('\n').find(l => l.startsWith('Card reviews')));
    check('…and lists the cards forgotten most, markup stripped', new RegExp(`- ${hard} · discriminant of ax² \\+ bx \\+ c · 6 · ${quad}`).test(text), text.split('\n').filter(l => l.includes('discriminant')).join(' | '));
    check('…never a card that was not forgotten', !text.includes('vertex form'));
}
{
    const { buildPageContext } = await import('../server/pageContext.js');
    const page = buildPageContext({ nodeId: logs });
    check('the page\'s recent misses carry the key a feed question stores (correct_answer)', /Correct: x = log 150 \/ log 7/.test(page.text), page.text.split('\n').filter(l => /Correct|They answered/.test(l)).join(' | '));
}

// ---------------------------------------------------------------------------
console.log('\nThe snapshot: time and pace\n');
// ---------------------------------------------------------------------------
{
    const { buildTodayBriefingContext, studyTimeBrief } = await import('../server/today.js');
    const { studyToday } = await import('../server/studyDay.js');
    const brief = studyTimeBrief(studyToday());
    check('study time is measured minutes, zero on a new library', brief.todayMinutes === 0 && brief.last7DaysMinutes.length === 7 && brief.daysStudiedOfLast14 === 0, JSON.stringify(brief));
    const withTime = buildTodayBriefingContext({ studyTime: true });
    const without = buildTodayBriefingContext({});
    check('the assistant\'s snapshot carries study time when asked', !!withTime.studyTime && !('studyTime' in without));
}
{
    const today = src('server/today.js');
    check('days behind are reported only for a pace that IS behind', /BEHIND\.has\(p\.pace\?\.paceStatus\) \? /.test(today) && /new Set\(\['falling_behind', 'critical'\]\)/.test(today));
}

// ---------------------------------------------------------------------------
console.log('\nPrompt and wiring\n');
// ---------------------------------------------------------------------------
{
    const { AI_PROMPTS } = await import('../server/ai.js');
    const payload = { date: '2026-12-10', projects: [] };
    const on = AI_PROMPTS.assistant(payload, 'hi', '', '', 'en', { calculator: true }).system;
    const off = AI_PROMPTS.assistant(payload, 'hi', '', '', 'en', {}).system;
    check('the arithmetic rule rides only with the calculator', /ARITHMETIC: every number you work out/.test(on) && !/ARITHMETIC: every number you work out/.test(off));
    check('studyDaysLeft is defined with both ends counted', /both counted — so it can be one more than daysLeft/.test(off));
    check('studyDaysBehind is said to be 0 unless the pace is behind', /0 unless paceStatus is falling_behind or critical/.test(off));
    check('study time is explained, and that there is no budget setting', /STUDY TIME: `studyTime` is what the study clock measured/.test(off) && /no daily time budget setting/.test(off));
    check('depth follows the course\'s record once it says more than the profile', /pitch the depth to that record for that course/.test(off));
}
{
    const turn = src('server/chatTurn.js');
    check('the chat turn asks for study time', /buildTodayBriefingContext\(\{[\s\S]{0,400}studyTime: true/.test(turn));
    check('the chat turn tells a model KNOWN to see that a photo can be attached, waiting on no probe', /if \(chatModelKnownToSee\(\)\) system = `\$\{system\}\\n\\n\$\{ATTACH_HINT\}`/.test(turn) && !/await chatModelSees\(\)\) system/.test(turn));
    check('…and asks whether it sees only after the reply is saved', /const assistantMessageId = saveAssistant\(\);\s*\/\/[^\n]*\n\s*warmChatVision\(\);\s*\/\/[^\n]*\n[^\n]*\n\s*return \{ assistantMessageId, \.\.\.terminal\(\) \}/.test(turn)
        && /const terminal = \(\) => \(\{ content: finalContent/.test(turn));
    const { knownVision } = await import('../server/ai.js');
    const { chatModelKnownToSee } = await import('../server/chatAttachments.js');
    const asked = knownVision('some-model', { enabled: true, provider: 'openai', apiFormat: 'openai', baseUrl: 'http://127.0.0.1:9/v1', model: 'some-model' });
    check('knownVision reads the cache and asks nothing (no verdict yet is null, never a promise)', asked === null || asked === 'no', String(asked));
    check('with nothing connected the chat model is not known to see', chatModelKnownToSee() === false);
    const attach = src('server/chatAttachments.js');
    check('the hint reads the last verdict past its ten minutes, so the prompt keeps its shape while it is asked again', /knownVision\(s\.model, s, \{ stale: true \}\)/.test(attach));
    check('…and a model is asked once at a time, never once a turn while an endpoint hangs', /if \(warming\.has\(key\)\) return;/.test(attach) && /\.finally\(\(\) => warming\.delete\(key\)\)/.test(attach));
    check('the arithmetic rule is offered by the tool being in the turn', /calculator: ragTools\.some\(t => t\.name === 'calculate_exact'\)/.test(turn));
    const { ATTACH_HINT } = await import('../server/chatAttachments.js');
    check('the photo hint names the + and asks for working on paper', /\+ beside the message box/.test(ATTACH_HINT) && /on paper/.test(ATTACH_HINT));
    const actions = src('src/components/AiActions.tsx');
    check('the chat draws a row for each new lookup', /calculate_exact: Calculator/.test(actions) && /past_mistakes: ListX/.test(actions)
        && /tr\("calculated \{\{count\}\} times"/.test(actions) && /tr\("looked through your past answers \{\{count\}\} times"/.test(actions));
    // A wrapped row keeps its mark after its last words (inside the text, in
    // the group that cannot break), not at the panel's far edge.
    check('the row mark ends the text, not the row box', /whitespace-nowrap">· \{outcome\}\{mark\}/.test(actions)
        && /whitespace-nowrap">”\{mark\}/.test(actions) && !/<\/span>\s*\{running\s*\?/.test(actions));
}

try { db.close(); } catch { /* already closed */ }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* a held file on Windows; the OS temp sweep takes it */ }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
