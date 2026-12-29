// src/components/creation/NameWithLook.tsx: a Name field with the tile of the
// icon and colour the course will wear at its start (AppearancePicker), where
// the card will show them, beside the name. The New course form and both ways
// to bring a deck in draw it, each with its own `useCourseLook`.
import { useRef } from 'react';
import AppearancePicker from './AppearancePicker';
import { TextInput } from '../ui/Field';
import type { useCourseLook } from './useCourseLook';

export default function NameWithLook({ picker, onFocused, onChange, ...field }: {
    picker: Pick<ReturnType<typeof useCourseLook>, 'look' | 'glow' | 'choose' | 'setPicking'>;
    /** The name is being written, or it was left. */
    onFocused: (focused: boolean) => void;
    onChange: (name: string) => void;
    id: string;
    value: string;
    placeholder?: string;
    maxLength?: number;
    disabled?: boolean;
}) {
    const { look, glow, choose, setPicking } = picker;
    // The tile is being pressed: Safari gives a pressed button no focus, so the blur does not name it.
    const pressing = useRef(false);
    return (
        <div
            className="relative min-w-0"
            // The title is left when focus goes past the tile too: the tile is
            // pressed to choose by hand. Another window coming forward blurs the
            // field as well, but it is still the active one.
            onBlur={e => {
                const stays = pressing.current || e.currentTarget.contains(e.relatedTarget) || document.activeElement === e.target;
                pressing.current = false;
                if (!stays) onFocused(false);
            }}
        >
            <div onPointerDown={() => { pressing.current = true; }} onPointerCancel={() => { pressing.current = false; }} className="absolute start-1 top-1/2 z-10 -translate-y-1/2 touch:start-0">
                <AppearancePicker icon={look.icon} color={look.color} glow={glow} disabled={field.disabled} onIcon={icon => choose({ icon })} onColor={color => choose({ color })} onOpen={open => { pressing.current = false; onFocused(false); setPicking(open); }} />
            </div>
            <TextInput
                {...field}
                onChange={e => onChange(e.target.value)}
                onFocus={() => { pressing.current = false; onFocused(true); }}
                className="ps-11 touch:ps-12"
            />
        </div>
    );
}
