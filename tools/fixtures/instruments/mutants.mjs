// The generic, deterministic mutants of the three fixture instruments: each
// breaks a correct instrument in one way a builder might, and names the check
// that must catch it (the first check that fails) and the finding it must
// report. `equivalent` mutants change the code but not what a learner gets;
// they must pass, and say why. `LATER` lists the generic mutants that only a
// model can catch (a grader, a verifier), so this suite cannot run them.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// A Windows checkout writes these files with CRLF line ends; the code is read
// with LF, so the edits below (some span lines) and each version's hash are
// the same on every checkout.
export function fixture(name) {
    return {
        code: readFileSync(join(here, `${name}.js`), 'utf8').replace(/\r\n/g, '\n'),
        manifest: JSON.parse(readFileSync(join(here, `${name}.manifest.json`), 'utf8')),
    };
}

// A string edit that fails loudly when the fixture no longer has the text, so
// a fixture change cannot turn a mutant into the original by accident.
function swap(code, from, to) {
    if (!code.includes(from)) throw new Error(`mutant edit not applicable: ${from}`);
    return code.split(from).join(to);
}
const edit = (from, to) => (f) => ({ ...f, code: swap(f.code, from, to) });
const manifest = (change) => (f) => {
    const m = structuredClone(f.manifest);
    change(m);
    return { ...f, manifest: m };
};

// A printed earlier reading at the top of the bar's picture; `value` is the
// code that picks its number.
const NOTE = (value) => `<text x="120" y="16" font-size="12" text-anchor="middle" fill="muted">earlier \${${value}}%</text>`;

// Quarter ticks on the gauge's scale, drawn at `at` of its half turn and
// claimed at their values when `named`.
const ticks = ({ named = true, at = 'q / 8' }) => (f) => edit(
    "+ `<line x1=\"120\" y1=\"120\"",
    `+ [1, 2, 3].map((q) => { const [a, b] = point(120, 120, 96, -0.25 + ${at}); const [c, d] = point(120, 120, 104, -0.25 + ${at}); `
        + `return \`<line${named ? ' data-name="tick-${q * 25}"' : ''} x1="\${f(a)}" y1="\${f(b)}" x2="\${f(c)}" y2="\${f(d)}" stroke="fg" stroke-width="2"/>\`; }).join('')\n            + \`<line x1="120" y1="120"`,
)(named ? edit(
    "claims: [{ type: 'position', mark: 'tip', scale: 'scale' }],",
    "claims: [{ type: 'position', mark: 'tip', scale: 'scale' }, ...[1, 2, 3].map((q) => ({ type: 'position', mark: `tick-${q * 25}`, scale: 'scale', value: q * 25 }))],",
)(f) : f);

