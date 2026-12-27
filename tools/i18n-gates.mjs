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
for (const [key, { plural, english }] of used) Object.assign(expected, englishEntries(key, plural, english));
const missingFromEn = Object.keys(expected).filter((k) => !(k in en));
check('every key in the source has an en.json entry (run tools/i18n-sync-en.mjs --write --prune)', missingFromEn.slice(0, 5), []);
const staleInEn = Object.keys(en).filter((k) => !(k in expected));
check('en.json carries no key the source stopped using', staleInEn.slice(0, 5), []);
const rawContext = [...used].filter(([key, { english }]) => english && en[key] !== english).map(([key]) => key);
check('a context key reads its plain English in en.json, never the key with its suffix', rawContext, []);
// What a learner studies is a "course" on every screen. These few keep the
// word because it names a file field, a program parameter, a physics example
// or a generic purpose; a placeholder name ({{project}}) is not text.
const PROJECT_WORD_KEPT = new Set([
    '{ "project": { … }, "nodes": [ … ] }',
    'a projectile follows a parabola',
    'Must contain project.name and nodes array.',
    'Invalid format: missing project object',
    'Invalid format: project must have a name',
    'projectId is required',
    'What it is for — an exam, a project, a deadline',
]);
const saysProject = Object.entries(en)
    .filter(([k, v]) => !PROJECT_WORD_KEPT.has(k) && /\bprojects?\b|\bproject's\b/i.test(v.replace(/\{\{[^}]*\}\}/g, '')))
    .map(([k]) => k);
check('no interface string calls what a learner studies a "project" (it is a course)', saysProject.slice(0, 5), []);
ok('en.json values keep their placeholders',
    Object.entries(en).every(([k, v]) => JSON.stringify(placeholders(baseKey(k))) === JSON.stringify(placeholders(v))));
const pluralKeys = [...used].filter(([, v]) => v.plural).map(([k]) => k);
ok('plural keys have both English forms', pluralKeys.every((k) => `${k}_one` in en && `${k}_other` in en), `${pluralKeys.length} plural keys`);
ok('no key is empty or whitespace', Object.keys(en).every((k) => k.trim().length > 0));
ok('no key still carries a raw HTML entity', Object.keys(en).every((k) => !/&[a-z]+;|&#\d+;/.test(k)));

// The locale list the app offers must match the files that exist.
const i18nSrc = readFileSync(join(srcDir, 'i18n', 'index.ts'), 'utf8');
const offered = [...i18nSrc.matchAll(/\{ code: '([a-z]{2,3}(?:-[A-Z][a-z]{3})?)', name: '/g)].map((m) => m[1]);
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
    const appCodes = [...i18nSrc.matchAll(/\{ code: '([a-zA-Z-]+)', name:/g)].map((m) => m[1]);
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
    check('...a Hebrew one he, right to left', runDir({ languages: ['he-IL'] }), 'he rtl');
    check('...and the old Hebrew code iw reads he', runDir({ languages: ['iw'] }), 'he rtl');
    // Chinese has a file per script: the script in a tag decides, else the
    // region (Taiwan, Hong Kong and Macau write Traditional characters).
    check('Taiwan reads Traditional Chinese', run({ languages: ['zh-TW', 'en'] }), 'zh-Hant');
    check('...and Hong Kong', run({ languages: ['zh-HK'] }), 'zh-Hant');
    check('...and a tag naming the script, whatever the region', run({ languages: ['zh-Hant-CN'] }), 'zh-Hant');
    check('a Simplified script tag in Taiwan reads Simplified', run({ languages: ['zh-Hans-TW'] }), 'zh');
    check('a private part of a tag names no script and no region', [run({ languages: ['zh-Hans-x-hant'] }), run({ languages: ['zh-CN-x-tw'] })].join(','), 'zh,zh');
    check('mainland and plain Chinese read Simplified', [run({ languages: ['zh-CN'] }), run({ languages: ['zh'] })].join(','), 'zh,zh');
    check('a cached zh-Hant is kept', run({ languages: ['en'] }, 'zh-Hant'), 'zh-Hant');
    {
        // The boot repeats server/interfaceCode.js (it runs before any module): the same file for every tag.
        const { interfaceCodeOf } = await import('../server/interfaceCode.js');
        const tags = ['zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-CN', 'zh-Hans-TW', 'zh-CN', 'zh-SG', 'zh', 'zh-Hans-x-hant', 'zh-CN-x-tw', 'zh-TW-u-co-stroke', 'iw-IL', 'he', 'pt_BR', 'DE-AT'];
        const differ = tags.filter((t) => { const want = interfaceCodeOf(t); return run({ languages: [t] }) !== (bootCodes.includes(want) ? want : 'en'); });
        check('the boot maps a browser tag to a file as server/interfaceCode.js does', differ.join(', '), '');
    }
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
    const appCodes = [...i18nSrc.matchAll(/\{ code: '([a-zA-Z-]+)', name:/g)].map((m) => m[1]);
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

// --- a sign stays on the line of its number or word ---------------------------
// Several languages write a space before "%", and French one before "?", "!",
// ";", ":" and "»" and one after "«". A translator types an ordinary space,
// which is where a line may break: on a phone a line then began with "%" or
// "?". The files keep what was typed; the app reads it as a no-break space
// (`server/signs.js`). Asked here of the texts the app itself has read, in
// each language.
{
    const { buildSync } = await import('esbuild');
    const code = buildSync({ entryPoints: [join(srcDir, 'i18n', 'index.ts')], bundle: true, write: false, format: 'esm', platform: 'node',
        define: { 'import.meta.glob': 'globalThis.filesOf' }, nodePaths: [join(repoRoot, 'node_modules')] }).outputFiles[0].text;
    const texts = Object.fromEntries(readdirSync(localesDir).map((f) => [basename(f, '.json'), JSON.parse(readFileSync(join(localesDir, f), 'utf8'))]));
    // An extension's texts are read the same way.
    const own = { fr: '{{n}} % ?', tr: '{{n}} %{{pct}} ?' };
    globalThis.filesOf = (pattern) => (pattern.includes('extensions')
        ? Object.fromEntries(Object.entries(own).map(([c, text]) => [`../extensions/texts/${c}.json`, { default: { 'Only in an extension': text } }]))
        : Object.fromEntries(Object.keys(texts).map((c) => [`../locales/${c}.json`, async () => ({ default: texts[c] })])));
    const { default: i18next, setUiLanguage } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
    const NO_BREAK = String.fromCharCode(0xa0);
    const LTR_MARK = String.fromCharCode(0x200e);
    /** What the app shows for `key`, its slots left as they are, with "_" for a no-break space. */
    const shown = (lng, key) => String(i18next.getResource(lng, 'translation', key)).replaceAll(NO_BREAK, '_');
    const loose = [], other = [];
    for (const [lng, all] of Object.entries(texts)) {
        await setUiLanguage(lng);
        if (lng === 'en') continue; // its texts are the keys
        for (const [key, typed] of Object.entries(all)) {
            const got = shown(lng, key);
            // Turkish writes its "%" before the number, so there the space is where a line may break.
            if ((lng !== 'tr' && got.includes(' %')) || (lng === 'fr' && /[^ ] [?!;:»]|« /.test(got))) loose.push(`${lng}: ${got}`);
            if (got.replaceAll('_', ' ').replaceAll(LTR_MARK, '') !== typed.replaceAll(LTR_MARK, '').replaceAll(NO_BREAK, ' ').replaceAll('_', ' ')) other.push(`${lng}: ${got}`);
        }
    }
    check('no text the app shows can begin a line with its "%", nor a French one with "?", "!", ";", ":" or "»"', loose.slice(0, 3), []);
    check('...and nothing else of a text is changed', other.slice(0, 3), []);
    check('a German per cent', shown('de', '{{pct}}%'), '{{pct}}_%');
    check('a Turkish one, which stands before its number, keeps its space', shown('tr', 'Uploading {{percent}}%'), 'Yükleniyor %{{percent}}');
    // After an Arabic letter a browser puts the sign of a bare "45%" on the
    // left, and on the right where the number stands alone.
    for (const lng of ['ar', 'fa']) {
        const bare = Object.keys(texts[lng]).filter((key) => /\{\{\w+\}\}%/.test(texts[lng][key]) && !shown(lng, key).includes(`${LTR_MARK}{{`));
        check(`${lng}: every percentage keeps its sign on the same side`, [bare.slice(0, 3), shown(lng, '{{pct}}%').startsWith(LTR_MARK)], [[], true]);
    }
    check("an extension's text as well", shown('fr', 'Only in an extension'), '{{n}}_%_?');
    check('...while a Turkish one keeps its spaces', shown('tr', 'Only in an extension'), '{{n}} %{{pct}} ?');
    delete globalThis.filesOf;
    // What the server reads from the same files: a page of its own, and the names a settings search shows.
    const { inLanguage } = await import('../server/clientError.js');
    const { settingNames } = await import('../server/settingsSearch.js');
    const { SETTINGS_INDEX } = await import('../server/settingsIndex.js');
    const signed = Object.entries(texts.fr).filter(([, text]) => / [?!;:»%]|« /.test(text)).map(([key]) => key);
    const onServer = [...signed.map((key) => inLanguage('fr', key)), ...SETTINGS_INDEX.flatMap((entry) => Object.values(settingNames(entry, 'fr')))];
    check('...nor a French one the server writes', [signed.length > 0, onServer.filter((text) => /[^ ] [?!;:»%]|« /.test(text)).slice(0, 3)], [true, []]);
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
