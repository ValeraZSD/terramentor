import { useEffect, useState } from 'react';
import { Laptop, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { isCancelledRefusal } from '../cancelledRefusal';
import { cancelAddress, go, readConnectAsk } from '../utils/syncConnectPage';
import { Button } from './ui/Button';

/**
 * `/connect` on a server of the person's own: a computer that is turning sync
 * on opened this page in its browser (server/syncDriver.js `beginConnect`).
 * Signed in here, the owner presses "Connect this computer"; the server makes a
 * one-time code for that computer, and the browser takes it back to the
 * computer, which claims it and starts syncing. Cancel goes back too, so the
 * computer stops waiting at once instead of after its half hour.
 *
 * The site at learn.terramentor.com has a connect page of its own; this one is
 * for a library that is its own server.
 */
type Info = { available: boolean; owner?: boolean; name: string };

export default function SyncConnectPage() {
    const { t } = useTranslation();
    const [ask] = useState(() => readConnectAsk(window.location.search));
    const [info, setInfo] = useState<Info | 'failed' | null>(null);
    const [pending, setPending] = useState<null | 'connect' | 'cancel'>(null);
    const [problem, setProblem] = useState<string | null>(null);
    // Refused at the press although the page was told otherwise (a session
    // that ended meanwhile): the same as being told so up front.
    const [notOwner, setNotOwner] = useState(false);

    useEffect(() => {
        if (!ask) return;
        let live = true;
        api.getSyncConnectInfo().then(r => { if (live) setInfo(r); }).catch(() => { if (live) setInfo('failed'); });
        return () => { live = false; };
    }, [ask]);

    // Back from the computer's page: the browser shows this one as it was left, a button still turning.
    useEffect(() => {
        const shown = (e: PageTransitionEvent) => { if (e.persisted) setPending(null); };
        window.addEventListener('pageshow', shown);
        return () => window.removeEventListener('pageshow', shown);
    }, []);

    const cancel = () => {
        if (!ask) return;
        setPending('cancel');
        go.to(cancelAddress(ask));
    };

    const connect = async () => {
        if (!ask) return;
        setPending('connect');
        setProblem(null);
        try {
            const { redirect } = await api.syncConnectOffer(ask);
            go.to(redirect);
        } catch (e: any) {
            const refused = e?.data?.refused;
            if (refused === 'owner_only') setNotOwner(true);
            else if (refused === 'is_desktop') setInfo({ available: false, name: info && info !== 'failed' ? info.name : '' });
            else if (!isCancelledRefusal(e?.message)) setProblem(t("That did not go through. Try again."));
            setPending(null);
        }
    };

    const computer = ask?.name || t("This computer");
    const blocked = notOwner || (!!info && info !== 'failed' && info.owner === false);
    // The settings section's name on one line: "Settings, Devices / & security"
    // broke it in two at a phone's width.
    const [before, after] = t("You can remove it later in Settings, under {{place}}.", { place: '\u0000' }).split('\u0000');

    let body: React.ReactNode;
    if (!ask) {
        // The app is still waiting, its switch on: its "Open the page" has the
        // whole link. "From there" left a reader asking where: the section is named.
        const [back, rest] = t("Go back to Terramentor on your computer and open this page again from Settings, under {{place}}.", { place: '\u0000' }).split('\u0000');
        body = (
            <>
                <h1 className="text-lg font-semibold text-slate-900 dark:text-white">{t("This link is not complete")}</h1>
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                    {back}<span className="whitespace-nowrap">{t("Account & sync")}</span>{rest}
                </p>
            </>
        );
    } else if (info === null) {
        body = (
            <p role="status" className="flex items-center justify-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                <Loader2 className="h-4 w-4 animate-spin motion-off:animate-none" aria-hidden="true" /> {t("Loading…")}
            </p>
        );
    } else if (info === 'failed' || !info.available) {
        body = (
            <>
                <h1 className="text-lg font-semibold text-slate-900 dark:text-white">
                    {info === 'failed' ? t("Could not load this page") : t("Computers cannot connect here")}
                </h1>
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                    {info === 'failed'
                        ? t("Reload it to try again. Cancel stops connecting, and Terramentor on your computer stays as it was.")
                        : t("This library is itself synced with another Terramentor server, so computers cannot connect to it. Connect your computer to that server instead.")}
                </p>
                {/* "Reload it" with no button to do it: a reader in a small window
                    could not find the browser's own. Only where a reload can help. */}
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                    <Button variant={info === 'failed' ? 'quiet' : 'neutral'} busy={pending === 'cancel'} onClick={cancel}>{t("Cancel")}</Button>
                    {info === 'failed' && <Button variant="primary" disabled={pending !== null} onClick={() => go.reload()}>{t("Reload")}</Button>}
                </div>
            </>
        );
    } else {
        body = (
            <>
                <h1 className="text-lg font-semibold text-slate-900 dark:text-white">{t("Connect this computer")}</h1>
                {/* Named by the address in the browser's bar: "this library" left a
                    reader asking which, and two full libraries bring a choice. */}
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 break-words">
                    {t("{{computer}} will sync with the library at {{host}}: a change made on one shows on the other. If both already hold courses, {{computer}} asks which one to keep.", { computer, host: window.location.host })}
                </p>
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                    {before}<span className="whitespace-nowrap">{t("Devices & security")}</span>{after}
                </p>
                {blocked && (
                    <p role="status" className="mt-3 text-sm font-medium text-amber-800 dark:text-amber-200">
                        {t("Connecting a computer needs this library's password, and this browser is not signed in with it.")}
                    </p>
                )}
                {problem && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{problem}</p>}
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                    <Button variant="quiet" disabled={pending !== null} onClick={cancel}>{t("Cancel")}</Button>
                    <Button variant="primary" busy={pending === 'connect'} disabled={pending === 'cancel' || blocked} onClick={() => void connect()}>{t("Connect this computer")}</Button>
                </div>
            </>
        );
    }

    return (
        <main className="min-h-screen flex items-center justify-center bg-slate-100 dark:bg-slate-900 safe-px-4 safe-py-0">
            <div className="w-full max-w-sm bg-white dark:bg-slate-800 rounded-2xl shadow-xl p-8 text-center">
                <Laptop className="mx-auto mb-3 h-7 w-7 text-accent-fg" aria-hidden="true" />
                {body}
            </div>
        </main>
    );
}