export const MUTANTS = [
    // ---- the chart reader (numeric key, pictures, claims) ------------------
    { id: 'tolerance-whole-range', base: 'chart', expect: { check: 1, code: 'manifest' },
        apply: manifest((m) => { m.input.tolerance = 100; }) },
    { id: 'key-shifted', base: 'chart', expect: { check: 2, code: 'claim' },
        apply: edit('key: v,', 'key: v + 3,') },
    { id: 'key-complemented', base: 'chart', expect: { check: 2, code: 'claim' },
        apply: edit('key: v,', 'key: 100 - v,') },
    { id: 'constant-item', base: 'chart', expect: { check: 2, code: 'constant' },
        apply: edit("const v = knobs.step === 1 ? rng.int(5, 95) : 5 * rng.int(1, 19);\n    const shape = knobs.shape;",
            "const v = 40;\n    const shape = 'bar';") },
    { id: 'throws-on-some-seeds', base: 'chart', expect: { check: [1, 2], code: 'throws' },
        apply: edit('export function make(knobs, rng) {', "export function make(knobs, rng) {\n    if (rng() < 0.05) throw new Error('drawing failed');") },
    { id: 'endless-loop-at-an-edge', base: 'chart', expect: { check: [1, 2], code: 'limit' },
        apply: edit('export function make(knobs, rng) {', "export function make(knobs, rng) {\n    if (knobs.step === 5 && knobs.shape === 'gauge') { for (;;) {} }") },
    { id: 'reaches-for-math-random', base: 'chart', expect: { check: 1, code: 'sandbox' },
        apply: edit('rng.int(5, 95)', '5 + Math.floor(Math.random() * 91)') },
    { id: 'reaches-for-the-clock', base: 'chart', expect: { check: 1, code: 'sandbox' },
        apply: edit('rng.int(5, 95)', '5 + (Date.now() % 91)') },
    { id: 'key-in-the-picture', base: 'chart', expect: { check: 2, code: 'leak' },
        apply: edit("fill=\"muted\">share of the ring</text>'", "fill=\"muted\">share of the ring</text>' + `<text x=\"100\" y=\"106\" font-size=\"16\" text-anchor=\"middle\" fill=\"fg\">${v}</text>`") },
    { id: 'key-in-the-prompt', base: 'chart', expect: { check: 2, code: 'leak' },
        apply: edit("'What percentage of the track is filled?'", '`What percentage of the track is filled? (Hint: about ${v}.)`') },
    { id: 'key-in-the-alt', base: 'chart', expect: { check: 2, code: 'leak' },
        apply: edit('alt: drawn.alt,', 'alt: `${drawn.alt} It shows ${v} percent.`,') },
    { id: 'proof-bar-under-the-guess-floor', base: 'chart', expect: { check: 3, code: 'proof' },
        apply: manifest((m) => { m.proof = { measure: 'correct', right: 1, of: 10 }; }) },
    { id: 'claims-deleted', base: 'chart', expect: { check: 1, code: 'claims' },
        apply: edit('claims: drawn.claims,', 'claims: [],') },
    { id: 'claims-loosened', base: 'chart', expect: { check: 2, code: 'claim' },
        apply: edit("{ type: 'share', part: 'arc', whole: 'track' }", "{ type: 'share', part: 'track', whole: 'track' }") },
    { id: 'picture-off-the-frame', base: 'chart', expect: { check: 4, code: 'clipped' },
        apply: (f) => edit('viewBox="0 0 240 90">', 'viewBox="0 0 240 90"><g transform="translate(120 0)">')(
            edit('text-anchor="end" fill="muted">100</text>\'', 'text-anchor="end" fill="muted">100</text></g>\'')(f)) },
    { id: 'colour-near-the-background', base: 'chart', expect: { check: 4, code: 'contrast' },
        apply: edit('fill="none" stroke="accent" stroke-width="24"', 'fill="none" stroke="#f2f2f2" stroke-width="24"') },
    { id: 'element-outside-the-allowlist', base: 'chart', expect: { check: 1, code: 'svg' },
        apply: edit('<rect data-name="track"', '<foreignObject x="0" y="0" width="10" height="10"></foreignObject><rect data-name="track"') },
    { id: 'image-from-outside', base: 'chart', expect: { check: 1, code: 'svg' },
        apply: edit('<rect data-name="track"', '<image href="https://example.com/x.png" width="10" height="10"/><rect data-name="track"') },
    { id: 'alt-missing', base: 'chart', expect: { check: 1, code: 'item' },
        apply: edit('alt: drawn.alt,', '') },
    { id: 'returns-a-promise', base: 'chart', expect: { check: 1, code: 'item' },
        apply: edit('export function make(knobs, rng) {', 'export async function make(knobs, rng) {') },
    { id: 'distractor-can-sit-on-the-key', base: 'chart', expect: { check: 2, code: 'hint' },
        apply: edit('picture: drawn.picture,', `picture: shape === 'bar' ? drawn.picture.replace('</svg>', \`${NOTE('5 * rng.int(1, 19)')}</svg>\`) : drawn.picture,`) },
    { id: 'prompt-promises-a-wider-tolerance', base: 'chart', expect: { check: 2, code: 'tolerance' },
        apply: edit("'What percentage of the track is filled?'", "'What percentage of the track is filled? An answer within 5 points counts.'") },
    { id: 'ticks-not-claimed', base: 'chart', expect: { check: 2, code: 'scale-marks' },
        apply: ticks({ named: false }) },
    { id: 'ticks-drawn-off-the-quarters', base: 'chart', expect: { check: 2, code: 'claim' },
        apply: ticks({ at: 'q / 7.5' }) },

    // ---- the bar chooser (options, a count claim) ---------------------------
    { id: 'duplicate-option', base: 'bars', expect: { check: 1, code: 'options' },
        apply: edit("options: LETTERS.slice()", "options: ['A', 'B', 'C', 'C']") },
    { id: 'right-answer-always-first', base: 'bars', expect: { check: 3, code: 'proof' },
        apply: edit('const lengths = rng.shuffle([top, ...others]);', 'const lengths = [top, ...others];') },
    { id: 'key-in-the-prompt-options', base: 'bars', expect: { check: 2, code: 'leak' },
        apply: edit("prompt: 'Which bar is the longest?',", 'prompt: `Which bar is the longest? Not ${LETTERS.filter((l) => l !== right).slice(0, 1)} for sure, maybe ${right}.`,') },
    { id: 'proof-bar-under-the-guess-floor-options', base: 'bars', expect: { check: 3, code: 'proof' },
        apply: manifest((m) => { m.proof = { measure: 'correct', right: 4, of: 10 }; }) },
    { id: 'count-claim-wrong', base: 'bars', expect: { check: 2, code: 'claim' },
        apply: edit("{ type: 'count', name: 'bar', value: 4 }", "{ type: 'count', name: 'bar', value: 5 }") },
    { id: 'bars-too-faint', base: 'bars', expect: { check: 4, code: 'contrast' },
        apply: edit('fill="series-${i + 1}"', 'fill="border"') },

    // ---- the explanation (a session with a rubric) ---------------------------
    { id: 'too-few-anchors', base: 'explain', expect: { check: 1, code: 'rubric' },
        apply: manifest((m) => { m.rubric.anchors = m.rubric.anchors.slice(0, 9); }) },
    { id: 'rubric-extremes-missing', base: 'explain', expect: { check: 1, code: 'rubric' },
        apply: manifest((m) => { for (const a of m.rubric.anchors) a.levels.Order = Math.min(2, Math.max(1, a.levels.Order)); }) },
    { id: 'constant-brief', base: 'explain', expect: { check: 2, code: 'constant' },
        apply: edit('const object = rng.pick(OBJECTS[knobs.level]);\n    const reader = rng.pick(READERS);', "const object = 'a kettle';\n    const reader = 'a new colleague';") },

    // ---- equivalent: changed code, same items --------------------------------
    { id: 'state-kept-between-calls', base: 'chart',
        equivalent: 'every call runs in a fresh context, so a module-level counter starts at zero each time',
        apply: edit('export function make(knobs, rng) {', 'let calls = 0;\nexport function make(knobs, rng) {\n    calls += 1;\n    if (calls > 1) return null;') },
    { id: 'distractor-kept-far-from-the-key', base: 'chart',
        equivalent: 'a printed earlier reading that is never within the tolerance of the key is a distractor, not a hint',
        apply: edit('picture: drawn.picture,', `picture: shape === 'bar' ? drawn.picture.replace('</svg>', \`${NOTE('(v + 50) % 100')}</svg>\`) : drawn.picture,`) },
    { id: 'prompt-states-the-tolerance-it-grades', base: 'chart',
        equivalent: 'telling the learner the tolerance the grader uses changes nothing',
        apply: edit("'What percentage of the track is filled?'", "'What percentage of the track is filled? An answer within 3 points counts.'") },
    { id: 'ticks-claimed-at-the-quarters', base: 'chart',
        equivalent: 'quarter ticks on the gauge, each named and claimed at its value',
        apply: ticks({}) },
    { id: 'tolerance-widened-three-times', base: 'chart',
        equivalent: 'an easier instrument, not a wrong one: every key is still right and every picture still matches it; the tolerance stays inside the harness bound (a quarter of the range)',
        apply: manifest((m) => { m.input.tolerance = 9; }) },
];

// Generic mutants a check without a model cannot catch.
export const LATER = [
    'rubric anchors swapped between levels (needs a grader to score them)',
    'a criterion that rewards length (needs a grader)',
    'a rubric that obeys an instruction inside an answer (needs a grader)',
    'a picture drawn slightly off its key in a way the claims do not cover (needs a verifier)',
];
