// Deck dashboard data: Anki-style counts, forecast and study queue, all SQL over
// existing rows.
// Reviews (owed) and new cards (rationed by a daily limit) are counted
// separately. A never-seen card is not backlog.

import { askableSql, isAskable } from './cardFiles.js';
import db from './database.js';
import { askedOn, dueSql, gateOf, isActiveCourse, newCardsWait, offFrom, passesGate } from './catchUp.js';
import { clearProjectSetting, readProjectSetting, writeProjectSetting } from './projectSettings.js';
import {
    configureSrs, forecastDailyReviews, normalRetention, MAX_RETENTION, MIN_RETENTION, REQUEST_RETENTION, RETENTION_CHOICES,
} from '../src/utils/srs.ts';
import { cardState, MATURE_DAYS } from './deckStructure.js';
import { IN_DAY, dayBounds, studyDay } from './studyDay.js';
import { LEAF_NODE } from './today.js';

/** Anki's default for new cards per day. */
export const DEFAULT_NEW_PER_DAY = 20;

const NEW_PER_DAY_PREFIX = 'deck_new_per_day_';

const readSetting = (key) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row?.value ?? null;
};

/**
 * The daily new-card allowance for a project authored HERE, when nobody has set
 * one. Mirrors `FEED_DEFAULTS.newCardsPerProjectPerDay` in server/feed.js, which
 * cannot be imported (feed.js imports this module); `tools/role-gates.mjs`
 * asserts the two are equal, so the mirror cannot drift silently.
 */
export const AUTHORED_NEW_PER_DAY = 10;

/**
 * How many new cards this project may introduce per day.
 * Order: per-project setting, global default, then a default by origin: Anki's
 * 20 for an imported deck, the feed's own dial for authored projects.
 * ONE function, so the home feed and the project screen ration the same cards
 * the same way.
 */
export function getNewPerDay(projectId) {
    const raw = readProjectSetting(NEW_PER_DAY_PREFIX, projectId) ?? readSetting('deck_new_per_day');
    const n = Number.parseInt(raw ?? '', 10);
    if (Number.isFinite(n) && n >= 0) return Math.min(n, 9999);
    return defaultNewPerDay(projectId);
}

function defaultNewPerDay(projectId) {
    // `projects.kind` is provenance only (server/nodeRole.js): 'deck' means it
    // arrived as an Anki import.
    const imported = db.prepare(
        "SELECT COALESCE(kind, 'curriculum') AS kind FROM live_projects projects WHERE id = ?"
    ).get(projectId)?.kind === 'deck';
    if (imported) return DEFAULT_NEW_PER_DAY;
    const raw = readSetting('feed_new_per_project');
    const n = Number.parseInt(raw ?? '', 10);
    return Number.isFinite(n) && n >= 0 ? Math.min(n, 100) : AUTHORED_NEW_PER_DAY;
}

export function setNewPerDay(projectId, value) {
    const n = Math.max(0, Math.min(9999, Number.parseInt(value, 10) || 0));
    writeProjectSetting(NEW_PER_DAY_PREFIX, projectId, n);
    return n;
}

const RETENTION_PREFIX = 'desired_retention_';

/**
 * The share of this course's cards the learner wants to still know when each
 * comes up (FSRS's desired retention). Unset = the app-wide 0.90, which is also
 * what every review surface uses for a course it knows nothing about.
 */
export function getRetention(projectId) {
    return normalRetention(readProjectSetting(RETENTION_PREFIX, projectId));
}

/**
 * Store a course's target; null (nothing written) when outside what the
 * scheduler accepts. The default is stored as no row, so an untouched course
 * follows the app-wide value.
 */
export function setRetention(projectId, value) {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
    if (!Number.isFinite(n) || n < MIN_RETENTION || n > MAX_RETENTION) return null;
    const r = normalRetention(n);
    if (r === REQUEST_RETENTION) clearProjectSetting(RETENTION_PREFIX, projectId);
    else writeProjectSetting(RETENTION_PREFIX, projectId, r);
    return r;
}

