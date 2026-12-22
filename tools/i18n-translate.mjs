#!/usr/bin/env node
/**
 * Fill the gaps in a locale file with a model — any OpenAI-compatible endpoint
 * you name.
 *
 *   node tools/i18n-translate.mjs nl                 translate what nl.json is missing
 *   node tools/i18n-translate.mjs nl de fr --all     every locale named, all missing keys
 *   node tools/i18n-translate.mjs nl --redo          re-translate everything (a second opinion)
 *   node tools/i18n-translate.mjs nl --dry           show the batches, call nothing
 *   node tools/i18n-translate.mjs ko --export DIR    write the batches to DIR/ko/, call nothing
 *   node tools/i18n-translate.mjs ko --import DIR    read DIR/ko/*.answer.json back in
 *
 * Endpoint: AI_BASE_URL (the `/v1` root) and AI_MODEL are required, AI_API_KEY
 * (or OPENAI_API_KEY) is optional; they are the same variables the app reads.
 * There is no default: a run bills whoever owns the endpoint, so it has to be
 * named. `--dry`, `--export` and `--import` call nothing and need neither.
 *
 * `--export` is for a translator that is not an endpoint: a person, or an
 * agent working through files. Each batch becomes `batch-001.json` holding the
 * exact instructions and numbered strings a model would be sent, and the
 * answer goes beside it as `batch-001.answer.json`, `{ "1": "…", … }`.
 * `--import` reads every answer back through the same guards as a model's
 * reply, so a dropped placeholder or an echoed sentence stays missing either
 * way. The batch file names its keys, so a batch answered after en.json moved
 * on still lands on the right ones; a key no longer wanted is skipped.
 *
 * What it guards, because a model translating 1,600 strings gets a few wrong in
 * the same three ways every time: a `{{placeholder}}` dropped or renamed (the
 * app would print `{{count}}` literally — rejected, retried once, then left
 * missing, which tools/i18n-gates.mjs fails on until someone writes it by
 * hand); a key answered that was never asked (ignored). A value the model
 * returns unchanged is written (a word both languages share is still a
 * translation); the gates' coverage table counts it as identical. Every
 * batch is written as it lands, so an interrupted run keeps its progress.
 *
 * This is a FIRST PASS. Native speakers correct it in place — `en.json` is the
 * list, the locale file is theirs — and tools/i18n-gates.mjs keeps the
 * placeholders honest whoever edits it.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pluralCategories } from './lib/i18nKeys.mjs';
import { serialiseLike } from './lib/localeJson.mjs';
import { LANGUAGE_NAMES, ADDRESS, WRONG_REGISTER } from './lib/localeRules.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const localesDir = resolve(here, '..', 'src', 'locales');

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith('--')));
// --export and --import take a directory after them; it is not a locale code.
// A flag with no folder after it ("--export" last, or followed by another flag)
// reads as '', so the usage line shows instead of a flag taken for a folder.
const dirFlag = (name) => {
    const i = argv.indexOf(name);
    if (i < 0) return null;
    const v = argv[i + 1] || '';
    return v.startsWith('--') ? '' : v;
};
const EXPORT_DIR = dirFlag('--export');
const IMPORT_DIR = dirFlag('--import');
if (EXPORT_DIR === '' || IMPORT_DIR === '') { console.error('--export and --import need a directory after them'); process.exit(2); }
const codes = argv.filter((a, i) => !a.startsWith('--') && !['--export', '--import'].includes(argv[i - 1]));
if (!codes.length) { console.error('usage: node tools/i18n-translate.mjs <locale> [more…] [--redo] [--dry] [--export DIR | --import DIR]'); process.exit(2); }

const BASE_URL = (process.env.AI_BASE_URL || '').trim().replace(/\/$/, '');
const MODEL = (process.env.AI_MODEL || '').trim();
const CALLS_NOTHING = flags.has('--dry') || EXPORT_DIR !== null || IMPORT_DIR !== null;
if (!CALLS_NOTHING && (!BASE_URL || !MODEL)) {
    const missing = [!BASE_URL && 'AI_BASE_URL', !MODEL && 'AI_MODEL'].filter(Boolean).join(' and ');
    console.error(`${missing} ${missing.includes(' and ') ? 'are' : 'is'} not set. Name the endpoint and the model to translate with:\n` +
        '  AI_BASE_URL   the OpenAI-compatible /v1 root, e.g. https://openrouter.ai/api/v1 or http://127.0.0.1:11434/v1\n' +
        '  AI_MODEL      a model id that endpoint serves\n' +
        '  AI_API_KEY    the key, if the endpoint needs one (optional)\n' +
        'Or pass --dry to see the batches without calling anything.');
    process.exit(2);
}
const API_KEY = process.env.AI_API_KEY || process.env.OPENAI_API_KEY || '';
const BATCH = Number(process.env.I18N_BATCH || 40);

const placeholders = (s) => [...String(s).matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');

const en = JSON.parse(readFileSync(join(localesDir, 'en.json'), 'utf8'));

/** The keys a locale needs: singular keys as-is, plural keys once per category
 *  the language distinguishes, each carrying the English form to translate. */
