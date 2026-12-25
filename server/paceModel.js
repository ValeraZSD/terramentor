// server/paceModel.js — will this date work, judged from the learner's own record.
//
// Pure arithmetic over dates. No database, no clock, no randomness, no imports:
// "today" and every completion arrive as `YYYY-MM-DD` strings on the learner's
// own calendar, so the same facts give the same verdict wherever they are read
// (a library reading its own record, or a school recomputing it from the topic
// status and completion times a library sends it). The readers live in
// server/pace.js.
//
// The unit is work closed per WEEK: topics closed, or for a course measured in
// cards, new cards met. Never a per-day rate: real records hold bulk days (16
// topics in one sitting) and long empty stretches, and a day rate turns both
// into nonsense.
//
// Three numbers, each from the learner's own weeks:
//   recent  — the last 12 weeks, a week counting half as much every 4 weeks back
//   best    — the best 4 weeks in a row, ever: a pace the learner has shown
//   needed  — open work divided by the weeks left to the date
//
// The verdict compares them (bands below). It never prints one finish date: on a
// record that is a crunch and then nothing, a single predicted date missed the
// next four weeks by a median 61%. From four weeks of data it gives a RANGE
// (20th to 80th percentile of a seeded replay of the learner's own weeks) and
// names the stretch of weeks it replayed.

const DAY_MS = 86_400_000;

/** How many of the newest weeks the recent pace reads. */
export const RECENT_WEEKS = 12;
/** A week counts half as much every this many weeks back. */
export const HALF_LIFE_WEEKS = 4;
/** The best pace is the best run of this many weeks in a row. */
export const BEST_RUN_WEEKS = 4;
/** Needed at or below this share of the best pace is "under pace", above it "tight". */
export const UNDER_PACE_SHARE = 0.6;
/** Weeks of data before the app gives a verdict. */
export const VERDICT_FROM_WEEKS = 2;
/** Weeks of data before it gives a finish range. */
export const RANGE_FROM_WEEKS = 4;
/** With one week of data it speaks only when the date needs this many times the pace so far. */
export const EARLY_FACTOR = 2;
/** The record reaches back at most this many weeks (three years). */
export const MAX_HISTORY_WEEKS = 156;
/**
 * A date closer than this is judged as this many weeks of work: the weekly rate
 * divided by "one day left" would call the last topic of any course out of reach.
 */
export const MIN_HORIZON_WEEKS = 1;
export const RANGE_LOW = 0.2;
export const RANGE_HIGH = 0.8;
const REPLAYS = 2000;
const REPLAY_HORIZON_WEEKS = 520;
const REPLAY_SEED = 0x5eed;
// Comparisons of two paces tolerate float noise: 0.6 x 6 is 3.5999999999999996.
const EPS = 1e-9;

/**
 * learning     — under two weeks of data; `early` says whether the date already
 *                needs at least twice the pace so far
 * on_pace      — the recent pace is at least the pace needed
 * under_pace   — below it, but the date needs at most 60% of the best pace
 * tight        — the date needs more than 60% of the best pace, up to all of it
 * out_of_reach — the date needs more than the best pace ever held
 * done         — nothing open
 * passed       — the date has gone by, with work open (the deadline day itself
 *                still counts, as one week's work at least)
 * no_date      — the course has no date
 */
export const BANDS = ['learning', 'on_pace', 'under_pace', 'tight', 'out_of_reach', 'done', 'passed', 'no_date'];

/**
 * In the order they are offered, the ones that keep the date first:
 * fit_subset   — study the N that fit (out of reach)
 * plan_weekly  — plan N a week (tight or under pace)
 * check_known  — check what you already know (the placement check; topics only)
 * pause_others — pause the other courses (never for a date a teacher set)
 * move_date    — move the date (only a date the learner set and did not lock)
 */
export const OFFERS = ['fit_subset', 'plan_weekly', 'check_known', 'pause_others', 'move_date'];

const dayNum = (date) => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
/** dayNum of a `YYYY-MM-DD` string, or null for anything else. */
function dayNumOf(date) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const n = dayNum(date);
    // Date.parse rolls 2026-02-30 over to 2 March: a day that reads back
    // differently does not exist.
    return Number.isFinite(n) && dayStr(n) === date ? n : null;
}
const dayStr = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const weightOf = (weeksAgo) => Math.pow(0.5, weeksAgo / HALF_LIFE_WEEKS);
/** How many days from day number `from` up to, not including, `to` are inside `daysOff`. */
const offBetween = (daysOff, from, to) => daysOff.reduce((n, r) =>
    n + Math.max(0, Math.min(dayNum(r.last) + 1, to) - Math.max(dayNum(r.first), from)), 0);
