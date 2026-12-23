import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, FolderOpen, Loader2 } from 'lucide-react';
import { api } from '../../api';
import { isCancelledRefusal } from '../../cancelledRefusal';
import { desktopApi } from '../../desktopApi';
import { k } from '../../i18n';
import { useStore } from '../../store';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { refreshSyncState, takeSyncState, useSyncState } from '../../hooks/useSyncState';
import { uiLocale } from '../../utils/locale';
import { settingTargetId } from '../../utils/settingTarget';
import Modal from '../Modal';
import QrCode from '../QrCode';
import Switch from '../ui/Switch';
import { Button, ButtonLink } from '../ui/Button';
import ProgressBar from '../ui/ProgressBar';
import { Explain } from '../ui/Disclosure';
import { Field, TextInput } from '../ui/Field';
import { SettingGroup, SettingNote, SettingRow } from '../ui/SettingRow';
import SyncComputers from './SyncComputers';
import type { SyncBeginRefusal, SyncKeptItem, SyncLibraryCounts, SyncState } from '../../types';

/**
 * Settings → Account & sync: this library online, in the person's account,
 * the same on every computer they connect (server/syncDriver.js).
 *
 * ONE SWITCH, "Sync with my account", labelled early access. Turning it on
 * opens the browser at the account's connect page, where the person signs in
 * or makes an account and presses "Connect this computer"; the browser comes
 * back to this app by itself. Then the app says what it found and does it:
 * one side empty is copied to the other, both full asks which to keep (the
 * other is saved first). Turning it off asks once, then leaves both copies
 * whole. The rows under the switch say where it stands, in the person's
 * words, and offer the one press that helps in that state.
 *
 * On another device (a phone reading this computer's app) the switch is the
 * computer's: the state is shown, the presses are not.
 */
export default function SyncSettings({ active }: { active: boolean }) {
    const state = useSyncState(active);
    if (!state?.available) return <section className={active ? 'mb-section' : 'hidden'} />;
    return <SyncPanel active={active} state={state} />;
}

type Pending = null | 'connect' | 'cancel' | 'now' | 'choose' | 'off';

