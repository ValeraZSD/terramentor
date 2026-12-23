// Unified search engine with fuzzy matching.
//
// Each token is tried against a field in order of speed: exact, substring,
// word-start prefix, trigram similarity, Levenshtein distance (thresholds are
// the constants below).
//
// Multi-token queries ("machine learning"): every token must match within the
// same field; an entity scores its best field (average token score × field
// weight).

import db from './database.js';
import { LEAF_STATUS } from './today.js';

// Every result row is decorated with its project's name and colour. The statement
// is prepared once; the lookup is memoized in a Map created inside each search
// function, because many results share a project. The cache is deliberately NOT
// module-level: that would keep serving a renamed or recoloured project's old
// name.
const projectMetaStmt = db.prepare('SELECT name, color FROM live_projects projects WHERE id = ?');

function projectMeta(cache, projectId) {
    if (projectId == null) return undefined;
    if (!cache.has(projectId)) cache.set(projectId, projectMetaStmt.get(projectId));
    return cache.get(projectId);
}

// A topic result says the status every other surface says (`LEAF_STATUS`),
// read for the few rows that survive ranking, not for every row scored.
const leafStatusStmt = db.prepare(`SELECT ${LEAF_STATUS} AS status FROM live_nodes n WHERE n.id = ?`);

const FIELD_WEIGHTS = {
    title: 3.0,
    name: 3.0,
    summary: 2.0,
    description: 2.0,
    notes: 1.0,
    content: 1.0,
    front: 1.5,
    back: 1.5,
    url: 0.5,
    question: 1.5,
    // A setting (server/settingsSearch.js): its other words rank just under its
    // name, the line under it and the page it is on below that, its stored
    // row's name ("ui_scale") last.
    keywords: 2.5,
    help: 1.5,
    path: 1.0,
    key: 0.8,
    // Its name, other words and line at once, for a query whose words fall in
    // different ones ("dark theme": "theme" the name, "dark" another word).
    all: 1.2,
};

const MIN_TRIGRAM_SIMILARITY = 0.22;
const MAX_LEVENSHTEIN_DISTANCE = 2;
const MIN_QUERY_LENGTH = 2;

export function levenshtein(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;

    if (a.length > b.length) [a, b] = [b, a];

    const aLen = a.length;
    const bLen = b.length;
    let prev = new Uint16Array(aLen + 1);
    let curr = new Uint16Array(aLen + 1);

    for (let i = 0; i <= aLen; i++) prev[i] = i;

    for (let j = 1; j <= bLen; j++) {
        curr[0] = j;
        const bj = b[j - 1];
        for (let i = 1; i <= aLen; i++) {
            curr[i] = a[i - 1] === bj
                ? prev[i - 1]
                : 1 + Math.min(prev[i - 1], prev[i], curr[i - 1]);
        }
        [prev, curr] = [curr, prev];
    }
    return prev[aLen];
}

function trigramSet(str) {
    const s = new Set();
    const padded = `  ${str} `;
    for (let i = 0; i <= padded.length - 3; i++) s.add(padded.slice(i, i + 3));
    return s;
}

function trigramSimilarity(a, b) {
    const sa = trigramSet(a);
    const sb = trigramSet(b);
    if (sa.size === 0 || sb.size === 0) return 0;
    let hit = 0;
    for (const t of sa) { if (sb.has(t)) hit++; }
    return hit / Math.max(sa.size, sb.size);
}

/**
 * A field's text ready to rank, or null for an empty one (nothing matches
 * it): lowered once, and how many distinct trigrams it holds, counted only as
 * far as a search has needed (`whole` once the count reached the end).
 */
function searchField(text) {
    if (text == null) return null;
    const lower = String(text).toLowerCase();
    return lower ? { lower, trigrams: 0, whole: false } : null;
}

