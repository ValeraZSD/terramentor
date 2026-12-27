import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, ExternalLink, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { useStore } from '../../store';
import { refreshSyncState, takeSyncState, useSyncState } from '../../hooks/useSyncState';
import { k } from '../../i18n';
import { Button, ButtonLink } from '../ui/Button';
import { Explain } from '../ui/Disclosure';
import { Field, TextInput } from '../ui/Field';
import { ConnectProblem } from '../settings/SyncSettings';
import { hostOf, OUR_HOST } from '../../utils/syncHost';
import { ArrivalAction, ArrivalProgress, ArrivalTitle, arrivalOf } from '../feed/ArrivingCourses';
import type { SyncBeginRefusal, SyncState } from '../../types';

// Why the browser came back without a connection, said beside this step's own button.
const AGAIN_TEXT: Record<string, string> = {
    expired: k("Connecting took too long, so it stopped. Nothing was changed. Open the sign-in page again to start over."),
    'offline': k("This computer lost its connection before it could finish. Open the sign-in page again."),
    'refused': k("The server did not accept this computer. Open the sign-in page again."),
};
/** Course lists that did not load before the reader may go on without one. */
const LIST_TRIES = 3;
/** Courses named once they are here; more than one above this are counted. */
const NAMED = 4;
/** The account cannot be reached for now, so starting without it is on the reader's mind. */
const NOT_NOW = new Set<string>(['offline', 'busy', 'unreachable']);

/**
 * The welcome's way in for someone who has a library online already: started in
 * a browser, on a phone, on another computer or on a server of their own.
 *
 * It belongs here, before the first course, because a new library is the one
 * moment when nothing can clash: the account's library is copied down and
 * nobody is asked which of two to keep. The same sign-in is in Settings →
 * Account & sync, whose parts this uses (server/syncDriver.js does the work).
 *
 * Nothing opens before the button here is pressed: a browser that came up by
 * itself alarmed readers. Back at any point before the account is connected
 * leaves the computer as it was.
 */
