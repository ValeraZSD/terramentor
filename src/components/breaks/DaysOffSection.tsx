import { useEffect, useId, useRef, useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import { api } from '../../api';
import { k } from '../../i18n';
import { scrollIntoViewWithin } from '../../utils/scrollWithin';
import { todayStr } from '../../utils/tree';
import { Button, IconButton } from '../ui/Button';
import { TextInput } from '../ui/Field';
import { cx } from '../ui/vocabulary';
import { AddRow } from '../ui/List';
import BreakSummary from './BreakSummary';
import { dayCount, dayRange, type DaysOff, type DaysOffDraft } from './breakData';
import { useBreaks } from './useBreaks';
import { useDaysOffPreview } from './useDaysOffPreview';

/**
 * The button pressed left with its row: the row that adds one takes the
 * keyboard's place, or the first date of a new row that is open, or it would
 * start again at the top of the page. `rows`: how many rows a press can take away.
 * `disabled`: a write is under way and the fields take no focus until it ends.
 */
function useRowFocus(rows: number, disabled = false) {
    const add = useRef<HTMLButtonElement>(null);
    const date = useRef<HTMLInputElement>(null);
    const before = useRef(rows);
    const left = useRef(false);
    useEffect(() => {
        if (rows < before.current) left.current = true;
        before.current = rows;
        if (disabled || !left.current) return;
        left.current = false;
        if (!document.activeElement || document.activeElement === document.body) (add.current ?? date.current)?.focus({ preventScroll: true });
    }, [rows, disabled]);
    return { add, date };
}

/**
 * The learner's days off in a course's plan: a holiday set before it starts.
 * They hold for every course, and the line under the heading tells it in one
 * course's plan. Nothing is written here: a new row, like every other edit in
 * the dialog, waits for its Save, and says under its dates what it will do.
 */
export default function DaysOffSection({ saved, removed, fresh, today, onRemove, onFresh, onRefused, disabled }: {
    /** The stored ones, without those taken out in this edit (`removed`, their ids). */
    saved: DaysOff[]; removed: number[]; fresh: DaysOffDraft | null; today: string; disabled?: boolean;
    onRemove: (id: number) => void; onFresh: (next: DaysOffDraft | null) => void;
    /** The new row's dates cannot be saved: it says why, or what they do is not on screen yet. */
    onRefused: (refused: boolean) => void;
}) {
    const { t } = useTranslation();
    const id = useId();
    const { add, date } = useRowFocus(saved.length + (fresh ? 1 : 0), disabled);
    return (
        <section aria-labelledby={id}>
            <h3 id={id} className="text-sm font-medium text-normal">{t("Days off")}</h3>
            <p className="mb-2 text-sm text-muted">{t("For all your courses. Nothing is planned, and reviews wait.")}</p>
            {(saved.length > 0 || !fresh) && (
                <div className="rounded-xl border border-line divide-y divide-hairline">
                    {saved.map(b => <SavedDaysOff key={b.id} off={b} disabled={disabled} onRemove={() => onRemove(b.id)} />)}
                    {!fresh && <AddRow label={t("Add days off")} buttonRef={add} onAdd={() => onFresh({ first: '', last: '' })} />}
                </div>
            )}
            {fresh && (
                <div className={saved.length ? 'mt-3' : ''}>
                    <NewDaysOff dateRef={date} draft={fresh} without={removed} today={today} disabled={disabled}
                        onChange={onFresh} onRemove={() => onFresh(null)} onRefused={onRefused} />
                </div>
            )}
        </section>
    );
}

/** The same in Settings, inside its list: no dialog saves there, so the new row has its own Save and a removed one is gone at once. */
export function DaysOffSettings({ active }: { active: boolean }) {
    const { t } = useTranslation();
    const { data, write } = useBreaks(active);
    const [draft, setDraft] = useState<DaysOffDraft | null>(null);
    const [busy, setBusy] = useState(false);
    const { add, date } = useRowFocus((data?.breaks.length ?? 0) + (draft ? 1 : 0), busy);
    const run = async (call: () => ReturnType<typeof api.getBreaks>) => {
        setBusy(true);
        const ok = await write(call());
        setBusy(false);
        return ok;
    };
    return (
        <>
            {data?.breaks.map(b => <SavedDaysOff key={b.id} off={b} disabled={busy} onRemove={() => { void run(() => api.removeDaysOff(b.id)); }} />)}
            {draft ? (
                <div className="px-4 pb-4 pt-2">
                    <NewDaysOff dateRef={date} draft={draft} today={todayStr()} disabled={busy} onChange={setDraft} onRemove={() => setDraft(null)}
                        onSave={async () => { if (await run(() => api.addDaysOff(draft.first, draft.last))) setDraft(null); }} />
                </div>
            ) : <AddRow label={t("Add days off")} buttonRef={add} onAdd={() => setDraft({ first: '', last: '' })} />}
        </>
    );
}

function SavedDaysOff({ off: { first, last }, onRemove, disabled }: { off: DaysOff; onRemove: () => void; disabled?: boolean }) {
    const { t } = useTranslation();
    return (
        <div className="flex items-center gap-3 px-4 py-2">
            <span className="min-w-0 flex-1 text-sm font-medium text-strong">{dayRange(first, last)}</span>
            <span className="shrink-0 text-sm text-muted">{t("{{count}} days", { count: dayCount(first, last) })}</span>
            <IconButton size="sm" disabled={disabled} onClick={onRemove} label={t("Remove days off: {{dates}}", { dates: dayRange(first, last) })} icon={<Trash2 className="w-4 h-4" />} className="-me-1.5" />
        </div>
    );
}

/** A year typed digit by digit passes through 0002 and 0020. */
const halfTyped = (date: string) => date.slice(0, 4) < '1000';

/** Are these two dates days off that can be added? The server has the last word (server/daysOff.js). */
export const isDaysOff = ({ first, last }: DaysOffDraft, today: string) => !!first && !!last && !halfTyped(first) && first <= last && last >= today;

/** What is missing or wrong in the dates themselves, said once their years are whole. */
function wrongDates({ first, last }: DaysOffDraft, today: string): { missing?: string; wrong?: string } {
    if (!first && !last) return {};
    if ((first && halfTyped(first)) || (last && halfTyped(last))) return {};
    if (!first || !last) return { missing: k("Choose a first and a last day.") };
    if (last < first) return { wrong: k("The last day is before the first day.") };
    return last < today ? { wrong: k("These days have already passed.") } : {};
}

const NONE: number[] = [];
function NewDaysOff({ dateRef, draft, without = NONE, today, onChange, onRemove, onRefused, onSave, disabled }: {
    dateRef: Ref<HTMLInputElement>; draft: DaysOffDraft; without?: number[]; today: string; disabled?: boolean;
    onChange: (d: DaysOffDraft) => void; onRemove: () => void; onRefused?: (refused: boolean) => void; onSave?: () => void;
}) {
    const { t } = useTranslation();
    const id = useId();
    const { first, last } = draft;
    const valid = isDaysOff(draft, today);
    // A stretch taken out beside this row can be the one these dates ran into.
    const { seen, refusal, ready } = useDaysOffPreview(draft, valid, without);
    const { missing, wrong } = wrongDates(draft, today);
    const refused = refusal ?? (wrong ? t(wrong) : null);
    const blocked = valid ? !ready : !!(first || last);
    useEffect(() => {
        onRefused?.(blocked);
        return () => onRefused?.(false);
    }, [blocked, onRefused]);
    // What these dates do comes in under them, below the edge of a small dialog.
    const row = useRef<HTMLDivElement>(null);
    // One day off is the commonest, so the last day is the first until it is
    // chosen; a date the learner set there is never changed, and an emptied
    // field follows again.
    const [ownLast, setOwnLast] = useState(!!last);
    const setFirst = (next: string) => onChange({ first: next, last: ownLast ? last : halfTyped(next) ? '' : next });
    // The button that opened this row is gone: the first date takes its focus.
    useEffect(() => { row.current?.querySelector('input')?.focus(); }, []);
    const answered = (valid && seen != null) || refusal != null;
    useEffect(() => { if (answered) scrollIntoViewWithin(row.current, { boundary: document.body }); }, [answered]);
    return (
        <div ref={row} className="space-y-3 scroll-mb-6">
            <div className="flex items-center gap-3">
                <span className="min-w-0 flex-1 text-sm font-medium text-strong">{valid ? t("{{count}} days off", { count: dayCount(first, last) }) : t("New days off")}</span>
                {/* Not saved yet: nothing to remove, only to leave. */}
                <Button size="sm" variant="quiet" disabled={disabled} onClick={onRemove} className="-me-2.5">{t("Cancel")}</Button>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:gap-3">
                <div className="min-w-0">
                    <label htmlFor={`${id}-first`} className="block text-xs text-muted mb-1">{t("First day")}</label>
                    <TextInput ref={dateRef} id={`${id}-first`} type="date" value={first} min={today} max={(ownLast && last) || undefined} disabled={disabled} onChange={e => setFirst(e.target.value)} />
                </div>
                <div className="min-w-0">
                    <label htmlFor={`${id}-last`} className="block text-xs text-muted mb-1">{t("Last day")}</label>
                    <TextInput id={`${id}-last`} type="date" value={last} min={first || today} disabled={disabled} onChange={e => { setOwnLast(!!e.target.value); onChange({ first, last: e.target.value }); }} />
                </div>
            </div>
            {/* Always here: a screen reader hears what comes into it. */}
            <div aria-live="polite" className="!mt-0">
                {refused ? <p className="pt-3 text-sm text-danger">{refused}</p>
                    : missing ? <p className="pt-3 text-sm text-muted">{t(missing)}</p>
                        : valid && seen && <div className={cx('pt-3 transition-opacity', !ready && 'opacity-50')}><BreakSummary preview={seen} today={today} /></div>}
            </div>
            {onSave && <div className="flex justify-end"><Button variant="primary" className="max-sm:w-full" disabled={!ready || disabled} onClick={onSave}>{t("Save")}</Button></div>}
        </div>
    );
}