/** The day number `n` study-able days after `from`: days off are stepped over. */
const afterDaysOff = (daysOff, from, n) => {
    let at = from + n;
    for (const r of daysOff) {
        const first = Math.max(dayNum(r.first), from);
        const last = dayNum(r.last);
        if (last >= from && first <= at) at += last - first + 1;
    }
    return at;
};
const meanOf = (blocks) => {
    const weights = blocks.reduce((a, b) => a + b.weight, 0);
    return weights > 0 ? blocks.reduce((a, b) => a + b.count * b.weight, 0) / weights : 0;
};
/**
 * A stretch as full weeks of study, `{ count, weight }` each: a week with days
 * off is what the work on its open days would make of seven, and weighs as much
 * as it had of them. Less than one week of open days says little about a pace,
 * so it is scaled down: three topics on the one open day of a month is no 21 a
 * week. Days off never make a stretch slower than its plain count.
 */
function fullWeeks(weeks, weightOf) {
    const plain = weeks.map((w, i) => ({ count: w.count, weight: weightOf(i) }));
    if (!weeks.some(w => w.off)) return plain;
    const open = weeks.map(w => (7 - (w.off ?? 0)) / 7);
    const sure = Math.min(1, open.reduce((a, b) => a + b, 0));
    const studied = plain
        .map((w, i) => ({ count: (w.count - (weeks[i].onDaysOff ?? 0)) / open[i] * sure, weight: w.weight * open[i] }))
        .filter(w => w.weight > 0);
    return meanOf(studied) > meanOf(plain) ? studied : plain;
}
const round2 = (x) => (x == null ? null : Math.round(x * 100) / 100);

/**
 * The learner's weeks, from the days work was closed.
 *
 * Weeks are 7-day blocks ending YESTERDAY: today is not over, and a block that
 * held half of today would read every morning as a slow week. Only blocks that
 * start on or after `since` (the day the record begins) are weeks of data.
 *
 * A day the learner took off is no slow day: a week counts by the days it had
 * for studying, in the recent pace, the best one and the finish they give, and
 * one that was all days off counts in none of them (`fullWeeks`).
 *
 * @param {string[]} days   one `YYYY-MM-DD` per unit of work closed (repeats allowed)
 * @param {{ since: string|null, today: string, daysOff?: { first: string, last: string }[] }} at
 *   `daysOff`: ranges in order that never overlap
 * @returns {{ weeks: Array<{ start: string, end: string, count: number, off?: number, onDaysOff?: number }>, weeksOfData: number,
 *   recent: number|null, best: number|null, bestStretch: { start: string, end: string }|null,
 *   quietWeeks: number }}  weeks newest first
 */
export function learnerPace(days, { since, today, daysOff = [] }) {
    const t = dayNumOf(today);
    if (t == null) throw new TypeError(`learnerPace: today must be YYYY-MM-DD, got ${String(today).slice(0, 20)}`);
    // The facts may come from another party: a date that is not one is left
    // out, and the record reaches back at most MAX_HISTORY_WEEKS, so one
    // completion imported with a 1970 date cannot add fifty years of empty weeks.
    const sinceNum = dayNumOf(since);
    const first = sinceNum == null ? null : Math.max(sinceNum, t - MAX_HISTORY_WEEKS * 7);
    const perDay = new Map();
    for (const d of days || []) {
        const n = dayNumOf(d);
        if (n != null) perDay.set(n, (perDay.get(n) || 0) + 1);
    }
    const weeks = [];
    if (first != null) {
        for (let i = 0; ; i++) {
            const end = t - 1 - i * 7;
            const start = end - 6;
            if (start < first) break;
            const off = offBetween(daysOff, start, end + 1);
            let count = 0, onDaysOff = 0;
            for (let d = start; d <= end; d++) {
                const done = perDay.get(d) || 0;
                count += done;
                if (off && done && offBetween(daysOff, d, d + 1)) onDaysOff += done;
            }
            weeks.push({ start: dayStr(start), end: dayStr(end), count, ...(off ? { off, onDaysOff } : {}) });
        }
    }

    const n = weeks.length;
    const recent = n > 0 ? meanOf(fullWeeks(weeks.slice(0, RECENT_WEEKS), weightOf)) : null;

    // Best run of four (or of every week there is, while there are fewer). Newest
    // first, so of two equal runs the more recent one is named.
    let best = null, bestStretch = null;
    const run = Math.min(n, BEST_RUN_WEEKS);
    for (let i = 0; run > 0 && i + run <= n; i++) {
        const mean = meanOf(fullWeeks(weeks.slice(i, i + run), () => 1));
        if (best == null || mean > best + EPS) {
            best = mean;
            bestStretch = { start: weeks[i + run - 1].start, end: weeks[i].end };
        }
    }

    let quietWeeks = 0;
    for (const w of weeks) {
        if (w.count > 0) break;
        if ((w.off ?? 0) < 7) quietWeeks++;
    }

    return { weeks, weeksOfData: n, recent, best, bestStretch, quietWeeks };
}

