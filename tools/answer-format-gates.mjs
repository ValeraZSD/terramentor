// tools/answer-format-gates.mjs — the answer format registry, both halves.
//
// Run:  node tools/answer-format-gates.mjs
//
// A question's format (how the learner answers) is a registry on the server
// (`server/answerFormats.js`: what the model authors, how a raw generation is
// made honest, the guess floor) mirrored on the client
// (`src/components/answer/formats.ts`: how it is rendered and whether it grades
// on the spot). Two lists, two languages — and a format present in one and not
// the other fails INVISIBLY: the server authors a question the client answers
// as prose, or the client offers a format no reducer will admit. So:
//
//   1. the key sets and the grading mode of every format agree across the two;
//   2. every authored example in a prompt passes its own normaliser — the shape
//      the model is shown is a shape the app accepts;
//   3. the new formats are made honest the way the old ones are: no key, no
//      question; the served order is never the key; the starter is never the
//      solution; a fenced solution is unwrapped, not dropped;
//   4. both reducers dispatch through the registry, and the quiz reducer admits
//      a model-graded format only by name;
//   5. no question SURFACE switches on a format itself — `AnswerInput` is the
//      one place a format becomes an input, so a sixth format reaches every
//      surface by construction;
//   6. `fill_in` folds exactly the typography a learner cannot be expected to
//      reproduce and NOTHING else — identically on both sides, because the two
//      graders judge different screens;
//   7. `assemble` refuses every malformed item, never serves its bank in the
//      key's order, grades the same on both sides, and — like every format —
//      survives a course's export and import with its key intact.

import { mkdirSync, mkdtempSync, rmSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const scratch = mkdtempSync(join(tmpdir(), 'answer-format-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const B = new URL('../server/', import.meta.url).href;
const {
    ANSWER_FORMATS, FORMAT_IDS, GUESS_BY_FORMAT, normalizeQuestionFormat, gradeLocally, formatAuthoring,
    codeLanguageIn, countsProcedure, sameCode, parseNumber, defaultTolerance,
    normalizeTyped, acceptedAnswers, hasUsableKey, MAX_ACCEPTED_ANSWERS, servedInKeyOrder, ASSEMBLE_LIMITS,
} = await import(B + 'answerFormats.js');
const { parseObjectResponse } = await import(B + 'agentic.js');
const { normalizeFeedQuestion } = await import(B + 'feed.js');
const { finalizeQuiz } = await import(B + 'studyMaterial.js');
const { questionDefects, SPEC_FENCE_RE } = await import(B + 'feedQuality.js');
const { specFencesForReading } = await import(B + 'specFences.js');
const { GUESS_BY_QUESTION_TYPE } = await import(B + 'mastery.js');

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (name) => console.log(`\n${name}`);

// ---------------------------------------------------------------------------
section('the two halves of the registry agree');

/**
 * Bundle one client module so its real code can be RUN here.
 *
 * `src/api.ts` and `src/i18n` reach for `fetch`, `window` and a locale loader
 * at import time, and a grader does not need any of them, so they are stubbed
 * rather than pulled in: what is under test is the decision, not the transport.
 */
const stub = join(scratch, 'stub.js');
writeFileSync(stub, 'export const api = new Proxy({}, { get: () => () => { throw new Error("no network in a gate"); } });\n'
    + 'export const k = (s) => s;\nexport const currentLocale = () => "en";\nexport default {};\n');
// grading.ts reads one switch from the store (is the code runner on); the
// whole store would bring the app's start-up with it. The runner itself has
// its own gate, `code-runner-gates.mjs`, in a real browser.
const storeStub = join(scratch, 'store-stub.js');
writeFileSync(storeStub, 'const state = { codeRunner: false, projects: [] };\nexport const useStore = Object.assign((pick) => pick(state), { getState: () => state });\nexport const isDarkTheme = () => false;\n');
// `contents`: a module written here instead of a file, resolved from the repo
// root, so a component and the React that renders it are one bundle (one
// React: a second copy breaks every hook).
async function bundleClient(entry, contents, options = {}) {
    const outfile = join(scratch, entry.replace(/[\\/]/g, '_').replace(/\.tsx?$/, '.mjs'));
    await esbuild.build({
        ...options,
        ...(contents
            ? { stdin: { contents, resolveDir: repoRoot, loader: 'ts', sourcefile: entry } }
            : { entryPoints: [join(repoRoot, entry)] }),
        bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
        plugins: [{
            name: 'stub-runtime',
            setup(build) {
                build.onResolve({ filter: /(^|\/)(api|i18n)$/ }, () => ({ path: stub }));
                build.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: storeStub }));
            },
        }],
    });
    return outfile;
}
const client = await import(pathToFileURL(await bundleClient('src/components/answer/formats.ts')).href);

check('the client knows exactly the formats the server authors',
    JSON.stringify([...client.FORMAT_IDS].sort()) === JSON.stringify([...FORMAT_IDS].sort()),
    `client ${client.FORMAT_IDS.join(',')} vs server ${FORMAT_IDS.join(',')}`);
for (const id of FORMAT_IDS) {
    check(`${id}: both sides agree on whether it grades locally`,
        client.ANSWER_FORMATS[id]?.grading === ANSWER_FORMATS[id].grading);
}
check('every format has a guess floor strictly inside (0, 1)',
    FORMAT_IDS.every(id => GUESS_BY_FORMAT[id] > 0 && GUESS_BY_FORMAT[id] < 1));
check('mastery reads the registry\'s floors, not a copy',
    GUESS_BY_QUESTION_TYPE === GUESS_BY_FORMAT || JSON.stringify(GUESS_BY_QUESTION_TYPE) === JSON.stringify(GUESS_BY_FORMAT));
check('a closed format on the client commits on select; an open one does not',
    client.ANSWER_FORMATS.multiple_choice.commitsOnSelect && client.ANSWER_FORMATS.true_false.commitsOnSelect
    && !client.ANSWER_FORMATS.short_answer.commitsOnSelect && !client.ANSWER_FORMATS.code.commitsOnSelect
    && !client.ANSWER_FORMATS.sequence.commitsOnSelect && !client.ANSWER_FORMATS.numeric.commitsOnSelect);

// ---------------------------------------------------------------------------
section('the two number parsers read every notation the same way');

// The client grades the feed and the quiz; the server grades the placement
// probe. A learner who types "0,5" must get the same verdict on both, so the
// two implementations are run against ONE table rather than trusted to match.
const NOTATIONS = [
    ['9.81', 9.81, 'a plain decimal'],
    ['0,5', 0.5, 'a decimal COMMA — half this library is Dutch'],
    ['1 000 000', 1000000, 'spaces group digits'],
    ["1'000", 1000, 'so do apostrophes'],
    ['1_000', 1000, 'and underscores'],
    ['1.234,56', 1234.56, 'both separators: the last one is the decimal point'],
    ['1,234.56', 1234.56, '…in either convention'],
    ['1,000,000', 1000000, 'one separator repeated is grouping'],
    ['3.0 × 10^8', 3e8, 'physics notation folds into an exponent'],
    ['3.0 x 10**8', 3e8, '…however it is typed'],
    ['1e5', 1e5, 'a programmer\'s exponent'],
    ['3/4', 0.75, 'a simple fraction'],
    ['9.8 m/s^2', 9.8, 'a unit typed anyway is ignored, not rejected'],
    ['50%', 50, '…including a percent sign'],
    ['≈ 9.8', 9.8, 'an approximation mark is packaging'],
    ['-40', -40, 'a negative answer'],
    ['.5', 0.5, 'a leading point'],
    ['abc', null, 'words are not a number'],
    ['', null, 'nor is nothing'],
    ['1/0', null, 'nor is a division by zero'],
    ['3×10⁸', 3e8, 'raised digits are the exponent, not decoration'],
    ['3.0 × 10^−8', 3e-8, '…and so is a typeset minus'],
    ['6.02·10²³', 6.02e23, '…after a raised dot too'],
    ['10^-3', 0.001, 'a power of ten is not 10'],
    ['−5', -5, 'a typeset minus is a minus'],
    ['3 1/2', 3.5, 'a mixed number is not 31/2'],
    ['3½', 3.5, '…nor 3'],
    ['2^3', null, 'a power left to work out is no key: neither 2 nor 23'],
    ['90^\\circ', 90, 'a raised degree sign is a unit, not a power'],
    ['90^{\\circ}', 90, '…in braces'],
    ['45^o', 45, '…as a letter'],
    ['100^∘C', 100, '…with its scale'],
    ['4.5 \\times 10^{3}', 4500, 'a power of ten as LaTeX writes it'],
    ['90⁰', 90, 'a raised zero typed for a degree sign'],
    ['37 ⁰C', 37, '…with its scale'],
    ['90^0', 90, '…typed on one line'],
    ['10⁰', 1, '…but after a ten it is the power'],
    ['1,250', 1.25, 'a key with two readings keeps the one it was always marked by'],
];
for (const [written, expected, why] of NOTATIONS) {
    const s = parseNumber(written);
    const c = client.parseNumber(written);
    check(`${JSON.stringify(written)} reads as ${expected} — ${why}`, s === expected && c === expected,
        `server ${s}, client ${c}`);
}
// The model is asked for an ASCII unit (a caret survives JSON and every
// tokeniser; `²` does not), so the caret is turned back into a superscript on
// the way to the screen — display only, and never on the way to the grader.
const UNITS = [['m/s^2', 'm/s²'], ['cm^-1', 'cm⁻¹'], ['m^3', 'm³'], ['kg', 'kg'], ['%', '%'], ['', '']];
for (const [written, shown] of UNITS) {
    check(`the unit ${JSON.stringify(written)} is read as ${JSON.stringify(shown)}`,
        client.prettyUnit(written) === shown, client.prettyUnit(written));
}
check('prettifying a unit never changes the graded value',
    gradeLocally({ type: 'numeric', correct_answer: '-5.0', unit: 'm/s^2', tolerance: 0.1 }, '-5') === true);

const TOLERANCES = [['9.81', 0.005], ['40', 0.5], ['0.00450', 0.000005], ['1.5e3', 50], ['0', 0.5], ['3.0 × 10^−8', 5e-10], ['3×10⁸', 5e7], ['2/3', 0.005], ['1/30', 0.0005], ['10/3', 0.05], ['50/3', 0.05], ['1000/7', 0.5]];
for (const exact of ['3/2', '1/4', '7/8', '10^-3']) {
    check(`with no tolerance stated, ${exact} is exact`, defaultTolerance(exact) === 0 && client.defaultTolerance(exact) === 0, `${defaultTolerance(exact)}`);
}
for (const [written, expected] of TOLERANCES) {
    check(`with no tolerance stated, ${written} means ±${expected} (half a unit in its last place)`,
        Math.abs(defaultTolerance(written) - expected) < expected * 1e-9
        && Math.abs(client.defaultTolerance(written) - expected) < expected * 1e-9,
        `server ${defaultTolerance(written)}, client ${client.defaultTolerance(written)}`);
}

// ---------------------------------------------------------------------------
section('every authored example passes its own normaliser');

for (const id of FORMAT_IDS) {
    const { shape, rule } = formatAuthoring(id);
    let parsed = null;
    try { parsed = JSON.parse(shape); } catch { /* reported */ }
    check(`${id}: the shape shown to the model is valid JSON`, !!parsed, shape);
    check(`${id}: the shape names its own format`, parsed?.type === id);
    check(`${id}: the shape normalises to a question`, !!(parsed && normalizeQuestionFormat(parsed)));
    check(`${id}: the authoring rule is a real sentence`, typeof rule === 'string' && rule.length > 40);
}

// ---------------------------------------------------------------------------
section('code: what a model writes is made honest');

const rawCode = {
    question: 'Write a function `double(xs)` that returns a new list with every number doubled. double([1, 2]) → [2, 4].',
    type: 'code', language: 'Python', starter: 'def double(xs):\n    ...',
    correct_answer: 'def double(xs):\n    return [x * 2 for x in xs]', explanation: 'A comprehension maps each element.',
};
const code = normalizeQuestionFormat(rawCode);
check('a well-formed code question survives', !!code);
check('the language is lowercased for the editor and the grader', code?.language === 'python');
check('the starter is kept when it is not the solution', code?.starter === 'def double(xs):\n    ...');
check('a starter that IS the solution is dropped, not served',
    normalizeQuestionFormat({ ...rawCode, starter: rawCode.correct_answer }).starter === undefined);
check('a fenced solution is unwrapped rather than rejected',
    normalizeQuestionFormat({ ...rawCode, correct_answer: '```python\n' + rawCode.correct_answer + '\n```' })?.correct_answer === rawCode.correct_answer);
check('no language, no question', normalizeQuestionFormat({ ...rawCode, language: '' }) === null);
check('a visual kind is not a language', normalizeQuestionFormat({ ...rawCode, language: 'mermaid' }) === null);
check('no solution, no question', normalizeQuestionFormat({ ...rawCode, correct_answer: '' }) === null);
check('code is never graded locally', gradeLocally({ type: 'code', correct_answer: 'x' }, 'x') === null);
// escapeLatexBackslashes doubles every \n in the model's JSON (it collides with
// \nabla in prose), so a solution written as valid JSON arrives as one line
// holding the two characters "\n" — which a 9B model did on the first live run.
const flat = normalizeQuestionFormat({ ...rawCode, starter: 'def f(xs):\\n    ...', correct_answer: 'def f(xs):\\n    return [x for x in xs]' });
check('line breaks the escaper flattened into "\\n" are line breaks again', flat?.correct_answer === 'def f(xs):\n    return [x for x in xs]', JSON.stringify(flat?.correct_answer));
check('…in the starter too', flat?.starter === 'def f(xs):\n    ...');
check('a real "\\n" inside a multi-line program is left alone',
    normalizeQuestionFormat({ ...rawCode, correct_answer: 'def f():\n    return "a\\nb"' })?.correct_answer === 'def f():\n    return "a\\nb"');
check('sameCode is blind to whitespace and nothing else',
    sameCode('a =  1\n', 'a = 1') && !sameCode('a = 1', 'a = 2'));

// ---------------------------------------------------------------------------
section('sequence: the served order is never the key');

const rawSeq = {
    question: 'Put the steps of making a roux-based sauce in order.', type: 'sequence',
    items: ['Melt the butter', 'Whisk in the flour', 'Cook the paste briefly', 'Add the milk gradually'],
    explanation: 'Fat first, then starch, then liquid.',
};
const seq = normalizeQuestionFormat(rawSeq);
check('a well-formed ordering survives', !!seq);
check('the key is the authored order, as JSON', seq?.correct_answer === JSON.stringify(rawSeq.items));
check('the served items are a permutation of the key',
    !!seq && seq.items.length === 4 && rawSeq.items.every(i => seq.items.includes(i)));
let identical = 0;
for (let i = 0; i < 40; i++) if (JSON.stringify(normalizeQuestionFormat(rawSeq).items) === seq.correct_answer) identical++;
check('the served order differs from the key, every time (40 draws)', identical === 0, `${identical} identical`);
check('numbering a model added is stripped from the items',
    !normalizeQuestionFormat({ ...rawSeq, items: rawSeq.items.map((s, i) => `${i + 1}. ${s}`) }).items.some(s => /^\d\./.test(s)));
check('two items are not an ordering', normalizeQuestionFormat({ ...rawSeq, items: rawSeq.items.slice(0, 2) }) === null);
check('two items that are one thing: no honest order',
    normalizeQuestionFormat({ ...rawSeq, items: [...rawSeq.items, 'melt the butter'] }) === null);
const q = { type: 'sequence', correct_answer: seq.correct_answer, items: seq.items };
check('the right order grades correct', gradeLocally(q, seq.correct_answer) === true);
check('the served order grades wrong', gradeLocally(q, JSON.stringify(seq.items)) === false);
check('a non-JSON answer grades wrong, never throws', gradeLocally(q, 'butter first') === false);
check('multiple choice still grades case-insensitively',
    gradeLocally({ type: 'multiple_choice', correct_answer: 'Paris' }, ' paris ') === true);

// ---------------------------------------------------------------------------
section('numeric: generous about notation, strict about value');

const rawNum = {
    question: 'A stone is dropped from rest and falls for 2.0 s. How far does it fall? Use g = 9.81 m/s^2.',
    type: 'numeric', correct_answer: '19.6', unit: 'm', tolerance: 0.1,
    explanation: 's = ½gt² = 0.5 × 9.81 × 4.0 = 19.6 m.',
};
const num = normalizeQuestionFormat(rawNum);
check('a well-formed calculation survives', !!num);
check('the key keeps the significant figures it was written with', num?.correct_answer === '19.6');
check('the unit is carried for the input to display', num?.unit === 'm');
check('a stated tolerance is kept', num?.tolerance === 0.1);
check('no number, no question', normalizeQuestionFormat({ ...rawNum, correct_answer: 'about twenty' }) === null);
check('a missing tolerance becomes the key\'s own precision',
    normalizeQuestionFormat({ ...rawNum, tolerance: undefined })?.tolerance === 0.05);
check('a null or empty tolerance means none given, not an exact match of 0',
    normalizeQuestionFormat({ ...rawNum, tolerance: null })?.tolerance === 0.05
    && normalizeQuestionFormat({ ...rawNum, tolerance: '' })?.tolerance === 0.05
    && normalizeQuestionFormat({ ...rawNum, tolerance: '  ' })?.tolerance === 0.05
    && normalizeQuestionFormat({ ...rawNum, tolerance: false })?.tolerance === 0.05);
check('a stored null tolerance is graded by the key\'s precision, not as an exact match',
    gradeLocally({ type: 'numeric', correct_answer: '19.6', tolerance: null }, '19.62') === true);
