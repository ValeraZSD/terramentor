// server/syncMastery.js — a topic's estimate on a sync master (plan 5.5).
//
// The master's number is the number. Evidence, claims and head starts travel
// up as rows; the master folds each arriving row into its topic once, in the
// order it arrives, with the arithmetic the app runs (masteryFold.js), and the
// topic's whole `node_mastery` row travels down as the master's word:
//   - a new evidence row: one fold, as mastery.js applyAttempt folds it, with
//     nothing inserted; a placement answer moves no estimate (its seed does);
//   - an evidence row changed, removed or put back (a reported item, its
//     undo): the topic is replayed from its seed and its counters move by the
//     change, as mastery.js rescoreNode does;
//   - a new claim: its step (claims.js), from the estimate here, judged
//     against the claim's own evidence mark and the claims that came before
//     it here;
//   - a head start (the `seed` columns): taken while the topic is unmeasured
//     here, as applySeededPrior takes it, and the estimate is then the larger
//     seed (with a right claim's standing lift). A head start withdrawn from a
//     topic measured here is replayed from what is left, as forgetSeed does.
// A desktop never sends the estimate itself (syncMaster.js refuses it) and
// shows its own while it has rows the master has not folded (syncDevice.js).
//
// The rates are this library's: the learner's fitted ones (`bkt_params`, a
// setting every copy shares), else the defaults.
//
// No database import: syncMaster.js hands in its context.

import {
    claimStep, fittedRates, foldObservation, guessOf, practiceCeiling, ratesOf, replayEvidence,
} from './masteryFold.js';
import { readableTime, timeMs } from './syncWire.js';

/** The head-start columns, by kind (mastery.js SEED_COLUMNS). */
const SEEDS = {
    transfer: { prior: 'transferred_prior', sources: 'transfer_sources', at: 'transfer_at' },
    placement: { prior: 'placement_prior', sources: 'placement_sources', at: 'placement_at' },
};
export const SEED_COLUMNS = Object.values(SEEDS).flatMap(s => [s.prior, s.sources, s.at]);

/**
 * Each answer format's guess floor: answerFormats.js GUESS_BY_FORMAT, which
 * this module cannot import (it opens the library). tools/mastery-gates.mjs
 * checks the two agree.
 */
export const FORMAT_GUESS = Object.freeze({
    multiple_choice: 0.25, true_false: 0.5, short_answer: 0.05, fill_in: 0.05,
    numeric: 0.05, code: 0.02, sequence: 0.05, assemble: 0.05,
});

/** settingsStore.js getGateConfig's pass line when none is set; the gate checks the two agree. */
export const DEFAULT_THRESHOLD = 0.85;

const settingOf = (ctx, key) => ctx.prep('SELECT value FROM settings WHERE key = ?').pluck().get(key) ?? null;
const ratesHere = (ctx) => ratesOf(fittedRates(settingOf(ctx, 'bkt_params')));
function capHere(ctx) {
    const v = parseFloat(settingOf(ctx, 'mastery_threshold') ?? String(DEFAULT_THRESHOLD));
    return practiceCeiling(Number.isFinite(v) ? v : DEFAULT_THRESHOLD);
}
const metaOf = (text) => { try { return text ? JSON.parse(text) : null; } catch { return null; } };
const seedOf = (rec) => Math.max(Number(rec?.transferred_prior) || 0, Number(rec?.placement_prior) || 0);

const rowOf = (ctx, nodeId) => ctx.prep('SELECT * FROM node_mastery WHERE node_id = ?').get(nodeId) ?? null;
/**
 * SQLite's CURRENT_TIMESTAMP form ('YYYY-MM-DD HH:MM:SS', UTC), which
 * mastery.js decayedMastery parses and fading.js compares as text.
 */
const sqliteTime = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
/** The topic's row, made as mastery.js getNodeMastery makes it when there is none, at this clock. */
function ensureRow(ctx, nodeId) {
    const had = rowOf(ctx, nodeId);
    if (had) return had;
    const now = sqliteTime(ctx.now);
    ctx.prep('INSERT INTO node_mastery (node_id, mastery_score, created_at, last_updated) VALUES (?, 0.0, ?, ?)').run(nodeId, now, now);
    return rowOf(ctx, nodeId);
}

/** The later of two times, in last_updated's form; an unreadable one gives way. */
function laterOf(a, b) {
    if (!readableTime(b)) return a;
    if (!readableTime(a)) return sqliteTime(timeMs(b));
    return timeMs(b) > timeMs(a) ? sqliteTime(timeMs(b)) : a;
}

