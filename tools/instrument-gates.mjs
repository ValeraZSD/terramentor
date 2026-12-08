// tools/instrument-gates.mjs — the instrument runner and its free checks
// (server/instruments/).
//
// An instrument is a small JS module a model writes: it makes practice items
// (a prompt, maybe a picture, an input, a key) or a session brief with a
// rubric. Nothing a model wrote is trusted: its code runs in QuickJS inside a
// child process, its pictures pass an allowlist parser and are drawn by our
// own renderer, and four checks that cost nothing judge it before anyone sees
// an item. This suite holds all of that:
//
//   - every build carries what the runner loads (packages, the font, its
//     licence, the notice), and SECURITY.md says what the runner allows;
//   - the SVG parser refuses everything outside its allowlist;
//   - the binomial maths the proof check rests on gives known values;
//   - the reference palettes are the app's own theme tokens;
//   - the sandbox gives model code no clock, no randomness of its own, no
//     host, and a fresh context per call, and stops loops and memory bombs;
//   - three correct test-only instruments pass every check, in the child
//     process the server uses, with the same report for the same seed;
//   - the renderer draws what Skia's own SVG renderer draws;
//   - each deterministic mutant of those instruments is caught by the check
//     that should catch it, and each equivalent one passes;
//   - instruments are stored by content and belong to a course: deleting the
//     course deletes them and their check results.

import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'instrument-gates-'));
process.env.DB_PATH = join(scratch, 'test.db');
process.env.VAULT_ROOT = join(scratch, 'vault');
process.env.DATA_DIR = scratch;

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const S = '../server/instruments/';

let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
    if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};
const section = (title) => console.log(`\n${title}`);
const short = (v) => JSON.stringify(v)?.slice(0, 400);

// ---------------------------------------------------------------------------
section('What every build carries');
{
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    for (const dep of ['quickjs-emscripten-core', '@jitl/quickjs-ng-wasmfile-release-sync', '@napi-rs/canvas']) {
        check(`${dep} is a runtime dependency (Docker and the desktop build keep it)`, !!pkg.dependencies?.[dep], short(pkg.dependencies?.[dep]));
    }
    const fonts = join(root, 'server/instruments/fonts');
    for (const f of ['NotoSans-Regular.ttf', 'NotoSans-Bold.ttf', 'OFL.txt']) {
        check(`server/instruments/fonts/${f} ships inside server/, which both builds copy whole`, existsSync(join(fonts, f)));
    }
    const ofl = existsSync(join(fonts, 'OFL.txt')) ? readFileSync(join(fonts, 'OFL.txt'), 'utf8') : '';
    check('the font licence is the SIL Open Font License 1.1 with its copyright line', /SIL OPEN FONT LICENSE Version 1\.1/i.test(ofl) && /Copyright 2022 The Noto Project Authors/.test(ofl));
    const notices = readFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8');
    check('THIRD_PARTY_NOTICES.md names Noto Sans, its licence and where it ships', /Noto Sans/.test(notices) && /Open Font License/.test(notices) && /server\/instruments\/fonts/.test(notices));
    const security = readFileSync(join(root, 'SECURITY.md'), 'utf8');
    check('SECURITY.md describes the instrument runner (QuickJS, child process, SVG allowlist)', /instrument/i.test(security) && /QuickJS/.test(security) && /allowlist/i.test(security));
    const { runtimeSources } = await import('./lib/runtimeSources.mjs');
    check('the server reads the client palette helpers, so both builds ship them', runtimeSources(root).includes('src/components/visuals/palette.ts'));
    const docker = readFileSync(join(root, 'Dockerfile'), 'utf8');
    check('the Dockerfile copies the palette helpers into the image', /src\/components\/visuals\/palette\.ts/.test(docker));
}

