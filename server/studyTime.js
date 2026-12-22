// server/studyTime.js — the record of time actually spent studying.
//
// The page counts it (src/utils/studyTime.ts, the rule is there) and sends
// entries of "this topic, this activity, this UTC hour, this many milliseconds"
// every half minute and when the learner leaves. This module keeps them in
// `study_time`, one row per (topic, hour, activity), and answers how long on a
// topic, a project or a day.
//
// **By the hour, not the day.** An hour can be put into whichever local day a
// reader is in; a day cannot be split again. Readings bucket by the learner's
// own day (server/studyDay.js), and an hour counts on the day that holds its
// middle.
//
// **A flush is written once.** The page names each flush and resends a failed
// one under the same name; the name is remembered (`study_time_flushes`) and a
// replay writes nothing.
//
// **Bounded, never trusted.** An entry is refused (and counted) unless its topic
// exists, its activity is in STUDY_ACTIVITIES, its hour is real, no later than
// the next one and no older than OLDEST_MS, and its milliseconds are whole and
// fit in an hour. An entry that carries its topic's `uuid` (a page keeps what it
// could not send) is refused when the number is another topic's by now. A row is
// capped at the hour it is in.

import db from './database.js';
import { answerClockShift, answerIs } from './answerTime.js';
import { dayBounds, learnerTimeZone, localDate, studyDay, studyToday } from './studyDay.js';
import { studyTimeDevice } from './syncChanges.js';

export const STUDY_ACTIVITIES = ['reading', 'questions', 'cards', 'checks', 'paper'];

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** At most this much time fits in one row: the hour it is in. */
export const MAX_ROW_MS = HOUR_MS;
/** An entry older than this is refused: a page kept offline that long has nothing reliable to say. */
export const OLDEST_MS = 60 * DAY_MS;
/** How long a flush id is remembered. As long as its entries are taken: a retry must never count twice. */
const FLUSH_MEMORY_MS = OLDEST_MS;
export const MAX_ENTRIES = 500;
/** How many days of one topic's history a topic panel is sent. */
const TOPIC_DAYS_SHOWN = 60;
/** How many topics a project panel ranks. */
const PROJECT_TOPICS_SHOWN = 6;

const FLUSH_ID = /^[A-Za-z0-9_-]{8,64}$/;
const HOUR_KEY = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})$/;

/** A body the route must refuse with a 400 rather than write anything from. */
export class StudyTimeError extends Error {
    constructor(message) {
        super(message);
        this.status = 400;
    }
}

/** `2026-10-04T09` → its first millisecond, or null for anything that is not a real UTC hour. */
export function hourStart(key) {
    if (typeof key !== 'string') return null;
    const m = HOUR_KEY.exec(key);
    if (!m) return null;
    const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4]);
    // Round-trip, so month 13 and hour 24 (which Date.UTC rolls over) are refused.
    return new Date(ms).toISOString().slice(0, 13) === key ? ms : null;
}

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const hourKeyOf = (ms) => new Date(ms).toISOString().slice(0, 13);
const HALF_HOUR_MS = HOUR_MS / 2;

/** The learner's date an hour counts on: the one that holds its middle. */
export const hourDate = (key, timeZone = learnerTimeZone()) => localDate(Date.parse(`${key}:00:00Z`) + HALF_HOUR_MS, timeZone);

/** The first and last hour keys whose middle falls inside a day from `dayBounds`. */
function dayHours({ startMs, endMs }) {
    const first = Math.ceil((startMs - HALF_HOUR_MS) / HOUR_MS) * HOUR_MS;
    const last = Math.ceil((endMs - HALF_HOUR_MS) / HOUR_MS) * HOUR_MS - HOUR_MS;
    return [hourKeyOf(first), hourKeyOf(last)];
}
const dayRange = (day) => dayHours(dayBounds(day));

