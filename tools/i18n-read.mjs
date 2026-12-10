#!/usr/bin/env node
/**
 * Hand a locale to a reader, and take their corrections back.
 *
 *   node tools/i18n-read.mjs ko --export DIR          the sentences and the core words, in chunks
 *   node tools/i18n-read.mjs ko --export DIR --all    every entry
 *   node tools/i18n-read.mjs ko --import DIR          collect the corrections into a patch and a report
 *
 * Coverage says nothing about whether a locale reads well: a first pass gets
 * about one sentence in ten wrong (a wrong sense, the reader's gender assumed,
 * the other form of address), and only reading finds it. Short labels are
 * almost always right, so by default a reader gets the prose (a question, an
 * aside, an ellipsis, two sentences, or five words and more) and the few dozen
 * words the whole interface leans on (the navigation, the card ratings).
 *
 * `--export` writes `DIR/<code>/chunk-001.json`: the reading instructions,
 * this language's rules, and numbered items holding the English and the
 * current translation. A reader (a person, or an agent working through files)
 * writes `chunk-001.findings.json` beside it, naming only the items that need
 * a change: `{ "7": { "fix": "…", "kind": "meaning", "why": "…" } }`.
 *
 * `--import` checks every fix the way a translation is checked (its
 * placeholders must match the English) and writes `DIR/<code>/patch.json`,
 * the shape `tools/i18n-put.mjs` takes, and `DIR/<code>/report.md`, one line
 * per change with its reason. Nothing reaches the locale file until someone
 * has read the report and run i18n-put: a reader is sometimes wrong too.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANGUAGE_NAMES, ADDRESS } from './lib/localeRules.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const localesDir = resolve(here, '..', 'src', 'locales');
const argv = process.argv.slice(2);
// A flag with no value after it ("--import" last, or followed by another flag)
// reads as '', so the usage line shows instead of a flag taken for a folder.
const dirAfter = (flag) => {
    const i = argv.indexOf(flag);
    if (i < 0) return null;
    const v = argv[i + 1] || '';
    return v.startsWith('--') ? '' : v;
};
const EXPORT_DIR = dirAfter('--export');
const IMPORT_DIR = dirAfter('--import');
const codes = argv.filter((a, i) => !a.startsWith('--') && !['--export', '--import', '--size'].includes(argv[i - 1]));
if (!codes.length || (EXPORT_DIR === null) === (IMPORT_DIR === null) || EXPORT_DIR === '' || IMPORT_DIR === '') {
    console.error('usage: node tools/i18n-read.mjs <locale> [more…] (--export DIR [--all] [--size N] | --import DIR)');
    process.exit(2);
}
// Absent: 120. Given: a whole number of 1 or more, else the usage error
// ("--size Infinity" once wrote one chunk and reported none).
const SIZE_ARG = dirAfter('--size');
const SIZE = SIZE_ARG === null ? 120
    : /^\d+$/.test(SIZE_ARG) && Number.isSafeInteger(Number(SIZE_ARG)) && Number(SIZE_ARG) >= 1 ? Number(SIZE_ARG) : 0;
if (!SIZE) {
    console.error(`--size takes a whole number of 1 or more, not "${SIZE_ARG}"`);
    process.exit(2);
}

const en = JSON.parse(readFileSync(join(localesDir, 'en.json'), 'utf8'));
const placeholders = (s) => [...String(s).matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');

/** Text a reader reads as a sentence rather than a label. */
const isProse = (s) => /[?—…]|\.\.\./.test(s) || /[.!?]\s+\S/.test(s) || s.trim().split(/\s+/).length >= 5;

/** The words every screen leans on: wrong here is wrong everywhere. */
const CORE = ['Review', 'Overview', 'Flashcards', 'Flashcard', 'Card', 'Cards', 'Deck', 'Again', 'Hard', 'Good', 'Easy',
    'Mastery check', 'Prove it now', 'Proven', 'Mastered', 'Vault', 'Feed', 'Today', 'Atlas', 'Phase', 'Topic', 'Course',
    'Note', 'Lesson', 'Drill', 'Recall', 'Placement', 'Schedule', 'Calendar', 'Plan', 'Study', 'Assistant', 'Material',
    'Outline', 'Quiz', 'Mock exam', 'Library', 'Settings', 'Check', 'Explain'];

/** The English a locale key translates: a plural form reads its own English form. */
function englishOf(key) {
    if (key in en) return en[key];
    const m = /^(.*)_(zero|one|two|few|many|other)$/.exec(key);
    return m ? en[`${m[1]}_other`] ?? en[`${m[1]}_one`] ?? null : null;
}