// ---------------------------------------------------------------------------
section('The SVG allowlist');
const { parseSvg, serializeSvg, SVG_LIMITS } = await import(S + 'svg.js');
{
    const ok = parseSvg('<?xml version="1.0"?><!-- a comment --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" width="100" height="50">'
        + '<g transform="translate(5 5) rotate(10 50 25)" opacity="0.8"><rect data-name="a" x="0" y="0" width="10" height="10" rx="2" fill="accent"/>'
        + '<path d="M0 0 L10 10 h5 v5 c1 1 2 2 3 3 s4 4 5 5 q1 1 2 2 t3 3 a5 5 0 0 1 10 0 z" fill="none" stroke="#123456" stroke-width="2" stroke-dasharray="2 1"/></g>'
        + '<circle cx="5" cy="5" r="3" fill="series-2"/><ellipse cx="5" cy="5" rx="3" ry="2" fill="#abc"/><line x1="0" y1="0" x2="5" y2="5" stroke="fg" stroke-linecap="round"/>'
        + '<polyline points="0,0 5,5 10,0" fill="none" stroke="muted"/><polygon points="0 0 5 5 10 0" fill="bg" fill-rule="evenodd"/>'
        + '<text x="50" y="40" font-size="12" font-weight="bold" text-anchor="middle" dominant-baseline="middle" fill="fg">R &amp; D &#x41;&#66; &lt;3</text></svg>');
    check('a picture made only of allowed elements and attributes parses', !ok.error, short(ok.error));
    check('entities are decoded in text', ok.tree && ok.tree.children.at(-1).text === 'R & D AB <3', short(ok.tree?.children.at(-1)));
    const again = parseSvg(serializeSvg(ok.tree));
    check('its re-serialised form parses to the same tree', !again.error && JSON.stringify(again.tree) === JSON.stringify(ok.tree), short(again.error));
    check('the re-serialised form keeps palette names, not one theme\'s colours', /fill="accent"/.test(serializeSvg(ok.tree)));

    const refusals = [
        ['a script element', '<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>'],
        ['a style element', '<svg viewBox="0 0 10 10"><style>rect{fill:red}</style></svg>'],
        ['a title', '<svg viewBox="0 0 10 10"><title>x</title></svg>'],
        ['a desc', '<svg viewBox="0 0 10 10"><desc>x</desc></svg>'],
        ['a link', '<svg viewBox="0 0 10 10"><a href="https://example.com"><rect width="1" height="1"/></a></svg>'],
        ['an image', '<svg viewBox="0 0 10 10"><image href="data:image/png;base64,AAAA" width="1" height="1"/></svg>'],
        ['a use', '<svg viewBox="0 0 10 10"><use href="#x"/></svg>'],
        ['a foreignObject', '<svg viewBox="0 0 10 10"><foreignObject width="1" height="1"></foreignObject></svg>'],
        ['a mask', '<svg viewBox="0 0 10 10"><mask id="m"></mask></svg>'],
        ['a filter', '<svg viewBox="0 0 10 10"><filter id="f"></filter></svg>'],
        ['a tspan', '<svg viewBox="0 0 10 10"><text x="1" y="1"><tspan>a</tspan></text></svg>'],
        ['an event handler', '<svg viewBox="0 0 10 10"><rect width="1" height="1" onclick="x()"/></svg>'],
        ['a style attribute', '<svg viewBox="0 0 10 10"><rect width="1" height="1" style="fill:red"/></svg>'],
        ['an href on a shape', '<svg viewBox="0 0 10 10"><rect width="1" height="1" href="#x"/></svg>'],
        ['a url() paint', '<svg viewBox="0 0 10 10"><rect width="1" height="1" fill="url(#g)"/></svg>'],
        ['a named CSS colour', '<svg viewBox="0 0 10 10"><rect width="1" height="1" fill="red"/></svg>'],
        ['a DOCTYPE', '<!DOCTYPE svg [<!ENTITY x "y">]><svg viewBox="0 0 10 10"></svg>'],
        ['a named entity other than the five', '<svg viewBox="0 0 10 10"><text x="1" y="1">&nbsp;</text></svg>'],
        ['CDATA', '<svg viewBox="0 0 10 10"><text x="1" y="1"><![CDATA[x]]></text></svg>'],
        ['a processing instruction inside', '<svg viewBox="0 0 10 10"><?php x ?></svg>'],
        ['no viewBox', '<svg width="10" height="10"></svg>'],
        ['a root that is not svg', '<g></g>'],
        ['two roots', '<svg viewBox="0 0 10 10"></svg><svg viewBox="0 0 10 10"></svg>'],
        ['an unclosed element', '<svg viewBox="0 0 10 10"><g></svg>'],
        ['a duplicate attribute', '<svg viewBox="0 0 10 10"><rect width="1" width="2" height="1"/></svg>'],
        ['a path with a letter outside the path grammar', '<svg viewBox="0 0 10 10"><path d="M0 0 X 5 5"/></svg>'],
        ['a transform outside the allowed functions', '<svg viewBox="0 0 10 10"><g transform="perspective(3)"></g></svg>'],
        ['an id (nothing may point at another element)', '<svg viewBox="0 0 10 10"><rect id="r" width="1" height="1"/></svg>'],
        ['a picture over the size cap', `<svg viewBox="0 0 10 10">${'<rect width="1" height="1"/>'.repeat(Math.ceil(SVG_LIMITS.bytes / 28) + 1)}</svg>`],
        ['too many elements', `<svg viewBox="0 0 10 10">${'<g/>'.repeat(SVG_LIMITS.elements + 1)}</svg>`],
        ['nesting too deep', `<svg viewBox="0 0 10 10">${'<g>'.repeat(SVG_LIMITS.depth + 1)}${'</g>'.repeat(SVG_LIMITS.depth + 1)}</svg>`],
        ['a non-finite number', '<svg viewBox="0 0 10 10"><rect width="1e999" height="1"/></svg>'],
        ['a negative size', '<svg viewBox="0 0 10 10"><rect width="-1" height="1"/></svg>'],
    ];
    for (const [what, svg] of refusals) {
        const r = parseSvg(svg);
        check(`refused: ${what}`, r.error && r.error.code === 'svg' && typeof r.error.message === 'string' && r.error.message.length > 10, short(r.error || 'accepted'));
    }
}

