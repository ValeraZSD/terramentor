// Which of the cards owed are asked for today.
//
// A card's due date is never moved. After days away the pile is shared out: each
// day asks for the oldest `perDay` cards owed, and the rest wait their turn. On
// a day off nothing is asked for. Every "due" in the app reads this gate through
// `reviewDue` / `isDueNow` (server/decks.js), so a badge, a course page and a
// session always count the same cards.
//
// The plan is one library setting (`CatchUpPlan`, server/daysOffModel.js),
// started by itself on the first look at a day after an absence. New cards wait
// until it is done.
import { askableSql } from './cardFiles.js';
import db, { NOW_ISO } from './database.js';
import { daysOffOn, daysOffRanges } from './daysOff.js';
import {
    CATCH_UP_SETTING, HORIZON, isCatchUpPlan, isDayOff, isPile, lastDay, LEAST_USUAL, LONGEST_CATCH_UP, MISSED_DAYS, perDayFor, spanOf, speeds, studyDaysIn, suggestedDays,
} from './daysOffModel.js';
import { getSetting, setSettingValue } from './settingsStore.js';
import { statementCache } from './statements.js';
import { dayBounds, IN_DAY, learnerTimeZone, localDate, minuteDates, studyDay } from './studyDay.js';
import { addDays, daysBetween } from './studyWeek.js';

/** How far back the learner's usual day of reviews is read. */
const USUAL_FROM_DAYS = 60;

const stmt = statementCache();
const ACTIVE_CARDS = `live_flashcards f JOIN live_nodes n ON n.id = f.node_id
    JOIN live_projects p ON p.id = n.project_id AND COALESCE(p.status, 'active') = 'active'`;
/** Those that can be asked here (cardFiles.js). A share is of these: one filled with cards nobody is asked would never move on. */
const askedCards = () => `${ACTIVE_CARDS} AND ${askableSql('f')}`;
// A review done in this app goes through FSRS and writes `stability`; an import
// stamps `last_reviewed` without it.
// A function: `IN_DAY` may not be there yet while the app loads.
const doneToday = () => `(f.stability IS NOT NULL AND ${IN_DAY('f.last_reviewed')})`;

function readPlan() {
    try {
        const plan = JSON.parse(getSetting(CATCH_UP_SETTING, '') || 'null');
        return isCatchUpPlan(plan) ? plan : null;
    } catch { return null; }
}
const savePlan = (plan) => setSettingValue(CATCH_UP_SETTING, JSON.stringify(plan));

/** Cards owed and not reviewed yet today, across every active course. */
const waitingNow = (nowIso, day, cards = askedCards()) => stmt(`
    SELECT COUNT(*) AS c FROM ${cards}
    WHERE f.next_review IS NOT NULL AND f.next_review <= ? AND NOT ${doneToday()}
`).get(nowIso, day.start, day.end).c;

/** Cards already reviewed today that are due once more: asked for beside the share. */
const againNow = (nowIso, day) => stmt(`
    SELECT COUNT(*) AS c FROM ${askedCards()}
    WHERE f.next_review IS NOT NULL AND f.next_review <= ? AND f.review_count > 0 AND ${doneToday()}
`).get(nowIso, day.start, day.end).c;

/** Reviews done today, each card once. A card met today for the first time is not one. */
const reviewedOn = (day) => stmt(`
    SELECT COUNT(*) AS c FROM ${ACTIVE_CARDS}
    WHERE ${doneToday()} AND NOT EXISTS (
        SELECT 1 FROM review_log r
        WHERE r.card_id = f.id AND r.source = 'app' AND r.state_before = 0 AND ${IN_DAY('r.reviewed_at')})
`).get(day.start, day.end, day.start, day.end).c;

/** The last day before `day` on which anything was studied, or null. */
function lastStudied(day) {
    const at = stmt(`
        SELECT MAX(jd) AS jd FROM (
            SELECT MAX(julianday(reviewed_at)) AS jd FROM review_log WHERE source = 'app' AND julianday(reviewed_at) < julianday(@start)
            UNION ALL SELECT MAX(julianday(created_at)) FROM mastery_evidence WHERE julianday(created_at) < julianday(@start)
            UNION ALL SELECT MAX(julianday(consumed_at)) FROM feed_items WHERE status = 'consumed' AND julianday(consumed_at) < julianday(@start))
    `).get({ start: day.start }).jd;
    return at == null ? null : localDate(Math.round((at - 2440587.5) * 86_400_000), day.timeZone);
}

