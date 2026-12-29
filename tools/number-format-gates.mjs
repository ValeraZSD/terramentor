// tools/number-format-gates.mjs — how a number is written, and what that must
// never change.
//
// Run:  node tools/number-format-gates.mjs
//
// The separators are a preference (Settings → General → Numbers) with the
// interface language as the default. Three things have to stay true:
//
//   1. **Every option's label is what it actually produces.** The options carry
//      no words in any language — the example IS the option — so a style whose
//      output drifts from its own id is a control that lies about itself, in
//      twelve languages at once, and nothing else would catch it.
//   2. **It never narrows what a learner may TYPE.** `parseNumber` takes no
//      preference and accepts both separators from everyone. A display choice
//      deciding whether 0.5 is a correct answer would mark physics wrong for a
//      formatting setting.
//   3. **Nothing goes back to the device locale.** A bare `.toLocaleString()`
//      follows the operating system's regional
//      settings rather than the language the app is being read in — so two
//      panels on one screen disagreed. That is a source scan, because a wrong
//      separator is perfectly valid code. It covers DATES as well, and a
//      locale written out as `undefined` as well as one left off.

import { mkdtempSync, rmSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const scratch = mkdtempSync(join(tmpdir(), 'number-format-gates-'));
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

let pass = 0, fail = 0;
const check = (label, cond, extra = '') => {
    if (cond) { pass++; console.log(`  ok    ${label}`); }
    else { fail++; console.log(`  FAIL  ${label}${extra ? ` — ${extra}` : ''}`); }
};
const section = (name) => console.log(`\n${name}`);

const stub = join(scratch, 'stub.js');
require('node:fs').writeFileSync(stub, "export const currentLocale = () => 'en-US';\nexport const uiLocale = () => 'en-US';\nexport const k = (s) => s;\nexport default {};\n");
async function bundleClient(entry) {
    const outfile = join(scratch, entry.replace(/[\\/]/g, '_').replace(/\.tsx?$/, '.mjs'));
    await esbuild.build({
        entryPoints: [join(repoRoot, entry)],
        bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
        plugins: [{
            name: 'stub-runtime',
            setup(build) { build.onResolve({ filter: /(^|\/)(i18n|locale)$/ }, () => ({ path: stub })); },
        }],
    });
    return outfile;
}
const fmt = await import(pathToFileURL(await bundleClient('src/utils/numberFormat.ts')).href);
const formats = await import(pathToFileURL(await bundleClient('src/components/answer/formats.ts')).href);

// ---------------------------------------------------------------------------
section('every option is its own worked example');

// A normal space in the id, a non-breaking one in the output: a grouped number
// must not wrap across two lines, and the two are indistinguishable on screen.
const seen = (s) => s.replace(/ /g, ' ');
for (const style of fmt.NUMBER_STYLES) {
    check(`the option "${style.id}" writes 1234.5 as exactly that`,
        seen(fmt.formatNumber(1234.5, style.id)) === style.id,
        seen(fmt.formatNumber(1234.5, style.id)));
}
check('grouping uses a NON-BREAKING space, so a number never wraps',
    fmt.formatNumber(1234.5, '1 234,5').includes(' '));
check('the group and the decimal separator are never the same character',
    fmt.NUMBER_STYLES.every(s => !s.group || s.group !== s.decimal));
check('every style id is unique', new Set(fmt.NUMBER_STYLES.map(s => s.id)).size === fmt.NUMBER_STYLES.length);
check('"auto" is a style nobody can also define', !fmt.NUMBER_STYLES.some(s => s.id === fmt.AUTO));
check('an unknown stored value is accepted as nothing, not crashed on',
    !fmt.isNumberStyle('1;234!5') && fmt.isNumberStyle(fmt.AUTO) && fmt.isNumberStyle('1.234,5'));
check('with no preference the interface language decides',
    fmt.formatNumber(1234.5, fmt.AUTO) === (1234.5).toLocaleString('en-US'));

// ---------------------------------------------------------------------------
section('precision is not lost or invented');

check('a key authored as "4.170" keeps its three significant figures',
    fmt.formatNumber(4.17, '1,234.5', { decimals: fmt.writtenDecimals('4.170') }) === '4.170');
check('…and one authored as "4.17" is not padded',
    fmt.formatNumber(4.17, '1,234.5', { decimals: fmt.writtenDecimals('4.17') }) === '4.17');
check('an integer key claims no decimals', fmt.writtenDecimals('19') === undefined);
check('a decimal comma is read as a decimal here too', fmt.writtenDecimals('19,64') === 2);
// A separator that repeats with no other one beside it is grouping, which is how
// `parseNumber` reads it; its last three digits are not a claimed precision.
for (const [written, digits] of [
    ['299,792,458', undefined], ['1.234.567', undefined], ['1 234,567,890', undefined],
    ['1,234,567.89', 2], ['1.234.567,891', 3], ['1,234.50', 2], ['6,674e-11', 3],
]) {
    check(`a key written "${written}" claims ${digits === undefined ? 'no decimals' : `${digits} decimals`}`,
        fmt.writtenDecimals(written) === digits, String(fmt.writtenDecimals(written)));
}
for (const written of ['299,792,458', '1.234.567']) {
    const value = formats.parseNumber(written);
    check(`the answer key prints a grouped "${written}" without invented decimals`,
        seen(fmt.formatNumber(value, '1,234.5', { decimals: fmt.writtenDecimals(written) })) === seen(fmt.formatNumber(value, '1,234.5')),
        fmt.formatNumber(value, '1,234.5', { decimals: fmt.writtenDecimals(written) }));
}
check('a big number still groups', seen(fmt.formatNumber(5168000, '1 234,5')) === '5 168 000');
check('a negative number keeps its sign', fmt.formatNumber(-5.5, '1.234,5') === '-5,5');
check('infinity and NaN are not formatted into nonsense',
    fmt.formatNumber(Infinity, '1,234.5') === 'Infinity' && fmt.formatNumber(NaN, '1,234.5') === 'NaN');

// ---------------------------------------------------------------------------
section('display never decides whether an answer is right');

// The parser takes no preference at all, which is the structural guarantee —
// asserted by BEHAVIOUR here, and by the absence of any wiring below.
// Each case states the VALUE it must read as, not merely that the three agree:
// a parser that refused a decimal comma outright would return null under every
// preference, which "they all agree" calls a pass.
for (const [written, expected] of [['0.5', 0.5], ['0,5', 0.5], ['1 000', 1000], ['1,000.5', 1000.5], ['1.000,5', 1000.5]]) {
    fmt.setNumberPreference(fmt.AUTO);
    const auto = formats.parseNumber(written);
    fmt.setNumberPreference('1.234,5');
    const underComma = formats.parseNumber(written);
    fmt.setNumberPreference('1,234.5');
    const underPoint = formats.parseNumber(written);
    check(`${JSON.stringify(written)} is ${expected} under every display preference`,
        auto === expected && underComma === expected && underPoint === expected,
        `${auto} / ${underComma} / ${underPoint}`);
}
fmt.setNumberPreference(fmt.AUTO);

// ---------------------------------------------------------------------------
section('nothing falls back to the device locale');

// `.toLocaleString()` with no argument, or with `undefined`, follows the OPERATING
// SYSTEM's regional settings; the app follows the interface language (`locale.ts`).
// All three `toLocale*` formatters, dates included.
const DEVICE_LOCALE_CALL = /\.toLocale(?:String|DateString|TimeString)\s*\(\s*(?:\)|undefined\s*[,)])/;
const walk = (dir) => readdirSync(dir).flatMap(f => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : (/\.tsx?$/.test(f) ? [p] : []);
});
// numberFormat.ts documents the bug it fixed, and says the words.
const offenders = walk(join(repoRoot, 'src'))
    .map(p => relative(repoRoot, p).replace(/\\/g, '/'))
    .filter(p => p !== 'src/utils/numberFormat.ts' && DEVICE_LOCALE_CALL.test(readFileSync(join(repoRoot, p), 'utf8')));