// ---------------------------------------------------------------------------
section('The binomial maths behind the proof check');
const { binomialTail, clopperPearsonUpper, signTest } = await import(S + 'stats.js');
{
    const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));
    check('P(at least 9 of 10 at 0.9) = 0.7361', near(binomialTail(10, 9, 0.9), 0.7360989291), binomialTail(10, 9, 0.9));
    check('P(at least 9 of 10 at 0.5) = 11/1024', near(binomialTail(10, 9, 0.5), 11 / 1024), binomialTail(10, 9, 0.5));
    check('P(at least 0) = 1 and P(at least n+1) = 0', binomialTail(10, 0, 0.3) === 1 && binomialTail(10, 11, 0.3) === 0);
    check('upper 95% bound of 0 hits in 300 = 1 - 0.05^(1/300)', near(clopperPearsonUpper(0, 300), 1 - 0.05 ** (1 / 300)), clopperPearsonUpper(0, 300));
    check('upper 95% bound of 300 hits in 300 = 1', clopperPearsonUpper(300, 300) === 1);
    const u = clopperPearsonUpper(30, 300);
    check('upper 95% bound of 30 in 300 lies where the tail is 5%', u > 0.1 && near(1 - binomialTail(300, 31, u), 0.05, 1e-4), u);
    check('sign test: 10 against 0 is p = 1/1024', near(signTest(10, 0), 1 / 1024));
}