function SyncPanel({ active, state }: { active: boolean; state: SyncState }) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const addToast = useStore(s => s.addToast);
    const [pending, setPending] = useState<Pending>(null);
    const [refusal, setRefusal] = useState<{ why: SyncBeginRefusal | 'failed'; host: string } | null>(null);
    const [address, setAddress] = useState('');
    const [asking, setAsking] = useState(false);
    const hintId = useId();

    const phase = state.phase ?? 'off';
    // With two libraries and the question open, nothing is being copied yet.
    const firstCopy = phase === 'choose' ? null : state.firstCopy;
    const locale = uiLocale();
    const defaultHost = hostOf(state.defaultMaster ?? '') ?? 'learn.terramentor.com';
    const typedHost = hostOf(address);
    const host = state.connection?.host ?? state.handover?.host ?? typedHost ?? defaultHost;
    const press = state.mayPress;
    const canConnect = state.onComputer && press;
    const on = phase !== 'off' || pending === 'connect';

    // The press stays shown until the computer says where it is now: cleared
    // first, the screen flashed the state from before the press (the switch
    // went off for a moment on the way to "Finish in your browser").
    const run = async (what: Exclude<Pending, null>, job: () => Promise<unknown>) => {
        setPending(what);
        try { await job(); } catch (e: any) {
            // Cancel at the password question is their own answer, not a failure.
            if (!isCancelledRefusal(e?.message)) addToast('error', t("That did not go through. Try again."));
        } finally {
            await refreshSyncState(true);
            setPending(null);
        }
    };

    const connect = () => run('connect', async () => {
        setRefusal(null);
        const r = await api.syncConnect(address.trim() || undefined);
        // "Connect again" goes to the server this computer was connected to.
        if ('refused' in r) setRefusal({ why: r.refused, host: typedHost ?? state.connection?.host ?? defaultHost });
    });
    const cancel = () => run('cancel', async () => takeSyncState(await api.syncCancel()));
    const disconnect = () => run('off', async () => { setAsking(false); takeSyncState(await api.syncDisconnect()); });
    const syncNow = () => run('now', () => api.syncNow());
    const choose = (keep: 'computer' | 'account', question: number) => run('choose', () => api.syncChoose(keep, question));

    const flip = (next: boolean) => {
        if (next) void connect();
        else if (phase === 'waiting') void cancel();
        else setAsking(true);
    };

    // A connect refused at the click is about that click: it goes when the state moves on.
    // "Connect again" is pressed on a removed computer, which stays removed until it works.
    const connectable = phase === 'off' || phase === 'removed';
    useEffect(() => { if (!connectable) setRefusal(null); }, [connectable]);

    if (state.isMaster) {
        return (
            <div className={active ? 'mb-section' : 'hidden'}>
                <SettingGroup title={t("Sync")} className="mb-0">
                    <SettingRow
                        id={settingTargetId('sync-account')}
                        label={t("Other computers sync with this library")}
                        hint={t("They are listed under Devices & security, where each can be removed.")}
                        control={<Button onClick={() => navigate('/settings#devices')}>{t("Open")}</Button>}
                    />
                </SettingGroup>
            </div>
        );
    }

    const connected = !!state.connection && !['off', 'waiting', 'checking'].includes(phase);
    // A library online with no room left stays in its first copy until there is some: room is made there, and a lost computer is still removed.
    const joined = !state.firstCopy || !!state.notices?.includes('library_full');

    return (
        <div className={active ? 'mb-section' : 'hidden'}>
            <SettingGroup title={t("Sync")}>
                <SettingRow
                    id={settingTargetId('sync-account')}
                    label={<span className="inline-flex flex-wrap items-center gap-2">{t("Sync with my account")}<EarlyAccess /></span>}
                    alignTop
                    detail={phase === 'off' && pending !== 'connect' ? (
                        <div id={hintId}>
                            {/* First: under the pitch and the server fold, it was missed. */}
                            <ConnectProblem refusal={refusal} error={state.connectError ?? null} host={refusal?.host ?? host} />
                            <p>{t("Your library online at {{host}}: open it in any browser, and keep it the same on every computer you connect.", { host: typedHost ?? defaultHost })}</p>
                            {/* A browser that opened by itself alarmed a reader who was not told it would. */}
                            <p className="mt-1">{state.onComputer
                                ? t("Turning it on opens your browser, to sign in or create an account. Before the first sync, a backup of this library is saved on this computer.")
                                : t("Before the first sync, a backup of this library is saved on this computer.")}</p>
                            {canConnect && (
                                // The connect press takes this detail away; open again on its
                                // return while an address is typed, so a refused one can be corrected.
                                <Explain summary={t("Use a server of your own")} className="mt-2" defaultOpen={address.trim() !== ''}>
                                    <Field label={t("Server address")} help={t("The address of a Terramentor server you run yourself. Leave it empty for {{host}}.", { host: defaultHost })}>
                                        {(id) => (
                                            <TextInput
                                                id={id}
                                                type="url"
                                                inputMode="url"
                                                autoComplete="off"
                                                spellCheck={false}
                                                placeholder="https://learn.example.org"
                                                value={address}
                                                onChange={(e) => setAddress(e.target.value)}
                                            />
                                        )}
                                    </Field>
                                </Explain>
                            )}
                            {!state.onComputer && <p className="mt-1">{t("Turn sync on at the computer itself: its browser opens for the sign-in.")}</p>}
                        </div>
                    ) : connected && state.connection ? (
                        // The host is said once, on the row that opens the library online.
                        <div id={hintId}>
                            <p>{state.connection.label
                                ? t("Signed in as {{account}}", { account: state.connection.label })
                                : t("Connected to {{host}}", { host })}</p>
                            {/* Dimmed with no reason read as broken. */}
                            {!press && <p className="mt-1">{t("View only: changing sync needs this library's password, or the computer itself.")}</p>}
                        </div>
                    ) : null}
                    control={(
                        <Switch
                            checked={on}
                            disabled={!press || (!on && !canConnect) || pending !== null || phase === 'checking'}
                            onChange={flip}
                            label={t("Sync with my account")}
                            describedBy={hintId}
                        />
                    )}
                />

                {(pending === 'connect' && phase === 'off') && (
                    <StateRow busy label={t("Opening your browser…")} />
                )}

                {phase === 'waiting' && state.handover && (
                    // No Cancel here: the switch above is the way back (`flip`
                    // cancels a hand-over without asking), and two ways to say
                    // one thing made readers wonder how they differ.
                    <SettingRow
                        // Read on a phone: the page is open on the computer, and only its browser can end this.
                        label={state.handover.page ? t("Finish in your browser") : t("Finish at the computer itself: its browser is open for the sign-in.")}
                        detail={state.handover.page
                            ? <p>{t("Sign in or create an account at {{host}}, then press Connect this computer. Your browser did not open? Press Open the page.", { host: state.handover.host })}</p>
                            : null}
                        alignTop
                        control={state.handover.page
                            ? <ButtonLink href={state.handover.page} target="_blank" rel="noopener noreferrer" trailing={<ExternalLink className="h-4 w-4" aria-hidden="true" />}>{t("Open the page")}</ButtonLink>
                            : null}
                    />
                )}

                {phase === 'checking' && <StateRow busy label={t("Checking your account…")} />}

                {phase === 'choose' && state.choice && (
                    <ChooseRows choice={state.choice} host={host} disabled={!press || pending !== null} onChoose={(keep, question) => void choose(keep, question)} />
                )}

                {phase === 'copying' && state.firstCopy && <CopyRow copy={state.firstCopy} locale={locale} />}

                {connected && phase !== 'choose' && phase !== 'copying' && (
                    <StatusRow state={state} host={host} locale={locale} press={press} pending={pending}
                        onNow={() => void syncNow()} onConnect={() => void connect()} canConnect={canConnect}
                        onUpdates={() => navigate('/settings#library')}
                        problem={phase === 'removed' && pending !== 'connect'
                            ? <ConnectProblem refusal={refusal} error={state.connectError ?? null} host={refusal?.host ?? host} again /> : null} />
                )}

                {/* Not while the first copy runs (half a library), nor offline (a press that can only fail). */}
                {connected && state.connection && joined && !['choose', 'copying', 'offline'].includes(phase) && (
                    <SettingRow
                        label={t("Your library online")}
                        // What a person came for: the cards on the phone. Nothing said how.
                        hint={state.connection.label
                            ? t("Open it in any browser, on your phone or tablet too, at {{host}}: sign in there with the same account.", { host })
                            : t("Open it in any browser, on your phone or tablet too, at {{host}}.", { host })}
                        control={<ButtonLink href={state.connection.url} target="_blank" rel="noopener noreferrer" trailing={<ExternalLink className="h-4 w-4" aria-hidden="true" />}>{t("Open")}</ButtonLink>}
                        more={state.onComputer && phoneCanReach(state.connection.url)
                            ? <PhoneCode url={state.connection.url} signIn={!!state.connection.label} />
                            : undefined}
                    />
                )}

                {connected && phase !== 'choose' && state.storage && <StorageRow storage={state.storage} locale={locale} />}

                {connected && phase !== 'choose' && phase !== 'copying' && <WaitingRows state={state} />}

                {state.backup && <BackupRow backup={state.backup} locale={locale} onComputer={state.onComputer} />}
            </SettingGroup>

            {connected && (state.kept ?? 0) > 0 && <KeptList active={active} press={press} count={state.kept ?? 0} locale={locale} />}

            {/* Not while the libraries are being joined, nor where the server cannot answer
                (`offline` and `error` stay set while it is asked again, the phase being `syncing`). */}
            {connected && state.connection && joined && !state.offline && !['choose', 'copying', 'offline', 'removed'].includes(phase) && (
                <SyncComputers key={state.connection.connectedAt} active={active} url={state.connection.url} host={host} account={!!state.connection.label} quiet={phase === 'error' || !!state.error} />
            )}

            <Modal
                isOpen={asking}
                onClose={() => setAsking(false)}
                title={t("Turn off sync on this computer?")}
                maxWidth="max-w-lg"
                footer={(
                    <>
                        <Button variant="quiet" onClick={() => setAsking(false)}>{t("Cancel")}</Button>
                        <Button variant="primary" busy={pending === 'off'} onClick={() => void disconnect()}>{t("Turn off")}</Button>
                    </>
                )}
            >
                <div className="space-y-3 text-normal">
                    {/* A first copy cut short leaves part of the library on the side it was going
                        to, unless it takes the place of this computer's: that one stays
                        until the whole copy is here (server/syncDevice.js replaceRound).
                        After it, no count here proves both sides are the same: an item the
                        account refused is in none once its kept entry is dismissed. */}
                    {firstCopy?.replacing ? (
                        <p>{t("The library from your account is not here yet. This computer's library is as it was.")}</p>
                    ) : firstCopy?.way === 'up' ? (
                        <p>{t("Putting your library online is not finished: your account at {{host}} holds only part of it. This computer keeps the whole library.", { host })}</p>
                    ) : firstCopy?.way === 'down' ? (
                        <p>{state.backup
                            ? t("Copying your library to this computer is not finished: this computer holds only part of it. The whole library stays in your account at {{host}}. The backup saved before the first sync is in this library's folder.", { host })
                            : t("Copying your library to this computer is not finished: this computer holds only part of it. The whole library stays in your account at {{host}}.", { host })}</p>
                    ) : (
                        <p>{t("This computer keeps what it holds now, and so does your account at {{host}}. Anything not synced yet stays on one side only. Changes stop going between them.", { host })}</p>
                    )}
                    {/* Turning off drops the kept list with every sync table (server/syncChanges.js disableSync). */}
                    {(state.kept ?? 0) > 0 && <p>{t("What is listed under Kept on this computer is deleted too. Copy what you need into your course first.")}</p>}
                    <p>{t("If you turn sync on again later, you choose which of the two libraries to keep.")}</p>
                </div>
            </Modal>
        </div>
    );
}

