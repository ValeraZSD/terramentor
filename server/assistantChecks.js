/**
 * What the assistant prepares is CHECKED before the learner can press it.
 *
 * A proposal's words come from a model, and a card the learner adds is
 * reviewed for months on a schedule built to make it stick; a link is a
 * place they will be sent. So, before Add or Save is offered:
 *
 *   - a CARD is answered cold by a second call that never sees its back
 *     (`feed_drill_check`, the free pass the feed's own drills and cards go
 *     through), and a cold answer that differs gets one more look with both
 *     shown side by side and unlabelled (`card_arbiter`). A front the cold
 *     pass calls ambiguous is read once more WITH its back (`card_open_check`):
 *     most such questions only have answers of different depth. Only what that
 *     look rejects is DISPUTED — a back that is wrong, or a question with other
 *     answers as right as it; a different wording is not a wrong one.
 *     Like every verifier here it catches a slip and not a misconception the
 *     two calls share.
 *   - a LINK is opened once, when Save is pressed (`safeFetch`: every address
 *     vetted, the socket pinned), to see that the page exists, and its own
 *     <title> is read so the saved row says what the page says. Never before
 *     the press (`peekLink`), and only with the live web on: a link check is an
 *     outbound request like a web search, under the same switch.
 *
 * A verdict is `ok`, `disputed` (with the reason) or `unchecked` (with why: no
 * model, the web off, a timeout). A checker that cannot answer is not evidence
 * against the item — `unchecked` keeps it offered and says so. Verdicts are
 * kept by content (`assistant_checks`), so a re-read conversation, a second
 * device or the Add press itself reads the verdict instead of paying again.
 */
import crypto from 'node:crypto';
import db from './database.js';
import { generateResponse, AI_PROMPTS, TAUGHT_TEXT_CHARS } from './ai.js';
import { lessonSourcesFor, passagesForReading, taughtLesson } from './lessonSources.js';
import { sourceFor, languagePiece } from './promptContext.js';
import { getNodeLanguage } from './language.js';
import { storedSpaceIsStale, vecTableExists } from './embeddings.js';
import { parseObjectOrNull } from './agentic.js';
import { sameAnswer } from './feedQuality.js';
import { sameOption } from './questionOptions.js';
import { bankTitle } from './studyMaterial.js';
import { aiSentence, endpointBody, reachReason } from './clientError.js';
import { safeFetch } from './netSafety.js';
import { decodeText } from './httpBody.js';
import { sanitizeUrl } from './urlSafety.js';
import { webSearchEnabled } from './webContext.js';

/** How long a link check waits for the page, headers and body together. */
export const LINK_CHECK_TIMEOUT_MS = 10_000;
/** How much of a page is read for its title: the head is at the top. */
const LINK_READ_BYTES = 64 * 1024;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
// Which card check a stored verdict came from: 2 reads the topic's material,
// lessons and files, 3 reads a front called ambiguous once more with its back.
// A verdict from an earlier check is not reused.
const CARD_CHECK_GENERATION = 3;
// `reading`: a stamp of what the check reads (cardReadingStamp), so a verdict
// is reused only while the topic's text, lessons, language and the course's
// files are as they were when it was given.
export const cardCheckKey = (nodeId, front, back, reading = '') => sha(`card\u0000${CARD_CHECK_GENERATION}\u0000${Number(nodeId)}\u0000${String(front).trim()}\u0000${String(back).trim()}\u0000${reading}`);

let courseFilesStmt = null;
/**
 * What a card check of one topic reads, as a stamp: its material and lessons
 * (`sourceFor`), the course language, and which of the course's files hold
 * text (how many chunks, the newest). A file added, removed or read again, an
 * Overview or a lesson edited: the cards are checked again rather than keep a
 * verdict given on what the topic said before. Synchronous and model-free;
 * the passages themselves are found only when a check runs.
 */