/** One evidence row that is new here, folded into its topic. */
export function foldEvidence(ctx, e) {
    if (!e || e.evidence_type === 'placement') return;
    const rec = ensureRow(ctx, e.node_id);
    const folded = foldObservation(rec, Number(e.score) || 0, Number(e.total) || 0,
        { p_G: guessOf(metaOf(e.metadata), FORMAT_GUESS), ...ratesHere(ctx) });
    // The decay timer runs from the newest answer (applyAttempt stamps it when
    // answered): on a measured topic the later of the two; else this one's.
    const at = (rec.total_attempts || 0) > 0 ? laterOf(rec.last_updated, e.created_at)
        : readableTime(e.created_at) ? sqliteTime(timeMs(e.created_at)) : rec.last_updated;
    ctx.prep(`UPDATE node_mastery SET mastery_score = ?, total_attempts = ?, correct_attempts = ?, last_updated = ?
        WHERE node_id = ?`).run(folded.mastery_score, folded.total_attempts, folded.correct_attempts, at, e.node_id);
}

/** The topic replayed from its seed; its counters moved by `score` and `total` (mastery.js rescoreNode). */
export function rescoreTopic(ctx, nodeId, { score = 0, total = 0 } = {}) {
    if (!ctx.prep('SELECT 1 FROM nodes /* with deleted */ WHERE id = ?').get(nodeId)) return;
    const rec = ensureRow(ctx, nodeId);
    const steps = ctx.prep(`SELECT score, total, metadata FROM mastery_evidence
        WHERE node_id = ? AND evidence_type != 'placement' ORDER BY julianday(created_at), id`).all(nodeId)
        .map(r => ({ score: r.score, total: r.total, p_G: guessOf(metaOf(r.metadata), FORMAT_GUESS) }));
    const p = replayEvidence(steps, seedOf(rec), ratesHere(ctx));
    ctx.prep(`UPDATE node_mastery SET mastery_score = ?, total_attempts = MAX(0, total_attempts + ?),
        correct_attempts = MAX(0, correct_attempts + ?) WHERE node_id = ?`).run(p, Math.round(total), Math.round(score), nodeId);
}

/** cardEvidence.js cardAnswerIsCorrect, which this module cannot import (it opens the library). */
const ratedRight = (rating) => Number(rating) >= 2;

/**
 * A card observation as a push wrote it, less the reviews another
 * observation of its topic here already names. Each copy flushes the ratings
 * it has not seen counted (cardEvidence.js), so two copies apart can each
 * write one naming the same reviews; the first here counts them. The rest
 * loses those reviews from its own numbers (a card report lowers them without
 * touching the list: itemReports.js voidCardEvidence), right as their ratings
 * here say (ratings not here: their share of what was right, rounded up), and
 * goes when nothing is left. Run on every write, so a line sent again (its
 * answer lost) lands on the same row. Returns the row as it now stands, or null.
 */
function trimCardEvidence(ctx, e) {
    const meta = metaOf(e.metadata);
    if (e.evidence_type !== 'flashcard' || !Array.isArray(meta?.reviews) || !meta.reviews.length) return e;
    const named = new Set();
    for (const r of ctx.prep(`SELECT metadata FROM mastery_evidence
        WHERE node_id = ? AND evidence_type = 'flashcard' AND uuid <> ?`).all(e.node_id, e.uuid)) {
        const m = metaOf(r.metadata);
        if (Array.isArray(m?.reviews)) for (const u of m.reviews) named.add(u);
    }
    const reviews = [...new Set(meta.reviews.filter(u => typeof u === 'string'))];
    const keep = reviews.filter(u => !named.has(u));
    if (keep.length === reviews.length) return e;
    const dropped = reviews.filter(u => named.has(u));
    const total = Math.min(keep.length, Math.max(0, (Number(e.total) || 0) - dropped.length));
    if (total <= 0) {
        ctx.prep('DELETE FROM mastery_evidence WHERE id = ?').run(e.id);
        return null;
    }
    const rating = new Map();
    const ask = ctx.prep('SELECT rating FROM review_log WHERE uuid = ?').pluck();
    for (const u of reviews) { const r = ask.get(u); if (r != null) rating.set(u, r); }
    const rightOf = (list) => list.filter(u => rating.has(u) && ratedRight(rating.get(u))).length;
    const unknown = reviews.filter(u => !rating.has(u)).length;
    const unknownDropped = dropped.filter(u => !rating.has(u)).length;
    const unknownRight = Math.min(unknown, Math.max(0, (Number(e.score) || 0) - rightOf(reviews)));
    const rightDropped = rightOf(dropped) + (unknown ? Math.ceil(unknownRight * unknownDropped / unknown) : 0);
    const score = Math.max(0, Math.min(total, (Number(e.score) || 0) - rightDropped));
    const metadata = JSON.stringify({ ...meta, reviews: keep });
    ctx.prep('UPDATE mastery_evidence SET score = ?, total = ?, metadata = ? WHERE id = ?').run(score, total, metadata, e.id);
    return { ...e, score, total, metadata };
}