// ---------------------------------------------------------------------------
section('The reference palettes are the app\'s theme tokens');
const { REFERENCE_PALETTES, PALETTE_NAMES, resolveColour } = await import(S + 'palette.js');
{
    const css = readFileSync(join(root, 'src/index.css'), 'utf8');
    const token = (name) => {
        const m = css.match(new RegExp(`--${name}:\\s*(\\d+)\\s+(\\d+)\\s+(\\d+);`));
        return m ? `#${m.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}` : null;
    };
    const L = REFERENCE_PALETTES.light;
    const D = REFERENCE_PALETTES.dark;
    check('light: background, text, muted and border are the light tokens',
        L.bg === token('c-white') && L.fg === token('c-slate-800') && L.muted === token('c-slate-500') && L.border === token('c-slate-200'), short(L));
    check('dark: background, text, muted and border are the dark tokens',
        D.bg === token('c-slate-900') && D.fg === token('c-slate-100') && D.muted === token('c-slate-400') && D.border === token('c-slate-700'), short(D));
    const darkAccent = css.match(/\.dark\s*\{[^}]*--accent-fg-rgb:\s*(\d+)\s+(\d+)\s+(\d+);/);
    check('dark: the accent is the accent the dark theme uses for marks on the page', darkAccent && D.accent === `#${darkAccent.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`, short(D.accent));
    check('the palette names are the documented vocabulary', JSON.stringify(PALETTE_NAMES) === JSON.stringify(['bg', 'fg', 'muted', 'border', 'accent', 'accent2', 'series-1', 'series-2', 'series-3', 'series-4', 'series-5', 'series-6']));
    check('a palette name resolves per theme; a literal stays itself', resolveColour('fg', L) === L.fg && resolveColour('fg', D) === D.fg && resolveColour('#abc', L) === '#aabbcc' && resolveColour('none', L) === null);
}

// ---------------------------------------------------------------------------
section('The bundled font');
const { fontCoverage } = await import(S + 'font.js');
{
    const cover = fontCoverage();
    check('the font covers Latin, Greek and Cyrillic letters, digits and common signs',
        [...'AZaz09%°±×÷−–€ΩЖжéßłő'].every((c) => cover.has(c.codePointAt(0))), [...'AZaz09%°±×÷−–€ΩЖжéßłő'].filter((c) => !cover.has(c.codePointAt(0))).join(''));
    check('and not CJK or emoji (a picture using them is refused, not drawn as boxes)', !cover.has('中'.codePointAt(0)) && !cover.has(0x1F600));
}