/** The field's distinct trigram count if it is at most `most`, else -1. */
function trigramCountUpTo(field, most) {
    if (field.trigrams > most) return -1;
    if (!field.whole) {
        // The trigrams of `  ${lower} ` (trigramSet's padding), each as one
        // number of its three UTF-16 units: no string per trigram.
        const s = field.lower;
        const seen = new Set();
        let a = 32, b = 32, i = 0;
        for (; i <= s.length && seen.size <= most; i++) {
            const c = i < s.length ? s.charCodeAt(i) : 32;
            seen.add((a * 65536 + b) * 65536 + c);
            a = b; b = c;
        }
        field.trigrams = seen.size;
        field.whole = i > s.length;
        if (field.trigrams > most) return -1;
    }
    return field.trigrams;
}

/**
 * `trigramSimilarity(word, field)` when it reaches MIN_TRIGRAM_SIMILARITY,
 * else 0. The similarity divides the shared trigrams (at most the word's) by
 * the larger set, so a field with more than the word's count / the minimum
 * distinct trigrams cannot reach it: that is every topic's text, ruled out
 * after a few dozen characters (and, once counted, at no cost) instead of
 * being read whole for every word of every search, which was most of a
 * search's time. The `+ 1` keeps the cut clear of rounding at the bound. A
 * shared trigram is one the padded field contains.
 */
function trigramScore(trigrams, field) {
    const size = trigramCountUpTo(field, trigrams.size / MIN_TRIGRAM_SIMILARITY + 1);
    if (size < 0) return 0;
    if (trigrams.size === 0 || size === 0) return 0;
    const padded = `  ${field.lower} `;
    const larger = Math.max(trigrams.size, size);
    let hit = 0;
    let left = trigrams.size;
    for (const t of trigrams) {
        left--;
        if (padded.includes(t)) hit++;
        // Even if every trigram left were shared, the field falls short.
        else if ((hit + left) / larger < MIN_TRIGRAM_SIMILARITY) return 0;
    }
    const sim = hit / larger;
    return sim >= MIN_TRIGRAM_SIMILARITY ? sim : 0;
}

/**
 * Split a query or a field into searchable words.
 *
 * Keeps every LETTER and DIGIT in any script and treats everything else as a
 * separator. An allowlist of ranges would silently drop whole alphabets
 * (Cyrillic, Greek, Hebrew, Arabic, Hangul, and kana, which sits outside the CJK
 * ideograph range), turning a query into zero tokens and an empty result.
 * Combining MARKS (`\p{M}`) stay inside their word: Hindi and Thai write
 * vowels and the virama as marks, and as separators they cut "थीम" into
 * single letters, each then dropped as too short.
 *
 * `\p{L}`, `\p{M}` and `\p{N}` need the `u` flag.
 */
export function extractWords(str) {
    return String(str ?? '').toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
        .trim()
        .split(/\s+/)
        .filter(w => w.length >= MIN_QUERY_LENGTH);
}

//
// Single-token matching against one text field
// Returns { score, matchType } or null
//

function matchToken(token, text) {
    return matchField(prepareToken(token), { lower: text.toLowerCase(), trigrams: 0, whole: false });
}

/** A query word lowered once, with its trigrams, for `matchField`. */
function prepareToken(token) {
    const lt = token.toLowerCase();
    return { lt, trigrams: trigramSet(lt) };
}

// No word-start step after `contains`: a word of the text is a piece of the
// lowered text, so a word that starts with the token holds it, and `contains`
// has already answered.
function matchField({ lt, trigrams }, field) {
    const ltext = field.lower;
    if (lt.length < MIN_QUERY_LENGTH) return null;

    if (ltext === lt)
        return { score: 1.0, matchType: 'exact' };

    const idx = ltext.indexOf(lt);
    if (idx !== -1) {
        const posBonus = 1 - Math.min(idx / ltext.length, 0.4);
        return { score: 0.70 + posBonus * 0.10, matchType: 'contains' };
    }

    const tri = trigramScore(trigrams, field);
    if (tri)
        return { score: tri * 0.55, matchType: 'trigram' };

    // 5. Levenshtein — only for short candidates to limit cost
    if (ltext.length <= lt.length + MAX_LEVENSHTEIN_DISTANCE + 5) {
        const d = levenshtein(lt, ltext);
        if (d <= MAX_LEVENSHTEIN_DISTANCE) {
            const maxLen = Math.max(lt.length, ltext.length);
            return { score: (1 - d / maxLen) * 0.45, matchType: 'levenshtein' };
        }
    }

    return null;
}