const RULES = (lang, code) => `You are reading the ${lang} interface of Terramentor, a study app a person uses alone to learn anything: it plans a course of topics, teaches each in a short lesson, tests it with a mastery check, and schedules flashcard reviews so it is not forgotten.
Each item is one interface string: the English, and the ${lang} translation the app shows now. Read each translation the way a native ${lang} speaker would see it on screen, and report only the ones that need a change:
- meaning: it says something other than the English means here (a wrong sense of an ambiguous word, a step that sounds already done, a reversed meaning);
- term: an app word translated differently from how this file says it elsewhere, or as the wrong thing (a flashcard as a playing card, Review as a critique or as Overview, a vault as a bank vault);
- register: the reader addressed in a form the rules below exclude;
- gender: a wording that assumes the reader is a man or a woman, where a neutral one exists;
- grammar: a grammar, spelling, agreement or punctuation mistake;
- natural: correct but not what ${lang} software would say (word-for-word English, stiff, too long for a button);
- plural: a plural form that does not fit its count class.
Rules for ${lang}:${ADDRESS[code] ? ' ' + ADDRESS[code] : ''} Keep every {{placeholder}} exactly as it is. Keep product names (Terramentor, Anki, FSRS, Ollama, OpenRouter) as they are. A string that starts or ends with a space, a comma or a dash is a piece joined to other text: keep those edges.
Answer with a JSON object naming only the items that need a change, by number: { "7": { "fix": "<the whole corrected ${lang} string>", "kind": "<one of the kinds above>", "why": "<one short English sentence>" } }. An item that reads well is left out. If none needs a change, answer {}.`;

for (const code of codes) {
    const lang = LANGUAGE_NAMES[code] || code;
    const file = join(localesDir, `${code}.json`);
    if (!existsSync(file)) { console.error(`${code}: no ${file}`); process.exitCode = 1; continue; }
    const locale = JSON.parse(readFileSync(file, 'utf8'));
    const dir = join(EXPORT_DIR ?? IMPORT_DIR, code);

    if (EXPORT_DIR !== null) {
        // Findings are matched to their chunk by number: new chunks over old
        // findings would pair each finding with another string.
        if (existsSync(dir) && readdirSync(dir).length) { console.error(`${code}: ${dir} is not empty; export into an empty directory`); process.exitCode = 1; continue; }
        const items = Object.keys(locale).sort((a, b) => a.localeCompare(b, 'en'))
            .map((key) => ({ key, english: englishOf(key), translation: locale[key] }))
            .filter((it) => it.english !== null && (argv.includes('--all') || CORE.includes(it.key) || isProse(it.english)));
        // The core words first, so a reader settles them before the sentences that use them.
        items.sort((a, b) => (CORE.includes(b.key) ? 1 : 0) - (CORE.includes(a.key) ? 1 : 0));
        mkdirSync(dir, { recursive: true });
        for (let i = 0; i < items.length; i += SIZE) {
            const n = String(i / SIZE + 1).padStart(3, '0');
            const chunk = items.slice(i, i + SIZE).map((it, j) => ({ n: j + 1, ...it }));
            writeFileSync(join(dir, `chunk-${n}.json`), JSON.stringify({
                language: lang, code, instructions: RULES(lang, code), findingsFile: `chunk-${n}.findings.json`, items: chunk,
            }, null, 2) + '\n');
        }
        console.log(`${code}: ${items.length} entries to read in ${Math.ceil(items.length / SIZE)} chunks, written to ${dir}`);
        continue;
    }

    const chunks = existsSync(dir) ? readdirSync(dir).filter((f) => /^chunk-\d+\.json$/.test(f)).sort() : [];
    if (!chunks.length) { console.error(`${code}: no chunk files in ${dir}`); process.exitCode = 1; continue; }
    const patch = {}, lines = [], unread = [], refused = [];
    const kinds = {};
    for (const f of chunks) {
        const ff = join(dir, f.replace(/\.json$/, '.findings.json'));
        if (!existsSync(ff)) { unread.push(f); continue; }
        let findings;
        try { findings = JSON.parse(readFileSync(ff, 'utf8')); } catch (e) { console.log(`  ${f}: findings are not JSON (${e.message})`); unread.push(f); continue; }
        const { items } = JSON.parse(readFileSync(join(dir, f), 'utf8'));
        for (const [n, finding] of Object.entries(findings)) {
            const it = items[Number(n) - 1];
            const fix = typeof finding?.fix === 'string' ? finding.fix : '';
            if (!it || !fix.trim()) { refused.push(`${f} #${n}: no item or no fix`); continue; }
            // The locale moved on since the export: the finding is about text that is gone.
            if (locale[it.key] !== it.translation) { refused.push(`${f} #${n}: the entry changed since the export`); continue; }
            if (placeholders(fix) !== placeholders(it.english)) { refused.push(`${f} #${n}: the fix changes the placeholders`); continue; }
            if (fix === it.translation) continue;
            // A piece the code glues onto other text keeps the English edge spaces.
            patch[it.key] = it.english.match(/^\s*/)[0] + fix.trim() + it.english.match(/\s*$/)[0];
            const kind = String(finding.kind || 'other');
            kinds[kind] = (kinds[kind] || 0) + 1;
            lines.push(`- **${kind}** \`${it.key}\`\n  - was: ${it.translation}\n  - now: ${fix}\n  - why: ${finding.why || ''}`);
        }
    }
    writeFileSync(join(dir, 'patch.json'), JSON.stringify({ [code]: patch }, null, 2) + '\n');
    writeFileSync(join(dir, 'report.md'), `# ${lang}: ${lines.length} changes\n\n${Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join(' · ')}\n\n${lines.join('\n')}\n${refused.length ? `\n## Refused\n\n${refused.map((r) => `- ${r}`).join('\n')}\n` : ''}`);
    console.log(`${code}: ${lines.length} changes from ${chunks.length - unread.length}/${chunks.length} chunks (${Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join(', ')}); ${refused.length} refused; patch and report in ${dir}`);
}