/** Were there days away between these two: `MISSED_DAYS` or more in a row without study? */
function awayBetween(gap, from, timeZone) {
    const start = dayBounds(gap, timeZone).start, end = dayBounds(from, timeZone).start;
    const dayOf = minuteDates(timeZone);
    const days = new Set([gap, from]);
    for (const { at } of stmt(`
        SELECT DISTINCT strftime('%Y-%m-%dT%H:%M', at) AS at FROM (
            SELECT reviewed_at AS at FROM review_log WHERE source = 'app'
            UNION ALL SELECT created_at FROM mastery_evidence
            UNION ALL SELECT consumed_at FROM feed_items WHERE status = 'consumed')
        WHERE julianday(at) >= julianday(?) AND julianday(at) < julianday(?)
    `).all(start, end)) days.add(dayOf(at));
    return [...days].sort().some((day, i, all) => i > 0 && daysBetween(all[i - 1], day) - 1 >= MISSED_DAYS);
}

/** Reviews on an ordinary day of study, from the weeks before `date`. */
function usualReviews(date, timeZone) {
    const to = dayBounds(date, timeZone).end;
    const from = dayBounds(addDays(date, -USUAL_FROM_DAYS), timeZone).start;
    const dayOf = minuteDates(timeZone);
    const cards = new Set(), days = new Set();
    for (const r of stmt(`
        SELECT DISTINCT card_id AS card, strftime('%Y-%m-%dT%H:%M', reviewed_at) AS at FROM review_log
        WHERE source = 'app' AND COALESCE(state_before, 1) > 0 AND julianday(reviewed_at) >= julianday(?) AND julianday(reviewed_at) < julianday(?)
    `).all(from, to)) {
        const date = dayOf(r.at);
        days.add(date);
        cards.add(`${r.card}|${date}`);
    }
    return Math.max(LEAST_USUAL, days.size ? cards.size / days.size : 0);
}

/** How many cards come due on each day a catch-up can reach; index 0 is what is left of today. */
function comingDue(nowIso, day, off) {
    const days = Math.min(HORIZON, Math.max(LONGEST_CATCH_UP * 2, spanOf(LONGEST_CATCH_UP, off)));
    const out = new Array(days).fill(0);
    let end = dayBounds(addDays(day.date, days - 1), day.timeZone).end;
    for (const { at, c } of stmt(`
        SELECT substr(f.next_review, 1, 16) AS at, COUNT(*) AS c FROM ${askedCards()}
        WHERE f.next_review > ? AND f.next_review < ? GROUP BY at
    `).all(nowIso, end)) {
        const k = daysBetween(day.date, localDate(Date.parse(`${at}:00Z`), day.timeZone));
        if (k >= 0 && k < days) out[k] += c;
    }
    return out;
}

/**
 * Was the learner studying in the days this plan takes for days away? Another
 * computer's reviews can arrive after it started. One the learner chose stays,
 * and so does one with days away in between and still a pile: the other computer
 * was catching up.
 * A day of slack: a move to another time zone can shift the last evening.
 */
function neverAway(plan, nowIso, day) {
    const { timeZone } = day;
    if (!plan || plan.done || plan.chosen) return false;
    const last = lastStudied({ start: dayBounds(plan.from, timeZone).start, timeZone });
    if (last == null || last <= addDays(plan.gap, 1)) return false;
    return !isPile(waitingNow(nowIso, day, ACTIVE_CARDS) + reviewedOn(day), usualReviews(plan.gap, timeZone)) || !awayBetween(plan.gap, plan.from, timeZone);
}

/**
 * Start, renew or leave the plan, once a day: after three days or more without
 * study, or once planned days off are over, when more is waiting than one
 * sitting holds. The same absence never starts a second one, and a plan nobody
 * has begun follows the pile as it grows. A pace the learner chose outlasts a
 * day or two off: only days away start anew.
 */
