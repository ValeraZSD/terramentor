import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import { api } from '../../api';
import { scrollIntoViewWithin } from '../../utils/scrollWithin';
import { todayStr } from '../../utils/tree';
import { Button, IconButton } from '../ui/Button';
import { TextInput } from '../ui/Field';
import { AddRow } from '../ui/List';
import BreakSummary from './BreakSummary';
import { dayCount, dayRange, type DaysOff, type DaysOffDraft, type DaysOffPreview } from './breakData';
import { useBreaks } from './useBreaks';

/**
 * The learner's days off in a course's plan: a holiday set before it starts.
 * They hold for every course, and the line under the heading tells it in one
 * course's plan. Nothing is written here: a new row, like every other edit in
 * the dialog, waits for its Save, and says under its dates what it will do.
 */
export default function DaysOffSection({ value, today, onChange, onRefused, disabled }: {
    value: DaysOffDraft[]; today: string; onChange: (next: DaysOffDraft[]) => void; disabled?: boolean;
    /** The new row's dates cannot be saved, and it says why. */
    onRefused: (refused: boolean) => void;
}) {
    const { t } = useTranslation();
    const id = useId();
    const saved = value.filter((b): b is DaysOff => b.id != null);
    const fresh = value.find(b => b.id == null);
    return (
        <section aria-labelledby={id}>
            <h3 id={id} className="text-sm font-medium text-normal">{t("Days off")}</h3>
            <p className="mb-2 text-sm text-muted">{t("For all your courses. Nothing is planned, and reviews wait.")}</p>
            {(saved.length > 0 || !fresh) && (
                <div className="rounded-xl border border-line divide-y divide-hairline">
                    {saved.map(b => <SavedDaysOff key={b.id} off={b} disabled={disabled} onRemove={() => onChange(value.filter(x => x !== b))} />)}
                    {!fresh && <AddRow label={t("Add days off")} onAdd={() => onChange([...value, { first: '', last: '' }])} />}
                </div>
            )}
            {fresh && (
                <div className={saved.length ? 'mt-3' : ''}>
                    <NewDaysOff draft={fresh} today={today} disabled={disabled}
                        onChange={d => onChange([...saved, d])} onRemove={() => onChange(saved)} onRefused={onRefused} />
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
                    <NewDaysOff draft={draft} today={todayStr()} disabled={busy} onChange={setDraft} onRemove={() => setDraft(null)}
                        onSave={async () => { if (await run(() => api.addDaysOff(draft.first, draft.last))) setDraft(null); }} />
                </div>
            ) : <AddRow label={t("Add days off")} onAdd={() => setDraft({ first: '', last: '' })} />}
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

/** Are these two dates days off that can be added? The server has the last word (server/daysOff.js). */
export const isDaysOff = ({ first, last }: DaysOffDraft, today: string) => !!first && !!last && first <= last && last >= today;

function NewDaysOff({ draft, today, onChange, onRemove, onRefused, onSave, disabled }: {
    draft: DaysOffDraft; today: string; disabled?: boolean;
    onChange: (d: DaysOffDraft) => void; onRemove: () => void; onRefused?: (refused: boolean) => void; onSave?: () => void;
}) {
    const { t } = useTranslation();
    const id = useId();
    const { first, last } = draft;
    const [seen, setSeen] = useState<DaysOffPreview | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);
    const valid = isDaysOff(draft, today);
    useEffect(() => {
        setRefusal(null);
        if (!valid) { setSeen(null); return; }
        let live = true;
        api.previewDaysOff(first, last).then(
            e => { if (live) setSeen(e); },
            (err: Error) => { if (live) { setSeen(null); setRefusal(err.message); } },
        );
        return () => { live = false; };
    }, [first, last, valid]);
    useEffect(() => {
        onRefused?.(refusal != null);
        return () => onRefused?.(false);
    }, [refusal, onRefused]);
    // What these dates do comes in under them, below the edge of a small dialog.
    const row = useRef<HTMLDivElement>(null);
    // The button that opened this row is gone: the first date takes its focus.
    useEffect(() => { row.current?.querySelector('input')?.focus(); }, []);
    const answered = seen != null || refusal != null;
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
                    <TextInput id={`${id}-first`} type="date" value={first} min={today} max={last || undefined} disabled={disabled} onChange={e => onChange({ first: e.target.value, last })} />
                </div>
                <div className="min-w-0">
                    <label htmlFor={`${id}-last`} className="block text-xs text-muted mb-1">{t("Last day")}</label>
                    <TextInput id={`${id}-last`} type="date" value={last} min={first || today} disabled={disabled} onChange={e => onChange({ first, last: e.target.value })} />
                </div>
            </div>
            {refusal && <p role="alert" className="text-sm text-danger">{refusal}</p>}
            {seen && <BreakSummary preview={seen} today={today} />}
            {onSave && <div className="flex justify-end"><Button variant="primary" className="max-sm:w-full" disabled={!valid || !!refusal || disabled} onClick={onSave}>{t("Save")}</Button></div>}
        </div>
    );
}