check('no surface formats a number or a date against the device locale', offenders.length === 0, offenders.join(', '));

section('The vault list writes a file size with the reader\'s separator');
{
    // `humanSize` is private to VaultPanel, so its source is lifted out and run
    // with the real `formatNumber` standing in for `num`.
    const panel = readFileSync(join(repoRoot, 'src/components/VaultPanel.tsx'), 'utf8');
    const body = /function humanSize\([\s\S]*?\n\}/.exec(panel)?.[0];
    check('VaultPanel has a humanSize to lift', !!body);
    if (body) {
        const js = esbuild.transformSync(body, { loader: 'ts' }).code;
        const sizeWith = (style) => new Function('num', `${js}\nreturn humanSize;`)(
            (v, o) => fmt.formatNumber(v, style, o));
        check('1.5 MB is written 1,5 MB under a comma-decimal style', sizeWith('1.234,5')(1572864) === '1,5 MB', sizeWith('1.234,5')(1572864));
        // Only the comma row above fails on the old toFixed() code. The next
        // three pass on it as well: they guard what the rewrite must keep.
        check('and 1.5 MB under a point-decimal style', sizeWith('1,234.5')(1572864) === '1.5 MB', sizeWith('1,234.5')(1572864));
        check('a size under a megabyte is whole kilobytes', sizeWith('1.234,5')(900 * 1024) === '900 KB', sizeWith('1.234,5')(900 * 1024));
        check('under a kilobyte it is bytes', sizeWith('1.234,5')(512) === '512 B');
        check('a size just under a megabyte is megabytes, not a grouped kilobyte figure',
            sizeWith('1,234.5')(1048500) === '1.0 MB' && sizeWith('1,234.5')(999 * 1024) === '999 KB', `${sizeWith('1,234.5')(1048500)} / ${sizeWith('1,234.5')(999 * 1024)}`);
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* swept by the OS */ }
process.exit(fail ? 1 : 0);
