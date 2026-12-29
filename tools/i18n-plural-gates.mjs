#!/usr/bin/env node
/**
 * How a COUNT reaches the reader, in every language the app offers.
 *
 * The faults this exists for, in one rendered sentence:
 *
 *     2 287 темаs из проекта «18»s, сгруппировано в 117 регионs по смыслу.
 *
 * Three faults in one sentence, none of which any existing gate could see:
 * a bare Latin "s" appended in JSX to a Russian word; a count rendered as if it
 * were a project's NAME, because the key is worded in the singular and a
 * translator reads `{{projects}}` as one; and, underneath both, English
 * loading no resources at all, so a count-based key could never fire its
 * `_one` form and the codebase could make up the difference only by appending
 * the JSX "s".
 *
 * `i18n-gates.mjs` checks that the FILES agree. This one checks what a reader
 * would actually see, which is a different question:
 *
 *  1. the source appends no plural letter beside a `t(…)` call;
 *  2. `src/i18n/enPlurals.ts` still matches en.json (English's only resources);
 *  3. every locale carries every plural CATEGORY its language selects — a
 *     missing `_few` is not a missing translation, it is a key rendered raw;
 *  4. the form a reader reaches for "3" is not the form they reach for "1",
 *     in the languages that distinguish them. French had this back to front in
 *     14 keys: the plural wording sat in `_many`, which French reaches only for
 *     a few compact large-number formats, and `_other` — everything from 2 up —
 *     held the singular. "3 carte", "7 jour", in the shipped file;
 *  5. a real i18next, initialised exactly as the app initialises it, renders a
 *     sample of keys at 1, 3 and 5 in every language with no placeholder left
 *     behind and no empty string.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import i18next from 'i18next';
import { buildEnPlurals } from './i18n-en-plurals.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const srcDir = join(root, 'src');
const localesDir = join(srcDir, 'locales');

let passed = 0; let failed = 0;
const ok = (name) => { passed++; process.stdout.write(`  ok   ${name}\n`); };
const bad = (name, detail) => {
    failed++;
    process.stdout.write(` FAIL  ${name}\n`);
    for (const line of [].concat(detail).slice(0, 8)) process.stdout.write(`         ${line}\n`);
};
const assert = (cond, name, detail) => (cond ? ok(name) : bad(name, detail));

const SUF = /_(zero|one|two|few|many|other)$/;
const en = JSON.parse(readFileSync(join(localesDir, 'en.json'), 'utf8'));
const locales = readdirSync(localesDir)
    .filter((f) => f.endsWith('.json') && f !== 'en.json')
    .map((f) => f.slice(0, -5));

// --- 1. the source appends nothing to a translated string -------------------------------
process.stdout.write('\n--- the source ---\n');
const files = [];
(function walk(d) {
    for (const e of readdirSync(d)) {
        const p = join(d, e);
        if (statSync(p).isDirectory()) { if (e !== 'locales') walk(p); }
        else if (/\.tsx?$/.test(e) && !/\.d\.ts$/.test(e)) files.push(p);
    }
})(srcDir);

// `{n === 1 ? '' : 's'}` and its spellings, and `${…}card${…}` in a template.
const SUFFIX_IDIOMS = [
    /[?:]\s*'s'\s*[:}]/,
    /[?:]\s*"s"\s*[:}]/,
    /\?\s*'(s|es|zes)'\s*:\s*''/,
    /\?\s*''\s*:\s*'(s|es|zes)'/,
    /\$\{[^}]*\}\s*(?:card|day|item|char|topic|result|review|flashcard|question|region|section|deck|link|page|answer)s?\$\{[^}]*\?\s*''\s*:\s*'s'/,
];
const offenders = [];
for (const f of files) {
    const text = readFileSync(f, 'utf8');
    text.split(/\r?\n/).forEach((line, i) => {
        if (SUFFIX_IDIOMS.some((re) => re.test(line))) {
            offenders.push(`${relative(root, f)}:${i + 1}  ${line.trim().slice(0, 110)}`);
        }
    });
}
assert(
    offenders.length === 0,
    'no surface builds a plural by appending a letter — that letter reaches every language',
    offenders,
);

// --- 2. English's own plural resources --------------------------------------------------
// Compared with line endings normalised, because this is a check on CONTENT and
// `.gitattributes` is `* text=auto`: a clone on Windows checks the file out with
// CRLF while the generator emits LF, so a byte comparison fails on a file that
// is perfectly correct. Normalising here, and CI carrying a windows-latest leg, keeps a
// correct file green on every contributor's machine.
const lf = (s) => (s === null ? null : s.replace(/\r\n/g, '\n'));
const generated = lf(buildEnPlurals(en));
const onDisk = lf((() => { try { return readFileSync(join(srcDir, 'i18n', 'enPlurals.ts'), 'utf8'); } catch { return null; } })());
assert(
    onDisk === generated,
    'src/i18n/enPlurals.ts matches en.json (run: node tools/i18n-en-plurals.mjs)',
    onDisk === null ? ['the file is missing'] : ['it is out of date'],
);
const enPluralKeys = Object.keys(en).filter((k) => SUF.test(k));
assert(
    enPluralKeys.length > 0 && enPluralKeys.every((k) => k in JSON.parse(`{${(generated.match(/^ {4}".*",$/gm) || []).map((l) => l.trim().replace(/,$/, '')).join(',')}}`)),
    `English ships every plural form it has — ${enPluralKeys.length} entries`,
);

// --- 3 & 4. every locale's plural shape -------------------------------------------------
process.stdout.write('\n--- plural forms per locale ---\n');

/** Languages whose noun stays singular after any number ("1 dosya", "3 dosya"), so
 *  `_one` and `_other` match everywhere by grammar. Intl still reports two categories
 *  for them, so every key carries both; only the flat check skips them. Persian
 *  too ("۱ پاسخ", "۳ پاسخ"). Hindi masculine nouns ending in a consonant, most of
 *  the app's nouns (कार्ड, उत्तर, प्रश्न, दिन, लिंक), keep their form, so a phrase with no
 *  verb reads the same after 1 and 3; the number shows in the verb ("उत्तर दिया गया",
 *  "उत्तर दिए गए") and in feminine nouns ("फ़ाइल", "फ़ाइलें"), which the read checks. */