// ---------------------------------------------------------------------------
section('The sandbox');
const { loadSandbox, CALL_LIMITS } = await import(S + 'sandbox.js');
{
    const box = await loadSandbox();
    const run = (code, args = [{}], name = 'make', seed = [1, 2, 3, 4]) => box.call(code, name, args, seed);
    const rngCode = 'export function make(k, rng) { return [rng(), rng.int(1, 3), rng.pick(["a","b"]), rng.shuffle([1,2,3,4])]; }';
    const a = run(rngCode);
    const b = run(rngCode);
    const c = run(rngCode, [{}], 'make', [9, 9, 9, 9]);
    check('the seeded rng gives the same values for the same seed', a.ok && JSON.stringify(a.value) === JSON.stringify(b.value), short(a));
    check('and different values for another seed', c.ok && JSON.stringify(a.value) !== JSON.stringify(c.value));
    check('rng.int is inclusive and rng.shuffle returns a permutation', a.ok && [1, 2, 3].includes(a.value[1]) && JSON.stringify([...a.value[3]].sort()) === '[1,2,3,4]');
    const ints = run('export function make(k, rng) { const s = new Set(); for (let i = 0; i < 400; i++) s.add(rng.int(1, 3)); return [...s].sort(); }');
    check('rng.int reaches both ends of its range', ints.ok && JSON.stringify(ints.value) === '[1,2,3]', short(ints));
    const frozen = run('export function make(k, rng) { try { rng.int = () => 7; } catch (e) { return "refused"; } return rng.int(1, 3); }');
    check('the rng cannot be replaced by the instrument', frozen.ok && frozen.value !== 7, short(frozen));

    const mathRandom = run('export function make() { return Math.random(); }');
    check('Math.random fails with a plain message pointing at rng', !mathRandom.ok && /Math\.random/.test(mathRandom.error.message) && /rng/.test(mathRandom.error.message), short(mathRandom));
    const clock = run('export function make() { return Date.now(); }');
    check('Date fails with a plain message: no clock', !clock.ok && /Date/.test(clock.error.message) && /clock/.test(clock.error.message), short(clock));
    const newDate = run('export function make() { return new Date().getTime(); }');
    check('new Date() fails the same way', !newDate.ok && /Date/.test(newDate.error.message), short(newDate));
    const perf = run('export function make() { return performance.now(); }');
    check('performance fails with a plain message', !perf.ok && /performance/.test(perf.error.message), short(perf));
    const intl = run('export function make() { return new Intl.NumberFormat().format(1); }');
    check('Intl is absent', !intl.ok && /Intl/.test(intl.error.message), short(intl));
    const globals = run('export function make() { return ["fetch","require","process","os","std","setTimeout","XMLHttpRequest","WebAssembly","WeakRef","FinalizationRegistry"].map((g) => typeof globalThis[g]); }');
    check('no host: fetch, require, process, os, std, timers, WebAssembly, WeakRef are all undefined',
        globals.ok && globals.value.every((t) => t === 'undefined'), short(globals));

    const t0 = Date.now();
    const loop = run('export function make() { for (;;) {} }');
    const took = Date.now() - t0;
    check('an endless loop is stopped at the call deadline', !loop.ok && loop.error.limit === 'time' && took < CALL_LIMITS.ms + 1500, `${took} ms ${short(loop)}`);
    const topLoop = run('for (;;) {}\nexport function make() { return 1; }');
    check('an endless loop at the top of the module is stopped too', !topLoop.ok && topLoop.error.limit === 'time', short(topLoop));
    const bomb = run('export function make() { const a = []; for (;;) a.push("x".repeat(1e6) + a.length); }');
    check('a memory bomb is stopped at the memory limit', !bomb.ok && bomb.error.limit === 'memory', short(bomb));
    const deep = run('function f(n) { return f(n + 1) + 1; } export function make() { return f(0); }');
    check('runaway recursion is stopped', !deep.ok && /stack|recursion/i.test(deep.error.message), short(deep));
    const big = run(`export function make() { return "x".repeat(${CALL_LIMITS.resultBytes + 10}); }`);
    check('a result over the size cap is refused inside the sandbox', !big.ok && big.error.limit === 'size', short(big));
    const imp = run('import fs from "fs";\nexport function make() { return 1; }');
    check('an import is refused', !imp.ok && /import/i.test(imp.error.message), short(imp));
    const missing = run('export function other() { return 1; }');
    check('a missing export is named', !missing.ok && /make/.test(missing.error.message), short(missing));
    const promise = run('export async function make() { return 1; }');
    check('an async make is reported as a promise, not run', promise.ok && promise.value?.__promise === true, short(promise));
    const state = 'let calls = 0; export function make() { calls += 1; return calls; }';
    check('every call starts from a fresh context (module state does not carry over)', run(state).value === 1 && run(state).value === 1);
    const logs = run('export function make() { for (let i = 0; i < 100; i++) log("line " + i, { i }); return 1; }');
    check('log is kept, capped', logs.ok && logs.logs.length === CALL_LIMITS.logLines && /line 0/.test(logs.logs[0]), short(logs.logs));
    const thrown = run('export function make() { throw new TypeError("bad knob"); }');
    check('a thrown error comes back with its class and message', !thrown.ok && thrown.error.message === 'TypeError: bad knob', short(thrown));
    const syntax = run('export function make( {');
    check('a syntax error comes back as one', !syntax.ok && /SyntaxError/.test(syntax.error.message), short(syntax));
}