function wanted(code) {
    const cats = pluralCategories(code);
    const out = [];
    for (const [key, english] of Object.entries(en)) {
        const m = /^(.*)_(one|other)$/.exec(key);
        // `New_course`: "New", said of a course, so the word takes that noun's form.
        if (!m) { out.push({ key, english, plural: null, of: key.startsWith(`${english}_`) ? key.slice(english.length + 1) : null }); continue; }
        if (m[2] !== 'other') continue;                         // handle each plural key once, from its _other form
        for (const c of cats) out.push({ key: `${m[1]}_${c}`, english: c === 'one' ? (en[`${m[1]}_one`] ?? english) : english, plural: c });
    }
    return out;
}

const SYSTEM = (lang, code) => `You translate the user interface of a study app (flashcards, lessons, schedules, a curriculum "project", an AI tutor) from English into ${lang}.
Rules:
- Return ONLY a JSON object mapping each input id to its translation. No commentary, no markdown fence.
- Keep every {{placeholder}} exactly as written — same name, same braces. They are substituted at runtime.
- Keep product/technical names untranslated: Terramentor, Ollama, Anki, FSRS, Docker, OpenAI, API, PDF, URL, JSON, Tailscale, llama.cpp, LM Studio, OpenRouter, SearXNG, mastery check.
- Keep markdown, "…" ellipses, "·" separators and keyboard names (Esc, Enter, Space) as they are.
- Match the register: short imperative labels stay short; a hint stays one sentence.
${ADDRESS[code] ? '- ' + ADDRESS[code] : ''}
- Never assume the reader is a man. Where ${lang} marks gender on a word that refers to the reader — a past tense, a participle, an adjective, "yourself" — pick a wording that works for anyone: an impersonal or passive form, a noun, a present tense. "Got it, continue" is "Ясно, продолжить", not "Понял, продолжить"; "You proved this" is "Potwierdzone", not "Udowodniłeś to". Never write a "(a)" or a slash to cover both.
- "plural: one" means the text for exactly one item; "plural: few/many/other" the form for that count class in ${lang}.
- If an English string is untranslatable or already correct in ${lang}, return it unchanged.`;

/** What one batch asks: the same words whether they go to an endpoint or into a file. */
function prompt(lang, code, items) {
    const list = items.map((it, i) => `${i + 1}. ${JSON.stringify(it.english)}${it.plural ? `  (plural: ${it.plural})` : ''}${it.of ? `  (said of: ${it.of})` : ''}`).join('\n');
    return {
        system: SYSTEM(lang, code),
        user: `Translate these ${items.length} strings into ${lang}. Answer with a JSON object whose keys are the numbers "1".."${items.length}".\n\n${list}`,
    };
}