const NOUN_STAYS_SINGULAR = new Set(['tr', 'fa', 'hi']);

/** Bases whose singular and plural are the same words in the languages named: no
 *  noun follows the count ("3 due", "3 vom Server nicht angenommen"), a colon or
 *  another number stands between them ("Bez odpowiedzi: 3"), or the noun or verb
 *  has one form. Each was read against that language's own grammar; one where the
 *  words do change (es "vista", "vistas") is not named, so it stays checked. An
 *  entry is a prefix of the base; one ending in `$` is the whole base, for a
 *  short base that other keys start with. */
const SAME_IN = {
    'Busiest day': 'ar ru uk',
    'It moved on {{count}} times': 'de nl',
    'Only the {{length}} I missed$': 'ar cs en he pl ru uk',
    'Pass at {{pass}}, which is {{points}} points.$': 'cs pl',
    'Show them now anyway': 'ar de he nl pt ru uk',
    'Studied on every one of {{days}} days.$': 'ar pl ru uk',
    'Studied on {{studyDays}} of {{days}} days.$': 'ar pl ro ru uk',
    'The parts add up to {{count}} points, but the paper prints {{printed}}$': 'pl ru uk',
    'You would need {{after}} new cards a week. In your best weeks you did {{best}}.$': 'ar cs pl ru uk',
    'You would need {{after}} topics a week. In your best weeks you did {{best}}.$': 'ar cs pl ru uk',
    'listed documents {{count}} times': 'de fr',
    '{{attempts}} on {{topics}} topics$': 'cs ru uk',
    '{{count}} AI tasks': 'it uk',
    '{{count}} coming back': 'cs en sv',
    '{{count}} could not be read': 'cs en sv',
    '{{count}} needs your choice': 'ar ro sv',
    '{{count}} not taken by the server': 'cs de en nl sv',
    '{{count}} occurrences': 'de nl',
    '{{count}} wait for room in your account': 'ro sv',
    '{{count}} wait for room on the server': 'ro sv',
    '{{date}}: {{done}} things done': 'ar ru uk',
    '{{fmt}} more come back after that.': 'cs sv',
    '{{itemsDoneToday}} done$': 'ar cs de en nl pl ru uk',
    '{{marks}} marked$': 'ar de en nl',
    '{{n}} not answered$': 'ar cs de en es fr he it nl pl pt ro ru uk',
    '{{photos}} found$': 'ar cs de en nl pl ru uk',
    '{{predicted}} day-level reviews available to fit on.$': 'cs pl ru uk',
    '{{proven}} proven$': 'cs de en nl pl ru uk',
    '{{ready}} of {{count}} lessons ready. Now: “{{title}}”$': 'ar cs pl ru uk',
    '{{seconds}} seconds': 'pl uk',
    '{{times}} times': 'ar de fr nl',
    '{{times}} times the standard speed': 'he pl',
    '{{undated}} proven with no date, so not on the path$': 'cs de en nl pl',
    '{{untouched}} not started$': 'cs de en es nl pl ru uk',
    '{{width}} × {{height}} pixels': 'ar de it',
    '· {{error}} failed$': 'cs de en es fr nl pl pt ru sv uk',
    '· {{fmt}} due$': 'ar cs de en es fr he it nl pl pt ro ru sv uk',
    '· {{fmt}} met so far$': 'ar cs de en nl pl',
    '· {{fmt}} met today$': 'ar cs de en nl pl',
    '· {{proven}} proven$': 'de en nl',
    '· {{skipped}} already covered$': 'cs de en nl ru uk',
    '• {{removed}} deleted$': 'ar de en nl',
    '• {{skipped}} skipped$': 'ar de en nl',
};
const SAME_BY_DESIGN = {
    // "Zeichen", "Kapitel", "Vorkommen" and "Mal" do not inflect
    de: ['{{value}} chars', 'At most {{count}} characters', 'New password must be at least', 'Password must be at least', '{{count}} chapters',
        'Longer than {{count}} characters', 'Read it first ({{fmt}} characters)', 'looked through your past answers {{count}} times'],
    // "cours", "mois" and "fois" are plural already
    fr: ['{{count}} courses$', '{{count}} courses, {{size}}$', 'Writing search words for {{count}} courses', '{{count}} months'],
    // a loanword (le flashcard, i file) is invariable
    it: ['You reviewed {{count}} flashcards', 'Building from {{count}} files', '{{count}} files$', '{{count}} files not on this computer yet$', '{{count}} files only on this computer$', 'One loop,', 'A message may carry at most',
        'Attach at most', 'Reading {{count}} files'],
    // "uur" and "jaar" stay singular after a number
    nl: ['{{count}} hours or less', '{{count}} years'],
    // "części" is the genitive singular and plural alike
    pl: ['from {{count}} decks', '{{read}} of {{count}} parts read', 'At most {{max}} topics at a time. Make the rest afterwards.$',
        '{{earned}} of {{total}} points$'],
    // a label with a colon, a "×", or a count beside another number
    ar: ['{{count}} items ', '{{days}} days in a row', '{{fmt}} more come back', '{{n}} of the topic', '{{rows}} of {{max}} events',
        '{{value}} / {{value2}} cards met'],
    // the -ання neuters (завдання, читання, посилання, питання)
    uk: ['{{count}} links found', '{{label}}: {{count}} links found', '{{count}} questions$', '{{count}} questions from across this course$', '{{count}} questions, drawn across the topics', 'Describe {{pending}} pictures',
        'Generate {{count}} questions', '{{length}} questions', '{{resourceCount}} links', '{{round}}% recalled over', 'Each row is a band',
        'Predicted {{p}}%', 'You reviewed all {{length}} flashcards', 'read about {{count}} settings', '{{count}} items$', 'feed questions',
        'Needs {{minReviews}} day-level reviews to fit on — you have {{predicted}}. Keep reviewing.$',
        '{{total}} reviews due in the next {{length}} days, and {{beyond}} after that.$', '{{total}} reviews due in the next {{length}} days.$'],
    // a verb that is one form for one and many
    cs: ['{{count}} kept, because you studied or edited them'],
    sv: ['{{count}} are a kind of file that does not sync'],
};
for (const [base, locs] of Object.entries(SAME_IN)) for (const loc of locs.split(' ')) (SAME_BY_DESIGN[loc] ??= []).push(base);

