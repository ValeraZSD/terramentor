// The New course form's Deadline row: no deadline (the default), a length from
// today, or a date. Whatever is picked is ONE date, the course's own deadline
// (`projects.deadline`): a length only fills it in, and the date stays on show
// beside it, so "in 2 months" is never a promise about an unseen day.
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { k } from '../../i18n';
import { Field, TextInput } from '../ui/Field';
import { Select } from '../ui/Select';
import { addDays, addMonths, isScheduleDate, MAX_SCHEDULE_DAYS } from '../../../server/studyWeek.js';

const LENGTHS: { key: string; label: string; from: (today: string) => string }[] = [
    { key: '2w', label: k("In 2 weeks"), from: today => addDays(today, 14) },
    { key: '1m', label: k("In 1 month"), from: today => addMonths(today, 1) },
    { key: '2m', label: k("In 2 months"), from: today => addMonths(today, 2) },
    { key: '3m', label: k("In 3 months"), from: today => addMonths(today, 3) },
    { key: '6m', label: k("In 6 months"), from: today => addMonths(today, 6) },
    { key: '1y', label: k("In 1 year"), from: today => addMonths(today, 12) },
];

/**
 * Why a course cannot have this date, as a key, or null. `said` is false while
 * a year is still being typed digit by digit (0002, 0020, 0202): the button
 * waits, but no sentence flickers through on every key. `byDate`: "On a date…"
 * was picked, so an empty date is one still to come, never quietly no deadline.
 */
export function deadlineProblem(deadline: string, today: string, byDate = false): { said: boolean; text: string } | null {
    if (!deadline) return byDate ? { said: true, text: k("Choose a date, or pick “No deadline”.") } : null;
    if (deadline < today) return { said: deadline.slice(0, 4) >= '1000', text: k("This date has passed. Choose a later one.") };
    if (!isScheduleDate(deadline) || deadline > addDays(today, MAX_SCHEDULE_DAYS)) return { said: true, text: k("A schedule can span at most 20 years.") };
    return null;
}

export default function CourseDeadlineField({ deadline, setDeadline, byDate, setByDate, today, fit = false, explain = false }: {
    deadline: string;
    setDeadline: (d: string) => void;
    /** "On a date…" was picked, or the date was edited by hand. Otherwise the
     *  select names the length the date came from. */
    byDate: boolean;
    setByDate: (b: boolean) => void;
    today: string;
    /** The select as wide as its longest option, for a form with room beside it. */
    fit?: boolean;
    /** Say under the field what is wrong with the date, where the form has no
     *  other line for it. */
    explain?: boolean;
}) {
    const { t } = useTranslation();
    const problem = deadlineProblem(deadline, today, byDate);
    const problemId = useId();
    const said = explain && !!problem?.said;
    const length = LENGTHS.find(l => l.from(today) === deadline)?.key;
    const value = byDate || (deadline && !length) ? 'date' : length ?? '';
    const pick = (v: string) => {
        setByDate(v === 'date');
        if (v !== 'date') setDeadline(LENGTHS.find(l => l.key === v)?.from(today) ?? '');
    };
    return (
        <Field label={<>{t("Deadline")} <span className="font-normal text-slate-500 dark:text-slate-400">{t("(optional)")}</span></>} hint={said ? <span id={problemId} role="alert">{t(problem.text)}</span> : undefined}>
            {id => (
                // The date shares the select's row, so picking one moves nothing
                // below; with large text on a phone it takes a row of its own,
                // where both still read whole.
                <div className={fit ? 'flex gap-3' : 'flex flex-wrap gap-3'}>
                    <div className={fit ? 'min-w-0' : 'min-w-0 grow basis-32'}>
                        <Select id={id} fit={fit} value={value} onChange={pick}>
                            <option value="">{t("No deadline")}</option>
                            {LENGTHS.map(l => <option key={l.key} value={l.key}>{t(l.label)}</option>)}
                            <option value="date">{t("On a date…")}</option>
                        </Select>
                    </div>
                    {value && (
                        <div className={fit ? 'w-44' : 'min-w-0 grow basis-32'}>
                            <TextInput
                                type="date"
                                aria-label={t("Choose a date")}
                                aria-describedby={said ? problemId : undefined}
                                value={deadline}
                                min={today}
                                aria-invalid={(!!deadline && !!problem) || undefined}
                                onChange={e => { setByDate(true); setDeadline(e.target.value); }}
                            />
                        </div>
                    )}
                </div>
            )}
        </Field>
    );
}
