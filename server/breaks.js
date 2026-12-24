// What days off do to the dated courses, worked out before they are saved, and
// the one answer every screen about days off and catching up reads.
import db from './database.js';
import { catchUpView, waitingAfter } from './catchUp.js';
import { checkDaysOff, daysOffOn, daysOffRanges, storedDaysOff, takeOut } from './daysOff.js';
import { offRanges } from './daysOffModel.js';
import { libraryPace, projectVerdict } from './pace.js';
import { getValidStudyDates } from './scheduling.js';
import { addDays, countStudyDays, readStudyDays } from './studyWeek.js';
import { studyToday } from './studyDay.js';

const shown = ({ id, first, last }) => ({ id, first, last });

/** `BreaksData` (src/components/breaks/breakData.ts). */
export function breaksView({ now = new Date() } = {}) {
    const today = studyToday({ now: now.getTime() });
    const current = daysOffOn(today);
    return {
        breaks: storedDaysOff().filter(b => b.last >= today).map(shown),
        // Back after the whole run: days off can follow each other without a gap.
        current: current && { ...shown(current), back: addDays(daysOffRanges().find(r => r.first <= today && today <= r.last).last, 1) },
        catchUp: catchUpView({ now }),
    };
}

/**
 * What `first` to `last` off would do, on top of the days off already set: each
 * active course whose date is still ahead when they begin, and the cards that
 * will be waiting after. `without`: ids the learner is taking out in the same
 * edit. Stores nothing of it.
 */
export function previewDaysOff(first, last, { now = new Date(), without = [] } = {}) {
    const today = studyToday({ now: now.getTime() });
    const kept = takeOut(storedDaysOff(), without, today);
    checkDaysOff(first, last, today, kept);
    const before = offRanges(kept);
    const after = offRanges([...kept, { id: 0, first, last }]);
    const library = libraryPace({ now: now.getTime() });
    const courses = db.prepare(`
        SELECT id, name, deadline, study_days FROM live_projects
        WHERE COALESCE(status, 'active') = 'active' AND deadline IS NOT NULL AND deadline >= ? AND deadline >= ?
        ORDER BY deadline, id
    `).all(first, today);
    const effects = [];
    for (const c of courses) {
        const was = projectVerdict(c.id, { now: now.getTime(), library, offers: false, daysOff: before });
        const will = projectVerdict(c.id, { now: now.getTime(), library, offers: false, daysOff: after });
        if (!was || !(will.open > 0)) continue;
        const studyDays = readStudyDays(c.study_days);
        const left = countStudyDays(today, c.deadline, studyDays, after);
        const inside = after.some(r => r.first <= c.deadline && c.deadline <= r.last);
        effects.push({
            projectId: c.id, name: c.name, unit: will.unit, deadline: c.deadline,
            before: was.needed, after: will.needed, best: will.best,
            // Null: too little behind the learner to say.
            fits: left <= 0 || will.band === 'out_of_reach' ? false : will.band === 'learning' ? null : true,
            ...(inside && left > 0 ? { lastDay: getValidStudyDates(today, c.deadline, studyDays, after).at(-1) } : {}),
        });
    }
    // Beside other days off, the learner is back after all of them.
    const run = after.find(r => r.first <= first && last <= r.last);
    return { effects, waiting: waitingAfter(run.first, run.last, { now, ranges: after }) };
}
