import { generateResponse, webSearch, AI_PROMPTS, isValidResourceUrl } from './ai.js';
import { textTag } from './logText.js';
import { sanitizeResourceType } from './curriculumSchema.js';
import { parseJsonWithRepair, readReplyObject } from './jsonRepair.js';
// Re-exported: every importer of the repair reads it from here.
export { parseJsonWithRepair };

export function validateSchema(schema, value, path = '') {
    const errors = [];
    if (!value && value !== 0 && value !== false) {
        errors.push(`${path || 'root'}: value is required`);
        return { valid: false, errors, data: null };
    }
    // Work on a local copy so truncation never mutates the caller's value.
    let validated = value;
    switch (schema.type) {
        case 'array':
            if (!Array.isArray(value)) {
                errors.push(`${path || 'root'}: expected array, got ${typeof value}`);
                return { valid: false, errors, data: null };
            }
            if (schema.minItems !== undefined && value.length < schema.minItems) {
                errors.push(`${path || 'root'}: expected at least ${schema.minItems} items, got ${value.length}`);
            }
            if (schema.maxItems !== undefined && value.length > schema.maxItems) {
                validated = validated.slice(0, schema.maxItems);
            }
            if (schema.items) {
                for (let i = 0; i < validated.length; i++) {
                    const itemErrors = validateSchema(schema.items, validated[i], `${path || 'root'}[${i}]`);
                    if (!itemErrors.valid) errors.push(...itemErrors.errors);
                }
            }
            break;
        case 'object':
            if (typeof value !== 'object' || Array.isArray(value) || value === null) {
                errors.push(`${path || 'root'}: expected object, got ${typeof value}`);
                return { valid: false, errors, data: null };
            }
            if (schema.required) {
                for (const field of schema.required) {
                    if (!(field in value) || value[field] === undefined || value[field] === null) {
                        errors.push(`${path || 'root'}.${field}: required field is missing`);
                    }
                }
            }
            if (schema.properties) {
                for (const [key, propSchema] of Object.entries(schema.properties)) {
                    if (key in value && value[key] !== undefined) {
                        const propErrors = validateSchema(propSchema, value[key], `${path || 'root'}.${key}`);
                        if (!propErrors.valid) errors.push(...propErrors.errors);
                    }
                }
            }
            break;
        case 'string':
            if (typeof value !== 'string') {
                errors.push(`${path || 'root'}: expected string, got ${typeof value}`);
                return { valid: false, errors, data: null };
            }
            if (schema.minLength !== undefined && value.length < schema.minLength) {
                errors.push(`${path || 'root'}: string too short (min ${schema.minLength}, got ${value.length})`);
            }
            if (schema.maxLength !== undefined && value.length > schema.maxLength) {
                validated = validated.slice(0, schema.maxLength);
            }
            if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
                errors.push(`${path || 'root'}: string doesn't match pattern`);
            }
            if (schema.enum && !schema.enum.includes(value)) {
                errors.push(`${path || 'root'}: value "${value}" not in allowed values: [${schema.enum.join(', ')}]`);
            }
            break;
    }
    return { valid: errors.length === 0, errors, data: errors.length === 0 ? validated : null };
}

// Normalize an option string for tolerant comparison: strip an enumerator prefix ("A)",
// "b."), lowercase, collapse whitespace, drop trailing punctuation. Local models rarely
// echo option text verbatim. Shared by finalizeQuiz and feed.js so both grade
// identically.
export function normalizeChoice(s) {
    return String(s ?? '')
        .replace(/^\s*[([]?[a-dA-D0-9][)\].:\-]\s*/, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .replace(/[.!?;,]+$/, '')
        .trim();
}

/**
 * The option a loosely written key means, or null. Read as closely as it can
 * be: as written, then its capitals aside, then its enumerator aside. A reading
 * that fits two options names neither ("mW" beside "MW"; "3.5", whose "3." is
 * no enumerator, beside "2.5").
 */
export function optionMeant(options, key) {
    const tidy = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/[.!?;,]+$/, '').trim();
    const bare = (s) => tidy(s).replace(/^[([]?(?:[a-dA-D][)\].:\-]|\d(?:[)\]:]|[.\-](?!\d)))\s*/, '');
    for (const read of [tidy, (s) => tidy(s).toLowerCase(), bare, (s) => bare(s).toLowerCase(), normalizeChoice]) {
        const target = read(key);
        const found = target ? [...new Set(options.filter(o => read(o) === target))] : [];
        if (found.length) return found.length === 1 ? found[0] : null;
    }
    return null;
}

