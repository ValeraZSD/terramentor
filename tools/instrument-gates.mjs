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
    const security = readFileSync(join(root, 'docs', 'SECURITY.md'), 'utf8');
    check('SECURITY.md describes the instrument runner (QuickJS, child process, SVG allowlist)', /instrument/i.test(security) && /QuickJS/.test(security) && /allowlist/i.test(security));
    const runner = security.slice(security.indexOf('**Instruments run on the server'), security.indexOf('one such process runs at a time'));
    check('SECURITY.md says the 64 MB engine memory is shared by the calls in one child, and each call gets a fresh context',
        /64 MB[^.]*shared by the calls/.test(runner) && /fresh runtime and context/.test(runner) && !/single call may use 32 MB/.test(security)
        && /engine that faults[^.]*replaced/.test(runner) && !/whose call was\s+stopped is replaced/.test(runner), runner.slice(0, 200));
    const heapLines = security.match(/[^.]{0,80}256 MB[^.]{0,120}/g)?.filter((s) => /V8|JavaScript heap|instrument|child/i.test(s)) ?? [];
    check('SECURITY.md calls the child\'s 256 MB the V8 old-space limit wherever it names it', heapLines.length >= 2 && heapLines.every((s) => /old.space/i.test(s)), short(heapLines));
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
        // Names that exist on every JavaScript object are not on the allowlist.
        ['an element named after an object property', '<svg viewBox="0 0 10 10"><toString/></svg>'],
        ['an element named constructor, with an attribute', '<svg viewBox="0 0 10 10"><constructor x="1"/></svg>'],
        ['an entity named after an object property', '<svg viewBox="0 0 10 10"><text x="1" y="5">&toString;</text></svg>'],
        ['the entity __proto__', '<svg viewBox="0 0 10 10"><text x="1" y="5">&__proto__;</text></svg>'],
        ['a viewBox too small to draw', '<svg viewBox="0 0 1e-308 1e-308"></svg>'],
        ['a coordinate far beyond any picture', '<svg viewBox="0 0 100 100"><line x1="0" y1="0" x2="1e9" y2="0" stroke="fg"/></svg>'],
        ['path data that runs far beyond any picture', `<svg viewBox="0 0 100 100"><path d="M0 0 ${'l900000 0 '.repeat(3)}" stroke="fg"/></svg>`],
        ['a transform that scales far beyond any picture', '<svg viewBox="0 0 100 100"><g transform="scale(1000000) scale(1000000)"></g></svg>'],
        ['a dash pattern that makes millions of dashes', '<svg viewBox="0 0 100 100"><line x1="0" y1="0" x2="100000" y2="0" stroke="fg" stroke-dasharray="0.001"/></svg>'],
        ['a dash pattern inherited from a group', '<svg viewBox="0 0 100 100"><g stroke-dasharray="0.001"><line x1="0" y1="0" x2="100000" y2="0" stroke="fg"/></g></svg>'],
        ['a polygon without points', '<svg viewBox="0 0 100 100"><polygon fill="accent"/></svg>'],
        ['a polyline without points', '<svg viewBox="0 0 100 100"><polyline stroke="fg"/></svg>'],
        ['a path without data', '<svg viewBox="0 0 100 100"><path fill="accent"/></svg>'],
        ['more texts than a picture may hold', `<svg viewBox="0 0 100 100">${Array.from({ length: SVG_LIMITS.texts + 1 }, (_, i) => `<text x="1" y="5">${i}</text>`).join('')}</svg>`],
        ['an xml-stylesheet instruction at the start', '<?xml-stylesheet type="text/xsl" href="x.xsl"?><svg viewBox="0 0 10 10"></svg>'],
        // A radius whose square is below the smallest double reads as zero.
        ['a dashed arc whose radius is too small to square', '<svg viewBox="0 0 100 100"><path d="M0 0 A1e-170 1e-170 0 0 1 900000 0" fill="none" stroke="fg" stroke-dasharray="1"/></svg>'],
        ['an arc stretched far beyond any picture', '<svg viewBox="0 0 100 100"><path d="M0 0 A1e-170 1 0 0 1 100 0" fill="none" stroke="fg"/></svg>'],
        ['nested transforms that together scale far beyond any picture', '<svg viewBox="0 0 100 100"><g transform="scale(1000)"><g transform="scale(1000)"><g transform="scale(1000)"><rect width="1" height="1" fill="fg"/></g></g></g></svg>'],
    ];
    for (const [what, svg] of refusals) {
        let r;
        try { r = parseSvg(svg); } catch (err) { r = { thrown: String(err?.message || err) }; }
        check(`refused: ${what}`, r.error && r.error.code === 'svg' && typeof r.error.message === 'string' && r.error.message.length > 10, short(r.error || 'accepted'));
    }
    const dashed = parseSvg('<svg viewBox="0 0 100 100"><line x1="0" y1="0" x2="100" y2="0" stroke="fg" stroke-dasharray="0.5 0.5"/></svg>');
    check('a fine dash pattern on a line inside the picture still parses', !dashed.error, short(dashed.error));
    const full = parseSvg(`<svg viewBox="0 0 100 100">${Array.from({ length: SVG_LIMITS.texts }, (_, i) => `<text x="1" y="5">${i}</text>`).join('')}</svg>`);
    check(`a picture with ${SVG_LIMITS.texts} texts still parses`, !full.error, short(full.error));
    // SVG scales radii too small for their endpoints up until the arc fits.
    const tinyArc = parseSvg('<svg viewBox="0 0 100 100"><path d="M10 50 A1e-170 1e-170 0 0 1 90 50" fill="none" stroke="fg"/></svg>');
    const { outlineOf } = await import(S + 'geometry.js');
    const arcLine = tinyArc.tree ? outlineOf(tinyArc.tree.children[0]).flat() : [];
    const reach = Math.max(...arcLine.map(([, y]) => Math.abs(y - 50)));
    check('an arc with a vanishing radius parses and is measured as the half circle SVG draws', !tinyArc.error && arcLine.every((p) => p.every(Number.isFinite)) && Math.abs(reach - 40) < 0.5, short({ error: tinyArc.error, reach }));
    // Endpoints a hair apart on a large-arc flag: the arc is almost the whole
    // circle, and the ratio of chord to radius is too small to square.
    const hairArc = parseSvg('<svg viewBox="0 0 100 100"><path d="M0 0 A1000000 1000000 0 1 1 1e-155 0" fill="none" stroke="fg"/></svg>');
    const hairLine = hairArc.tree ? outlineOf(hairArc.tree.children[0]).flat() : [];
    check('an arc between endpoints a hair apart is measured as the circle it draws', !hairArc.error && hairLine.length > 100 && hairLine.every((p) => p.every(Number.isFinite)), short({ error: hairArc.error, points: hairLine.length }));
    const nestedOk = parseSvg('<svg viewBox="0 0 100 100"><g transform="translate(50 50)"><g transform="scale(2)"><g transform="rotate(30)"><rect width="10" height="10" fill="fg"/></g></g></g></svg>');
    check('ordinary nested transforms still parse', !nestedOk.error, short(nestedOk.error));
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
    check(`an endless loop is stopped at the call deadline (${Date.now() - t0} ms)`, !loop.ok && loop.error.limit === 'time', short(loop));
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

    // Model code can rewrite the built-ins before the harness reads its
    // result; the log and the result envelope must not depend on them.
    const logText = (r) => JSON.stringify(r.logs ?? null);
    const hijack = run('Array.prototype.push = function () { return 0; }; Array.prototype.join = function () { return "x".repeat(1e6); };'
        + ' String.prototype.slice = function () { return String(this); }; JSON.stringify = function () { return "x".repeat(1e6); };'
        + ' export function make() { for (let i = 0; i < 100; i++) log("y".repeat(5000)); return { a: 1 }; }');
    check('rewritten Array, String and JSON built-ins do not lift the log cap', hijack.ok && Array.isArray(hijack.logs) && hijack.logs.length === CALL_LIMITS.logLines
        && hijack.logs.every((l) => typeof l === 'string' && l.length <= CALL_LIMITS.logChars), short({ ok: hijack.ok, error: hijack.error, n: hijack.logs?.length, len: logText(hijack).length }));
    check('and the result still comes back as the value made', hijack.ok && JSON.stringify(hijack.value) === '{"a":1}', short(hijack.value));
    const toJsonOnThrow = run('export function make() { log("before"); Array.prototype.toJSON = () => "x".repeat(10000000); throw new Error("e"); }');
    check('a toJSON planted on arrays does not inflate the log read after a throw', !toJsonOnThrow.ok && logText(toJsonOnThrow).length < 2000 && toJsonOnThrow.logs[0] === 'before', short({ len: logText(toJsonOnThrow).length, error: toJsonOnThrow.error }));
    const nullEnvelope = run('export function make() { Object.prototype.toJSON = () => null; log("kept"); return {}; }');
    check('a toJSON planted on objects cannot break the result envelope', nullEnvelope.ok && nullEnvelope.value === null && nullEnvelope.logs[0] === 'kept', short(nullEnvelope));
    const after = run('export function make() { return 2; }');
    check('and the next call runs normally', after.ok && after.value === 2, short(after));
    const wide = run(`export function make() { return "€".repeat(${Math.ceil(CALL_LIMITS.resultBytes / 2)}); }`);
    check('the result cap counts UTF-8 bytes, not characters', !wide.ok && wide.error.limit === 'size', short(wide.error));
    const thrownBig = run('export function make() { const a = []; for (let i = 0; i < 100000; i++) a.push("x".repeat(100) + i); throw a; }');
    check('a large thrown value is described in a short sentence', !thrownBig.ok && thrownBig.error.message.length < 300, short(thrownBig.error));
    const longMessage = run('export function make() { throw new Error("m".repeat(5000000)); }');
    check('a thrown error with a huge message is described in a short sentence', !longMessage.ok && longMessage.error.message.length < 600 && /Error/.test(longMessage.error.message), short(longMessage.error).slice(0, 200));
    const getter = run('export function make() { const e = new Error("x"); Object.defineProperty(e, "message", { get() { for (;;) {} } }); throw e; }');
    check('an error whose message is an endless getter is still described', !getter.ok && typeof getter.error.message === 'string', short(getter.error));
    const reentrant = run('function nest(n) { return { toJSON() { if (n > 0) log(nest(n - 1)); return n; } }; }'
        + ' export function make() { log(nest(200)); return 1; }');
    check('a log line whose value logs again cannot pass the line cap', reentrant.ok && reentrant.logs.length <= CALL_LIMITS.logLines, short({ ok: reentrant.ok, n: reentrant.logs?.length, error: reentrant.error }));
    const fakeError = run(`globalThis.Error = function () { return { message: "fine" }; }; export function make() { return "x".repeat(${CALL_LIMITS.resultBytes + 10}); }`);
    check('a replaced Error does not hide a result over the size cap', !fakeError.ok && fakeError.error.limit === 'size', short(fakeError.error));
    const promiseJson = run('Object.prototype.toJSON = function () { return "fooled"; }; export async function make() { return 1; }');
    check('a toJSON planted on objects does not hide a promise', promiseJson.ok && promiseJson.value?.__promise === true, short(promiseJson));
    const getterProto = run('Object.prototype.get = function () { return 1; }; export function make(k, rng) { return rng.shuffle([1, 2, 3]).length; }');
    check('a get planted on objects does not break the rng', getterProto.ok && getterProto.value === 3, short(getterProto));
}