export function cardReadingStamp(nodeId) {
    const projectId = db.prepare('SELECT project_id FROM live_nodes nodes WHERE id = ?').get(nodeId)?.project_id ?? null;
    courseFilesStmt ??= db.prepare(`
        SELECT COUNT(*) AS n, COALESCE(MAX(dc.id), 0) AS last
        FROM document_chunks dc JOIN live_documents d ON d.id = dc.document_id
        WHERE d.project_id = ? OR d.node_id IN (SELECT id FROM live_nodes nodes WHERE project_id = ?)
    `);
    const files = projectId == null ? { n: 0, last: 0 } : courseFilesStmt.get(projectId, projectId);
    return sha([
        sourceFor(nodeId, { lessons: taughtLesson(nodeId, TAUGHT_TEXT_CHARS) }).text,
        languagePiece(nodeId).text,
        files.n, files.last,
        projectId == null ? '' : searchState(projectId),
    ].join('\u0000'));
}

let embeddedStmt = null;
/**
 * Which passages a search finds depends on the vectors too, not only on the
 * chunks: how many of the course's chunks are embedded (indexing finishes
 * after a file is added) and in which space (a new embedding model re-embeds
 * every chunk under the same ids; a stale space searches by keyword alone).
 */
function searchState(projectId) {
    let embedded = 0;
    try {
        if (vecTableExists()) {
            embeddedStmt ??= db.prepare(`
                SELECT COUNT(*) AS n FROM vec_chunks WHERE rowid IN (
                    SELECT dc.id FROM document_chunks dc JOIN live_documents d ON d.id = dc.document_id
                    WHERE d.project_id = ? OR d.node_id IN (SELECT id FROM live_nodes nodes WHERE project_id = ?))
            `);
            embedded = embeddedStmt.get(projectId, projectId).n;
        }
    } catch { /* no vector table in this build: keyword search alone, counted as none */ }
    const space = db.prepare("SELECT value FROM settings WHERE key = 'embedding_space'").get()?.value ?? '';
    return `${embedded}\u0000${space}\u0000${storedSpaceIsStale() ? 'stale' : ''}`;
}
export const linkCheckKey = (url) => sha(`link\u0000${String(url).trim()}`);

const readStmt = () => db.prepare('SELECT verdict, reason, detail FROM assistant_checks WHERE key = ?');
const writeStmt = () => db.prepare(`
    INSERT INTO assistant_checks (key, kind, verdict, reason, detail, checked_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET verdict = excluded.verdict, reason = excluded.reason, detail = excluded.detail, checked_at = excluded.checked_at
`);

/** A stored verdict, or null. `unchecked` is never stored: the next look tries again. */
export function storedVerdict(key) {
    const row = readStmt().get(key);
    if (!row) return null;
    let detail = null;
    try { detail = row.detail ? JSON.parse(row.detail) : null; } catch { /* a verdict without its detail is still a verdict */ }
    return { verdict: row.verdict, reason: row.reason || null, ...(detail ? { detail } : {}) };
}

function remember(key, kind, v) {
    if (v.verdict === 'unchecked') return v;
    writeStmt().run(key, kind, v.verdict, v.reason || null, v.detail ? JSON.stringify(v.detail) : null, new Date().toISOString());
    return v;
}

/** One check per content at a time: a preview and an Add pressed together share it. */
const inFlight = new Map();
const once = (key, run) => {
    if (inFlight.has(key)) return inFlight.get(key);
    const p = run().finally(() => inFlight.delete(key));
    inFlight.set(key, p);
    return p;
};

/**
 * Check the cards of one message (at most a handful), grouped by topic so each
 * cold pass is asked about one subject. Returns one verdict per card, in order.
 */