//
// Multi-token matching against a single field
// Returns the average score across all tokens, or null if any token
// fails to match.
//

const TYPE_RANK = { exact: 0, contains: 1, wordStart: 2, trigram: 3, levenshtein: 4 };

// `tokens` here and below are prepared ones (`prepareToken`); `field` is a
// `searchField`, null for a missing or empty one.
function matchTokensInField(tokens, field) {
    if (!field) return null;
    let total = 0;
    let bestType = 'exact';
    const typeRank = TYPE_RANK;

    for (const tok of tokens) {
        const m = matchField(tok, field);
        if (!m) return null;
        total += m.score;
        if (typeRank[m.matchType] > (typeRank[bestType] ?? 99))
            bestType = m.matchType;
    }
    return { score: total / tokens.length, matchType: bestType };
}

//
// Score a single entity against a multi-token query
// fields: { fieldName: searchField(fieldValue), ... }, in the order a tie goes
// to the first
// Returns { score, bestField, matchType } or null
//

function scoreEntity(tokens, fields) {
    let bestScore = 0;
    let bestField = null;
    let bestType = null;

    for (const [name, field] of Object.entries(fields)) {
        if (field == null) continue;
        const m = matchTokensInField(tokens, field);
        if (!m) continue;
        const weight = FIELD_WEIGHTS[name] ?? 1.0;
        const scored = m.score * weight;
        if (scored > bestScore) {
            bestScore = scored;
            bestField = name;
            bestType = m.matchType;
        }
    }

    if (bestScore === 0) return null;
    return { score: bestScore, bestField, matchType: bestType };
}

//
// Highlight helper: find character ranges that matched
// Returns array of { start, end } for highlighting
//

function findMatchRanges(query, text) {
    const ranges = [];
    const tokens = extractWords(query);
    const ltext = text.toLowerCase();

    for (const tok of tokens) {
        const lt = tok.toLowerCase();
        let start = 0;
        while (true) {
            const idx = ltext.indexOf(lt, start);
            if (idx === -1) break;
            ranges.push({ start: idx, end: idx + lt.length });
            start = idx + 1;
        }
    }

    if (ranges.length === 0) return [];
    ranges.sort((a, b) => a.start - b.start);
    const merged = [ranges[0]];
    for (let i = 1; i < ranges.length; i++) {
        const last = merged[merged.length - 1];
        if (ranges[i].start <= last.end) {
            last.end = Math.max(last.end, ranges[i].end);
        } else {
            merged.push(ranges[i]);
        }
    }
    return merged;
}

/**
 * Search across all entities.
 *
 * @param {string} query  - Raw search string
 * @param {object} opts
 *   projectId {number|null} - Scope to one project
 *   limit     {number}      - Max results per category (default 10)
 * @returns {{ projects:[], nodes:[], resources:[], documents:[] }}
 */
export function searchAll(query, opts = {}) {
    // `notes: false` searches without the learner's private notes, for a reader
    // that is not the app's own model (an outside agent, server/agentReads.js):
    // not shown, and not ranked on either, or a hit on a word found only in the
    // notes would still say what they contain.
    const { projectId = null, limit = 10, notes = true } = opts;
    const tokens = extractWords(query);
    if (tokens.length === 0) return emptyResult();
    const words = tokens.map(prepareToken);

    return {
        projects: searchProjects(words, limit),
        nodes: searchNodes(tokens, words, projectId, limit, notes),
        resources: searchResources(tokens, words, projectId, limit),
        documents: searchDocuments(tokens, projectId, limit),
    };
}

/**
 * Rank any list by the same matcher and scoring as the library: every word of
 * the query in one field, the best field by its weight. `fieldsOf(item)` gives
 * the item's texts by field name (FIELD_WEIGHTS), in the order a tie goes to
 * the first. Best first, at most `limit`; each row is
 * `{ item, score, field, matchType }`.
 * @template T
 * @param {string} query
 * @param {T[]} items
 * @param {(item: T) => Record<string, string | null | undefined>} fieldsOf
 * @param {number} [limit]
 * @returns {{ item: T, score: number, field: string, matchType: string }[]}
 */
