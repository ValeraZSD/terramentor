#!/usr/bin/env node
/**
 * Interface-language guards.
 *
 * The keys are the English text, so nothing can go wrong at RUNTIME — a
 * missing translation renders the sentence. What can go wrong is silent
 * drift: a reworded English string orphans its translations in every locale,
 * a translator drops a `{{placeholder}}`, a locale file carries a key the app
 * no longer uses, or `en.json` falls behind the source. Each of those is
 * invisible on screen and caught here.
 *
 *   node tools/i18n-gates.mjs            asserts + coverage table
 *
 * A key MISSING from a locale fails: every key en.json holds is in every
 * locale, and a plural key carries each form its language selects. "Falls back
 * to English" was the reason this was once only reported, and it is the defect:
 * keys a learner reads (Recall target, Course name, the whole model-per-job
 * screen) sat in English inside every other interface for weeks (Nov 2026).
 * A new key is translated in the change that adds it. How WELL a locale reads
 * is still reported, never asserted: a value left identical to the English is
 * counted in the table, and `i18n-audit.mjs` judges wording.
 */
import { readFileSync, readdirSync, existsSync, mkdtempSync, mkdirSync, cpSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { collectAppKeys, englishEntries, pluralCategories } from './lib/i18nKeys.mjs';
import { WRONG_REGISTER } from './lib/localeRules.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const srcDir = join(repoRoot, 'src');
const localesDir = join(srcDir, 'locales');

let pass = 0, fail = 0;
const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok ? '' : `  (got ${JSON.stringify(got).slice(0, 300)}, want ${JSON.stringify(want).slice(0, 120)})`}`);
};
const ok = (name, cond, detail = '') => check(name + (detail ? ` — ${detail}` : ''), !!cond, true);

const placeholders = (s) => [...String(s).matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort();
const baseKey = (k) => k.replace(/_(zero|one|two|few|many|other)$/, '');

// --- the source list -------------------------------------------------------------
console.log('--- en.json against the source ---');
const used = collectAppKeys(repoRoot);
ok('the source uses translation keys', used.size > 1000, `${used.size} distinct keys`);
const en = JSON.parse(readFileSync(join(localesDir, 'en.json'), 'utf8'));
const expected = {};
for (const [key, { plural }] of used) Object.assign(expected, englishEntries(key, plural));
const missingFromEn = Object.keys(expected).filter((k) => !(k in en));
check('every key in the source has an en.json entry (run tools/i18n-extract.mjs)', missingFromEn.slice(0, 5), []);
const staleInEn = Object.keys(en).filter((k) => !(k in expected));
check('en.json carries no key the source stopped using', staleInEn.slice(0, 5), []);
ok('en.json values keep their placeholders',
    Object.entries(en).every(([k, v]) => JSON.stringify(placeholders(baseKey(k))) === JSON.stringify(placeholders(v))));
const pluralKeys = [...used].filter(([, v]) => v.plural).map(([k]) => k);
ok('plural keys have both English forms', pluralKeys.every((k) => `${k}_one` in en && `${k}_other` in en), `${pluralKeys.length} plural keys`);
ok('no key is empty or whitespace', Object.keys(en).every((k) => k.trim().length > 0));
ok('no key still carries a raw HTML entity', Object.keys(en).every((k) => !/&[a-z]+;|&#\d+;/.test(k)));

// The locale list the app offers must match the files that exist.
const i18nSrc = readFileSync(join(srcDir, 'i18n', 'index.ts'), 'utf8');
const offered = [...i18nSrc.matchAll(/\{ code: '([a-z]{2,3})', name: '/g)].map((m) => m[1]);
const files = readdirSync(localesDir).filter((f) => f.endsWith('.json')).map((f) => basename(f, '.json'));
check('every offered language has a locale file', offered.filter((c) => c !== 'en' && !files.includes(c)), []);
check('every locale file is offered', files.filter((c) => !offered.includes(c)), []);

// --- each locale -------------------------------------------------------------------
console.log('\n--- locales ---');
const rows = [];
for (const code of files) {
    if (code === 'en') continue;
    const file = join(localesDir, `${code}.json`);
    let data;
    try { data = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { ok(`${code}.json parses`, false, e.message); continue; }
    const cats = pluralCategories(code);
    // A locale may carry any plural form its language has for a plural key.
    //
    // "A plural key" means what EN.JSON says it is, not only what the source
    // scan spotted. Those two disagree — a handful of keys carry `_one`/`_other`
    // in en.json while `used` does not mark them plural — and deriving the
    // allowed set from the scan alone reported a Russian `_few` as a key nobody
    // asked for. Russian has four categories and `i18n-translate` writes all of
    // them, so the gate was failing the tool for doing its job.
    const pluralBases = new Set(pluralKeys);
    for (const k of Object.keys(en)) {
        const m = /^(.*)_other$/.exec(k);
        if (m && `${m[1]}_one` in en) pluralBases.add(m[1]);
    }
    const allowed = new Set(Object.keys(en));
    for (const k of pluralBases) for (const c of cats) allowed.add(`${k}_${c}`);
    const unknown = Object.keys(data).filter((k) => !allowed.has(k));
    check(`${code}: no key outside the source list`, unknown.slice(0, 5), []);
    const badPh = Object.entries(data).filter(([k, v]) => JSON.stringify(placeholders(baseKey(k))) !== JSON.stringify(placeholders(v)));
    check(`${code}: every translation keeps its placeholders`, badPh.slice(0, 3).map(([k]) => k), []);
    const empty = Object.entries(data).filter(([, v]) => typeof v !== 'string' || !v.trim());
    check(`${code}: no empty translation`, empty.slice(0, 3).map(([k]) => k), []);
    // Nothing missing. A key in en.json that is absent here renders English in
    // the middle of this language's screens; a plural key needs every form this
    // language selects (ja/zh have only `other`, ru/uk/pl four), not en's two.
    const singular = Object.keys(en).filter((k) => !/_(one|other)$/.test(k));
    const missingKeys = singular.filter((k) => !(k in data));
    const firstOf = (list) => (list.length ? [`${list.length} missing`, ...list.slice(0, 4)] : []);
    check(`${code}: no key en.json holds is missing`, firstOf(missingKeys), []);
    const missingForms = [...pluralBases].flatMap((b) => cats.filter((c) => !(`${b}_${c}` in data)).map((c) => `${b}_${c}`));
    check(`${code}: every plural key carries each form ${code} selects [${cats.join(', ')}]`, firstOf(missingForms), []);
    // A translation identical to its key is untranslated (unless it is a name).
    const translated = singular.filter((k) => k in data && data[k] !== k).length;
    const pluralDone = [...pluralBases].filter((k) => cats.every((c) => `${k}_${c}` in data)).length;
    rows.push({ code, coverage: ((translated + pluralDone) / (singular.length + pluralBases.size) * 100).toFixed(1), missing: singular.length - singular.filter((k) => k in data).length });
}
if (rows.length) {
    console.log('\ncoverage');
    for (const r of rows) console.log(`  ${r.code.padEnd(4)} ${String(r.coverage).padStart(5)}%   ${r.missing} keys missing`);
}

// --- the boot path ------------------------------------------------------------------
console.log('\n--- wiring ---');
ok('main.tsx waits for the language before the first render', /i18nReady\.then/.test(readFileSync(join(srcDir, 'main.tsx'), 'utf8')));
ok('the store applies ui_language from settings', /ui_language/.test(readFileSync(join(srcDir, 'store.ts'), 'utf8')));
ok('no hardcoded en-US date formatting remains in the client',
    !readdirAll(srcDir).some((f) => /'en-(US|GB)'/.test(readFileSync(f, 'utf8'))));
ok('the html lang attribute follows the language', /documentElement\.lang = /.test(i18nSrc));
// While the page loads, the root is empty until the locale arrives, so the only
// language the page states is <html lang>. A browser decides there whether to
// offer a translation: with index.html's `lang="en"` Edge offered to translate a
// Russian welcome screen "from English". public/lang-boot.js sets it first.
{
    const html = readFileSync(join(repoRoot, 'index.html'), 'utf8');
    const boot = readFileSync(join(repoRoot, 'public', 'lang-boot.js'), 'utf8');
    const head = html.slice(0, html.indexOf('</head>'));
    ok('index.html loads the language boot as a classic script in <head>', /<script src="\/lang-boot\.js"><\/script>/.test(head));
    const bootCodes = JSON.parse((boot.match(/var SUPPORTED = (\[[^\]]*\])/) || [, 'null'])[1].replace(/'/g, '"'));
    const appCodes = [...i18nSrc.matchAll(/\{ code: '([a-z]+)', name:/g)].map((m) => m[1]);
    check('the language boot knows the same languages as LANGUAGES', bootCodes, appCodes);
    ok('the language boot reads the cache the app writes', boot.includes(`'${(i18nSrc.match(/LANGUAGE_STORAGE_KEY = '([^']+)'/) || [])[1]}'`));
    // Run it the way a browser does, against a fake page, for the cases that
    // decide the lang. Each answer is the one `detectLanguage` gives for the
    // same cache and navigator (`navigator.languages || [navigator.language]`).
    const run = (navigator, cached = null) => {
        const documentElement = { lang: 'en' };
        const store = cached === 'throws'
            ? { getItem: () => { throw new Error('private mode'); } }
            : { getItem: (k) => (k === 'terramentor-lang' ? cached : null) };
        new Function('document', 'navigator', 'localStorage', boot)({ documentElement }, navigator, store);
        return documentElement.lang;
    };
    check('a Russian browser with nothing cached states ru', run({ languages: ['ru-RU', 'en-US'] }), 'ru');
    check('a language the app lacks is skipped for the next one', run({ languages: ['sw', 'pt_BR'] }), 'pt');
    check('tags are read case-blind', run({ languages: ['DE-AT'] }), 'de');
    check('none it has is English', run({ languages: ['sw', 'km'] }), 'en');
    const runDir = (navigator) => {
        const documentElement = { lang: 'en' };
        new Function('document', 'navigator', 'localStorage', boot)({ documentElement }, navigator, { getItem: () => null });
        return `${documentElement.lang} ${documentElement.dir}`;
    };
    check('a Persian browser states fa, right to left', runDir({ languages: ['fa-IR'] }), 'fa rtl');
    check('...an Arabic one ar, right to left', runDir({ languages: ['ar-EG'] }), 'ar rtl');
    check('...a Thai one th, left to right', runDir({ languages: ['th-TH'] }), 'th ltr');
    const RTL_SET = (i18nSrc.match(/const RTL = new Set\((\[[^\]]*\])\)/) || [, '[]'])[1];
    const bootRtl = (boot.match(/var RTL = (\[[^\]]*\])/) || [, '[]'])[1];
    const shippedRtl = (list) => JSON.parse(list.replace(/'/g, '"')).filter((c) => appCodes.includes(c)).sort().join(',');
    check('the boot lays out right to left the same shipped languages as the app', shippedRtl(bootRtl), shippedRtl(RTL_SET));
    check('the language this device showed last wins over the browser', run({ languages: ['ru'] }, 'nl'), 'nl');
    check('a cached auto follows the browser', run({ languages: ['fr'] }, 'auto'), 'fr');
    check('a cached code the app does not have is ignored', run({ languages: ['de'] }, 'xx'), 'de');
    check('storage that throws falls back to the browser', run({ languages: ['it'] }, 'throws'), 'it');
    check('navigator.language when there is no languages list', run({ language: 'uk-UA' }), 'uk');
    check('an empty languages list is English, as in the app', run({ languages: [], language: 'uk-UA' }), 'en');
}
// `import.meta.glob` is replaced at build time only where it is CALLED; a
// `typeof import.meta.glob` guard survives into the bundle and is false there,
// which shipped every locale as silently English once. Call it inside try/catch.
// Loosened from `/try \{\s*return import\.meta\.glob/`: the intent is "the call
// is made, and it is not hidden behind a typeof guard", and the old pattern also
// pinned the brace style and the fact that the call was the first statement in
// the try — a reformat failed it while the bundle was still correct.
ok('locale discovery calls import.meta.glob directly (no typeof guard)',
    !/typeof import\.meta\.glob/.test(i18nSrc) && /\btry\b[\s\S]{0,200}\breturn import\.meta\.glob\b/.test(i18nSrc));
ok('English needs no locale file (the key is the string)', existsSync(join(localesDir, 'en.json')));

// --- the fallback, exercised rather than reasoned about --------------------------
// "A missing translation renders the English sentence" is the claim the whole
// natural-language-key design rests on, and every other assertion here reads
// FILES. This one runs i18next with the real config against a real locale: the
// case that would betray it is a language with more plural categories than
// English (ru has one/few/many), where falling back can print the raw key with
// its {{count}} showing instead of a sentence.
console.log('\n--- fallback ---');
try {
    const i18next = (await import('i18next')).default;
    const probeCode = readdirSync(localesDir).map((f) => basename(f, '.json')).find((c) => c === 'ru')
        ?? readdirSync(localesDir).map((f) => basename(f, '.json')).find((c) => c !== 'en');
    await i18next.init({
        lng: 'en', fallbackLng: 'en', keySeparator: false, nsSeparator: false,
        returnEmptyString: false, interpolation: { escapeValue: false },
        resources: { en: { translation: {} } }, initAsync: false,
    });
    i18next.addResourceBundle(probeCode, 'translation', JSON.parse(readFileSync(join(localesDir, `${probeCode}.json`), 'utf8')), true, true);
    await i18next.changeLanguage(probeCode);

    const absent = 'This exact sentence is in no locale file, by construction.';
    ok(`${probeCode}: an untranslated key renders its English sentence`, i18next.t(absent) === absent);
    // A plural key whose ONLY placeholder is `count` — most carry others that
    // the call site fills, and leaving those unfilled is the probe's fault, not
    // the fallback's.
    const pluralKey = Object.keys(en)
        .filter((k) => k.endsWith('_other'))
        .map((k) => k.replace(/_other$/, ''))
        .find((k) => JSON.stringify(placeholders(k)) === JSON.stringify(['count']));
    const rendered = pluralKey ? [1, 2, 3, 5, 11].map((count) => i18next.t(pluralKey, { count })) : [];
    ok(`${probeCode}: no plural form leaks a raw {{placeholder}}`,
        rendered.length > 0 && rendered.every((s) => !/\{\{\w+\}\}/.test(s)), rendered.join(' · ').slice(0, 80));
    ok('an unknown plural key still renders as English', !/\{\{\w+\}\}/.test(i18next.t('{{count}} zorbles', { count: 3 })));
} catch (e) {
    ok('the fallback probe runs', false, e.message);
}

function readdirAll(dir, out = []) {
    for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (f === 'locales') continue;
        if (readdirSync(dir, { withFileTypes: true }).find((d) => d.name === f)?.isDirectory()) readdirAll(p, out);
        else if (/\.(tsx?|css)$/.test(f)) out.push(p);
    }
    return out;
}