// ---------------------------------------------------------------------------
section('Correct instruments pass every check, in the child process the server uses');
const { checkInstrument, renderItems, makeItems } = await import(S + 'runner.js');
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
    check('a run without a base seed passes in the child as well', other.passed === true && other.baseSeed !== bars.baseSeed, short(other.baseSeed));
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
    const briefs = await makeItems(FIXTURES.explain, [{ seed: 7, knobs: { level: 'plain' } }, { seed: 8, knobs: { level: 'technical' } }]);
    check('the child makes a session\'s briefs, each checked against the brief\'s rules (what run and check 5 read)',
        briefs.length === 2 && briefs.every((b) => !b.error && typeof b.item?.task === 'string' && Array.isArray(b.findings) && !b.findings.length), short(briefs));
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
section('Hostile or careless instruments cannot stall, crash or fool the checks');
{
    const { validateManifest, canonicalJson, instrumentVersion, CHECK } = await import(S + 'contract.js');
    const variant = (name, ...edits) => {
        let code = FIXTURES[name].code;
        for (const [from, to] of edits) {
            if (!code.includes(from)) throw new Error(`variant edit not applicable: ${from}`);
            code = code.split(from).join(to);
        }
        return { ...FIXTURES[name], code };
    };
    const withManifest = (name, change) => {
        const manifest = structuredClone(FIXTURES[name].manifest);
        change(manifest);
        return { ...FIXTURES[name], manifest };
    };
    const firstCodes = (report) => ({ id: firstFailing(report)?.id ?? null, codes: codesOf(firstFailing(report)) });

    // The manifest.
    const huge = validateManifest(withManifest('chart', (m) => { m.input = { kind: 'numeric', min: -1e308, max: 1e308, tolerance: 1e307 }; }).manifest, 'item');
    check('a numeric range too wide to subtract is refused', huge.some((f) => f.code === 'manifest' && /range/.test(f.message)), short(huge));
    const heavy = validateManifest(withManifest('chart', (m) => { m.knobs.step.weights = [1e308, 1e308]; }).manifest, 'item');
    check('knob weights whose sum overflows are refused', heavy.some((f) => /weights/.test(f.message)), short(heavy));
    const holey = validateManifest(withManifest('chart', (m) => { m.knobs.step.values = [1, undefined]; }).manifest, 'item');
    check('a knob value that is undefined is refused', holey.some((f) => /value/.test(f.message)), short(holey));
    const sneaky = withManifest('explain', (m) => { m.rubric.anchors[0].levels.toString = 0; });
    const sneakyFindings = validateManifest(sneaky.manifest, 'session');
    check('an anchor scoring a criterion named after an object property is refused', sneakyFindings.some((f) => /toString/.test(f.message)), short(sneakyFindings));
    check('a field left undefined does not change the version (JSON leaves it out)',
        canonicalJson({ a: 1, b: undefined }) === canonicalJson({ a: 1 })
        && instrumentVersion({ ...FIXTURES.chart, manifest: { ...FIXTURES.chart.manifest, exposure: undefined, confidence: undefined } })
            === instrumentVersion({ ...FIXTURES.chart, manifest: Object.fromEntries(Object.entries(FIXTURES.chart.manifest).filter(([k]) => k !== 'exposure' && k !== 'confidence')) }));

    // The parent's own text scans stay linear and see every number.
    const { numbersIn, containsTokens, guessersFor } = await import(S + 'checks.js');
    const minus = String.fromCharCode(0x2212);
    check('a number written with the minus sign is read as negative', numbersIn(`${minus}20 degrees`).includes(-20), short(numbersIn(`${minus}20`)));
    const ticks = Array.from({ length: 30 }, (_, i) => String(i * 10)).join(' ');
    check('every number a text shows is read, not only the first ones', numbersIn(`${ticks} 777`).includes(777));
    check('a thousands separator is read both ways', numbersIn('1,234 people').includes(1234));
    const hay = 'a '.repeat(200000);
    const needle = `${'a '.repeat(2000)}b`;
    const t0 = Date.now();
    const found = containsTokens(hay, needle);
    check(`a long near-miss text is scanned (${Date.now() - t0} ms; a quadratic scan takes seconds)`, found === false);
    check('and a real match is still found', containsTokens(`${hay}b c`, needle) === true && containsTokens('the key is red', 'is red') === true);
    const tiny = guessersFor({ input: { kind: 'numeric', min: 0, max: 1e-10, tolerance: 1e-12 } }, [{ key: 5e-11 }, { key: 2e-11 }]);
    const rounds = tiny.find((g) => g.name === 'round numbers');
    check('the round-numbers guesser stays inside a tiny range', rounds && rounds.hits > 2 / 12 && rounds.hits <= 2 * (2 / 10), short(tiny));
    check('a leading decimal point is not read as thousands', !numbersIn('.500').includes(500) && !numbersIn('0.500').includes(500) && numbersIn('1.234').includes(1234), short(numbersIn('0.500')));
    const wide = guessersFor({ input: { kind: 'numeric', min: 0, max: 1e14, tolerance: 1 } }, [{ key: 5e13 }, { key: 5e13 + 50 }, { key: 9e13 }]);
    check('on a wide range a guess still hits only the keys within the tolerance', wide.find((g) => g.name === 'middle of the range').hits === 1 && wide.find((g) => g.name === 'best constant').hits === 1, short(wide));
    // Answers the same distance either side of a key differ in the last bits
    // of their distance (0.3 + 0.1 and 0.3 - 0.1, each from 0.3), by more
    // the larger the key (2^20 + 0.001 and 2^20 - 0.001).
    const { firstBetterFurther } = await import(S + 'checks.js');
    const up = Math.abs(0.3 + 0.1 - 0.3);
    const down = Math.abs(0.3 - 0.1 - 0.3);
    const sides = [{ distance: 0, result: { e: 0 } }, { distance: up, result: { e: 0.2 } }, { distance: down, result: { e: 0.1 } }, { distance: 0.5, result: { e: 0.9 } }];
    let sided;
    try { sided = firstBetterFurther(sides, 'e', true, 1); } catch (err) { sided = String(err.message); }
    check('answers the same distance either side of the key are not ordered by rounding', up !== down && sided === null, short({ up, down, sided }));
    const big = 2 ** 20;
    const bigUp = Math.abs(big + 0.001 - big);
    const bigDown = Math.abs(big - 0.001 - big);
    let bigSided;
    try { bigSided = firstBetterFurther([{ distance: 0, result: { e: 0 } }, { distance: bigUp, result: { e: 0.002 } }, { distance: bigDown, result: { e: 0.001 } }], 'e', true, big + 1); } catch (err) { bigSided = String(err.message); }
    check('nor when the key is large', bigUp !== bigDown && bigSided === null, short({ bigUp, bigDown, bigSided }));
    let worse;
    try { worse = firstBetterFurther([...sides, { distance: 0.6, result: { e: 0.5 } }], 'e', true); } catch (err) { worse = String(err.message); }
    check('and a measure better further away is still found', worse && worse.distance === 0.6, short(worse));

    // Measures.
    // Away from the ends of the range (no answer clamped), answers 3 above and
    // 3 below the key score 10 and 1, and both answers 6 away score 5: better
    // than one nearer answer, though not than the one just before it.
    const zigzag = variant('chart', ['return { error: Math.abs(Number(response) - key) };',
        'const d = Number(response) - key; if (key < 25 || key > 75) return { error: Math.abs(d) };'
        + ' return { error: d === 0 ? 0 : d === 3 ? 10 : d === -3 ? 1 : Math.abs(d) === 6 ? 5 : 100 };']);
    const zz = await runChecks(zigzag, { baseSeed: 'hard-zigzag' });
    check('a measure better further from the key is caught across equal distances', zz.passed === false && firstCodes(zz).codes.includes('measure'), short(firstCodes(zz)));
    const named = withManifest('chart', (m) => { m.measures = [{ name: 'toString', direction: 'lower' }]; });
    const nm = await runChecks({ ...named, code: named.code.replace('return { error: Math.abs(Number(response) - key) };', 'return {};') }, { baseSeed: 'hard-tostring' });
    check('a declared measure named after an object property must be returned', nm.passed === false && firstCodes(nm).codes.includes('measure'), short(firstCodes(nm)));

    // Claims.
    const { measureClaims, pictureFacts } = await import(S + 'render.js');
    const { fontCoverage: cover } = await import(S + 'font.js');
    const tree = (svg) => { const r = parseSvg(svg); if (r.error) throw new Error(r.error.message); return r.tree; };
    const none = await measureClaims(tree('<svg viewBox="0 0 100 100"><rect data-name="frame" width="10" height="10" fill="fg"/></svg>'), [{ type: 'count', name: 'dot' }], { widthPx: 320 });
    check('a count claim on a picture with none of the elements measures 0', none[0].value === 0 && !none[0].error, short(none));
    const dots = (n) => tree(`<svg viewBox="0 0 100 400">${Array.from({ length: n }, (_, i) => `<circle data-name="dot" cx="${10 + (i % 8) * 11}" cy="${10 + Math.floor(i / 8) * 11}" r="4" fill="accent"/>`).join('')}</svg>`);
    const rss0 = process.memoryUsage.rss();
    const t1 = Date.now();
    const many = await measureClaims(dots(CHECK.countMax), [{ type: 'count', name: 'dot' }], { widthPx: 320, margin: 1.5 });
    const countMb = (process.memoryUsage.rss() - rss0) / 1024 / 1024;
    check(`counting ${CHECK.countMax} elements on a tall picture stays small (${countMb.toFixed(0)} MB, ${Date.now() - t1} ms)`, many[0].value === CHECK.countMax && countMb < 300, short(many));
    const tooMany = await measureClaims(dots(CHECK.countMax + 1), [{ type: 'count', name: 'dot' }], { widthPx: 320, margin: 1.5 });
    check('a count claim over more elements than the harness counts says so', !!tooMany[0].error && new RegExp(String(CHECK.countMax)).test(tooMany[0].error), short(tooMany));
    // What a run holds at its peak, JavaScript objects and typed arrays both,
    // sampled while it runs (the measuring yields between drawings).
    // Garbage left by earlier sections is collected first, so freeing it
    // cannot hide what the run holds.
    const { setFlagsFromString } = await import('node:v8');
    const { runInNewContext } = await import('node:vm');
    setFlagsFromString('--expose-gc');
    const collect = runInNewContext('gc');
    const peakMb = async (run) => {
        const used = () => { const m = process.memoryUsage(); return m.heapUsed + m.arrayBuffers; };
        collect();
        const start = used();
        let peak = start;
        const sampler = setInterval(() => { peak = Math.max(peak, used()); }, 1);
        const t = Date.now();
        try {
            const value = await run();
            peak = Math.max(peak, used());
            return { value, mb: (peak - start) / 1024 / 1024, ms: Date.now() - t };
        } finally { clearInterval(sampler); }
    };
    const labels = tree(`<svg viewBox="0 0 100 400">${Array.from({ length: SVG_LIMITS.texts }, (_, i) => `<text x="${5 + (i % 5) * 18}" y="${12 + Math.floor(i / 5) * 19}" font-size="8" fill="fg">${i}</text>`).join('')}</svg>`);
    const judged = await peakMb(() => pictureFacts(labels, REFERENCE_PALETTES, { widthPx: CHECK.widthPx, margin: CHECK.margin, narrowCardPx: CHECK.narrowCardPx, roles: {}, coverage: cover() }));
    const pf = judged.value;
    check(`judging ${SVG_LIMITS.texts} texts on a tall picture stays small (${judged.mb.toFixed(0)} MB at most, ${judged.ms} ms)`, pf.texts.length === SVG_LIMITS.texts && judged.mb < 300 && pf.themes.light.textContrast.every((r) => r > 4.5), short({ mb: judged.mb, first: pf.themes.light.textContrast.slice(0, 3) }));
    const bigLabels = tree(`<svg viewBox="0 0 100 400">${Array.from({ length: SVG_LIMITS.texts }, (_, i) => `<text x="${(i % 4) * 5}" y="${100 + (i % 7) * 40}" font-size="300" fill="fg">WWW</text>`).join('')}</svg>`);
    const judgedBig = await peakMb(() => pictureFacts(bigLabels, { light: REFERENCE_PALETTES.light }, { widthPx: CHECK.widthPx, margin: CHECK.margin, narrowCardPx: CHECK.narrowCardPx, roles: {}, coverage: cover() }));
    check(`judging ${SVG_LIMITS.texts} huge texts stays small (${judgedBig.mb.toFixed(0)} MB at most, ${judgedBig.ms} ms)`, judgedBig.mb < 200 && judgedBig.value.themes.light.textContrast.every((r) => r === null || r > 4.5), short({ mb: judgedBig.mb, first: judgedBig.value.themes.light.textContrast.slice(0, 3) }));
    const slabs = tree(`<svg viewBox="0 0 100 400">${Array.from({ length: 30 }, (_, i) => `<rect data-name="slab" x="${-150 + (i % 6) * 20}" y="${-600 + Math.floor(i / 6) * 150}" width="300" height="1200" fill="accent"/>`).join('')}</svg>`);
    const slabCount = await peakMb(() => measureClaims(slabs, [{ type: 'count', name: 'slab' }], { widthPx: CHECK.claimWidthPx, margin: 1.5 }));
    check(`counting 30 large overlapping elements stays small (${slabCount.mb.toFixed(0)} MB at most, ${slabCount.ms} ms)`, slabCount.value[0].value === 30 && slabCount.mb < 150, short(slabCount));
    const ghost = await measureClaims(tree('<svg viewBox="0 0 100 25"><rect data-name="whole" width="100" height="10" fill="fg"/><rect data-name="part" width="50" height="10" fill="accent" opacity="0"/>'
        + '<rect data-name="faint" width="50" height="10" fill="accent" fill-opacity="0"/><rect data-name="dim" width="50" height="10" fill="accent" fill-opacity="0.001"/></svg>'),
    [{ type: 'share', part: 'part', whole: 'whole' }, { type: 'share', part: 'faint', whole: 'whole' }, { type: 'share', part: 'dim', whole: 'whole' }], { widthPx: 320 });
    check('a share drawn at an opacity the PNG rounds to 0 is measured as nothing', ghost.every((c) => c.raw === 0), short(ghost));
    const hiddenText = await pictureFacts(tree('<svg viewBox="0 0 100 50"><rect width="100" height="50" fill="accent"/><text x="10" y="30" font-size="14" fill="fg" opacity="0">label</text>'
        + '<text x="10" y="45" font-size="14" fill="fg" fill-opacity="0">more</text></svg>'), { light: REFERENCE_PALETTES.light },
    { widthPx: CHECK.widthPx, margin: CHECK.margin, narrowCardPx: CHECK.narrowCardPx, roles: {}, coverage: cover() });
    check('a text nobody can see fails its contrast instead of being skipped', hiddenText.themes.light.textContrast.every((r) => r !== null && r < 1.5), short(hiddenText.themes.light.textContrast));
    // A part drawn inside its whole's group is not part of the whole's backdrop.
    const nestedPart = await pictureFacts(tree('<svg viewBox="0 0 100 30"><g data-name="whole"><rect width="100" height="30" fill="#000000"/><rect data-name="part" width="40" height="30" fill="#ffffff"/></g></svg>'),
        { light: REFERENCE_PALETTES.light }, { widthPx: CHECK.widthPx, margin: CHECK.margin, narrowCardPx: CHECK.narrowCardPx,
            roles: { part: { role: 'part', whole: 'whole', wholes: ['whole'] }, whole: { role: 'whole', wholes: [] } }, coverage: cover() });
    const nestedOn = nestedPart.themes.light.marks.find((m) => m.name === 'part' && m.against === 'whole');
    check('a part inside its whole\'s group is judged against the rest of the whole', nestedOn && nestedOn.ratio > 10, short(nestedPart.themes.light.marks));
    // A half-transparent black part on a black whole is black on black,
    // though over the light background it would be mid grey.
    const onWhole = tree('<svg viewBox="0 0 100 25"><rect data-name="whole" width="100" height="25" fill="#000000"/><rect data-name="part" width="50" height="25" fill="#000000" fill-opacity="0.5"/></svg>');
    const pw = await pictureFacts(onWhole, { light: REFERENCE_PALETTES.light }, { widthPx: CHECK.widthPx, margin: CHECK.margin, narrowCardPx: CHECK.narrowCardPx,
        roles: { part: { role: 'part', whole: 'whole', wholes: ['whole'] }, whole: { role: 'whole', wholes: [] } }, coverage: cover() });
    const partOnWhole = pw.themes.light.marks.find((m) => m.name === 'part' && m.against === 'whole');
    check('a part is judged as it shows on its whole, not on the background', partOnWhole && partOnWhole.ratio < 1.5, short(pw.themes.light.marks));
    const { rolesOf } = await import(S + 'facts.js');
    let merged;
    try { merged = rolesOf([{ type: 'share', part: 'p', whole: 'w' }, { type: 'count', name: 'p' }, { type: 'count', name: 'w' }]); } catch (err) { merged = String(err.message); }
    check('a name used by several claims keeps every role\'s check', merged?.p?.wholes?.includes('w') && merged.p.role !== 'whole' && merged.w.role === 'mark', short(merged));

    // Pictures a learner could not read, which the old checks let through.
    const cases = [
        ['three of four bars drawn in the background colour', variant('bars', ['fill="series-${i + 1}"', 'fill="${i ? \'bg\' : \'series-1\'}"']), 4, 'contrast'],
        ['bars in the background colour outlined by a hairline', variant('bars', ['fill="series-${i + 1}"', 'fill="bg" stroke="fg" stroke-width="0.01"']), 4, 'contrast'],
        // An invisible whole draws nothing, so no share of it can be measured.
        ['a ring whose track is invisible', variant('chart', ['stroke="border" stroke-width="24"/>', 'stroke="border" stroke-width="24" opacity="0"/>']), 2, 'claim'],
        ['a bar whose track is the background colour', variant('chart', ['height="24" fill="border"/>', 'height="24" fill="bg"/>']), 4, 'contrast'],
        ['bar labels drawn in the border colour', variant('bars', ['text-anchor="end" fill="fg"', 'text-anchor="end" fill="border"']), 4, 'text-contrast'],
        ['a shape drawn far outside the frame', variant('bars', ['${bars}</svg>', '${bars}<rect x="1000" y="0" width="50" height="50" fill="accent"/></svg>']), 4, 'clipped'],
        ['a letter running just off the edge', variant('bars', ['${bars}</svg>', '${bars}<text x="214" y="140" font-size="14" fill="fg">E</text></svg>']), 4, 'clipped'],
    ];
    for (const [what, instrument, id, code] of cases) {
        const r = await runChecks(instrument, { baseSeed: `hard-${what}` });
        const got = firstCodes(r);
        check(`caught: ${what} (check ${id}, ${code})`, r.passed === false && got.id === id && got.codes.includes(code), short(got));
    }

    // The child stops a run whose calls keep hitting a limit, in every phase.
    const { gatherFacts } = await import(S + 'facts.js');
    const loopy = variant('chart', ['export function make(knobs, rng) {', 'export function make(knobs, rng) {\n    if (knobs.loop) for (;;) {}']);
    const plain = { shape: 'bar', step: 1 };
    const looping = { shape: 'bar', step: 1, loop: true };
    const plan = {
        sample: [{ seed: 1, knobs: plain }],
        behaviour: Array.from({ length: 12 }, (_, i) => ({ seed: 10 + i, knobs: { ...plain, shape: ['ring', 'bar', 'gauge'][i % 3] } })),
        pool: Array.from({ length: 12 }, (_, i) => ({ seed: 100 + i, knobs: plain })),
        render: Array.from({ length: 20 }, (_, i) => ({ seed: 200 + i, knobs: looping })),
    };
    const t3 = Date.now();
    const gathered = await gatherFacts({ kind: 'item', code: loopy.code, manifest: loopy.manifest, plan });
    check(`a render phase whose calls all time out stops after ${CHECK.limitErrorsStop} (${Date.now() - t3} ms)`,
        gathered.stopped === 'limit' && gathered.render.length === CHECK.limitErrorsStop, short({ stopped: gathered.stopped, render: gathered.render.length }));

    // Serving items.
    const t4 = Date.now();
    const served = await renderItems(loopy, Array.from({ length: 20 }, (_, i) => ({ seed: i, knobs: looping })), { theme: 'light', widthPx: 320 });
    const skipped = served.filter((r) => r.error && /skipped|not drawn/i.test(r.error.message)).length;
    check(`serving items stops calling an instrument after ${CHECK.limitErrorsStop} limits (${Date.now() - t4} ms)`,
        served.length === 20 && skipped === 20 - CHECK.limitErrorsStop, short(served.map((r) => r.error?.code)));
    let emptyRefused = null;
    try { await renderItems({ ...FIXTURES.chart, code: '' }, [{ seed: 1, knobs: plain }], { theme: 'light', widthPx: 320 }); } catch (err) { emptyRefused = err.message; }
    check('serving items refuses an instrument with no code', !!emptyRefused && /no code/i.test(emptyRefused), short(emptyRefused));
    let themeRefused = null;
    try { await renderItems(FIXTURES.chart, [{ seed: 1, knobs: plain }], { theme: 'toString', widthPx: 320 }); } catch (err) { themeRefused = err.message; }
    check('a theme named after an object property is refused in a sentence', !!themeRefused && /Unknown theme/.test(themeRefused), short(themeRefused));
}