function startPlan(plan, nowIso, day) {
    const last = lastStudied(day);
    if (!last) return plan;
    const today = day.date;
    const wrong = neverAway(plan, nowIso, day);
    if (wrong) plan = { ...plan, done: true };
    const back = daysBetween(last, today) - 1 >= MISSED_DAYS || (endedDaysOff(last, today) && !(plan?.chosen && !plan.done));
    if (plan && last >= plan.from && !back) return plan;
    if (plan && !wrong && last < plan.from && (plan.from === today || (plan.chosen && daysBetween(plan.from, today) < MISSED_DAYS))) return plan;
    if (!back) return plan;
    const done = reviewedOn(day);
    const usual = usualReviews(last, day.timeZone);
    // Is there a pile? The cards that wait for their files are owed all the same. The share is of those asked here.
    if (!isPile(waitingNow(nowIso, day, ACTIVE_CARDS) + done, usual)) return plan && !plan.done ? { ...plan, done: true } : plan;
    const off = offFrom(today), owed = waitingNow(nowIso, day) + done;
    return { gap: last, from: today, perDay: suggestedShare(owed, usual, comingDue(nowIso, day, off), off, done) };
}
/** The cards a day a pile starts with. */
const suggestedShare = (owed, usual, coming, off, done = 0) => perDayFor(spanOf(suggestedDays(owed, usual), off), owed, coming, off, done);
/**
 * Did planned days off end since the last study? Something studied on their last
 * day does not undo the ones before it; a single day off with study on it was none.
 */
const endedDaysOff = (last, today) => daysOffRanges().some(r => r.last < today && (r.last > last || (r.last === last && r.first < last)));
/** Is the day `k` days after `today` a day off? */
export const offFrom = (today, ranges = daysOffRanges()) => (k) => ranges.length > 0 && isDayOff(addDays(today, k), ranges);

/** How many days' worth of cards `today` asks for: one, and each "Do more today". */
const sharesToday = (plan, today) => 1 + (plan.more?.day === today ? plan.more.shares : 0);

let starts = true, ends = true;
/**
 * This library is only a part of the learner's (downloaded courses,
 * src/offline/engine). Days of study in the others would look like days away,
 * so no plan starts here; and with a course being studied among them, what
 * still waits there is not seen, so none ends here either.
 */
export function studyIsPartial({ everyCourse }) { starts = false; ends = everyCourse; }

let startedFor = null;
let kept = null;
const totalChanges = () => stmt('SELECT total_changes() AS c').get().c;

/**
 * The gate as it stands: `off` on a day off (nothing is asked for), `cut` the
 * last card today asks for (null: no limit), `plan` while catching up.
 * Kept until the library changes or the next card comes due; a library with
 * neither costs two settings reads.
 */
export function reviewGate({ now = new Date() } = {}) {
    const timeZone = learnerTimeZone();
    const day = studyDay({ now: now.getTime(), timeZone });
    const version = `${day.date}|${timeZone}|${db.pragma('data_version', { simple: true })}`;
    const nowIso = now.toISOString();
    if (kept && kept.version === version && kept.changes === totalChanges() && kept.from <= nowIso && !(kept.until <= nowIso)) return kept.gate;
    const off = daysOffOn(day.date) != null;
    let plan = readPlan();
    let left = null;
    if (!off && !db.inTransaction) {
        if (starts && (startedFor !== version || neverAway(plan, nowIso, day))) {
            const next = startPlan(plan, nowIso, day);
            if (next !== plan) savePlan(plan = next);
            startedFor = version;
        }
        if (ends && plan && !plan.done && (left = waitingNow(nowIso, day)) === 0
            // Cards that wait for their files are owed all the same.
            && waitingNow(nowIso, day, ACTIVE_CARDS) === 0) savePlan(plan = { ...plan, done: true });
    }
    const active = plan && !plan.done ? plan : null;
    const gate = { day, off, plan: active, cut: null, left: 0, waiting: 0, done: 0 };
    if (active && !off) {
        gate.waiting = left ?? waitingNow(nowIso, day);
        gate.done = reviewedOn(day);
        gate.left = gate.waiting;
        if (active.perDay != null) {
            const room = Math.max(0, active.perDay * sharesToday(active, day.date) - gate.done);
            if (room < gate.waiting) {
                gate.left = room;
                gate.cut = room === 0 ? { at: '', id: 0 } : stmt(`
                    SELECT f.next_review AS at, f.id FROM ${askedCards()}
                    WHERE f.next_review IS NOT NULL AND f.next_review <= ? AND NOT ${doneToday()}
                    ORDER BY f.next_review, f.id LIMIT 1 OFFSET ?
                `).get(nowIso, day.start, day.end, room - 1);
            }
        }
    }
    const until = active && !off ? stmt(`SELECT MIN(f.next_review) AS at FROM ${askedCards()} WHERE f.next_review > ?`).get(nowIso).at : null;
    kept = db.inTransaction ? null : { version, changes: totalChanges(), from: nowIso, until, gate };
    return gate;
}