async function callModel(lang, code, items) {
    const { system, user } = prompt(lang, code, items);
    const body = {
        model: MODEL,
        temperature: 0.2,
        messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
        ],
        response_format: { type: 'json_object' },
        // "Do not think about it" has two dialects and this needs both. The
        // first is what a local llama.cpp / vLLM understands; a router ignores
        // it completely and the model reasons at full length instead — which on
        // a batch of forty strings is thousands of tokens of invisible text
        // before the first character of the answer; a batch can fail to return
        // at all, against ~20s with the budget named.
        // Asking for `low` rather than off because some endpoints refuse to
        // disable reasoning outright (HTTP 400), and translation is not the job
        // that needs it anyway.
        chat_template_kwargs: { enable_thinking: false },
        reasoning: { effort: 'low' },
    };
    // A batch that hangs is worse than a batch that fails: the run stops with no
    // error and no progress, and the only symptom is a log that stopped growing.
    const res = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(API_KEY ? { Authorization: `Bearer ${API_KEY}` } : {}) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(Number(process.env.I18N_TIMEOUT_MS || 180000)),
    });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    let text = data.choices?.[0]?.message?.content || '';
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    const start = text.indexOf('{'), end = text.lastIndexOf('}');
    if (start < 0 || end < 0) throw new Error(`no JSON in reply: ${text.slice(0, 120)}`);
    return JSON.parse(text.slice(start, end + 1));
}

for (const code of codes) {
    const lang = LANGUAGE_NAMES[code] || code;
    const file = join(localesDir, `${code}.json`);
    const raw = existsSync(file) ? readFileSync(file, 'utf8') : '';
    // --redo re-translates every key on export; an import always starts from
    // the file, so the answers replace entries and never empty the rest.
    const current = raw && (IMPORT_DIR !== null || !flags.has('--redo')) ? JSON.parse(raw) : {};
    // A key the source no longer uses (an English string was reworded) is dropped
    // on the way in, so this run never writes it back and the gate stays green.
    const allowed = new Set(wanted(code).map((it) => it.key));
    for (const k of Object.keys(current)) if (!allowed.has(k)) delete current[k];
    // --register re-translates the entries that drifted to the other form of
    // address instead of the ones that are missing. A whole-file --redo would
    // throw away every correct translation to fix a tenth of them.
    const todo = flags.has('--register')
        ? wanted(code).filter((it) => WRONG_REGISTER[code]?.test(current[it.key] ?? ''))
        : wanted(code).filter((it) => !(it.key in current));
    // Replaced only by an answer that passes: one rejected or never answered
    // keeps its old wording (which the register gate still names), never a hole.
    const replaceable = new Set(flags.has('--register') ? todo.map((it) => it.key) : []);
    const stats = { rejected: 0, unchanged: 0, echoed: 0 };
    if (IMPORT_DIR !== null) {
        const dir = join(IMPORT_DIR, code);
        const batches = existsSync(dir) ? readdirSync(dir).filter((f) => /^batch-\d+\.json$/.test(f)).sort() : [];
        if (!batches.length) { console.error(`${code}: no batch files in ${dir}`); process.exitCode = 1; continue; }
        const unanswered = [];
        for (const f of batches) {
            const answerFile = join(dir, f.replace(/\.json$/, '.answer.json'));
            if (!existsSync(answerFile)) { unanswered.push(f); continue; }
            const { items } = JSON.parse(readFileSync(join(dir, f), 'utf8'));
            let answers;
            try { answers = JSON.parse(readFileSync(answerFile, 'utf8')); } catch (e) {
                console.log(`  ${f}: answer is not JSON (${e.message})`); unanswered.push(f); continue;
            }
            // A batch exported before en.json changed may name a key that is no
            // longer wanted, or one already written since: both are skipped.
            const fresh = items.map((it, j) => ({ ...it, answer: answers[String(j + 1)] }))
                .filter((it) => allowed.has(it.key) && (flags.has('--redo') || replaceable.has(it.key) || !(it.key in current)));
            accept(fresh, Object.fromEntries(fresh.map((it, j) => [String(j + 1), it.answer])), current, stats);
        }
        // --dry reports what an import would do and writes nothing.
        if (!flags.has('--dry')) writeFileSync(file, serialiseLike(current, raw));
        const left = wanted(code).filter((it) => !(it.key in current)).length;
        console.log(`${code}: ${Object.keys(current).length} entries now, ${left} still missing; ${batches.length - unanswered.length}/${batches.length} batches answered${unanswered.length ? ` (unanswered: ${unanswered.slice(0, 5).join(', ')}${unanswered.length > 5 ? ', …' : ''})` : ''}; ${stats.rejected} rejected (placeholder or empty), ${stats.echoed} sentences sent back in English, ${stats.unchanged} short ones kept identical to the English`);
        continue;
    }
    console.log(`${code} (${lang}): ${Object.keys(current).length} present, ${todo.length} to translate, ${Math.ceil(todo.length / BATCH)} batches`);
    if (flags.has('--dry')) continue;
    if (EXPORT_DIR !== null) {
        const dir = join(EXPORT_DIR, code);
        // Answers are matched to their batch by number, so writing new batches
        // over old answers would pair each answer with someone else's strings.
        if (existsSync(dir) && readdirSync(dir).length) { console.error(`${code}: ${dir} is not empty; export into an empty directory`); process.exitCode = 1; continue; }
        mkdirSync(dir, { recursive: true });
        for (let i = 0; i < todo.length; i += BATCH) {
            const items = todo.slice(i, i + BATCH);
            const n = String(i / BATCH + 1).padStart(3, '0');
            const { system, user } = prompt(lang, code, items);
            writeFileSync(join(dir, `batch-${n}.json`), JSON.stringify({
                language: lang, code, instructions: system, task: user,
                answerFile: `batch-${n}.answer.json`, items,
            }, null, 2) + '\n');
        }
        console.log(`  wrote ${Math.ceil(todo.length / BATCH)} batch files to ${dir}; answer each as batch-NNN.answer.json, then --import`);
        continue;
    }
    for (let i = 0; i < todo.length; i += BATCH) {
        const items = todo.slice(i, i + BATCH);
        let answers = null;
        for (let attempt = 1; attempt <= 2 && !answers; attempt++) {
            try { answers = await callModel(lang, code, items); } catch (e) {
                console.log(`  batch ${i / BATCH + 1}: ${e.message} (attempt ${attempt})`);
                if (attempt === 2) answers = {};
            }
        }
        accept(items, answers, current, stats);
        writeFileSync(file, serialiseLike(current, raw));
        process.stdout.write(`  ${Math.min(i + BATCH, todo.length)}/${todo.length}\r`);
    }
    console.log(`\n${code}: ${Object.keys(current).length} entries now; ${stats.rejected} rejected (placeholder or empty) and ${stats.echoed} sentences sent back in English: still missing, write them by hand; ${stats.unchanged} short ones kept identical to the English`);
}