check('a tolerance wider than half the answer is refused, not served',
    normalizeQuestionFormat({ ...rawNum, tolerance: 15 })?.tolerance === 0.05);
check('a negative tolerance is refused too',
    normalizeQuestionFormat({ ...rawNum, tolerance: -1 })?.tolerance === 0.05);
check('a tolerance of exactly 0 is honoured — some answers are exact counts',
    normalizeQuestionFormat({ ...rawNum, correct_answer: '7', unit: '', tolerance: 0 })?.tolerance === 0);

const gq = { type: 'numeric', correct_answer: '19.6', tolerance: 0.1 };
check('the exact answer is correct', gradeLocally(gq, '19.6') === true);
check('…and so is the same number with its unit typed in', gradeLocally(gq, '19.6 m') === true);
check('…and written with a decimal comma', gradeLocally(gq, '19,6') === true);
check('an answer at the edge of the tolerance still counts', gradeLocally(gq, '19.5') === true);
check('…and just outside it does not', gradeLocally(gq, '19.4') === false);
check('the wrong order of magnitude is wrong', gradeLocally(gq, '196') === false);
check('words are not an answer, and never throw', gradeLocally(gq, 'nineteen point six') === false);
check('an empty answer is wrong, not correct', gradeLocally(gq, '') === false);
check('a question with no tolerance falls back to the key\'s precision when graded',
    gradeLocally({ type: 'numeric', correct_answer: '9.81' }, '9.812') === true
    && gradeLocally({ type: 'numeric', correct_answer: '9.81' }, '9.9') === false);
// Floating point: 19.6 - 19.5 is 0.10000000000000142, so a tolerance of exactly
// 0.1 must not reject its own edge case.
check('binary floating point does not eat the edge of a tolerance',
    gradeLocally({ type: 'numeric', correct_answer: '0.3', tolerance: 0.1 }, '0.2') === true);
// The client's grader must reach the SAME VERDICT, and reading its source
// cannot show that. A first version of this gate asserted that `grading.ts`
// imports `parseNumber` and mentions `defaultTolerance` — and a hand mutation
// that dropped the tolerance fallback there (so an answer to a question with no
// stated tolerance needed to be exact on the client and was forgiven on the
// server) passed it. So the client's grader is bundled and RUN, against the
// same questions as the server's.
const gradeLocallyClient = (await import(pathToFileURL(await bundleClient('src/utils/grading.ts')).href)).gradeLocally;
const AGREE = [
    [{ type: 'numeric', correct_answer: '19.6', tolerance: 0.1 }, '19.6'],
    [{ type: 'numeric', correct_answer: '19.6', tolerance: 0.1 }, '19,6'],
    [{ type: 'numeric', correct_answer: '19.6', tolerance: 0.1 }, '19.5'],
    [{ type: 'numeric', correct_answer: '19.6', tolerance: 0.1 }, '19.4'],
    [{ type: 'numeric', correct_answer: '19.6', tolerance: 0.1 }, '19.6 m'],
    [{ type: 'numeric', correct_answer: '19.6', tolerance: 0.1 }, 'nineteen'],
    // No tolerance stated: both sides must fall back to the key's own precision.
    [{ type: 'numeric', correct_answer: '9.81' }, '9.812'],
    [{ type: 'numeric', correct_answer: '9.81' }, '9.9'],
    [{ type: 'numeric', correct_answer: '40' }, '40.4'],
    [{ type: 'numeric', correct_answer: '3.0e8', tolerance: 1e6 }, '2.99 × 10^8'],
    [{ type: 'multiple_choice', correct_answer: 'Paris' }, ' paris '],
    [{ type: 'true_false', correct_answer: 'True' }, 'true'],
    [{ type: 'numeric', correct_answer: '9.81', tolerance: null }, '9.812'],
];
for (const [q, answer] of AGREE) {
    const server = gradeLocally(q, answer);
    const clientVerdict = gradeLocallyClient(q, answer);
    check(`client and server agree on ${JSON.stringify(answer)} against ${q.correct_answer}${q.tolerance === undefined ? ' (no tolerance stated)' : ''}`,
        server === clientVerdict, `server ${server}, client ${clientVerdict}`);
}

// ---------------------------------------------------------------------------
section('the same verdict on both sides, on a question as it is stored');

// `tolerance` as an older question carries it: half a unit in the last decimal
// of the digits in front, which for a key read whole is the wrong distance.
const n = (correct_answer, tolerance) => ({ type: 'numeric', correct_answer, tolerance });
const genes = { type: 'multiple_choice', options: ['AA', 'Aa', 'aa'], correct_answer: 'aa' };
const power = { type: 'multiple_choice', options: ['5 mW', '5 MW', '5 kW'], correct_answer: '5 MW' };
const STORED = [
    [n('3×10⁸', 0.5), '3e8', true], [n('3×10⁸', 0.5), '300000000', true], [n('3×10⁸', 0.5), '3', false], [n('3×10⁸', 0.5), '3×10⁸', true],
    [n('3.0 × 10^−8', 0.05), '3e-8', true], [n('3.0 × 10^−8', 0.05), '0', false], [n('3.0 × 10^−8', 0.05), '3', false],
    [n('1.6×10⁻¹⁹', undefined), '0', false], [n('1.6×10⁻¹⁹', undefined), '1.6e-13', false], [n('1.6×10⁻¹⁹', undefined), '1.602e-19', true], [n('10⁻¹⁹', undefined), '0', false],
    [n('10^-3', 0.5), '0.001', true], [n('10^-3', 0.5), '10', false],
    [n('3/2', 0.5), '1.5', true], [n('3/2', 0.5), '3/2', true], [n('3/2', 0.5), '1', false], [n('3/2', 0.5), '2', false],
    [n('2/3', 0.5), '0.67', true], [n('2/3', 0.5), '0.6', false], [n('1/4', undefined), '0', false],
    [n('3 1/2', 0.5), '3.5', true], [n('3 1/2', 0.5), '15.5', false],
    [n('10/3', 0.5), '3.3', true], [n('10/3', 0.5), '3', false], [n('50/3', 0.5), '16.7', true], [n('100/3', undefined), '33.3', true],
    [n('1000/7', undefined), '143', true], [n('1000/7', undefined), '142.9', true], [n('1000/7', undefined), '142', false],
    // What the author stated stands.
    [n('100/3', 0.5), '33', true], [n('1000/7', 0.5), '143', true],
    [n('3/2', 0.1), '1.45', true], [n('19.6', 0.5), '20', true], [n('3.0e8', 1e6), '2.99e8', true],
    [genes, 'aa', true], [genes, 'AA', false], [genes, 'Aa', false], [power, '5 MW', true], [power, '5 mW', false],
    // A capital that decides nothing is still forgiven.
    [{ type: 'multiple_choice', options: ['Paris', 'Rome'], correct_answer: 'paris' }, 'Paris', true],
];
for (const [q, typed, expected] of STORED) {
    const verdicts = [gradeLocally(q, typed), gradeLocallyClient(q, typed)];
    check(`${JSON.stringify(typed)} for ${q.correct_answer}${q.options ? ` among ${q.options.join(', ')}` : ` (stored ±${q.tolerance})`} is ${expected ? 'right' : 'wrong'}`,
        verdicts.every(v => v === expected), verdicts.join());
}
check('a key that fits two options only by its capitals is no key, on both sides',
    hasUsableKey({ ...genes, options: ['AA', 'aa'], correct_answer: 'aA' }) === false
    && client.hasUsableKey({ ...genes, options: ['AA', 'aa'], correct_answer: 'aA' }) === false && hasUsableKey(genes) && client.hasUsableKey(genes));
const meant = (options, correct_answer) => normalizeQuestionFormat({ question: 'Which?', type: 'multiple_choice', options, correct_answer, explanation: 'x' })?.correct_answer ?? null;
check('a loosely written key names the option with its capitals', meant(['5 mW', '5 MW'], 'B) 5 MW.') === '5 MW');
check('…a decimal is no enumerator', meant(['2.5', '3.5'], '3.5.') === '3.5', String(meant(['2.5', '3.5'], '3.5.')));
check('…and a key that could be either is dropped', meant(['5 mW', '5 MW'], '5 mw') === null);

// ---------------------------------------------------------------------------
section('numeric: a number typed the ordinary way');

// What people type, the number it is, and the other number the same characters
// can mean. Both graders are run on every row, against a key of each reading:
// the first is right, the other is not, and what has no reading is never right.
const { typedNumber } = await import(B + 'typedNumber.js');
const TYPED_NUMBERS = [
    ['9.81', 9.81], ['0,5', 0.5], ['.5', 0.5], [',5', 0.5], ['5.', 5], ['19.60', 19.6], ['1234,567', 1234.567], ['0,125', 0.125], ['+3', 3],
    ['3 1/2', 3.5], ['-3 1/2', -3.5], ['−3 1/2', -3.5], ['1 250 1/2', 1250.5], ['1,000 1/2', 1000.5], ['1.000½', 1000.5], ['3 125/1000', 3.125], ['3/4', 0.75], ['7 / 2 m', 3.5], ['1,5/2', 0.75],
    ['½', 0.5], ['3½', 3.5], ['-2¾', -2.75], ['1⁄2', 0.5],
    ['v = 9.81', 9.81], ['x=5', 5], ['x = -3', -3], ['F_net = 12 N', 12], ['f(2) = 3 1/2', 3.5], ['≈ 9.8', 9.8], ['v = s/t = 4', 4],
    ['1 000 000', 1e6], ["1'000", 1000], ['1\u202f000\u00a0000', 1e6], ['1.234,56', 1234.56], ['1,234.56', 1234.56], ['1,000,000', 1e6], ['12,34,567', 1234567], ['3.141 592 65', 3.14159265],
    ['€ 1.250,-', 1250], ['1,250.-', 1250], ['12.500,--', 12500], ['1.000.000,-', 1000000], ['1.250.-', 1.25, 1250], ['1.250,', 1.25, 1250], ['1,250', 1.25, 1250], ['1.250', 1.25, 1250], ['-1,250', -1.25, -1250], ['x = 1,250', 1.25, 1250], ['12.500 kg', 12.5, 12500], ['2 x 105', 2e5, 210], ['9.81 × 102', 981, 1000.62], ['1.5/1,250', 1.2, 0.0012],
    ['3.0 × 10^8', 3e8], ['3 · 10⁸ m/s', 3e8], ['2*10^-3', 0.002], ['6,02E23', 6.02e23], ['10^3', 1000], ['10⁻²', 0.01], ['10⁻2', 0.01], ['1,250 × 10^3', 1250, 1250000], ['1,250e3', 1250, 1250000], ['1,234,567/1,234', 1234567 / 1234],
    ['9.8 m/s^2', 9.8], ['4 kg m s-2', 4], ['50%', 50], ['50٪', 50], ['20 °C', 20], ['$5', 5], ['-€5,50', -5.5], ['5 ₩', 5], ['₺5', 5], ['5¢', 5], ['5。', 5], ['5।', 5], ['5۔', 5], ['٣٫٥', 3.5], ['３．５', 3.5],
    ...['abc', '1/0', '-', 'v =', '2x = 10', 'x + 1 = 5', 'x- 1 = 4', 'x != 5', 'y = 3x', '1,250 × 105', '0.234 5/6', '3 1', '1,000,00', '2.5.5', '3 or 4', '5-3', '2 + 3', '5 × 3', '12:30', '3 5/2', '2 100/300', '1,250/2.500', '3π', '2^3',
        'x = 1, y = 2', '>5', '19.6 ± 0.1', '1/2/3', '--5', '5'.repeat(101)].map(t => [t, null]),
];
const marked = (key, typed) => [gradeLocally, gradeLocallyClient].map(g => g({ type: 'numeric', correct_answer: String(key), tolerance: 0 }, typed)).join();
for (const [typed, value, other = null] of TYPED_NUMBERS) {
    const read = typedNumber(typed);
    const verdicts = value === null ? marked(parseNumber(typed) ?? 5, typed) === 'false,false'
        : marked(value, typed) === 'true,true' && (other === null || marked(other, typed) === 'false,false');
    check(`${JSON.stringify(typed.slice(0, 20))} is ${value === null ? 'not one number' : value}${other === null ? '' : ` or ${other}`}, and marked so on both sides`,
        (read?.value ?? null) === value && (read?.other ?? null) === other && verdicts, JSON.stringify(read));
}
check('"1,25" is not an answer to 125, and a key typed as it is stored is', marked(125, '1,25') === 'false,false' && marked('3×10⁸', '3×10⁸') === 'true,true'
    && !gradeLocally({ type: 'numeric', correct_answer: 5, tolerance: 0 }, '') && marked('1.250,', '1.250,') === 'false,false' && marked('1.250,', '1250') === 'true,true');