let stmts = null;
function statements() {
    if (stmts) return stmts;
    stmts = {
        rememberFlush: db.prepare('INSERT OR IGNORE INTO study_time_flushes (id, at) VALUES (?, ?)'),
        forgetFlush: db.prepare('DELETE FROM study_time_flushes WHERE id = ?'),
        forgetFlushes: db.prepare('DELETE FROM study_time_flushes WHERE at < ?'),
        nodeUuid: db.prepare('SELECT uuid FROM live_nodes nodes WHERE id = ?').pluck(),
        deviceHour: db.prepare('SELECT COALESCE(SUM(active_ms), 0) FROM study_time WHERE device = ? AND hour = ?').pluck(),
        add: db.prepare(`
            INSERT INTO study_time (node_id, hour, activity, active_ms, device) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (node_id, hour, activity, device)
            DO UPDATE SET active_ms = MIN(active_ms + excluded.active_ms, ${MAX_ROW_MS})
        `),
        dayTotal: db.prepare('SELECT COALESCE(SUM(active_ms), 0) AS ms FROM study_time WHERE hour BETWEEN ? AND ?'),
        dayActivities: db.prepare('SELECT activity, SUM(active_ms) AS ms FROM study_time WHERE hour BETWEEN ? AND ? GROUP BY activity'),
        dayTopics: db.prepare(`
            SELECT st.node_id AS nodeId, SUM(st.active_ms) AS ms, n.title AS nodeTitle,
                   p.id AS projectId, p.name AS projectName, p.color AS projectColor
            FROM study_time st
            JOIN live_nodes n ON n.id = st.node_id
            JOIN live_projects p ON p.id = n.project_id
            WHERE st.hour BETWEEN ? AND ?
            GROUP BY st.node_id
            ORDER BY ms DESC, n.title
        `),
        // By the hour: which day an hour is on depends on the learner's zone,
        // so the hours are put into days in JS (`byLearnerDay`).
        hoursBetween: db.prepare(`
            SELECT hour, SUM(active_ms) AS ms
            FROM study_time WHERE hour BETWEEN ? AND ?
            GROUP BY hour
        `),
        node: db.prepare(`
            SELECT n.id, p.created_at AS projectCreated
            FROM live_nodes n JOIN live_projects p ON p.id = n.project_id WHERE n.id = ?
        `),
        // A topic and everything filed under it: a section's time is its topics'.
        subtreeRows: db.prepare(`
            WITH RECURSIVE sub(id) AS (
                SELECT ? UNION ALL SELECT n.id FROM live_nodes n JOIN sub ON n.parent_id = sub.id
            )
            SELECT st.hour AS hour, st.activity AS activity, SUM(st.active_ms) AS ms
            FROM study_time st WHERE st.node_id IN (SELECT id FROM sub)
            GROUP BY st.hour, st.activity
        `),
        project: db.prepare('SELECT id, created_at FROM live_projects projects WHERE id = ?'),
        projectRows: db.prepare(`
            SELECT st.hour AS hour, st.activity AS activity, SUM(st.active_ms) AS ms
            FROM study_time st JOIN live_nodes n ON n.id = st.node_id
            WHERE n.project_id = ?
            GROUP BY st.hour, st.activity
        `),
        projectTopics: db.prepare(`
            SELECT st.node_id AS nodeId, n.title AS title, SUM(st.active_ms) AS ms
            FROM study_time st JOIN live_nodes n ON n.id = st.node_id
            WHERE n.project_id = ?
            GROUP BY st.node_id
            ORDER BY ms DESC, n.title
            LIMIT ${PROJECT_TOPICS_SHOWN}
        `),
        since: db.prepare("SELECT value FROM settings WHERE key = 'study_time_since'"),
    };
    return stmts;
}

/** The UTC day the clock started counting in this library, or null before its migration ran. */
export function studyTimeSince() {
    try { return statements().since.get()?.value || null; } catch { return null; }
}

/** Is `created` (a SQLite or ISO timestamp) on a day before the clock started? */
function predatesClock(created) {
    const since = studyTimeSince();
    const day = typeof created === 'string' ? created.slice(0, 10) : '';
    return !!since && !!day && day < since;
}