/**
 * A state's name with its dot, at the size of a setting's name: the dot says
 * how it is going. Green only when nothing is left behind; blue while a round
 * runs; amber when it waits on something (paused, the clock), or something
 * stayed on this computer; red when it needs a press. Amber while syncing
 * read as a warning beside the real ones.
 */
function Status({ tone, children }: { tone: 'ok' | 'bad' | 'sync' | 'busy' | 'warn' | 'idle'; children: React.ReactNode }) {
    const dot = tone === 'ok' ? 'bg-emerald-500' : tone === 'bad' ? 'bg-red-500' : tone === 'sync' ? 'bg-sky-500'
        : tone === 'busy' || tone === 'warn' ? 'bg-amber-500' : 'bg-mark';
    return (
        // The dot on the FIRST line: centred, it sat by the middle line of a
        // name that wraps to three beside a button at a phone's width.
        <span className="inline-flex items-start gap-2">
            <span className="flex h-[1lh] shrink-0 items-center" aria-hidden="true">
                <span className={`h-2 w-2 rounded-full ${dot}`} />
            </span>
            <span className="min-w-0">{children}</span>
        </span>
    );
}

/**
 * The library online, as a code the phone's camera opens: typing an address on
 * a phone was the step nobody wanted. Folded, so the row stays one line until
 * asked. Black on white whatever the theme (QrCode carries its own white
 * margin), with no frame: a tile inside the opened fold inside the card was
 * three boxes round one picture.
 */
function PhoneCode({ url, signIn }: { url: string; signIn: boolean }) {
    const { t } = useTranslation();
    return (
        <Explain bare summary={t("Open it on your phone")}>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3 pt-1">
                <QrCode text={url} label={t("Code to scan with the phone")} className="block h-32 w-32 shrink-0 rounded-md" />
                <p className="min-w-0 flex-1 basis-48 text-help text-secondary">
                    {signIn ? t("Point your phone's camera at this code, then sign in with the same account.") : t("Point your phone's camera at this code.")}
                </p>
            </div>
        </Explain>
    );
}