/** Words that are the same after 1 and after 3 in that language: Swedish neuters ending in a consonant (ett kort,
 *  tre kort); Czech "sekce", "konverzace", the -ní neuters, "starší", "×" and "-krát" ("3krát"). Only right after
 *  the number: "listade dokument {{count}} gång" counts "gång". */
const SAME_WORD = {
    sv: /\}\}\s(kort|flashkort|ord|svar|poäng|avsnitt|dokument|tecken|år|objekt|försök|kapitel|resultat)(?!\p{L})/u,
    cs: /\}\}\s(sekce|konverzace|opakování|hlášení|vydání|starší)(?!\p{L})|\}\}(krát|×)/u,
};
assert(SAME_WORD.sv.test('{{count}} kort') && !SAME_WORD.sv.test('{{count}} ämne') && !SAME_WORD.sv.test('{{count}} kortlek')
    && !SAME_WORD.sv.test('listade dokument {{count}} gång'),
    'a word that stays the same lets its pair through, only as a whole word and only when it is the one counted');
assert(SAME_WORD.cs.test('{{count}}krát') && !SAME_WORD.cs.test('{{count}} téma') && !SAME_WORD.cs.test('{{count}} opakovánís'),
    '...in Czech too ("3krát" and "opakování" pass, "téma" does not)');