/**
 * An evidence row written here by a push: `before` is it as it stood (null:
 * not here), `seen` whether the log had numbered it before. A card
 * observation first loses what another already counts; then a row the master
 * never had is folded, any other change replays its topic.
 */
export function evidenceWritten(ctx, uuid, before, seen) {
    const written = ctx.prep('SELECT * FROM mastery_evidence WHERE uuid = ?').get(uuid) ?? null;
    const now = written ? trimCardEvidence(ctx, written) : null;
    if (!before && !seen) { if (now) foldEvidence(ctx, now); return; }
    const moves = (r) => (r && r.evidence_type !== 'placement' ? { score: Number(r.score) || 0, total: Number(r.total) || 0 } : { score: 0, total: 0 });
    const same = before && now && ['node_id', 'evidence_type', 'score', 'total', 'metadata', 'created_at'].every(c => before[c] === now[c]);
    if (same) return;
    const was = moves(before), is = moves(now);
    if (before && now && before.node_id === now.node_id) {
        rescoreTopic(ctx, now.node_id, { score: is.score - was.score, total: is.total - was.total });
        return;
    }
    if (before) rescoreTopic(ctx, before.node_id, { score: -was.score, total: -was.total });
    if (now) rescoreTopic(ctx, now.node_id, is);
}

/**
 * A claim new here: its step from the estimate here (claims.js). The row
 * then records that step, not the one its copy took from its own estimate:
 * later claims and head starts here read it (a lowering held, a standing
 * lift), and every copy takes the master's row.
 */
export function foldClaim(ctx, uuid) {
    const c = ctx.prep('SELECT * FROM mastery_claims WHERE uuid = ?').get(uuid);
    if (!c) return;
    // A right claim may give a topic its first estimate; a wrong one has nothing to lower there.
    const rec = c.correct ? ensureRow(ctx, c.node_id) : rowOf(ctx, c.node_id);
    const before = rec ? Number(rec.mastery_score) || 0 : null;
    const last = ctx.prep(`SELECT mastery_after FROM mastery_claims
        WHERE node_id = ? AND evidence_mark IS ? AND mastery_after < mastery_before AND id < ?
        ORDER BY id DESC LIMIT 1`).get(c.node_id, c.evidence_mark, c.id);
    const { after } = claimStep({
        before, correct: !!c.correct, p_G: FORMAT_GUESS[c.question_type], cap: capHere(ctx),
        held: !!last, lastLowered: last ? Number(last.mastery_after) : null, seed: seedOf(rec),
    }, ratesHere(ctx));
    if (rec && after !== before) ctx.prep('UPDATE node_mastery SET mastery_score = ? WHERE node_id = ?').run(after, c.node_id);
    if (c.mastery_before !== before || c.mastery_after !== after) {
        ctx.prep('UPDATE mastery_claims SET mastery_before = ?, mastery_after = ? WHERE id = ?').run(before, after, c.id);
    }
}

/**
 * A claim row written here by a push: `before` is it as it stood (null: not
 * here), `seen` whether the log had numbered it before. A claim new here
 * takes its step; one here already keeps the step the master recorded (a
 * line sent again, its answer lost, carries its copy's own).
 */
export function claimWritten(ctx, uuid, before, seen) {
    if (!before && !seen) { foldClaim(ctx, uuid); return; }
    if (!before) return;
    ctx.prep(`UPDATE mastery_claims SET mastery_before = ?, mastery_after = ?
        WHERE uuid = ? AND (mastery_before IS NOT ? OR mastery_after IS NOT ?)`)
        .run(before.mastery_before, before.mastery_after, uuid, before.mastery_before, before.mastery_after);
}

/** The lift a right claim gave this topic while it still stands (mastery.js standingClaimLift). */
function standingClaimLift(ctx, nodeId, current) {
    const last = ctx.prep(`SELECT mastery_before, mastery_after FROM mastery_claims
        WHERE node_id = ? AND mastery_after <> mastery_before ORDER BY id DESC LIMIT 1`).get(nodeId);
    if (!last || !(Number(last.mastery_after) > Number(last.mastery_before))) return 0;
    return Math.abs(Number(current) - Number(last.mastery_after)) < 1e-9 ? Number(last.mastery_after) : 0;
}

/**
 * A desktop's head start for topic `nodeId`: `seeds` holds the seed columns
 * it sent, already local. `fresh`: the desktop's row was new, so a kind it
 * left empty says nothing (an empty row made by a read). `at`: when the
 * desktop made the edit. Per kind, the later seed by its own time stands, and
 * an emptied kind against the edit's time. No seed columns at all: the
 * desktop asks for the master's word. Returns whether anything changed.
 */