/**
 * One entry as written, or null when it must be refused. `shift` is added to
 * the hour it names: a flush sent late (server/answerTime.js) read its hours
 * off the page's clock, which may have been hours wrong. A multiple of an hour.
 */
function validEntry(e, now, shift) {
    if (!e || typeof e !== 'object') return null;
    const { nodeId, activity, hour, ms } = e;
    if (!Number.isInteger(nodeId) || nodeId <= 0) return null;
    if (!STUDY_ACTIVITIES.includes(activity)) return null;
    const named = hourStart(hour);
    if (named == null) return null;
    const start = named + shift;
    if (start > now + HOUR_MS || start < now - OLDEST_MS) return null;
    if (!Number.isInteger(ms) || ms <= 0 || ms > HOUR_MS) return null;
    return { nodeId, activity, hour: hourKeyOf(start), ms, uuid: e.uuid };
}

/**
 * Write one flush from the page.
 *
 * @param {{ flushId: string, entries: unknown[] }} body
 * @param {{ now?: number }} [opts]  `now` for the gate; the server's clock otherwise.
 * @returns {{ duplicate: boolean, written: number, dropped: number, date: string, todayMs: number }}
 *   `todayMs` is the whole library's time on the learner's `date`, after this
 *   write — the number the page's live count starts from.
 */
export function recordStudyTime(body, { now = Date.now() } = {}) {
    if (!body || typeof body !== 'object') throw new StudyTimeError('Expected { flushId, entries }.');
    const { flushId, entries } = body;
    if (typeof flushId !== 'string' || !FLUSH_ID.test(flushId)) throw new StudyTimeError('flushId must be 8–64 letters, digits, "-" or "_".');
    if (!Array.isArray(entries)) throw new StudyTimeError('entries must be an array.');
    if (entries.length > MAX_ENTRIES) throw new StudyTimeError(`At most ${MAX_ENTRIES} entries per flush.`);

    const s = statements();
    const day = studyDay({ now });
    const date = day.date;
    const shift = Math.round(answerClockShift() / HOUR_MS) * HOUR_MS;
    let kept = true;
    const result = db.transaction(() => {
        s.forgetFlushes.run(new Date(now - FLUSH_MEMORY_MS).toISOString());
        if (s.rememberFlush.run(flushId, new Date(now).toISOString()).changes === 0) {
            return { duplicate: true, written: 0, dropped: 0 };
        }
        let written = 0, dropped = 0, full = 0;
        // Each device adds to its own row: this one's id while sync is on.
        const device = studyTimeDevice(db);
        for (const raw of entries) {
            const e = validEntry(raw, now, shift);
            const uuid = e && s.nodeUuid.get(e.nodeId);
            if (!uuid || (e.uuid !== undefined && e.uuid !== uuid)) { dropped++; continue; }
            // One device studies at most an hour in an hour, over every topic
            // and activity (two pages open at once count once); a synced copy
            // holds every device to the same (syncWire.js).
            const ms = Math.min(e.ms, HOUR_MS - s.deviceHour.get(device, e.hour));
            if (ms <= 0) { dropped++; full++; continue; }
            s.add.run(e.nodeId, e.hour, e.activity, ms, device);
            written++;
        }
        // Nothing of it is countable (too old, its topics gone): not kept, and
        // its id is not either, or the next send would pass for a repeat of it.
        kept = written > 0 || full > 0 || entries.length === 0;
        if (!kept) s.forgetFlush.run(flushId);
        return { duplicate: false, written, dropped };
    }).immediate();
    answerIs(kept ? 'recorded' : 'refused');
    const [from, to] = dayHours(day);
    return { ...result, date, todayMs: s.dayTotal.get(from, to).ms };
}