const FORECAST_DAYS = 30;
/** Up to this many cards that can come up, the forecast takes 4 runs a target. */
const FORECAST_RUN_CARDS = 800;
/**
 * Past this many, it simulates an even sample, so one ask costs the same on any
 * size of course.
 */
export const FORECAST_MAX_CARDS = 4 * FORECAST_RUN_CARDS;

/** One forecast per course, good while its cards, day and allowance are unchanged. */
const forecastCache = new Map();

/**
 * About how many answers a day each target in RETENTION_CHOICES (plus the
 * course's own) will ask over the next 30 days at its daily new-card allowance.
 * Shown BEFORE a target is saved.
 * Runs the scheduler's seeded simulation on the request. Cost is bounded per
 * course: up to 4 runs, fewer for larger courses, one run over an even sample
 * past FORECAST_MAX_CARDS. Cached per course while its cards, day, allowance and
 * weights are unchanged.
 */
export function retentionForecast(projectId, { now = new Date() } = {}) {
    const cards = db.prepare(`
        SELECT f.id, f.stability, f.stability_fast, f.fsrs_difficulty, f.state, f.lapses, f.learning_steps,
               f.last_interval, f.ease_factor, f.difficulty, f.review_count, f.last_reviewed, f.next_review
        FROM live_flashcards f
        JOIN live_nodes n ON n.id = f.node_id
        LEFT JOIN live_nodes parent ON parent.id = n.parent_id
        WHERE n.project_id = ?
        ORDER BY COALESCE(parent.position, 0), COALESCE(n.position, 0), f.id
    `).all(projectId);
    const newPerDay = getNewPerDay(projectId);
    const current = getRetention(projectId);
    const choices = [...new Set([...RETENTION_CHOICES, current])].sort((a, b) => a - b);
    // The learner's fitted weights, when the optimiser accepted a fit: the
    // same scheduler their reviews run on.
    const params = readSetting('fsrs_params');
    let w = null;
    try { w = JSON.parse(params ?? 'null'); } catch { w = null; }
    configureSrs({ w: Array.isArray(w) ? w : null });
    const day = studyDay({ now: now.getTime() }).date;
    // Any review, reset or edited due date moves one of these sums; a write of
    // the memory state alone (no review) moves only `memory`.
    let reviews = 0, dueSum = 0, stamp = '', memory = '';
    for (const c of cards) {
        reviews += c.review_count ?? 0;
        dueSum += c.next_review ? Date.parse(c.next_review) || 0 : 0;
        if (c.last_reviewed && c.last_reviewed > stamp) stamp = c.last_reviewed;
        memory += `${c.id}:${c.stability}:${c.stability_fast}:${c.fsrs_difficulty}|`;
    }
    // The choices, not the saved target: a save that picks one already offered
    // leaves every number as it was.
    const key = [projectId, day, cards.length, reviews, dueSum, stamp, memory, newPerDay, choices.join(','), params ?? ''].join('|');
    const hit = forecastCache.get(projectId);
    if (hit?.key === key) return hit.value.current === current ? hit.value : { ...hit.value, current };

    const horizon = new Date(now.getTime() + FORECAST_DAYS * 86_400_000).toISOString();
    const isReviewed = c => c.review_count > 0 || c.last_reviewed || c.stability != null;
    // A reviewed card with no due date is due now (the queue serves it so).
    const reviewedSoon = cards.filter(c => isReviewed(c) && (!c.next_review || c.next_review < horizon)).length;
    const unseen = cards.filter(c => !isReviewed(c)).length;
    const active = reviewedSoon + Math.min(unseen, newPerDay * FORECAST_DAYS);
    const runs = Math.max(1, Math.min(4, Math.round(4 * FORECAST_RUN_CARDS / Math.max(1, active))));
    const value = {
        current,
        newPerDay,
        days: FORECAST_DAYS,
        choices: choices.map(retention => ({
            retention,
            perDay: Math.round(forecastDailyReviews(cards, {
                retention, newPerDay, days: FORECAST_DAYS, runs, now, maxCards: FORECAST_MAX_CARDS,
            }) * 10) / 10,
        })),
    };
    forecastCache.set(projectId, { key, value });
    return value;
}