const MEDIA_HASH_RE = /^[a-f0-9]{64}$/;

/**
 * Validate the pictures/clips attached to a question (`QuizQuestion.media`).
 *
 * Every normalizer that rebuilds a question key by key must run this rather than
 * spread the raw object: dropping the key silently turns a photo question
 * unanswerable and nothing reports it.
 *
 * Checks: the content-address format the media endpoint enforces, and the two
 * kinds the card renderer knows. Returns undefined when there is nothing to
 * attach.
 */
export function sanitizeQuestionMedia(raw) {
    if (!Array.isArray(raw)) return undefined;
    const clean = raw
        .filter(m => m && typeof m.hash === 'string' && MEDIA_HASH_RE.test(m.hash)
            && (m.kind === 'image' || m.kind === 'audio'))
        .map(m => ({
            hash: m.hash,
            kind: m.kind,
            ...(typeof m.name === 'string' && m.name ? { name: m.name } : {}),
            ...(typeof m.alt === 'string' && m.alt ? { alt: m.alt } : {}),
        }));
    return clean.length ? clean : undefined;
}

// Sentence-openers that mean the model deliberates inside the finished answer
// (reasoning leakage).
const DELIBERATION_RE = /\b(let me (?:reconsider|rethink|think|recheck)|on second thought|wait[,—-]|hold on|hmm[,.]|scratch that|actually,? (?:both|all|options?|the)|i (?:made|got) (?:a|that) (?:mistake|wrong)|correction:)/i;

// A positional reference to an option ("the first option", "option B").
// Meaningless to the learner because both quiz paths shuffle options before
// display, so it is resolved against the option text and must run BEFORE the
// shuffle.
const ORDINAL_WORDS = ['first', 'second', 'third', 'fourth', 'fifth'];
const ORDINAL_REF_RE = new RegExp(
    String.raw`\b(?:the\s+)?(?:(${ORDINAL_WORDS.join('|')})\s+(?:option|answer|choice)` +
    String.raw`|(?:option|answer|choice)\s+(\d|[a-eA-E])\b)`,
    'gi'
);

/** Short, quotable form of an option for inlining into an explanation. */
function quoteOption(opt) {
    const t = String(opt).replace(/\s+/g, ' ').trim();
    return `"${t.length > 64 ? `${t.slice(0, 61)}…` : t}"`;
}

/**
 * Make one AI-written explanation safe to show the learner, by two mechanical
 * repairs (no model round-trip):
 *  1. Positional option references become the option's own words; MUST run
 *     BEFORE options are shuffled.
 *  2. Everything from the first deliberation marker on is cut; if nothing is
 *     left, the explanation is dropped.
 *
 * `options` is the model's ORIGINAL order; omit it for true/false and
 * short-answer questions.
 */
export function sanitizeExplanation(explanation, options) {
    let text = typeof explanation === 'string' ? explanation.trim() : '';
    if (!text) return '';

    const sentences = text.split(/(?<=[.!?])\s+/);
    const firstBad = sentences.findIndex(s => DELIBERATION_RE.test(s));
    if (firstBad === 0) return '';
    if (firstBad > 0) text = sentences.slice(0, firstBad).join(' ').trim();
    if (!text) return '';

    if (Array.isArray(options) && options.length > 0) {
        text = text.replace(ORDINAL_REF_RE, (match, word, token) => {
            let idx = -1;
            if (word) idx = ORDINAL_WORDS.indexOf(word.toLowerCase());
            else if (token) {
                idx = /\d/.test(token) ? Number(token) - 1 : token.toLowerCase().charCodeAt(0) - 97;
            }
            if (idx < 0 || idx >= options.length) return match;
            return quoteOption(options[idx]);
        });
    }
    return text.trim();
}

