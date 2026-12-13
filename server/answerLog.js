// server/answerLog.js — every answer, as the learner gave it.
//
// The evidence tables keep scores (`mastery_evidence`: a sitting's right and
// total). This keeps the answers behind them: one row per answer, with what
// was given, how it was judged, what the harness measured of it, how long it
// took and whether help came first. Written by the surface that writes the
// evidence, INSIDE the same transaction, so a row and the evidence it explains
// commit together or not at all. Nothing here decides teaching or scores;
// later readers (proof, adaptation) read it.
//
// A row is named by (surface, attempt_id, answer_index): one sitting holds
// many answers, and a replayed submit writes nothing (INSERT OR IGNORE).
// `item_ref` is the ref the item's flag sends (server/itemReports.js), so a
// report voids the item's rows (`voidAnswers`) and its Undo clears exactly
// those (`unvoidAnswers`), both inside the report's own transaction.
//
// What a row never holds: a credential (no writer reads one) and a path of
// the library (`scrub` below takes any out of what a learner or a model
// wrote). A photo is named by its hash, never its file.

import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import db, { NOW_ISO } from './database.js';
import { studyToday } from './studyDay.js';
import { dataPaths } from './paths.js';

/** Every surface that writes rows. A new one is added here, never made up by a caller. */
export const ANSWER_SURFACES = Object.freeze([
    'feed', 'quiz', 'mastery_check', 'drill', 'mock', 'claim', 'sight', 'paper', 'placement', 'widget',
]);

/** How an answer was judged. `not_marked`: no checker gave a verdict (an outage, a widget, a reply nobody marked). */
export const VERDICTS = Object.freeze(['right', 'partly', 'wrong', 'unsure', 'not_marked']);

/** Help before the answer: none, or Explain on its own question (`useExplainHelp`). */
export const HELP = Object.freeze({ none: 0, explain: 1 });

/** What one response may take; a longer one is cut to fit and flagged `truncated`. */
export const RESPONSE_MAX = 32 * 1024;
/** Measures, knobs and facets each; a writer's own data, so over this is refused rather than cut. */
export const DETAIL_MAX = 4 * 1024;
/** A time of a day or more is not a time to answer one item. */
const TIME_MAX_MS = 24 * 60 * 60 * 1000;

/** The verdict word for a grader's result. */
export function verdictOf({ correct = null, partial = false, unsure = false, notMarked = false } = {}) {
    if (notMarked) return 'not_marked';
    if (unsure) return 'unsure';
    if (correct === true) return 'right';
    if (partial) return 'partly';
    if (correct === false) return 'wrong';
    return 'not_marked';
}

/**
 * The verdict of a grader's result as a client sent it (`{ partial?, unsure? }`
 * beside the verdict `correct` the caller already read), or `not_marked` when
 * there is none. Read here, not by the scorer that calls it: half right is a
 * verdict to keep, and never a score (tools/partly-right-gates.mjs).
 */
export function verdictOfResult(result, { correct = null, notMarked = false } = {}) {
    const r = result && typeof result === 'object' ? result : null;
    return verdictOf({ correct: r ? correct : null, partial: r?.partial === true, unsure: r?.unsure === true, notMarked: notMarked || !r });
}

/**
 * A client's `{ latencyMs, shownMs }`, each whole milliseconds under a day, or
 * left out. Time to answer is never more than time on screen.
 */
export function readTiming(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const k of ['latencyMs', 'shownMs']) {
        const v = raw[k];
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < TIME_MAX_MS) out[k] = Math.round(v);
    }
    if (out.latencyMs != null && out.shownMs != null && out.latencyMs > out.shownMs) out.latencyMs = out.shownMs;
    return out;
}

let roots = null;
/** The library's own folders, each spelled with either slash, longest first. */
function libraryRoots() {
    if (roots) return roots;
    const { dataDir, dbPath, vaultRoot } = dataPaths();
    const set = new Set();
    for (const p of [vaultRoot, dirname(dbPath), dataDir]) {
        if (!p || p.length < 4) continue;
        set.add(p); set.add(p.replace(/\\/g, '/')); set.add(p.replace(/\//g, '\\'));
    }
    roots = [...set].sort((a, b) => b.length - a.length);
    return roots;
}

/** `value` with every library path in its strings replaced by `<library>`. */
function scrub(value) {
    if (typeof value === 'string') {
        let s = value;
        for (const r of libraryRoots()) if (s.includes(r)) s = s.split(r).join('<library>');
        return s;
    }
    if (Array.isArray(value)) return value.map(scrub);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v)]));
    return value;
}

/** A response as JSON, cut to `RESPONSE_MAX`: a long string keeps its start, anything else becomes the start of its JSON text. */
function responseJson(value) {
    if (value === undefined || value === null) return { json: null, truncated: 0 };
    const clean = scrub(value);
    const json = JSON.stringify(clean);
    if (json === undefined) return { json: null, truncated: 0 };
    if (json.length <= RESPONSE_MAX) return { json, truncated: 0 };
    const s = typeof clean === 'string' ? clean : json;
    // Escapes make the JSON longer than the text: shorten until it fits.
    let keep = RESPONSE_MAX - 2;
    let cut = JSON.stringify(s.slice(0, keep));
    while (cut.length > RESPONSE_MAX) { keep = Math.floor(keep * 0.9); cut = JSON.stringify(s.slice(0, keep)); }
    return { json: cut, truncated: 1 };
}

