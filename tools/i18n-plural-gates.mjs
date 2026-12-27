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

/** Bases whose singular and plural are genuinely the same words in that language.
 *  The list is per language, read against that language's own grammar, never global.
 *  An entry is a prefix of the base; one ending in `$` is the whole base, for a
 *  short base that other keys start with ("{{count}} items" vs "{{count}} items added"). */
const SAME_BY_DESIGN = {
    // German: "Zeichen" does not change in the plural, nor does a participle
    // with no noun ("3 vom Server nicht angenommen").
    de: ['{{name}} —', '{{value}} chars', '{{value}} characters', 'Show them now anyway',
        '{{count}} not taken by the server'],
    es: ['{{name}} —'],
    // French: "cours" is the same word in the plural.
    fr: ['{{name}} —', '{{count}} courses'],
    // Italian nouns ending in a consonant are invariable (le flashcard), so the
    // loanword reads the same after 1 and after 3 — that is the language, not a lapse.
    it: ['{{name}} —', '{{count}} AI tasks', 'Attaching',
        'You reviewed {{count}} flashcards', 'Building from {{count}} files', 'The course is built from {{count}} files.',
        '{{count}} files'],
    // Dutch: a participle with no noun ("3 niet aangenomen door de server").
    nl: ['{{name}} —', '{{count}} occurrences', 'Show them now anyway',
        '{{count}} not taken by the server'],
    pl: ['{{name}} —', 'from {{count}} decks', 'Show them now anyway', 'and keep their'],
    pt: ['{{name}} —', 'Show them now anyway'],
    ru: ['{{name}} —', 'Show them now anyway', 'and keep their'],
    // Arabic avoids number agreement with a label ("العناصر المضافة: 3"), a "×" or a
    // count that sits beside another number, so these read the same for every count.
    ar: ['{{count}} items ', '{{count}} needs your choice', '{{date}}: {{done}} things done',
        '{{days}} days in a row', '{{fmt}} more come back', '{{n}} of the topic', '{{name}} —',
        '{{rows}} of {{max}} events', '{{times}} times', '{{value}} / {{value2}} cards met',
        '{{width}} × {{height}} pixels', 'A sitting of {{n}}', 'Busiest day',
        'Show them now anyway'],
    // Ukrainian neuters in -ання (завдання, читання, посилання, питання) are the same
    // word after 1 and after 3, so a flat pair there is the language, not a lapse.
    uk: ['{{name}} —', '{{count}} AI tasks', '{{count}} links resolved',
        '{{count}} links found', '{{label}}: {{count}} links found', 'Show them now anyway',
        'and keep their', '{{count}} questions', 'Added {{added}} readings', 'Describe {{pending}} pictures',
        'Plus {{ghostCorrect}}', 'reviews due in the next', 'Added {{count}} readings',
        'Generate {{count}} questions'],
    // English: the first sentence reads its numbers out of two placeholders
    // that are formatted before they get here, so no noun follows the count.
    // "Could not be read" and "not taken" carry no noun and no verb that
    // agrees with the count.
    en: ['{{name}} —', '{{count}} could not be read', '{{count}} not taken by the server'],
};