// Local models emit LaTeX backslashes unescaped, which is invalid JSON, and `\frac`, `\times`,
// `\nabla` collide with JSON's `\f`, `\t`, `\n`, so a naive JSON.parse mangles the equation
// silently. Inside string values this doubles every backslash that is not a JSON escape to keep
// (`\"` `\\` `\/` `\uXXXX`). An already doubled `\\frac` is left intact, so it is safe to always
// run.
//
// `mathSpans: true` (short prose told to write maths only as `$…$`): `\n` and `\r` outside a `$…$`
// span stay line breaks, inside one they are TeX (`\nabla`, `\rho`). Decided before the parse,
// where a doubled `\\nmid` can still be told from a line break. `\$` and a `$` between backticks
// are not delimiters. A string whose delimiters do not pair falls back to the closed list of n/r
// commands. Other escapes (`\t`, `\b`, `\f`) become literal text: in prose `\theta` and `\beta` are
// likelier than a tab. Not for code-bearing text, where `$` is not maths (paper.js).
//
// `lineBreaks: true` (a model-written question, which may hold code): `\n` and `\r` are line breaks
// unless the letters after them form a TeX command. Commands whose tail is also a word that can
// start a line (`LINE_START_COMMANDS`) are TeX only inside a paired `$…$` span. Literal `\n` would
// collapse a fenced picture spec onto one line. A doubled `\\n` stays two characters.
export function escapeLatexBackslashes(jsonStr, { mathSpans = false, lineBreaks = false } = {}) {
    let out = '';
    let inString = false;
    let inMath = false, inCode = false, paired = false;
    const spans = mathSpans || lineBreaks;
    for (let i = 0; i < jsonStr.length; i++) {
        const c = jsonStr[i];
        if (c === '"') {
            inString = !inString;
            inMath = false; inCode = false;
            if (inString && spans) paired = mathDelimitersPair(jsonStr, i + 1);
            out += c;
            continue;
        }
        if (spans && inString && c === '`') inCode = !inCode;
        if (spans && inString && c === '$' && !inCode) {
            // `$$` opens or closes ONE span, not two.
            if (jsonStr[i + 1] === '$') { out += '$$'; i++; } else out += c;
            inMath = !inMath;
            continue;
        }
        if (c === '\\' && inString) {
            const next = jsonStr[i + 1];
            // A doubled backslash before `$` is markdown's literal dollar.
            if (spans && next === '\\' && jsonStr[i + 2] === '$') { out += '\\\\$'; i += 2; continue; }
            if (next === '"' || next === '\\' || next === '/') { out += c + next; i++; continue; }
            if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(jsonStr.slice(i + 2, i + 6))) {
                out += jsonStr.slice(i, i + 6); i += 5; continue;
            }
            if (spans && next === '$') { out += '\\\\$'; i++; continue; }
            if (spans && (next === 'n' || next === 'r')) {
                const word = /^[a-zA-Z]*/.exec(jsonStr.slice(i + 1))[0];
                const command = LATEX_NR_COMMANDS.has(word);
                const tex = mathSpans
                    ? (paired ? inMath : command)
                    : command && (inMath || !paired || !LINE_START_COMMANDS.has(word));
                if (!tex) { out += c + next; i++; continue; }
            }
            out += '\\\\';
            continue;
        }
        out += c;
    }
    return out;
}

/** Do the `$` delimiters of the JSON string starting at `from` pair up? */
function mathDelimitersPair(s, from) {
    let count = 0, code = false;
    for (let i = from; i < s.length; i++) {
        const c = s[i];
        if (c === '"') break;
        if (c === '\\') { i += s[i + 1] === '\\' && s[i + 2] === '$' ? 2 : 1; continue; }
        if (c === '`') code = !code;
        else if (c === '$' && !code) { if (s[i + 1] === '$') i++; count++; }
    }
    return count % 2 === 0;
}

