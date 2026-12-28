// Calendar dates and the study week: the date arithmetic under every schedule.
// No database and no clock, so the browser imports it too (the New course form
// counts the same study days the server does). `scheduling.js` re-exports what
// it always exported.

/**
 * Parse a date string (YYYY-MM-DD) into a Date at midnight UTC, or null when there is none.
 * @param {string | null | undefined} dateStr
 */
export function parseDate(dateStr) {
    if (!dateStr) return null;
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
}

/** @param {Date} date */
export function formatDate(date) {
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, '0');
    const d = String(date.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/** @param {string} dateStr @param {number} days */
export function addDays(dateStr, days) {
    const d = /** @type {Date} */ (parseDate(dateStr));
    d.setUTCDate(d.getUTCDate() + days);
    return formatDate(d);
}

/**
 * The same day `months` later, or the last day of a month too short for it.
 * @param {string} dateStr @param {number} months
 */
export function addMonths(dateStr, months) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
    return formatDate(new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))));
}

/**
 * Get the ISO day-of-week (1=Mon, 7=Sun) for a date string.
 * @param {string} dateStr
 */
export function getISODay(dateStr) {
    const d = /** @type {Date} */ (parseDate(dateStr));
    const jsDay = d.getUTCDay(); // 0=Sun
    return jsDay === 0 ? 7 : jsDay;
}

/** @param {string} startDate @param {string} endDate */
export function daysBetween(startDate, endDate) {
    const s = parseDate(startDate);
    const e = parseDate(endDate);
    return Math.round((Number(e) - Number(s)) / (1000 * 60 * 60 * 24));
}

/** Mon–Fri, the study week a project has until somebody says otherwise. */
export const DEFAULT_STUDY_DAYS = [1, 2, 3, 4, 5];

/**
 * `projects.study_days` as an array of ISO weekdays, whatever is in the column.
 * The column is free TEXT that `PUT /api/projects/:id` writes verbatim, so it may
 * not be valid JSON.
 *
 * Anything unreadable, empty, or not a list of weekdays falls back to the
 * default: refusing to schedule is worse than scheduling Monday to Friday.
 * @param {string | null | undefined} raw
 */
export function readStudyDays(raw) {
    let parsed;
    try { parsed = JSON.parse(raw || JSON.stringify(DEFAULT_STUDY_DAYS)); } catch { return [...DEFAULT_STUDY_DAYS]; }
    if (!Array.isArray(parsed)) return [...DEFAULT_STUDY_DAYS];
    const days = [...new Set(parsed.map(Number).filter(d => Number.isInteger(d) && d >= 1 && d <= 7))];
    return days.length ? days.sort((a, b) => a - b) : [...DEFAULT_STUDY_DAYS];
}

/**
 * The longest window a schedule may span: twenty years. Date lists here are
 * built a day at a time from request dates, and better-sqlite3 shares the one
 * thread, so an absurd deadline would block the whole server.
 */
export const MAX_SCHEDULE_DAYS = 366 * 20;

/**
 * A string `isScheduleDate` said yes to. A type of its own, because a string it
 * said no to is still a string.
 * @typedef {string & { readonly scheduleDate: true }} ScheduleDate
 */

/**
 * A real calendar date written `YYYY-MM-DD` (2026-02-30 is not one), in the
 * years 1900–2199 — so even a date judged alone, with no start beside it,
 * bounds the loops that walk up to it from today.
 * @param {unknown} value
 * @returns {value is ScheduleDate}
 */
export function isScheduleDate(value) {
    if (typeof value !== 'string' || !/^(19|20|21)\d{2}-\d{2}-\d{2}$/.test(value)) return false;
    const d = /** @type {Date} */ (parseDate(value));
    return !Number.isNaN(d.getTime()) && formatDate(d) === value;
}

/**
 * How many study days fall between two dates, inclusive, counted by whole weeks
 * so a century costs the same as a week. `daysOff`: the learner's days off
 * (`daysOffRanges`, server/daysOff.js), in ranges that never overlap; the study
 * days inside them are not counted.
 * @param {string} startDate @param {string} endDate @param {number[]} studyDays
 * @param {{ first: string, last: string }[]} [daysOff]
 * @returns {number}
 */
export function countStudyDays(startDate, endDate, studyDays, daysOff = []) {
    if (!isScheduleDate(startDate) || !isScheduleDate(endDate) || startDate > endDate) return 0;
    if (daysOff.length) {
        return daysOff.reduce((left, r) => left - countStudyDays(r.first > startDate ? r.first : startDate, r.last < endDate ? r.last : endDate, studyDays),
            countStudyDays(startDate, endDate, studyDays));
    }
    const span = daysBetween(startDate, endDate) + 1;
    const weeks = Math.floor(span / 7);
    let count = weeks * new Set(studyDays).size;
    const cursor = /** @type {Date} */ (parseDate(startDate));
    cursor.setUTCDate(cursor.getUTCDate() + weeks * 7);
    for (let i = 0; i < span % 7; i++) {
        if (studyDays.includes(getISODay(formatDate(cursor)))) count++;
        cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return count;
}