/**
 * Whether a head start placed at `at` came before every answer here. Each
 * answer counts at the precision its time keeps: one written by
 * CURRENT_TIMESTAMP by the whole second, one with fractions to the
 * millisecond. No answer, or one whose time is unreadable: no.
 */
function placedBeforeAnswers(ctx, nodeId, at) {
    if (!readableTime(at)) return false;
    const atMs = timeMs(at);
    const firstOf = (fraction) => ctx.prep(`SELECT created_at FROM mastery_evidence WHERE node_id = ?
        AND evidence_type != 'placement' AND (created_at GLOB '*:[0-9][0-9].[0-9]*') = ?
        ORDER BY julianday(created_at) LIMIT 1`).pluck().get(nodeId, fraction ? 1 : 0);
    const precise = firstOf(true), coarse = firstOf(false);
    if (precise == null && coarse == null) return false;
    if (precise != null && !(readableTime(precise) && timeMs(precise) >= atMs)) return false;
    if (coarse != null && !(readableTime(coarse) && Math.floor(timeMs(coarse) / 1000) >= Math.floor(atMs / 1000))) return false;
    return true;
}

export function takeSeeds(ctx, nodeId, seeds, { fresh = false, at = null } = {}) {
    const rec = ensureRow(ctx, nodeId);
    const measured = (rec.total_attempts || 0) > 0;
    const set = {};
    let wrote = false, cleared = false;
    for (const col of Object.values(SEEDS)) {
        if (!Object.hasOwn(seeds, col.prior)) continue;
        const value = seeds[col.prior] > 0 ? seeds[col.prior] : null;
        if (value == null) {
            // A new row's empty kind says nothing (an empty row made by a read)
            // unless it carries a withdrawal's time (mastery.js applySeededPrior
            // keeps it); a row the master has seen withdraws as of the edit.
            const when = fresh ? seeds[col.at] : at;
            if (fresh && !readableTime(when)) continue;
            // An empty kind clears only a seed older than the edit that sent it: a copy
            // that never saw a later seed taken here says nothing about it.
            if (readableTime(when) && readableTime(rec[col.at]) && timeMs(rec[col.at]) > timeMs(when)) continue;
            if (rec[col.prior] == null) {
                // Already empty: a later withdrawal still keeps its time (none kept
                // yet, or an older one), so a head start placed before it and
                // arriving after it stays out, as it would the other way round.
                if (readableTime(when) && !(readableTime(rec[col.at]) && timeMs(rec[col.at]) >= timeMs(when))) set[col.at] = when;
                continue;
            }
            // The withdrawal keeps its time (readers ignore it while the seed is
            // empty), so a head start placed before it and arriving after it stays out.
            Object.assign(set, { [col.prior]: null, [col.sources]: null, [col.at]: readableTime(when) ? when : null });
            cleared = true;
            continue;
        }
        // applySeededPrior writes no head start onto a measured topic: one
        // placed before every answer here was there first (the copy answered on
        // top of it; answers travel ahead of estimates), and the answers are replayed on it.
        if (measured && !placedBeforeAnswers(ctx, nodeId, seeds[col.at])) continue;
        if (readableTime(rec[col.at]) && readableTime(seeds[col.at]) && timeMs(seeds[col.at]) < timeMs(rec[col.at])) continue;
        // The same head start sent again (its answer lost) changes nothing: a
        // replay would drop the claims taken on top of it since.
        if (rec[col.prior] === value && rec[col.at] === (seeds[col.at] ?? null)) continue;
        Object.assign(set, { [col.prior]: value, [col.sources]: seeds[col.sources] ?? null, [col.at]: seeds[col.at] ?? null });
        wrote = true;
    }
    const cols = Object.keys(set);
    if (!cols.length) return false;
    ctx.prep(`UPDATE node_mastery SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE node_id = ?`).run(...cols.map(c => set[c]), nodeId);
    const after = rowOf(ctx, nodeId);
    // Only a withdrawal's time kept (nothing written or cleared): the estimate stands.
    if (!wrote && !cleared) return true;
    if (!measured) {
        // As applySeededPrior: the larger seed, with a right claim's lift still standing.
        const score = Math.max(seedOf(after), wrote ? standingClaimLift(ctx, nodeId, rec.mastery_score) : 0);
        const at = [SEEDS.transfer.at, SEEDS.placement.at].reduce((t, c) => laterOf(t, set[c]), after.last_updated);
        ctx.prep('UPDATE node_mastery SET mastery_score = ?, last_updated = ? WHERE node_id = ?').run(score, at, nodeId);
    } else {
        // As forgetSeed: the answers since were taken on top of the seed.
        rescoreTopic(ctx, nodeId);
    }
    return true;
}
