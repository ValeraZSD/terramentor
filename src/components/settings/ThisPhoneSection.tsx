import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { phoneApp, type PhoneInfo, type Reminder } from '../../phoneApp';
import { useStore } from '../../store';
import { settingTargetId } from '../../utils/settingTarget';
import { Button } from '../ui/Button';
import { TextInput } from '../ui/Field';
import { ListRow } from '../ui/List';
import { SettingGroup, SettingRow } from '../ui/SettingRow';
import Switch from '../ui/Switch';

/** Settings → Library & about → This phone: only in the phone app, which keeps these itself. */
export default function ThisPhoneSection({ active }: { active: boolean }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [reminder, setReminder] = useState<Reminder | null>(null);
    const [app, setApp] = useState<PhoneInfo | null>(null);
    /** An answer to an older question never replaces a newer one. */
    const turn = useRef(0);

    const read = useCallback(async () => {
        const mine = ++turn.current;
        const now = await phoneApp()?.reminder().catch(() => null);
        if (now && mine === turn.current) setReminder(now);
    }, []);

    // Read again on every return to the app: the phone's own settings may have changed meanwhile.
    useEffect(() => {
        if (!phoneApp()) return;
        void read();
        void phoneApp()?.info().then(setApp, () => { });
        const seen = () => { if (document.visibilityState === 'visible') void read(); };
        document.addEventListener('visibilitychange', seen);
        return () => document.removeEventListener('visibilitychange', seen);
    }, [read]);

    const change = async (next: { on: boolean; time: string }) => {
        const phone = phoneApp();
        if (!phone || !reminder) return;
        const mine = ++turn.current;
        setReminder({ ...reminder, ...next });
        try {
            const now = await phone.setReminder(next);
            if (mine === turn.current) setReminder(now);
        } catch {
            if (mine !== turn.current) return;
            setReminder(reminder);
            addToast('error', t("Couldn't save that setting. It has been put back."));
        }
    };
    // Wanted, so it is on by itself once the phone lets it through.
    const allow = async () => {
        if (!reminder) return;
        await change({ on: true, time: reminder.time });
        await phoneApp()?.openNotificationSettings().catch(() => { });
    };

    if (!reminder && !app) return null;
    const blocked = reminder?.permission === 'denied';
    return (
        <SettingGroup title={t("This phone")} className={active ? '' : 'hidden'}>
            {reminder && (
                <SettingRow
                    id={settingTargetId('daily-reminder')}
                    label={t("Daily reminder")}
                    hint={blocked ? t("Notifications from this app are turned off on this phone.") : t("On days with topics planned or cards to review.")}
                    control={blocked
                        ? <Button onClick={() => void allow()}>{t("Open phone settings")}</Button>
                        : <Switch checked={reminder.on} label={t("Daily reminder")} onChange={on => void change({ on, time: reminder.time })} />}
                />
            )}
            {reminder?.on && !blocked && (
                <SettingRow
                    id={settingTargetId('reminder-time')}
                    label={t("Reminder time")}
                    htmlFor="reminder-time"
                    control={
                        <TextInput
                            id="reminder-time"
                            type="time"
                            value={reminder.time}
                            // A cleared field is no time: the last one stays.
                            onChange={e => { if (e.target.value) void change({ on: true, time: e.target.value }); }}
                        />
                    }
                />
            )}
            {app && (
                <ListRow
                    label={t("App version")}
                    // The site has a client this app cannot open: only the app itself can be updated.
                    hint={app.appTooOld ? t("Update available") : undefined}
                    value={<span dir="ltr" className="tabular-nums">{app.appVersion}</span>}
                />
            )}
        </SettingGroup>
    );
}