// The `{{x}} noun` keys that carry plural forms. Flat by the same
// rules: German "Zeichen", "Links", "Mal" and "-fache" do not inflect; French
// "cours" is the same word in the plural; "симв.", "с"
// and "s" are abbreviations; Italian loanwords (file, pixel, frame) and Dutch
// "links"/"keer" are invariable; Ukrainian -ання neuters as above; and a
// sentence whose noun sits beside a DIFFERENT number than the one counted
// (French "{{rows}} événements sur {{max}}", Russian "из {{n}} вопросов от
// {{bank}}"), or that avoids agreement with a colon ("выполнено дел: 3"),
// reads the same for every count by construction.
const SAME_SINCE_PLURAL_SWEEP = {
    de: [
        '{{resourceCount}} links', '{{times}} times', '{{totalResources}} links',
        '{{width}} × {{height}} pixels',
        'It moved on {{count}} times',
        // The server's refusals (2026-11-21): "Zeichen" again.
        'At most {{count}} characters', 'New password must be at least', 'Password must be at least',
        // The 2026-12 read: "Kapitel", "Vorkommen" and "Zeichen" do not inflect; "-mal" is an adverb.
        '{{count}} chapters', '{{count}} occurrences', 'Longer than {{count}} characters', 'Read it first ({{fmt}} characters)',
        'listed documents {{count}} times', 'looked through your past answers {{count}} times'],
    fr: ['{{rows}} of {{max}} events', '{{times}} times',
        'Writing search words for {{count}} courses',
        // "mois" is the same word in the plural.
        '{{count}} months',
        // "fois" is the same word in the plural.
        'listed documents {{count}} times'],
    it: ['{{width}} × {{height}} pixels', 'Add {{length}} files', 'One loop,',
        'A message may carry at most', 'Attach at most', 'Reading {{count}} files'],
    nl: ['{{resourceCount}} links', '{{times}} times', '{{totalResources}} links', 'It moved on {{count}} times',
        // "uur" and "jaar" after a number stay singular: "3 uur", "2 jaar".
        '{{count}} hours or less', '{{count}} years'],
    // Polish "z {{count}} części": "części" is the genitive singular and plural alike.
    pl: ['{{seconds}} seconds', 'You reviewed all {{length}} flashcards', '{{read}} of {{count}} parts read',
        // "{{times}}× standardowej prędkości": the sign, not a counted noun.
        '{{times}} times the standard speed'],
    ru: ['{{date}}: {{done}} things done', '{{n}} projects scheduled', '{{seconds}} seconds',
        'A sitting of {{n}}', 'Busiest day',
        'You reviewed all {{length}} flashcards'],
    uk: ['{{date}}: {{done}} things done', '{{length}} questions', '{{resourceCount}} links', '{{round}}% recalled over',
        '{{seconds}} seconds', '{{totalResources}} links', 'A sitting of {{n}}', 'Busiest day', 'Each row is a band',
        'Predicted {{p}}%', 'You reviewed all {{length}} flashcards', 'Needs at least {{count}} day-level reviews',
        // "завдання", "питання": -ння neuters again.
        'read about {{count}} settings',
        '{{count}} items$', 'feed questions'],
    // Czech: no noun agrees with the count: an impersonal verb, a verb that is
    // one form for one and many ("vrátí"), or a count after a colon.
    cs: ['{{count}} could not be read', '{{count}} kept, because you studied or edited them',
        '{{count}} not taken by the server', '{{fmt}} more come back after that.'],
    // Hebrew "פי 3": a multiplier, not a counted noun; the button names no noun.
    he: ['{{times}} times the standard speed', 'Show them now anyway'],
    // Romanian: a present-tense verb is the same for one and for many
    // ("necesită", "așteaptă"), and no noun follows the count.
    ro: ['{{count}} needs your choice', '{{count}} wait for room in your account', '{{count}} wait for room on the server'],
    // Swedish: a verb is one form for one and for many (är, kunde, kräver,
    // väntar, kommer, har), and no noun follows the count.
    sv: ['{{count}} are a kind of file that does not sync', '{{count}} could not be read', '{{count}} needs your choice',
        '{{count}} not taken by the server', '{{count}} wait for room in your account', '{{count}} wait for room on the server',
        '{{fmt}} more come back after that.'],
};
for (const [loc, list] of Object.entries(SAME_SINCE_PLURAL_SWEEP)) SAME_BY_DESIGN[loc] = [...(SAME_BY_DESIGN[loc] || []), ...list];

/** Counts that name no noun ("3 due", "2 not answered"), and sentences written as
 *  a label ("Bez odpowiedzi: 3"): each was read in its own language, and the words
 *  do not change with the number there. A language where they do (es "vista",
 *  "vistas") is not listed for that key, so it stays checked. */
