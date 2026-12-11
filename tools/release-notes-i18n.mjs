#!/usr/bin/env node
/**
 * A release's notes in every interface language, written into the release
 * body while the release is built:
 *
 *   node tools/release-notes-i18n.mjs --notes release-notes.md --channel nightly|stable [--dry]
 *
 * Reads the lines the app will show (`releaseNote` in server/version.js, the
 * same parser the update window uses), makes ONE model call that words each
 * line for a learner, marks it big (always shown) or small (folded under a
 * count) and translates it into every language in src/locales/,
 * checks the answer, and appends it to the notes file as the HTML comment
 * `notesI18nBlock` writes (invisible on the release page). The app then shows
 * the learner's language and falls back to English for anything missing.
 *
 * It never stops a release: no key, a failed call or an unusable answer
 * leaves the notes file as it was (English only) and exits 0. A language
 * whose lines fail a check is left out whole, so a list never mixes two
 * languages. `--dry` prints the block instead of writing it.
 *
 * Needs ANTHROPIC_API_KEY. Model and price: Sonnet 5.5 at low effort, into
 * nineteen languages: USD 0.05 and 20 s for a five-line nightly, 0.13 for
 * 1.8.0's nine long lines, 0.20 and 2 minutes for 32 lines (measured
 * 11 Dec 2026).
 */
import { readFileSync, writeFileSync, readdirSync, renameSync, appendFileSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseNote, notesI18nBlock, readNotesI18n, NOTES_ITEMS } from '../server/version.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const MODEL = process.env.NOTES_I18N_MODEL || 'claude-sonnet-5-5';
const TIMEOUT_MS = 4 * 60 * 1000;
/** A second call needs about this long: 20 s for five lines, 120 s for 32 (measured 11 Dec 2026). */
const RETRY_ROOM_MS = 90 * 1000;
/** As many lines as the app keeps of a release, so none it lists is untranslated. */
const MAX_LINES = NOTES_ITEMS;
/** The app's own cap on a line (`NOTE_ITEM_CHARS` in server/version.js). */
const MAX_CHARS = 480;
/** GitHub refuses a release body over 125,000 characters; the block is left
 *  out rather than let a long changelog fail the release's draft step. */
const MAX_BODY = 110_000;

/** Interface strings shown to the model beside the lines, in each language:
 *  the app's own words for its parts and its way of addressing the learner,
 *  so a note says "карточка" where the app says "карточка". Only keys every
 *  locale has are sent. */
const GLOSSARY_KEYS = [
    'Today', 'Study', 'Courses', 'Course', 'Topics', 'Lesson', 'Cards', 'Flashcards', 'Deck', 'Feed', 'Review',
    'Quiz', 'Mastery check', 'Partly right', 'Assistant', 'Explain', 'Apply', 'Undo', 'Atlas', 'Photos',
    'Settings', 'Language', 'Download', 'Restart to update', 'Add card', 'Add topic', 'Add a course',
    'Already one of your cards', 'A card needs both sides', 'Add your first topic to get started',
];

export function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--dry') out.dry = true;
        else if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
    }
    return out;
}

/** The lines to translate, as the app reads them: the headline (a stable
 *  release) and every listed line. */
export function sourceLines(body, channel) {
    const note = releaseNote({ body, prerelease: channel !== 'stable' }, { cap: Infinity });
    return [...(note.title ? [note.title] : []), ...note.items].slice(0, MAX_LINES);
}

export function localeTable(dir = join(root, 'src', 'locales')) {
    const langs = {};
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
        langs[basename(file, '.json')] = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    }
    return langs;
}

