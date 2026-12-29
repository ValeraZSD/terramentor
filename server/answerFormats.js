/**
 * The answer formats — the WAYS a learner can answer a graded question.
 *
 * A registry, one entry per format: what the MODEL must author (`authoring`), how
 * a raw generation is made honest (`normalize`, null rather than guess a key),
 * the guess floor BKT discounts by, and whether it grades locally or needs the
 * checker. The two reducers (`normalizeFeedQuestion`, `finalizeQuiz`) dispatch
 * here, prompts read shapes from here, mastery reads floors from here.
 *
 * The client mirrors the registry in `src/components/answer/formats.ts`;
 * `answer-format-gates.mjs` pins the two key sets together.
 *
 * Adding a format = one entry here, one input component on the client.
 */
import { normalizeChoice, sanitizeExplanation, LATEX_NR_COMMANDS } from './agentic.js';
import { sameOption } from './questionOptions.js';
import { typedNumber } from './typedNumber.js';

const text = (v) => (typeof v === 'string' ? v.trim() : '');

function shuffled(arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

/**
 * Caps for a code question's tests. Mirror: `codeTestsOf` in
 * src/runner/languages.ts (and `MAX_TESTS` in src/runner/protocol.ts).
 */
export const CODE_TEST_LIMITS = Object.freeze({ maxTests: 12, fieldMax: 2000, totalMax: 16000 });

/**
 * A code question's tests, made honest. Each is an input for the browser's
 * runner (src/runner/): a `call` (an expression evaluated after the code runs)
 * or a `stdin` (program input; its output is compared), never both, with an
 * optional `expect`.
 *
 * Expected results come from running the reference solution; an `expect` that
 * disagrees makes the tests unusable. Limits are `CODE_TEST_LIMITS`; a test
 * that does not fit is skipped. A list mixing both kinds is empty. Fewer than
 * three tests are kept as Run's input but grade nothing (`testsToGradeBy`). A
 * stdin and its output get newlines back; a call is left as written.
 */
export function normalizeCodeTests(raw) {
    if (!Array.isArray(raw)) return [];
    const { maxTests, fieldMax, totalMax } = CODE_TEST_LIMITS;
    const out = [];
    let total = 0;
    for (const t of raw) {
        if (out.length >= maxTests) break;
        if (!t || typeof t !== 'object' || Array.isArray(t)) continue;
        const call = typeof t.call === 'string' ? t.call.trim() : '';
        const stdin = typeof t.stdin === 'string' ? decodeEscapedNewlines(t.stdin) : null;
        if ((call && stdin !== null) || (!call && stdin === null)) continue;
        let expect;
        if (typeof t.expect === 'string') expect = stdin !== null ? decodeEscapedNewlines(t.expect) : t.expect.trim();
        else if (typeof t.expect === 'number' || typeof t.expect === 'boolean') expect = String(t.expect);
        const size = call.length + (stdin?.length ?? 0) + (expect?.length ?? 0);
        if (call.length > fieldMax || (stdin?.length ?? 0) > fieldMax || (expect?.length ?? 0) > fieldMax) continue;
        if (total + size > totalMax) continue;
        total += size;
        const test = call ? { call } : { stdin };
        if (expect !== undefined) test.expect = expect;
        out.push(test);
    }
    // One list tests one contract: a function's return values or a program's
    // printed output. A list of both cannot say which task the learner was set.
    if (out.some((t) => 'call' in t) && out.some((t) => 'stdin' in t)) return [];
    return out;
}

/** Whitespace-insensitive equality — what a fallback comparison of two code samples can honestly claim. */
export const sameCode = (a, b) => text(a).replace(/\s+/g, ' ') === text(b).replace(/\s+/g, ' ');

/**
 * Give code its newlines back. `escapeLatexBackslashes` doubles every `\n` and
 * `\t` in model JSON, so code arrives as one line with literal `\` `n`. A code
 * field holds no LaTeX, so when it has no real newline and carries those
 * sequences, they are the line breaks.
 */
export function decodeEscapedNewlines(s) {
    const v = String(s ?? '');
    if (v.includes('\n') || !/\\[nrt]/.test(v)) return v;
    return v.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
}

/**
 * The same repair for an assembly's template (prose with maths). `\n` is a row
 * break only OUTSIDE a `$…$` span (inside, it is `\nu` or `\neq`); outside, a
 * bare TeX command from `LATEX_NR_COMMANDS` stays a command. A template with a
 * real newline is left alone.
 */
function decodeTemplateNewlines(s) {
    if (s.includes('\n') || !/\\[nr]/.test(s)) return s;
    const rowBreak = (m) => {
        if (m === '\\r\\n') return '\n';
        return LATEX_NR_COMMANDS.has(m.slice(1)) ? m : `\n${m.slice(2)}`;
    };
    return s.split(/(\$\$?[^$]*\$\$?)/).map((bit, i) => (i % 2 ? bit : bit.replace(/\\r\\n|\\[nr][a-zA-Z]*/g, rowBreak))).join('');
}

const closedMatch = (q, answer) => text(answer).toLowerCase() === text(q.correct_answer).toLowerCase();

/**
 * How far a numeric answer may be from its key and still be right: the
 * tolerance plus a hair of slack for binary floating point (0.1 + 0.2 is not
 * 0.3, and a difference of exactly the tolerance must still pass). Exported
 * so the instrument checks score blind guesses by the same window.
 */
export function numericWindow(tolerance) {
    return tolerance * (1 + 1e-9) + 1e-12;
}

/**
 * One typed answer, reduced to what is graded: spelling, and only spelling.
 *
 * Folds:
 *  * **Case.** A gap at a sentence start is capitalised and the learner cannot
 *     know which the key was.
 *  * **Punctuation, by DELETION, not substitution**, so `don't` and `dont` are
 *     one answer, as are `e-mail` and `email`.
 *  *  **Runs of whitespace.**
 *
 * It does NOT fold diacritics (`één` is not `een`); a genuine spelling variant
 * is listed in `accept`.
 *
 * NFC first: a combining acute and a precomposed `é` differ to `===`, and which
 * arrives depends on the keyboard.
 */
export function normalizeTyped(value) {
    return String(value ?? '')
        .normalize('NFC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]+/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Every spelling a `fill_in` question accepts, normalised — the key and the
 * author's declared variants. Exported because the client mirrors the grader
 * and `answer-format-gates.mjs` runs both against one table.
 */
export function acceptedAnswers(question) {
    const all = [question?.correct_answer, ...(Array.isArray(question?.accept) ? question.accept : [])];
    const out = [];
    for (const candidate of all) {
        const norm = normalizeTyped(candidate);
        if (norm && !out.includes(norm)) out.push(norm);
    }
    return out;
}

/**
 * How many letters a word may be off by and still count as a slip of the hand,
 * by the length of the word it should have been. Short words get nothing:
 * among them one letter is usually another word (`een`/`één`, `than`/`then`,
 * `form`/`from`), so a short word is spelled exactly or it is wrong.
 */
export function slipBudget(length) {
    if (length < 5) return 0;
    return length < 9 ? 1 : 2;
}

/**
 * Edits between two words: a letter dropped or added, an accent changed, or two
 * neighbours swapped, each one edit.
 *
 * A letter changed into ANOTHER letter is never a slip (chlorine/chloride). A
 * drop next to an add is the same change by another route, so a drop or add may
 * not directly follow another one. Slips with a kept letter between them stay
 * forgiven.
 *
 * `kept[i][j]` / `indel[i][j]`: the cheapest alignment of the first i and j
 * letters whose last step was not / was a drop or an add. Mirror:
 * `editDistance` in `src/components/answer/formats.ts`.
 */
function editDistance(a, b) {
    const s = [...a];
    const t = [...b];
    const grid = () => Array.from({ length: s.length + 1 }, () => Array(t.length + 1).fill(Infinity));
    const kept = grid();
    const indel = grid();
    kept[0][0] = 0;
    for (let i = 0; i <= s.length; i++) {
        for (let j = 0; j <= t.length; j++) {
            if (i > 0 && j > 0) {
                const cost = s[i - 1] === t[j - 1] ? 0 : baseLetter(s[i - 1]) === baseLetter(t[j - 1]) ? 1 : Infinity;
                kept[i][j] = Math.min(kept[i][j], Math.min(kept[i - 1][j - 1], indel[i - 1][j - 1]) + cost);
                if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
                    kept[i][j] = Math.min(kept[i][j], Math.min(kept[i - 2][j - 2], indel[i - 2][j - 2]) + 1);
                }
            }
            if (i > 0) indel[i][j] = Math.min(indel[i][j], kept[i - 1][j] + 1);
            if (j > 0) indel[i][j] = Math.min(indel[i][j], kept[i][j - 1] + 1);
        }
    }
    return Math.min(kept[s.length][t.length], indel[s.length][t.length]);
}

const baseLetter = (ch) => ch.normalize('NFD').replace(/\p{M}+/gu, '');
const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/**
 * Could the learner have meant `key` and slipped while typing `word`? Both
 * already normalised. A word holding a digit is never forgiven. First and last
 * letters must match, accent aside: a different first letter is usually another
 * word, a different ending another FORM. What is left: a letter dropped,
 * doubled or added inside the word, two neighbours swapped, or an accent. Known
 * limit: a swap can make a real word (`diary`/`dairy`); the verdict then shows
 * the key's spelling.
 */
function isSlipOf(word, key) {
    if (word === key) return true;
    if (/\p{N}/u.test(word) || /\p{N}/u.test(key)) return false;
    // Written without spaces (Chinese, Japanese, Thai): one "word" is then a
    // whole phrase, and one sign dropped from it can be its "not" (不).
    if (UNSPACED_SCRIPT.test(key)) return false;
    const budget = slipBudget([...key].length);
    if (budget === 0) return false;
    const w = [...word];
    const k = [...key];
    if (baseLetter(w[0] || '') !== baseLetter(k[0] || '')) return false;
    if (baseLetter(w[w.length - 1] || '') !== baseLetter(k[k.length - 1] || '')) return false;
    return editDistance(word, key) <= budget;
}

/**
 * The accepted spelling a typed `fill_in` answer slipped from, or null.
 *
 * Only for a learner who switched on `forgive_spelling` (dyslexia, dysgraphia,
 * typing in a second language): the answer is then marked right and the
 * verdict shows the spelling it should have had. Word by word, the same number
 * of words as the key, each within `slipBudget` of the key's word. An answer
 * that matches exactly is not a slip, so this returns null for it. Mirror:
 * `spellingSlipOf` in `src/components/answer/formats.ts`, run against one
 * table by `tolerant-grading-gates.mjs`.
 */
export function spellingSlipOf(question, answer) {
    if (question?.type !== 'fill_in') return null;
    // A gap that tests the spelling or the form has no slip to forgive: the
    // slip IS the answer being marked.
    if (formTested(question)) return null;
    const given = normalizeTyped(answer);
    if (!given) return null;
    const written = [question.correct_answer, ...(Array.isArray(question.accept) ? question.accept : [])];
    if (written.some(w => normalizeTyped(w) === given)) return null;
    const words = given.split(' ');
    for (const w of written) {
        const key = normalizeTyped(w);
        if (!key) continue;
        const keyWords = key.split(' ');
        if (keyWords.length === words.length && keyWords.every((k, i) => isSlipOf(words[i], k))) {
            return String(w).trim();
        }
    }
    return null;
}

/**
 * Does this question test FORM (a verb form, an ending, an article, agreement,
 * word order, spelling), so that a right meaning in the wrong form is wrong? Only
 * the typed formats carry `tests_form`; its writer sets it and the cold verifier
 * must agree (questionTrust.js `settleFormFlag`). An `unverified` question is
 * graded on meaning, so a model's unchecked claim never makes a grader stricter. A
 * course file's author is trusted with the flag. Mirror: `formTested` in
 * `src/components/answer/formats.ts`.
 */
export function formTested(question) {
    return !!question && typeof question === 'object' && question.tests_form === true && !question.unverified;
}

/** The writer's flag as a model writes it: `true` or the string "true", nothing else. */
export function readFormFlag(raw) {
    return raw?.tests_form === true || raw?.tests_form === 'true';
}

/** How many alternative spellings one question may declare. */
export const MAX_ACCEPTED_ANSWERS = 8;

/** "3.0 × 10^8", "3.0 x 10**8" — how a physics answer is written outside a programming language. */
const SCIENTIFIC = /[×x*]\s*10\s*(?:\^|\*\*)?\s*([-+]?\d+)/i;

/**
 * Read a number as a stored KEY writes it, or null. What a learner types is read by
 * `typedNumber` (typedNumber.js), which knows more ways to write one; this stays as it
 * is, so no stored key changes its value. Generous about NOTATION, strict about VALUE:
 *
 *  *  **A decimal comma.** `,` and `.` are both decimal points.
 *  * **Grouped digits.** A space, apostrophe or underscore between two digits only
 *     groups them.
 *  * **Both separators, or one twice.** The LAST separator is the decimal point and the
 *     rest group; one repeated separator groups. A single separator is the decimal
 *     point.
 *  * **A typed unit.** The unit is displayed beside the box and never graded, so a
 *     trailing remainder is ignored and only the number in front is judged.
 *
 * A simple fraction (`3/4`) is read as one.
 */
export function parseNumber(value) {
    let s = String(value ?? '').trim();
    if (!s) return null;
    // "≈ 9.8", "= 9.8", "$5" — approximation marks, a stray equals and a leading
    // currency symbol are packaging around the number, not part of it.
    s = s.replace(/^[=~≈≃]+\s*/, '').replace(/^[$€£¥]\s*/, '').trim();
    // Fold "× 10^8" into an exponent before the separator rules touch anything.
    const sci = s.match(SCIENTIFIC);
    if (sci) s = `${s.slice(0, sci.index).trim()}e${sci[1]}`;
    // Grouping characters, repeatedly: one pass only reaches every other gap in
    // "1 000 000". (No lookbehind — this logic is mirrored in TypeScript and
    // shipped to browsers that did not all have it.)
    let prev;
    do { prev = s; s = s.replace(/(\d)[\s'’_](\d)/g, '$1$2'); } while (s !== prev);

    const dots = s.split('.').length - 1;
    const commas = s.split(',').length - 1;
    if (dots && commas) {
        const dec = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
        s = s.slice(0, dec).replace(/[.,]/g, '') + '.' + s.slice(dec + 1);
    } else if (commas > 1) s = s.replace(/,/g, '');
    else if (dots > 1) s = s.replace(/\./g, '');
    else if (commas === 1) s = s.replace(',', '.');

    const frac = s.match(/^([-+]?(?:\d+\.?\d*|\.\d+))\s*\/\s*((?:\d+\.?\d*|\.\d+))$/);
    if (frac) {
        const denominator = Number(frac[2]);
        if (!denominator) return null;
        const n = Number(frac[1]) / denominator;
        return Number.isFinite(n) ? n : null;
    }

    const m = s.match(/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/);
    if (!m) return null;
    const n = Number(m[0]);
    return Number.isFinite(n) ? n : null;
}

/**
 * Tolerance when none is given: half a unit in the last place the key was
 * WRITTEN to ("9.81" means 9.805…9.815). `40` gets ±0.5, `1.5e3` gets ±50.
 */
export function defaultTolerance(written) {
    const s = text(written).replace(/\s+/g, '');
    if (parseNumber(s) === null) return 0;
    const sci = s.match(/[eE]([-+]?\d+)$|[×x*]10(?:\^|\*\*)?([-+]?\d+)$/);
    const exponent = sci ? Number(sci[1] ?? sci[2]) : 0;
    const mantissa = sci ? s.slice(0, sci.index) : s;
    const decimals = mantissa.match(/[.,](\d+)/);
    return 0.5 * Math.pow(10, exponent - (decimals ? decimals[1].length : 0));
}

/**
 * The tolerance a question states, NaN when it states none. `Number(null)`,
 * `Number('  ')` and `Number(false)` are all 0: a "none given" must read as
 * missing, or it becomes an exact-match tolerance of 0.
 */
export function statedTolerance(raw) {
    if (typeof raw === 'number') return raw;
    if (typeof raw === 'string' && raw.trim() !== '') return Number(raw);
    return NaN;
}

/**
 * A fence tag that is a VISUAL, not a language the learner could write. The
 * server's advertised visual kinds plus the aliases the markdown pipeline
 * accepts; kept as a literal set because the visual registry lives on the
 * client and this file must not reach into it.
 */
export const VISUAL_FENCES = new Set([
    'mermaid', 'vega-lite', 'vega', 'plot', 'smiles', 'math', 'latex-math', 'animation', 'p5', 'scene3d', '3d', 'scene-3d', 'widget', 'drill', 'svg',
]);
/** Fence tags that mark prose or program OUTPUT rather than something to write. */
const NOT_A_LANGUAGE = new Set([
    'text', 'txt', 'plaintext', 'plain', 'md', 'markdown', 'output', 'console', 'diff', 'stdout', 'shell-session', 'none', 'mathematica',
]);

/** A language tag as a model or an importer writes it: short, lowercase-able, no spaces. */
const LANGUAGE_TAG = /^[a-z0-9+#.-]{1,24}$/;

/**
 * The first programming language a lesson segment shows code in, or null.
 * Decided from what the segment demonstrates (a fenced block tagged with a
 * language), not from the topic title.
 */
export function codeLanguageIn(markdown) {
    const re = /^ {0,3}(?:```|~~~)([A-Za-z0-9+#.-]{1,24})\b/gm;
    let m;
    while ((m = re.exec(String(markdown || '')))) {
        const tag = m[1].toLowerCase();
        if (VISUAL_FENCES.has(tag) || NOT_A_LANGUAGE.has(tag)) continue;
        return tag;
    }
    return null;
}

/** Numbered steps in a segment: three or more and it is teaching a procedure. */
export function countsProcedure(markdown) {
    const steps = String(markdown || '').match(/^\s{0,3}\d{1,2}[.)]\s+\S/gm);
    return !!steps && steps.length >= 3;
}

// One chemical formula, written any of the ways a lesson writes it: `CH₄`,
// `Ca(OH)2`, `2H2O`, with a state symbol after it. Each repetition starts with
// a capital or a bracket, so the pattern cannot backtrack exponentially.
const FORMULA = String.raw`(?:\d+\s*)?(?:\((?:[A-Z][a-z]?[\d₀-₉]*)+\)[\d₀-₉]*|[A-Z][a-z]?[\d₀-₉]*)+(?:\((?:s|l|g|aq)\))?`;
const REACTION_ARROW = String.raw`(?:→|⟶|⇌|<=>|->|\\(?:long)?rightarrow|\\rightleftharpoons)`;
const REACTION = new RegExp(String.raw`${FORMULA}(?:\s*\+\s*${FORMULA})*\s*${REACTION_ARROW}\s*${FORMULA}(?:\s*\+\s*${FORMULA})*`, 'g');
// A segment that is ABOUT word order, in the languages a course is most often
// taught from or in. Leading boundary only, so plurals and compounds count.
const WORD_ORDER = /(?:^|[^\p{L}])(?:word order|verb[- ]second|subordinate clause|woordvolgorde|inversie|bijzin|zinsbouw|wortstellung|satzbau|nebensatz|verbzweitstellung|ordre des mots|orden de (?:las )?palabras|порядок слов|порядок слів)/iu;
// The same lesson often says it without those words: the verb-second rule by
// its name (V2) or by its place ("in position 2", "an zweiter Stelle", "на
// втором месте"), or as inversion. Each of these also names something else (a
// gas law's V2, a chord's inversion, the second position of an array), so they
// count only in a segment that also talks about a verb, anywhere in it: a
// lesson names the rule in one sentence and the verb in the next. A number
// that runs on (`V2.0`, `position 2.5`, `x_V2`) is not the rule.
const VERB_POSITION = /(?:^|[^\p{L}\d_])(?:(?:position|slot|place|plaats|positie|plek)\s+(?:2|two)(?![\p{L}\d_]|[.,]\d)|(?:second|2nd|seconde|deuxième)\s+(?:position|place|slot)|(?:comes?|goes|stands?|sits?)\s+second(?!\p{L})|inversi[oó]n|tweede\s+(?:plaats|positie|plek)|(?:zweite[nrms]?|2\.)\s+(?:stelle|position)|segunda\s+posici[oó]n|segundo\s+lugar|(?:втор(?:ое|ом|ую|ой)|2-?м)\s+(?:мест|позици)|друг(?:е|ому|у|ій)\s+(?:місц|позиці)|инверси|інверсі)/iu;
const V2_RULE = /(?:^|[^\p{L}\d_])V2(?![\p{L}\d_]|[.,]\d)/u; // capital only: "api v2" is a version
const VERB = /(?:^|[^\p{L}])(?:(?:verb(?:s|en|e|es)?|werkwoord(?:en)?|persoonsvorm(?:en)?|verbos?)(?!\p{L})|глагол|дієслов)/iu;

/**
 * Does this lesson segment SHOW something the learner could assemble? Read for
 * precision: a false hit spends the topic's one assembly on a segment with
 * nothing to build.
 *
 *  * **A chemical reaction**: formulas on both sides of a reaction arrow, with
 *     a `+` AND a digit. That keeps out `P → Q` and `A + B → C`, but not `S1 +
 *     S2 → S3`.
 *  * **A segment teaching word order**: named as such, or by where the verb
 *     goes ("position 2", "V2", "inversion"). A segment using those words for
 *     something else AND mentioning a verb is a false hit.
 *
 * A false hit costs one try; the format is recorded as tried (`triedType`) and
 * not asked for again on that topic.
 */
export function showsAssembly(markdown) {
    const text = String(markdown || '');
    if (WORD_ORDER.test(text)) return true;
    if ((V2_RULE.test(text) || VERB_POSITION.test(text)) && VERB.test(text)) return true;
    for (const m of text.matchAll(REACTION)) {
        if (/\+/.test(m[0]) && /[\d₀-₉]/.test(m[0])) return true;
    }
    return false;
}

/** Three or more underscores in a row are a gap; one is a subscript (`H_2`). */
const GAP = /_{3,}/;
export const ASSEMBLE_LIMITS = Object.freeze({ minGaps: 2, maxGaps: 8, maxDistractors: 4, minBank: 3, maxPiece: 48, maxAccept: 4, maxTemplate: 800 });

/**
 * A template cut at its gaps: the fixed text BETWEEN the gaps, one more part
 * than there are gaps. `"a ___ b ___"` → `["a ", " b ", ""]`. Mirrored in
 * `formats.ts`, where the input draws one gap between each two parts.
 */
export function templateParts(template) {
    return String(template ?? '').split(GAP);
}

/** What two pieces are compared as: the same letters, however the keyboard composed them, with spacing folded. Case is kept — `CO` is not `Co`. */
const foldPiece = (s) => String(s ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');

/**
 * A list of pieces from an authored array or a stored JSON string, or null.
 * `holes: true` lets an entry be null (an empty gap in a learner's answer);
 * otherwise every entry must be a string with something in it.
 */
export function readPieces(value, { holes = false } = {}) {
    let list = value;
    if (typeof value === 'string') {
        try { list = JSON.parse(value); } catch { return null; }
    }
    if (!Array.isArray(list)) return null;
    for (const p of list) {
        if (p === null && holes) continue;
        if (typeof p !== 'string' || !foldPiece(p)) return null;
    }
    return list;
}

/** A piece made tidy, or null when it cannot be one: empty, a gap marker inside, or prose rather than a piece. */
function cleanPiece(value) {
    if (typeof value !== 'string') return null;
    const p = value.normalize('NFC').trim().replace(/\s+/g, ' ');
    if (!p || GAP.test(p) || p.length > ASSEMBLE_LIMITS.maxPiece) return null;
    return p;
}

/**
 * Can these pieces be built from this bank? A reusable bank only has to hold
 * each piece once; any other bank, as often as the arrangement uses it.
 */
export function bankHolds(tokens, pieces, reuse = false) {
    if (!Array.isArray(tokens) || !Array.isArray(pieces)) return false;
    const left = new Map();
    for (const t of tokens) left.set(foldPiece(t), (left.get(foldPiece(t)) || 0) + 1);
    for (const p of pieces) {
        const n = left.get(foldPiece(p)) || 0;
        if (!n) return false;
        if (!reuse) left.set(foldPiece(p), n - 1);
    }
    return true;
}

/**
 * How many different ways a learner can fill the gaps from this bank: every
 * distinct row of `gaps` pieces. A palette (`reuse`) allows any piece in any
 * gap; otherwise each copy of a piece is used once, and two copies of the same
 * piece are one choice, not two (k! · [x^k] Π Σ_{j≤c} x^j / j!).
 */
export function fillsPossible(tokens, gaps, reuse = false) {
    const counts = new Map();
    for (const t of tokens) counts.set(foldPiece(t), (counts.get(foldPiece(t)) || 0) + 1);
    if (reuse) return counts.size ** gaps;
    let poly = [1];
    for (const c of counts.values()) {
        const next = new Array(gaps + 1).fill(0);
        for (let a = 0; a < poly.length; a++) {
            let inv = 1;
            for (let j = 0; j <= c && a + j <= gaps; j++) {
                if (j > 0) inv /= j;
                next[a + j] += poly[a] * inv;
            }
        }
        poly = next;
    }
    let fact = 1;
    for (let i = 2; i <= gaps; i++) fact *= i;
    return Math.round(poly[gaps] * fact);
}

/** A blind guess may not do better than at a multiple choice of four. */
const MAX_BLIND_HIT = 0.25;

/**
 * Does the bank, read left to right with the distractors taken out, spell the
 * key? Then tapping the pieces in order builds the answer. A key whose pieces
 * are all the same text has no order to give away.
 */
export function servedInKeyOrder(tokens, key, distractors = []) {
    const keyFold = key.map(foldPiece);
    if (new Set(keyFold).size < 2) return false;
    const spare = new Set((distractors || []).map(foldPiece));
    const shown = (tokens || []).map(foldPiece).filter(t => !spare.has(t));
    return JSON.stringify(shown) === JSON.stringify(keyFold);
}

/** Every arrangement a question accepts: the key, then each declared other one. */
function arrangementsOf(q) {
    return [q?.correct_answer, ...(Array.isArray(q?.accept) ? q.accept : [])]
        .map(a => readPieces(a))
        .filter(Boolean);
}

/**
 * Does a VERIFIER's fill agree with the key or a declared other arrangement?
 *
 * Each piece the verifier wrote is read as the bank piece it names: the one
 * with the same text, or else the ONE piece that is the same once
 * compatibility forms are folded (NFKC), so a model that copies `H₂O` as
 * `H2O` has copied it. When two pieces fold together (`Fe²⁺` and the
 * distractor `Fe2+`), only the exact text says which was meant, and a folded
 * copy names neither. Case still counts.
 */
export function assemblyAgrees(fill, q) {
    if (!Array.isArray(fill)) return false;
    const arrangements = arrangementsOf(q);
    const bank = Array.isArray(q?.tokens) ? q.tokens
        : [...arrangements.flat(), ...(Array.isArray(q?.distractors) ? q.distractors : [])];
    const loose = (s) => foldPiece(String(s ?? '').normalize('NFKC'));
    const named = (p) => {
        const exact = bank.find(t => foldPiece(t) === foldPiece(p));
        if (exact !== undefined) return foldPiece(exact);
        const near = [...new Set(bank.filter(t => loose(t) === loose(p)).map(foldPiece))];
        return near.length === 1 ? near[0] : null;
    };
    const read = fill.map(named);
    if (read.some(p => p === null)) return false;
    return arrangements.some(a => a.length === read.length && a.every((p, i) => foldPiece(p) === read[i]));
}

/**
 * The writer's half of `tests_form`, said once for both typed formats that may
 * carry it. Not in the JSON shape on purpose: a field in the shape is a field
 * a model fills in every time, and most answers are judged on their meaning.
 */
export const FORM_FLAG_RULE = 'Add "tests_form": true only when the task asks for a FORM (a verb form, an ending, an article, agreement, word order, spelling), so that the right meaning in the wrong form is a wrong answer; leave it out when the answer is judged on its meaning.';

export const ANSWER_FORMATS = {
    multiple_choice: {
        guess: 0.25,
        grading: 'local',
        authoring: {
            shape: '{"question": "...", "type": "multiple_choice", "options": ["...", "...", "...", "..."], "correct_answer": "...", "explanation": "..."}',
            rule: 'Exactly 4 options; correct_answer must EXACTLY equal one option string. Distractors must be plausible mistakes, not jokes.',
        },
        normalize(raw) {
            const opts = Array.isArray(raw.options)
                ? raw.options.filter(o => typeof o === 'string' && o.trim())
                : [];
            if (opts.length < 2) return null; // degenerate MCQ — ungradeable
            let correct = raw.correct_answer;
            if (!opts.includes(correct)) {
                const target = normalizeChoice(correct);
                const match = opts.find(o => normalizeChoice(o) === target);
                if (!match) return null; // can't identify the key — drop, never guess A
                correct = match;
            }
            // Resolve "the first option" / "option B" against the text they point
            // at, and cut any self-arguing tail — BEFORE the shuffle, while the
            // model's own ordering still holds. Then shuffle before the learner
            // ever sees the options: local models put the key first far too
            // often, and every grader matches by string VALUE, so reordering
            // cannot desync the key.
            const explanation = sanitizeExplanation(text(raw.explanation), opts);
            return { options: shuffled(opts), correct_answer: correct, explanation };
        },
        grade: closedMatch,
    },

    true_false: {
        guess: 0.5,
        grading: 'local',
        authoring: {
            shape: '{"question": "...", "type": "true_false", "correct_answer": "True", "explanation": "..."}',
            rule: 'correct_answer must be exactly "True" or "False". Write "question" as a DECLARATIVE STATEMENT the learner judges — never as a question ending in "?", because the card offers True and False, and "Can X do Y?" reads as unanswerable against those two buttons. The statement must hinge on a real distinction the learner could get wrong for a REASON — a boundary case, a confusable pair, a condition that must hold. Never simply negate a sentence from the segment: that tests whether they remember its wording, and a coin already scores 50%.',
        },
        normalize(raw) {
            const normalized = raw.correct_answer?.toString().toLowerCase().trim();
            if (normalized !== 'true' && normalized !== 'false') return null; // no honest key
            return {
                correct_answer: normalized === 'true' ? 'True' : 'False',
                explanation: sanitizeExplanation(text(raw.explanation)),
            };
        },
        grade: closedMatch,
    },

    short_answer: {
        guess: 0.05,
        grading: 'ai',
        authoring: {
            shape: '{"question": "...", "type": "short_answer", "correct_answer": "...", "explanation": "..."}',
            rule: `An open question answerable in 1-3 sentences; correct_answer is the model answer it will be graded against. It must be gradeable: state what a correct answer has to contain. ${FORM_FLAG_RULE}`,
        },
        normalize(raw) {
            const ca = text(raw.correct_answer);
            if (!ca) return null;
            const out = { correct_answer: ca, explanation: sanitizeExplanation(text(raw.explanation)) };
            if (readFormFlag(raw)) out.tests_form = true;
            return out;
        },
        grade: () => null,
    },

    /**
     * The learner TYPES THE ANSWER, and it is checked HERE, with no model.
     *
     * Recognising `om` among `in`, `op`, `om` is not the skill; a gap has
     * nothing to eliminate. `short_answer` cannot do this job: it is `grading:
     * 'ai'`, so it costs a model call and cannot sit on a saved quiz, which
     * must reach a verdict with no model.
     *
     * It grades `normalizeTyped` equality against the key or any `accept`
     * variant: spelling only. An answer that could be phrased several ways is a
     * `short_answer`.
     */
    fill_in: {
        // Typed, so nothing to eliminate: the same floor as the other typed
        // formats. A one-letter gap in a closed set (de/het) is sometimes hit
        // blind, so it is not lower.
        guess: 0.05,
        grading: 'local',
        authoring: {
            shape: '{"question": "... ___ ...", "type": "fill_in", "correct_answer": "<the answer, written exactly>", "accept": ["<another answer that is equally correct>"], "explanation": "..."}',
            rule: `A question answered by TYPING a short answer that has ONE definite written form — the missing word in a sentence, the form of a verb, the article, the term for a definition, the translation of a single word, the sentence that was dictated. Mark a gap in the sentence with "___". "correct_answer" is that answer ALONE, written exactly as it should be: no quotation marks, no "the answer is", no alternatives inside it. "accept" lists any OTHER answer that is equally correct — a synonym, a second admissible spelling, a word order that is also right — because a learner who was right and was marked wrong stops trusting the whole course; leave it out when there genuinely is only one. Capitals and punctuation are NOT graded and spelling IS. Never use this when the answer is something the learner could correctly phrase several ways, or when it is a number: those are "short_answer" and "numeric". ${FORM_FLAG_RULE}`,
        },
        normalize(raw) {
            const key = text(raw.correct_answer);
            // Nothing a learner could type would match a key that is entirely
            // punctuation — an unanswerable question measures nothing, so it is
            // dropped rather than served.
            if (!normalizeTyped(key)) return null;
            const out = {
                correct_answer: key,
                explanation: sanitizeExplanation(text(raw.explanation)),
            };
            if (Array.isArray(raw.accept)) {
                const seen = [normalizeTyped(key)];
                const accept = [];
                for (const variant of raw.accept) {
                    const written = text(variant);
                    const norm = normalizeTyped(written);
                    // A variant that grades the same as the key already counts;
                    // keeping it would only pad the key's margin ("also: Het").
                    if (!norm || seen.includes(norm)) continue;
                    seen.push(norm);
                    accept.push(written);
                    if (accept.length >= MAX_ACCEPTED_ANSWERS) break;
                }
                if (accept.length) out.accept = accept;
            }
            if (readFormFlag(raw)) out.tests_form = true;
            return out;
        },
        grade(q, answer, { forgiveSpelling = false } = {}) {
            const given = normalizeTyped(answer);
            if (!given) return false;
            if (acceptedAnswers(q).includes(given)) return true;
            return forgiveSpelling && spellingSlipOf(q, answer) !== null;
        },
    },

    /**
     * The learner TYPES A NUMBER they worked out.
     *
     * Four options can be back-substituted until one fits; typing the answer
     * removes that road. It grades LOCALLY, so a calculation can carry a mastery
     * check, which must reach a verdict with no model.
     *
     * `unit` is DISPLAYED beside the input and never graded. What is graded is
     * the number, within `tolerance`.
     */
    numeric: {
        // Nothing to eliminate, so this sits with the other typed formats: a
        // small whole-number answer can still be hit blind, which "write a
        // program" cannot.
        guess: 0.05,
        grading: 'local',
        authoring: {
            shape: '{"question": "...", "type": "numeric", "correct_answer": "9.81", "unit": "m/s^2", "tolerance": 0.01, "explanation": "..."}',
            rule: 'A question answered with ONE number the learner WORKS OUT — never a number they can read straight off the segment, which tests only whether they scrolled back. Say exactly what to compute and in which unit. "correct_answer" is the number ALONE: no unit, no words, no thousands separators, written to the significant figures the answer really has. "unit" is the unit the number must be in ("m/s^2", "kg", "%", or "" when it is a pure count) — it is shown beside the input and is never graded, so never ask for the unit in words. "tolerance" is how far off the answer may be, as an absolute amount in that unit: set it from the rounding the working forces, so a two-step calculation from values given to three significant figures gets a wider one than an exact count, which gets 0.',
        },
        normalize(raw) {
            const written = text(raw.correct_answer);
            const key = parseNumber(written);
            if (key === null) return null; // not a number: no honest key
            const out = {
                correct_answer: written,
                explanation: sanitizeExplanation(text(raw.explanation)),
            };
            const unit = text(raw.unit).replace(/\s+/g, ' ').slice(0, 16);
            if (unit) out.unit = unit;
            // A tolerance that is missing, not a number, negative, or so wide it
            // would accept half the answer's own size (which accepts the wrong
            // order of magnitude) falls back to the key's own precision rather
            // than failing the question — an unanswerable card measures nothing,
            // and this one is still gradeable.
            // `statedTolerance` reads a model's "none given" as missing.
            const stated = statedTolerance(raw.tolerance);
            const honest = Number.isFinite(stated) && stated >= 0
                && (key === 0 || stated <= Math.abs(key) * 0.5);
            out.tolerance = honest ? stated : defaultTolerance(written);
            return out;
        },
        grade(q, answer) {
            // A stored key can be written in a way `parseNumber` misreads ("3×10⁸"): the same text is still right.
            const given = text(answer) === String(q.correct_answer ?? '').trim() ? parseNumber(q.correct_answer) : typedNumber(answer)?.value ?? null;
            if (given === null) return false;
            const key = parseNumber(q.correct_answer);
            if (key === null) return false;
            const stated = statedTolerance(q.tolerance);
            const tol = Number.isFinite(stated) && stated >= 0 ? stated : defaultTolerance(q.correct_answer);
            return Math.abs(given - key) <= numericWindow(tol);
        },
    },

    /**
     * The learner WRITES CODE. `language` names the editor mode and tells the
     * grader what it is reading; `starter` is optional scaffolding (a signature,
     * a stub) that must never be the solution; `correct_answer` is a reference
     * solution, shown after grading. Graded by the checker on BEHAVIOUR, never
     * by text — a different variable name is not a wrong answer — so it needs a
     * model, exactly like a short answer; the fallback is a whitespace-blind
     * comparison that is honest about being ungraded.
     */
    code: {
        guess: 0.02,
        grading: 'ai',
        authoring: {
            shape: '{"question": "...", "type": "code", "language": "python", "starter": "def f(x):\\n    ...", "correct_answer": "<a complete reference solution>", "tests": [{"call": "f(2)", "expect": "4"}, {"call": "f(0)", "expect": "0"}, {"call": "f(-3)", "expect": "-6"}], "explanation": "..."}',
            rule: 'A SMALL programming task the learner solves by writing code: name the function or program to write, its inputs, what it must return or print, and one example call with its result. It must be solvable in at most 15 lines. "language" is the language the material uses (lowercase, e.g. "python", "javascript", "sql"). "starter" is OPTIONAL scaffolding — a signature or a stub with the body left out — and must never contain the solution. "correct_answer" is a complete, correct reference solution in that language, and nothing else: no prose, no fences. "tests" lists 3-8 INPUTS the app runs both the reference solution and the learner\'s code on, all of one kind: for a function, {"call": "<one expression that calls it>", "expect": "<the value it returns, written as a literal of that language>"}; for a program that reads its input, {"stdin": "<the input lines>", "expect": "<exactly what it prints>"}. Include the task\'s own example and at least one edge case the task allows; never an input the task rules out, and never a test that depends on randomness, the clock or the order of a set.',
        },
        normalize(raw) {
            const language = text(raw.language).toLowerCase();
            if (!LANGUAGE_TAG.test(language) || VISUAL_FENCES.has(language)) return null;
            let solution = decodeEscapedNewlines(text(raw.correct_answer));
            // A model that fences its solution despite the rule: unwrap rather
            // than drop — the fence is packaging, the code inside is the key.
            const fenced = solution.match(/^```[^\n]*\n([\s\S]*?)\n?```$/);
            if (fenced) solution = fenced[1].trim();
            if (solution.length < 3) return null;
            const out = { language, correct_answer: solution, explanation: sanitizeExplanation(text(raw.explanation)) };
            const starter = typeof raw.starter === 'string' ? decodeEscapedNewlines(raw.starter).replace(/\s+$/, '') : '';
            // Scaffolding that IS the answer gives the question away.
            if (starter.trim() && !sameCode(starter, solution)) out.starter = starter;
            const tests = normalizeCodeTests(raw.tests);
            if (tests.length) out.tests = tests;
            return out;
        },
        grade: () => null,
    },

    /**
     * The learner PUTS ITEMS IN ORDER. The model authors `items` in the CORRECT
     * order; the key is that order (as JSON, in `correct_answer`) and the
     * learner sees a shuffle. Graded locally on exact order: partial credit
     * would be a second scoring rule the engine does not have.
     */
    sequence: {
        guess: 0.05,
        grading: 'local',
        authoring: {
            shape: '{"question": "...", "type": "sequence", "items": ["first", "second", "third", "fourth"], "explanation": "..."}',
            rule: 'An ORDERING task, never a choice: "question" says what to put in order and by what (the steps of a procedure, chronology, cause before effect, size, precedence); "items" lists 3-7 short STEPS, EVENTS or STAGES — things that happen one after another — IN THE CORRECT ORDER, and the app shuffles them. Items are never alternative outcomes, explanations or answer options, and the learner never picks one: they arrange all of them. Every item must be a distinct thing whose place can be reasoned out; never number the items or hint at the order inside them. A procedure the segment teaches MAY be asked, applied to a new situation (a different dish, input or case) and with the steps in your own words rather than the segment\'s sentences.',
        },
        normalize(raw, { stored: fromFile = false } = {}) {
            const items = Array.isArray(raw.items)
                ? raw.items.filter(o => typeof o === 'string' && o.trim()).map(o => o.trim())
                : [];
            if (items.length < 3 || items.length > 8) return null;
            for (let i = 0; i < items.length; i++) {
                for (let j = i + 1; j < items.length; j++) {
                    if (sameOption(items[i], items[j])) return null; // two items that are one thing: no honest order
                }
            }
            // Strip a numbering the model added despite the rule ("1. Mix").
            const unnumber = (s) => s.replace(/^\s*(?:\d{1,2}|[a-hA-H])[.)]\s+/, '');
            let clean = items.map(unnumber);
            // A STORED ordering coming back through an import carries its key
            // beside the items as SERVED (shuffled). On that door a key that is
            // a list is the order, provided it holds exactly these items;
            // otherwise there is no honest order. A model writes its items IN
            // order and no key, so a stray `correct_answer` is ignored there.
            let stored = null;
            if (fromFile && Array.isArray(raw.correct_answer)) stored = raw.correct_answer;
            else if (fromFile && typeof raw.correct_answer === 'string') {
                try { stored = JSON.parse(raw.correct_answer); } catch { stored = null; }
            }
            if (Array.isArray(stored)) {
                const order = stored.map(s => (typeof s === 'string' ? unnumber(s.trim()) : ''));
                const sameItems = order.length === clean.length
                    && JSON.stringify([...order].sort()) === JSON.stringify([...clean].sort());
                if (!sameItems) return null;
                clean = order;
            }
            const key = JSON.stringify(clean);
            // The served order must differ from the key, or the question answers itself.
            let served = shuffled(clean);
            for (let tries = 0; tries < 8 && JSON.stringify(served) === key; tries++) served = shuffled(clean);
            if (JSON.stringify(served) === key) return null;
            return { items: served, correct_answer: key, explanation: sanitizeExplanation(text(raw.explanation)) };
        },
        grade(q, answer) {
            let given;
            try { given = JSON.parse(String(answer)); } catch { return false; }
            let key;
            try { key = JSON.parse(String(q.correct_answer)); } catch { return false; }
            if (!Array.isArray(given) || !Array.isArray(key) || given.length !== key.length) return false;
            return given.every((item, i) => text(item) === text(key[i]));
        },
    },

    /**
     * The learner BUILDS the answer from pieces put into gaps: a sentence from
     * its words, an equation from its coefficients, labels onto a figure.
     *
     * The stored shape adds `tokens` (the bank as served), so a course file
     * round-trips: the importer runs a stored question back through here and the
     * bank is drawn again from the key and distractors, never trusted from the
     * file.
     *
     * Graded LOCALLY on the whole arrangement: partial credit would be a second
     * scoring rule, and a mastery check must reach a verdict with no model.
     */
    assemble: {
        // A blind guess at the smallest allowed assembly is right one time in
        // six. `normalize` refuses an assembly a blind fill gets right more
        // than one time in four. The floor is the ordering's.
        guess: 0.05,
        grading: 'local',
        authoring: {
            shape: '{"question": "...", "type": "assemble", "template": "... ___ ... ___ ...", "correct_answer": ["<piece for gap 1>", "<piece for gap 2>"], "distractors": ["<a plausible piece that fits no gap>"], "reuse": false, "explanation": "..."}',
            rule: 'The learner BUILDS the answer by putting pieces into gaps: a sentence from its words (word order), a chemical equation from its coefficients, a term beside each description. "template" is the thing being built, with "___" for each gap (2-8 gaps); the text between gaps stays fixed, and a newline starts a new row. "correct_answer" lists, in gap order, the piece that fills each gap. "distractors" lists 1-3 plausible pieces that fit no gap: a wrong form of the same word, a wrong coefficient, a term from the same family. Every piece is short (a word or two, a number, a formula) and is not already written in the template or the question. Exactly one arrangement may be right: fix in the template, or say in the question, whatever would let a second one be right as well, or the question is refused. Set "reuse": true only when one piece may fill several gaps (coefficients, digits). Keep each $...$ formula inside one piece or one stretch of template, never across a gap. The question says what to build; it never copies the template or its ___, which the app draws under it. The app shuffles the pieces.',
        },
        normalize(raw, { stored: fromFile = false } = {}) {
            const template = typeof raw.template === 'string' ? decodeTemplateNewlines(raw.template).replace(/\r\n?/g, '\n').trim() : '';
            if (template.length > ASSEMBLE_LIMITS.maxTemplate) return null; // an essay with holes, not a thing to build
            const gaps = templateParts(template).length - 1;
            if (gaps < ASSEMBLE_LIMITS.minGaps || gaps > ASSEMBLE_LIMITS.maxGaps) return null;
            const authored = readPieces(raw.correct_answer);
            if (!authored || authored.length !== gaps) return null;
            const key = authored.map(cleanPiece);
            if (key.some(p => !p)) return null; // one bad piece: no honest key
            const reuse = raw.reuse === true;

            // A distractor that is also a key piece is a spare, not a
            // distractor; a second copy of one says nothing new. A bad one is
            // skipped — it is optional, and the question still stands.
            const seen = new Set(key.map(foldPiece));
            const distractors = [];
            for (const d of Array.isArray(raw.distractors) ? raw.distractors : []) {
                const p = cleanPiece(d);
                if (!p || seen.has(foldPiece(p))) continue;
                seen.add(foldPiece(p));
                distractors.push(p);
                if (distractors.length >= ASSEMBLE_LIMITS.maxDistractors) break;
            }

            let tokens;
            if (reuse) {
                // A palette: each piece once, numbers ascending. The order
                // depends on which pieces there are and never on the key's
                // order, so it says nothing the bank itself does not (a key
                // that happens to ascend, 1 2 3, ascends either way). A
                // shuffled row of coefficients would also read as a bug.
                const distinct = [...new Map([...key, ...distractors].map(p => [foldPiece(p), p])).values()];
                tokens = distinct.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
            } else {
                tokens = shuffled([...key, ...distractors]);
                for (let tries = 0; tries < 8 && servedInKeyOrder(tokens, key, distractors); tries++) tokens = shuffled(tokens);
                // Two key pieces leak in half of all draws, so the first draw
                // and eight re-draws still leave one in 512. Turning the row
                // by one always breaks the key's order (a key of identical
                // pieces has none to break).
                for (let turn = 1; turn < tokens.length && servedInKeyOrder(tokens, key, distractors); turn++) {
                    tokens = [...tokens.slice(1), tokens[0]];
                }
            }
            if (tokens.length < ASSEMBLE_LIMITS.minBank) return null; // fewer is a coin toss

            // Another arrangement that is equally right — buildable from this
            // bank, and not the key again. Only a file declares one (a person
            // wrote it): the verifier solves a model's assembly cold and
            // confirms ONE fill, so an order a model declared would be graded
            // right with nothing ever having read it. A model's question has
            // one right fill, and one that two fills answer is refused.
            const keyFold = JSON.stringify(key.map(foldPiece));
            const accept = [];
            for (const alt of fromFile && Array.isArray(raw.accept) ? raw.accept : []) {
                const pieces = readPieces(alt);
                if (!pieces || pieces.length !== gaps) continue;
                const clean = pieces.map(cleanPiece);
                if (clean.some(p => !p) || !bankHolds(tokens, clean, reuse)) continue;
                const fold = JSON.stringify(clean.map(foldPiece));
                if (fold === keyFold || accept.some(a => JSON.stringify(JSON.parse(a).map(foldPiece)) === fold)) continue;
                accept.push(JSON.stringify(clean));
                if (accept.length >= ASSEMBLE_LIMITS.maxAccept) break;
            }
            // Every right arrangement is one more way to be right by chance. A
            // bank so small, or so many arrangements accepted, that a blind
            // fill lands more often than at a multiple choice of four is not a
            // question this format can grade fairly at its guess floor.
            if ((1 + accept.length) / fillsPossible(tokens, gaps, reuse) > MAX_BLIND_HIT) return null;

            const out = { template, correct_answer: JSON.stringify(key), tokens };
            if (distractors.length) out.distractors = distractors;
            if (reuse) out.reuse = true;
            if (accept.length) out.accept = accept;
            out.explanation = sanitizeExplanation(text(raw.explanation));
            return out;
        },
        grade(q, answer) {
            const given = readPieces(answer, { holes: true });
            if (!given) return false;
            return arrangementsOf(q).some(a => a.length === given.length
                && a.every((p, i) => typeof given[i] === 'string' && foldPiece(given[i]) === foldPiece(p)));
        },
    },
};

export const FORMAT_IDS = Object.keys(ANSWER_FORMATS);

/** Guess floor per format — what BKT discounts a correct answer by. */
export const GUESS_BY_FORMAT = Object.fromEntries(FORMAT_IDS.map(id => [id, ANSWER_FORMATS[id].guess]));

/**
 * The format-specific half of normalising a raw generated question: the fields
 * the format owns, made honest, or null when no honest key can be identified.
 * `allow(format, id)` lets a reducer refuse formats it cannot grade in its own
 * setting (a saved quiz and its mastery check must stay gradeable without a model
 * unless the learner asked for that format by name). `stored: true` is the
 * import door, where a question comes back as this app SERVED it (an
 * ordering's items shuffled, its key beside them) rather than as a model
 * writes one.
 */
export function normalizeQuestionFormat(raw, { allow, stored = false } = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const format = ANSWER_FORMATS[raw.type];
    if (!format) return null;
    if (allow && !allow(format, raw.type)) return null;
    return format.normalize(raw, { stored });
}

/**
 * Local verdict for a closed format; null when the format needs the checker.
 * `forgiveSpelling` is the learner's `forgive_spelling` setting: it reaches
 * `fill_in` only (see `spellingSlipOf`).
 */
export function gradeLocally(question, answer, options = {}) {
    const format = ANSWER_FORMATS[question?.type];
    if (!format || format.grading !== 'local') return null;
    return format.grade(question, answer, options);
}

/**
 * Can this STORED question be graded at all? A stored row can carry a broken
 * key (an imported file, a hand edit). Both graders mark an unparseable key
 * WRONG, so without this a learner who answers correctly is recorded as not
 * knowing it. A question that fails is never served, which also keeps it out of
 * every score's total.
 * Mirror: `hasUsableKey` in `src/components/answer/formats.ts`.
 */
export function hasUsableKey(q) {
    if (!q || typeof q !== 'object') return false;
    const key = q.correct_answer;
    switch (q.type) {
        case 'multiple_choice': {
            const opts = Array.isArray(q.options) ? q.options.filter(o => text(o)) : [];
            const k = text(key).toLowerCase();
            return opts.length >= 2 && !!k && opts.some(o => text(o).toLowerCase() === k);
        }
        case 'true_false':
            return /^(true|false)$/i.test(text(String(key ?? '')));
        case 'sequence': {
            let k;
            try { k = JSON.parse(String(key)); } catch { return false; }
            return Array.isArray(k) && k.length >= 3 && k.length <= 8 && k.every(item => text(item))
                && Array.isArray(q.items) && q.items.length === k.length;
        }
        case 'assemble': {
            const k = readPieces(key);
            return !!k && k.length >= ASSEMBLE_LIMITS.minGaps && k.length <= ASSEMBLE_LIMITS.maxGaps
                && templateParts(q.template).length - 1 === k.length
                && bankHolds(q.tokens, k, q.reuse === true);
        }
        case 'numeric':
            return parseNumber(key) !== null;
        case 'fill_in':
            return acceptedAnswers(q).length > 0;
        case 'short_answer':
        case 'code':
            return !!text(key);
        default:
            return false;
    }
}

/** The JSON shape and the authoring rule a prompt states for one format. */
export function formatAuthoring(type) {
    return ANSWER_FORMATS[type]?.authoring || ANSWER_FORMATS.multiple_choice.authoring;
}
