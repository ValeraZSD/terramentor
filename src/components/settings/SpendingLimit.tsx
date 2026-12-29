import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { Select } from '../ui/Select';
import { SettingRow } from '../ui/SettingRow';
import { useUsd } from '../live/PastSessions';
import { valueSaver } from '../../utils/switchSaver';
import type { SettingsSnapshot } from './settingsSnapshot';

/** The limits the server takes (server/settingsSchema.js, both `labs_*_limit` settings), and their default. */
const LIMITS = ['0.25', '0.5', '1', '2', '5'];
const DEFAULT_LIMIT = '1';

/** One of the two spending limits, as stored and as last picked. `saved` runs after each write, taken or not. */
export function useSpendingLimit(key: 'labs_screen_teacher_limit' | 'labs_talk_limit', snapshot: SettingsSnapshot | null, saved?: () => void) {
    const [limit, setLimit] = useState(DEFAULT_LIMIT);
    const [failed, setFailed] = useState(false);
    const save = useRef(valueSaver<string>()).current;
    /** Writes go one after another, so the last press is what the server keeps. */
    const writes = useRef<Promise<unknown>>(Promise.resolve());
    /** An earlier press that fails after a later one was made does not report the later one as unsaved. */
    const pressed = useRef(0);
    useEffect(() => {
        if (snapshot?.ok) setLimit(LIMITS.includes(snapshot.values[key]) ? snapshot.values[key] : DEFAULT_LIMIT);
    }, [snapshot, key]);
    const write = async (next: string) => {
        const mine = ++pressed.current;
        setFailed(false);
        try { await save(next, limit, setLimit, () => (writes.current = writes.current.catch(() => { }).then(() => api.setSetting(key, next)))); }
        catch { if (pressed.current === mine) setFailed(true); }
        saved?.();
    };
    return { limit, failed, write, ready: !!snapshot?.ok };
}

/** The Labs row that sets one. `note`: what the learner should know while one is running. */
export default function SpendingLimitRow({ id, label, note, limit }: {
    /** `settingTargetId(...)`, which the search box jumps to. */
    id: string;
    label: string;
    note?: string;
    limit: ReturnType<typeof useSpendingLimit>;
}) {
    const { t } = useTranslation();
    const usd = useUsd();
    return (
        <SettingRow
            id={id}
            label={label}
            hint={<><span className="block">{t("It pauses and asks; only you can go on past it.")}</span><span className="block">{t("The last answer can go a little over it.")}</span>{note && <span className="block">{note}</span>}</>}
            control={(
                <Select fit value={limit.limit} disabled={!limit.ready} onChange={v => void limit.write(v)} aria-label={label} className="tabular-nums">
                    {LIMITS.map(v => <option key={v} value={v}>{usd(Number(v))}</option>)}
                </Select>
            )}
            more={limit.failed ? <p role="alert" className="text-help text-danger">{t("That was not saved. Try again.")}</p> : null}
        />
    );
}