export function prompt(lines, locales, channel) {
    const codes = Object.keys(locales).filter((c) => c !== 'en');
    const keys = GLOSSARY_KEYS.filter((k) => Object.values(locales).every((l) => typeof l[k] === 'string' && l[k]));
    const glossary = codes.map((c) => `${c}: ${keys.map((k) => `${k} = ${locales[c][k]}`).join(' | ')}`).join('\n');
    const mayDrop = channel !== 'stable';
    const system = [
        'You write the "what\'s new" list of Terramentor, a study app, in every language its interface has.',
        'Each input line is one change, as the developers titled it. For each line:',
        mayDrop
            ? '1. "en": the line as a learner reads it in the app\'s update window: plain words saying what changes for them, short, no jargon. A line that already says that stays word for word.'
            : '1. "en": the line word for word; it was written for learners.',
        mayDrop
            ? '2. "drop": true only when the change cannot be seen or felt by someone using the app (build, tests, CI, release tooling, code clean-up, documentation, dependency or version pins). Anything a learner could notice keeps drop false. When unsure, false. A dropped line needs no "en" or language keys.'
            : '2. "drop": always false.',
        `3. One key per language code (${codes.join(', ')}): your "en" line translated, natural and short, in the register the app uses with its learner (follow the interface strings below for the words for its parts and for how it addresses the learner, formal or informal). A statement of what changed, never an order to the reader.`,
        '4. "size": "big" for a change a learner would notice or want to know about while studying: something new they can do, a change in how courses, lessons, cards, quizzes, the assistant or their progress work, a fix to one of those, or a new language the app speaks. "small" for everything else a learner could still notice: looks, wording, layout, speed, the window, installing and starting the app, settings, and fixes for rare situations. The window always shows the big ones and folds the small ones under a count, so a learner should be able to read the big ones in a minute.',
        'Keep product and language names, numbers and anything in backticks as they are. No links, no markdown, one line each.',
        'Reply with ONE JSON object and nothing else: {"lines":[{"en":"...","drop":false,"size":"big",' + codes.map((c) => `"${c}":"..."`).join(',') + '}, ...]}, one entry per input line, in order.',
        '',
        'Interface strings per language (English = translation):',
        glossary,
    ].join('\n');
    const user = `Lines (${lines.length}):\n${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}`;
    return { system, user, codes };
}

/** The first whole JSON object in a model reply: a fence or a remark before
 *  or after it is ignored (a real run added a second line after the object). */
export function readJson(text) {
    const s = String(text);
    const start = s.indexOf('{');
    if (start < 0) throw new Error('no JSON object in the answer');
    let depth = 0;
    let inString = false;
    for (let i = start; i < s.length; i++) {
        const ch = s[i];
        if (inString) {
            if (ch === '\\') i++;
            else if (ch === '"') inString = false;
        } else if (ch === '"') inString = true;
        else if (ch === '{') depth++;
        else if (ch === '}' && --depth === 0) return JSON.parse(s.slice(start, i + 1));
    }
    throw new Error('the JSON object in the answer is not closed');
}