/** Keep the answers that pass, whoever wrote them: a model's reply or an answer file. */
function accept(items, answers, current, stats) {
    for (let j = 0; j < items.length; j++) {
        const it = items[j];
        const v = answers[String(j + 1)];
        if (typeof v !== 'string' || !v.trim()) { stats.rejected++; continue; }
        if (placeholders(v) !== placeholders(it.english)) { stats.rejected++; continue; }
        // A name or a word or two may read the same in both languages; a
        // sentence sent back unchanged is an echo, so it stays missing and
        // the gate names it.
        if (v.trim() === it.english.trim()) {
            if (proseWords(it.english) > 2) { stats.echoed++; continue; }
            stats.unchanged++;
        }
        // A piece the code glues onto other text (" — stopped early") keeps
        // the English's edge spaces, or the two run together on screen.
        current[it.key] = it.english.match(/^\s*/)[0] + v.trim() + it.english.match(/\s*$/)[0];
    }
}

/** Words a reader would read in a string: not a {{placeholder}}, not a quoted
 *  JSON key in a format example (`{ "nodes": [ … ] }` stays as it is in every
 *  language), not a unit like `px`. A name with no space in it
 *  (`nomic-embed-text`) is one word. */
function proseWords(s) {
    const text = String(s).replace(/\{\{[^}]*\}\}/g, ' ').replace(/"[^"]*"\s*:/g, ' ');
    if (!/\s/.test(text.trim())) return 1;
    return (text.match(/\p{L}{2,}/gu) || []).filter((w) => !/^(px|KB|MB|GB|ms|fps)$/.test(w)).length;
}