export function rankItems(query, items, fieldsOf, limit = 10) {
    return rankPrepared(query, items.map(item => ({ item, fields: prepareFields(fieldsOf(item)) })), limit);
}

/**
 * An item's texts by field, made ready for `rankPrepared`. Kept, they carry
 * their trigram counts from one query to the next, so a fixed list (the
 * settings) is ranked without lowering and counting it again.
 * @param {Record<string, string | null | undefined>} texts
 */
export function prepareFields(texts) {
    return Object.fromEntries(Object.entries(texts).map(([name, text]) => [name, searchField(text)]));
}

/**
 * `rankItems` over items whose fields are already prepared (`prepareFields`).
 * @template T
 * @param {string} query
 * @param {{ item: T, fields: Record<string, unknown> }[]} rows
 * @param {number} [limit]
 * @returns {{ item: T, score: number, field: string, matchType: string }[]}
 */
export function rankPrepared(query, rows, limit = 10) {
    const words = extractWords(query).map(prepareToken);
    if (words.length === 0) return [];
    const hits = [];
    for (const { item, fields } of rows) {
        const m = scoreEntity(words, fields);
        if (m) hits.push({ item, score: m.score, field: m.bestField, matchType: m.matchType });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

export { findMatchRanges };

function emptyResult() {
    return { projects: [], nodes: [], resources: [], documents: [] };
}

function searchProjects(words, limit) {
    const rows = db.prepare(`
        SELECT id, name, description, summary, color, icon
        FROM live_projects projects
    `).all();

    return rankAndSlice(rows, words, r => ({
        name: searchField(r.name),
        description: searchField(r.description),
        summary: searchField(r.summary),
    }), r => ({
        type: 'project',
        projectId: r.id,
        title: r.name,
        color: r.color,
        icon: r.icon,
        matchField: null,
        snippet: '',
        matchRanges: [],
    }), limit, r => r.name);
}

// The text the library search ranks, read once and kept while the library
// does not change.
//
// Ranking reads every topic's title, text and notes and every link's title
// and address: about 2 MB on a library of 5,000 topics. Reading that out of
// SQLite and lowering it took longer than the ranking, for every search, and
// a learner typing sends a search per pause. Kept, a search after the first
// only ranks.
//
// Kept only while it is the library's text: each search compares the
// connection's write count (`total_changes()`, every row written through this
// connection, triggers included) and `PRAGMA data_version` (a write committed
// by any other connection or process) with the pair read when it was built,
// and any write since builds it again. The pair is read BEFORE the rows, so a
// write landing between the two is rebuilt for at the next search, never
// missed. Dropped when no search has asked for it for CORPUS_IDLE_MS.
//
// Rows are in id order, the order the whole-library queries read them in
// (a tie on score and title keeps it).
const CORPUS_IDLE_MS = 2 * 60 * 1000;
const dataVersionStmt = db.prepare('PRAGMA data_version').pluck();
const totalChangesStmt = db.prepare('SELECT total_changes()').pluck();
const corpusNodesStmt = db.prepare(`
    SELECT n.id, n.project_id, n.title, n.description, n.notes, n.status
    FROM live_nodes n
    WHERE n.is_note = 0
    ORDER BY n.id
`);
const corpusResourcesStmt = db.prepare(`
    SELECT r.id, r.node_id, r.title, r.url, r.type,
           n.project_id, n.title as node_title
    FROM live_resources r
    JOIN live_nodes n ON n.id = r.node_id
    ORDER BY r.id
`);
// A topic's own text, for the snippet of one that made the cut.
const nodeTextStmt = db.prepare('SELECT title, description, notes FROM live_nodes WHERE id = ?');

let corpus = null;
let corpusTimer = null;
let corpusBuilds = 0;

function libraryStamp() {
    return `${dataVersionStmt.get()}:${totalChangesStmt.get()}`;
}

function readCorpus(stamp) {
    corpusBuilds++;
    return {
        stamp,
        nodes: corpusNodesStmt.all().map(r => ({
            id: r.id, project_id: r.project_id, title: r.title, status: r.status,
            fields: { title: searchField(r.title), description: searchField(r.description), notes: searchField(r.notes) },
        })),
        resources: corpusResourcesStmt.all().map(r => ({
            ...r, fields: { title: searchField(r.title), url: searchField(r.url) },
        })),
    };
}

function searchCorpus() {
    const stamp = libraryStamp();
    if (corpus?.stamp !== stamp) {
        // Inside an open transaction the rows read may be rolled back, and a
        // rollback moves neither number of the stamp: read them for this
        // search only, never kept.
        if (db.inTransaction) return readCorpus(stamp);
        corpus = readCorpus(stamp);
    }
    if (corpusTimer) corpusTimer.refresh();
    else {
        corpusTimer = setTimeout(() => { corpus = null; corpusTimer = null; }, CORPUS_IDLE_MS);
        corpusTimer.unref?.();
    }
    return corpus;
}

/** How many times the kept text was read from the library (tools/search-tokenizer-gates.mjs). */
export function searchCorpusBuilds() {
    return corpusBuilds;
}

const inScope = (rows, projectId) => (projectId ? rows.filter(r => r.project_id === Number(projectId)) : rows);

function searchNodes(tokens, words, projectId, limit, withNotes = true) {
    const pCache = new Map();
    const rows = inScope(searchCorpus().nodes, projectId);

    const searched = withNotes
        ? (r) => r.fields
        : (r) => ({ title: r.fields.title, description: r.fields.description });
    const top = rankAndSlice(rows, words, searched, (r, { bestField }) => {
        const project = projectMeta(pCache, r.project_id);
        const snippet = bestField === 'title'
            ? ''
            : (nodeTextStmt.get(r.id)?.[bestField] ?? '').slice(0, 120).replace(/\n/g, ' ');
        const matchRanges = findMatchRanges(tokens.join(' '), snippet || r.title);

        return {
            type: 'node',
            projectId: r.project_id,
            projectName: project?.name,
            projectColor: project?.color,
            nodeId: r.id,
            title: r.title,
            status: r.status,
            matchField: bestField,
            snippet,
            matchRanges,
        };
    }, limit);
    for (const item of top) item.status = leafStatusStmt.get(item.nodeId)?.status ?? item.status;
    return top;
}

function searchResources(tokens, words, projectId, limit) {
    const pCache = new Map();
    const rows = inScope(searchCorpus().resources, projectId);

    return rankAndSlice(rows, words, r => r.fields, r => {
        const project = projectMeta(pCache, r.project_id);
        return {
            type: 'resource',
            projectId: r.project_id,
            projectName: project?.name,
            projectColor: project?.color,
            nodeId: r.node_id,
            nodeTitle: r.node_title,
            title: r.title,
            url: r.url,
            resourceType: r.type,
            matchField: 'title',
            snippet: '',
            matchRanges: findMatchRanges(tokens.join(' '), r.title),
        };
    }, limit);
}

function searchDocuments(tokens, projectId, limit) {
    const pCache = new Map();
    const queryStr = tokens.join(' ');

    let rows;
    try {
        const ftsQuery = tokens.map(t => `${t}*`).join(' ');
        if (projectId) {
            rows = db.prepare(`
                SELECT d.id, d.title, d.node_id, d.project_id,
                       dc.content as snippet
                FROM documents_fts fts
                JOIN document_chunks dc ON dc.id = fts.rowid
                JOIN live_documents d ON d.id = dc.document_id
                WHERE documents_fts MATCH ?
                  AND d.project_id = ?
                ORDER BY rank
                LIMIT ?
            `).all(ftsQuery, projectId, limit * 3);
        } else {
            rows = db.prepare(`
                SELECT d.id, d.title, d.node_id, d.project_id,
                       dc.content as snippet
                FROM documents_fts fts
                JOIN document_chunks dc ON dc.id = fts.rowid
                JOIN live_documents d ON d.id = dc.document_id
                WHERE documents_fts MATCH ?
                ORDER BY rank
                LIMIT ?
            `).all(ftsQuery, limit * 3);
        }
    } catch {
        // FTS5 not available — fallback to LIKE
        const likeQuery = `%${queryStr}%`;
        if (projectId) {
            rows = db.prepare(`
                SELECT d.id, d.title, d.node_id, d.project_id,
                       SUBSTR(d.content, 1, 200) as snippet
                FROM live_documents d
                WHERE d.project_id = ?
                  AND (d.title LIKE ? OR d.content LIKE ?)
                LIMIT ?
            `).all(projectId, likeQuery, likeQuery, limit);
        } else {
            rows = db.prepare(`
                SELECT d.id, d.title, d.node_id, d.project_id,
                       SUBSTR(d.content, 1, 200) as snippet
                FROM live_documents d
                WHERE d.title LIKE ? OR d.content LIKE ?
                LIMIT ?
            `).all(likeQuery, likeQuery, limit);
        }
    }

    // Deduplicate by document id (multiple chunks may match)
    const seen = new Set();
    const results = [];
    for (const r of rows) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);

        const project = projectMeta(pCache, r.project_id);
        results.push({
            type: 'document',
            projectId: r.project_id,
            projectName: project?.name,
            projectColor: project?.color,
            documentId: r.id,
            nodeId: r.node_id,
            title: r.title,
            matchField: 'content',
            snippet: (r.snippet || '').slice(0, 150).replace(/\n/g, ' '),
            matchRanges: findMatchRanges(queryStr, (r.snippet || '').slice(0, 150)),
            score: 0.5, // FTS5 already ranked these
        });
    }

    return results.slice(0, limit);
}