// The ONLY LaTeX commands starting with n or r treated as content, not a mangled
// line break. Closed on purpose: a missing member costs one formula, a wrong
// guess costs every line break. Shared with paper.js.
export const LATEX_NR_COMMANDS = new Set([
    'nabla', 'ne', 'neq', 'ni', 'nleq', 'ngeq', 'not', 'notin', 'nu', 'nearrow',
    'nwarrow', 'nrightarrow', 'nleftarrow', 'nonumber', 'noindent', 'newline',
    'rho', 'right', 'rightarrow', 'rightleftharpoons', 'rangle', 'rfloor',
    'rceil', 'real', 'rm', 'ref', 'rbrace', 'rbrack', 'radians',
    // Logic, sets and relations a maths stem writes.
    'neg', 'nexists', 'nmid', 'nparallel', 'nsubseteq', 'nsupseteq', 'nsubset',
    'nless', 'ngtr', 'nsim', 'ncong', 'nvdash', 'nprec', 'nsucc',
    'nolimits', 'nRightarrow', 'nLeftarrow', 'nLeftrightarrow', 'nleftrightarrow',
    'rvert', 'rVert', 'rtimes', 'rightharpoonup', 'rightharpoondown',
    'rightrightarrows', 'rightsquigarrow', 'rhd',
    'nleqslant', 'ngeqslant', 'nleqq', 'ngeqq', 'nsupset', 'natural', 'nvDash',
    'nVdash', 'nVDash', 'ntriangleleft', 'ntriangleright', 'nshortmid',
    'rightleftarrows', 'rightarrowtail', 'rrbracket', 'rmoustache', 'relax',
]);

// Commands above whose tail is also a word or variable that can start a line
// (`\ni` is "i = 0"). In `lineBreaks` mode they are TeX only inside a paired
// `$…$` span.
const LINE_START_COMMANDS = new Set([
    'ni', 'ne', 'nu', 'neq', 'neg', 'not', 'notin', 'nless', 'nexists', 'nmid',
    'nsim', 'ngtr',
]);

/**
 * Read a course-creation reply (phases, topics, leaves), keeping its TeX.
 * Models give each TeX backslash once, so `\frac` parses as a form feed and
 * `\sin` fails the phase; backslashes are made literal first. Only the JSON
 * part is read: a stray quote in prose before it would invert every string. A
 * single-quoted reply gets no TeX protection.
 */