const exemptBy = (base, entry) => (entry.endsWith('$') ? base === entry.slice(0, -1) : base.startsWith(entry));

// English's own singular is written by hand, so it gets the same check as every
// locale: a hand-written `_one` is exactly where "1 sections" appears.
for (const loc of [...locales, 'en']) {
    const d = JSON.parse(readFileSync(join(localesDir, `${loc}.json`), 'utf8'));
    const rules = new Intl.PluralRules(loc);
    const cats = rules.resolvedOptions().pluralCategories;
    const bases = [...new Set(Object.keys(d).filter((k) => SUF.test(k)).map((k) => k.replace(SUF, '')))];

    const missing = [];
    for (const b of bases) for (const c of cats) if (d[`${b}_${c}`] === undefined) missing.push(`${b}_${c}`);
    assert(missing.length === 0, `${loc}: every plural key carries all of [${cats.join(', ')}]`, missing);

    if (cats.length > 1 && !NOUN_STAYS_SINGULAR.has(loc)) {
        const exempt = SAME_BY_DESIGN[loc] || [];
        const flat = bases.filter((b) => {
            if (exempt.some((p) => exemptBy(b, p))) return false;
            const one = d[`${b}_${rules.select(1)}`];
            if (one !== undefined && SAME_WORD[loc]?.test(one)) return false;
            return one !== undefined && one === d[`${b}_${rules.select(3)}`];
        });
        assert(
            flat.length === 0,
            `${loc}: what a reader sees for 3 is not what they see for 1`,
            flat.map((b) => `${b} → "${d[`${b}_${rules.select(3)}`]}"`),
        );
        assert(exempt.every((p) => bases.some((b) => exemptBy(b, p))), `${loc}: no exception names a text that is gone`, exempt.filter((p) => !bases.some((b) => exemptBy(b, p))));
    }
}

// --- 5. rendered, through a real i18next ------------------------------------------------
process.stdout.write('\n--- rendered ---\n');
const SAMPLE = [
    ['{{count}} topics', { count: 0 }],
    ['{{count}} cards', { count: 0 }],
    ['{{count}} days', { count: 0 }],
    ['{{totalResults}} results', { count: 0, totalResults: 0 }],
    ['{{fmt}} cards', { count: 0, fmt: '0' }],
];

const inst = i18next.createInstance();
await inst.init({
    lng: 'en',
    fallbackLng: 'en',
    keySeparator: false,
    nsSeparator: false,
    returnEmptyString: false,
    interpolation: { escapeValue: false },
    resources: { en: { translation: Object.fromEntries(Object.entries(en).filter(([k]) => SUF.test(k))) } },
    initAsync: false,
});
for (const loc of locales) {
    inst.addResourceBundle(loc, 'translation', JSON.parse(readFileSync(join(localesDir, `${loc}.json`), 'utf8')), true, true);
}

for (const loc of ['en', ...locales]) {
    await inst.changeLanguage(loc);
    const faults = [];
    const shown = [];
    for (const [key, params] of SAMPLE) {
        if (!(`${key}_other` in en)) continue;
        for (const n of [1, 3, 5]) {
            const out = inst.t(key, { ...params, count: n, totalResults: n, fmt: String(n) });
            if (!out || /\{\{|_(one|few|many|other)$/.test(out)) faults.push(`${loc} ${key} n=${n} → ${JSON.stringify(out)}`);
            if (key === '{{count}} topics') shown.push(out);
        }
    }
    assert(faults.length === 0, `${loc}: every sampled count renders — ${shown.join(' · ')}`, faults);
}

process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