/** Plain JSON of an object of the writer's own (measures, knobs, facets), or null; throws over `DETAIL_MAX`. */
function detailJson(value, what) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'object') throw new AnswerLogError(`${what} must be an object or a list`);
    if (!Array.isArray(value) && !Object.keys(value).length) return null;
    const json = JSON.stringify(scrub(value));
    if (json.length > DETAIL_MAX) throw new AnswerLogError(`${what} must be at most ${DETAIL_MAX} characters of JSON`);
    return json;
}

export class AnswerLogError extends Error {
    constructor(message) { super(message); this.status = 400; }
}

let insert = null;
let nodeExists = null;

/**
 * Write the answers of one attempt. Call it inside the transaction that
 * writes their evidence (a `recordOnce` write, a paper's mark): it opens none
 * of its own beyond a savepoint, so a failure here fails that write too, and
 * a failure there leaves no row. `attemptId` null (an older client sent none)
 * names the attempt afresh, so nothing is deduplicated, as `recordOnce` does
 * not either. Each row:
 *   { index?, nodeId, itemRef?, format?, response?, verdict, measures?, knobs?,
 *     latencyMs?, shownMs?, confidence?, help?, instrumentId?, facets?, evidenceId? }
 * Returns how many rows were new.
 */
export const logAnswers = db.transaction((surface, attemptId, rows) => {
    if (!ANSWER_SURFACES.includes(surface)) throw new AnswerLogError(`Unknown answer surface "${surface}"`);
    const attempt = typeof attemptId === 'string' && attemptId ? attemptId : `x-${randomUUID()}`;
    insert ??= db.prepare(`
        INSERT OR IGNORE INTO answer_log (surface, attempt_id, answer_index, node_id, item_ref, knobs, format, response, truncated,
            verdict, measures, latency_ms, shown_ms, confidence, help, instrument_id, facets, evidence_id, day, created_at)
        VALUES (@surface, @attempt, @index, @nodeId, @itemRef, @knobs, @format, @response, @truncated,
            @verdict, @measures, @latencyMs, @shownMs, @confidence, @help, @instrumentId, @facets, @evidenceId, @day, ${NOW_ISO})
    `);
    // Any row the foreign key accepts: a topic in the bin keeps its answers for a restore.
    nodeExists ??= db.prepare('SELECT 1 FROM nodes WHERE id = ? /* with deleted */');
    const day = studyToday();
    let written = 0;
    (rows || []).forEach((r, i) => {
        if (!VERDICTS.includes(r.verdict)) throw new AnswerLogError(`Unknown verdict "${r.verdict}"`);
        const { json, truncated } = responseJson(r.response);
        const timing = readTiming({ latencyMs: r.latencyMs, shownMs: r.shownMs });
        const confidence = typeof r.confidence === 'number' && r.confidence >= 0 && r.confidence <= 1 ? r.confidence : null;
        written += insert.run({
            surface,
            attempt,
            index: Number.isInteger(r.index) ? r.index : i,
            // A topic deleted while its question was on screen: the answer
            // is kept without it rather than failing the write it rides in.
            nodeId: Number.isInteger(r.nodeId) && nodeExists.get(r.nodeId) ? r.nodeId : null,
            itemRef: typeof r.itemRef === 'string' && r.itemRef ? r.itemRef.slice(0, 200) : null,
            knobs: detailJson(r.knobs, 'knobs'),
            format: typeof r.format === 'string' && r.format ? r.format.slice(0, 40) : null,
            response: json,
            truncated,
            verdict: r.verdict,
            measures: detailJson(r.measures, 'measures'),
            latencyMs: timing.latencyMs ?? null,
            shownMs: timing.shownMs ?? null,
            confidence,
            help: Number.isInteger(r.help) && r.help > 0 ? r.help : HELP.none,
            instrumentId: Number.isInteger(r.instrumentId) ? r.instrumentId : null,
            facets: detailJson(r.facets, 'facets'),
            evidenceId: Number.isInteger(r.evidenceId) ? r.evidenceId : null,
            day,
        }).changes;
    });
    return written;
});

/** The ref the item's flag would send for a bank question, or null. */
export const questionRefOf = (q) => (q && typeof q.uuid === 'string' && q.uuid ? `q:${q.uuid}` : null);

/**
 * Void the standing rows of these items; returns their ids, which the report
 * keeps in its undo. Only inside the report's transaction (server/itemReports.js).
 */
let standingStmt = null;
let voidStmt = null;
let unvoidStmt = null;
export function voidAnswers(refs) {
    const list = [...new Set((refs || []).filter(r => typeof r === 'string' && r))];
    if (!list.length) return [];
    standingStmt ??= db.prepare('SELECT id FROM answer_log WHERE item_ref IN (SELECT value FROM json_each(?)) AND voided_at IS NULL ORDER BY id');
    const ids = standingStmt.all(JSON.stringify(list)).map(r => r.id);
    voidStmt ??= db.prepare(`UPDATE answer_log SET voided_at = ${NOW_ISO} WHERE id IN (SELECT value FROM json_each(?))`);
    if (ids.length) voidStmt.run(JSON.stringify(ids));
    return ids;
}

/** Clear exactly the rows a report voided. Only inside the undo's transaction. */
export function unvoidAnswers(ids) {
    const list = (ids || []).filter(Number.isInteger);
    if (!list.length) return;
    unvoidStmt ??= db.prepare('UPDATE answer_log SET voided_at = NULL WHERE id IN (SELECT value FROM json_each(?))');
    unvoidStmt.run(JSON.stringify(list));
}