// The box: what it says, and what it asks before the answer is marked.
// React looks for a window when it loads, so there is one first.
const dom = new (require('jsdom').JSDOM)('<!doctype html><body></body>', { url: 'http://localhost/', pretendToBeVisual: true });
const globalsBefore = Object.fromEntries(['window', 'document', 'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT'].map(k => [k, globalThis[k]]));
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true });
const box = await import(pathToFileURL(await bundleClient('number-box.ts', `
    export * from './src/components/answer/numberReading';
    export { setNumberPreference } from './src/utils/numberFormat';
    import * as React from 'react';
    import { createRoot } from 'react-dom/client';
    import i18n from 'i18next';
    import { initReactI18next } from 'react-i18next';
    import NumericInput from './src/components/answer/NumericInput';
    export const boot = () => i18n.use(initReactI18next).init({ lng: 'en', resources: {} });
    export const act = React.act;
    export const mount = (el, props) => { const r = createRoot(el); act(() => r.render(React.createElement(NumericInput, props))); return () => act(() => r.unmount()); };
`, { jsx: 'automatic', banner: { js: "import { createRequire as cr } from 'node:module'; const require = cr(import.meta.url);" } })).href);
const POINT = '1,234.5', COMMA = '1.234,5';
const ask = { type: 'numeric', question: 'How far?', unit: 'm' };
const saidOf = (text, style, course) => {
    box.setNumberPreference(style);
    const r = box.readingOf(ask, text, box.decimalMarks(course));
    return `${r.state}${r.shown ? ` ${r.shown}` : ''}${r.options ? ` ${r.options.map(o => `${o.shown}=${o.text}`).join(' ')}` : ''}`;
};
for (const [why, text, style, course, said] of [
    ['a plain number says nothing', '9.81', POINT, 'en', 'plain'],
    ['nor does a comma to someone who writes one', '3,5', COMMA, 'nl', 'plain'],
    ['a comma is read back to someone who writes a point', '3,5', POINT, 'en', 'read 3.5'],
    ['a mixed number is read back', '3 1/2', POINT, 'en', 'read 3.5'],
    ['a typed unit is read back in the question\'s', '1.5 km', POINT, 'en', 'read 1.5\u00a0m'],
    ['the question\'s own unit is not', '1.5 m', POINT, 'en', 'plain'],
    ['a comma before three digits is asked about in English', '1,250', POINT, 'en', 'ask 1250=1250 1.25=1,250'],
    ['a comma left at the end is asked about even where a point is the decimal mark', '1.250,', POINT, 'en', 'ask 1250=1250, 1.25=1.250,'],
    ['and is a decimal where both the reader and the course write it so', '1,250', COMMA, 'nl', 'plain'],
    ['but asked when only one of them does', '1,250', COMMA, 'en', 'ask 1250=1250 1,25=1,250'],
    ['a point before three digits is asked about in Dutch', '1.250', COMMA, 'nl', 'ask 1250=1250 1,25=1.250'],
    ['a lost caret is always asked about', '2 x 105', POINT, 'en', 'ask 210=210 200\u202f000=2 x 105'],
    ['so is one after a decimal, in the reader\'s mark', '2,5 x 105', COMMA, 'nl', 'ask 262,5=262,5 250\u202f000=2,5 x 105'],
    ['two numbers are no number', '3 or 4', POINT, 'en', 'unreadable'],
    ['a small number is not rounded to nothing', '1/3000', POINT, 'en', 'plain'],
]) check(why, saidOf(text, style, course) === said, saidOf(text, style, course));
box.setNumberPreference(POINT);
check('an answer marked before this reading, with another verdict, is left alone',
    box.markedReading({ ...ask, correct_answer: '3.5' }, '3 1/2', false, '.').state === 'plain' && box.markedReading({ ...ask, correct_answer: '3 or 4' }, '3 or 4', true, '.').state === 'plain'
    && box.markedReading({ ...ask, correct_answer: '7' }, '3 1/2', false, '.').state === 'read');
{
    await box.boot();
    const el = document.body.appendChild(document.createElement('div'));
    let sent = 0, changed = null;
    const type = (value, projectId) => box.mount(el, { question: ask, projectId, value, onChange: (v) => { changed = v; }, onSubmit: () => { sent++; } });
    const enter = () => box.act(() => { el.querySelector('input').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    const press = (label) => box.act(() => { [...el.querySelectorAll('button')].find(b => b.textContent === label).click(); });
    let off = type('1,250');
    enter();
    check('Enter does not hand in a number that reads two ways', sent === 0 && el.querySelectorAll('button').length === 2, el.textContent);
    press('1250');
    check('picking the thousands writes them without the mark', changed === '1250');
    press('1.25');
    check('picking the decimal keeps the text, says how it is read, and holds the caret',
        changed === '1250' && el.textContent.includes('Read as 1.25') && document.activeElement === el.querySelector('input'), el.textContent);
    enter();
    check('and Enter hands it in then', sent === 1);
    off(); off = type('3 or 4'); enter();
    check('an unreadable answer is not handed in, and the box says so',
        sent === 1 && el.querySelector('input').getAttribute('aria-invalid') === 'true' && /can't be read as one number/.test(el.textContent), el.textContent);
    off(); off = type('1.250', 99); enter();
    check('a point is asked about while the course, and so its decimal mark, is not known', sent === 1 && el.querySelectorAll('button').length === 2, el.textContent);
    off(); el.remove(); dom.window.close();
    Object.assign(globalThis, globalsBefore);
}

// ---------------------------------------------------------------------------
section('numeric: what a question may not be');

check('a sound calculation has no defects',
    questionDefects({ question: rawNum.question, ...num, type: 'numeric' }).length === 0,
    questionDefects({ question: rawNum.question, ...num, type: 'numeric' }).join('; '));
check('a key with the unit baked into it is a defect',
    questionDefects({ question: rawNum.question, ...num, type: 'numeric', correct_answer: '19.6 m' }).some(d => /unit/.test(d)));
check('…but an exponent is not a unit',
    questionDefects({ question: rawNum.question, ...num, type: 'numeric', correct_answer: '3.0e8', tolerance: 1e6 }).length === 0);
check('a tolerance that swallows the answer is a defect',
    questionDefects({ question: rawNum.question, ...num, type: 'numeric', tolerance: 15 }).some(d => /half/.test(d)));

// ---------------------------------------------------------------------------
section('fill_in: spelling is graded, typography is not');

// The whole honesty of this format is one function, and it exists in two
// languages: the client grades the feed and the quiz, the server grades the
// placement probe and anything an assessment reaches. A fold that happens on
// one side only marks the same learner right in one screen and wrong in the
// next — so, like the number parsers above, both are run against ONE table.
// Each row is something a learner really types.
const TYPED = [
    ['om', 'om', true, 'the plain case'],
    ['Om', 'om', true, 'a capital at the start of a sentence is not an error'],
    ['  om  ', 'om', true, 'surrounding space is not an error'],
    ['om.', 'om', true, 'nor is a full stop they typed out of habit'],
    ['het boek,  het adres', 'Het boek, het adres.', true, 'a dictation cannot hear a comma'],
    ['dont', "don't", true, 'an apostrophe is DELETED, not turned into a space'],
    ['email', 'e-mail', true, '…and so is a hyphen'],
    ['’s morgens', "'s morgens", true, 'a curly apostrophe is the same apostrophe'],
    ['om ', 'op', false, 'the wrong word is still the wrong word'],
    ['een', 'één', false, 'a diacritic is a letter here, not decoration'],
    ['gewerk', 'gewerkt', false, 'a missing letter is a spelling mistake'],
    ['', 'om', false, 'an empty box answers nothing'],
    ['   ', 'om', false, '…nor does a box of spaces'],
    // A sign that makes another answer is graded.
    ['3', '-3', false, 'a minus left out is another number'],
    ['+3', '-3', false, '…and so is a plus'],
    ['−3', '-3', true, 'a typeset minus is the same minus'],
    ['3', '+3', true, 'a plus in front of a number says nothing'],
    ['x < 2', 'x > 2', false, 'a relation reversed'],
    ['x>2', 'x > 2', true, 'spacing around a sign is typography'],
    ['x >= 2', 'x ≥ 2', true, 'a relation as a keyboard has it'],
    ['x > 2', 'x ≥ 2', false, '…is not the strict one'],
    ['10^3', '10^-3', false, 'an exponent with its minus left out'],
    ['10⁻³', '10^-3', true, 'raised digits'],
    ['103', '10^3', false, 'a power is not the digits side by side'],
    ['x2', 'x²', true, 'a square typed without its caret'],
    ['x+2', 'x-2', false, 'the wrong operator'],
    ['x-2', 'x - 2', true, 'the right one, closed up'],
    ['0,5', '0.5', true, 'a decimal comma'],
    ['05', '0.5', false, 'a decimal mark left out'],
    ['450', '4,50', false, '…of a price'],
    ['1250', '1,250', true, 'a mark that may only part thousands'],
    ['10.30', '10:30', true, 'a clock time either way'],
    ['12', '1/2', false, 'a fraction bar left out'],
    ['Na', 'Na+', false, 'a charge left out'],
    ['Ca2+', 'Ca²⁺', true, 'a charge typed on one line'],
    ['Cl+', 'Cl-', false, 'the wrong charge'],
    ['H2O', 'H₂O', true, 'a lowered digit'],
    ['C', 'C#', false, 'a sharp is part of the name'],
    ['A ∩ B', 'A ∪ B', false, 'any other mathematical sign'],
    ['कताब', 'किताब', false, 'a vowel sign is a letter in Hindi'],
    ['كتاب', 'كِتاب', true, 'a vowel mark in Arabic may be left out'],
    ['x', '-x', false, 'a minus before a letter'],
    ['+x', '-x', false, '…or a plus for it'],
    ['x', '+x', true, 'a plus in front says nothing'],
    ['-x', 'x', false, 'a minus that was not asked for'],
    ['π', '-π', false, 'a minus before a symbol'],
    ['√2', '-√2', false, '…a root'],
    ['kx', '-kx', false, '…a product'],
    ['a/b', '-a/b', false, '…a fraction'],
    ['cos x', '−cos x', false, '…a function'],
    ['e^x', '-e^x', false, '…a power'],
    ['(∞, 0)', '(−∞, 0)', false, '…infinity'],
    ['x → ∞', 'x → −∞', false, '…at the end of a limit'],
    ['$3', '-$3', false, '…a price'],
    ['-3 $', '-$3', true, '…its sign of money on either side'],
    ['x<-y', 'x < -y', true, 'less than minus is no arrow'],
    ['x<-y', 'xy', false, '…and is not nothing'],
    ['x<-π', 'x < -π', true, '…before a symbol'],
    ['x<-.5', 'x < -.5', true, '…before a bare decimal'],
    ['A -> B', 'A → B', true, 'an arrow is typed any way'],
    ['x ± 3', 'x + -3', false, 'plus a minus three is one number, not two'],
    ['x*2', 'x-2', false, 'a product is not a difference'],
    ['x^2', 'x-2', false, '…nor is a power'],
    ['x = 1', 'x -= 1', false, 'an assignment that also subtracts'],
    ['x = 2', 'x *= 2', false, '…or multiplies'],
    ['Nm', 'N·m', true, 'the dot in a product of units may be left out'],
    ['N m', 'N·m', true, '…or be a space'],
    ['N*m', 'N·m', true, '…or an asterisk'],
    ['kWh', 'kW·h', true, '…in any unit'],
    ['2x', '2·x', true, '…or before a letter'],
    ['ab', 'a*b', true, '…or between two'],
    ['a+b', 'a*b', false, 'a sum is not a product'],
    // And what looks like a sign in ordinary words is not.
    ['col.legi', 'col·legi', true, 'a raised dot inside a word'],
    ['parallel', 'paral·lel', true, '…left out'],
    ['Lehrerinnen', 'Lehrer*innen', true, 'an asterisk inside a word'],
    ['the cell wall', 'the **cell** wall', true, 'bold marks in a key'],
    ['ed', '-ed', true, 'the dash before a longer ending'],
    ['e/en', '-e/-en', true, '…before each of two'],
    ['-s', 's', true, 'an ending typed with its dash'],
    ['covid19', 'COVID-19', true, 'a hyphen inside a name'],
    ['t', '-t', true, 'the dash before an ending'],
    ['ctrl-c', 'Ctrl+C', true, 'two keys pressed together'],
    ['strong', '<strong>', true, 'the brackets around a tag'],
    ['31/12/2026', '31-12-2026', true, 'a date, whatever parts it'],
    ['its', "it's", true, 'an apostrophe'],
    ...[
        ['the minus of a unit typed without its caret', ['m s-1', 'm s^-1'], ['mol dm-3', 'mol dm⁻³'], ['s-1', 's^-1']],
        ['the dot between two units', ['Nm/s', 'N·m/s'], ['N·m/s', 'Nm/s'], ['W/mK', 'W/(m·K)'], ['N-m', 'N·m'], ['kW-h', 'kW·h']],
        ['a reaction arrow or an implication', ['2H2 + O2 => 2H2O', '2H2 + O2 → 2H2O'], ['2H2 + O2 = 2H2O', '2H2 + O2 → 2H2O'], ['N2 + 3H2 <=> 2NH3', 'N2 + 3H2 ⇌ 2NH3'], ['x => 0', 'x → 0'], ['x => 0', 'x ≥ 0']],
        ['the dot of a hydrate', ['CuSO4.5H2O', 'CuSO4·5H2O'], ['CuSO4·5H2O', 'CuSO4.5H2O'], ['CuSO4 5H2O', 'CuSO₄·5H₂O'], ['CaSO4.0.5H2O', 'CaSO4·0.5H2O']],
        ['the dash of a word ending', ['y', '-y'], ['ch', '-ch'], ['ω', '-ω'], ['the suffix y', 'the suffix -y'], ['stem + ed', 'stem + -ed'], ['V + ing', 'V + -ing'], ['ge + stam + t', 'ge- + stam + -t'], ['t d', '-t / -d'], ['t / d', '-t / -d']],
        ['the arrow of a menu path', ['File → Save', 'File > Save'], ['File -> Save', 'File > Save'], ['File Save', 'File > Save']],
        ['a product written another way beside a spaced sign', ['y = m*x + c', 'y = mx + c'], ['y=mx+c', 'y = mx + c'], ['v = u + a*t', 'v = u + at'], ['E - I*R', 'E - IR'], ['go to', 'go - to']],
        ['a subtraction, spaced or not', ['(n - m)!', '(n-m)!'], ['a-h', 'a - h'], ['w - h', 'w-h'], ['x^(n - m)', 'x^(n-m)'], ['- b/2a', '-b/2a'], ['- y', '-y']],
        ['a unit under a bar, or with a hyphen for its dot', ['J/kg/K', 'J/(kg·K)'], ['W/m/K', 'W/(m·K)'], ['J-s', 'J·s'], ['V-m', 'V·m'], ['Ω-m', 'Ω·m'], ['c / a', 'c/a']],
        ['factors in another order', ['(x+2)(x-2)', '(x-2)(x+2)'], ['2(x+3)(x+1)', '2(x+1)(x+3)']],
        ['a sign written another way', ['Na+-K+ pump', 'Na+/K+ pump'], ['Na⁺-K⁺ pump', 'Na+/K+ pump'], ["<a href='#'>", '<a href="#">'], ['√ 2', '√2'], ['6.162', '6:162'], ['pH', 'pH ↑']],
        ['a dash, a slash or a space of the keyboard', ['1914—1918', '1914-1918'], ['na', 'n/a'], ['IO', 'I/O'], ['B +', 'B+'], ['kmh', 'km/h']],
    ].flatMap(([why, ...pairs]) => pairs.map(([typed, key]) => [typed, key, true, why])),
    ...[
        ['m s^1', 'm s^-1'], ['s1', 's^-1'], ['x-2', 'x^2'], ['x^2', 'x-2'], ['10-3', '10^-3'], ['a-b', 'a·b'], ['W-m', 'W/m'], ['a-b', 'a/b'], ['32', '3/2'],
        ['v = u - at', 'v = u + at'], ['ΔG = ΔH + TΔS', 'ΔG = ΔH - TΔS'], ['T = mg - ma', 'T = mg + ma'], ['U + TΔS', 'U - TΔS'], ['y = mx - c', 'y = mx + c'], ['y=mx-c', 'y = mx + c'], ['b/2a', '-b/2a'],
        ['ca', 'c/a'], ['x ≥ 2', 'x → 2'], ['A ≥ B', 'A → B'], ['AB = CD', 'AB > CD'], ['Fe = Cu', 'Fe > Cu'], ['pH ↓', 'pH ↑'], ['(x-2)(x-2)', '(x-2)(x+2)'], ['3(x+3)(x+1)', '2(x+1)(x+3)'],
        ['x > 2', 'x => 2'], ['x → 2', 'x < -2'], ['File < Save', 'File > Save'], ['4·5', '4.5'], ['25 H2O', '2.5 H2O'], ['x=y', 'x = -y'], ['y = kx', 'y = -kx'], ['3-2', '3--2'], ['2x3', '2x+3'], ['x 2', 'x - 2'],
    ].map(([typed, key]) => [typed, key, false, 'a sign that makes another answer, beside the ones that do not']),
];
for (const [typed, key, expected, why] of TYPED) {
    const q = { type: 'fill_in', correct_answer: key };
    const server = gradeLocally(q, typed);
    const clientVerdict = gradeLocallyClient(q, typed);
    check(`${JSON.stringify(typed)} vs key ${JSON.stringify(key)} is ${expected} — ${why}`,
        server === expected && clientVerdict === expected, `server ${server}, client ${clientVerdict}`);
}

check('both sides reduce a typed answer to the same string',
    TYPED.every(([typed]) => normalizeTyped(typed) === client.normalizeTyped(typed)));

// A learner who was RIGHT and was marked wrong stops trusting the course, so
// the author's declared variants are part of the key on both sides.
const withAccept = { type: 'fill_in', correct_answer: 'de krant', accept: ['het dagblad'] };
check('the accepted set is the key plus its variants, on both sides',
    JSON.stringify(acceptedAnswers(withAccept)) === JSON.stringify(['de krant', 'het dagblad'])
    && JSON.stringify(client.acceptedAnswers(withAccept)) === JSON.stringify(['de krant', 'het dagblad']),
    JSON.stringify(acceptedAnswers(withAccept)));
check('a declared variant is accepted, server and client',
    gradeLocally(withAccept, 'Het dagblad!') === true && gradeLocallyClient(withAccept, 'Het dagblad!') === true);
check('an undeclared near-miss is not',
    gradeLocally(withAccept, 'de kranten') === false && gradeLocallyClient(withAccept, 'de kranten') === false);

const rawFill = {
    question: 'Vul het juiste voorzetsel in: Wij komen ___ 9.45 uur.',
    type: 'fill_in',
    correct_answer: 'om',
    accept: ['Om.', 'omstreeks', 'omstreeks'],
    explanation: 'A clock time takes "om".',
};
const fill = normalizeQuestionFormat(rawFill);
check('a sound gap normalises', fill?.correct_answer === 'om');
{
    const began = Date.now();
    for (const text of ['x-'.repeat(10_000), '-'.repeat(20_000), 'x- '.repeat(7_000), 'a'.repeat(20_000) + '-1', 'x-'.repeat(240), '-'.repeat(490), 'x*-'.repeat(160)]) {
        gradeLocally({ type: 'fill_in', correct_answer: text }, `${text}y`);
    }
    const took = Date.now() - began;
    check('a pasted page of dashes is marked without a pause', took < 3000, `${took} ms`);
}
check('a variant that grades the same as the key is dropped, not stored twice',
    JSON.stringify(fill?.accept) === JSON.stringify(['omstreeks']), JSON.stringify(fill?.accept));
check('a variant that differs by a sign is kept: it is another answer',
    JSON.stringify(normalizeQuestionFormat({ ...rawFill, correct_answer: '3', accept: ['-3', '+3'] })?.accept) === JSON.stringify(['-3']));
check('a key with nothing gradeable in it is refused, never served',
    normalizeQuestionFormat({ ...rawFill, correct_answer: '...' }) === null);
check('…and so is an empty one', normalizeQuestionFormat({ ...rawFill, correct_answer: '   ' }) === null);
check(`no more than ${MAX_ACCEPTED_ANSWERS} variants are kept`,
    normalizeQuestionFormat({ ...rawFill, accept: Array.from({ length: 20 }, (_, i) => `variant ${i}`) })
        .accept.length === MAX_ACCEPTED_ANSWERS);

check('a sound gap has no defects',
    questionDefects({ question: rawFill.question, type: 'fill_in', ...fill }).length === 0,
    questionDefects({ question: rawFill.question, type: 'fill_in', ...fill }).join('; '));
// The failure this rule exists for: a question whose stem already spells the
// answer measures reading, not knowledge.
check('a stem that already contains the answer is a defect',
    questionDefects({
        question: 'Het voltooid deelwoord van werken is gewerkt. Vul in: ik heb ___.',
        type: 'fill_in', correct_answer: 'gewerkt', explanation: 'x',
    }).some(d => /already contains/.test(d)));
// Precision over recall: a two- or three-letter key inside a sentence of the
// same language is a coincidence, not a giveaway.
check('…but a short word appearing in the stem is not',
    questionDefects({
        question: 'Vul in: ik ___ de krant elke ochtend.',
        type: 'fill_in', correct_answer: 'de', explanation: 'x',
    }).length === 0);
check('…and a long key that only appears as part of another word is not',
    questionDefects({
        question: 'Wat is het voltooid deelwoord van werken?',
        type: 'fill_in', correct_answer: 'gewerkt', explanation: 'x',
    }).length === 0);
check('an answer too long to type back exactly is a defect',
    questionDefects({
        question: 'Schrijf op wat je hoort.', type: 'fill_in',
        correct_answer: 'woord '.repeat(50), explanation: 'x',
    }).some(d => /too long/.test(d)));

// ---------------------------------------------------------------------------
section('both reducers dispatch through the registry');

const HASH = 'a'.repeat(64);
const fed = normalizeFeedQuestion({ ...rawCode, media: [{ hash: HASH, kind: 'image' }] });
check('the feed accepts a code question', fed?.type === 'code' && fed.language === 'python');
check('…and still carries its media through the format dispatch', fed?.media?.[0]?.hash === HASH);
check('the feed accepts an ordering', normalizeFeedQuestion(rawSeq)?.type === 'sequence');
check('the feed still drops an unknown format', normalizeFeedQuestion({ ...rawCode, type: 'essay' }) === null);
const mc = normalizeFeedQuestion({
    question: 'Which planet is largest?', type: 'multiple_choice', options: ['Mars', 'Jupiter', 'Venus', 'Earth'],
    correct_answer: 'b) Jupiter.', explanation: 'Jupiter, by mass and radius.',
});
check('multiple choice still resolves an enumerated key against the options', mc?.correct_answer === 'Jupiter');
check('…and still shuffles them', mc?.options.length === 4 && ['Mars', 'Jupiter', 'Venus', 'Earth'].every(o => mc.options.includes(o)));

check('the feed accepts a calculation', normalizeFeedQuestion(rawNum)?.type === 'numeric');

// A quiz is a row with a real foreign key, so the gate makes the node it hangs
// off, rather than borrowing a node some other module happens to create: a
// missing node would fail on a constraint that says nothing about answer
// formats.
const { default: db } = await import(B + 'database.js');
const quizProject = db.prepare('INSERT INTO projects (name, position) VALUES (?, 0)').run('answer formats').lastInsertRowid;
const quizNode = db.prepare('INSERT INTO nodes (project_id, title, position) VALUES (?, ?, 0)').run(quizProject, 'a topic to hang a quiz on').lastInsertRowid;

const quizText = JSON.stringify([rawCode, rawSeq, rawNum, {
    question: 'Which planet is largest?', type: 'multiple_choice', options: ['Mars', 'Jupiter', 'Venus', 'Earth'],
    correct_answer: 'Jupiter', explanation: 'Jupiter, by mass and radius.',
}]);
const defaultQuiz = finalizeQuiz(quizNode, quizText, false);
check('a saved quiz admits the locally graded ordering by default',
    defaultQuiz.questions.some(x => x.type === 'sequence'));
check('…and multiple choice', defaultQuiz.questions.some(x => x.type === 'multiple_choice'));
// The point of grading a calculation locally: a mastery check has to reach a
// verdict with no model in the room, so without this format the strongest thing
// an assessment could ask a physics topic is "pick one of four".
check('…and a calculation, which a mastery check can now grade with no model',
    defaultQuiz.questions.some(x => x.type === 'numeric'));
check('…but not code, which needs the checker', !defaultQuiz.questions.some(x => x.type === 'code'));
check('code is admitted when the learner asked for it by name',
    finalizeQuiz(quizNode, quizText, false, { questionType: 'code' }).questions.some(x => x.type === 'code'));

// ---------------------------------------------------------------------------
section('mechanical defects for the new formats');

check('a sound code question has no defects', questionDefects({ question: rawCode.question, ...code, type: 'code' }).length === 0,
    questionDefects({ question: rawCode.question, ...code, type: 'code' }).join('; '));
check('a code question with no language is a defect',
    questionDefects({ question: rawCode.question, ...code, type: 'code', language: '' }).some(d => /language/.test(d)));
check('a starter equal to the solution is a defect',
    questionDefects({ question: rawCode.question, ...code, type: 'code', starter: code.correct_answer }).some(d => /starter/.test(d)));
check('a sound ordering has no defects', questionDefects({ question: rawSeq.question, ...seq, type: 'sequence' }).length === 0,
    questionDefects({ question: rawSeq.question, ...seq, type: 'sequence' }).join('; '));
check('an ordering whose key does not list its items is a defect',
    questionDefects({ question: rawSeq.question, ...seq, type: 'sequence', correct_answer: '["x","y","z","w"]' }).some(d => /key/.test(d)));
check('a numbered item gives the order away',
    questionDefects({ question: rawSeq.question, ...seq, type: 'sequence', items: ['1. first', ...seq.items.slice(1)] }).some(d => /number/.test(d)));

// ---------------------------------------------------------------------------
section('the feed chooses a format from what the segment shows');

check('a python fence earns a code question', codeLanguageIn('Some prose.\n\n```python\nprint(1)\n```\n') === 'python');
check('a visual fence is not code', codeLanguageIn('```mermaid\ngraph TD; A-->B\n```') === null);
check('a text fence is not code, but the language after it is',
    codeLanguageIn('```text\noutput\n```\n\n```js\nlet x = 1;\n```') === 'js');
check('an untagged fence names no language', codeLanguageIn('```\nfoo\n```') === null);
// Every spelling the reader draws as a 3D scene is a visual everywhere a lesson is read.
for (const lang of ['scene3d', '3d', 'scene-3d']) {
    const lesson = `Some prose.\n\n\`\`\`${lang}\nconst a = 2 * 3;\nconst b = a + 4;\nsphere({r: 1});\n\`\`\`\n\nMore prose.`;
    check(`a ${lang} fence is not a language to answer in`, codeLanguageIn(lesson) === null, codeLanguageIn(lesson));
    check(`a ${lang} fence is taken out before the audit reads the prose`, !lesson.replace(SPEC_FENCE_RE, '').includes('const a'));
    check(`a ${lang} fence reads back as a figure`, !specFencesForReading(lesson).includes('const a'), specFencesForReading(lesson));
}
// Hyphenated spellings the reader draws as an animation or a sketch stay figures too.
for (const lang of ['p5-js', 'svg-anim', 'svg-animation']) {
    const lesson = `Some prose.\n\n\`\`\`${lang}\nconst a = 2 * 3;\n\`\`\`\n\nMore prose.`;
    check(`a ${lang} fence is taken out before the audit reads the prose`, !lesson.replace(SPEC_FENCE_RE, '').includes('const a'));
    check(`a ${lang} fence reads back as a figure`, !specFencesForReading(lesson).includes('const a'), specFencesForReading(lesson));
}
check('a three.js fence stays code', codeLanguageIn('```threejs\nconst r = new THREE.WebGLRenderer();\n```') === 'threejs');
check('three numbered steps read as a procedure', countsProcedure('1. Melt\n2. Whisk\n3. Cook\n'));
check('two do not', !countsProcedure('1. Melt\n2. Whisk\n'));

// ---------------------------------------------------------------------------
section('assemble: pieces into gaps, graded on the whole arrangement');

// The three jobs the format exists for, as an author writes them. The same
// three are the hand-made fixtures walked in the browser.
const SENTENCE = {
    question: 'Zet de woorden op hun plaats.',
    type: 'assemble',
    template: 'Ik blijf thuis, omdat ___ ___ ___ ___.',
    correct_answer: ['ik', 'morgen', 'moet', 'werken'],
    // A verb cluster in a subclause may also end on the modal.
    accept: [['ik', 'morgen', 'werken', 'moet']],
    distractors: ['werk'],
    explanation: 'In een bijzin met omdat staan de werkwoorden achteraan.',
};
const EQUATION = {
    question: 'Balance the equation for burning methane.',
    type: 'assemble',
    template: 'CH₄ + ___ O₂ → ___ CO₂ + ___ H₂O',
    correct_answer: ['2', '1', '2'],
    distractors: ['3', '4'],
    reuse: true,
    explanation: 'Four H on the left need two H₂O; then four O on the right need two O₂.',
};
// Lettered rows need their picture: an imported question carries one, and
// without it the question cannot be answered (a defect, checked below).
const PICTURE = [{ hash: 'a'.repeat(64), kind: 'image', name: 'plant-cell.png', alt: 'A plant cell with four parts lettered A to D' }];
const LABELS = {
    question: 'Name each lettered part of the plant cell.',
    type: 'assemble',
    template: 'A ___\nB ___\nC ___\nD ___',
    correct_answer: ['cell wall', 'nucleus', 'chloroplast', 'vacuole'],
    distractors: ['ribosome'],
    media: PICTURE,
    explanation: 'The wall is the outer line, the vacuole the large space in the middle.',
};

check('both halves of the registry know assemble',
    FORMAT_IDS.includes('assemble') && client.FORMAT_IDS.includes('assemble'),
    `server ${FORMAT_IDS.includes('assemble')}, client ${client.FORMAT_IDS?.includes?.('assemble')}`);
check('…and it is answered by building, not by one choice',
    client.ANSWER_FORMATS.assemble?.commitsOnSelect === false && client.ANSWER_FORMATS.assemble?.blockAnswer === true);
// An untouched ordering IS an answer (the served order); an untouched
// assembly is not one, so the empty gaps are never graded as the attempt.
check('an untouched assemble input answers nothing, unlike an untouched ordering',
    client.defaultAnswer?.({ type: 'assemble', template: 'a ___ ___', tokens: ['x', 'y', 'z'] }) === ''
    && client.defaultAnswer?.({ type: 'sequence', items: ['x', 'y', 'z'] }) === '["x","y","z"]');
{
    // A half-built answer is not checked: a stray tap on Check while gaps are
    // empty would grade the attempt wrong (both bystanders tripped on it).
    const q = { type: 'assemble', template: 'a ___ b ___', tokens: ['x', 'y', 'z'] };
    const complete = client.answerIsComplete;
    const cases = [
        [q, '', false], [q, '["x",null]', false], [q, '[null,"y"]', false], [q, '["x"]', false],
        [q, '["x","y"]', true], [q, 'not json', false],
        [{ type: 'short_answer' }, '', false], [{ type: 'short_answer' }, ' ', false], [{ type: 'short_answer' }, 'x', true],
        [{ type: 'sequence', items: ['a', 'b', 'c'] }, '["c","b","a"]', true],
    ];
    const wrong = typeof complete === 'function' ? cases.filter(([qq, a, want]) => complete(qq, a) !== want) : cases;
    check('Check waits for every gap of an assembly, and for any answer elsewhere', wrong.length === 0,
        wrong.map(([qq, a]) => `${qq.type} ${JSON.stringify(a)}`).join('; '));
    check('…and the feed card asks that, not whether anything was entered',
        /submittable\s*=\s*answerIsComplete\(\s*question\s*,\s*answer\s*\)/.test(readFileSync(new URL('../src/components/feed/InlineQuestion.tsx', import.meta.url), 'utf8')));
}
{
    // "Teach me this" sends both answers to a model, which cannot read
    // ["2","1","2"] without the equation it fills.
    const eqq = { type: 'assemble', template: 'CH₄ + ___ O₂ → ___ CO₂ + ___ H₂O' };
    const said = [
        client.answerAsText?.(eqq, '["2","1","2"]') === 'CH₄ + 2 O₂ → 1 CO₂ + 2 H₂O',
        client.answerAsText?.(eqq, '["2",null,"2"]') === 'CH₄ + 2 O₂ → ___ CO₂ + 2 H₂O',
        client.answerAsText?.({ type: 'sequence' }, '["a","b","c"]') === 'a → b → c',
        client.answerAsText?.({ type: 'short_answer' }, 'It refracts.') === 'It refracts.',
    ];
    check('an answer leaves the answer surface as a person reads it', said.every(Boolean), JSON.stringify(said));
    // Both halves: the key, and the learner's own (part-built) answer.
    const helped = ['../src/components/feed/InlineQuestion.tsx', '../src/components/answer/AnswerReviewItem.tsx']
        .filter(f => {
            const src = readFileSync(new URL(f, import.meta.url), 'utf8');
            return !/correctAnswer=\{answerAsText\(question, question\.correct_answer\)\}/.test(src)
                || !/userAnswer=\{answerAsText\(question, /.test(src);
        });
    check('…and both places that offer "Teach me this" send both answers so', helped.length === 0, helped.join(', '));
}
{
    // A format the model could not author falls back to multiple choice. The
    // picker must count that attempt, or every later part of the topic pays
    // the attempts and the verifier for the same format again.
    const feedGenSrc = readFileSync(new URL('../server/feedGen.js', import.meta.url), 'utf8');
    check('a format tried and fallen back from is recorded, and counted as used',
        /triedType:\s*qType/.test(feedGenSrc) && /json_extract\(meta,\s*'\$\.triedType'\)/.test(feedGenSrc));
}

// As a course file carries it: only a file may declare a second right order.
const sentence = normalizeQuestionFormat(SENTENCE, { stored: true });
check('a sentence to build survives the normaliser', !!sentence);
check('the key is stored as JSON, in gap order', sentence?.correct_answer === JSON.stringify(SENTENCE.correct_answer));
check('another right arrangement a file declares is kept, written the way the key is',
    JSON.stringify(sentence?.accept) === JSON.stringify([JSON.stringify(SENTENCE.accept[0])]), JSON.stringify(sentence?.accept));
// The verifier solves an assembly cold and confirms ONE fill, so another order
// a model declares would be graded right with nothing ever having read it. A
// model fixes the template instead; a question two fills answer is refused.
check('another order a model declares is dropped: no check would ever read it',
    normalizeQuestionFormat(SENTENCE)?.accept === undefined && normalizeFeedQuestion(SENTENCE)?.accept === undefined,
    `${JSON.stringify(normalizeQuestionFormat(SENTENCE)?.accept)} / ${JSON.stringify(normalizeFeedQuestion(SENTENCE)?.accept)}`);
check('…and the authoring rule no longer asks a model for one',
    !/\baccept\b/.test(formatAuthoring('assemble').rule), formatAuthoring('assemble').rule.slice(-400));
check('the bank is every key piece plus the distractor, nothing else',
    !!sentence && JSON.stringify([...sentence.tokens].sort()) === JSON.stringify([...SENTENCE.correct_answer, 'werk'].sort()),
    JSON.stringify(sentence?.tokens));
// Tapping the bank left to right must not build the answer: with the
// distractors taken out, the served order is never the key's order.
let leaks = 0;
for (let i = 0; i < 40; i++) {
    const served = normalizeQuestionFormat(SENTENCE)?.tokens ?? [];
    if (JSON.stringify(served.filter(t => t !== 'werk')) === sentence?.correct_answer) leaks++;
}
check('the bank never reads in the key\'s order (40 draws)', !!sentence && leaks === 0, `${leaks} leaks`);
// Two gaps, two key pieces: half of all shuffles are the key's order, so the
// re-draws alone leak one question in 512 — too rare for random draws to
// catch. So the shuffle is pinned to leave every row as it is (j = i at each
// step): every draw and re-draw is the key's order, and only the fallback
// can still break it.
{
    const realRandom = Math.random;
    Math.random = () => 0.999999;
    let pinned;
    try {
        pinned = [
            normalizeQuestionFormat({ ...SENTENCE, template: '___ ___', correct_answer: ['ga', 'ik'], accept: [], distractors: ['gaat'] })?.tokens,
            normalizeQuestionFormat({ ...SENTENCE, accept: [] })?.tokens,
            normalizeQuestionFormat({ ...SENTENCE, template: '___ ___ ___', correct_answer: ['de', 'kat', 'slaapt'], accept: [], distractors: [] })?.tokens,
        ];
    } finally {
        Math.random = realRandom;
    }
    const keys = [['ga', 'ik'], SENTENCE.correct_answer, ['de', 'kat', 'slaapt']];
    const leaked = pinned.map((t, i) => (!t || servedInKeyOrder(t, keys[i], ['gaat', 'werk']) ? JSON.stringify(t) : null)).filter(Boolean);
    check('…not even when every shuffle comes out in the key\'s order', leaked.length === 0, leaked.join(' | '));
}

const equation = normalizeQuestionFormat(EQUATION);
check('an equation to balance survives', !!equation);
check('a reusable bank holds each piece once, sorted as numbers',
    JSON.stringify(equation?.tokens) === JSON.stringify(['1', '2', '3', '4']), JSON.stringify(equation?.tokens));
check('…which depends on nothing in the key (another key, the same palette)',
    JSON.stringify(normalizeQuestionFormat({ ...EQUATION, correct_answer: ['4', '2', '3'], distractors: ['1'] })?.tokens) === JSON.stringify(['1', '2', '3', '4']));
check('a bank without reuse holds a repeated piece as often as the key uses it',
    normalizeQuestionFormat({ ...EQUATION, reuse: false })?.tokens.filter(t => t === '2').length === 2);

const labels = normalizeQuestionFormat(LABELS);
check('a set of labels survives, one gap per row', !!labels && labels.template === LABELS.template);

// A model's reply is read through escapeLatexBackslashes, which keeps `\n`
// as the two characters `\` `n` (in prose it is far likelier `\nabla`). The
// rows of a template the model wrote as valid JSON must still be rows, and a
// `\nu` inside a formula must still be TeX.
{
    const ROWS = { ...LABELS, template: 'the outer layer ___\nthe control centre ___\nwhere light is caught ___\nthe large store of water ___', media: undefined };
    const fromModel = normalizeFeedQuestion(parseObjectResponse(JSON.stringify(ROWS)));
    check('rows a model wrote as JSON arrive as rows, through the feed\'s reader',
        fromModel?.template === ROWS.template, JSON.stringify(fromModel?.template));
    let quizRows = null;
    try { quizRows = finalizeQuiz(quizNode, JSON.stringify([ROWS]), false).questions.find(x => x.type === 'assemble')?.template; } catch { /* reported below */ }
    check('…and through the saved quiz\'s', quizRows === ROWS.template, JSON.stringify(quizRows));
    const TEX = { ...ROWS, template: 'frequency $\\nu$ ___\nwavelength $\\lambda$ ___', correct_answer: ['Hz', 'm'], distractors: ['s'] };
    check('…while a \\nu inside a formula stays TeX',
        normalizeFeedQuestion(parseObjectResponse(JSON.stringify(TEX)))?.template === TEX.template,
        JSON.stringify(normalizeFeedQuestion(parseObjectResponse(JSON.stringify(TEX)))?.template));
    // Outside a formula too: a bare `\rightarrow` is an arrow, not a row
    // break followed by "ightarrow".
    const ARROW = { ...EQUATION, template: '___ CH₄ + ___ O₂ \\rightarrow ___ CO₂ + ___ H₂O', correct_answer: ['1', '2', '1', '2'] };
    const arrow = normalizeFeedQuestion(parseObjectResponse(JSON.stringify(ARROW)))?.template;
    check('…and so does a bare \\rightarrow between the gaps, on one row', arrow === ARROW.template, JSON.stringify(arrow));
}
const { templateParts } = await import(B + 'answerFormats.js');
check('the gaps a template holds are counted the same on both sides',
    [SENTENCE, EQUATION, LABELS, { template: 'a ____ b _____ c' }].every(q =>
        JSON.stringify(client.templateParts?.(q.template)) === JSON.stringify(templateParts?.(q.template))
        && templateParts?.(q.template)?.length === (q.correct_answer?.length ?? 2) + 1));

// What a model or a file gets wrong, each refused rather than served.
const refused = [
    [{ ...LABELS, template: 'A ___\nB ___\nC ___' }, 'a template with fewer gaps than the key has pieces'],
    [{ ...LABELS, template: 'Name the parts.' }, 'a template with no gap at all'],
    [{ ...LABELS, template: undefined }, 'no template'],
    [{ ...LABELS, template: '___', correct_answer: ['nucleus'], distractors: ['ribosome', 'golgi body'] }, 'one gap: that is a typed answer, not an assembly'],
    [{ ...LABELS, template: Array.from({ length: 9 }, () => '___').join(' '), correct_answer: Array.from({ length: 9 }, (_, i) => `p${i}`) }, 'more than eight gaps'],
    [{ ...LABELS, correct_answer: ['cell wall', '', 'chloroplast', 'vacuole'] }, 'an empty piece'],
    [{ ...LABELS, correct_answer: ['cell wall', 'the ___', 'chloroplast', 'vacuole'] }, 'a piece holding a gap marker'],
    [{ ...LABELS, correct_answer: ['cell wall', 'x'.repeat(49), 'chloroplast', 'vacuole'] }, 'a piece too long to be a piece'],
    [{ ...LABELS, correct_answer: 'cell wall, nucleus, chloroplast, vacuole' }, 'a key that is not a list'],
    [{ ...SENTENCE, template: '___ ___', correct_answer: ['ga', 'ik'], accept: [], distractors: [] }, 'fewer than three pieces in the bank: a coin toss'],
    [{ ...EQUATION, correct_answer: ['2', '2', '2'], distractors: ['1'] }, 'a reusable bank of two pieces'],
    [{ ...LABELS, template: `${'a long stretch of fixed text '.repeat(30)}A ___\nB ___\nC ___\nD ___` }, 'a template past its length: an essay with holes'],
    // Each accepted order is one more way to be right by chance; a blind fill
    // may not land more often than at a multiple choice of four.
    [{ ...SENTENCE, template: '___ ___', correct_answer: ['a', 'b'], distractors: ['c'], accept: [['b', 'a'], ['a', 'c'], ['c', 'a'], ['b', 'c']] }, 'so many orders accepted that a blind fill is right five times in six'],
    [{ ...SENTENCE, template: '___ ___', correct_answer: ['a', 'b'], distractors: ['c'], accept: [['b', 'a']] }, 'two gaps, three pieces and a second order: right one time in three'],
    [{ ...SENTENCE, template: '___ ___', correct_answer: ['2', '2'], distractors: ['3'], accept: [] }, 'two copies of one piece and one other: three fills, right one time in three'],
];
for (const [raw, why] of refused) {
    // A second order counts only where one may be declared: in a file.
    check(`refused: ${why}`, normalizeQuestionFormat(raw, { stored: true }) === null
        && (raw.accept?.length > 0 || normalizeQuestionFormat(raw) === null));
}
{
    const { fillsPossible } = await import(B + 'answerFormats.js');
    const counted = [
        fillsPossible?.(['a', 'b', 'c'], 2) === 6, fillsPossible?.(['2', '2', '3'], 2) === 3,
        fillsPossible?.(['1', '2', '3', '4'], 3, true) === 64, fillsPossible?.(['ik', 'morgen', 'moet', 'werken', 'werk'], 4) === 120,
    ];
    check('the ways to fill a bank are counted, two copies of a piece as one choice', counted.every(Boolean), JSON.stringify(counted));
    check('…while two gaps, four pieces and one other order accepted (two in twelve) is a fair question',
        !!normalizeQuestionFormat({ ...SENTENCE, template: '___ ___', correct_answer: ['a', 'b'], distractors: ['c', 'd'], accept: [['b', 'a']] }, { stored: true }));
    // The cap on a template's length, at its edge.
    const pad = (n) => `${'x'.repeat(n - LABELS.template.length)}${LABELS.template}`;
    check(`a template of exactly ${ASSEMBLE_LIMITS.maxTemplate} characters is kept, one more is refused`,
        !!normalizeQuestionFormat({ ...LABELS, template: pad(ASSEMBLE_LIMITS.maxTemplate) })
        && normalizeQuestionFormat({ ...LABELS, template: pad(ASSEMBLE_LIMITS.maxTemplate + 1) }) === null);
}
const spare = normalizeQuestionFormat({ ...LABELS, distractors: ['nucleus', 'ribosome', 'ribosome'] });
check('a distractor that is also a key piece, or twice the same, is dropped',
    spare?.tokens.filter(t => t === 'nucleus').length === 1 && spare?.tokens.filter(t => t === 'ribosome').length === 1,
    JSON.stringify(spare?.tokens));
check('no more than four distractors are kept, so a bank never passes twelve pieces',
    normalizeQuestionFormat({ ...LABELS, distractors: Array.from({ length: 12 }, (_, i) => `part ${i}`) })?.tokens.length === 8);
check('an "accept" that needs a piece the bank does not hold is dropped',
    normalizeQuestionFormat({ ...SENTENCE, accept: [['ik', 'morgen', 'moet', 'gaan']] }, { stored: true })?.accept === undefined);
check('…and so is one equal to the key', normalizeQuestionFormat({ ...SENTENCE, accept: [SENTENCE.correct_answer] }, { stored: true })?.accept === undefined);
check('a bank a file carries is ignored: the pieces come from the key and the distractors',
    !normalizeQuestionFormat({ ...LABELS, tokens: ['cell wall', 'nucleus', 'chloroplast', 'vacuole', 'golgi'] })?.tokens.includes('golgi'));

// Both graders, one table: the feed and the quiz grade on the client, and the
// server's copy is held to the same verdicts so that anything grading there
// agrees. Each row is something a learner can actually put in the gaps.
const sq = { type: 'assemble', ...sentence };
const eq = { type: 'assemble', ...equation };
const ASSEMBLED = [
    [sq, ['ik', 'morgen', 'moet', 'werken'], true, 'the key'],
    [sq, ['ik', 'morgen', 'werken', 'moet'], true, 'the other right order the author declared'],
    [sq, ['ik', 'moet', 'morgen', 'werken'], false, 'verb second inside a subclause'],
    [sq, ['ik', 'morgen', 'moet', 'werk'], false, 'the distractor in a gap'],
    [sq, ['ik', 'morgen', 'moet', null], false, 'an empty gap'],
    [sq, ['ik', 'morgen', 'moet'], false, 'one gap short'],
    [sq, [' ik ', 'morgen', 'moet', 'werken'], true, 'spacing around a piece is not an error'],
    [eq, ['2', '1', '2'], true, 'a balanced equation'],
    [eq, ['1', '2', '2'], false, 'the same pieces, unbalanced'],
    [{ type: 'assemble', template: '___ + ___ → ___', correct_answer: '["Co","O₂","CoO₂"]', tokens: ['CO', 'Co', 'CoO₂', 'O₂'] }, ['CO', 'O₂', 'CoO₂'], false, 'case is chemistry: CO is not Co'],
    [{ type: 'assemble', template: '___ en ___', correct_answer: '["café","thé"]', tokens: ['eau', 'thé', 'café'] }, ['café', 'thé'], true, 'a letter a keyboard composed another way is the same letter'],
];
// A grader that throws is reported as a failure, not as a crash of this gate.
const verdictOf = (grader, q, answer) => { try { return grader(q, answer); } catch (err) { return `threw: ${err.message}`; } };
for (const [q, fill, expected, why] of ASSEMBLED) {
    const answer = JSON.stringify(fill);
    const server = verdictOf(gradeLocally, q, answer);
    const clientVerdict = verdictOf(gradeLocallyClient, q, answer);
    check(`${JSON.stringify(fill)} is ${expected}: ${why}`, server === expected && clientVerdict === expected,
        `server ${server}, client ${clientVerdict}`);
}
check('an answer that is not a list is wrong, and never throws',
    verdictOf(gradeLocally, sq, 'ik morgen moet werken') === false && verdictOf(gradeLocallyClient, sq, 'ik morgen moet werken') === false);
check('an empty answer is wrong on both sides', verdictOf(gradeLocally, sq, '') === false && verdictOf(gradeLocallyClient, sq, '') === false);

// A course leaves as a file and comes back. The stored question is what the
// export writes, and the importer runs it through the same door a model's
// question takes; the true arrangement must still be the right one.
const { normalizeImportTree } = await import(B + 'curriculumSchema.js');
const { sanitizeQuestionMedia } = await import(B + 'agentic.js');
const { portableQuestion } = await import(B + 'questionTrust.js');
const roundTrip = (q) => normalizeImportTree(
    [{ title: 'round trip', questions: [portableQuestion(q)] }],
    { normalizeQuestionFormat, questionDefects, sanitizeQuestionMedia },
).nodes[0]?.questions?.[0] ?? null;
for (const [raw, truth, name] of [[SENTENCE, SENTENCE.correct_answer, 'a sentence'], [EQUATION, EQUATION.correct_answer, 'an equation'], [LABELS, LABELS.correct_answer, 'a set of labels']]) {
    const stored = { question: raw.question, type: 'assemble', ...normalizeQuestionFormat(raw), ...(raw.media ? { media: raw.media } : {}) };
    const back = roundTrip(stored);
    check(`${name} survives export and import, and the true arrangement still grades right`,
        !!back && gradeLocally(back, JSON.stringify(truth)) === true && back.template === raw.template,
        back ? `key ${back.correct_answer}` : 'dropped on import');
}
const backSentence = roundTrip({ question: SENTENCE.question, type: 'assemble', ...sentence });
check('…the declared other order travels too', gradeLocally(backSentence, JSON.stringify(SENTENCE.accept[0])) === true);
// Found while designing the above: an ORDERING did not survive the same trip.
// The export writes the served (shuffled) items and the importer took them as
// the correct order, so the shuffle became the key.
const storedSeq = { question: rawSeq.question, type: 'sequence', ...normalizeQuestionFormat(rawSeq) };
const backSeq = roundTrip(storedSeq);
check('an ordering survives export and import with its key, not its shuffle',
    !!backSeq && gradeLocally(backSeq, JSON.stringify(rawSeq.items)) === true,
    backSeq ? `key ${backSeq.correct_answer}` : 'dropped on import');
check('…and an ordering whose stored key is not a permutation of its items is refused on import',
    normalizeQuestionFormat({ ...storedSeq, correct_answer: '["Melt the butter","Boil the pasta","Whisk in the flour","Add the milk gradually"]' }, { stored: true }) === null
    && roundTrip({ ...storedSeq, correct_answer: '["Melt the butter","Boil the pasta","Whisk in the flour","Add the milk gradually"]' }) === null);
// A model writes the items in order and no key; a stray key it adds anyway
// (index numbers, the steps re-cased) must not cost the question.
check('…while a model\'s stray key on an ordering is ignored, as it always was',
    normalizeQuestionFormat({ ...rawSeq, correct_answer: [2, 0, 1, 3] })?.correct_answer === JSON.stringify(rawSeq.items)
    && normalizeQuestionFormat({ ...rawSeq, correct_answer: rawSeq.items.map(s => s.toUpperCase()) })?.correct_answer === JSON.stringify(rawSeq.items));

const asServed = (raw) => ({ question: raw.question, type: 'assemble', ...(normalizeQuestionFormat(raw) ?? {}), ...(raw.media ? { media: raw.media } : {}) });
check('a sound assembly has no defects',
    [SENTENCE, EQUATION, LABELS].every(raw => questionDefects(asServed(raw)).length === 0),
    [SENTENCE, EQUATION, LABELS].map(raw => questionDefects(asServed(raw)).join('; ')).join(' | '));
const defectsOf = (q) => questionDefects({ question: LABELS.question, type: 'assemble', ...labels, media: PICTURE, ...q });
// No model draws the picture lettered rows point at, so from the feed such a
// question cannot be answered by knowing the cell; described rows can.
check('lettered rows with no picture are a defect',
    defectsOf({ media: undefined }).some(d => /picture/.test(d)), defectsOf({ media: undefined }).join('; '));
check('…described rows need none',
    !defectsOf({ media: undefined, template: 'the outer layer ___\nthe control centre ___\nwhere light is caught ___\nthe large store of water ___' }).some(d => /picture/.test(d)));
check('…nor do rows that open on a short word or a symbol ("ik ___", "Na ___")',
    ['ik ___\nje ___\nwe ___\nze ___', 'Na ___\nMg ___\nAl ___\nCl ___']
        .every(template => !defectsOf({ media: undefined, template }).some(d => /picture/.test(d))));
// The same labels on ONE line point at the same missing picture.
check('lettered labels on one line with no picture are a defect too',
    ['A ___  B ___  C ___  D ___', '1. ___ 2. ___ 3. ___ 4. ___', '(a) ___ (b) ___ (c) ___ (d) ___']
        .every(template => defectsOf({ media: undefined, template }).some(d => /picture/.test(d))));
check('…but a sentence whose words are single letters is not a set of labels ("I ___ a ___")',
    ['I ___ a ___', 'x ___ y ___ z ___ w ___'].every(template => !defectsOf({ media: undefined, template }).some(d => /picture/.test(d))));
{
    // A model cannot attach a picture; one its reply claims is invented, and
    // must not count as the picture a lettered template needs.
    const { normalizeModelQuestion } = await import(B + 'feed.js');
    const fromModel = normalizeModelQuestion?.({ ...LABELS });
    check('a picture a model\'s reply claims is dropped, so lettered rows from a model are a defect',
        !!fromModel && fromModel.media === undefined && questionDefects(fromModel).some(d => /picture/.test(d))
        && normalizeFeedQuestion({ ...LABELS })?.media?.length === 1);
    const modelPaths = ['../server/feedGen.js']
        .filter(f => {
            const src = readFileSync(new URL(f, import.meta.url), 'utf8');
            return !/normalizeModelQuestion\(/.test(src) || /normalizeFeedQuestion/.test(src);
        });
    check('…on the path that reads a model\'s questions', modelPaths.length === 0, modelPaths.join(', '));
}
check('a stem that already shows the built answer is a defect',
    questionDefects({ ...asServed(SENTENCE), question: 'Zet in de goede volgorde: ik morgen moet werken.' }).some(d => /already shows/.test(d)));
check('…also when the gaps lie apart and the stem shows the whole of it',
    questionDefects({
        ...asServed({ ...SENTENCE, template: 'Ik ___ morgen ___.', correct_answer: ['moet', 'werken'], distractors: ['werk', 'ga'], accept: [] }),
        question: 'Vertaal en bouw na: Ik moet morgen werken.',
    }).some(d => /already shows/.test(d)));
check('…but a stem naming one of the pieces is not',
    !questionDefects({ ...asServed(SENTENCE), question: 'Waar komt "moet" in deze zin?' }).some(d => /already shows/.test(d)));
{
    // Written by GLM-5.3-Flash in the first real generation (2 Nov 2026): the
    // stem copied the template under the instruction, so the learner met the
    // gaps twice, once as underscores after a literal "\n\n" (the reader keeps
    // a JSON newline in prose as those two characters) and once as the input.
    const bike = asServed({
        question: 'Build the Dutch sentence that means "Last week she bought a new bike", putting the time expression in slot 1:\\n\\n___ ___ zij een nieuwe fiets.',
        type: 'assemble', template: '___ ___ zij een nieuwe fiets.',
        correct_answer: ['Vorige week', 'kocht'], distractors: ['gekocht', 'koopt', 'gisteren'],
        explanation: 'The finite verb kocht takes slot 2, right after the one element in slot 1.',
    });
    check('a stem that repeats the template\'s gaps is a defect: the input already draws them',
        questionDefects(bike).some(d => /gaps/.test(d) && /question/.test(d)), questionDefects(bike).join('; '));
    check('…also when the copy sits on its own line',
        questionDefects({ ...bike, question: 'Build the sentence for "Last week she bought a new bike".\n\n___ ___ zij een nieuwe fiets.' })
            .some(d => /gaps/.test(d) && /question/.test(d)));
    check('…but a stem that only says what to build is not',
        !questionDefects({ ...bike, question: 'Build the Dutch sentence that means "Last week she bought a new bike", with the time expression first.' })
            .some(d => /gaps/.test(d) && /question/.test(d)));
    check('the authoring rule tells the writer to keep the template out of the question',
        /never copies the template/.test(formatAuthoring('assemble').rule), formatAuthoring('assemble').rule.slice(-200));
}
check('a key that does not fill the template\'s gaps is a defect',
    defectsOf({ template: 'A ___\nB ___' }).some(d => /gap/.test(d)));
check('a bank that does not hold the key is a defect',
    defectsOf({ tokens: ['cell wall', 'nucleus', 'chloroplast', 'ribosome'] }).some(d => /piece/.test(d)));
check('a bank served in the key\'s order is a defect',
    defectsOf({ tokens: ['cell wall', 'nucleus', 'chloroplast', 'vacuole', 'ribosome'] }).some(d => /order/.test(d)));
check('a formula that crosses a gap is a defect',
    defectsOf({ template: 'A $x ___ y$\nB ___\nC ___\nD ___' }).some(d => /formula/.test(d)));

check('the feed accepts an assembly', normalizeFeedQuestion(EQUATION)?.type === 'assemble');
let admitted = 0;
try { admitted = finalizeQuiz(quizNode, JSON.stringify([SENTENCE, EQUATION]), false).questions.filter(x => x.type === 'assemble').length; } catch { /* nothing gradeable: reported below */ }
check('a saved quiz admits it by default: it grades with no model in the room', admitted === 2, `${admitted} admitted`);
// What the format DROPPED must not survive beside what it kept: an `accept`
// that needs a piece twice, and a distractor that is a key piece.
{
    let kept = null;
    try {
        kept = finalizeQuiz(quizNode, JSON.stringify([{ ...SENTENCE, accept: [['ik', 'ik', 'moet', 'werken']], distractors: ['ik'] }]), false)
            .questions.find(x => x.type === 'assemble');
    } catch { /* reported below */ }
    check('a saved quiz keeps no field the format dropped', !!kept && kept.accept === undefined && kept.distractors === undefined,
        kept ? `accept ${JSON.stringify(kept.accept)}, distractors ${JSON.stringify(kept.distractors)}` : 'dropped');
    // A saved quiz can be a mastery check, graded with no model in the room.
    let declared = null;
    try { declared = finalizeQuiz(quizNode, JSON.stringify([SENTENCE]), false).questions.find(x => x.type === 'assemble'); } catch { /* reported below */ }
    check('…nor another order its model declared, which nothing read', !!declared && declared.accept === undefined,
        declared ? `accept ${JSON.stringify(declared.accept)}` : 'dropped');
}

// The verifier solves an assembly cold and is told to copy the pieces; a
// model writing H2O for H₂O has copied it, a model writing co for CO has not.
const { assemblyAgrees } = await import(B + 'answerFormats.js');
check('the verifier\'s fill agrees with the key, through Unicode subscripts',
    assemblyAgrees?.(['2', '1', '2'], eq) === true
    && assemblyAgrees?.(['2', 'H2O'], { type: 'assemble', correct_answer: '["2","H₂O"]' }) === true);
check('…and with a declared other order', assemblyAgrees?.(SENTENCE.accept[0], sq) === true);
check('…but not with a different arrangement, nor a different case',
    assemblyAgrees?.(['1', '2', '2'], eq) === false
    && assemblyAgrees?.(['co', 'O₂', 'CoO₂'], { type: 'assemble', correct_answer: '["CO","O₂","CoO₂"]' }) === false);
// Fe²⁺ and Fe2+ fold to one text; when both are in the bank, the distractor
// is a different piece and choosing it is a different answer.
{
    const ions = { type: 'assemble', correct_answer: '["Fe²⁺","Cl⁻"]', tokens: ['Cl⁻', 'Fe2+', 'Fe²⁺'] };
    check('…nor with a distractor that only folds to a key piece',
        assemblyAgrees?.(['Fe2+', 'Cl⁻'], ions) === false && assemblyAgrees?.(['Fe²⁺', 'Cl⁻'], ions) === true);
}

const { showsAssembly } = await import(B + 'answerFormats.js');
const SHOWS = [
    ['Burning methane: CH₄ + 2O₂ → CO₂ + 2H₂O.', true, 'a reaction with subscripts'],
    ['$$\\ce{2H2 + O2 -> 2H2O}$$', true, 'a reaction in mhchem'],
    ['Na + Cl2 → NaCl', true, 'a reaction in ASCII'],
    ['In een bijzin staat de persoonsvorm achteraan: de woordvolgorde verandert.', true, 'a segment teaching word order (Dutch)'],
    ['German word order puts the verb second in a main clause.', true, '…(English)'],
    // The verb-second rule said without "word order", as real lessons say it.
    // Each row carries ONE of the phrasings, so each one is pinned on its own.
    ['Why English has no V2 rule: in Dutch the finite verb must follow the first element.', true, 'the verb-second rule by its name, V2'],
    ['In Dutch the finite verb always stands in the second position.', true, '…or by its place'],
    ['The modal skeleton: the modal verb sits in position 2, the infinitive at the end.', true, '…or by its number'],
    ['In a question the verb comes second only after a question word.', true, '…or as the verb coming second'],
    ['After a time phrase the subject and the verb swap: this is called inversion.', true, '…or as inversion'],
    ['Модальный глагол *moet* на втором месте, *innemen* в конце.', true, '…in Russian'],
    ['Спрягаемый глагол стоит на 2-м месте.', true, '…in Russian, by number'],
    ['Дієслово стоїть на другому місці.', true, '…in Ukrainian'],
    ['Im Hauptsatz steht das Verb an zweiter Stelle.', true, '…in German'],
    ['Das Verb steht an 2. Stelle.', true, '…in German, by number'],
    ['De persoonsvorm staat op de tweede plaats.', true, '…in Dutch'],
    ['De persoonsvorm staat altijd op plek 2.', true, '…in Dutch, by number'],
    ['Le verbe conjugué est toujours en deuxième position.', true, '…in French'],
    ['En alemán el verbo va en segunda posición.', true, '…in Spanish'],
    ['In Dutch the finite verb always stands in position\n2 of the clause.', true, '…even when the line wraps inside the phrase'],
    // The rows below are false on main's detector too, so they pass either way
    // there: they guard the new verb-position branch against over-matching,
    // and each turns red on one plausible over-match (the verb requirement
    // dropped, `verb` as a bare prefix, a V2 that runs into `.0` or `x_`).
    // The same words in other subjects, with no verb in sight.
    ['Boyle\'s law: P1V1 = P2V2, so V2 = P1V1 / P2.', false, 'a gas law\'s V2 is a volume'],
    ['A chord in second inversion has its fifth in the bass.', false, 'a chord\'s inversion is music'],
    ['Matrix inversion: A has an inverse when det A ≠ 0.', false, '…and a matrix inversion algebra'],
    ['Store the result in position 2 of the array.', false, '…and position 2 of an array is not a sentence'],
    // …and beside a verb, but not as the rule's name, nor a word for verb.
    ['Our API v2 changes the PUT verb into PATCH.', false, '…nor a lowercase v2, a version, beside an HTTP verb'],
    ['Version V2.0 of the parser renames each verb.', false, '…nor a version number V2.0'],
    ['Our tagger keeps x_V2 for each verb.', false, '…nor a V2 inside an identifier'],
    ['Verbal reasoning: why a temperature inversion traps smog.', false, '…and "verbal" is not a verb'],
    ['If P → Q and Q → R, then P → R.', false, 'a logical implication is not a reaction'],
    ['The function maps x -> 2x.', false, 'nor is a mapping'],
    ['If A + B → C, the sum is closed.', false, 'nor algebra with no number in it'],
    ['The machine moves S1 → S2 → S3 on each input.', false, 'nor the states of a machine'],
    ['Photosynthesis happens in the chloroplast.', false, 'plain prose'],
];
for (const [text, expected, why] of SHOWS) {
    check(`the feed reads ${expected ? '' : 'no '}assembly in: ${why}`, showsAssembly?.(text) === expected);
}

// ---------------------------------------------------------------------------
section('no question surface switches on a format itself');

// Every surface that asks a question renders the answer through AnswerInput.
// A surface that hand-renders one format is a surface the next format will not
// reach. The placement probe is the one exception, by design: it asks two
// formats it grades server-side, and it is the one stem with no media either.
const EXEMPT = new Set(['src/components/PlacementModal.tsx']);
const formatSwitch = /\.type\s*[!=]==?\s*'(multiple_choice|true_false|short_answer|numeric|code|sequence|assemble)'/;
const walk = (dir) => readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : (f.endsWith('.tsx') ? [p] : []);
});
const surfaces = walk(join(repoRoot, 'src/components'))
    .map(p => relative(repoRoot, p).replace(/\\/g, '/'))
    .filter(p => !p.startsWith('src/components/answer/') && !EXEMPT.has(p));
const offenders = surfaces.filter(p => formatSwitch.test(readFileSync(join(repoRoot, p), 'utf8')));
check('every question surface outside the registry renders through AnswerInput', offenders.length === 0, offenders.join(', '));
check('the exemption is still needed (or should be removed)',
    formatSwitch.test(readFileSync(join(repoRoot, 'src/components/PlacementModal.tsx'), 'utf8')));

// ---------------------------------------------------------------------------
section('A stored key the grader cannot read is never served');
// The normalisers keep broken keys out of anything this app writes; a stored
// row can still carry one (an import, a hand edit, an older rule). Both graders
// mark such a key WRONG, so it must be skipped, never asked.
const keyTable = [
    [{ type: 'multiple_choice', options: ['a', 'b', 'c'], correct_answer: 'b' }, true],
    [{ type: 'multiple_choice', options: ['a', 'b', 'c'], correct_answer: 'B ' }, true],
    [{ type: 'multiple_choice', options: ['a', 'b', 'c'], correct_answer: 'd' }, false],
    [{ type: 'multiple_choice', options: ['a', 'b', 'c'] }, false],
    [{ type: 'multiple_choice', options: ['a'], correct_answer: 'a' }, false],
    [{ type: 'true_false', correct_answer: 'False' }, true],
    [{ type: 'true_false', correct_answer: 'yes' }, false],
    [{ type: 'sequence', items: ['x', 'y', 'z'], correct_answer: '["y","x","z"]' }, true],
    [{ type: 'sequence', items: ['x', 'y', 'z'], correct_answer: 'y, x, z' }, false],
    [{ type: 'sequence', items: ['x', 'y'], correct_answer: '["y","x","z"]' }, false],
    [{ type: 'numeric', correct_answer: '3,0 × 10^8' }, true],
    [{ type: 'numeric', correct_answer: 'about three' }, false],
    [{ type: 'fill_in', correct_answer: 'om' }, true],
    [{ type: 'fill_in', correct_answer: '...' }, false],
    [{ type: 'short_answer', correct_answer: 'It refracts.' }, true],
    [{ type: 'short_answer', correct_answer: '  ' }, false],
    [{ type: 'code', correct_answer: 'print(1)' }, true],
    [{ type: 'assemble', template: 'a ___ b ___', correct_answer: '["x","y"]', tokens: ['y', 'z', 'x'] }, true],
    [{ type: 'assemble', template: 'a ___ b ___', correct_answer: '["x","x"]', tokens: ['x', 'y', 'z'], reuse: true }, true],
    [{ type: 'assemble', template: 'a ___ b ___', correct_answer: '["x","x"]', tokens: ['x', 'y', 'z'] }, false],
    [{ type: 'assemble', template: 'a ___ b ___', correct_answer: 'x, y', tokens: ['x', 'y', 'z'] }, false],
    [{ type: 'assemble', template: 'a ___ b', correct_answer: '["x","y"]', tokens: ['x', 'y', 'z'] }, false],
    [{ type: 'assemble', template: 'a ___ b ___', correct_answer: '["x","y"]', tokens: ['y', 'z'] }, false],
    [{ type: 'assemble', template: 'a ___ b ___', correct_answer: '["x","y"]' }, false],
    // The gap limits, on both sides: one gap is a typed answer, nine is past the cap.
    [{ type: 'assemble', template: 'a ___', correct_answer: '["x"]', tokens: ['x', 'y', 'z'] }, false],
    [{ type: 'assemble', template: Array(ASSEMBLE_LIMITS.maxGaps).fill('___').join(' '), correct_answer: JSON.stringify(Array.from({ length: ASSEMBLE_LIMITS.maxGaps }, (_, i) => `p${i}`)), tokens: Array.from({ length: ASSEMBLE_LIMITS.maxGaps }, (_, i) => `p${i}`) }, true],
    [{ type: 'assemble', template: Array(ASSEMBLE_LIMITS.maxGaps + 1).fill('___').join(' '), correct_answer: JSON.stringify(Array.from({ length: ASSEMBLE_LIMITS.maxGaps + 1 }, (_, i) => `p${i}`)), tokens: Array.from({ length: ASSEMBLE_LIMITS.maxGaps + 1 }, (_, i) => `p${i}`) }, false],
    [{ type: 'essay', correct_answer: 'x' }, false],
    [null, false],
];
const keyMisses = keyTable.filter(([q, want]) => hasUsableKey(q) !== want || client.hasUsableKey(q) !== want);
check(`server and client agree on all ${keyTable.length} stored shapes, and both are right`,
    keyMisses.length === 0, keyMisses.map(([q]) => JSON.stringify(q)).join(' | '));

const { drawFromNode, drawFromQuiz } = await import(B + 'questionLog.js');
const brokenNode = db.prepare('INSERT INTO nodes (project_id, title, position) VALUES (?, ?, 1)').run(quizProject, 'a topic with one broken key').lastInsertRowid;
const brokenBank = [
    { question: 'Sound?', type: 'true_false', correct_answer: 'True', explanation: 'x' },
    { question: 'Broken?', type: 'multiple_choice', options: ['a', 'b'], correct_answer: 'c', explanation: 'x' },
    { question: 'Also sound?', type: 'numeric', correct_answer: '4', explanation: 'x' },
];
const brokenQuiz = db.prepare('INSERT INTO quizzes (node_id, title, questions) VALUES (?, ?, ?)').run(brokenNode, 'broken key bank', JSON.stringify(brokenBank)).lastInsertRowid;
const nodeDraw = drawFromNode(Number(brokenNode), 10);
check('the node draw skips the broken question and counts the bank without it',
    nodeDraw.bankSize === 2 && nodeDraw.questions.every(q => q.question.question !== 'Broken?'),
    `bankSize ${nodeDraw.bankSize}`);
check('what is served keeps its STORAGE index, so the ask-record names the right question',
    nodeDraw.questions.map(q => q.index).sort().join(',') === '0,2', nodeDraw.questions.map(q => q.index).join(','));
const quizDraw = drawFromQuiz(Number(brokenQuiz), 10);
check('the quiz sitting draw skips it too', quizDraw.bankSize === 2 && quizDraw.questions.length === 2);

// ---------------------------------------------------------------------------
section('assemble: a half-built answer still reads as the sentence it builds');
// The first build drew every gap as a 44px tile in bold, in a line of 16px
// text, so a one-line sentence broke into rows of big boxes with small text
// between them. A gap is now set ON the line at the text's height. Read from
// the component source: the classes a function uses, and those of every
// constant it names. A class that must NOT be there counts with any variant
// in front (`dark:`, `can-hover:hover:`), except `after:`, which draws the hit
// area, not the gap; a class that MUST be there counts only bare, since a
// variant would switch it off somewhere (a touch floor under `can-hover:`).
{
    const src = readFileSync(join(repoRoot, 'src/components/answer/AssembleInput.tsx'), 'utf8');
    // `\s*=\s*`: a formatter may break a long constant after its `=`.
    const constText = (name) => src.match(new RegExp(`\\nconst ${name}\\s*=\\s*([\\s\\S]*?);\\r?\\n`))?.[1] ?? '';
    const fnText = (name) => src.match(new RegExp(`\\n(?:export )?function ${name}\\b[\\s\\S]*?\\n\\}\\r?\\n`))?.[0] ?? '';
    const withConsts = (text, seen = new Set()) => text + [...text.matchAll(/\b[A-Z][A-Z_]{2,}\b/g)]
        .map(m => m[0]).filter(n => !seen.has(n) && seen.add(n) && constText(n))
        .map(n => ' ' + withConsts(constText(n), seen)).join('');
    // The gap's own button classes (its first className), not the wrong badge inside it.
    const gap = withConsts(fnText('Gap').match(/className=\{cx\(([\s\S]*?)\n\s*\)\}/)?.[1] ?? '');
    const line = withConsts(fnText('TemplateFlow'));
    const key = fnText('AssembledKey');
    const drawn = (text) => text.replace(/(?<![\w-])after:\S+/g, ' ');
    const cls = (body) => new RegExp(`(?<![\\w-])(?:[\\w-]+:)*(?:${body})(?![\\w-])`);
    const all = (re, text) => text.match(new RegExp(re.source, 'g')) ?? [];
    const rem = (name, text) => { const m = drawn(text).match(new RegExp(`(?<![\\w-])(?:[\\w-]+:)*${name}-(\\d+(?:\\.\\d+)?)(?![\\w\\[])`)); return m ? Number(m[1]) / 4 : null; };

    const ownType = cls('text-(?:xs|sm|base|lg|[2-9]?xl|2xs|3xs)|font-(?:thin|extralight|light|medium|semibold|bold|extrabold|black)');
    check('a gap takes its type from the line: no size and no weight of its own',
        fnText('Gap') !== '' && !ownType.test(drawn(gap)), all(ownType, drawn(gap)).join(' '));
    const gapLeading = rem('leading', gap), lineLeading = rem('leading', line);
    const ownHeight = cls('min-h-\\S+|h-\\S+|size-\\S+|p[ytb]?-(?:px|0\\.5|[1-9]|\\[)\\S*|-?m[ytb]?-(?:px|0\\.5|[1-9]|\\[)\\S*|border(?:-[ytb])?-(?:[3-9]|\\d{2,}|\\[)\\S*');
    check('a gap is never taller than the line it sits in (no height, vertical padding or margin, or border over 2px of its own; its text line plus a 2px border above and below fits the template\'s)',
        !ownHeight.test(drawn(gap)) && gapLeading !== null && lineLeading !== null && gapLeading * 16 + 4 <= lineLeading * 16,
        `gap leading ${gapLeading}rem, line ${lineLeading}rem, own height ${all(ownHeight, drawn(gap)).join(' ') || 'none'}`);
    // A keep, not the fix: the first look kept the floor with a 44px tile; this
    // PR's first commit drew the gap at text height with a 32px hit area, too
    // small for one thumb, and this assertion fails on that commit.
    // The 44px is either the drawn box (`min-h-11`) or an `after:` area laid
    // over it, which only lands on the control when it is lifted out of the
    // flow and centred on a positioned box: without `after:absolute` it is an
    // in-line box that pushes the gap aside.
    const bare = (c, t) => new RegExp(`(?<![\\w:-])${c.replace(/[[\].]/g, '\\$&')}(?![\\w-])`).test(t);
    const area44 = (t) => ['relative', 'after:absolute', 'after:top-1/2', 'after:-translate-y-1/2', 'after:h-[44px]'].every(c => bare(c, t));
    const floor44 = (t) => area44(t) || bare('min-h-11', t);
    const piece = withConsts(fnText('Piece'));
    const wide44 = /(?<![\w:-])(?:after:)?min-w-11(?![\w-])/;
    check('a piece in the bank and a gap in the line both keep the 44px touch floor, both ways (a lone digit included)',
        floor44(piece) && wide44.test(piece) && floor44(gap) && wide44.test(gap),
        `piece ${floor44(piece)}/${wide44.test(piece)}, gap ${floor44(gap)}/${wide44.test(gap)} (height/width)`);
    // A full answer disables the free pieces, a locked question its gaps; a
    // hover tint or a grab hand on them offered a press that does nothing.
    const hoverLines = (fn) => fnText(fn).split('\n').filter(l => /hover:|cursor-grab(?!bing)/.test(l)).map(l => l.trim());
    const offers = [...hoverLines('Piece').filter(l => !l.startsWith('!used && !idle &&')),
        ...hoverLines('Gap').filter(l => !l.startsWith('!locked &&'))];
    // A constant is applied whatever the state, so a hover in one is offered always.
    const slotConsts = [...src.matchAll(/\nconst ((?:SLOT|TILE)\w*)\s*=/g)].map(m => m[1]);
    const constHover = slotConsts.filter(n => /(?<![\w-])hover:|cursor-grab(?!bing)/.test(withConsts(constText(n))));
    check('only a piece or gap that can be pressed shows a hover or a grab hand',
        hoverLines('Piece').length > 0 && hoverLines('Gap').length > 0 && offers.length === 0
        && slotConsts.includes('SLOT') && slotConsts.includes('TILE') && constHover.length === 0,
        [...offers, ...constHover.map(n => `const ${n}`)].join(' | '));
    // A spare piece with nowhere to go steps back, but only a step: at half
    // strength a reader took it for switched off or already used, and its
    // word fell to about 3:1 on the tile. Unfaded, a disabled piece looks live.
    const idleLine = fnText('Piece').split('\n').find(l => l.trim().startsWith('!used && idle &&')) ?? '';
    const idleFade = Number(idleLine.match(/(?<![\w:-])opacity-(\d+)(?![\w-])/)?.[1] ?? NaN);
    // A spare piece is a disabled button: a `disabled:opacity-*` anywhere on it
    // would be emitted after the plain fade and win.
    const disabledFade = all(cls('disabled:opacity-\\S+'), withConsts(fnText('Piece')));
    check('a spare piece with nowhere to go is faded a step, never to half (its word stays readable) and never not at all',
        idleFade >= 60 && idleFade <= 80 && disabledFade.length === 0,
        `${idleLine.trim() || 'no idle line in Piece'}${disabledFade.length ? `; overridden by ${disabledFade.join(' ')}` : ''}`);
    check('the key under a wrong answer is drawn in the gap\'s own slot, so the two lines compare',
        /\bSLOT\b/.test(key) && /\bSLOT\b/.test(fnText('Gap')));
    // A drag from one gap onto another swapped the two pieces and said nothing,
    // so the polite line still read the move before ("Gap 1: ik" after ik had
    // gone to gap 2). Each function that changes the answer says what changed.
    const arrow = (name) => src.match(new RegExp(`\\n    const ${name} = [\\s\\S]*?\\n    \\};\\r?\\n`))?.[0] ?? '';
    const moves = ['place', 'takeOut', 'onDragEnd'].map(name => {
        const body = arrow(name);
        return { name, commits: (body.match(/\bcommit\(/g) ?? []).length, says: (body.match(/\bsetSaid\(/g) ?? []).length };
    });
    check('every move that changes the answer is said aloud (press, take out, drag, gap-to-gap swap)',
        moves.every(m => m.commits > 0 && m.says >= m.commits),
        moves.map(m => `${m.name} ${m.commits} moves / ${m.says} spoken`).join(', '));
}

// ---------------------------------------------------------------------------
// How many answer tiles to a row (src/components/answer/choiceLayout.ts):
// numbers measured in Edge on the placement dialog. Group 632px on
// a laptop, 350px on a phone, 280px at 320px wide; "−120" paints ~45px, the
// widest formula ~150px, a sentence option ~520px.
{
    const { choiceColumns, sequenceAsTiles } = await import(pathToFileURL(await bundleClient('src/components/answer/choiceLayout.ts')).href);
    // An ordering of short parts reads as one line of tiles (with a mouse); a
    // procedure's steps stay a list. One long item keeps the whole list.
    const tileCases = [
        ['a sentence\'s parts are tiles', ['Gisteren', 'is', 'mijn zus', 'uit Spanje', 'teruggekomen'], true],
        ['years are tiles', ['1914', '1939', '1945', '1989'], true],
        ['a formula counts what it paints, not its source', ['$\\frac{a}{b}$', '$x^2$', '$\\sqrt{2}$'], true],
        ['a procedure\'s steps stay a list', ['Mix the flour, milk and eggs into a batter', 'Let the batter rest', 'Bake both sides'], false],
        ['one long item keeps the whole list', ['Gisteren', 'is', 'mijn zus', 'uit Spanje en Portugal terug'], false],
        ['exactly the limit (20) is a tile', ['a'.repeat(20), 'b'], true],
        ['one over the limit is not', ['a'.repeat(21), 'b'], false],
        ['nothing to order: no tiles', [], false],
    ];
    for (const [name, items, want] of tileCases) {
        check(`sequence layout — ${name}`, sequenceAsTiles(items) === want, `got ${sequenceAsTiles(items)}, want ${want}`);
    }
    const ROOT = 16;
    const cases = [
        ['four short numbers on a laptop: one row', 4, 45, 632, 4],
        ['four short numbers on a phone: two by two, not four 80px tiles', 4, 45, 350, 2],
        ['four short numbers at 320px: two by two', 4, 45, 280, 2],
        ['answers that would fill a quarter tile almost edge to edge (80 of 92px): two to a row', 4, 80, 632, 2],
        ['exactly 9rem tiles still make one row', 4, 45, 4 * 144 + 3 * 8, 4],
        ['a pixel under 9rem tiles: two by two', 4, 45, 4 * 144 + 3 * 8 - 1, 2],
        ['a 120px answer on a phone: stacked, since the tick added when graded would wrap it', 4, 120, 350, 1],
        ['at the largest text size (160%) padding and gaps grow too: a 100px answer stacks on a phone', 4, 100, 350, 1, 25.6],
        ['one option, or none: one per row', 1, 20, 632, 1],
        ['a group narrower than a tile\'s own padding: one per row', 4, 10, 40, 1],
        ['four formulas on a laptop: two to a row', 4, 150, 632, 2],
        ['four formulas on a phone: one per row (they do not fit a half tile)', 4, 150, 350, 1],
        ['four sentences anywhere: one per row', 4, 520, 632, 1],
        ['three short numbers on a laptop: one row of three', 3, 45, 632, 3],
        ['three short numbers on a phone: stacked, never two plus an orphan', 3, 45, 350, 1],
        ['five short options: stacked, never three plus two', 5, 20, 632, 1],
        ['six short options on a laptop: two to a row', 6, 45, 632, 2],
        ['four short numbers at a larger text size (20px root): two by two', 4, 45, 632, 2, 20],
    ];
    for (const [name, count, widest, group, want, root = ROOT] of cases) {
        const got = choiceColumns(count, widest, group, root);
        check(`choice layout — ${name}`, got === want, `got ${got} columns, want ${want}`);
    }
    const placement = readFileSync(new URL('../src/components/PlacementModal.tsx', import.meta.url), 'utf8');
    // Its rule: a miss is "we'll cover this one", never a red verdict on the pick.
    check('the placement dialog marks only the key, never the learner\'s pick',
        /result=\{verdict \? \{ correct: verdict\.correct, answer: '' \} : null\}/.test(placement));
}

// The real ChoiceInput, mounted with React in jsdom. jsdom lays nothing out, so
// the widths it would measure are stubbed: the group's `clientWidth` and each
// hidden option copy's `offsetWidth` (8px a character). MathText is stubbed to
// plain text: KaTeX is not the subject. `--choice <file>` runs another copy.
section('ChoiceInput lays out from measured widths');
{
    const { JSDOM } = require('jsdom');
    const choiceAt = process.argv.indexOf('--choice');
    const choicePath = choiceAt !== -1 ? join(process.cwd(), process.argv[choiceAt + 1]) : join(repoRoot, 'src/components/answer/ChoiceInput.tsx');
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
    for (const k of ['window', 'document', 'navigator', 'Element', 'HTMLElement', 'Node', 'Text', 'MutationObserver', 'Event']) {
        try { globalThis[k] = dom.window[k]; } catch { /* read-only in this Node */ }
    }
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const box = { group: 632, char: 8, hidden: false };
    Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', {
        configurable: true, get() { return this.getAttribute('role') === 'group' && !box.hidden ? box.group : 0; },
    });
    Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', {
        configurable: true, get() { return this.hasAttribute('data-measure') && !box.hidden ? this.textContent.length * box.char : 0; },
    });
    mkdirSync(join(repoRoot, 'node_modules', '.cache'), { recursive: true });
    const outDir = mkdtempSync(join(repoRoot, 'node_modules', '.cache', 'choice-input-'));
    const out = join(outDir, 'choice.cjs');
    await esbuild.build({
        stdin: {
            contents: `import React, { createElement as h } from 'react';
                import { createRoot } from 'react-dom/client';
                import i18n from 'i18next';
                import { initReactI18next } from 'react-i18next';
                import ChoiceInput from 'CHOICE';
                export async function boot() { await i18n.use(initReactI18next).init({ lng: 'en', resources: {}, returnEmptyString: false }); }
                export function mount(el, props) {
                    const r = createRoot(el);
                    React.act(() => r.render(h(ChoiceInput, { value: '', onChange() {}, ...props })));
                    return { update: (p) => React.act(() => r.render(h(ChoiceInput, { value: '', onChange() {}, ...p }))), unmount: () => React.act(() => r.unmount()) };
                }
                export const act = (fn) => React.act(fn);`,
            resolveDir: repoRoot, loader: 'js',
        },
        bundle: true, format: 'cjs', platform: 'node', outfile: out, jsx: 'automatic', logLevel: 'silent',
        loader: { '.css': 'empty' },
        plugins: [{
            name: 'choice-under-test',
            setup(b) {
                b.onResolve({ filter: /^CHOICE$/ }, () => ({ path: choicePath, namespace: 'choice' }));
                b.onLoad({ filter: /.*/, namespace: 'choice' }, (a) => ({ contents: readFileSync(a.path, 'utf8'), loader: 'tsx', resolveDir: join(repoRoot, 'src/components/answer') }));
                b.onResolve({ filter: /^\.\.\/MathText$/ }, () => ({ path: 'mathtext', namespace: 'stub-math' }));
                b.onLoad({ filter: /.*/, namespace: 'stub-math' }, () => ({ contents: "import { createElement } from 'react'; export default function MathText({ content }) { return createElement('span', null, content); }", loader: 'js', resolveDir: repoRoot }));
                // The store reaches the whole app (down to the chart renderers);
                // ChoiceInput reads one preference from it.
                b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub-store' }));
                b.onLoad({ filter: /.*/, namespace: 'stub-store' }, () => ({ contents: "const state = { a11y: { confirmAnswers: false } }; export const useStore = (sel) => sel(state);", loader: 'js' }));
            },
        }],
    });
    const { boot, mount } = createRequire(import.meta.url)(out);
    await boot();
    const doc = dom.window.document;
    const SHORT = ['120', '−120', '24', '−24'];
    const LONG = ['Because each matched derivative fixes one more term', 'Because polynomials always equal the function', 'Because the error term is zero', 'Because derivatives ignore the point'];
    const q = (options, key = '') => ({ type: 'multiple_choice', question: 'Q', options, correct_answer: key, explanation: '' });
    const columnsOf = (opts, group, extra = {}) => {
        box.group = group; box.hidden = false;
        const el = doc.createElement('div'); doc.body.appendChild(el);
        const m = mount(el, { question: q(opts, extra.key), result: extra.result ?? null });
        const g = el.querySelector('[role="group"]');
        const res = { columns: g?.getAttribute('data-columns'), el };
        m.unmount(); el.remove();
        return res;
    };
    check('four short answers in a 632px group: one row of four', columnsOf(SHORT, 632).columns === '4', columnsOf(SHORT, 632).columns);
    check('the same four in a 350px group: two by two', columnsOf(SHORT, 350).columns === '2', columnsOf(SHORT, 350).columns);
    check('four sentences: one per row', columnsOf(LONG, 632).columns === '1', columnsOf(LONG, 632).columns);

    // Graded: a tick on the key, a cross on the wrong pick, nothing on the rest,
    // and words for a screen reader.
    {
        box.group = 632; box.hidden = false;
        const el = doc.createElement('div'); doc.body.appendChild(el);
        const m = mount(el, { question: q(SHORT, '24'), result: { correct: false, answer: '−24' } });
        const tiles = [...el.querySelectorAll('[data-answer-option]')];
        const marks = tiles.map(t => t.querySelectorAll('svg').length);
        check('graded: one mark on the key, one on the wrong pick, none elsewhere', JSON.stringify(marks) === '[0,0,1,1]', JSON.stringify(marks));
        check('graded: the key and the wrong pick say so in words', /Correct answer:/.test(tiles[2].textContent) && /Wrong\. Your answer:/.test(tiles[3].textContent),
            JSON.stringify(tiles.map(t => t.textContent)));
        m.update({ question: q(SHORT, '24'), result: { correct: false, answer: '' } });
        const quiet = [...el.querySelectorAll('[data-answer-option]')].map(t => t.querySelectorAll('svg').length);
        check('graded with no pick passed (placement): only the key is marked', JSON.stringify(quiet) === '[0,0,1,0]', JSON.stringify(quiet));
        m.unmount(); el.remove();
    }

    // Mounted with no width (a hidden panel), then shown: it measures again.
    {
        box.hidden = true; box.group = 632;
        const el = doc.createElement('div'); doc.body.appendChild(el);
        const m = mount(el, { question: q(SHORT) });
        const before = el.querySelector('[role="group"]').getAttribute('data-columns');
        box.hidden = false;
        m.update({ question: q(SHORT) });
        await new Promise(r => setTimeout(r, 0));
        const { act } = createRequire(import.meta.url)(out);
        act(() => dom.window.dispatchEvent(new dom.window.Event('resize')));
        const after = el.querySelector('[role="group"]').getAttribute('data-columns');
        check('mounted hidden, then shown: measured again and laid out', before !== '4' && after === '4', `before ${before}, after ${after}`);
        m.unmount(); el.remove();
    }
    try { rmSync(outDir, { recursive: true, force: true }); } catch { /* swept later */ }
}

// The real SequenceInput, mounted with React in jsdom with a mouse
// (`matchMedia` says hover + fine pointer), then without one. A drag needs
// layout jsdom does not have (its preview, single commit and Escape are
// checked in a browser); the click path does not: a tile clicked, then
// another, moves once and says so in one `onChange`; Check drops a half-made
// pick, so Undo does not bring it back; without a mouse it stays a list.
section('SequenceInput tiles move by click, once');
{
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
    for (const k of ['window', 'document', 'navigator', 'Element', 'HTMLElement', 'Node', 'Text', 'MutationObserver', 'Event']) {
        try { globalThis[k] = dom.window[k]; } catch { /* read-only in this Node */ }
    }
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    let pointerFine = true;
    dom.window.matchMedia = (query) => ({ matches: pointerFine, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    mkdirSync(join(repoRoot, 'node_modules', '.cache'), { recursive: true });
    const outDir = mkdtempSync(join(repoRoot, 'node_modules', '.cache', 'sequence-input-'));
    const out = join(outDir, 'sequence.cjs');
    await esbuild.build({
        stdin: {
            contents: `import React, { createElement as h } from 'react';
                import { createRoot } from 'react-dom/client';
                import i18n from 'i18next';
                import { initReactI18next } from 'react-i18next';
                import SequenceInput from './src/components/answer/SequenceInput.tsx';
                export async function boot() { await i18n.use(initReactI18next).init({ lng: 'en', resources: {}, returnEmptyString: false }); }
                export function mount(el, props) {
                    const r = createRoot(el);
                    React.act(() => r.render(h(SequenceInput, props)));
                    return { update: (p) => React.act(() => r.render(h(SequenceInput, p))), unmount: () => React.act(() => r.unmount()) };
                }
                export const act = (fn) => React.act(fn);`,
            resolveDir: repoRoot, loader: 'js',
        },
        bundle: true, format: 'cjs', platform: 'node', outfile: out, jsx: 'automatic', logLevel: 'silent',
        loader: { '.css': 'empty' },
        plugins: [{
            name: 'sequence-under-test',
            setup(b) {
                b.onResolve({ filter: /^\.\.\/MathText$/ }, () => ({ path: 'mathtext', namespace: 'stub-math' }));
                b.onLoad({ filter: /.*/, namespace: 'stub-math' }, () => ({ contents: "import { createElement } from 'react'; export default function MathText({ content }) { return createElement('span', null, content); }", loader: 'js', resolveDir: repoRoot }));
                b.onResolve({ filter: /^(\.\.\/)+store$/ }, () => ({ path: 'store', namespace: 'stub-store' }));
                b.onLoad({ filter: /.*/, namespace: 'stub-store' }, () => ({ contents: "const state = { a11y: { confirmAnswers: false } }; export const useStore = (sel) => sel(state);", loader: 'js' }));
            },
        }],
    });
    const { boot, mount, act } = createRequire(import.meta.url)(out);
    await boot();
    const doc = dom.window.document;
    const ITEMS = ['mijn zus', 'teruggekomen', 'Gisteren', 'uit Spanje', 'is'];
    const question = { type: 'sequence', question: 'Q', items: ITEMS, correct_answer: JSON.stringify(['Gisteren', 'is', 'mijn zus', 'uit Spanje', 'teruggekomen']), explanation: '' };
    const sent = [];
    let props = { question, value: '', disabled: false, result: null, onChange: (v) => { sent.push(v); props = { ...props, value: v }; } };
    const el = doc.createElement('div'); doc.body.appendChild(el);
    const m = mount(el, props);
    const tiles = () => [...el.querySelectorAll('[data-order-tile]')];
    const tileOf = (text) => tiles().find(t => t.textContent === text);
    const click = (node) => act(() => node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })));
    const words = () => [...el.querySelectorAll('ol > li')].map(li => li.textContent.replace(/^\d+/, ''));

    check('short items with a mouse: one tile button per item, no up/down buttons', tiles().length === 5 && !el.querySelector('[data-drag-handle]'),
        `${tiles().length} tiles, ${el.querySelectorAll('[data-drag-handle]').length} handles`);
    click(tileOf('Gisteren'));
    check('a clicked tile is picked (aria-pressed) and nothing moved yet', tileOf('Gisteren').getAttribute('aria-pressed') === 'true' && sent.length === 0,
        `pressed ${tileOf('Gisteren').getAttribute('aria-pressed')}, ${sent.length} changes`);
    click(tileOf('mijn zus'));
    m.update(props);
    check('then another tile: it takes that place, in one change', sent.length === 1 && JSON.stringify(words()) === JSON.stringify(['Gisteren', 'mijn zus', 'teruggekomen', 'uit Spanje', 'is']),
        `${sent.length} changes, order ${JSON.stringify(words())}`);
    check('after the move nothing stays picked', tiles().every(t => t.getAttribute('aria-pressed') === 'false'));
    click(tileOf('is')); click(tileOf('is'));
    check('a picked tile clicked again is put down, unmoved', sent.length === 1 && tiles().every(t => t.getAttribute('aria-pressed') === 'false'));

    click(tileOf('uit Spanje'));
    props = { ...props, result: { correct: false, answer: props.value } };
    m.update(props);
    check('checked: tiles locked, no buttons left', tiles().length === 0 && el.querySelectorAll('ol > li').length === 5);
    props = { ...props, result: null };
    m.update(props);
    check('a pick made before Check does not come back after Undo', tiles().length === 5 && tiles().every(t => t.getAttribute('aria-pressed') === 'false'),
        JSON.stringify(tiles().map(t => [t.textContent, t.getAttribute('aria-pressed')])));

    const steps = { ...question, items: ['Mix the flour, milk and eggs into a smooth batter', 'Heat a knob of butter', 'Bake'] };
    m.update({ ...props, question: steps, value: '' });
    check('one long item: the whole ordering stays a list with handles', tiles().length === 0 && el.querySelectorAll('[data-drag-handle]').length === 3);
    m.unmount(); el.remove();

    // No mouse (a phone): the same short parts stay a list with up/down.
    pointerFine = false;
    const phone = doc.createElement('div'); doc.body.appendChild(phone);
    const p = mount(phone, { ...props, question, value: '', result: null });
    check('no mouse: short parts stay the list, a handle and up/down per row', phone.querySelectorAll('[data-order-tile]').length === 0
        && phone.querySelectorAll('[data-drag-handle]').length === 5 && phone.querySelectorAll('button[aria-label="Move up"]').length === 5,
        `${phone.querySelectorAll('[data-order-tile]').length} tiles, ${phone.querySelectorAll('[data-drag-handle]').length} handles`);
    p.unmount(); phone.remove();
    try { rmSync(outDir, { recursive: true, force: true }); } catch { /* swept later */ }
}

// ---------------------------------------------------------------------------
section('a failed test marks where its result differs from the expected one');
// "Hello Ada" against "Hello, Ada!" differs by a comma and a "!", which a
// learner had to find letter by letter; the review now marks them. A place is
// only pointed at when most of the text agrees; otherwise a short value is
// marked whole ("3" against "6", so every failed row carries the same cue:
// three readers saw one card marked and the next not) and a long one not at all.
{
    const charDiffFile = await bundleClient('src/components/answer/charDiff.ts');
    const { diffChars } = await import(pathToFileURL(charDiffFile).href);
    const marked = (parts) => parts.filter(p => p.mark).map(p => p.text).join('');
    const whole = (parts) => parts.map(p => p.text).join('');
    const hello = diffChars('Hello, Ada!', 'Hello Ada');
    check('a missing comma and "!" are marked on the expected side, nothing on the learner\'s',
        hello && marked(hello.expected) === ',!' && marked(hello.actual) === '',
        JSON.stringify(hello));
    const minus = diffChars('-8', '-4');
    check('-8 against -4 marks the 8 and the 4, not the shared minus sign',
        minus && marked(minus.expected) === '8' && marked(minus.actual) === '4', JSON.stringify(minus));
    const extra = diffChars('6', '6.0');
    check('6 against 6.0 marks only the ".0" the learner added', extra && marked(extra.expected) === '' && marked(extra.actual) === '.0',
        JSON.stringify(extra));
    const isWhole = (d, e, a) => d && d.expected.length === 1 && d.expected[0].mark && d.expected[0].text === e
        && d.actual.length === 1 && d.actual[0].mark && d.actual[0].text === a;
    check('a short value with nothing in common is marked whole on both sides (3 against 6)',
        isWhole(diffChars('6', '3'), '6', '3'), JSON.stringify(diffChars('6', '3')));
    check('two equal strings mark nothing', diffChars('same', 'same') === null);
    check('an empty side marks nothing', diffChars('', 'x') === null && diffChars('x', '') === null);
    // Measured against BOTH texts: a short expected value found scattered
    // through a long wrong output is a coincidence, not a near miss.
    const runs = (parts) => parts.map(p => (p.mark ? `[${p.text}]` : p.text)).join('');
    const scattered = diffChars('Hello world', 'Goodbye all');
    check('short values with little in common are marked as one run, never letter by letter (Hello world against Goodbye all)',
        scattered && runs(scattered.expected) === '[Hello world]' && runs(scattered.actual) === '[Goodbye all]', JSON.stringify(scattered));
    const sevenOrThirtyFour = diffChars('7\n', '34\n');
    check('...between the start and end the two share (the closing line break stays unmarked)',
        sevenOrThirtyFour && runs(sevenOrThirtyFour.expected) === '[7]\n' && runs(sevenOrThirtyFour.actual) === '[34]\n', JSON.stringify(sevenOrThirtyFour));
    check('a short expected value inside a long error marks nothing (a whole underlined error is noise)',
        diffChars('ok', "KeyError: 'token' was not found in the lookup table") === null);
    const long = 'x'.repeat(600);
    const tailOnly = diffChars(long, long + 'y');
    check('two long texts that differ at one end mark that end only (the shared start costs nothing)',
        tailOnly && marked(tailOnly.actual) === 'y' && marked(tailOnly.expected) === '', JSON.stringify(tailOnly?.actual.map(p => p.text.length)));
    const wide = Array.from({ length: 700 }, (_, i) => String.fromCharCode(97 + (i * 7) % 26)).join('');
    const other = Array.from({ length: 700 }, (_, i) => String.fromCharCode(97 + (i * 11) % 26)).join('');
    check('two long texts with little in common are left unmarked, never underlined whole',
        diffChars('<' + wide + '>', '<' + other + '>') === null);
    // Half in common, so only the size of the table stops this one: 699 × 699
    // cells between the shared start and end, past the cap.
    check('two long texts that agree in half their characters but differ all through are not compared (too costly on a render)',
        diffChars('xa'.repeat(350), 'xb'.repeat(350)) === null);
    // A runtime without Intl.Segmenter splits by code point: an emoji is still
    // never cut in half. A fresh copy of the module, which reads it once.
    const savedSegmenter = Intl.Segmenter;
    let plain;
    try {
        delete Intl.Segmenter;
        plain = (await import(`${pathToFileURL(charDiffFile).href}?no-segmenter`)).diffChars('a😀b', 'a😃b');
    } finally {
        Intl.Segmenter = savedSegmenter;
    }
    check('without Intl.Segmenter a character outside the basic plane is still marked whole',
        plain && marked(plain.expected) === '😀' && marked(plain.actual) === '😃', JSON.stringify(plain));
    const emoji = diffChars('a😀b', 'a😃b');
    check('a character outside the basic plane is marked whole, never half a surrogate pair',
        emoji && marked(emoji.expected) === '😀' && marked(emoji.actual) === '😃', JSON.stringify(emoji));
    const family = diffChars('hi 👨‍👩‍👧!', 'hi 👨‍👩‍👦!');
    check('a joined emoji is marked as one character, never cut at its joiners',
        family && marked(family.expected) === '👨‍👩‍👧' && marked(family.actual) === '👨‍👩‍👦', JSON.stringify(family));
    const pairs = [['Hello, Ada!', 'Hello Ada'], ['line one\nline two', 'line one\nline 2'], ['[1, 2, 3]', '[1, 2]'],
        ['a😀b', 'a😃b'], ['6', '6.0'], [long, long + 'y'], ['Hello, !\n', 'Hello \n'], ['6', '3'], ['True', 'False']];
    const diffs = pairs.map(([e, a]) => [e, a, diffChars(e, a)]);
    check('every one of these pairs is marked', diffs.every(([, , d]) => d), diffs.filter(([, , d]) => !d).map(([e]) => e.slice(0, 12)).join(', '));
    check('the parts put back together are exactly the two texts',
        diffs.every(([e, a, d]) => d && whole(d.expected) === e && whole(d.actual) === a));
    // What is left unmarked on each side is what they share, so it must read the same on both.
    const unmarked = (parts) => parts.filter(p => !p.mark).map(p => p.text).join('');
    check('the unmarked text of the two sides is identical', diffs.every(([, , d]) => d && unmarked(d.expected) === unmarked(d.actual)));
    check('no two neighbouring parts share a mark (each run is one element)',
        diffs.every(([, , d]) => d && [d.expected, d.actual].every(ps => ps.every((p, k) => k === 0 || p.mark !== ps[k - 1].mark))));
}

// ---------------------------------------------------------------------------
section('the test list after Check, and the output after Run, as rendered');
// The real components rendered to markup (no browser, no runner): what each
// row carries and what is left out, which a screenshot cannot pin.
{
    const panel = await import(pathToFileURL(await bundleClient('render-code-run-panel.ts', [
        "export { TestRows, RunOutput } from './src/components/answer/CodeRunPanel.tsx';",
        "export { default as AnswerKey } from './src/components/answer/AnswerKey.tsx';",
        "export { createElement } from 'react';",
        "export { renderToStaticMarkup } from 'react-dom/server.browser';",
        // English, as the app's keys are: text reads as the learner sees it.
        "import i18n from 'i18next'; import { initReactI18next } from 'react-i18next';",
        // The app's own options (src/i18n/index.ts): a key is the whole English text.
        "i18n.use(initReactI18next).init({ lng: 'en', resources: {}, initAsync: false, initImmediate: false, keySeparator: false, nsSeparator: false, interpolation: { escapeValue: false } });",
    ].join('\n'), { define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty' } })).href);
    const html = (component, props) => panel.renderToStaticMarkup(panel.createElement(component, props));
    const keyShown = (q) => html(panel.AnswerKey, { question: { question: 'x', ...n(...q) } });
    check('the distance printed beside a number is the one it is marked with',
        keyShown(['10/3', 0.5]).includes('anything within 0.05 counts') && keyShown(['9.81', 0.01]).includes('anything within 0.01 counts')
        && !keyShown(['3/2', 0.5]).includes('within') && !keyShown(['9.81', undefined]).includes('within'), keyShown(['10/3', 0.5]));
    const rows = (tests) => html(panel.TestRows, { run: { status: 'done', tests }, language: 'python' });
    const count = (s, re) => (s.match(re) || []).length;
    const call = (input, expected, actual) => ({ kind: 'call', input, expected, actual, pass: expected === actual });

    const allPass = rows([call('double(3)', '6', '6'), call('double(0)', '0', '0'), call('double(2)', '4', '4')]);
    check('every test passed: the count alone, no list of rows', !allPass.includes('<li') && allPass.includes('Tests passed: 3 of 3'), allPass.slice(0, 300));

    const oneFails = rows([call('double(3)', '6', '6'), call('double(-4)', '-8', '-4'), call('double(2)', '4', '4')]);
    check('one failed: a line per test, in order', count(oneFails, /<li/g) === 3 && oneFails.indexOf('double(3)') < oneFails.indexOf('double(-4)'));
    check('only the failed test says what was expected', count(oneFails, />Expected</g) === 1);
    const marks = oneFails.match(/<mark class="[^"]*"/g) ?? [];
    check('the differing characters are marked on both sides, underlined (2px) as well as filled',
        marks.length === 2 && marks.every(m => /\bunderline\b/.test(m) && /\bdecoration-2\b/.test(m) && /\bbg-\w+-100\b/.test(m))
        && /<mark[^>]*>4<\/mark>/.test(oneFails) && /<mark[^>]*>8<\/mark>/.test(oneFails), oneFails);
    check('every row names the learner\'s value for a screen reader, and no arrow is read',
        count(oneFails, /sr-only">Your result: /g) === 3 && count(oneFails, /aria-hidden="true">→/g) === 3 && count(oneFails, /→/g) === 3, oneFails);
    check('the columns are headed once, for the eye only: Input, and the learner\'s own result',
        count(oneFails, /<div aria-hidden="true"[^>]*><span class="col-start-2">Input<\/span><span class="col-start-4">Your result<\/span><\/div>/g) === 1, oneFails.slice(0, 600));
    // The alignment rests on these: every row a subgrid of the list's four
    // columns, and "Expected" under the input and the arrow, so the expected
    // value lands in the column of the one that came back.
    check('a row is a subgrid of the list, and "Expected" spans the input and arrow columns',
        count(oneFails, /<li class="col-span-4 grid grid-cols-subgrid /g) === 3
        && /<span class="col-start-2 col-span-2 [^"]*">Expected<\/span>/.test(oneFails)
        && /<ul role="list" class="col-span-4 grid grid-cols-subgrid /.test(oneFails), oneFails);
    const js = rows([call('sum([1, 2, 3])', '6', '3'), call('sum([])', '0', '0')]);
    check('a short wrong value with nothing in common is underlined whole, like any other', /<mark[^>]*>3<\/mark>/.test(js) && /<mark[^>]*>6<\/mark>/.test(js), js);

    const stdin = (input, expected, actual) => ({ kind: 'stdin', input, expected, actual, pass: expected === actual });
    const typed = rows([stdin('Ada\n', 'Hello, Ada!\n', 'Hello Ada\n'), stdin('', 'Hello, !\n', 'Hello \n'), stdin('Bo\n', 'Hello, Bo!\n', 'Hello, Bo!\n')]);
    check('typed input: headed the same way as calls', count(typed, /<div aria-hidden="true"[^>]*><span class="col-start-2">Input<\/span><span class="col-start-4">Your result<\/span><\/div>/g) === 1, typed.slice(0, 600));
    check('typed input: each row names its input for a screen reader', count(typed, /sr-only">Input: /g) === 3);
    check('an empty input reads "(empty)"', typed.includes('(empty)'));
    const twoLines = rows([stdin('3\n4\n', '7\n', '34\n'), stdin('1\n1\n', '2\n', '2\n')]);
    check('a typed input of two lines draws ↵ between them, hidden from screen readers and copying, which hear a pause',
        count(twoLines, /<span aria-hidden="true" class="select-none"> ↵ <\/span><span class="sr-only">, <\/span>/g) === 2
        && count(twoLines, /↵/g) === 2, twoLines);

    const lines = rows([stdin('2\n', 'one\ntwo\n', 'one\n'), stdin('1\n', 'one\n', 'one\n'), stdin('0\n', '\n', '\n')]);
    check('a missing line break is drawn as ↵ inside the mark, hidden from screen readers and copying',
        /<mark[^>]*>[^<]*<span aria-hidden="true" class="select-none">↵<\/span>/.test(lines), lines);

    const over = rows([{ ...call('spam()', 'x', 'x'.repeat(10)), over: true }, call('a()', '1', '1'), call('b()', '2', '2')]);
    check('output over the limit says so and is never diffed', over.includes('More than 64 KB of output') && !over.includes('<mark'));

    const run = (props) => html(panel.RunOutput, { language: 'python', ...props });
    const both = run({ run: { status: 'done', output: 'doubling 3\n', value: '6' }, test: { call: 'double(3)' } });
    check('Run: what was printed and what the call returned are named apart',
        both.indexOf('>Output<') < both.indexOf('doubling 3') && both.indexOf('doubling 3') < both.indexOf('>Return value<') && both.includes('double(3) <span'), both);
    const quiet = run({ run: { status: 'done', output: '', value: '6' }, test: { call: 'double(3)' } });
    check('Run: a call that printed nothing shows only its return value', !quiet.includes('>Output<') && quiet.includes('>Return value<') && !quiet.includes('Nothing was printed'), quiet);
    const silent = run({ run: { status: 'done', output: '' }, test: { stdin: 'Ada\n' } });
    check('Run: a program that printed nothing says so', silent.includes('>Output<') && silent.includes('Nothing was printed'), silent);
}

// ---------------------------------------------------------------------------
console.log(`\n${pass} passed, ${fail} failed`);
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the database handle is still open on Windows; swept by the OS */ }
process.exit(fail ? 1 : 0);