export function parseCreationJson(text) {
    const s = String(text ?? '');
    const start = s.search(/[[{]/);
    if (start === -1) return parseJsonWithRepair(s);
    return parseJsonWithRepair(escapeLatexBackslashes(s.slice(start), { mathSpans: true }));
}

/** `parseObjectResponse(resp, { key, ...how })`, or null when it throws. */
export function parseObjectOrNull(resp, key, how = {}) {
    try { return parseObjectResponse(resp, { ...how, key }); } catch { return null; }
}

/**
 * Extract the JSON object from model output, LaTeX-safely (`readReplyObject`
 * picks it out of any working before it). `key`, when given, is a field the
 * object must have, so an echoed example of another shape is skipped.
 * @param {unknown} resp
 * @param {{ lineBreaks?: boolean, key?: string | null }} [how]
 */
export function parseObjectResponse(resp, { lineBreaks = false, key = null } = {}) {
    return readReplyObject(resp, (s) => escapeLatexBackslashes(s, { lineBreaks }),
        key ? (o) => key in o : undefined);
}

/**
 * A question a model just wrote: its `\n` are line breaks unless a TeX
 * command follows (`escapeLatexBackslashes` `lineBreaks`), so a stem keeps
 * its paragraphs and its fenced picture.
 */
export function parseQuestionReply(resp) {
    return parseObjectResponse(resp, { lineBreaks: true, key: 'question' });
}

// curriculumSchema.js owns the resource-type list and its normalizer; re-exported
// here.
export { sanitizeResourceType };

// Resource discovery: results are ranked and thinned, a model picks the ones
// that teach THIS topic, and its "none of these" is final. A search that finds
// nothing leaves the topic without links; the model is never asked for
// addresses from memory.

/**
 * Sites that are not study resources: feeds, homework farms, login-walled
 * dumps. A LABEL matches a brand on any country domain; a DOMAIN matches itself
 * and subdomains.
 */
const LOW_VALUE_LABELS = ['pinterest', 'brainly'];
const LOW_VALUE_DOMAINS = [
    'facebook.com', 'instagram.com', 'tiktok.com', 'x.com', 'twitter.com', 'threads.net', 'linkedin.com',
    'quora.com', 'answers.com', 'chegg.com', 'coursehero.com', 'studocu.com', 'scribd.com', 'slideshare.net',
];

/** The site a URL belongs to, without `www.`; '' for anything unparseable. */
export function hostOf(url) {
    try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

export function isLowValueHost(host) {
    if (!host) return true;
    if (host.split('.').some(label => LOW_VALUE_LABELS.includes(label))) return true;
    return LOW_VALUE_DOMAINS.some(d => host === d || host.endsWith(`.${d}`));
}

/** One page, one key: tracking parameters, the fragment and a trailing slash say nothing. */
function pageKey(url) {
    try {
        const u = new URL(url);
        u.hash = '';
        for (const p of [...u.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|ref$)/i.test(p)) u.searchParams.delete(p);
        return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}${u.search}`.toLowerCase();
    } catch { return url; }
}

/**
 * The candidates a curator is shown, from one result list per query. Taken round
 * robin so every query's best results come first; duplicate pages, non-page URLs
 * and low-value sites are dropped; no site supplies more than `perHost`.
 */
export function rankResourceCandidates(lists, { max = 10, perHost = 2 } = {}) {
    const queues = (lists || []).map(l => (Array.isArray(l) ? l.slice() : []));
    const seen = new Set();
    const perSite = new Map();
    const out = [];
    while (out.length < max && queues.some(q => q.length)) {
        for (const q of queues) {
            const item = q.shift();
            if (!item?.url || !isValidResourceUrl(item.url)) continue;
            const key = pageKey(item.url);
            const host = hostOf(item.url);
            if (seen.has(key) || isLowValueHost(host)) continue;
            seen.add(key);
            if ((perSite.get(host) || 0) >= perHost) continue;
            perSite.set(host, (perSite.get(host) || 0) + 1);
            out.push({ title: String(item.title || '').trim(), url: item.url, snippet: String(item.snippet || '') });
            if (out.length >= max) break;
        }
    }
    return out;
}

/** The first link from each site, in order. */
export function onePerHost(resources) {
    const seen = new Set();
    return (resources || []).filter(r => {
        const host = hostOf(r?.url);
        if (!host || seen.has(host)) return false;
        seen.add(host);
        return true;
    });
}

/** `[...]` or `{ resources: [...] }` from a model reply; null when it is neither. */
function resourceArray(parsed) {
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.resources)) return parsed.resources;
    return null;
}

/**
 * What a topic keeps, given the candidates and the curator's answer.
 *
 *   curated array: the curator ANSWERED. Only links among the candidates survive
 *   (others are invented), matched as pages, one per site. An EMPTY answer stays
 *   empty.
 *   curated null, or no pick is a candidate: no usable answer. The top candidates
 *   stand in, one per site, at most three.
 */
export function decideResources(candidates, curated) {
    if (Array.isArray(curated)) {
        const byPage = new Map((candidates || []).map(c => [pageKey(c.url), c]));
        const picks = curated
            .map(r => (typeof r === 'string' ? { url: r } : r))
            .map(r => ({ r, c: r?.url ? byPage.get(pageKey(r.url)) : undefined }))
            .filter(p => p.c);
        if (curated.length === 0 || picks.length > 0) {
            return onePerHost(picks.map(({ r, c }) => ({ ...r, url: c.url, fallbackTitle: c.title })))
                .slice(0, 4)
                .map(r => ({
                    title: String(r.title || '').trim() || r.fallbackTitle || 'Resource',
                    url: r.url,
                    type: sanitizeResourceType(r.type),
                }));
        }
    }
    return onePerHost(candidates || []).slice(0, 3).map(r => ({ title: r.title || 'Resource', url: r.url, type: 'article' }));
}

/** Curated picks that name no candidate page: what the hallucination guard drops. */
export function inventedPicks(candidates, curated) {
    const pages = new Set((candidates || []).map(c => pageKey(c.url)));
    return (curated || []).filter(r => {
        const url = typeof r === 'string' ? r : r?.url;
        return url && !pages.has(pageKey(url));
    }).length;
}

function readerLanguage(lang) {
    return lang ? `${lang.name} (${lang.endonym})` : null;
}

function queryLanguageRule(lang) {
    if (!lang) return '';
    const taught = lang.learning ? ` The course teaches ${lang.learning.name}: a query may be in ${lang.learning.name} where that finds better pages (grammar terms, exercises written for learners).` : '';
    return `\nThe learner reads ${readerLanguage(lang)}: write the queries in ${lang.name} so the results are pages they can read. Keep proper nouns and established technical terms in their standard form.${taught}`;
}

/** The longest goal a link call reads; the rest of the app cuts it there too. */
const GOAL_MAX_CHARS = 600;
/** What the learner wants from the course, as one line, or '' when it says no more than the name. */
function goalLine(goal, courseName = '') {
    const line = String(goal || '').replace(/\s+/g, ' ').trim();
    if (!line || line.toLowerCase() === String(courseName || '').trim().toLowerCase()) return '';
    return line.slice(0, GOAL_MAX_CHARS).trim();
}

/**
 * The goal for a call that writes search queries. They leave the computer, so
 * only what the subject needs may: the learner typed the goal for the course,
 * not for a search engine.
 */
function queryGoalRule(goal) {
    if (!goal) return '';
    return `\nWhat the learner wants from the course: """${goal}"""
Use it only to aim a query: the level, the exam or the use of the subject it names, where that finds better pages. A query holds subject words and never anything about the learner: no name, age, place, school, employer, health, feelings, dates or plans.`;
}

/**
 * Two search queries for every topic of one section, in ONE model call (a call
 * per topic was the largest cost). Returns one array of queries per topic in
 * order, or null when the reply lacks that shape (each topic then plans its
 * own).
 */
export async function planSectionQueries(sectionTitle, topics, signal, lang = null, courseName = '', goal = '') {
    if (!Array.isArray(topics) || topics.length === 0) return null;
    const list = topics.map((t, i) => `${i + 1}. ${t.title}${t.description ? ` — ${String(t.description).slice(0, 160)}` : ''}`).join('\n');
    // The course's name too: a section called "Articles" or "Basics" says
    // nothing about which subject it belongs to.
    const prompt = `${courseName ? `Section "${sectionTitle}" of the course "${courseName}".` : `Section of a course: "${sectionTitle}".`}
Its topics:
${list}

For EACH topic, write 2 concise, keyword-based web search queries that would find a page teaching that topic (an explanation, a reference page or an exercise) — not the section in general.${queryGoalRule(goalLine(goal, courseName))}${queryLanguageRule(lang)}
Output ONLY a raw JSON array with one entry per topic, in the same order, each an array of 2 strings. No markdown, no explanation.
Example for two topics: [["rust ownership rules", "rust borrow checker explained"], ["rust lifetimes tutorial", "rust lifetime annotations"]]`;
    try {
        const response = await generateResponse(prompt, '', [], { signal, temperature: 0.1, job: 'courses', callId: 'create.queries_section' });
        return parseSectionQueries(parseJsonWithRepair(response), topics.length);
    } catch (e) {
        if (signal?.aborted) throw e;
        console.log('[Resources] Section query planning failed, planning per topic:', e.message);
        return null;
    }
}

/** The section plan's shape check, on its own so a gate can pin it. */
export function parseSectionQueries(parsed, n) {
    const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.queries) ? parsed.queries : null;
    if (!rows || rows.length !== n) return null;
    const out = rows.map(r => (Array.isArray(r) ? r : typeof r === 'string' ? [r] : [])
        .map(q => String(q).trim()).filter(Boolean).slice(0, 3));
    return out.every(r => r.length > 0) ? out : null;
}

/**
 * Falls back to default queries if the model fails.
 */
async function generateSmartQueries(subElementTitle, elementTitle, signal, lang = null, goal = '') {
    const fallbackQueries = [
        `${subElementTitle} ${elementTitle}`,
        `${subElementTitle}`,
    ];

    try {
        const queryPrompt = `Generate exactly 3 concise, keyword-based search queries to find educational resources for the topic: "${subElementTitle}".
Context: ${elementTitle}.${queryGoalRule(goal)}${queryLanguageRule(lang)}
Output ONLY a raw JSON array of strings. No markdown, no explanation. Example: ["rust borrow checker", "rust ownership memory"]`;

        const response = await generateResponse(queryPrompt, '', [], {
            signal, temperature: 0.1, job: 'courses', callId: 'create.queries_topic',
        });
        const parsed = parseJsonWithRepair(response);
        if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed.map(q => String(q).trim()).filter(Boolean);
        }
    } catch (e) {
        if (signal?.aborted) throw e;
        console.log('[Resources] Smart query generation failed, using defaults.');
    }

    return fallbackQueries;
}

/**
 * Find and choose the study links for one topic: the section's planned `queries`
 * (else planned here), a parallel search of every provider, rank and thin
 * (`rankResourceCandidates`), then a model picks up to four (`decideResources`). With
 * nothing to pick from: no links, never addresses from the model's memory and no
 * probe of an unfound address.
 */
export async function searchAndCurateResources(
    projectName, projectGoal, categoryTitle, elementTitle,
    subElementTitle, subElementDescription, signal, lang = null, queries = null, answered = undefined
) {
    const goal = goalLine(projectGoal, projectName);
    const planned = Array.isArray(queries) && queries.length
        ? queries
        : await generateSmartQueries(subElementTitle, elementTitle, signal, lang, goal);
    // Counts, never the queries or the title: they name what the learner
    // studies, and this console ends up in a log file (logText.js).
    console.log(`[Resources] ${planned.length} queries for a topic of ${textTag(subElementTitle)}`);

    // Twelve per query, ranked down to ten: `webSearch` cuts its merged list at
    // the count, and a low count lets one provider fill it.
    const settled = await Promise.allSettled(planned.map(q => webSearch(q, 12)));
    const lists = settled.map(r => (r.status === 'fulfilled' && r.value.success ? r.value.results : []));
    const candidates = rankResourceCandidates(lists, { max: 10, perHost: 2 });
    console.log(`[Resources] ${candidates.length} candidates for ${textTag(subElementTitle)}`);

    // Nothing found: no links; no model asked for addresses, no address probed
    // (outbound-hygiene-gates §7).
    if (candidates.length === 0) return [];

    let curated = null;
    try {
        const candidateList = candidates
            .map((r, i) => `[${i}] Title: "${r.title}"\nURL: ${r.url}\nSite: ${hostOf(r.url)}\nSnippet: ${r.snippet.slice(0, 200)}`)
            .join('\n\n');
        const { system, user } = AI_PROMPTS.find_resources(subElementTitle, candidateList, {
            course: projectName, section: elementTitle, phase: categoryTitle,
            description: subElementDescription, goal, lang,
        });
        const response = await generateResponse(user, system, [], { signal, temperature: 0.1, job: 'courses', answered, callId: 'create.links' });
        curated = resourceArray(parseJsonWithRepair(response));
        const invented = inventedPicks(candidates, curated);
        if (invented > 0) console.log(`[Resources] Dropped ${invented} curated URL(s) not in the candidate list (hallucination guard)`);
    } catch (e) {
        if (signal?.aborted) throw e;
        console.log('[Resources] Curation failed, keeping the top candidates:', e.message);
    }
    return decideResources(candidates, curated);
}