/** The `n` calendar days ending on `endDay`, oldest first (date arithmetic, no zone). */
function dayList(endDay, n) {
    const end = Date.parse(`${endDay}T00:00:00Z`);
    return Array.from({ length: n }, (_, i) => dayOf(end - (n - 1 - i) * DAY_MS));
}

/** `{hour, …, ms}` rows → `{day, …, ms}` rows, each hour on the learner's day that holds it. */
function byLearnerDay(rows) {
    const timeZone = learnerTimeZone();
    return rows.map(({ hour, ...rest }) => ({ day: hourDate(hour, timeZone), ...rest }));
}

/** `n` days ending on `endDay` across the library, oldest first, each with its milliseconds (0 kept). */
export function recentDays(endDay, n) {
    const days = dayList(endDay, n);
    const rows = statements().hoursBetween.all(dayRange(days[0])[0], dayRange(endDay)[1]);
    const byDay = new Map();
    for (const r of byLearnerDay(rows)) byDay.set(r.day, (byDay.get(r.day) || 0) + r.ms);
    return days.map(day => ({ day, ms: byDay.get(day) || 0 }));
}

/**
 * One of the learner's days across the library: the total, what it was spent doing, and
 * every topic it went to. The split matters because the day's counters only count what
 * was finished.
 */
export function dayStudyTime(day) {
    const [from, to] = dayRange(day);
    const s = statements();
    return {
        totalMs: s.dayTotal.get(from, to).ms,
        byActivity: Object.fromEntries(s.dayActivities.all(from, to).map(r => [r.activity, r.ms])),
        topics: s.dayTopics.all(from, to),
    };
}

/** Fold `{day, activity, ms}` rows into a total, a per-activity split and a per-day list. */
function summarise(rows) {
    const byActivity = {};
    const byDay = new Map();
    let totalMs = 0;
    for (const r of rows) {
        totalMs += r.ms;
        byActivity[r.activity] = (byActivity[r.activity] || 0) + r.ms;
        byDay.set(r.day, (byDay.get(r.day) || 0) + r.ms);
    }
    const days = [...byDay].map(([day, ms]) => ({ day, ms })).sort((a, b) => (a.day < b.day ? 1 : -1));
    return {
        totalMs,
        byActivity,
        days,
        studyDays: days.length,
        firstDay: days.length ? days[days.length - 1].day : null,
        lastDay: days.length ? days[0].day : null,
    };
}

/**
 * A topic, or a section with everything under it.
 *
 * `predates` says the course is older than the clock, so the panel can say
 * "counted since" rather than present a part as the whole.
 */
export function nodeStudyTime(nodeId) {
    const s = statements();
    const node = s.node.get(Number(nodeId));
    if (!node) return null;
    const sum = summarise(byLearnerDay(s.subtreeRows.all(node.id)));
    return {
        ...sum,
        days: sum.days.slice(0, TOPIC_DAYS_SHOWN),
        moreDays: Math.max(0, sum.days.length - TOPIC_DAYS_SHOWN),
        countedSince: studyTimeSince(),
        predates: predatesClock(node.projectCreated),
    };
}

/** A project: the total, the last `recent` days, and where the time went. */
export function projectStudyTime(projectId, { today = studyToday(), recent = 14 } = {}) {
    const s = statements();
    const project = s.project.get(Number(projectId));
    if (!project) return null;
    const sum = summarise(byLearnerDay(s.projectRows.all(project.id)));
    const byDay = new Map(sum.days.map(d => [d.day, d.ms]));
    return {
        totalMs: sum.totalMs,
        byActivity: sum.byActivity,
        studyDays: sum.studyDays,
        firstDay: sum.firstDay,
        lastDay: sum.lastDay,
        bestDay: sum.days.reduce((best, d) => (!best || d.ms > best.ms ? { date: d.day, ms: d.ms } : best), null),
        recent: dayList(today, recent).map(day => ({ day, ms: byDay.get(day) || 0 })),
        topics: s.projectTopics.all(project.id),
        countedSince: studyTimeSince(),
        predates: predatesClock(project.created_at),
    };
}