/**
 * SQL: is this card's review asked for now? Scheduled for a moment that has
 * passed, and let through by the day's gate (server/catchUp.js): nothing on a
 * day off, the day's share while catching up.
 * The one definition of "due". It excludes a never-seen card: that is work
 * available to start, rationed by the daily new limit, not backlog.
 * Takes the alias so callers with different table aliases agree on the column.
 * Call it where the query is built: a statement prepared once would keep one
 * day's answer.
 */
export const reviewDue = (alias = 'f') => dueSql(alias);

const cardColumns = () => `
    f.id, f.node_id, f.review_count, f.last_reviewed, f.last_interval, f.next_review, f.lapses, f.stability,
    ${askableSql('f')} AS askable
`;

/**
 * Every card in the project with just enough to classify it. One query and one
 * pass, so the dashboard's numbers add up to its total.
 */
function loadCards(projectId) {
    // Ordered by id, which for an imported deck is the deck's own order (the
    // importer writes Anki's new-card queue order; see deckStructure.js). The
    // stage map's ticks rely on it.
    return db.prepare(`
        SELECT ${cardColumns()}
        FROM live_flashcards f
        JOIN live_nodes n ON n.id = f.node_id
        WHERE n.project_id = ?
        ORDER BY f.id
    `).all(projectId);
}

const isDueNow = (card, nowIso, gate) => !!card.next_review && card.next_review <= nowIso && (!gate || passesGate(card, gate));

/**
 * The daily counters Anki draws at the top of a deck. `introducedToday` comes
 * from the review log, so the limit holds across sessions.
 */
export function deckCounts(projectId, { now = new Date() } = {}) {
    const nowIso = now.toISOString();
    const gate = gateOf(projectId, { now });
    const cards = loadCards(projectId);
    const totals = { cards: cards.length, new: 0, learning: 0, young: 0, mature: 0 };
    let dueReviews = 0, newHere = 0, dueBehind = 0, newBehind = 0;
    let reviewed = 0, lapsed = 0;

    for (const c of cards) {
        const state = cardState(c);
        totals[state]++;
        if (state !== 'new' && c.askable && isDueNow(c, nowIso, gate)) dueReviews++;
        if (state === 'new' && c.askable) newHere++;
        if (!c.askable && state === 'new') newBehind++;
        else if (!c.askable && isDueNow(c, nowIso, gate)) dueBehind++;
        if (c.review_count > 0) {
            reviewed++;
            if ((Number(c.lapses) || 0) > 0) lapsed++;
        }
    }

    // Cards that stopped being new today: what the daily allowance is spent
    // against, so it counts CARDS MET, never answers.
    // Read from the review log, not the card row: the (re)learning ladder makes a
    // card answered more than once drop out of any card-row count. `state_before
    // = 0` is FSRS's New; one row per card per day, hence COUNT(DISTINCT).
    // `source = 'app'` excludes the importer's `last_reviewed` stamp and Anki's
    // imported revlog (`source = 'anki'`): a card first met elsewhere is not
    // introduced here today.
    const introducedToday = db.prepare(`
        SELECT COUNT(DISTINCT r.card_id) AS n
        FROM review_log r
        JOIN live_flashcards f ON f.id = r.card_id
        JOIN live_nodes n ON n.id = f.node_id
        WHERE n.project_id = ?
          AND r.source = 'app'
          AND r.state_before = 0
          AND ${IN_DAY('r.reviewed_at')}
    `).get(projectId, ...learnerDay(now)).n;

    const perDay = getNewPerDay(projectId);
    // None on a day off, nor while the cards of days away are caught up.
    const newRemaining = newCardsWait({ now }) ? 0 : Math.max(0, perDay - introducedToday);

    return {
        totals,
        /** Of them, those whose picture or sound is here (cardFiles.js). */
        askable: cards.filter(c => c.askable).length,
        dueReviews,
        newAvailable: Math.min(newHere, newRemaining),
        /** Of today's, those not of these: the computer would ask them. */
        behind: dueBehind + Math.min(newBehind, Math.max(0, newRemaining - newHere)),
        newRemaining,
        newPerDay: perDay,
        introducedToday,
        // Deliberately NOT called "retention": true retention is the share of
        // reviews answered correctly. This is how many studied cards have ever
        // been forgotten, next to how many were studied.
        reviewed,
        lapsed,
        // Everything ever introduced: the deck's progress.
        seen: totals.cards - totals.new,
    };
}