export async function checkCards(cards, { signal } = {}) {
    const out = new Array(cards.length).fill(null);
    const todo = [];
    const stamps = new Map();
    const stampOf = (nodeId) => {
        if (!stamps.has(nodeId)) stamps.set(nodeId, cardReadingStamp(nodeId));
        return stamps.get(nodeId);
    };
    cards.forEach((c, i) => {
        const key = cardCheckKey(c.nodeId, c.front, c.back, stampOf(c.nodeId));
        const stored = storedVerdict(key);
        if (stored) out[i] = stored;
        else todo.push({ ...c, i, key });
    });
    const byTopic = new Map();
    for (const c of todo) {
        if (!byTopic.has(c.nodeId)) byTopic.set(c.nodeId, []);
        byTopic.get(c.nodeId).push(c);
    }
    for (const [nodeId, group] of byTopic) {
        const groupKey = group.map(c => c.key).join(',');
        const verdicts = await once(groupKey, async () => {
            // A reading that cannot be had leaves the cards unchecked, as a
            // model that cannot be asked does: a check without the text would
            // dispute a card about the learner's file.
            let reading;
            try {
                reading = await cardCheckReading(nodeId, group);
            } catch (err) {
                if (err?.name === 'AbortError') throw err;
                console.error('[assistant checks] reading the topic failed:', err?.message);
                return group.map(() => ({ verdict: 'unchecked', reason: "the topic's text could not be read" }));
            }
            return checkTopicCards(bankTitle(nodeId), group, { signal, ...reading });
        });
        group.forEach((c, k) => { out[c.i] = remember(c.key, 'card', verdicts[k]); });
    }
    return out;
}

/**
 * What the card check reads beside the cards (promptContext.js `sourceFor`):
 * the topic's material, its lessons, and the passages of the learner's files
 * the fronts match; never a linked page (nothing is opened before a press). A
 * card about the learner's own file has no answer from the subject alone. Never
 * the backs: the check answers cold.
 */
async function cardCheckReading(nodeId, group) {
    const grounding = await lessonSourcesFor(nodeId, {
        topicTitle: bankTitle(nodeId), partTitle: group.map(c => c.front).join(' '), links: false,
    });
    // A search that failed is not a search that found nothing: the cards stay
    // unchecked (checkCards), never judged and stored without their files.
    if (grounding.failed) throw new Error('the course files could not be searched');
    return {
        source: sourceFor(nodeId, { lessons: taughtLesson(nodeId, TAUGHT_TEXT_CHARS), passages: passagesForReading(grounding.passages) }).text,
        language: languagePiece(nodeId).text,
        locale: getNodeLanguage(nodeId)?.code,
    };
}