/** Do new cards wait? On a day off, and until a catch-up is done. */
export const newCardsWait = (opts) => { const g = reviewGate(opts); return g.off || g.plan != null; };

const quoted = (text) => String(text).split("'").join("''");

/**
 * SQL: is this card's review asked for now? `reviewDue` in decks.js is the name
 * the app uses. Built when the query is, never at load: the gate moves.
 * The pile is shared among active courses: one that is not keeps all it is owed.
 */
export function dueSql(alias) {
    const due = `${alias}.next_review IS NOT NULL AND ${alias}.next_review <= ${NOW_ISO} AND ${askableSql(alias)}`;
    const { off, cut, day } = reviewGate();
    if (off) return `(${due} AND 0)`;
    if (!cut) return `(${due})`;
    return `(${due} AND (${alias}.next_review < '${quoted(cut.at)}' OR (${alias}.next_review = '${quoted(cut.at)}' AND ${alias}.id <= ${Number(cut.id)})
        OR ${alias}.node_id IN (SELECT gn.id FROM live_nodes gn JOIN live_projects gp ON gp.id = gn.project_id WHERE gp.status <> 'active')
        OR (${alias}.stability IS NOT NULL AND julianday(${alias}.last_reviewed) >= julianday('${day.start}') AND julianday(${alias}.last_reviewed) < julianday('${day.end}'))))`;
}

/** The gate for one course's cards, for a caller that judges many in hand. */
export function gateOf(projectId, { now = new Date() } = {}) {
    const gate = reviewGate({ now });
    return gate.cut && !isActiveCourse(projectId) ? { ...gate, cut: null } : gate;
}
export const isActiveCourse = (projectId) => stmt("SELECT COALESCE(status, 'active') = 'active' AS yes FROM live_projects WHERE id = ?").get(projectId)?.yes === 1;

/** The same for a card in hand: `gate` is the one of its course. */
export function passesGate(card, gate) {
    if (gate.off) return false;
    const { cut, day } = gate;
    if (!cut || card.next_review < cut.at || (card.next_review === cut.at && card.id <= cut.id)) return true;
    if (card.stability == null || !card.last_reviewed) return false;
    const raw = String(card.last_reviewed);
    const at = Date.parse(/[zZ]$|[+-]\d\d:?\d\d$/.test(raw) ? raw : `${raw.replace(' ', 'T')}Z`);
    return at >= day.startMs && at < day.endMs;
}

/**
 * The day (0 is today) each card owed or coming due is asked for, over the next
 * `days` days (`days` itself: later), or null when nothing holds a card back in
 * them. For a forecast. `ranges`: days off to count with that are not stored.
 */
export function askedOn(days, { now = new Date(), ranges = daysOffRanges() } = {}) {
    const gate = reviewGate({ now });
    const off = offFrom(gate.day.date, ranges);
    const anyOff = Array.from({ length: days }, (_, k) => k).some(off);
    if (!gate.plan && !gate.off && !anyOff) return null;
    const end = dayBounds(addDays(gate.day.date, days - 1), gate.day.timeZone).end;
    const rows = stmt(`
        SELECT f.id, f.next_review AS at, ${doneToday()} AS again FROM ${askedCards()}
        WHERE f.next_review IS NOT NULL AND f.next_review < ? AND f.review_count > 0 ORDER BY f.next_review, f.id
    `).all(gate.day.start, gate.day.end, end);
    const out = new Map();
    const queue = [];
    // A stored day off that `ranges` takes out makes today the first day back.
    let next = 0, cap = gate.off ? 0 : gate.plan?.perDay ?? Infinity;
    // A pace the learner chose goes on after a day or two off, as in `startPlan`.
    let chosen = gate.plan?.chosen === true;
    let missed = 0;
    if (gate.off) {
        const last = lastStudied(gate.day) ?? gate.day.date;
        // Chosen and not begun: counted from the day it was chosen.
        missed = chosen && last < gate.plan.from ? daysBetween(gate.plan.from, gate.day.date) : daysBetween(last, gate.day.date) - 1;
    }
    for (let k = 0; k < days; k++) {
        const until = dayBounds(addDays(gate.day.date, k), gate.day.timeZone).end;
        while (next < rows.length && rows[next].at < until) {
            const r = rows[next++];
            if (k === 0 && r.again && !off(0)) out.set(r.id, 0);
            else queue.push(r.id);
        }
        if (off(k)) { cap = 0; missed++; continue; }
        if (cap === 0 && chosen && missed < MISSED_DAYS) cap = gate.plan.perDay ?? Infinity;
        missed = 0;
        // The first day back: what waits is shared out anew, as `startPlan` will then.
        if (cap === 0) {
            chosen = false;
            const usual = usualReviews(gate.day.date, gate.day.timeZone);
            const later = comingDue(now.toISOString(), gate.day, off).slice(k);
            cap = isPile(queue.length, usual) ? suggestedShare(queue.length, usual, later, (n) => off(k + n)) : Infinity;
        }
        const room = k === 0 && !gate.off && gate.plan?.perDay != null ? gate.left : cap;
        for (const id of queue.splice(0, room)) out.set(id, k);
        if (queue.length === 0) { cap = Infinity; chosen = false; }
    }
    for (const id of queue) out.set(id, days);
    return out;
}