// ---------------------------------------------------------------------------
section('Correct instruments pass every check, in the child process the server uses');
const { checkInstrument, renderItems } = await import(S + 'runner.js');
const { runChecks } = await import(S + 'checks.js');
const { fixture, MUTANTS, LATER } = await import('./fixtures/instruments/mutants.mjs');
const FIXTURES = {
    chart: { kind: 'item', ...fixture('chart') },
    bars: { kind: 'item', ...fixture('bars') },
    explain: { kind: 'session', ...fixture('explain') },
};
const firstFailing = (report) => report.checks.find((c) => !c.passed && !c.skipped);
const codesOf = (c) => (c?.findings || []).map((f) => f.code);
const reports = {};
for (const [name, instrument] of Object.entries(FIXTURES)) {
    const report = await checkInstrument(instrument, { baseSeed: 'gate-1' });
    reports[name] = report;
    const failing = firstFailing(report);
    check(`${name}: passes checks 1-4`, report.passed === true, short(failing));
    check(`${name}: reports the four checks in order`, JSON.stringify(report.checks.map((c) => c.id)) === '[1,2,3,4]');
    check(`${name}: reports its time and the child's peak memory`, report.ms > 0 && report.rssMb > 0, short({ ms: report.ms, rssMb: report.rssMb }));
    console.log(`      ${name}: ${report.ms} ms, child peak ${report.rssMb} MB, version ${report.version.slice(0, 12)}`);
}
{
    const chart = reports.chart;
    const behaviour = chart.checks.find((c) => c.id === 2);
    check('chart: 200 seeds were made and every claim was measured', behaviour.stats.seeds === 200 && behaviour.stats.claimsMeasured >= 200, short(behaviour.stats));
    check('chart: the largest claim error is inside half the tolerance', behaviour.stats.worstClaimError <= 1.5, short(behaviour.stats));
    const proof = chart.checks.find((c) => c.id === 3);
    check('chart: the proof check scored every blind guesser on a pool of 300', proof.stats.pool === 300 && proof.stats.guessers.length >= 4, short(proof.stats));
    check('chart: the guess value is the best guesser\'s rate, clamped to 0.01-0.99', chart.guess >= 0.01 && chart.guess <= 0.99
        && Math.abs(chart.guess - Math.min(0.99, Math.max(0.01, Math.max(...proof.stats.guessers.map((g) => g.rate))))) < 1e-9, short({ guess: chart.guess }));
    const bars = reports.bars;
    check('bars: options are guessed near chance (one in four)', bars.guess > 0.15 && bars.guess < 0.4, short(bars.guess));
    const explain = reports.explain;
    check('explain: the proof check is skipped for a session, with the reason', explain.checks[2].skipped === true && /rubric|session/i.test(explain.checks[2].reason || ''), short(explain.checks[2]));
    check('explain: a session has no guess value', explain.guess === null);
    const again = await checkInstrument(FIXTURES.bars, { baseSeed: 'gate-1' });
    const strip = (r) => JSON.stringify(r.checks.map(({ id, passed, findings, stats }) => ({ id, passed, findings, stats: { ...stats, ms: 0 } })));
    check('the same base seed gives the same report', strip(again) === strip(bars));
    const other = await checkInstrument(FIXTURES.bars, {});
    check('without a base seed every run draws fresh seeds', other.baseSeed !== bars.baseSeed && other.passed === true, short(other.baseSeed));
}