/**
 * What is coming, day by day.
 * Bucketed by the learner's own days (server/studyDay.js): bar k holds cards
 * falling due before the end of day k, so clock-change days keep their real
 * length. Clamped at day 0 so an overdue backlog lands on today, unless days
 * off or a catch-up hold cards back: those count on the day they are asked for.
 * `now` is injectable so fixtures can pin the day. Nothing in the app passes
 * it.
 */
export function deckForecast(projectId, { days = 14, now = new Date() } = {}) {
    // Where each of the next `days` days ends; a day begins where the last ended.
    const ends = [];
    for (let d = studyDay({ now: now.getTime() }); ends.length < days; d = dayBounds(d.next, d.timeZone)) {
        ends.push(d.end);
    }
    const bucket = ends.map((_, k) => `WHEN julianday(f.next_review) < julianday(?) THEN ${k}`).join(' ');
    const rows = db.prepare(`
        SELECT CASE WHEN julianday(f.next_review) IS NULL THEN NULL ${bucket} ELSE ${days} END AS offset,
               COUNT(*) AS n
        FROM live_flashcards f
        JOIN live_nodes n ON n.id = f.node_id
        WHERE n.project_id = ? AND f.next_review IS NOT NULL AND f.review_count > 0 AND ${askableSql('f')}
        GROUP BY offset
    `).all(...ends, projectId);   // the SELECT's `?` bind first

    const buckets = new Array(days).fill(0);
    let beyond = 0;
    // A course that is not active is in no share: its cards keep their own days,
    // and wait only for days off.
    const active = isActiveCourse(projectId);
    const asked = active ? askedOn(days, { now }) : null;
    if (asked) {
        for (const id of db.prepare(`
            SELECT f.id FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
            WHERE n.project_id = ? AND f.next_review IS NOT NULL AND f.review_count > 0 AND ${askableSql('f')}
        `).pluck().all(projectId)) {
            const k = asked.get(id) ?? days;
            if (k < days) buckets[k]++;
            else beyond++;
        }
        return { days: buckets, beyond };
    }
    for (const r of rows) {
        if (r.offset === null) continue;
        if (r.offset < days) buckets[r.offset] += r.n;
        else beyond += r.n;
    }
    if (!active) {
        const off = offFrom(studyDay({ now: now.getTime() }).date);
        let held = 0;
        for (let k = 0; k < days; k++) {
            held += buckets[k];
            buckets[k] = off(k) ? 0 : held;
            if (!off(k)) held = 0;
        }
        beyond += held;
    }
    return { days: buckets, beyond };
}

/** The learner's day containing `now`, as the `start, end` IN_DAY binds. */
function learnerDay(now) {
    const day = studyDay({ now: now.getTime() });
    return [day.start, day.end];
}

/**
 * How many cards a stage may hold and still ship a per-card map. Above this the
 * row of ticks is unreadable and the payload grows.
 */
const MAP_MAX = 240;

const STATE_CHAR = { new: 'n', learning: 'l', young: 'y', mature: 'm' };