/**
 * For today and each day after it: is it a day off, and the most reviews it asks
 * for if nothing is studied until then (null: every one that is due). For a phone
 * that counts by itself with no connection (server/dueTimes.js).
 */
export function mostAsked(days, { now = new Date() } = {}) {
    const gate = reviewGate({ now });
    const { date: today, timeZone } = gate.day;
    const nowIso = now.toISOString();
    const isOff = offFrom(today);
    const studied = lastStudied(gate.day);
    const last = studied ?? today;
    let share = gate.plan?.perDay ?? null;
    let coming = null;
    // Back after days off or days away: shared out anew when it is a pile, as `startPlan` will then.
    // A pace the learner chose goes on after a day or two.
    const back = (k) => {
        if (gate.plan?.chosen && (last < gate.plan.from ? daysBetween(gate.plan.from, addDays(today, k)) : daysBetween(last, addDays(today, k)) - 1) < MISSED_DAYS) return share;
        coming ??= comingDue(nowIso, gate.day, isOff);
        const owed = waitingNow(nowIso, gate.day) + coming.slice(0, k).reduce((a, b) => a + b, 0);
        const usual = usualReviews(last, timeZone);
        return isPile(owed, usual) ? suggestedShare(owed, usual, coming.slice(k), (n) => isOff(k + n)) : null;
    };
    const out = [];
    for (let k = 0; k < days; k++) {
        const off = k === 0 ? gate.off : isOff(k);
        const away = studied && daysBetween(last, addDays(today, k)) - 1 >= MISSED_DAYS;
        if (!off && k > 0 && (out[k - 1].off || away)) share = back(k);
        let most = off ? 0 : share;
        if (k === 0 && most) most = Math.max(0, most * sharesToday(gate.plan, today) - gate.done) + againNow(nowIso, gate.day);
        out.push({ off, most });
    }
    return out;
}

/** The plan as Today draws it (`CatchUp`, src/components/breaks/breakData.ts), or null. */
export function catchUpView({ now = new Date() } = {}) {
    const gate = reviewGate({ now });
    if (!gate.plan || gate.off) return null;
    const today = gate.day.date;
    const owed = gate.waiting + gate.done;
    const again = againNow(now.toISOString(), gate.day);
    const off = offFrom(today);
    const coming = comingDue(now.toISOString(), gate.day, off);
    const { options, current } = speeds({
        owed, coming, usual: usualReviews(gate.plan.gap, gate.day.timeZone), current: gate.plan.perDay, off,
        done: gate.done, shares: sharesToday(gate.plan, today),
    });
    return {
        total: gate.waiting + again,
        begun: (lastStudied(gate.day) ?? '') > gate.plan.gap,
        days: current,
        stored: getSetting(CATCH_UP_SETTING, ''),
        options: options.map(o => ({
            days: o.days, studyDays: studyDaysIn(o.days, off), perDay: o.perDay, until: addDays(today, o.last),
            coming: coming.slice(1, o.last + 1).reduce((a, b) => a + b, 0),
        })),
        todayLeft: gate.left + again,
    };
}