// mulberry32: a small seeded generator, so the same record gives the same range.
function seeded(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6D2B79F5) >>> 0;
        let x = s;
        x = Math.imul(x ^ (x >>> 15), x | 1);
        x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
        return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * Replay `blocks` (weekly counts, drawn with `weights`) until `remaining` is
 * done, many times; the 20th and 80th percentile finish, in days from today.
 * Null when the weeks replayed cannot finish it within ten years.
 */
function replayRange(blocks, weights, remaining) {
    const total = weights.reduce((a, b) => a + b, 0);
    const mean = blocks.reduce((s, x, i) => s + x * weights[i], 0) / total;
    if (!(mean > 0) || mean * REPLAY_HORIZON_WEEKS < remaining) return null;
    const rand = seeded(REPLAY_SEED);
    const draw = () => {
        let r = rand() * total;
        for (let i = 0; i < blocks.length; i++) {
            r -= weights[i];
            if (r <= 0) return blocks[i];
        }
        return blocks[blocks.length - 1];
    };
    const finishes = [];
    for (let s = 0; s < REPLAYS; s++) {
        let left = remaining, wk = 0, at = Infinity;
        while (wk < REPLAY_HORIZON_WEEKS) {
            const x = draw();
            if (x >= left) { at = wk * 7 + Math.max(1, Math.ceil((left / x) * 7)); break; }
            left -= x;
            wk++;
        }
        finishes.push(at);
    }
    finishes.sort((a, b) => a - b);
    const q = (p) => finishes[Math.min(finishes.length - 1, Math.floor(p * finishes.length))];
    const low = q(RANGE_LOW), high = q(RANGE_HIGH);
    if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
    return { low, high };
}

function finishRanges(pace, open, t, daysOff) {
    const none = { recent: null, best: null };
    if (pace.weeksOfData < RANGE_FROM_WEEKS || !(open > 0)) return none;
    const at = (n) => dayStr(afterDaysOff(daysOff, t, n - 1));
    const asRange = (r, stretch) => (r ? { from: at(r.low), to: at(Math.max(r.high, r.low + 1)), stretch } : null);

    // Days off to come are stepped over (`at`), so a week replayed is a full one.
    const replay = (weeks, weightOf) => {
        const full = fullWeeks(weeks, weightOf);
        return replayRange(full.map(w => w.count), full.map(w => w.weight), open);
    };
    const k = Math.min(pace.weeksOfData, RECENT_WEEKS);
    const recentWeeks = pace.weeks.slice(0, k);
    const recent = asRange(
        replay(recentWeeks, weightOf),
        { start: recentWeeks[k - 1].start, end: recentWeeks[0].end },
    );

    let best = null;
    if (pace.bestStretch) {
        const bestBlocks = pace.weeks.filter(w => w.start >= pace.bestStretch.start && w.end <= pace.bestStretch.end);
        best = asRange(replay(bestBlocks, () => 1), pace.bestStretch);
    }
    return { recent, best };
}

/**
 * The verdict on one date.
 *
 * @param {ReturnType<typeof learnerPace>} pace
 * @param {object} course
 * @param {number} course.open              work still open (topics, or cards not met yet)
 * @param {string|null} course.deadline     `YYYY-MM-DD`
 * @param {string} course.today             the learner's today, `YYYY-MM-DD`
 * @param {'topics'|'cards'} [course.unit]
 * @param {boolean} [course.fixed]          the learner ticked "cannot move"
 * @param {boolean} [course.assigned]       a teacher set the date (implies fixed)
 * @param {boolean} [course.canCheckKnown]  the placement check can run on this course
 * @param {number} [course.otherCourses]    other active courses with a date and open work
 * @param {{ first: string, last: string }[]} [course.daysOff]  days off, in order, never overlapping
 */