// ---------------------------------------------------------------------------
section('Pictures, as the learner will see them');
{
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const { renderTree } = await import(S + 'render.js');
    const { instrumentItem } = await import(S + 'checks.js');
    // Our renderer against Skia's own SVG renderer, on the fixtures' pictures
    // without their text (the two place glyphs differently; text has its own
    // checks). The renderer draws from the parsed tree, so it is the one that
    // must agree with the reference, not the other way round.
    let worst = 0;
    let compared = 0;
    for (const [name, seed] of [['chart', 1], ['chart', 2], ['chart', 5], ['bars', 3]]) {
        const made = await instrumentItem(FIXTURES[name], { seed, knobs: name === 'chart' ? { shape: ['ring', 'bar', 'gauge'][seed % 3], step: 1 } : { gap: 20 } });
        const { tree } = parseSvg(made.item.picture);
        const noText = { ...tree, children: tree.children.filter((n) => n.name !== 'text') };
        for (const theme of ['light', 'dark']) {
            const palette = REFERENCE_PALETTES[theme];
            const ours = renderTree(noText, palette, { widthPx: 480 });
            const svg = serializeSvg(noText, { palette, widthPx: 480 });
            const img = await loadImage(Buffer.from(svg));
            const ref = createCanvas(ours.width, ours.height);
            const rctx = ref.getContext('2d');
            rctx.fillStyle = palette.bg;
            rctx.fillRect(0, 0, ref.width, ref.height);
            rctx.drawImage(img, 0, 0, ref.width, ref.height);
            const A = ours.getContext('2d').getImageData(0, 0, ours.width, ours.height).data;
            const B = rctx.getImageData(0, 0, ref.width, ref.height).data;
            let off = 0;
            for (let i = 0; i < A.length; i += 4) {
                if (Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2])) > 48) off++;
            }
            worst = Math.max(worst, off / (A.length / 4));
            compared++;
        }
    }
    check(`our renderer draws what Skia's SVG renderer draws (${compared} pictures, worst ${(worst * 100).toFixed(2)}% of pixels differ)`, compared === 8 && worst < 0.01);

    const req = [{ seed: 7, knobs: { shape: 'ring', step: 1 } }, { seed: 8, knobs: { shape: 'gauge', step: 5 } }];
    const light = await renderItems(FIXTURES.chart, req, { theme: 'light', widthPx: 640 });
    const lightAgain = await renderItems(FIXTURES.chart, req, { theme: 'light', widthPx: 640 });
    const dark = await renderItems(FIXTURES.chart, req, { theme: 'dark', widthPx: 640 });
    const isPng = (b) => Buffer.isBuffer(b) && b.subarray(1, 4).toString() === 'PNG';
    check('the child renders each item to a PNG', light.length === 2 && light.every((r) => isPng(r.png)), short(light.map((r) => r.error)));
    check('the same item and theme give the same pixels', light.every((r, i) => r.png.equals(lightAgain[i].png)));
    check('the dark theme gives different pixels', light.every((r, i) => !r.png.equals(dark[i].png)));
    const png = await loadImage(light[0].png);
    check('the PNG is as wide as asked, in the picture\'s aspect ratio', png.width === 640 && png.height === 640, `${png.width}x${png.height}`);
    const served = await renderItems(FIXTURES.bars, Array.from({ length: 40 }, (_, i) => ({ seed: 100 + i, knobs: { gap: 20 } })), { theme: 'light', widthPx: 320 });
    const firstRight = served.filter((r) => r.item.input.options[0] === r.item.key).length;
    check('options are served in the harness\'s own seeded order, not the instrument\'s', firstRight > 2 && firstRight < 25, `${firstRight} of 40 had the key first`);
    check('an item is the same for the same seed and knobs', JSON.stringify(served[0].item) === JSON.stringify((await renderItems(FIXTURES.bars, [{ seed: 100, knobs: { gap: 20 } }], { theme: 'light', widthPx: 320 }))[0].item));
}

// ---------------------------------------------------------------------------
section('Each deterministic mutant is caught by the check that should catch it');
{
    let caught = 0;
    let generic = 0;
    for (const m of MUTANTS) {
        const base = FIXTURES[m.base];
        const mutated = { kind: base.kind, ...m.apply({ code: base.code, manifest: base.manifest }) };
        const report = await runChecks(mutated, { baseSeed: `mutant-${m.id}` });
        if (m.equivalent) {
            check(`equivalent, passes: ${m.id} (${m.equivalent})`, report.passed === true, short(firstFailing(report)));
            continue;
        }
        generic++;
        const failing = firstFailing(report);
        const want = [m.expect.check].flat();
        const ok = report.passed === false && failing && want.includes(failing.id) && codesOf(failing).includes(m.expect.code);
        if (ok) caught++;
        check(`caught: ${m.id} at check ${failing?.id ?? '-'} (${m.expect.code})`, ok,
            `expected check ${want.join(' or ')} with ${m.expect.code}; got ${short(failing ? { id: failing.id, findings: failing.findings } : 'passed')}`);
        const msg = failing?.findings?.find((f) => f.code === m.expect.code)?.message || '';
        if (ok && msg.length < 20) check(`${m.id}: the finding says what is wrong in a sentence`, false, msg);
    }
    console.log(`      generic deterministic mutants caught: ${caught} of ${generic}`);
    console.log(`      left for the model checks: ${LATER.length} (${LATER.join('; ')})`);
}

