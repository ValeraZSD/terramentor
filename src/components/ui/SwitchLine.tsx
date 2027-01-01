import { useId } from 'react';
import Switch from './Switch';

interface Props {
    checked: boolean;
    onChange: (next: boolean) => void;
    label: string;
    /** What it does, under its name. */
    hint?: string;
    disabled?: boolean;
}

/** A switch right beside its name, for a card of a few choices. In a list of
 *  settings the switch stands at the row's end instead (`SettingRow`); here,
 *  with no list to hold the row together, the width between the two would be
 *  empty. Pressing the name presses the switch. */
export default function SwitchLine({ checked, onChange, label, hint, disabled }: Props) {
    const id = useId();
    return (
        <div className="flex items-start gap-3">
            <Switch id={id} checked={checked} onChange={onChange} label={label} disabled={disabled} describedBy={hint ? `${id}-hint` : undefined} />
            <div className="min-w-0">
                <label htmlFor={id} className="block w-fit text-body font-medium text-strong cursor-pointer">{label}</label>
                {hint && <p id={`${id}-hint`} className="mt-1 text-sm text-muted text-pretty">{hint}</p>}
            </div>
        </div>
    );
}
