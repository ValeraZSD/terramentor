import { useEffect, useState } from 'react';
import { api } from '../../api';
import { useStore } from '../../store';

/**
 * The settings table, read when Settings opens and handed to every section that
 * starts from it. Each section applies its own keys; none of them reads the
 * table again. Read once more when something other than this page wrote a
 * setting (`settingsRev`: the assistant, docked beside it), so a section takes a
 * later table as it took the first, and a key that is gone from it as its
 * default. `ok: false` is a failed first read — the AI section still marks
 * itself loaded on it, as the one-component page did.
 */
export type SettingsSnapshot = { ok: true; values: Record<string, string> } | { ok: false };

export function useSettingsSnapshot(): SettingsSnapshot | null {
    const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null);
    const rev = useStore(s => s.settingsRev);
    useEffect(() => {
        api.getSettings()
            .then(values => setSnapshot({ ok: true, values }))
            .catch(e => {
                console.error('Failed to load AI settings:', e);
                setSnapshot(prev => (prev?.ok ? prev : { ok: false }));
            });
    }, [rev]);
    return snapshot;
}
