import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ExternalLink } from 'lucide-react';
import { api } from '../../api';
import { uiLocale } from '../../utils/locale';
import { Button, ButtonLink } from '../ui/Button';
import { SettingGroup, SettingRow } from '../ui/SettingRow';
import { useSettingHint } from '../ui/settingHint';
import type { SyncComputer, SyncComputers as Computers } from '../../types';

const EVERY_MS = 60_000;
/** Coming back to the window reads the list again, but a flick between two windows does not. */
const RETURN_GAP_MS = 5_000;

/**
 * The computers that sync with the same account (server/syncDriver.js
 * `computers`), under the Sync card while this one is connected.
 *
 * The list is for looking. This computer leaves by the switch above; another
 * one is removed on the account's own page, where the person is signed in,
 * because this computer's key may not end another's (server/routes/sync.js).
 * That way stays when the list does not load: a lost laptop does not wait.
 * Read while the section is open: each minute, and on return to the window,
 * so one removed on that page is gone when they come back.
 *
 * A server without the list shows nothing at all and is not asked again until
 * the section is opened again.
 */
export default function SyncComputers({ active, url, host, account, quiet }: {
    active: boolean;
    /** The server's address, its name, and whether it has accounts (a server of one's own has none). */
    url: string;
    host: string;
    account: boolean;
    /** The rows above already say the server fails: a list that did not load is not a second error. */
    quiet: boolean;
}) {
    const { t } = useTranslation();
    const [list, setList] = useState<(Computers & { readAt: number }) | null>(null);
    const [failed, setFailed] = useState(false);
    const [retrying, setRetrying] = useState(false);
    const [now, setNow] = useState(() => Date.now());
    const askedAt = useRef(0);
    const none = useRef(false);
    /** This server has given a list: no list after it (a restart, a page in between) is a read that failed. */
    const had = useRef(false);
    /** On the account's page: the way back from there always reads the list, however soon. */
    const away = useRef(false);

    const read = useCallback(async () => {
        askedAt.current = Date.now();
        let answer: Computers | null = null;
        // An app too old for the route (a page left open over an update) has no list either.
        try { answer = await api.getSyncComputers(); } catch (e: any) { if (e?.status === 404) none.current = !had.current; }
        setNow(Date.now());
        if (answer && !answer.failed && (answer.computers || !had.current)) {
            none.current = answer.computers === null;
            had.current = !none.current;
            setList({ ...answer, readAt: Date.now() });
        }
        setFailed(!none.current && (!answer || answer.failed));
    }, []);

    useEffect(() => {
        if (!active) return;
        none.current = false;
        void read();
        const again = (gap: number) => {
            if (none.current || document.visibilityState === 'hidden' || Date.now() - askedAt.current < gap) return;
            void read();
        };
        const timer = window.setInterval(() => again(0), EVERY_MS);
        const back = () => {
            if (document.visibilityState === 'hidden') return;
            again(away.current ? 0 : RETURN_GAP_MS);
            away.current = false;
        };
        window.addEventListener('focus', back);
        document.addEventListener('visibilitychange', back);
        return () => {
            window.clearInterval(timer);
            window.removeEventListener('focus', back);
            document.removeEventListener('visibilitychange', back);
        };
    }, [active, read]);

    const retry = async () => { setRetrying(true); await read(); setRetrying(false); };

    // This one first, then as the server has them: newest activity first, which moves between reads.
    const computers = list?.computers?.slice().sort((a, b) => Number(b.current) - Number(a.current)) ?? null;
    if (!computers && !failed) return null;

    const names = new Map<string, number>();
    for (const c of computers ?? []) names.set(c.name.toLowerCase(), (names.get(c.name.toLowerCase()) ?? 0) + 1);
    const alone = !!computers && !computers.some(c => !c.current);
    // Counted on the server's clock, plus the time this list has been on the screen.
    const age = (c: SyncComputer) => (list?.at && c.lastSeenAt
        ? Date.parse(list.at) - Date.parse(c.lastSeenAt) + Math.max(0, now - list.readAt) : null);

    return (
        <SettingGroup title={t("Computers that sync")}>
            {!computers && !quiet && (
                <SettingRow
                    label={<span role="status">{t("Could not load this list")}</span>}
                    control={<Button busy={retrying} onClick={() => void retry()}>{t("Try again")}</Button>}
                />
            )}
            {!!computers?.length && (
                <ul aria-label={t("Computers that sync")} className="divide-y divide-hairline">
                    {computers.map(c => {
                        const ms = age(c);
                        // No name, or one that two share (a school's machines, a reinstalled laptop): the day it was connected.
                        const dated = (!c.name || (names.get(c.name.toLowerCase()) ?? 0) > 1) && c.connectedAt;
                        const said = [
                            c.current ? t("This computer") : ms === null ? null : activeAgo(ms, t),
                            dated ? t("Connected {{date}}", { date: day(dated) }) : null,
                        ].filter(Boolean).join(' · ');
                        return (
                            <li key={c.id} data-computer="">
                                <SettingRow label={<span className="break-words">{c.name || t("Unnamed computer")}</span>} hint={said || undefined} />
                            </li>
                        );
                    })}
                </ul>
            )}
            {!alone && (
                <SettingRow
                    label={t("Remove a computer")}
                    hint={t("Opens Devices & security at {{host}} in your browser. The library on that computer stays there.", { host })}
                    control={<OpenDevices url={url} onOpen={() => { away.current = true; }} />}
                />
            )}
            {alone && (
                <SettingRow
                    label={t("Add another computer")}
                    hint={account
                        ? t("Install Terramentor on it, turn on sync in Settings and sign in with the same account.")
                        : t("Install Terramentor on it, turn on sync in Settings and enter {{host}} as the server.", { host })}
                />
            )}
        </SettingGroup>
    );
}

/** The card above has an "Open" too: this one is described by its row's hint, which says what it opens. */
function OpenDevices({ url, onOpen }: { url: string; onOpen: () => void }) {
    const { t } = useTranslation();
    return (
        <ButtonLink href={new URL('/settings#devices', url).href} target="_blank" rel="noopener noreferrer" aria-describedby={useSettingHint()}
            onClick={onOpen} trailing={<ExternalLink className="h-4 w-4" aria-hidden="true" />}>
            {t("Open")}
        </ButtonLink>
    );
}

/** "Active now", "Active 3 hours ago", "Active 8 months ago", as the account's own page says it. */
function activeAgo(ms: number, t: TFunction): string {
    const min = Math.max(0, Math.floor(ms / 60_000));
    // One in use asks for news each minute, and its use is noted at most once a minute: up to two apart.
    if (min < 3) return t("Active now");
    const days = Math.floor(min / 1440);
    const [n, unit]: [number, Intl.RelativeTimeFormatUnit] = min < 60 ? [min, 'minute']
        : min < 1440 ? [Math.floor(min / 60), 'hour']
            : days < 31 ? [days, 'day']
                : days < 365 ? [Math.max(1, Math.floor(days / 30.44)), 'month']
                    : [Math.floor(days / 365), 'year'];
    // "last month" of 59 days ago is wrong: past a month it is always a number.
    const numeric = unit === 'month' || unit === 'year' ? 'always' : 'auto';
    return t("Active {{when}}", { when: new Intl.RelativeTimeFormat(uiLocale(), { numeric }).format(-n, unit) });
}

const day = (iso: string) => new Date(iso).toLocaleDateString(uiLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