export function judgeDate(pace, {
    open, deadline, today, unit = 'topics', fixed = false, assigned = false, canCheckKnown = false, otherCourses = 0, daysOff = [],
}) {
    const t = dayNumOf(today);
    if (t == null) throw new TypeError(`judgeDate: today must be YYYY-MM-DD, got ${String(today).slice(0, 20)}`);
    const locked = Boolean(fixed || assigned);
    const due = dayNumOf(deadline);
    const daysLeft = due == null ? null : due - t;
    // The deadline day is still a day to study on (as `deadlineInfo` in
    // server/today.js counts it): a date is passed only once it has gone by.
    const weeksLeft = daysLeft != null && daysLeft >= 0 ? Math.max((daysLeft - offBetween(daysOff, t, due)) / 7, MIN_HORIZON_WEEKS) : null;
    const needed = weeksLeft ? open / weeksLeft : null;
    const recent = pace.recent;
    const best = pace.best;
    const fits = weeksLeft && best != null ? Math.min(open, Math.floor(best * weeksLeft + EPS)) : null;

    let band;
    let early = false;
    if (due == null) band = 'no_date';
    else if (!(open > 0)) band = 'done';
    else if (daysLeft < 0) band = 'passed';
    else if (pace.weeksOfData < VERDICT_FROM_WEEKS) {
        band = 'learning';
        // One week of data is enough to say "this needs twice what you are
        // doing", nothing finer.
        early = pace.weeksOfData >= 1 && needed >= EARLY_FACTOR * recent - EPS;
    } else if (recent >= needed - EPS) band = 'on_pace';
    else if (needed > best + EPS) band = 'out_of_reach';
    else if (needed > best * UNDER_PACE_SHARE + EPS) band = 'tight';
    else band = 'under_pace';

    const offers = [];
    const misses = band === 'under_pace' || band === 'tight' || band === 'out_of_reach';
    if (misses) {
        if (band === 'out_of_reach' && fits > 0) offers.push({ kind: 'fit_subset', count: fits });
        if (band !== 'out_of_reach') offers.push({ kind: 'plan_weekly', perWeek: Math.ceil(needed - EPS) });
        if (canCheckKnown && unit === 'topics') offers.push({ kind: 'check_known' });
        if (!assigned && otherCourses > 0) offers.push({ kind: 'pause_others' });
    }
    if ((misses || band === 'passed') && !locked) offers.push({ kind: 'move_date' });

    const showsRange = band !== 'no_date' && band !== 'done' && band !== 'passed';
    return {
        unit,
        band,
        early,
        open,
        deadline: due == null ? null : deadline,
        daysLeft,
        needed: round2(needed),
        recent: round2(recent),
        best: round2(best),
        bestStretch: pace.bestStretch,
        fits,
        weeksOfData: pace.weeksOfData,
        quietWeeks: pace.quietWeeks,
        ranges: showsRange ? finishRanges(pace, open, t, daysOff) : { recent: null, best: null },
        owner: assigned ? 'teacher' : 'learner',
        fixed: locked,
        offers,
    };
}

/** The bands the plan's strip and its "this week" line are drawn for: a date still ahead with work open. */
export const STRIP_BANDS = ['on_pace', 'under_pace', 'tight', 'out_of_reach', 'learning'];

/**
 * The weekly amount the "this week" line counts against: open work plus what closed this week,
 * over the weeks left from Monday, rounded up. Closing work leaves it unchanged, so the goal does
 * not move as the learner meets it. Skipping, adding or reopening a topic, an import's cards and
 * a new date do move it. Days off have no part of it, in the weeks left or in this one. Null under
 * one a week, and with no date ahead.
 *
 * @param {{ open: number, doneThisWeek: number, deadline: string|null, weekStart: string,
 *   daysOff?: { first: string, last: string }[] }} week
 * @returns {number|null}
 */
export function weeklyTarget({ open, doneThisWeek, deadline, weekStart, daysOff = [] }) {
    const due = dayNumOf(deadline);
    const monday = dayNumOf(weekStart);
    if (due == null || monday == null || due < monday) return null;
    // The part of the days before the date that is in this week. Days off after the date are no part of either.
    const openTo = (day) => day - monday - offBetween(daysOff, monday, day);
    const before = openTo(due);
    // No open day before it: all of it is for the date itself, when that is in this week and open.
    const part = before > 0 ? openTo(Math.min(monday + 7, due)) / before : openTo(Math.min(monday + 7, due + 1)) > 0 ? 1 : 0;
    const needed = (Math.max(0, open) + Math.max(0, doneThisWeek)) * part;
    return needed < 1 - EPS ? null : Math.ceil(needed - EPS);
}

