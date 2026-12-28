// The learner's days off: a holiday or a busy week, set before it starts.
//
// They hold for every course at once, so they are one library setting, not a
// column of each course. Stored as a list of `{ id, first, last, study_day? }`,
// both ends included. `study_day` is the one day inside it the learner chose to
// study anyway. Past ones are kept for a year: a week spent away on purpose is
// not a slow week (server/paceModel.js).
//
// What reads them: the topic dates and study-day counts (server/scheduling.js),
// the pace verdict (server/pace.js) and the reviews asked for (server/catchUp.js).
import { randomInt } from 'node:crypto';
import { KeyedError, k } from './clientError.js';
import { getSetting, setSettingValue } from './settingsStore.js';
import { DAYS_OFF_SETTING, isDaysOffList, KEEP_DAYS, MAX_DAYS_OFF, MAX_STORED, MAX_STRETCHES, offRanges } from './daysOffModel.js';
import { addDays, daysBetween, isScheduleDate } from './studyWeek.js';

let kept = { raw: null, list: [], ranges: [] };
function read() {
    const raw = getSetting(DAYS_OFF_SETTING, '');
    if (raw === kept.raw) return kept;
    let list = [];
    try { list = JSON.parse(raw || '[]'); } catch { list = []; }
    if (!isDaysOffList(list)) list = [];
    list.sort((a, b) => (a.first < b.first ? -1 : a.first > b.first ? 1 : a.id - b.id));
    kept = { raw, list, ranges: offRanges(list) };
    return kept;
}

/** Every stored stretch, oldest first. */
export const storedDaysOff = () => read().list;
/** The same as `offRanges(storedDaysOff())`, kept while the setting is unchanged. */
export const daysOffRanges = () => read().ranges;

/** The stretch `day` is in, unless the learner is studying that day anyway. */
export const daysOffOn = (day) => storedDaysOff().find(b => b.first <= day && day <= b.last && b.study_day !== day) ?? null;

/** A stretch that ends the day before `day`. */
const cutBefore = (b, day) => {
    const cut = { ...b, last: addDays(day, -1) };
    if (cut.study_day > cut.last) delete cut.study_day;
    return cut;
};

/**
 * Every day off of the last year is kept, once: days off may begin before today,
 * over ones that ended, and when both are past they share no day. Beside them
 * `checkDaysOff` limits those to come: together never over `MAX_STORED`, past
 * which the list would be no list.
 */
const save = (list, today) => {
    const from = addDays(today, -KEEP_DAYS);
    const past = [];
    for (const b of list.filter(b => b.last < today && b.last >= from).sort((a, b) => (a.last !== b.last ? (a.last < b.last ? 1 : -1) : a.first < b.first ? -1 : 1))) {
        const next = past.at(-1);
        if (!next || b.last < next.first) past.push(b);
        else if (b.first < next.first) past.push(cutBefore(b, next.first));
    }
    setSettingValue(DAYS_OFF_SETTING, JSON.stringify([...past.reverse(), ...list.filter(b => b.last >= today)].slice(-MAX_STORED)));
};

/** The two dates of new days off, checked beside the ones in `list`; throws words for the learner. */
export function checkDaysOff(first, last, today, list = storedDaysOff()) {
    if (!isScheduleDate(first) || !isScheduleDate(last)) throw new KeyedError(k('Choose a first and a last day.'));
    if (last < first) throw new KeyedError(k('The last day is before the first day.'));
    if (last < today) throw new KeyedError(k('These days have already passed.'));
    if (daysBetween(first, last) >= MAX_DAYS_OFF) throw new KeyedError(k('Days off can be at most a year long.'));
    if (list.some(b => b.first <= last && first <= b.last && b.last >= today)) throw new KeyedError(k('Some of these days are already days off.'));
    if (list.filter(b => b.last >= today).length >= MAX_STRETCHES) throw new KeyedError(k('Your plan has no room for more days off. Remove some first.'));
}

/** Drawn, not counted: a screen still showing a stretch that was removed must not reach the one added since. */
const newId = () => randomInt(1, 2 ** 47);

/**
 * `list` without the stretches in `ids`. Of one that has begun, the days that
 * passed stay: they were days off. `whole` takes those out too.
 */
export function takeOut(list, ids, today, { whole = false } = {}) {
    return list.flatMap(b => {
        if (!ids.includes(b.id)) return [b];
        if (whole || b.first >= today || b.last < today) return [];
        return [cutBefore(b, today)];
    });
}

/** New days off. `without`: ids taken out in the same edit; both are stored, or neither. */
export function addDaysOff(first, last, today, { without = [] } = {}) {
    const list = takeOut(storedDaysOff(), without, today);
    checkDaysOff(first, last, today, list);
    const id = newId();
    save([...list, { id, first, last }], today);
    return id;
}

/**
 * Take a stretch out of the plan (`takeOut`), `whole` for Undo of one just
 * added. False when there is none with this id.
 */
export function removeDaysOff(id, today, { whole = false } = {}) {
    const list = storedDaysOff();
    if (!list.some(b => b.id === id)) return false;
    save(takeOut(list, [id], today, { whole }), today);
    return true;
}

/** The same for several, in one write. One that is gone already is what was asked for. */
export const removeEach = (ids, today) => save(takeOut(storedDaysOff(), ids, today), today);

/** Back early: the days off end yesterday, or never were when they began today. */
export function endDaysOff(id, today) {
    const b = storedDaysOff().find(x => x.id === id);
    if (!b || b.first > today || b.last < today) return false;
    return removeDaysOff(id, today);
}

/** The same from Today's card, which counts days off set right after these as one: they end too, in one write. */
export function backToday(id, today) {
    const list = storedDaysOff();
    const b = list.find(x => x.id === id);
    if (!b || b.first > today || b.last < today) return false;
    const run = [b];
    for (let next; (next = list.find(x => x.first === addDays(run.at(-1).last, 1)));) run.push(next);
    save(takeOut(list, run.map(x => x.id), today), today);
    return true;
}

/** Study today and stay off the other days. A stretch holds one such day: from the second on, it is split. */
export function studyOnDayOff(id, today) {
    const b = storedDaysOff().find(x => x.id === id);
    if (!b || b.first > today || b.last < today) return false;
    // A later day than today was studied before a flight west: it moves.
    if (b.study_day == null || b.study_day >= today) {
        save(storedDaysOff().map(x => (x.id === id ? { ...b, study_day: today } : x)), today);
        return true;
    }
    const until = { ...b, last: addDays(today, -1) };
    save([...storedDaysOff().map(x => (x.id === id ? until : x)), { id: newId(), first: today, last: b.last, study_day: today }], today);
    return true;
}