// ---------------------------------------------------------------------------
section('Instruments are stored by content and belong to a course');
{
    const { default: db } = await import('../server/database.js');
    const { instrumentVersion, saveInstrument, recordChecks, latestChecks } = await import(S + 'store.js');
    const { SYNC_TABLES } = await import('../server/syncTables.js');
    check('instruments sync as course content with a uuid', SYNC_TABLES.instruments?.class === 'content' && SYNC_TABLES.instruments?.uuid === true, short(SYNC_TABLES.instruments));
    check('check results are a cache: re-run on every device, never synced', SYNC_TABLES.instrument_checks?.class === 'cache', short(SYNC_TABLES.instrument_checks));
    const project = db.prepare("INSERT INTO projects (name) VALUES ('Instrument gate course')").run().lastInsertRowid;
    const v1 = instrumentVersion(FIXTURES.chart);
    const reordered = { ...FIXTURES.chart, manifest: Object.fromEntries(Object.entries(FIXTURES.chart.manifest).reverse()) };
    check('the version is a content hash, blind to key order in the manifest', /^[0-9a-f]{64}$/.test(v1) && instrumentVersion(reordered) === v1);
    check('a changed byte of code is a new version', instrumentVersion({ ...FIXTURES.chart, code: FIXTURES.chart.code + ' ' }) !== v1);
    const a = saveInstrument(db, { projectId: project, ...FIXTURES.chart, builtBy: 'test-model' });
    const b = saveInstrument(db, { projectId: project, ...FIXTURES.chart, builtBy: 'test-model' });
    check('saving the same instrument twice keeps one row', a.id === b.id && db.prepare('SELECT COUNT(*) AS n FROM instruments WHERE project_id = ?').get(project).n === 1);
    check('the row has a uuid, its version and a timestamp in ISO form', /^[0-9a-f-]{36}$/.test(a.uuid) && a.version === v1 && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(a.created_at), short(a));
    const fixedRow = saveInstrument(db, { projectId: project, ...FIXTURES.chart, code: FIXTURES.chart.code + '\n', builtBy: 'test-model', instrumentUuid: a.instrument_uuid });
    check('a fix is a new version of the same instrument', fixedRow.id !== a.id && fixedRow.instrument_uuid === a.instrument_uuid && fixedRow.version !== a.version);
    recordChecks(db, a.id, reports.chart);
    const latest = latestChecks(db, a.id);
    check('a check report is recorded against its version', latest && latest.passed === 1 && JSON.parse(latest.report).version === reports.chart.version, short(latest));
    let refused = false;
    try { saveInstrument(db, { projectId: project, ...FIXTURES.chart, kind: 'other', builtBy: 'x' }); } catch { refused = true; }
    check('an unknown kind is refused', refused);
    db.prepare('DELETE FROM projects WHERE id = ?').run(project);
    check('deleting the course deletes its instruments and their check results',
        db.prepare('SELECT COUNT(*) AS n FROM instruments WHERE project_id = ?').get(project).n === 0
        && db.prepare('SELECT COUNT(*) AS n FROM instrument_checks WHERE instrument_id = ?').get(a.id).n === 0);
    db.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the WAL */ }
process.exitCode = fail ? 1 : 0;