/** What catching up in `days` days would ask, written nowhere. Null when nothing is being caught up. */
export function spreadPreview(days, { now = new Date() } = {}) {
    const gate = reviewGate({ now });
    if (!gate.plan || gate.off) return null;
    const today = gate.day.date;
    const owed = gate.waiting + gate.done;
    if (days <= 1) return { days: 1, studyDays: 1, perDay: gate.waiting, until: today, coming: 0 };
    const off = offFrom(today);
    const coming = comingDue(now.toISOString(), gate.day, off);
    const perDay = perDayFor(days, owed, coming, off, gate.done);
    const last = lastDay(perDay, owed, coming, off, Math.max(perDay, gate.done));
    return { days: last + 1, studyDays: studyDaysIn(last + 1, off), perDay, until: addDays(today, last), coming: coming.slice(1, last + 1).reduce((a, b) => a + b, 0) };
}

/** Share the pile out over `days` days from today, days off among them; 1 is all of it today. False when nothing is being caught up. */
export function spreadReviews(days, { now = new Date() } = {}) {
    const gate = reviewGate({ now });
    if (!gate.plan || gate.off) return false;
    const n = Math.min(HORIZON, Math.max(1, Math.trunc(days)));
    const off = offFrom(gate.day.date);
    savePlan({
        gap: gate.plan.gap, from: gate.day.date, chosen: true,
        perDay: n === 1 ? null : perDayFor(n, gate.waiting + gate.done, comingDue(now.toISOString(), gate.day, off), off, gate.done),
    });
    return true;
}

/**
 * Undo of a chosen pace: the plan as it was stored before (`to`), extra shares
 * included. Only while the stored one is still what that press made (`from`),
 * so a later choice, here or on another computer, is never overwritten.
 */
export function restorePlan(from, to, { now = new Date() } = {}) {
    const gate = reviewGate({ now });
    if (!gate.plan || gate.off || typeof to !== 'string' || from !== getSetting(CATCH_UP_SETTING, '')) return false;
    let plan = null;
    try { plan = JSON.parse(to); } catch { /* not a plan */ }
    if (!isCatchUpPlan(plan) || plan.gap !== gate.plan.gap) return false;
    savePlan(plan);
    return true;
}

/**
 * Another day's share, today: the days after stay as they are, and the end comes
 * sooner. Counted from what is done already, which can be several shares: a
 * press always gives about one more, never nothing.
 */
export function moreToday({ now = new Date() } = {}) {
    const gate = reviewGate({ now });
    if (!gate.plan || gate.off || gate.plan.perDay == null) return false;
    const today = gate.day.date;
    const shares = Math.max(sharesToday(gate.plan, today), Math.round(gate.done / gate.plan.perDay));
    // `isCatchUpPlan` takes no more than a thousand.
    savePlan({ ...gate.plan, more: { day: today, shares: Math.min(shares, 1000) } });
    return true;
}

/** The cards still waiting for their turn when `first` comes: a slow plan is not done by then. */
function leftOver(first, today, now, ranges) {
    const days = daysBetween(today, first);
    return [...askedOn(days, { now, ranges }) ?? []].filter(([, k]) => k === days).map(([id]) => id);
}

/**
 * The cards that will be waiting on the first day back from these days off.
 * About: some of them are reviewed again before. `ranges`: the days off to count
 * with, for a preview of an edit that is not stored.
 */
export function waitingAfter(first, last, { now = new Date(), ranges = daysOffRanges() } = {}) {
    const day = studyDay({ now: now.getTime() });
    const from = first > day.date ? dayBounds(first, day.timeZone).start : null;
    const back = dayBounds(addDays(last, 1), day.timeZone);
    const inside = stmt(`SELECT COUNT(*) AS c FROM ${ACTIVE_CARDS} WHERE f.next_review < ? AND f.next_review >= ?`).get(back.end, from ?? '').c;
    const left = from == null ? [] : leftOver(first, day.date, now, ranges);
    // Reviewed before the days off begin, and coming round again inside them: the
    // share of its next interval, about twice the last one, that they cover.
    const again = from == null ? 0 : stmt(`
        SELECT COALESCE(SUM(MIN(1.0, ? / MAX(1.0, 2.0 * COALESCE(f.last_interval, 0)))), 0) AS c FROM ${ACTIVE_CARDS}
        WHERE f.next_review < ? AND f.review_count > 0 AND f.id NOT IN (SELECT value FROM json_each(?))
    `).get(daysBetween(first, last) + 2, from, JSON.stringify(left)).c;
    const cards = Math.round(inside + again + left.length);
    if (!cards) return null;
    const usual = usualReviews(day.date, day.timeZone);
    return { back: back.date, cards, days: isPile(cards, usual) ? suggestedDays(cards, usual) : 1 };
}