/**
 * The stages, with the per-stage numbers worth drawing.
 * A stage is an ordinary node, so this adds nothing to the data model. Its parent's
 * title travels with it because a multi-deck import nests (`Grammar::Unit 3::Verbs`).
 */
export function deckStages(projectId, { now = new Date() } = {}) {
    const nowIso = now.toISOString();
    const gate = gateOf(projectId, { now });
    const nodes = db.prepare(`
        SELECT n.id, n.title, n.description, n.position, n.status, n.parent_id,
               p.title AS parent_title, (${LEAF_NODE}) AS leaf
        FROM live_nodes n
        LEFT JOIN live_nodes p ON p.id = n.parent_id
        WHERE n.project_id = ? AND n.is_note = 0
        ORDER BY COALESCE(p.position, n.position), n.position, n.id
    `).all(projectId);

    const cardsByNode = new Map();
    for (const c of loadCards(projectId)) {
        if (!cardsByNode.has(c.node_id)) cardsByNode.set(c.node_id, []);
        cardsByNode.get(c.node_id).push(c);
    }

    const out = [];
    for (const n of nodes) {
        const cards = cardsByNode.get(n.id) ?? [];
        // A node with no cards of its own is a container (the deck a set of
        // stages hangs under). It is not a row on this list — its stages are.
        if (!cards.length) continue;
        let seen = 0, mature = 0, due = 0;
        const states = { new: 0, learning: 0, young: 0, mature: 0 };
        let map = '';
        for (const c of cards) {
            const state = cardState(c);
            states[state]++;
            if (state !== 'new') seen++;
            if (state === 'mature') mature++;
            if (state !== 'new' && c.askable && isDueNow(c, nowIso, gate)) due++;
            if (cards.length <= MAP_MAX) map += STATE_CHAR[state];
        }
        out.push({
            nodeId: n.id,
            title: n.title,
            // A deck above others keeps its own cards but takes no new ones (`cardTopic`).
            leaf: !!n.leaf,
            description: n.description || '',
            parentTitle: n.parent_id ? n.parent_title : null,
            status: n.status,
            cards: cards.length,
            seen, mature, due,
            newCards: cards.length - seen,
            // The four states of THIS stage. `seen`/`mature` are roll-ups other
            // callers read.
            states,
            // One character per card, in deck order. Omitted above MAP_MAX: an
            // absent map tells the client to draw the stacked bar instead, never
            // an error.
            ...(map ? { map } : {}),
        });
    }
    return out;
}

export function buildDeckData(projectId, { forecastDays = 14, now = new Date() } = {}) {
    const project = db.prepare(
        'SELECT id, name, color, icon, kind, description FROM live_projects projects WHERE id = ?'
    ).get(projectId);
    if (!project) return null;
    // One instant for all three, so the counts, the ladder and the chart on one
    // screen can never be drawn from two different days.
    const counts = deckCounts(projectId, { now });
    const stages = deckStages(projectId, { now });
    return {
        project,
        ...counts,
        forecast: deckForecast(projectId, { days: forecastDays, now }),
        stages,
        matureDays: MATURE_DAYS,
        // The recall target its cards are scheduled for (not observed recall).
        desiredRetention: getRetention(projectId),
        // The stage the learner is working on: the first with unseen cards, else
        // the first with anything due.
        currentStageId: (stages.find(s => s.newCards > 0) ?? stages.find(s => s.due > 0) ?? null)?.nodeId ?? null,
    };
}

/**
 * SQL: a card as a session needs it. Project identity travels with the card
 * because the cross-project session badges each one with where it came from.
 */
export const SESSION_CARDS = `
        SELECT f.*, n.title AS node_title, n.parent_id, n.position AS node_position,
               parent.position AS parent_position,
               n.project_id, p.name AS project_name, p.color AS project_color
        FROM live_flashcards f
        JOIN live_nodes n ON n.id = f.node_id
        JOIN live_projects p ON p.id = n.project_id
        LEFT JOIN live_nodes parent ON parent.id = n.parent_id`;