/** Bands that take the whole week: while one of them is served, nothing dated later gets new work. */
export const CROWDING_BANDS = ['tight', 'out_of_reach'];

/**
 * One capacity for the whole library: which courses get new work this week,
 * nearest date first.
 *
 * The learner has one week, not one per course. Each unit (topics, cards) is
 * shared on its own: a deck's new cards do not use up a course's topics. The
 * capacity of a unit is the best pace the learner has held in it; with no
 * such pace yet (under two weeks of data) nothing is rationed. A best of 0
 * is a pace, not a missing one: the nearest date takes the week.
 *
 * Walked nearest date first, each dated course takes the pace its date needs
 * from what is left. A course whose date needs more than is left is `short`
 * (it gets the rest); a `tight` or `out_of_reach` course takes the whole week.
 * After either, every course dated later in that unit, and every undated one,
 * is `waiting`: a far course gets nothing while a near one cannot be met.
 * Courses without a date, or whose date has gone by, come after the dated
 * ones, in the order given. A paused course is left out; a finished one has
 * nothing to serve.
 *
 * @param {Array<{ id: number|string, unit?: 'topics'|'cards', band: string,
 *   needed?: number|null, deadline?: string|null, paused?: boolean }>} courses
 *   one verdict per course (`judgeDate`), plus the pause mark; undated courses
 *   carry band 'no_date'
 * @param {{ topics?: number|null, cards?: number|null }} capacity the best
 *   weekly pace per unit, null when not known yet
 * @returns {{ order: Array<number|string>, courses: Map<number|string, { status: string,
 *   share: number|null, rank: number|null }>, units: Record<string, { capacity: number|null,
 *   claimed: number, crowdedBy: number|string|null }> }}
 *   `order` is every course that gets new work, first served first
 */
export function shareCapacity(courses, capacity = {}) {
    const out = new Map();
    const units = {};
    const unitOf = (c) => (c.unit === 'cards' ? 'cards' : 'topics');
    for (const u of ['topics', 'cards']) {
        const cap = capacity[u];
        units[u] = { capacity: Number.isFinite(cap) && cap >= 0 ? cap : null, claimed: 0, crowdedBy: null };
    }
    const dated = [];
    const rest = [];
    for (const c of courses || []) {
        if (c.paused) { out.set(c.id, { status: 'paused', share: null, rank: null }); continue; }
        if (c.band === 'done') { out.set(c.id, { status: 'done', share: null, rank: null }); continue; }
        const due = dayNumOf(c.deadline);
        if (due != null && c.band !== 'passed' && c.band !== 'no_date') dated.push({ c, due });
        else rest.push(c);
    }
    // Same day: the order given (the learner's own order of courses); the sort is stable.
    dated.sort((a, b) => a.due - b.due);

    const order = [];
    for (const { c } of dated) {
        const u = units[unitOf(c)];
        if (u.crowdedBy != null) { out.set(c.id, { status: 'waiting', share: 0, rank: null }); continue; }
        const needed = Number.isFinite(c.needed) && c.needed > 0 ? c.needed : 0;
        let status = 'served';
        let share = needed;
        if (u.capacity != null) {
            const left = Math.max(0, u.capacity - u.claimed);
            if (needed > left + EPS) status = 'short';
            if (CROWDING_BANDS.includes(c.band) || status === 'short') { share = left; u.crowdedBy = c.id; }
            u.claimed += share;
        }
        out.set(c.id, { status, share: round2(share), rank: order.length });
        order.push(c.id);
    }
    for (const c of rest) {
        const u = units[unitOf(c)];
        if (u.crowdedBy != null) { out.set(c.id, { status: 'waiting', share: 0, rank: null }); continue; }
        const left = u.capacity == null ? null : Math.max(0, u.capacity - u.claimed);
        out.set(c.id, { status: c.band === 'passed' ? 'passed' : 'undated', share: round2(left), rank: order.length });
        order.push(c.id);
    }
    for (const u of Object.values(units)) u.claimed = round2(u.claimed);
    return { order, courses: out, units };
}