const NO_NOUN_AFTER_THE_COUNT = {
    ar: [
        '· {{fmt}} due$', '· {{fmt}} met so far$', '· {{fmt}} met today$', '{{itemsDoneToday}} done$',
        '{{marks}} marked$', '{{n}} not answered$', '{{photos}} found$',
        '{{ready}} of {{count}} lessons ready. Now: “{{title}}”$', '• {{removed}} deleted$',
        '• {{skipped}} skipped$', 'Only the {{length}} I missed$',
        'Studied on {{studyDays}} of {{days}} days.$', 'Studied on every one of {{days}} days.$',
        'You would need {{after}} new cards a week. In your best weeks you did {{best}}.$',
        'You would need {{after}} topics a week. In your best weeks you did {{best}}.$',
    ],
    cs: [
        '· {{error}} failed$', '· {{fmt}} due$', '· {{fmt}} met so far$', '· {{fmt}} met today$',
        '· {{skipped}} already covered$', '{{attempts}} on {{topics}} topics$',
        '{{itemsDoneToday}} done$', '{{n}} not answered$', '{{photos}} found$', '{{proven}} proven$',
        '{{predicted}} day-level reviews available to fit on.$',
        '{{ready}} of {{count}} lessons ready. Now: “{{title}}”$',
        '{{undated}} proven with no date, so not on the path$', '{{untouched}} not started$',
        'Only the {{length}} I missed$', 'Pass at {{pass}}, which is {{points}} points.$',
        'You would need {{after}} new cards a week. In your best weeks you did {{best}}.$',
        'You would need {{after}} topics a week. In your best weeks you did {{best}}.$',
    ],
    de: [
        '· {{error}} failed$', '· {{fmt}} due$', '· {{fmt}} met so far$', '· {{fmt}} met today$',
        '· {{proven}} proven$', '· {{skipped}} already covered$', '{{itemsDoneToday}} done$',
        '{{marks}} marked$', '{{n}} not answered$', '{{photos}} found$', '{{proven}} proven$',
        '{{undated}} proven with no date, so not on the path$', '{{untouched}} not started$',
        '• {{removed}} deleted$', '• {{skipped}} skipped$',
    ],
    en: [
        '· {{error}} failed$', '· {{fmt}} due$', '· {{fmt}} met so far$', '· {{fmt}} met today$',
        '· {{proven}} proven$', '· {{skipped}} already covered$', '{{itemsDoneToday}} done$',
        '{{marks}} marked$', '{{n}} not answered$', '{{photos}} found$', '{{proven}} proven$',
        '{{undated}} proven with no date, so not on the path$', '{{untouched}} not started$',
        '• {{removed}} deleted$', '• {{skipped}} skipped$', 'Only the {{length}} I missed$',
    ],
    es: [
        '· {{error}} failed$', '· {{fmt}} due$', '{{n}} not answered$', '{{untouched}} not started$',
    ],
    fr: [
        '· {{error}} failed$', '· {{fmt}} due$', '{{n}} not answered$',
    ],
    he: [
        '· {{fmt}} due$', '{{n}} not answered$', 'Only the {{length}} I missed$',
    ],
    it: [
        '· {{fmt}} due$', '{{n}} not answered$',
    ],
    nl: [
        '· {{error}} failed$', '· {{fmt}} due$', '· {{fmt}} met so far$', '· {{fmt}} met today$',
        '· {{proven}} proven$', '· {{skipped}} already covered$', '{{itemsDoneToday}} done$',
        '{{marks}} marked$', '{{n}} not answered$', '{{photos}} found$', '{{proven}} proven$',
        '{{undated}} proven with no date, so not on the path$', '{{untouched}} not started$',
        '• {{removed}} deleted$', '• {{skipped}} skipped$',
    ],
    pl: [
        '· {{error}} failed$', '· {{fmt}} due$', '· {{fmt}} met so far$', '· {{fmt}} met today$',
        '{{earned}} of {{total}} points$', '{{itemsDoneToday}} done$', '{{n}} not answered$',
        '{{photos}} found$', '{{predicted}} day-level reviews available to fit on.$',
        '{{proven}} proven$', '{{ready}} of {{count}} lessons ready. Now: “{{title}}”$',
        '{{undated}} proven with no date, so not on the path$', '{{untouched}} not started$',
        'At most {{max}} topics at a time. Make the rest afterwards.$', 'Only the {{length}} I missed$',
        'Pass at {{pass}}, which is {{points}} points.$', 'Studied on {{studyDays}} of {{days}} days.$',
        'Studied on every one of {{days}} days.$',
        'The parts add up to {{count}} points, but the paper prints {{printed}}$',
        'You would need {{after}} new cards a week. In your best weeks you did {{best}}.$',
        'You would need {{after}} topics a week. In your best weeks you did {{best}}.$',
    ],
    pt: [
        '· {{error}} failed$', '· {{fmt}} due$', '{{n}} not answered$',
    ],
    ro: [
        '· {{fmt}} due$', '{{n}} not answered$', 'Studied on {{studyDays}} of {{days}} days.$',
    ],
    ru: [
        '· {{error}} failed$', '· {{fmt}} due$', '· {{skipped}} already covered$',
        '{{attempts}} on {{topics}} topics$', '{{itemsDoneToday}} done$', '{{n}} not answered$',
        '{{photos}} found$', '{{predicted}} day-level reviews available to fit on.$',
        '{{proven}} proven$', '{{ready}} of {{count}} lessons ready. Now: “{{title}}”$',
        '{{untouched}} not started$', 'Only the {{length}} I missed$',
        'Studied on {{studyDays}} of {{days}} days.$', 'Studied on every one of {{days}} days.$',
        'The parts add up to {{count}} points, but the paper prints {{printed}}$',
        'You would need {{after}} new cards a week. In your best weeks you did {{best}}.$',
        'You would need {{after}} topics a week. In your best weeks you did {{best}}.$',
    ],
    sv: [
        '· {{error}} failed$', '· {{fmt}} due$',
    ],
    uk: [
        '· {{error}} failed$', '· {{fmt}} due$', '· {{skipped}} already covered$',
        '{{attempts}} on {{topics}} topics$', '{{itemsDoneToday}} done$', '{{n}} not answered$',
        '{{photos}} found$', '{{predicted}} day-level reviews available to fit on.$',
        '{{proven}} proven$', '{{ready}} of {{count}} lessons ready. Now: “{{title}}”$',
        '{{total}} reviews due in the next {{length}} days, and {{beyond}} after that.$',
        '{{total}} reviews due in the next {{length}} days.$', '{{untouched}} not started$',
        'Needs {{minReviews}} day-level reviews to fit on — you have {{predicted}}. Keep reviewing.$',
        'Only the {{length}} I missed$', 'Studied on {{studyDays}} of {{days}} days.$',
        'Studied on every one of {{days}} days.$',
        'The parts add up to {{count}} points, but the paper prints {{printed}}$',
        'You would need {{after}} new cards a week. In your best weeks you did {{best}}.$',
        'You would need {{after}} topics a week. In your best weeks you did {{best}}.$',
    ],
};
for (const [loc, list] of Object.entries(NO_NOUN_AFTER_THE_COUNT)) SAME_BY_DESIGN[loc] = [...(SAME_BY_DESIGN[loc] || []), ...list];

/** Words that are the same after 1 and after 3 in that language, so a flat
 *  pair whose translation counts one of them is the language, not a lapse. Only
 *  right after the number: "listade dokument {{count}} gång" counts "gång".
 *  Swedish neuters ending in a consonant take no plural ending (ett kort, tre
 *  kort); Czech "sekce", "konverzace" and the -ní neuters (opakování, hlášení,
 *  vydání) read the same in the singular and the plural, as do "starší", the
 *  multiplier "×" and the adverb "-krát" ("3krát"). */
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