/**
 * The cards a study session should serve, in Anki's order: reviews first, then
 * new cards up to the day's remaining allowance, in the project's own order.
 * The ONLY producer of a card session that mixes reviews and new cards, for
 * every project and door (project screen, cross-project session, home feed card
 * pool). A session of reviews alone is `dueReviews` (server/dueTimes.js).
 */
// `photoCards: false` leaves out the cards that ask with a picture (a topic's
// photos, server/photoCards.js; a covered part, server/coverCards.js) and any
// other with a side that is only a picture or a sound, BEFORE the new-card
// allowance is taken: for a surface that shows only words and names each card's
// topic beside it.
export function studyQueue(projectId, { now = new Date(), newLimit = null, stageId = null, aheadDays = 0, photoCards = true } = {}) {
    const nowIso = now.toISOString();
    const counts = deckCounts(projectId, { now });

    // "Study ahead" overrules BOTH halves of the day's rationing: it takes a full
    // fresh allowance of new cards rather than the remainder, and pulls reviews
    // forward by `aheadDays`. Answering early earns FSRS a smaller interval. The
    // default queue is unchanged.
    const horizonIso = aheadDays > 0
        ? new Date(now.getTime() + aheadDays * 86400000).toISOString()
        : nowIso;

    // Narrowing to one stage happens BEFORE the allowance is applied: the day's
    // new cards come in deck order from the current stage, so filtering the
    // finished queue would leave nothing.
    // A stage's Play is an explicit choice, so it gets a full allowance of that
    // stage's new cards.
    const allowance = newLimit != null
        ? Math.max(0, newLimit)
        : (stageId != null || aheadDays > 0)
            ? counts.newPerDay
            : counts.newRemaining;

    const rows = db.prepare(`
        ${SESSION_CARDS}
        WHERE n.project_id = ? AND (? IS NULL OR f.node_id = ?)
    `).all(projectId, stageId, stageId);

    // A stage opened on purpose and studying ahead both ask for more than the
    // day does, so neither is held back by a day off or a catch-up.
    const gate = stageId != null || aheadDays > 0 ? null : gateOf(projectId, { now });
    const reviews = [];
    const fresh = [];
    for (const r of rows) {
        if (!isAskable(r) || (!photoCards && (r.photo_uuid || r.covers || !String(r.front).trim() || !String(r.back).trim()))) continue;
        if (cardState(r) === 'new') fresh.push(r);
        else if (isDueNow(r, horizonIso, gate)) reviews.push(r);
    }
    reviews.sort((a, b) => String(a.next_review).localeCompare(String(b.next_review)));
    fresh.sort((a, b) =>
        (a.parent_position ?? 0) - (b.parent_position ?? 0) ||
        (a.node_position ?? 0) - (b.node_position ?? 0) ||
        a.id - b.id);

    return { reviews, fresh: fresh.slice(0, allowance), counts };
}

/**
 * The same queue across every active project.
 * Reviews are pooled, most overdue first. New cards are NOT pooled: each project
 * brings its own allowance, so a big import cannot spend a shared budget before a
 * course introduces a card.
 */
export function globalStudyQueue({ now = new Date(), aheadDays = 0, photoCards = true } = {}) {
    const projects = db.prepare(`
        SELECT p.id
        FROM live_projects p
        WHERE COALESCE(p.status, 'active') = 'active'
          AND EXISTS (
              SELECT 1 FROM live_flashcards f JOIN live_nodes n ON n.id = f.node_id
              WHERE n.project_id = p.id
          )
        ORDER BY p.position ASC, p.created_at ASC
    `).all();

    const reviews = [];
    const fresh = [];
    for (const p of projects) {
        const q = studyQueue(p.id, { now, aheadDays, photoCards });
        reviews.push(...q.reviews);
        fresh.push(...q.fresh);
    }
    reviews.sort((a, b) => String(a.next_review).localeCompare(String(b.next_review)));
    return { reviews, fresh };
}
