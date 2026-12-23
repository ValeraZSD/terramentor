import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import { Button, IconButton } from '../ui/Button';
import { TextInput } from '../ui/Field';
import { AddRow } from '../ui/List';
import BreakSummary from './BreakSummary';
import { dayCount, dayRange, type DaysOffDraft, type DaysOffPreview } from './breakData';

/**
 * The learner's days off in a course's plan: a holiday set before it starts.
 * They hold for every course, so the section says so where it sits in one
 * course's plan. Nothing is written here: a new row, like every other edit in
 * the dialog, waits for its Save, and says under its dates what it will do.
 */
export default function DaysOffSection(props: RowsProps) {
    const { t } = useTranslation();
    const id = useId();
    return (
        <section aria-labelledby={id}>
            <h3 id={id} className="text-sm font-medium text-normal">{t("Days off")}</h3>
            <p className="mb-2 text-sm text-muted">{t("For all your courses. Nothing is planned, and reviews wait.")}</p>
            <div className="rounded-xl border border-line divide-y divide-hairline"><DaysOffRows {...props} /></div>
        </section>
    );
}

interface RowsProps {
    value: DaysOffDraft[];
    today: string;
    preview: (first: string, last: string) => Promise<DaysOffPreview>;
    onChange: (next: DaysOffDraft[]) => void;
    /** Where no dialog saves (Settings): the new row carries its own Save. */
    onSave?: () => void;
    disabled?: boolean;
}

/** The rows alone, for a list that already has its frame and heading (Settings). */
export function DaysOffRows({ value, today, preview, onChange, onSave, disabled }: RowsProps) {
    const { t } = useTranslation();
    return (
        <>
            {value.map((b, i) => {
                const remove = () => onChange(value.filter((_, j) => j !== i));
                return b.id == null
                    ? <NewDaysOff key={`new-${i}`} draft={b} today={today} preview={preview} disabled={disabled} onSave={onSave} onChange={d => onChange(value.map((x, j) => j === i ? d : x))} onRemove={remove} />
                    : (
                        <div key={b.id} className="flex items-center gap-3 px-4 py-2">
                            <span className="min-w-0 flex-1 text-sm font-medium text-strong">{dayRange(b.first, b.last)}</span>
                            <span className="shrink-0 text-sm text-muted">{t("{{count}} days", { count: dayCount(b.first, b.last) })}</span>
                            <IconButton size="sm" disabled={disabled} onClick={remove} label={t("Remove days off: {{dates}}", { dates: dayRange(b.first, b.last) })} icon={<Trash2 className="w-4 h-4" />} className="-me-1.5" />
                        </div>
                    );
            })}
            {!value.some(b => b.id == null) && <AddRow label={t("Add days off")} onAdd={() => onChange([...value, { first: '', last: '' }])} />}
        </>
    );
}

function NewDaysOff({ draft: { first, last }, today, preview, onChange, onRemove, onSave, disabled }: {
    draft: DaysOffDraft; today: string; disabled?: boolean;
    preview: (first: string, last: string) => Promise<DaysOffPreview>;
    onChange: (d: DaysOffDraft) => void; onRemove: () => void; onSave?: () => void;
}) {
    const { t } = useTranslation();
    const id = useId();
    const [seen, setSeen] = useState<DaysOffPreview | null>(null);
    const valid = !!first && !!last && first <= last && last >= today;
    useEffect(() => {
        if (!valid) { setSeen(null); return; }
        let live = true;
        preview(first, last).then(e => { if (live) setSeen(e); }, () => { if (live) setSeen(null); });
        return () => { live = false; };
    }, [first, last, valid, preview]);
    return (
        <div className="space-y-3 px-3 pb-4 pt-2">
            <div className="flex items-center gap-3">
                <span className="min-w-0 flex-1 text-sm font-medium text-strong">{valid ? t("{{count}} days off", { count: dayCount(first, last) }) : t("New days off")}</span>
                <IconButton size="sm" disabled={disabled} onClick={onRemove} label={t("Remove these days off")} icon={<Trash2 className="w-4 h-4" />} className="-me-1.5" />
            </div>
            <div className="grid grid-cols-2 gap-2 sm:gap-3">
                <div className="min-w-0">
                    <label htmlFor={`${id}-first`} className="block text-xs text-muted mb-1">{t("First day")}</label>
                    <TextInput id={`${id}-first`} type="date" autoFocus value={first} min={today} max={last || undefined} disabled={disabled} onChange={e => onChange({ first: e.target.value, last })} />
                </div>
                <div className="min-w-0">
                    <label htmlFor={`${id}-last`} className="block text-xs text-muted mb-1">{t("Last day")}</label>
                    <TextInput id={`${id}-last`} type="date" value={last} min={first || today} disabled={disabled} onChange={e => onChange({ first, last: e.target.value })} />
                </div>
            </div>
            {seen && <BreakSummary preview={seen} today={today} />}
            {onSave && <div className="flex justify-end"><Button variant="primary" disabled={!valid || disabled} onClick={onSave}>{t("Save")}</Button></div>}
        </div>
    );
}