export default function SignInStep({ title, onBack, onDone, onChoose }: {
    title: React.Ref<HTMLHeadingElement>;
    onBack: () => void;
    /** Out of this step. `brought`: the account has courses, here or still on their way. */
    onDone: (brought: boolean) => void;
    /** Both sides turned out to hold courses: Settings asks which to keep. */
    onChoose: () => void;
}) {
    const { t } = useTranslation();
    const now = useSyncState(true);
    // Asked again (a retry, by itself or pressed), an account that has not
    // answered yet passes through "checking": what the reader has in front of
    // them, and its button, stay until there is something else to say.
    const [held, setHeld] = useState<SyncState | null>(null);
    const asking = !!now?.connection && !!now.awaiting && now.phase !== 'waiting' && !arrivalOf(now, true);
    const state = asking && held ? held : now;
    useEffect(() => { if (!asking) setHeld(now?.awaiting && arrivalOf(now, true) ? now : null); }, [now, asking]);
    const projects = useStore(s => s.projects);
    const courses = projects.length;
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<{ why: SyncBeginRefusal | 'failed'; host: string } | null>(null);
    const [address, setAddress] = useState('');

    const phase = state?.phase ?? 'off';
    const defaultHost = hostOf(state?.defaultMaster ?? '') ?? OUR_HOST;
    const host = state?.connection?.host ?? state?.handover?.host ?? hostOf(address) ?? defaultHost;
    const connected = !!state?.connection && !['off', 'waiting', 'checking', 'choose'].includes(phase);
    const arrival = connected ? arrivalOf(state, true) : null;
    // A copy up is of the courses here already: nothing to wait for.
    const settled = connected && !arrival && phase !== 'syncing' && !state?.awaiting && state?.firstCopy?.way !== 'down';

    // What the account holds is said only from a course list read after the
    // copy: "no courses yet" over courses a moment away is the one thing a
    // reader here must never see. Said once, later rounds do not take it back.
    const loadProjects = useStore(s => s.loadProjects);
    const holdWelcome = useStore(s => s.holdWelcome);
    const [read, setRead] = useState(false);
    const [unread, setUnread] = useState(0);
    // From the start: a small library's settings can come with the first answer that says connected.
    useEffect(() => { holdWelcome(); }, [holdWelcome]);
    useEffect(() => { if (!connected) { setRead(false); setUnread(0); } }, [connected]);
    useEffect(() => {
        if (!settled || read) return;
        let live = true;
        let timer: ReturnType<typeof setTimeout>;
        const load = async () => {
            await loadProjects({ silent: true });
            if (!live) return;
            if (useStore.getState().projectsLoadError) {
                setUnread(n => n + 1);
                timer = setTimeout(() => void load(), 2000);
            } else setRead(true);
        };
        void load();
        return () => { live = false; clearTimeout(timer); };
    }, [settled, read, loadProjects]);

    const checking = phase === 'checking' || (connected && !arrival && !read);
    const heading = phase === 'choose' ? 'choose' : arrival ?? (checking ? 'checking' : connected ? 'here' : 'ask');
    // The button pressed is gone while the browser is waited for, so that moves the focus too.
    const place = heading === 'ask' && phase === 'waiting' ? 'waiting' : heading;
    const shown = useRef(place);
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (shown.current === place) return;
        shown.current = place;
        box.current?.querySelector('h1')?.focus({ preventScroll: true });
    }, [place]);

    const signIn = async () => {
        setBusy(true);
        setRefusal(null);
        try {
            const r = await api.syncConnect(address.trim() || undefined);
            if ('refused' in r) setRefusal({ why: r.refused, host });
        } catch { setRefusal({ why: 'failed', host }); }
        await refreshSyncState(true);
        setBusy(false);
    };
    const back = async () => {
        if (phase === 'waiting') {
            setBusy(true);
            try {
                const after = await api.syncCancel();
                takeSyncState(after);
                // The browser was faster: signed in, and this step says so.
                if (after.connection) { setBusy(false); return; }
            } catch { /* it ends by itself, and the first card comes back here if it does not */ }
        }
        onBack();
    };

    // No course came: signed out again, this step starts over. The settings of
    // that account stay here until the next one's replace them, but not its
    // "welcome done": started again now, the app would skip the sign-in.
    const otherAccount = async () => {
        setBusy(true);
        setRefusal(null);
        try {
            takeSyncState(await api.syncDisconnect());
            await api.setSetting('welcome_done', 'false').catch(() => { /* it is asked for in Settings too */ });
        } catch { setRefusal({ why: 'failed', host }); }
        setBusy(false);
    };

    const h1 = 'outline-none text-2xl font-semibold text-strong';
    return (
        <div ref={box} className="space-y-5">
            {(heading === 'ask' || heading === 'checking') && <>
                <div>
                    <h1 ref={title} tabIndex={-1} className={h1}>{t("Sign in to your account")}</h1>
                    {!checking && <p className="mt-2 text-base text-secondary">
                        {phase === 'waiting'
                            ? t("Sign in at {{host}} and press Connect there. If you cannot find the page, press Open the page.", { host })
                            : t("Your browser opens at {{host}}. Sign in there and press Connect. Your courses, cards and progress are copied to this computer and stay online too.", { host })}
                    </p>}
                </div>
                <ConnectProblem refusal={refusal} error={state?.connectError ?? null} host={refusal?.host ?? host} again={AGAIN_TEXT} />
                {NOT_NOW.has(refusal?.why ?? state?.connectError ?? '') && (
                    <p className="text-base text-secondary">{t("Your courses online are safe. Sign in before you make courses here if you can: the two cannot be joined later.")}</p>
                )}
                {phase === 'waiting' ? (
                    <p role="status" className="flex items-center gap-2 text-base text-normal">
                        <Loader2 className="h-4 w-4 animate-spin motion-off:animate-none" aria-hidden="true" />{t("Finish in your browser")}
                    </p>
                ) : checking ? (
                    <p role="status" className="flex items-center gap-2 text-base text-normal">
                        <Loader2 className="h-4 w-4 animate-spin motion-off:animate-none" aria-hidden="true" />{t("Checking your account…")}
                    </p>
                ) : (
                    // -ms-1: the chevron's stroke, not its empty box, under the text above.
                    <Explain summary={t("Use a server of your own")} className="-ms-1 open:ms-0 [&>summary]:gap-2 [&>div]:ps-6" defaultOpen={address.trim() !== ''}>
                        <Field label={t("Server address")} help={t("The address of a Terramentor server you run yourself. Leave it empty for {{host}}.", { host: defaultHost })}>
                            {id => <TextInput id={id} type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://learn.example.org" value={address} onChange={e => setAddress(e.target.value)} />}
                        </Field>
                    </Explain>
                )}
            </>}

            {arrival && state && <>
                <div>
                    <h1 ref={title} tabIndex={-1} className={h1}><ArrivalTitle arrival={arrival} /></h1>
                    {state.connection?.label && <p className="mt-2 text-base text-secondary">{t("Signed in as {{account}}", { account: state.connection.label })}</p>}
                </div>
                <ArrivalProgress state={state} arrival={arrival} />
            </>}

            {heading === 'choose' && (
                <div>
                    <h1 ref={title} tabIndex={-1} className={h1}>{t("This computer and your account both have a library")}</h1>
                    <p className="mt-2 text-base text-secondary">{t("In Settings you see what each holds and choose the one to keep. The other is replaced, and a backup of it is saved first. Until you choose, nothing changes, and the courses from your account do not come here.")}</p>
                </div>
            )}

            {heading === 'here' && (
                <div>
                    <ConnectProblem refusal={refusal} error={null} host={refusal?.host ?? host} />
                    <h1 ref={title} tabIndex={-1} className={h1}>{courses ? t("Your courses are here") : t("This account has no courses yet")}</h1>
                    {state?.connection?.label && <p className="mt-2 text-base text-secondary">{t("Signed in as {{account}}", { account: state.connection.label })}</p>}
                    <p className="mt-2 text-base text-secondary">
                        {courses
                            ? t("Your cards and progress came with them. What you do here also shows online, and the other way round.")
                            : t("Expected your courses? They are in the account you made them with, maybe under another email address. If you are new, continue: the courses you make here are online too.")}
                    </p>
                    {courses > 0 && (
                        <ul className="mt-4 space-y-1.5">
                            {projects.slice(0, courses > NAMED + 1 ? NAMED : courses).map(p => (
                                <li key={p.id} className="flex items-start gap-2 text-base font-medium text-strong">
                                    <BookOpen className="mt-1 h-4 w-4 shrink-0 text-accent-fg" aria-hidden="true" /><span className="min-w-0 flex-1 break-words" dir="auto">{p.name}</span>
                                    {/* The proof that what was made in it came too. */}
                                    {!!p.card_count && <span className="shrink-0 font-normal tabular-nums text-secondary">{t("{{count}} cards", { count: p.card_count })}</span>}
                                </li>
                            ))}
                            {courses > NAMED + 1 && <li className="ps-6 text-base text-secondary">{t("and {{count}} more courses", { count: courses - NAMED })}</li>}
                        </ul>
                    )}
                </div>
            )}

            <div className="pt-2 flex flex-wrap items-center justify-between gap-2">
                {heading === 'ask' || heading === 'checking' ? <Button variant="quiet" edge onClick={() => void back()} disabled={busy || checking} icon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}>{t("Back")}</Button>
                    : heading === 'here' && !courses ? <Button variant="neutral" onClick={() => onDone(false)} disabled={busy}>{t("Continue")}</Button>
                    // Leaving the question open changes nothing: it waits in Settings.
                    : heading === 'choose' || heading === 'stopped' ? <Button variant="quiet" edge onClick={() => onDone(true)}>{t("Not now")}</Button> : <span />}
                {heading === 'checking' ? unread >= LIST_TRIES && <Button variant="neutral" onClick={() => onDone(true)}>{t("Continue")}</Button> : heading === 'choose' ? <Button variant="primary" onClick={onChoose}>{t("Open Settings")}</Button> : heading === 'stopped' && state ? <ArrivalAction state={state} onSettings={onChoose} /> : heading === 'ask'
                    ? phase === 'waiting' ? state?.handover?.page && <ButtonLink href={state.handover.page} target="_blank" rel="noopener noreferrer" trailing={<ExternalLink className="h-4 w-4" aria-hidden="true" />}>{t("Open the page")}</ButtonLink>
                    : <Button variant="primary" onClick={() => void signIn()} busy={busy} trailing={<ExternalLink className="h-4 w-4" aria-hidden="true" />}>{t("Open the sign-in page")}</Button>
                    // A wrong account costs more than one press too many: its courses would be made in it.
                    : heading === 'here' && !courses ? <Button variant="primary" onClick={() => void otherAccount()} busy={busy}>{t("Use another account")}</Button>
                    : <Button variant={heading === 'copying' ? 'neutral' : 'primary'} onClick={() => onDone(true)}>{t("Continue")}</Button>}
            </div>
        </div>
    );
}