// --- one calendar and one set of digits, whatever the language ---------------
// The schedule, the calendar grid and every date the app stores are Gregorian,
// and i18next prints a {{count}} in Western digits. Intl's own default for
// Persian is the Solar Hijri calendar in Persian digits: a December grid came
// out headed آذر, a month that starts on 22 November, beside counts in other
// digits. So every interface language hands Intl the Gregorian calendar and
// Western digits (`src/i18n/intlTag.ts`), and the month and year a learner
// reads are the ones the grid draws.
{
    const { transformSync } = await import('esbuild');
    const tagSrc = transformSync(readFileSync(join(repoRoot, 'src', 'i18n', 'intlTag.ts'), 'utf8'), { loader: 'ts', format: 'esm' }).code;
    const { intlTag } = await import('data:text/javascript,' + encodeURIComponent(tagSrc));
    const appCodes = [...i18nSrc.matchAll(/\{ code: '([a-z]+)', name:/g)].map((m) => m[1]);
    const off = appCodes.filter((c) => {
        const d = new Intl.DateTimeFormat(intlTag(c)).resolvedOptions();
        const n = new Intl.NumberFormat(intlTag(c)).resolvedOptions();
        return d.calendar !== 'gregory' || n.numberingSystem !== 'latn' || !d.locale.startsWith(c);
    });
    check('every interface language formats dates in the Gregorian calendar and numbers in Western digits', off.join(', '), '');
    const dec10 = new Date(Date.UTC(2026, 11, 10));
    const month = (c) => new Intl.DateTimeFormat(intlTag(c), { month: 'long', timeZone: 'UTC' }).format(dec10);
    const year = (c) => new Intl.DateTimeFormat(intlTag(c), { year: 'numeric', timeZone: 'UTC' }).format(dec10);
    ok('Persian names December, not the solar month آذر', appCodes.includes('fa') && month('fa') !== new Intl.DateTimeFormat('fa', { month: 'long', timeZone: 'UTC' }).format(dec10), month('fa'));
    ok('Thai reads the year 2026, not the Buddhist 2569', !appCodes.includes('th') || year('th').includes('2026'), year('th'));
    check('Persian counts in Western digits', new Intl.NumberFormat(intlTag('fa')).format(1234), '1,234');
    check('a language Intl already formats that way keeps its plain tag', intlTag('de'), 'de');
}

// German capitalises "sie" ("they") at a sentence start, so only a Sie inside
// a sentence is the formal address --register re-translates.
{
    const de = WRONG_REGISTER.de;
    ok('a German Sie or Ihnen inside a sentence is the formal address',
        de.test('Speichern Sie die Datei.') && de.test('Wenn Ihnen ein Satz falsch vorkommt'));
    ok('a German Sie or Ihre that starts a sentence is "they" or "their"',
        !de.test('Sie zählen erst morgen.') && !de.test('Drei Fragen sind offen. Sie zählen als null.') && !de.test('Ihre Ergebnisse kommen dazu.'));
    ok('...and so does one after a list mark, a colon or a blank line',
        !de.test('• Sie zählen als null.') && !de.test('Offen: Sie zählen als null.') && !de.test('Titel\n\nSie zählen als null.'));
    ok('a semicolon, a single line break, an abbreviation or a closing quote goes on inside the sentence',
        de.test('Keine Änderungen; Ihre Daten bleiben erhalten.') && de.test('Bitte ändern\nSie die Datei.')
        && de.test('Bei Fragen, z. B. Sie wissen es nicht, hilft das.') && de.test('„Lernen“ Sie zuerst.'));
}

// i18n-translate.mjs on a scratch copy of the tree: an import with --dry
// writes nothing, and a --register import replaces a drifted entry only with
// an answer that passes (it once deleted them all first, so a rejected or
// missing answer left a hole in the locale).
{
    const scratch = mkdtempSync(join(tmpdir(), 'tm-i18n-translate-'));
    try {
        cpSync(join(here, 'i18n-translate.mjs'), join(scratch, 'tools', 'i18n-translate.mjs'));
        cpSync(join(here, 'lib'), join(scratch, 'tools', 'lib'), { recursive: true });
        mkdirSync(join(scratch, 'src', 'locales'), { recursive: true });
        cpSync(join(localesDir, 'en.json'), join(scratch, 'src', 'locales', 'en.json'));
        const de = JSON.parse(readFileSync(join(localesDir, 'de.json'), 'utf8'));
        de.Save = 'Speichern Sie';
        const deFile = join(scratch, 'src', 'locales', 'de.json');
        writeFileSync(deFile, JSON.stringify(de, null, 2) + '\n');
        const run = (...args) => execFileSync(process.execPath, [join(scratch, 'tools', 'i18n-translate.mjs'), 'de', '--register', ...args],
            { cwd: scratch, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        run('--export', join(scratch, 'out'));
        const batch = JSON.parse(readFileSync(join(scratch, 'out', 'de', 'batch-001.json'), 'utf8'));
        const answer = (save) => writeFileSync(join(scratch, 'out', 'de', 'batch-001.answer.json'),
            JSON.stringify(Object.fromEntries(batch.items.map((it, i) => [String(i + 1), it.key === 'Save' ? save : '']))));
        ok('--register exports the entry in the other form of address', batch.items.some((it) => it.key === 'Save'));
        answer('Speichern');
        const before = readFileSync(deFile, 'utf8');
        run('--dry', '--import', join(scratch, 'out'));
        ok('an import with --dry leaves the locale file as it was', readFileSync(deFile, 'utf8') === before);
        answer('');
        run('--import', join(scratch, 'out'));
        check('a rejected answer keeps the entry it would have replaced', JSON.parse(readFileSync(deFile, 'utf8')).Save, 'Speichern Sie');
        answer('Speichern');
        run('--import', join(scratch, 'out'));
        check('an answer that passes replaces it', JSON.parse(readFileSync(deFile, 'utf8')).Save, 'Speichern');
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