// `localeCompare` with no arguments, as one reusable collator: the same order, without building one per comparison.
const byTitle = new Intl.Collator().compare;

/**
 * The `limit` best rows, each made into a result by `mapFn(row, score)`. Ties go by
 * `titleOf` (the result's own title). Only the rows kept are mapped: a short
 * query ("en") matches most of the library, and each result costs a snippet,
 * highlight ranges and a project lookup.
 */
function rankAndSlice(rows, words, fieldsFn, mapFn, limit, titleOf = r => r.title) {
    const scored = [];

    for (const row of rows) {
        const result = scoreEntity(words, fieldsFn(row));
        if (!result) continue;
        scored.push({ row, result, title: titleOf(row) || '' });
    }

    scored.sort((a, b) => b.result.score - a.result.score || byTitle(a.title, b.title));

    return scored.slice(0, limit).map(({ row, result }) => {
        const item = mapFn(row, result);
        item.score = result.score;
        item.matchField = item.matchField || result.bestField;
        return item;
    });
}

/**
 * Top node titles matching a prefix.
 */
export function quickSuggest(prefix, projectId, limit = 8) {
    const pCache = new Map();
    const lp = prefix.toLowerCase().trim();
    if (lp.length < 1) return [];

    let rows;
    if (projectId) {
        rows = db.prepare(`
            SELECT n.id, n.title, ${LEAF_STATUS} AS status, n.project_id
            FROM live_nodes n
            WHERE n.project_id = ? AND n.is_note = 0 AND LOWER(n.title) LIKE ?
            ORDER BY
                CASE WHEN LOWER(n.title) = ? THEN 0
                     WHEN LOWER(n.title) LIKE ? THEN 1
                     ELSE 2 END,
                n.position
            LIMIT ?
        `).all(projectId, `${lp}%`, lp, `${lp}%`, limit);
    } else {
        rows = db.prepare(`
            SELECT n.id, n.title, ${LEAF_STATUS} AS status, n.project_id
            FROM live_nodes n
            WHERE n.is_note = 0 AND LOWER(n.title) LIKE ?
            ORDER BY
                CASE WHEN LOWER(n.title) = ? THEN 0
                     WHEN LOWER(n.title) LIKE ? THEN 1
                     ELSE 2 END,
                n.position
            LIMIT ?
        `).all(`${lp}%`, lp, `${lp}%`, limit);
    }

    return rows.map(r => {
        const project = projectMeta(pCache, r.project_id);
        return {
            type: 'node',
            projectId: r.project_id,
            projectName: project?.name,
            projectColor: project?.color,
            nodeId: r.id,
            title: r.title,
            status: r.status,
        };
    });
}

export default {
    searchAll,
    quickSuggest,
    levenshtein,
    trigramSimilarity,
    matchToken,
    scoreEntity,
    findMatchRanges,
};