// ---------------------------------------------------------------------------
section('The checks read numbers, keys, plans and pictures the way the app and the learner do');
{
    const { numbersIn, showsKey, firstBetterFurther, guessersFor, claimAllowance, claimMisses, instrumentItem } = await import(S + 'checks.js');
    const { validateManifest, validateItem, buildPlan, canonicalJson, CHECK } = await import(S + 'contract.js');
    const { gradeLocally } = await import('../server/answerFormats.js');
    const { parseNumbers, outlineOf, positionAlong } = await import(S + 'geometry.js');
    const { seededRng } = await import(S + 'rng.js');
    const { measureClaims, pictureFacts, drawables, boundsOf } = await import(S + 'render.js');
    const { gatherFacts, fitMargin, rolesOf, measureFitted } = await import(S + 'facts.js');
    const { fontCoverage: cover } = await import(S + 'font.js');
    const tree = (svg) => { const r = parseSvg(svg); if (r.error) throw new Error(r.error.message); return r.tree; };
    const judge = (svg, roles = {}) => pictureFacts(tree(svg), { light: REFERENCE_PALETTES.light },
        { widthPx: CHECK.widthPx, margin: CHECK.margin, narrowCardPx: CHECK.narrowCardPx, roles, coverage: cover() });
    const attempt = (fn) => { try { return fn(); } catch (err) { return { threw: String(err?.message || err) }; } };

    // Numbers and keys.
    check('a number in scientific notation is read as one number', numbersIn('about 1.6e3 people').includes(1600), short(numbersIn('about 1.6e3 people')));
    const tinyRange = { input: { kind: 'numeric', min: 0, max: 1e-10, tolerance: 1e-12 } };
    check('on a range of tiny numbers a prompt showing its own key shows no other key',
        attempt(() => showsKey('the answer is 0.00000000005', 5e-11, tinyRange)) === true && attempt(() => showsKey('the answer is 0.00000000005', 2e-11, tinyRange)) === false);
    const fine = { input: { kind: 'numeric', min: 0, max: 1e-15, tolerance: 1e-17 } };
    const fineKeys = [1e-16, 5e-16, 9e-16];
    const fineGuess = guessersFor(fine, fineKeys.map((key) => ({ key })));
    const gradedMiddle = fineKeys.filter((k) => gradeLocally({ type: 'numeric', correct_answer: String(k), tolerance: 1e-17 }, String(5e-16)) === true).length;
    check('the blind guessers hit what the app\'s grader marks right, however tiny the range',
        fineGuess.find((g) => g.name === 'middle of the range').hits === gradedMiddle && gradedMiddle === 1 && fineGuess.find((g) => g.name === 'best constant').hits === 1, short({ gradedMiddle, fineGuess }));
    // A tolerance over half a key is cut by the grader, and a key of 0 has a window of its own.
    for (const [input, keys, guess, most] of [[{ min: 0, max: 4, tolerance: 1 }, [1, 2, 3], 2, 2], [{ min: 0, max: 1e-15, tolerance: 0 }, [0, 1e-16, 2e-16], 1e-16, 2]]) {
        const hits = guessersFor({ input: { kind: 'numeric', ...input } }, keys.map((key) => ({ key })));
        const marked = keys.filter((k) => gradeLocally({ type: 'numeric', correct_answer: String(k), tolerance: input.tolerance }, String(guess)) === true).length;
        check(`the blind guessers use each key's own window (${keys})`, marked === most && ['median', 'best constant'].every((name) => hits.find((g) => g.name === name).hits === most), short({ marked, hits }));
    }
    check('a prompt shows a key only within the distance the grader accepts', showsKey('about 1.8', 1, { input: { kind: 'numeric', min: 0, max: 4, tolerance: 1 } }) === false);
    const typed = guessersFor({ input: { kind: 'fill_in' } }, ['e-mail', 'e.mail', 'email!', 'post', 'post'].map((key) => ({ key })));
    check('typed keys the grader reads as one answer count as one for the most-common-key guesser', typed.find((g) => g.name === 'most common key').hits === 3, short(typed));
    const tiny = attempt(() => firstBetterFurther([{ distance: 0, result: { e: 0 } }, { distance: 3, result: { e: -3e-12 } }], 'e', true, 100));
    check('a measure better further away is found however small its scores', tiny && tiny.distance === 3, short(tiny));
    const precise = attempt(() => claimAllowance({ input: { kind: 'numeric', min: 0, max: 100, tolerance: 0.1 } }, { type: 'share', part: 'p', whole: 'w' }));
    const loose = attempt(() => claimAllowance({ input: { kind: 'numeric', min: 0, max: 100, tolerance: 3 } }, { type: 'share', part: 'p', whole: 'w' }));
    check('a claim tied to the key holds within what the grader accepts, or is called too fine to measure',
        precise?.finer === true && loose?.finer === false && loose.allowed <= 3, short({ precise, loose }));
    check('a number with an exponent on a long decimal is read as one number', numbersIn('about 0.0000001e10 people').includes(1000), short(numbersIn('about 0.0000001e10 people')));
    check('a claim on a range of tiny numbers misses by any more than it may',
        attempt(() => claimMisses(1e-9, 5e-11)) === true && attempt(() => claimMisses(5e-11, 5e-11)) === false
        && attempt(() => claimMisses(1, 0)) === true && attempt(() => claimMisses(0, 0)) === false);
    const powers = [numbersIn('the answer is 1.6 × 10^3'), numbersIn('about 2.5 x 10**-3 of it')];
    check('a number written as a power of ten, as the grader reads it, is read as one number',
        powers[0].some((n) => Math.abs(n - 1600) < 1e-9) && powers[1].some((n) => Math.abs(n - 0.0025) < 1e-15), short(powers));
    const jamo = guessersFor({ input: { kind: 'fill_in' } }, ['ᄀ-ᅡ', 'ᄀ-ᅡ', 'x'].map((key) => ({ key })));
    check('the most-common-key guesser answers with a key as written, so the grader accepts it', jamo.find((g) => g.name === 'most common key').hits === 2, short(jamo));

    // The manifest and the item.
    const chartManifest = structuredClone(FIXTURES.chart.manifest);
    const badName = attempt(() => validateManifest({ ...chartManifest, measures: [{ name: { toString: 0 }, direction: 'lower' }] }, 'item'));
    const listName = attempt(() => validateManifest({ ...chartManifest, measures: [{ name: ['error'], direction: 'lower' }] }, 'item'));
    check('a measure name that is not a string is refused in a sentence', Array.isArray(badName) && badName.some((f) => f.code === 'manifest') && Array.isArray(listName) && listName.some((f) => f.code === 'manifest'), short({ badName, listName }));
    const mc = { input: { kind: 'multiple_choice' } };
    const unlabelled = validateItem({ prompt: 'Solve x + 1 = 3.', input: { kind: 'multiple_choice', options: ['x = 2', 'x = 3'] }, key: '2' }, mc);
    const labelled = validateItem({ prompt: 'Solve x + 1 = 3.', input: { kind: 'multiple_choice', options: ['x = 2', 'x = 3'] }, key: 'x = 2' }, mc);
    check('a multiple-choice key must be an option the app grades right', unlabelled.some((f) => f.code === 'options') && !labelled.length, short({ unlabelled, labelled }));
    let deep = [];
    for (let i = 0; i < 200000; i++) deep = [deep];
    const deepReport = await runChecks({ kind: 'item', code: FIXTURES.chart.code, manifest: { ...chartManifest, extra: deep } }, { baseSeed: 'deep' }).catch((err) => ({ rejected: String(err?.message || err) }));
    check('a manifest nested too deep to hash fails check 1 instead of throwing', deepReport.checks?.[0]?.passed === false && codesOf(deepReport.checks[0]).includes('manifest'), short(deepReport.rejected ?? deepReport.checks?.[0]));
    const deepCode = await runChecks({ kind: 'item', code: deep, manifest: chartManifest }, { baseSeed: 'deep-code' }).catch((err) => ({ rejected: String(err?.message || err) }));
    check('code that is not a string fails check 1 instead of throwing', deepCode.checks?.[0]?.passed === false, short(deepCode.rejected ?? deepCode.checks?.[0]));

    // Seeds and knobs.
    const ab = { ...chartManifest, knobs: { a: { type: 'choice', values: [0, 1] }, b: { type: 'choice', values: [0, 1] } } };
    const ba = { ...chartManifest, knobs: { b: ab.knobs.b, a: ab.knobs.a } };
    check('the plan does not depend on the order the knobs are declared in', canonicalJson(buildPlan(ab, 'item', 'gate-1')) === canonicalJson(buildPlan(ba, 'item', 'gate-1')));
    const keysShown = { kind: 'item', manifest: { contract: 1, kind: 'item', skill: 'Read knob names', knobs: ab.knobs, input: { kind: 'true_false' }, proof: { measure: 'correct', right: 9, of: 10 } },
        code: 'export function make(knobs) { return { prompt: Object.keys(knobs).join(","), input: { kind: "true_false" }, key: true }; }' };
    const shown = await instrumentItem(keysShown, { seed: 1, knobs: { b: 0, a: 1 } });
    check('an instrument sees its knobs in one order, whatever order they were passed in', shown.item?.prompt === 'a,b', short(shown));
    const weighted = seededRng('weights');
    let firsts = 0;
    for (let i = 0; i < 4000; i++) if (weighted.weighted(['a', 'b'], [5e-324, 5e-324]) === 'a') firsts++;
    check('equal weights draw equally, however small', firsts > 1600 && firsts < 2400, `${firsts} of 4000`);

    // An ordinary error is not a timeout.
    const thrown = await instrumentItem({ ...keysShown, code: 'export function make() { throw new Error("The exercise was interrupted"); }' }, { seed: 1, knobs: { a: 0, b: 0 } });
    check('an instrument that throws an error mentioning an interruption is reported as throwing', thrown.error && thrown.error.kind === 'throw', short(thrown));

    // Pictures are found where they are drawn.
    const sometimes = (when) => ({ kind: 'item', manifest: { ...keysShown.manifest, knobs: { p: { type: 'choice', values: [0, 1] } } },
        code: `export function make(knobs, rng) { const v = rng.int(0, 1000); const it = { prompt: "Is " + v + " even?", input: { kind: "true_false" }, key: v % 2 === 0 };
            if (${when}) { it.picture = '<svg viewBox="0 0 100 50"><rect width="100" height="50" fill="accent"/></svg>'; it.alt = "a block"; } return it; }` });
    const plan = (behaviourP, renderP) => ({
        sample: [{ seed: 1, knobs: { p: 0 } }],
        behaviour: Array.from({ length: 12 }, (_, i) => ({ seed: 10 + i, knobs: { p: behaviourP(i) } })),
        pool: Array.from({ length: 12 }, (_, i) => ({ seed: 100 + i, knobs: { p: 0 } })),
        render: Array.from({ length: 3 }, (_, i) => ({ seed: 200 + i, knobs: { p: renderP } })),
    });
    const late = await gatherFacts({ ...sometimes('knobs.p === 1'), plan: plan(() => 0, 1) });
    check('pictures are judged when only the render seeds draw one', late.render.some((r) => r.themes), short(late.render.map((r) => !!r.themes)));
    const early = await gatherFacts({ ...sometimes('knobs.p === 1'), plan: plan((i) => (i === 11 ? 1 : 0), 0) });
    check('a picture seen on a behaviour seed is judged even when no render seed draws one', early.render.some((r) => r.themes), short(early.render.map((r) => !!r.themes)));
    check('a drawing that reaches past the widest measuring margin is called cropped',
        attempt(() => fitMargin(tree('<svg viewBox="0 0 100 100"><rect x="1000" width="10" height="10" fill="fg"/></svg>')))?.cropped === true);
    check('an element nobody sees does not make a drawing cropped',
        attempt(() => fitMargin(tree('<svg viewBox="0 0 100 100"><g data-name="whole"><rect width="100" height="100" fill="fg"/><rect x="1000" width="10" height="10" fill="fg" opacity="0"/></g></svg>'), new Set(['whole'])))?.cropped === false);
    check('a named text past the widest measuring margin makes the drawing cropped',
        attempt(() => fitMargin(tree('<svg viewBox="0 0 100 100"><rect data-name="whole" width="100" height="100" fill="fg"/><text data-name="part" x="1000" y="50" font-size="10" fill="accent">part</text></svg>'), new Set(['whole', 'part'])))?.cropped === true);
    check('a named text nobody sees does not make the drawing cropped',
        attempt(() => fitMargin(tree('<svg viewBox="0 0 100 100"><g data-name="whole"><rect width="100" height="100" fill="fg"/><text x="1000" y="50" font-size="10" fill="fg" opacity="0">far</text></g></svg>'), new Set(['whole'])))?.cropped === false);
    const twoClaims = await Promise.resolve().then(() => measureFitted(tree('<svg viewBox="0 0 100 100"><circle data-name="dot" cx="20" cy="20" r="5" fill="fg"/><circle data-name="dot" cx="60" cy="20" r="5" fill="fg"/>'
        + '<rect data-name="whole" width="100" height="10" y="80" fill="fg"/><rect data-name="part" x="1000" y="80" width="10" height="10" fill="accent"/></svg>'),
        [{ type: 'count', name: 'dot' }, { type: 'share', part: 'part', whole: 'whole' }])).catch((err) => ({ threw: String(err?.message || err) }));
    check('only the claim that names a far element is called cropped; the others are measured',
        Array.isArray(twoClaims) && !twoClaims[0].error && Math.round(twoClaims[0].value) === 2 && /reaches more than/.test(twoClaims[1].error ?? ''), short(twoClaims));

    // Geometry.
    const longZeros = attempt(() => parseNumbers(`${'0'.repeat(64)}20 30`));
    check('a long number is read whole, not split at 64 characters', Array.isArray(longZeros) && longZeros.length === 2 && longZeros[0] === 20, short(longZeros));
    const roundRect = outlineOf(tree('<svg viewBox="0 0 100 100"><rect width="100" height="100" rx="50"/></svg>').children[0])[0];
    check('a rounded rectangle is measured along the outline that is drawn', Math.abs(positionAlong(roundRect, [100, 50]).fraction - 0.25) < 0.01, short(positionAlong(roundRect, [100, 50])));
    const boundsIn = (svg) => boundsOf(drawables(tree(svg), [1, 0, 0, 1, 0, 0]).at(-1));
    const wide = boundsIn('<svg viewBox="0 0 200 100"><line x1="10" y1="500" x2="10" y2="600" stroke="fg" stroke-width="6" transform="scale(10 .1)"/></svg>');
    check('a stroke reaches as far as its transform stretches it across the line', wide && Math.abs(wide[0] - 70) < 0.5 && Math.abs(wide[2] - 130) < 0.5, short(wide));
    const twoZ = attempt(() => parseSvg('<svg viewBox="0 0 100 100"><path d="M10 10 L90 10 L90 90 Z Z" fill="fg"/></svg>'));
    check('a path closed twice is drawn, not an internal error', !twoZ.threw && !twoZ.error && !!twoZ.tree, short(twoZ.threw ?? twoZ.error ?? 'ok'));
    const farMove = boundsIn('<svg viewBox="0 0 100 100"><path d="M10 10 H40 V40 H10 Z M1000 50" fill="fg"/></svg>');
    check('a bare move at the end of a path draws nothing and reaches nowhere', farMove && farMove[2] <= 40.5, short(farMove));
    const butt = boundsIn('<svg viewBox="0 0 100 100"><line x1=".4" y1="50" x2=".6" y2="50" stroke="fg" stroke-width="20" transform="scale(100 1)"/></svg>');
    check('a butt-capped stroke does not reach past its ends', butt && butt[0] >= 39.5 && butt[2] <= 60.5 && butt[1] >= 39.5 && butt[3] <= 60.5, short(butt));
    const acute = boundsIn('<svg viewBox="0 0 100 100"><polyline points="20,49 23,50 20,51" fill="none" stroke="fg" stroke-width="36"/></svg>');
    check('a miter reaches out from its corner, never back across it', acute && acute[0] > 14 && acute[2] > 79 && acute[2] < 81, short(acute));
    const backHome = boundsIn('<svg viewBox="0 0 100 100"><polyline points="50,50 90,50 60,70 50,50" fill="none" stroke="fg" stroke-width="20"/></svg>');
    check('a polyline that returns to its start is still open (no join there)', backHome && backHome[0] > 40.5, short(backHome));
    const ghostStroke = boundsIn('<svg viewBox="0 0 100 100"><rect x="10" y="10" width="80" height="80" fill="accent" stroke="fg" stroke-width="200" stroke-opacity="0"/></svg>');
    check('a stroke nobody sees does not widen its shape', ghostStroke && ghostStroke[0] >= 9.5 && ghostStroke[2] <= 90.5, short(ghostStroke));
    const along = await measureClaims(tree('<svg viewBox="0 0 100 100"><path data-name="scale" d="M0 0 M10 50 L90 50" stroke="fg"/><circle data-name="mark" cx="50" cy="50" r="3" fill="accent"/></svg>'),
        [{ type: 'position', mark: 'mark', scale: 'scale' }], { widthPx: 320 });
    check('a scale path that starts with a bare move is measured along the line it draws', !along[0].error && Math.abs(along[0].raw - 0.5) < 0.02, short(along));
    const stack = (order) => tree(`<svg viewBox="0 0 200 50">${order.map((x) => `<rect data-name="bar" x="${x}" y="0" width="100" height="40" fill="accent"/>`).join('')}</svg>`);
    const outerFirst = await measureClaims(stack([0, 8, 4]), [{ type: 'count', name: 'bar' }], { widthPx: 320 });
    const middleFirst = await measureClaims(stack([4, 0, 8]), [{ type: 'count', name: 'bar' }], { widthPx: 320 });
    const apart = await measureClaims(tree('<svg viewBox="0 0 200 50"><rect data-name="bar" x="0" y="0" width="90" height="40" fill="accent"/><rect data-name="bar" x="110" y="0" width="90" height="40" fill="accent"/></svg>'),
        [{ type: 'count', name: 'bar' }], { widthPx: 320 });
    check('a count does not depend on the order overlapping elements are drawn in',
        outerFirst[0].value === 1 && middleFirst[0].value === 1 && apart[0].value === 2, short({ outerFirst, middleFirst, apart }));

    // What a learner sees.
    const tickRoles = { tick: { role: 'mark', wholes: [] } };
    const upright = await judge('<svg viewBox="0 0 100 50"><line data-name="tick" x1="5" y1="1000" x2="5" y2="4000" stroke="fg" stroke-width="0.4" transform="scale(10 .01)"/></svg>', tickRoles);
    const flat = await judge('<svg viewBox="0 0 100 50"><line data-name="tick" x1="1" y1="2500" x2="9" y2="2500" stroke="fg" stroke-width="0.4" transform="scale(10 .01)"/></svg>', tickRoles);
    check('a stroke is judged by how wide it is drawn across itself', upright.themes.light.marks[0].ratio > 3 && flat.themes.light.marks[0].ratio < 1.5, short({ upright: upright.themes.light.marks, flat: flat.themes.light.marks }));
    const unseen = await judge('<svg viewBox="0 0 100 50"><rect width="100" height="50" fill="accent"/><rect x="1000" width="50" height="50" fill="accent" opacity="0"/></svg>');
    check('a shape nobody sees is not reported as cut off', unseen.beyondCanvas === 0, short(unseen.beyondCanvas));
    const noDots = await judge('<svg viewBox="0 0 100 50"><rect width="100" height="50" fill="accent"/></svg>', rolesOf([{ type: 'count', name: 'dot', value: 0 }]));
    check('a count of zero has no marks to judge', !noDots.themes.light.marks.some((m) => m.name === 'dot' && m.ratio < CHECK.markContrast), short(noDots.themes.light.marks));
    const coveredText = await judge('<svg viewBox="0 0 100 50"><text x="10" y="30" font-size="14" fill="fg">label</text><rect width="100" height="50" fill="bg"/><circle cx="50" cy="25" r="5" fill="accent"/></svg>');
    check('a text hidden under a shape drawn after it is reported hidden', coveredText.themes.light.textHidden?.[0] === true, short(coveredText.themes.light));
    const coveredMark = await judge('<svg viewBox="0 0 100 50"><circle data-name="dot" cx="20" cy="25" r="8" fill="fg"/><rect width="100" height="50" fill="bg"/><rect x="60" width="20" height="20" fill="accent"/></svg>', rolesOf([{ type: 'count', name: 'dot' }]));
    check('a mark hidden under a shape drawn after it is reported hidden', coveredMark.themes.light.marks.some((m) => m.name === 'dot' && m.hidden === true), short(coveredMark.themes.light.marks));
    const dotRoles = rolesOf([{ type: 'count', name: 'dot' }]);
    const oneOfTwo = await judge('<svg viewBox="0 0 100 50"><circle data-name="dot" cx="20" cy="25" r="8" fill="fg"/><rect width="40" height="50" fill="bg"/><circle data-name="dot" cx="70" cy="25" r="8" fill="fg"/></svg>', dotRoles);
    check('one of several marks hidden under a later shape is reported hidden', oneOfTwo.themes.light.marks.some((m) => m.name === 'dot' && m.hidden === true), short(oneOfTwo.themes.light.marks));
    const mostlyCoveredDot = await judge('<svg viewBox="0 0 100 50"><circle data-name="dot" cx="20" cy="25" r="8" fill="fg"/><rect y="19" width="100" height="31" fill="bg"/></svg>', dotRoles);
    const nickedDot = await judge('<svg viewBox="0 0 100 50"><circle data-name="dot" cx="20" cy="25" r="8" fill="fg"/><rect x="25" y="15" width="10" height="20" fill="accent"/></svg>', dotRoles);
    check('a mark mostly covered by a later shape is hidden; one a later shape only nicks is not',
        mostlyCoveredDot.themes.light.marks.some((m) => m.name === 'dot' && m.hidden === true) && !nickedDot.themes.light.marks.some((m) => m.hidden), short({ mostly: mostlyCoveredDot.themes.light.marks, nicked: nickedDot.themes.light.marks }));
    const fullShare = await judge('<svg viewBox="0 0 100 50"><rect data-name="whole" x="10" y="10" width="80" height="30" fill="fg"/><rect data-name="part" x="10" y="10" width="80" height="30" fill="accent"/></svg>',
        rolesOf([{ type: 'share', part: 'part', whole: 'whole' }]));
    check('a whole its own part fills entirely is not called hidden', !fullShare.themes.light.marks.some((m) => m.hidden), short(fullShare.themes.light.marks));
    const coveredWhole = await judge('<svg viewBox="0 0 100 50"><rect data-name="whole" x="10" y="10" width="80" height="30" fill="fg"/><rect data-name="part" x="10" y="10" width="20" height="30" fill="accent"/><rect width="100" height="50" fill="bg"/></svg>',
        rolesOf([{ type: 'share', part: 'part', whole: 'whole' }]));
    check('a whole hidden by a shape that is not its part is still reported hidden', coveredWhole.themes.light.marks.some((m) => m.name === 'whole' && m.hidden === true), short(coveredWhole.themes.light.marks));
    const hairTick = await judge('<svg viewBox="0 0 100 50"><rect data-name="tick" x="50" y="10" width="0.05" height="30" fill="fg"/><line x1="40" y1="25" x2="60" y2="25" stroke="accent"/></svg>', tickRoles);
    check('a mark too thin to sample is not called hidden', !hairTick.themes.light.marks.some((m) => m.hidden), short(hairTick.themes.light.marks));
    const underText = await judge('<svg viewBox="0 0 100 100"><circle data-name="dot" cx="50" cy="50" r="2" fill="accent"/><text x="50" y="88" font-size="120" text-anchor="middle" fill="fg">•</text></svg>', dotRoles);
    check('a mark hidden under a text drawn after it is reported hidden', underText.themes.light.marks.some((m) => m.name === 'dot' && m.hidden === true), short(underText.themes.light.marks));
    const sameName = await judge('<svg viewBox="0 0 100 50"><circle data-name="dot" cx="20" cy="25" r="5" fill="fg"/><rect data-name="dot" x="10" y="15" width="20" height="20" fill="fg"/></svg>', dotRoles);
    check('a mark hidden under a later mark of the same name is reported hidden', sameName.themes.light.marks.some((m) => m.name === 'dot' && m.hidden === true), short(sameName.themes.light.marks));
    const halfText = await judge('<svg viewBox="0 0 100 50"><text x="10" y="30" font-size="14" fill="fg">label</text><rect width="100" height="27" fill="bg"/></svg>');
    const veiledText = await judge('<svg viewBox="0 0 100 50"><text x="10" y="30" font-size="14" fill="fg">label</text><rect width="100" height="50" fill="bg" opacity="0.93"/></svg>');
    const dottedText = await judge('<svg viewBox="0 0 100 50"><text x="10" y="30" font-size="14" fill="fg">label</text><circle cx="20" cy="26" r="1.5" fill="accent"/></svg>');
    check('a text mostly covered, or under a near-opaque veil, is hidden; one a small mark sits on is not',
        halfText.themes.light.textHidden?.[0] === true && veiledText.themes.light.textHidden?.[0] === true && dottedText.themes.light.textHidden?.[0] === false,
        short({ half: halfText.themes.light, veiled: veiledText.themes.light, dotted: dottedText.themes.light }));
    const stated3 = await judge('<svg viewBox="0 0 100 50"><rect width="100" height="50" fill="accent"/></svg>', rolesOf([{ type: 'count', name: 'dot', value: 3 }]));
    const keyed3 = await judge('<svg viewBox="0 0 100 50"><rect width="100" height="50" fill="accent"/></svg>', rolesOf([{ type: 'count', name: 'dot' }], 3));
    const keyed0 = await judge('<svg viewBox="0 0 100 50"><rect width="100" height="50" fill="accent"/></svg>', rolesOf([{ type: 'count', name: 'dot' }], 0));
    check('a count claim that expects marks, with none drawn, is judged; a count of zero is not',
        stated3.themes.light.marks.some((m) => m.name === 'dot') && keyed3.themes.light.marks.some((m) => m.name === 'dot') && !keyed0.themes.light.marks.some((m) => m.name === 'dot'),
        short({ stated3: stated3.themes.light.marks, keyed3: keyed3.themes.light.marks, keyed0: keyed0.themes.light.marks }));
    const nested = parseSvg('<svg viewBox="0 0 10 10"><rect width="5" height="5"><circle r="1"/></rect></svg>');
    check('a shape inside another shape is refused (it would not be drawn)', nested.error?.code === 'svg', short(nested));

    // The seed a run reports is drawn per run.
    const quick = { gather: async () => { throw new Error('stop'); } };
    const [r1, r2] = [await runChecks(FIXTURES.bars, quick), await runChecks(FIXTURES.bars, quick)];
    check('two runs without a base seed draw different seeds', r1.baseSeed !== r2.baseSeed, short([r1.baseSeed, r2.baseSeed]));
    // The same through the runner (a manifest check 1 refuses, so no child starts).
    const refused = { kind: 'item', code: FIXTURES.bars.code, manifest: { contract: 1 } };
    const [c1, c2] = [await checkInstrument(refused), await checkInstrument(refused)];
    check('two runner checks without a base seed draw different seeds', c1.baseSeed !== c2.baseSeed && c1.checks[0].passed === false, short([c1.baseSeed, c2.baseSeed]));
}

