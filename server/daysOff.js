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
import { KeyedError, k } from './clientError.js';
import { getSetting, setSettingValue } from './settingsStore.js';
import { DAYS_OFF_SETTING, isDaysOffList, MAX_DAYS_OFF, MAX_STRETCHES, offRanges } from './daysOffModel.js';
import { addDays, daysBetween, isScheduleDate } from './studyWeek.js';

const KEEP_DAYS = 366;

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

const save = (list, today) => {
    const from = addDays(today, -KEEP_DAYS);
    setSettingValue(DAYS_OFF_SETTING, JSON.stringify(list.filter(b => b.last >= from).slice(-MAX_STRETCHES)));
};

/** The two dates of new days off, checked beside the ones in `list`; throws words for the learner. */
export function checkDaysOff(first, last, today, list = storedDaysOff()) {
    if (!isScheduleDate(first) || !isScheduleDate(last)) throw new KeyedError(k('Choose a first and a last day.'));
    if (last < first) throw new KeyedError(k('The last day is before the first day.'));
    if (last < today) throw new KeyedError(k('These days have already passed.'));
    if (daysBetween(first, last) >= MAX_DAYS_OFF) throw new KeyedError(k('Days off can be at most a year long.'));
    if (list.some(b => b.first <= last && first <= b.last && b.last >= today)) throw new KeyedError(k('Some of these days are already days off.'));
}

const nextId = () => Math.max(0, ...storedDaysOff().map(b => b.id)) + 1;

export function addDaysOff(first, last, today) {
    checkDaysOff(first, last, today);
    const id = nextId();
    save([...storedDaysOff(), { id, first, last }], today);
    return id;
}

/**
 * Take a stretch out of the plan. Of one that has begun, the days that passed
 * stay: they were days off. `whole` takes those out too, for Undo of a stretch
 * just added. False when there is none with this id.
 */
export function removeDaysOff(id, today, { whole = false } = {}) {
    const list = storedDaysOff();
    const b = list.find(x => x.id === id);
    if (!b) return false;
    if (!whole && b.first < today && b.last >= today) return endDaysOff(id, today);
    save(list.filter(b => b.id !== id), today);
    return true;
}

/** Back early: the days off end yesterday, or never were when they began today. */
export function endDaysOff(id, today) {
    const b = storedDaysOff().find(x => x.id === id);
    if (!b || b.first > today || b.last < today) return false;
    if (b.first === today) return removeDaysOff(id, today);
    const ended = { ...b, last: addDays(today, -1) };
    if (ended.study_day > ended.last) delete ended.study_day;
    save(storedDaysOff().map(x => (x.id === id ? ended : x)), today);
    return true;
}

/** The same from Today's card, which counts days off set right after these as one: they end too. */
export function backToday(id, today) {
    let last = storedDaysOff().find(x => x.id === id)?.last;
    if (!endDaysOff(id, today)) return false;
    for (let next; (next = storedDaysOff().find(b => b.first === addDays(last, 1))); last = next.last) removeDaysOff(next.id, today);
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
    save([...storedDaysOff().map(x => (x.id === id ? until : x)), { id: nextId(), first: today, last: b.last, study_day: today }], today);
    return true;
}