// `<` and `>` are fine ("Rename a -> b", "`<dialog>`"): the block escapes them
// and the app shows a line as text.
const badLine = (v) => typeof v !== 'string' || !v.trim() || v.length > MAX_CHARS || /[\r\n]|https?:|\]\(/.test(v);

/**
 * The block's lines from a model answer, or null when nothing usable came
 * back. The answer must have one entry per line; a language with any bad
 * line is left out whole; an unusable "en" keeps the line as written. A
 * release where every line would be dropped keeps them all. A line's size
 * is kept when it is "big" or "small"; any other answer leaves it unsized,
 * which the app shows as big, so a slip of the model can only show a line,
 * never fold it; the summary counts those lines.
 */
export function checkAnswer(answer, lines, codes, channel) {
    const list = answer?.lines;
    if (!Array.isArray(list) || list.length !== lines.length) return { lines: null, problems: [`expected ${lines.length} lines, got ${Array.isArray(list) ? list.length : 'none'}`] };
    const problems = [];
    // A dropped line is not shown in any language, so it needs no wording.
    const allDropped = list.every((e) => e?.drop === true);
    const dropped = (i) => channel !== 'stable' && !allDropped && list[i]?.drop === true;
    // A stable release's notes are written by hand: its English stands, unchecked.
    const good = [...(channel === 'stable' ? [] : ['en']), ...codes].filter((c) => {
        const bad = list.findIndex((e, i) => !dropped(i) && badLine(e?.[c]));
        if (bad >= 0) problems.push(`${c}: line ${bad + 1} unusable, left out`);
        return bad < 0;
    });
    if (!good.some((c) => c !== 'en')) return { lines: null, problems: [...problems, 'no language usable'] };
    const out = {};
    let unsized = 0;
    lines.forEach((line, i) => {
        // The line exactly as `releaseNote` gave it: the app looks it up by that text.
        const key = line;
        if (dropped(i)) { out[key] = null; return; }
        const size = list[i]?.size;
        const text = size === 'big' || size === 'small' ? { size } : {};
        if (!text.size) unsized++;
        for (const c of good) text[c] = list[i][c].trim();
        if (channel === 'stable') text.en = key;
        out[key] = text;
    });
    if (unsized) problems.push(`size: ${unsized} line${unsized === 1 ? '' : 's'} without a size, shown as big`);
    return { lines: out, problems };
}

async function callModel({ system, user }, key, fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            signal: ctrl.signal,
            headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
            body: JSON.stringify({
                model: MODEL,
                max_tokens: 32000,
                output_config: { effort: 'low' },
                system,
                messages: [{ role: 'user', content: user }],
            }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
            const e = new Error(`the model answered ${res.status}: ${body?.error?.message || ''}`.trim());
            // A refused key or request stays refused; only a busy or failed server is worth a second try.
            e.final = res.status < 500 && res.status !== 429 && res.status !== 408;
            throw e;
        }
        if (body?.stop_reason === 'max_tokens') throw new Error('the answer was cut off at max_tokens');
        const text = (body?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
        return { answer: readJson(text), usage: body?.usage || {} };
    } finally {
        clearTimeout(timer);
    }
}

function summary(text) {
    console.log(text);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

export async function main(argv = process.argv.slice(2), { fetchImpl, env = process.env, locales } = {}) {
    const args = parseArgs(argv);
    const channel = args.channel === 'stable' ? 'stable' : 'nightly';
    if (!args.notes) throw new Error('--notes FILE is required');
    const body = readFileSync(args.notes, 'utf8');
    if (readNotesI18n(body)) { summary('### Notes in every language\n\nAlready in the notes file; nothing to do.'); return 0; }
    const lines = sourceLines(body, channel);
    if (!lines.length) { summary('### Notes in every language\n\nNo lines to translate.'); return 0; }
    const key = env.ANTHROPIC_API_KEY;
    if (!key) { summary('### Notes in every language\n\nNo ANTHROPIC_API_KEY: the notes stay in English.'); return 0; }
    const p = prompt(lines, locales || localeTable(), channel);
    // One more try when an answer came back unusable and there is time for
    // it inside the step's five minutes; never after a timeout or a refusal.
    const deadline = Date.now() + TIMEOUT_MS;
    let result;
    let block = null;
    let problems = [];
    const tokens = { input_tokens: 0, output_tokens: 0 };
    for (let attempt = 1; attempt <= 2 && !block; attempt++) {
        const started = Date.now();
        try {
            result = await callModel(p, key, fetchImpl, deadline - Date.now());
            tokens.input_tokens += result.usage.input_tokens || 0;
            tokens.output_tokens += result.usage.output_tokens || 0;
            ({ lines: block, problems } = checkAnswer(result.answer, lines, p.codes, channel));
        } catch (e) {
            problems = [e.name === 'AbortError' ? 'the call timed out' : e.message];
            if (e.name === 'AbortError' || e.final) break;
        }
        // A second call takes about as long as the first: no time for that, no retry.
        const took = Date.now() - started;
        if (deadline - Date.now() < Math.max(RETRY_ROOM_MS, took * 1.25)) break;
    }
    const usage = `${MODEL}, ${tokens.input_tokens} tokens in, ${tokens.output_tokens} out`;
    if (!block) {
        summary(`### Notes in every language\n\nNot added, the notes stay in English: ${problems.join('; ')} (${usage}).`);
        return 0;
    }
    const text = notesI18nBlock(block);
    // The parser must read back exactly what was written, or nothing is added.
    if (!readNotesI18n(`${body}\n${text}`)) {
        summary(`### Notes in every language\n\nNot added: the block did not read back (${usage}).`);
        return 0;
    }
    if (body.length + text.length > MAX_BODY) {
        summary(`### Notes in every language\n\nNot added: the body would run to ${body.length + text.length} characters, over ${MAX_BODY} (${usage}).`);
        return 0;
    }
    const kept = Object.values(block).filter(Boolean);
    const langs = kept.length ? Object.keys(kept[0]).filter((k) => k !== 'size').length : 0;
    const dropped = Object.values(block).filter((v) => v === null).length;
    const small = kept.filter((v) => v.size === 'small').length;
    if (args.dry) process.stdout.write(text);
    else {
        const tmp = `${args.notes}.i18n-tmp`;
        writeFileSync(tmp, `${body.replace(/\n*$/, '\n')}\n${text}`);
        renameSync(tmp, args.notes);
    }
    summary([
        '### Notes in every language',
        '',
        `${lines.length} lines, ${langs} languages${dropped ? `, ${dropped} not news for a learner` : ''}${small ? `, ${small} folded as small` : ''} (${usage}).`,
        ...problems.map((x) => `- ${x}`),
        '',
        '| line | size | en |',
        '|---|---|---|',
        ...Object.entries(block).map(([k, v]) => `| ${k.replace(/\|/g, '/')} | ${v ? v.size || '' : ''} | ${v ? (v.en || '').replace(/\|/g, '/') : '(not shown)'} |`),
    ].join('\n'));
    return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    main().then((code) => { process.exitCode = code; }, (e) => {
        console.error(`release-notes-i18n: ${e.message}`);
        // Never the release's failure: the notes stay in English, and the run says so.
        try { summary(`### Notes in every language\n\nNot added, the notes stay in English: ${e.message}`); } catch { /* no summary file */ }
        process.exitCode = 0;
    });
}