/** A word of a verdict, without the full stop or the bold some models give it. */
const wordOf = (v) => String(v ?? '').toLowerCase().replace(/^[\s*_"'`]+|[\s*_"'`.!]+$/g, '');

/** What the look at a front with its back says, as a verdict. */
const OPEN_VERDICT = {
    one: { verdict: 'ok', reason: null },
    many: { verdict: 'disputed', reason: 'the question has other right answers besides the one on the back' },
    wrong: { verdict: 'disputed', reason: 'a second AI checked the answer on the back and found it wrong' },
};

/**
 * The cold pass's word for a front with no single answer. In capitals, as it is
 * told to write it, it is always that. In other letters it may come with a full
 * stop, in bold or with its reason behind it; "Ambiguous grammar" is an answer.
 * The word alone may be either, so the look with the back settles it.
 */
const AS_TOLD = /^[\s*_"'`]*AMBIGUOUS(?![A-Za-z])/;
const NO_SINGLE_ANSWER = /^[\s*_"'`]*ambiguous[\s*_"'`]*(?:$|[.:;,(—–]|-\s)/i;
const calledOpen = (answer) => AS_TOLD.test(answer) || NO_SINGLE_ANSWER.test(answer);

/** Lines as they stand, less what nobody sees: how a line starts can be the answer (code, or what it prints). */
function asLines(s) {
    const lines = String(s ?? '').replace(/\r\n?/g, '\n').split('\n').map(l => l.trimEnd());
    const from = lines.findIndex(Boolean);
    return from < 0 ? '' : lines.slice(from, lines.findLastIndex(Boolean) + 1).join('\n');
}
/** What stands in quotes, whole. */
const QUOTED = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`)/;
const IN_MARKS = /^`([^`]+)`$/;
/**
 * One line of code: anything in code marks, a call, a flag, a comparison or a
 * value in quotes. Neither a formula in dollar signs, whose spaces mean nothing, nor
 * "copper(II)" is one.
 */
function isCode(line) {
    if (IN_MARKS.test(line.trim())) return true;
    const bare = line.split(QUOTED).filter((_, i) => i % 2 === 0).join('""');
    if (bare.trim() === '""') return true;
    if (/\$(?!\s)[^$]*(?<!\s)\$(?![A-Za-z_{])/.test(bare)) return false;
    return /(?<!\w)[A-Za-z_]\w+\((?!(?:[IVX]+|s|es|innen)\))/.test(bare) || /(?:^|\s)--?[A-Za-z]/.test(bare) || /[=!<>]=|=\s*""/.test(bare);
}
/** Code less the spaces outside quotes beside a round or curly bracket, a comma or a semicolon, and a full stop behind a call. */
const asCode = (line) => line.trim().replace(IN_MARKS, '$1').replace(/\)\.$/, ')').split(QUOTED)
    .map((part, i) => (i % 2 ? part : part.replace(/\s+/g, ' ').replace(/ ?([(){},;]) ?/g, '$1'))).join('');
/**
 * The two say the same. Where either has several lines, only the same lines do,
 * and code only in the same letters: the comparisons drop every space and the
 * case. What differs is not refused, it goes to the closer look. The front and
 * the course language say how a number reads.
 */
const matches = (answer, back, { stem = '', language = '' } = {}) => {
    const [a, b] = [asLines(answer), asLines(back)];
    if (a.includes('\n') || b.includes('\n')) return a === b;
    if (isCode(a) || isCode(b)) return asCode(a) === asCode(b);
    return sameOption(answer, back) || sameAnswer(answer, back, { stem, language });
};

/**
 * A reply's entries by their number, 1 to `count`; null when the numbers do not
 * say whose each is: from 0, one twice, or some without. Entries with no number
 * at all go by their order, when there is one for each. More than `count` is
 * only an extra once every card has its own.
 */
function byNumber(list, count, value) {
    const numbers = list.map(x => (/^\d+$/.test(String(x?.n ?? '')) ? Number(x.n) : null));
    if (list.every(x => x?.n == null)) return list.length === count ? new Map(list.map((x, k) => [k + 1, value(x)])) : null;
    const out = new Map();
    for (const [k, n] of numbers.entries()) {
        if (n === null || n < 1 || out.has(n)) return null;
        out.set(n, value(list[k]));
    }
    const extra = [...out.keys()].filter(n => n > count);
    if (extra.length && out.size - extra.length < count) return null;
    for (const n of extra) out.delete(n);
    return out;
}

/**
 * What the side-by-side look says of a card; '' when its word does not follow
 * from how it judged the two. A word that lets the back through needs the back
 * (`key`, 'a' or 'b') judged right in so many letters; one that refuses it
 * stands also when a judgement was left out or cannot be read.
 */
function pairWord(x, key) {
    const word = wordOf(x?.correct), a = wordOf(x?.A), b = wordOf(x?.B);
    if ((word === 'both' || word === key) && (key === 'a' ? a : b) !== 'right') return '';
    if (word === 'both' && (a !== 'right' || b !== 'right')) return '';
    const against = { a: ['wrong', 'right'], b: ['right', 'wrong'], both: ['wrong', 'wrong'], different: ['wrong', 'wrong'], neither: ['right', 'right'] }[word];
    return against && (a === against[0] || b === against[1]) ? '' : word;
}

async function checkTopicCards(title, group, { signal, source = '', language = '', locale = '' }) {
    const set = { title: `${title} — flashcards`, items: group.map(c => ({ prompt: c.front, answer: c.back, distractors: [] })) };
    let cold = null;
    try {
        const { system, user } = AI_PROMPTS.feed_drill_check(title, set, null, { cards: true, source, language });
        const resp = await generateResponse(user, system, [], { temperature: 0.1, signal, operation: 'assistant_check', callId: 'verify.card' });
        // With its line breaks: an answer can be code, or what it prints.
        const answers = parseObjectOrNull(resp, 'answers', { lineBreaks: true })?.answers;
        if (Array.isArray(answers)) cold = byNumber(answers, group.length, a => (a?.answer == null || !String(a.answer).trim() ? '' : asLines(a.answer)));
    } catch (err) {
        if (err?.name === 'AbortError') throw err;
        // The app's own sentence, never the error's: that one carries the address and the reply's body.
        // The Ollama client gives its status as `status_code`.
        const refused = err?.httpStatus == null && err?.status_code ? { httpStatus: err.status_code } : err;
        const { error, messageKey, params } = aiSentence(refused) ?? endpointBody(null, refused);
        return group.map(() => ({
            verdict: 'unchecked', reason: `the checking model could not be asked (${error})`,
            ...(messageKey ? { cause: { messageKey, ...(params ? { params } : {}) } } : {}),
            ...(err?.noModel === true ? { noModel: true } : {}),
        }));
    }
    if (!cold || cold.size === 0) return group.map(() => ({ verdict: 'unchecked', reason: 'the checking model gave no usable answer' }));

    const verdicts = group.map((c, i) => {
        let theirs = cold.get(i + 1);
        // The reader of a reply keeps a tab as its two letters, for TeX (\text).
        if (theirs && c.back.includes('\t') && !c.back.includes('\\t')) theirs = theirs.replaceAll('\\t', '\t');
        if (!theirs) return { verdict: 'unchecked', reason: 'the checking model skipped this card' };
        if (calledOpen(theirs)) return { verdict: 'open', theirs };
        if (matches(theirs, c.back, { stem: c.front, language: locale })) return { verdict: 'ok', reason: null };
        return { verdict: 'contested', theirs };
    });
    /** One more look at `count` cards, as `n` → its word; null when it could not be had. */
    async function look(reply, count, said) {
        try {
            const list = parseObjectOrNull(await reply, 'verdicts')?.verdicts;
            return Array.isArray(list) ? byNumber(list, count, said) : null;
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            return null;
        }
    }

    async function withTheBack(open) {
        if (!open.length) return;
        const { system, user } = AI_PROMPTS.card_open_check(title, open.map(({ i }) => group[i]), { source, language });
        const words = await look(generateResponse(user, system, [], { temperature: 0.1, signal, operation: 'assistant_check', callId: 'verify.card_open' }), open.length, x => wordOf(x?.verdict));
        open.forEach(({ i }, k) => {
            const word = words?.get(k + 1);
            verdicts[i] = Object.hasOwn(OPEN_VERDICT, word ?? '') ? OPEN_VERDICT[word] : { verdict: 'unchecked', reason: 'a second look could not be had' };
        });
    }

    async function sideBySide(contested) {
        if (!contested.length) return;
        // Side by side, unlabelled: a cold answer that differs is weak evidence on
        // its own (another spelling, a shorter form of the same answer).
        const rows = contested.map(({ v, i }, k) => {
            const keyFirst = k % 2 === 0;
            return { i, theirs: v.theirs, keyLabel: keyFirst ? 'a' : 'b', n: k + 1, prompt: group[i].front,
                a: keyFirst ? group[i].back : v.theirs, b: keyFirst ? v.theirs : group[i].back };
        });
        const { system, user } = AI_PROMPTS.card_arbiter(title, rows, { source, language });
        const words = await look(generateResponse(user, system, [], { temperature: 0.1, signal, operation: 'assistant_check', callId: 'verify.card_arbiter' }), rows.length, x => x);
        for (const r of rows) {
            const word = pairWord(words?.get(r.n), r.keyLabel);
            if (!['a', 'b', 'both', 'different', 'neither'].includes(word)) {
                verdicts[r.i] = { verdict: 'unchecked', reason: 'a second look could not be had' };
            } else if (word === 'both' || word === r.keyLabel) {
                verdicts[r.i] = { verdict: 'ok', reason: null };
            } else if (word === 'different') {
                verdicts[r.i] = OPEN_VERDICT.many;
            } else if (word === 'neither') {
                // It sided with nobody: the other answer is not shown as the right one.
                verdicts[r.i] = OPEN_VERDICT.wrong;
            } else {
                verdicts[r.i] = { verdict: 'disputed', reason: `a second model answered “${r.theirs.slice(0, 120)}”, and a closer look sided with it`, detail: { answer: r.theirs.slice(0, 200) } };
            }
        }
    }

    const of = (kind) => verdicts.map((v, i) => ({ v, i })).filter(x => x.v.verdict === kind);
    await Promise.all([sideBySide(of('contested')), withTheBack(of('open'))]);
    return verdicts;
}

/** The page's own title, from the first bytes of its HTML. */
export function pageTitle(html) {
    const m = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (!m) return null;
    const t = m[1]
        .replace(/<[^>]*>/g, '')
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&nbsp;/g, ' ')
        .replace(/\s+/g, ' ').trim();
    return t ? t.slice(0, 200) : null;
}

/**
 * What a link preview may say before anyone pressed anything: a URL the app
 * refuses, or a verdict an earlier Save stored. It opens NO page.
 *
 * The address is written by the model, which has read the turn's content;
 * opening it on draw would send that content to the host with nobody pressing.
 * Save opens the page (`checkLink`, from POST /api/assistant/links), and until
 * then the preview says `unopened`.
 */
export function peekLink(rawUrl) {
    const checked = sanitizeUrl(rawUrl);
    if (!checked.ok) return { verdict: 'disputed', reason: `not a link the app can open (${checked.reason})` };
    const url = checked.url;
    const stored = storedVerdict(linkCheckKey(url));
    if (stored) return stored;
    if (!webSearchEnabled()) return { verdict: 'unchecked', reason: 'web access is off, so the page was not opened', detail: { url } };
    return { verdict: 'unchecked', reason: 'the page is opened when Save is pressed', unopened: true, detail: { url } };
}

/**
 * Check a link: a URL the app accepts at all, then — with the live web on —
 * a page that answers 2xx, and its title. Returns `{ verdict, reason, detail:
 * { url, title } }`. Called on the learner's Save press only (see `peekLink`).
 */
export async function checkLink(rawUrl, { fetchImpl = safeFetch } = {}) {
    const checked = sanitizeUrl(rawUrl);
    // `refusal` is the whole sentence a learner reads when Save is refused
    // (urlSafety.js keys one per reason); `reason` stays the fragment the
    // preview and the model read.
    if (!checked.ok) {
        return {
            verdict: 'disputed', reason: `not a link the app can open (${checked.reason})`,
            refusal: { messageKey: checked.messageKey, params: checked.params ?? null },
        };
    }
    const url = checked.url;
    const key = linkCheckKey(url);
    const stored = storedVerdict(key);
    if (stored) return stored;
    if (!webSearchEnabled()) return { verdict: 'unchecked', reason: 'web access is off, so the page was not opened', detail: { url } };
    return once(key, async () => remember(key, 'link', await openPage(url, fetchImpl)));
}

async function openPage(url, fetchImpl) {
    const signal = AbortSignal.timeout(LINK_CHECK_TIMEOUT_MS);
    let res;
    try {
        res = await fetchImpl(url, { signal, headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'user-agent': 'Mozilla/5.0 (Terramentor link check)' } });
    } catch (err) {
        return { verdict: 'unchecked', reason: `the page ${reachReason(err)}`, detail: { url } };
    }
    try {
        // The reasons are read by a learner, so they are words; the status
        // stays on the verdict for anyone who needs it.
        if (res.status === 404 || res.status === 410) {
            return { verdict: 'disputed', reason: 'there is no page at that address', detail: { url, status: res.status } };
        }
        if (res.status < 200 || res.status >= 300) {
            // A 403 or a 429 is a site refusing robots, not a missing page.
            return { verdict: 'unchecked', reason: 'the site did not let the app open the page', detail: { url, status: res.status } };
        }
        let title = null;
        const type = res.headers.get('content-type') || '';
        if (/html/i.test(type)) {
            const reader = res.body?.getReader?.();
            // Bytes first, text after: the page names its charset (in the
            // header or a <meta>), and a windows-1251 title read as UTF-8 is
            // a row of replacement characters.
            const chunks = [];
            if (reader) {
                let read = 0;
                while (read < LINK_READ_BYTES) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    read += value.byteLength;
                    chunks.push(value);
                    if (/<\/title>/i.test(Buffer.concat(chunks).toString('latin1'))) break;
                }
                await reader.cancel().catch(() => {});
            }
            title = pageTitle(decodeText(Buffer.concat(chunks), type));
        } else {
            await res.body?.cancel?.().catch(() => {});
        }
        return { verdict: 'ok', reason: null, detail: { url, title } };
    } catch (err) {
        return { verdict: 'unchecked', reason: `the page could not be read (${reachReason(err)})`, detail: { url } };
    }
}