/** A phone that scans an address on this machine opens itself: no code for those. */
function phoneCanReach(url: string): boolean {
    let name: string;
    try { name = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch { return false; }
    return !(name === 'localhost' || name.endsWith('.localhost') || /^127\./.test(name) || name === '::1' || name === '0.0.0.0');
}

/** The early-access label beside the switch's name. */
function EarlyAccess() {
    const { t } = useTranslation();
    return <span className="rounded-full bg-fill px-2 py-0.5 text-caption font-medium text-secondary">{t("Early access")}</span>;
}

/** A row that says what is happening now, with the spinner when it is under way. */
function StateRow({ label, detail, busy = false }: { label: string; detail?: React.ReactNode; busy?: boolean }) {
    return (
        <div className="flex items-start gap-3 px-4 py-3" role="status">
            {busy && <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-accent-fg motion-off:animate-none" aria-hidden="true" />}
            <div className="min-w-0">
                <p className="font-medium text-strong">{label}</p>
                {detail && <div className="mt-0.5 text-help text-muted">{detail}</div>}
            </div>
        </div>
    );
}

// Keyed by the server's reason codes, quoted: `offline` and `refused` are also
// fields of the sync state, which are values, not texts to translate.
const BEGIN_TEXT: Record<SyncBeginRefusal | 'failed', string> = {
    'offline': k("This computer is offline. Connect to the internet, then try again."),
    // Busy and down are one thing to the person: not theirs, try later. Each
    // says nothing changed: readers feared half a connection was left behind.
    busy: k("{{host}} cannot be reached right now, so nothing was changed. Try again in a few minutes."),
    unreachable: k("{{host}} cannot be reached right now, so nothing was changed. Try again in a few minutes."),
    no_answer: k("{{host}} cannot be reached, so nothing was changed. Check the address, and that this computer is online."),
    not_a_master: k("No Terramentor server answers at {{host}}. Check the address."),
    bad_address: k("That is not a server address. It starts with https://, like https://learn.example.org."),
    is_master: k("Other computers sync with this library, so it cannot sync with another."),
    connected: k("This computer is connected already."),
    failed: k("That did not go through. Try again."),
};

const RETURN_TEXT: Record<string, string | null> = {
    // The person never saw a "link", and blamed themselves for being slow.
    expired: k("Connecting took too long, so it stopped. Nothing was changed. Turn sync on again to start over."),
    'offline': k("This computer lost its connection before it could finish. Turn sync on again."),
    busy: k("{{host}} cannot be reached right now, so nothing was changed. Try again in a few minutes."),
    'refused': k("The server did not accept this computer. Turn sync on again."),
    // Cancelled in the browser: the person knows; nothing to say.
    cancelled: null,
};

// The same, said to a removed computer: it has a button to press, and its
// switch, still on, would turn sync off.
const RETURN_AGAIN_TEXT: Record<string, string> = {
    expired: k("Connecting took too long, so it stopped. Nothing was changed. Press Connect again to start over."),
    'offline': k("This computer lost its connection before it could finish. Press Connect again."),
    'refused': k("The server did not accept this computer. Press Connect again."),
};

/** Why turning it on did not get as far as the browser, or why the browser came back without a connection. */
function ConnectProblem({ refusal, error, host, again = false }: { refusal: { why: SyncBeginRefusal | 'failed' } | null; error: string | null; host: string; again?: boolean }) {
    const { t } = useTranslation();
    const text = refusal ? BEGIN_TEXT[refusal.why] : error ? (again && RETURN_AGAIN_TEXT[error]) || RETURN_TEXT[error] : null;
    if (!text) return null;
    return <p role="status" className="mb-2 font-medium text-warning">{t(text, { host })}</p>;
}

function ChooseRows({ choice, host, disabled, onChoose }: {
    choice: NonNullable<SyncState['choice']>; host: string; disabled: boolean;
    onChoose: (keep: 'computer' | 'account', question: number) => void;
}) {
    const { t } = useTranslation();
    const empty = choice.there.courses === 0 && choice.there.cards === 0;
    // Each button says on its face what it keeps, and each row where the other
    // one's backup goes (server/syncDriver.js: keeping this computer's library
    // has the server save its own first, `/api/sync/replace`; keeping the
    // account's saves this computer's here first). Two "Keep this one" buttons
    // were a coin flip to every reader. No second "are you sure": nothing is
    // lost either way, and it would be one more step.
    return (
        <>
            <StateRow
                label={choice.replaced ? t("Your account's library was replaced from another computer") : empty ? t("The library in your account is empty") : t("This computer and your account both have a library")}
                // A reader who wanted to think it over feared the screen would choose for them.
                detail={<p>{empty ? t("Choose which library to keep. The other is replaced, and a backup of it is saved first. Until you choose, nothing changes.") : t("They cannot be combined, so choose the one to keep. The other is replaced, and a backup of it is saved first. Until you choose, nothing changes.")}</p>}
            />
            <SettingRow
                label={t("This computer's library")}
                alignTop
                // Replacing the account's library refuses every other computer's
                // next round (`master_changed`), and each asks this again.
                detail={<>
                    <p><Counts counts={choice.here} /></p>
                    <p className="mt-0.5">{t("Keeping this one replaces the library in your account; a backup of that one is saved on {{host}}. Other computers on your account then ask which one to keep.", { host })}</p>
                </>}
                control={<Button disabled={disabled} onClick={() => onChoose('computer', choice.question)}>{t("Keep this computer's library")}</Button>}
            />
            <SettingRow
                label={t("The library in your account")}
                alignTop
                detail={<>
                    <p><Counts counts={choice.there} /></p>
                    {choice.arriving && (
                        <p className="mt-0.5 font-medium text-warning">
                            {empty ? t("It holds nothing yet. The other computer may still be sending its library.") : t("The other computer may still be sending its library.")}
                            {' '}{t("You can wait: the counts here update by themselves.")}
                        </p>
                    )}
                    <p className="mt-0.5">{t("Keeping this one replaces this computer's library; a backup of that one is saved on this computer.")}</p>
                </>}
                control={<Button disabled={disabled} onClick={() => onChoose('account', choice.question)}>{t("Keep the account's library")}</Button>}
            />
        </>
    );
}

/** "2 courses · 9 topics · 41 cards": each count on one line, never "180 / cards". */
function Counts({ counts }: { counts: SyncLibraryCounts }) {
    const { t } = useTranslation();
    const parts = [
        t("{{count}} courses", { count: counts.courses }),
        t("{{count}} topics", { count: counts.topics }),
        t("{{count}} cards", { count: counts.cards }),
    ];
    if (counts.files) parts.push(t("{{count}} files", { count: counts.files }));
    return <>{parts.map((p, i) => <span key={i}>{i > 0 && ' · '}<span className="whitespace-nowrap">{p}</span></span>)}</>;
}

const REPLACED_AT_THE_END = k("This computer's library stays as it is until the whole copy is here. What you change here meanwhile goes only into its backup.");

function CopyRow({ copy, locale }: { copy: NonNullable<SyncState['firstCopy']>; locale: string }) {
    const { t } = useTranslation();
    const up = copy.way === 'up';
    const done = up ? copy.up.total - copy.up.left : copy.down.done;
    const total = up ? copy.up.total : copy.down.total;
    const label = up ? t("Putting your library online") : t("Copying your library to this computer");
    // A share, not "40 of 100 items": nobody knew what an item was. Rounded
    // down, so it never reads 100% while the last rows still go.
    const percent = total > 0 ? new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(Math.floor((done / total) * 100) / 100) : null;
    return (
        <div className="px-4 py-3">
            <div role="status">
            <p className="font-medium text-strong">{label}</p>
            {/* The bar counts rows. How far the files are is not known: a full
                bar over them read as done, or as stuck. */}
            {!copy.files && <ProgressBar className="mt-2" value={done} max={Math.max(total, 1)} unknown={total === 0} minVisible={3} label={label} />}
            <p className="mt-1.5 text-help text-muted">
                {copy.files && <Loader2 className="me-1.5 inline h-4 w-4 animate-spin align-text-bottom motion-off:animate-none" aria-hidden="true" />}
                {copy.files ? t("Copying the files…") : percent ? t("{{percent}} done", { percent }) : t("Starting…")}
                {!copy.replacing && <>{' · '}{t("You can keep using Terramentor meanwhile.")}</>}
            </p>
            </div>
            {/* Outside the live part: read out again at every percent otherwise. */}
            {copy.replacing && <SettingNote className="mt-1">{t(REPLACED_AT_THE_END)}</SettingNote>}
        </div>
    );
}

function StatusRow({ state, host, locale, press, pending, canConnect, onNow, onConnect, onUpdates, problem }: {
    state: SyncState; host: string; locale: string; press: boolean; pending: Pending; canConnect: boolean;
    onNow: () => void; onConnect: () => void; onUpdates: () => void;
    /** Why the last "Connect again" did not work. */
    problem: React.ReactNode;
}) {
    const { t } = useTranslation();
    const phase = state.phase;
    const last = state.lastRound?.at ? t("Last synced {{when}}.", { when: ago(state.lastRound.at, locale, (key) => t(key)) }) : null;
    const next = state.retryAt ? t("Next try at {{time}}.", { time: clock(state.retryAt, locale) }) : null;
    const tryNow = press ? <Button onClick={onNow} busy={pending === 'now'}>{t("Try now")}</Button> : null;

    // Cut short, a first copy is what the person waits for, not their changes.
    const resumes = state.firstCopy ? t("The first copy goes on from where it stopped.") : null;
    // While the account's library is on its way to take the place of this one,
    // a change made here is in the backup only: nothing "goes up".
    const replacing = !!state.firstCopy?.replacing;

    if (phase === 'removed') {
        // Connecting again to the same account goes on where it stopped: the
        // change list kept every edit (server/syncDriver.js). Where it was
        // removed is said, or a reader fears a stranger has the account.
        return (
            <SettingRow
                label={<Status tone="bad">{t("This computer was removed from your account")}</Status>}
                detail={<>{problem}<p>{replacing
                    ? t("It was removed in your account, on the website or on another of your devices. The library from your account is not here yet, and this computer's library is as it was. Connect again and the copy goes on.")
                    : t("It was removed in your account, on the website or on another of your devices. Nothing here was deleted, and changes made here since are kept. Connect again and they go up.")}</p></>}
                alignTop
                control={canConnect ? <Button variant="primary" busy={pending === 'connect'} onClick={onConnect}>{t("Connect again")}</Button> : null}
            />
        );
    }
    if (phase === 'offline') {
        const later = state.offline === 'later';
        return (
            <SettingRow
                label={<Status tone="idle">{later ? t("{{host}} is busy", { host }) : t("Offline")}</Status>}
                detail={<p>{[resumes ?? (later
                    ? t("Your changes are kept on this computer and go up when it answers again.")
                    : t("Your changes are kept on this computer and go up when the connection is back.")), replacing ? t(REPLACED_AT_THE_END) : null, next].filter(Boolean).join(' ')}</p>}
                alignTop
                control={tryNow}
            />
        );
    }
    if (phase === 'paused') {
        const update = state.paused?.refused === 'update_needed';
        // `side` is the site's word for who must update (server/syncWire.js
        // checkProtocol): 'receiver' is the site; anything else, this app.
        const siteOlder = state.paused?.side === 'receiver';
        return (
            <SettingRow
                label={<Status tone="busy">{update ? t("Paused until Terramentor is updated") : t("Paused")}</Status>}
                // A refusal is not retried on a clock (a paused round ends
                // without one): the next change, focus or Try now asks again,
                // so no time is promised for a try that would fail the same way.
                detail={<p>{replacing
                    ? `${update
                        ? (siteOlder
                            ? t("{{host}} runs an older version. The copy goes on once it is updated.", { host })
                            : t("{{host}} runs a newer version. Update this app and the copy goes on.", { host }))
                        : t("{{host}} did not answer as expected. If this keeps happening, update Terramentor.", { host })} ${t(REPLACED_AT_THE_END)}`
                    : update
                    ? (siteOlder
                        ? t("{{host}} runs an older version. Your changes wait on this computer until it is updated.", { host })
                        : t("{{host}} runs a newer version. Update this app; your changes wait on this computer meanwhile.", { host }))
                    : t("{{host}} did not accept this computer's changes. They wait here, and nothing is lost. If this keeps happening, update Terramentor.", { host })}</p>}
                alignTop
                control={update && !siteOlder ? <Button onClick={onUpdates}>{t("Check for updates")}</Button> : tryNow}
            />
        );
    }
    if (phase === 'error') {
        // Rounds go on being tried (BACKOFF_MS): it did not finish, it has not stopped.
        const theirs = state.error?.status != null;
        return (
            <SettingRow
                label={<Status tone="bad">{t("Sync did not finish")}</Status>}
                detail={<p>{[replacing ? null : theirs
                    ? t("{{host}} answered with an error. Your changes are kept on this computer.", { host })
                    : t("Something went wrong on the way to {{host}}. Your changes are kept on this computer.", { host }), resumes, replacing ? t(REPLACED_AT_THE_END) : null, next].filter(Boolean).join(' ')}</p>}
                alignTop
                control={tryNow}
            />
        );
    }
    const syncing = phase === 'syncing';
    // Green "Up to date" over files that stay here, a wrong clock or a kept
    // version was the one complaint every reader made: green only when nothing
    // stayed behind. A change made a moment ago is no problem: grey until the
    // next round takes it.
    const lines = state.waiting?.lines ?? 0;
    const kept = (state.kept ?? 0) > 0;
    const stayed = (state.files?.local ?? 0) > 0 || state.clockWarning || kept
        || (lines > 0 && !!state.notices?.includes('library_full'));
    // Files the account holds that have not come down yet are not "up to date" either.
    const downloads = state.files?.waiting ?? 0;
    const label = syncing ? <Status tone="sync">{t("Syncing…")}</Status>
        : stayed ? <Status tone="warn">{t("Not everything could sync")}</Status>
        // Started again with a first copy not done: the round that goes on with it comes in a moment.
        // Only downloads left: "changes" read as this computer's own, not sent.
        : onlyDownloads(state) ? <Status tone="idle">{t("{{count}} files not on this computer yet", { count: downloads })}</Status>
        : lines > 0 || state.firstCopy ? <Status tone="idle">{t("Some changes are not synced yet")}</Status>
        : <Status tone="ok">{t("Up to date")}</Status>;
    // Changes that simply wait for the next round are said here, once
    // (`soonLines`); a row of their own read as a second problem. Only the
    // kept list is a list: "listed below" over no list sent readers looking.
    const hint = syncing ? last : [
        last,
        soonLines(state) && !replacing ? t("{{count}} changes go up with the next sync.", { count: lines }) : null,
        kept ? t("What stayed on this computer is listed below.") : null,
    ].filter(Boolean).join(' ') || null;
    return (
        <SettingRow
            label={label}
            hint={hint ?? undefined}
            control={press ? <Button onClick={onNow} busy={syncing || pending === 'now'}>{t("Sync now")}</Button> : null}
        />
    );
}

function StorageRow({ storage, locale }: { storage: { used: number; limit: number }; locale: string }) {
    const { t } = useTranslation();
    const share = storage.used / storage.limit;
    const full = share >= 1;
    const tone = full ? 'danger' : share >= 0.8 ? 'warning' : 'accent';
    // "Storage" alone, on a computer's settings, read as this computer's disk.
    const label = t("Online storage");
    return (
        <div className="px-4 py-3">
            <div className="flex items-baseline justify-between gap-4">
                <p className="font-medium text-strong">{label}</p>
                <p className="text-help tabular-nums text-secondary">{t("{{used}} of {{limit}}", { used: bytes(storage.used, locale), limit: bytes(storage.limit, locale) })}</p>
            </div>
            <ProgressBar className="mt-2" value={Math.min(storage.used, storage.limit)} max={storage.limit} tone={tone} label={label} />
            {share >= 0.8 && (
                <SettingNote className="mt-1.5">{full
                    ? t("Your account is full. New files stay on this computer; your courses and study progress keep syncing.")
                    : t("Your account is nearly full. When it is, new files stay on this computer; your courses and study progress keep syncing.")}</SettingNote>
            )}
        </div>
    );
}

/** Why some files stay on this computer, one line per reason, with how many. */
function fileReason(why: string, count: number, t: (key: string, params: { count: number }) => string): string {
    switch (why) {
        case 'over_plan': return t("{{count}} wait for room in your account", { count });
        case 'library_full': return t("{{count}} wait for room on the server", { count });
        case 'too_large': return t("{{count}} are too large to sync", { count });
        case 'damaged': return t("{{count}} could not be read", { count });
        case 'wrong_type': return t("{{count}} are a kind of file that does not sync", { count });
        default: return t("{{count}} not taken by the server", { count });
    }
}

/**
 * Changes that only wait for the next round: idle, with nothing in their way
 * (the library online has room, the clock is right). The state's own line
 * says so; they get no row.
 */
function soonLines(state: SyncState): boolean {
    return state.phase === 'idle' && (state.waiting?.lines ?? 0) > 0
        && !state.notices?.includes('library_full') && !state.clockWarning;
}

/** Nothing left but files still to come down: the state's own line says how many. */
function onlyDownloads(state: SyncState): boolean {
    return state.phase === 'idle' && (state.files?.waiting ?? 0) > 0 && !state.waiting?.lines && !state.firstCopy
        && !state.files?.local && !state.clockWarning && !state.kept;
}

/** What has not gone up yet, and why: a wrong clock, files kept here, changes waiting. */
function WaitingRows({ state }: { state: SyncState }) {
    const { t } = useTranslation();
    const rows: React.ReactNode[] = [];
    // The clock first: it is the cause of what waits below it.
    if (state.clockWarning) {
        rows.push(
            <SettingRow
                key="clock"
                label={<Status tone="busy">{t("This computer's clock is ahead")}</Status>}
                detail={<p>{t("It is more than a day ahead of the server. Set the right date and time on this computer; until then, changes made here stay on it.")}</p>}
            />,
        );
    }
    const files = state.files;
    if (files && files.local > 0) {
        const reasons = Object.entries(files.localReasons).filter(([, n]) => n > 0);
        rows.push(
            <SettingRow
                key="files"
                label={t("{{count}} files only on this computer", { count: files.local })}
                detail={<ul>{reasons.map(([why, n]) => <li key={why}>{fileReason(why, n, (key, params) => t(key, params))}</li>)}</ul>}
            />,
        );
    }
    // Files the account holds that have not come down yet: the next rounds
    // fetch them (a first copy counts its own).
    // Nothing else to say: the state's own line has said it.
    if (files && files.waiting > 0 && !onlyDownloads(state) && ['idle', 'offline', 'paused', 'error'].includes(state.phase ?? '')) {
        rows.push(
            <SettingRow
                key="downloads"
                label={t("{{count}} files not on this computer yet", { count: files.waiting })}
            />,
        );
    }
    const lines = state.waiting?.lines ?? 0;
    // Removed: the state above says they are kept and go up on connecting
    // again. Offline, paused or failed, it says when the next try is.
    // While this library waits to be replaced they never go up.
    if (lines > 0 && !state.firstCopy?.replacing && ['idle', 'offline', 'paused', 'error'].includes(state.phase ?? '') && !soonLines(state)) {
        const full = state.notices?.includes('library_full');
        rows.push(
            <SettingRow
                key="lines"
                label={t("{{count}} changes waiting to go up", { count: lines })}
                hint={full ? t("The library online is full. They go up when there is room.") : undefined}
            />,
        );
    }
    return <>{rows}</>;
}

function BackupRow({ backup, locale, onComputer }: { backup: { file: string; at: number }; locale: string; onComputer: boolean }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    // No file name: every reader called it noise, and at a phone's width it
    // took four lines on every screen. The folder holds the newest three
    // before-sync copies (server/syncLibrary.js `backupLibrary`), each named by its time.
    return (
        <SettingRow
            label={t("Backup before syncing")}
            detail={<p>{t("Saved {{when}} in this library's folder.", { when: ago(backup.at, locale, (key) => t(key)) })}</p>}
            alignTop
            control={onComputer ? (
                <Button icon={<FolderOpen className="h-4 w-4" aria-hidden="true" />}
                    onClick={() => void desktopApi.openDataDir().catch(() => addToast('error', t("Could not open the folder")))}>
                    {t("Open folder")}
                </Button>
            ) : null}
        />
    );
}

const TABLE_WORD: Record<string, string> = {
    projects: k("Course"), nodes: k("Topic"), flashcards: k("Card"), quizzes: k("Quiz"), documents: k("Document"),
    lessons: k("Lesson"), resources: k("Resource"), settings: k("Setting"), exam_papers: k("Exam paper"), node_photos: k("Photo"),
};
/** A kept field under the name its editor gives it (server/syncDriver.js `WRITTEN_COLUMNS`). */
const FIELD_WORD: Record<string, string> = {
    // A card's two sides as its editor names them: "Back" is the word of a Back button in most languages.
    name: k("Title"), title: k("Title"), part_title: k("Title"), front: k("Question"), back: k("Answer"),
    description: k("Description"), summary: k("Summary"), notes: k("My notes"), content: k("Text"), url: k("Link"),
};
const KEPT_REASON: Record<string, string> = {
    conflict: k("Changed on another device at the same time"),
    gone: k("Its course or topic was deleted on another device"),
    too_large: k("Too large to sync"),
    too_far_ahead: k("Saved while this computer's clock was ahead"),
};

/** Versions the account did not take, kept here so nothing is lost. */
function KeptList({ active, press, count, locale }: { active: boolean; press: boolean; count: number; locale: string }) {
    const { t } = useTranslation();
    const addToast = useStore(s => s.addToast);
    const [items, setItems] = useState<SyncKeptItem[] | null>(null);
    // A list that did not load is not an empty list: the section stays, with Try again.
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    // Only dismissals still on their way: a later version can take a freed id.
    const [gone, setGone] = useState<Set<number>>(new Set());
    useEffect(() => {
        if (!active) return;
        let live = true;
        api.getSyncKept()
            .then(r => { if (live) { setItems(r.kept); setFailed(false); } })
            .catch(() => { if (live) setFailed(true); });
        return () => { live = false; };
    }, [active, count, attempt]);
    const shown = (items ?? []).filter(i => !gone.has(i.id));
    if (!failed && items && shown.length === 0) return null;
    const dismiss = async (id: number) => {
        setGone(s => new Set(s).add(id));
        let done = false;
        try { await api.forgetSyncKept(id); done = true; } catch { addToast('error', t("That did not go through. Try again.")); }
        if (done) setItems(list => list?.filter(i => i.id !== id) ?? list);
        setGone(s => { const n = new Set(s); n.delete(id); return n; });
        void refreshSyncState();
    };
    return (
        <SettingGroup
            title={t("Kept on this computer")}
            // It explains the items and their Dismiss: not said over a list that is not there.
            intro={shown.length > 0 && t("Changes made on this computer that did not go online, kept here so nothing is lost. Copy what you need back into your course. Dismiss takes an item off this list; nothing else changes.")}
        >
                {items === null && !failed && <StateRow busy label={t("Loading…")} />}
                {failed && (
                    <SettingRow
                        label={t("Could not load this list")}
                        control={<Button onClick={() => setAttempt(n => n + 1)}>{t("Try again")}</Button>}
                    />
                )}
                {shown.map(item => {
                    const kind = t(TABLE_WORD[item.table] ?? k("Item"));
                    // With no text of its own the kind heads the item; the line under it
                    // does not say it again.
                    const why = [item.title ? kind : null, t(KEPT_REASON[item.reason] ?? k("Not accepted by the server")), day(item.keptAt, locale)];
                    return (
                        <SettingRow
                            key={item.id}
                            label={item.title ?? kind}
                            alignTop
                            detail={<>
                                <p>{why.filter(Boolean).join(' · ')}</p>
                                {item.fields.length > 0 && (
                                    <Explain summary={t("Show what was kept")} className="mt-1">
                                        <dl className="space-y-2">
                                            {item.fields.map(f => (
                                                <div key={f.column}>
                                                    <dt className="text-caption font-medium text-muted">{t(FIELD_WORD[f.column] ?? k("Text"))}</dt>
                                                    <dd className="whitespace-pre-wrap break-words text-help text-normal">{f.text}</dd>
                                                </div>
                                            ))}
                                        </dl>
                                    </Explain>
                                )}
                            </>}
                            control={press ? <Button size="sm" onClick={() => void dismiss(item.id)}>{t("Dismiss")}</Button> : null}
                        />
                    );
                })}
        </SettingGroup>
    );
}

// ---- words for times and sizes -------------------------------------------------------

function hostOf(address: string): string | null {
    const raw = address.trim();
    if (!raw) return null;
    try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).host || null; } catch { return null; }
}

/** "just now", "3 minutes ago", "yesterday", in the app's language. */
function ago(at: number, locale: string, t: (key: string) => string): string {
    const s = Math.round((Date.now() - at) / 1000);
    if (s < 45) return t("just now");
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
    const m = Math.round(s / 60);
    if (m < 60) return rtf.format(-m, 'minute');
    const h = Math.round(m / 60);
    if (h < 24) return rtf.format(-h, 'hour');
    return rtf.format(-Math.round(h / 24), 'day');
}

const clock = (at: number, locale: string) => new Date(at).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
const day = (iso: string, locale: string) => new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });

/** 42.5 MB, 1.2 GB: decimal units, as the account's storage is counted. */
function bytes(n: number, locale: string): string {
    const [value, unit] = n >= 1e9 ? [n / 1e9, 'gigabyte'] : [n / 1e6, 'megabyte'];
    return new Intl.NumberFormat(locale, { style: 'unit', unit, maximumFractionDigits: value < 10 ? 1 : 0 }).format(value);
}