section('Hints, stated tolerances and marks on a scale are read as a learner reads them');
{
    const { statedTolerances, hintsIn } = await import(S + 'checks.js');
    const { scaleMarks } = await import(S + 'render.js');
    const stated = [
        ['What percentage is filled? An answer within 5 points counts.', '', [5]],
        ['Read the gauge. Answers within ±2 % are accepted.', '%', [2]],
        ['Within 1,000 points of the true score counts as right.', '', [1000]],
        ['An answer 3 percent either way is marked correct.', '', [3]],
        ['A team within 2 points of the leader wins a prize. How many points does it have?', '', []],
        ['The reading is 12.5 ± 0.5 cm. What is the mean?', 'cm', []],
        ['Poll: 52% ± 3%. What share answered no?', '%', []],
        ['Pick a value between 0 and 100. The hand points at 3 o\'clock in 2024.', '', []],
        ['Within 5 minutes counts.', 'm', []],
    ];
    const statedGot = stated.map(([p, u]) => statedTolerances(p, u));
    check('a tolerance is read only where the prompt says what counts, never from data printed with ± or "within"',
        stated.every(([, , want], i) => JSON.stringify(statedGot[i]) === JSON.stringify(want)), short(statedGot));

    const item = (key, alt, texts = []) => ({ item: { key, alt, texts, prompt: 'Tom has 12 apples and gives 1 away. How many are left?' } });
    const m = (unit = '', tolerance = 1) => ({ input: { kind: 'numeric', tolerance, unit } });
    // Twenty seeds, each note its own number: on two it sits within a point.
    const near = Array.from({ length: 20 }, (_, i) => item(2 * i, `Yesterday: ${i < 2 ? 2 * i + i : 2 * i + 41}%`));
    check('a number printed in the alt within the tolerance of the key is a hint on that seed', hintsIn(near, m('%'), (it) => it.alt).seeds === 2);
    const minutes = [item(20, 'Drawn 20 minutes ago'), item(35, 'Drawn 35 minutes ago'), item(50, 'Drawn 50 minutes ago')];
    check('...with a unit, a number is read only when the unit stands as its own word ("20 minutes" is not 20 m)', hintsIn(minutes, m('m'), (it) => it.alt).seeds === 0);
    const labels = Array.from({ length: 20 }, (_, i) => item(i % 2 ? 100 : 0, 'A scale from 0% to 100%'));
    check('...and a number printed on most seeds is a label of the layout, never a hint', hintsIn(labels, m('%'), (it) => it.alt).seeds === 0);

    const tree = (svg) => { const r = parseSvg(svg); if (r.error) throw new Error(r.error.message); return r.tree; };
    const scaleSvg = (inner) => `<svg viewBox="0 0 200 60"><line data-name="scale" x1="10" y1="20" x2="190" y2="20" stroke="fg" stroke-width="2"/>${inner}<circle data-name="tip" cx="100" cy="20" r="3" fill="fg"/></svg>`;
    const claims = [{ type: 'position', mark: 'tip', scale: 'scale' }];
    const tick = '<line x1="55" y1="12" x2="55" y2="28" stroke="fg" stroke-width="2"/>';
    const count = (svg, cl = claims) => scaleMarks(tree(svg), cl, { widthPx: 320 })[0]?.count;
    check('a tick centred on the scale counts as a mark, though both its ends are off the line', count(scaleSvg(tick)) === 1, count(scaleSvg(tick)));
    check('...and so does one drawn inside the scale\'s own group',
        count(`<svg viewBox="0 0 200 60"><g data-name="scale"><line x1="10" y1="20" x2="190" y2="20" stroke="fg" stroke-width="2"/>${tick}</g><circle data-name="tip" cx="100" cy="20" r="3" fill="fg"/></svg>`) === 1);
    check('...while a named and claimed tick is not counted', count(scaleSvg(tick.replace('<line', '<line data-name="tick-25"')), [...claims, { type: 'position', mark: 'tick-25', scale: 'scale', value: 25 }]) === 0);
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
    const otherInstrument = saveInstrument(db, { projectId: project, ...FIXTURES.bars, builtBy: 'test-model' });
    let claimed = null;
    try { saveInstrument(db, { projectId: project, ...FIXTURES.chart, builtBy: 'test-model', instrumentUuid: otherInstrument.instrument_uuid }); } catch (err) { claimed = err.message; }
    check('a version already saved as one instrument cannot be saved under another', !!claimed && /another instrument/i.test(claimed), short(claimed));
    recordChecks(db, a.id, reports.chart);
    const latest = latestChecks(db, a.id);
    check('a check report is recorded against its version', latest && latest.passed === 1 && JSON.parse(latest.report).version === reports.chart.version, short(latest));
    let refused = false;
    try { saveInstrument(db, { projectId: project, ...FIXTURES.chart, kind: 'other', builtBy: 'x' }); } catch { refused = true; }
    check('an unknown kind is refused', refused);
    let noManifest = null;
    try { saveInstrument(db, { projectId: project, kind: 'item', manifest: undefined, code: 'x', builtBy: 'x' }); } catch (err) { noManifest = err.message; }
    check('an instrument without a manifest object is refused in a sentence, not by the database', !!noManifest && /manifest object/i.test(noManifest), short(noManifest));
    db.prepare('DELETE FROM projects WHERE id = ?').run(project);
    check('deleting the course deletes its instruments and their check results',
        db.prepare('SELECT COUNT(*) AS n FROM instruments WHERE project_id = ?').get(project).n === 0
        && db.prepare('SELECT COUNT(*) AS n FROM instrument_checks WHERE instrument_id = ?').get(a.id).n === 0);
    db.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* Windows may hold the WAL */ }
process.exitCode = fail ? 1 : 0;
