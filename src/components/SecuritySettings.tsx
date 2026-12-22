import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Shield, ShieldCheck, KeyRound, Copy, Check, RefreshCw, Trash2 } from 'lucide-react';
import { useStore } from '../store';
import { api } from '../api';
import { clientExtension } from '../clientExtension';
import { copyText } from '../utils/clipboard';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from './ui/Button';
import { PasswordInput, TextInput } from './ui/Field';
import { cx, FIELD_SIZE } from './ui/vocabulary';
import { GROUP_CAPTION, SettingNote } from './ui/SettingRow';
import { DEVICES_CHANGED } from './OtherDevices';

/**
 * Settings → Security panel for the single-user auth gate: create / change /
 * remove the password, and manage the API key programmatic clients (e.g. a bot)
 * use as a `Bearer` token. Backed by the /api/auth/* endpoints.
 */
export default function SecuritySettings() {
    // A client extension may put its own panel here (src/clientExtension.ts).
    const Panel = clientExtension.SecurityPanel;
    return Panel ? <Panel fallback={<PasswordSecurity />} /> : <PasswordSecurity />;
}

function PasswordSecurity() {
    const { t } = useTranslation();
    const authEnabled = useStore(s => s.authEnabled);
    // A device in without a password: the first one is set on the computer,
    // or here with the setup code from the server's log (a server with no
    // screen), as on the lock screen. Without the field the form could only fail.
    const elsewhere = useStore(s => s.authElsewhere);
    const loadAuth = useStore(s => s.loadAuth);

    const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
    // Which request is out, so only its own button spins; every button waits
    // while any of them runs.
    const [busy, setBusy] = useState<'setup' | 'change' | 'signout' | 'disable' | 'regenKey' | 'removeKey' | null>(null);

    // Set-password (first run) fields
    const [newPass, setNewPass] = useState('');
    const [confirmPass, setConfirmPass] = useState('');
    const [setupCode, setSetupCode] = useState('');

    // Change-password fields
    const [curPass, setCurPass] = useState('');
    const [changePass, setChangePass] = useState('');

    // Sign out everywhere
    const [signOutPass, setSignOutPass] = useState('');

    // Disable
    const [disablePass, setDisablePass] = useState('');

    // API key
    const [apiKey, setApiKey] = useState<string | null>(null);
    const [showKey, setShowKey] = useState(false);
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        if (authEnabled) {
            api.getApiKey().then(r => setApiKey(r.apiKey)).catch(() => { });
        }
    }, [authEnabled]);

    // A success line clears itself; the timer is dropped when a newer line
    // replaces it, or an error that arrived within 4 s would vanish with it.
    const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); }, []);
    const flash = (kind: 'ok' | 'err', text: string) => {
        if (flashTimer.current) clearTimeout(flashTimer.current);
        flashTimer.current = null;
        setMsg({ kind, text });
        if (kind === 'ok') flashTimer.current = setTimeout(() => setMsg(null), 4000);
    };

    const doSetup = async () => {
        if (newPass.length < 10) return flash('err', t("Password must be at least 10 characters."));
        if (newPass !== confirmPass) return flash('err', t("Passwords do not match."));
        if (elsewhere && !setupCode.trim()) return flash('err', t("Enter the setup code from the server log."));
        setBusy('setup');
        try {
            await api.setupPassword(newPass, elsewhere ? setupCode.trim() : undefined);
            await loadAuth();
            setNewPass(''); setConfirmPass(''); setSetupCode('');
            flash('ok', t("Password set. Other devices will need it to sign in."));
        } catch (e: any) { flash('err', e?.message || t("Failed to set password.")); }
        finally { setBusy(null); }
    };

    const doChange = async () => {
        if (changePass.length < 10) return flash('err', t("New password must be at least 10 characters."));
        setBusy('change');
        try {
            await api.changePassword(curPass, changePass);
            setCurPass(''); setChangePass('');
            flash('ok', t("Password changed. Other devices have been signed out."));
        } catch (e: any) { flash('err', e?.message || t("Failed to change password.")); }
        finally { setBusy(null); }
    };

    // Ends every other sign-in and removes every connected device, without
    // making anyone choose a new password: the answer to "I signed in on a
    // computer that is not mine". This device stays signed in (the server
    // sends it a fresh cookie), and the device list beside this panel is
    // told to reload, since every row in it is gone.
    const doSignOutEverywhere = async () => {
        setBusy('signout');
        try {
            await api.signOutEverywhere(signOutPass);
            setSignOutPass('');
            window.dispatchEvent(new Event(DEVICES_CHANGED));
            flash('ok', t("Every other device has been signed out, connected ones included."));
        } catch (e: any) { flash('err', e?.message || t("Could not sign out the other devices.")); }
        finally { setBusy(null); }
    };

    const doDisable = async () => {
        setBusy('disable');
        try {
            await api.disableAuth(disablePass);
            await loadAuth();
            setDisablePass('');
            flash('ok', t("Password removed. The app is now open on this machine."));
        } catch (e: any) { flash('err', e?.message || t("Failed to remove password.")); }
        finally { setBusy(null); }
    };

    const regenKey = async () => {
        setBusy('regenKey');
        try {
            const r = await api.regenerateApiKey();
            setApiKey(r.apiKey); setShowKey(true);
            flash('ok', t("New API key generated. Update any scripts/bots that used the old one."));
        } catch (e: any) { flash('err', e?.message || t("Failed to regenerate key.")); }
        finally { setBusy(null); }
    };

    const removeKey = async () => {
        setBusy('removeKey');
        try {
            await api.deleteApiKey();
            setApiKey(null); setShowKey(false);
            flash('ok', t("API key deleted. Anything still sending it will be refused."));
        } catch (e: any) { flash('err', e?.message || t("Failed to delete key.")); }
        finally { setBusy(null); }
    };

    const copyKey = async () => {
        if (!apiKey) return;
        // `navigator.clipboard` is undefined over plain http, which is how this
        // is reached from a phone; `copyText` falls back to execCommand there,
        // and the tick only appears when the key really reached the clipboard.
        if (!await copyText(apiKey)) return;
        setCopied(true); setTimeout(() => setCopied(false), 1500);
    };

    return (
        <section className="mb-8">
            {/* The same caption every other section on the page draws. This one
                was `text-lg` in near-black, the only section heading on the Data
                tab that announced itself as loudly as the page title. */}
            <h2 className={`${GROUP_CAPTION} flex items-center gap-2`}>
                {authEnabled
                    ? <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    : <Shield className="w-4 h-4 text-accent-fg" aria-hidden="true" />}
                {t("Security")}
            </h2>
            <div className="mb-2 px-1">
                <SettingNote>
                    {t("Optional: a phone connected above needs none. While a password is set, Tailscale alone lets no device in.")}
                </SettingNote>
            </div>

            {msg && (
                <div
                    role="status"
                    className={`mb-3 text-sm rounded-lg px-4 py-2.5 ${msg.kind === 'ok'
                        ? 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300'
                        : 'bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300'}`}
                >
                    {msg.text}
                </div>
            )}

            <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm divide-y divide-slate-100 dark:divide-slate-700/60">
                {!authEnabled ? (
                    <Block
                        title={t("Set a password")}
                        hint={elsewhere
                            ? t("Set it on the computer Terramentor runs on. A server with no screen: enter the setup code printed in its log.")
                            : t("At least 10 characters. You'll stay signed in on this device; connected devices are signed out and sign in with it or a new code.")}
                    >
                        <FieldRow>
                            {elsewhere && (
                                <NameFloor name={t("Setup code")}>
                                    <TextInput
                                        className="font-mono placeholder:font-sans"
                                        autoComplete="one-time-code"
                                        autoCapitalize="characters"
                                        spellCheck={false}
                                        aria-label={t("Setup code")}
                                        placeholder={t("Setup code")}
                                        value={setupCode}
                                        onChange={e => setSetupCode(e.target.value)}
                                    />
                                </NameFloor>
                            )}
                            <SecretField autoComplete="new-password" label={t("New password")} value={newPass} onChange={setNewPass} />
                            <SecretField autoComplete="new-password" label={t("Confirm password")} value={confirmPass} onChange={setConfirmPass} />
                            <Button variant="primary" busy={busy === 'setup'} disabled={busy !== null} onClick={doSetup} icon={<Shield className="w-4 h-4" aria-hidden="true" />}>
                                {t("Enable password")}
                            </Button>
                        </FieldRow>
                    </Block>
                ) : (
                    <>
                        <Block title={t("Change password")} hint={t("Changing it signs out every other device, connected ones included.")}>
                            <FieldRow>
                                <SecretField autoComplete="current-password" label={t("Current password")} value={curPass} onChange={setCurPass} />
                                <SecretField autoComplete="new-password" label={t("New password")} value={changePass} onChange={setChangePass} />
                                <Button variant="primary" busy={busy === 'change'} disabled={busy !== null} onClick={doChange} icon={<KeyRound className="w-4 h-4" aria-hidden="true" />}>
                                    {t("Update password")}
                                </Button>
                            </FieldRow>
                        </Block>

                        <Block title={t("Sign out everywhere")} hint={t("Signs out every other device and removes the connected ones, without changing the password.")}>
                            <FieldRow>
                                <SecretField autoComplete="current-password" label={t("Current password")} value={signOutPass} onChange={setSignOutPass} />
                                <Button variant="danger" busy={busy === 'signout'} disabled={busy !== null || !signOutPass} onClick={doSignOutEverywhere}>
                                    {t("Sign out everywhere")}
                                </Button>
                            </FieldRow>
                        </Block>

                        <Block
                            title={<span className="flex items-center gap-2"><KeyRound className="w-4 h-4" aria-hidden="true" /> {t("API key")}</span>}
                            hint={<>{t("For scripts and bots. Send it as")}{' '}<code className="px-1 rounded bg-slate-100 dark:bg-slate-700">Authorization: Bearer &lt;key&gt;</code>.</>}
                        >
                            {apiKey ? (
                                <div className="flex items-center gap-2">
                                    <PasswordInput
                                        kind="key"
                                        readOnly
                                        aria-label={t("API key")}
                                        className="flex-1 font-mono"
                                        autoComplete="off"
                                        // Hidden, the field holds a fixed mask, not the key: its
                                        // length would show in the dots, and its text in the DOM.
                                        value={showKey ? apiKey : '•'.repeat(24)}
                                        shown={showKey}
                                        onShownChange={setShowKey}
                                        onFocus={e => e.target.select()}
                                    />
                                    <IconButton
                                        variant="neutral"
                                        onClick={copyKey}
                                        label={t("Copy key")}
                                        icon={copied ? <Check className="w-4 h-4 text-emerald-500" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}
                                    />
                                </div>
                            ) : (
                                <p className="text-sm text-slate-500 dark:text-slate-400">{t("No API key yet.")}</p>
                            )}
                            {/* Two different questions, so two controls.
                                Regenerate answers "this leaked"; Delete answers
                                "nothing uses one any more" — which had no answer
                                at all short of taking the password off the whole
                                app, i.e. removing more security to remove a
                                credential. */}
                            <div className="mt-3 flex flex-wrap items-center gap-2">
                                <Button busy={busy === 'regenKey'} disabled={busy !== null} onClick={regenKey} icon={<RefreshCw className="w-4 h-4" aria-hidden="true" />}>
                                    {apiKey ? t("Regenerate key") : t("Generate key")}
                                </Button>
                                {apiKey && (
                                    <Button variant="danger" busy={busy === 'removeKey'} disabled={busy !== null} onClick={removeKey} icon={<Trash2 className="w-4 h-4" aria-hidden="true" />}>
                                        {t("Delete key")}
                                    </Button>
                                )}
                            </div>
                        </Block>

                        <Block title={t("Remove password")} hint={t("Other devices then open the app only if they are connected above.")}>
                            <FieldRow>
                                <SecretField autoComplete="current-password" label={t("Current password")} value={disablePass} onChange={setDisablePass} />
                                <Button variant="danger" busy={busy === 'disable'} disabled={busy !== null || !disablePass} onClick={doDisable}>
                                    {t("Remove password")}
                                </Button>
                            </FieldRow>
                        </Block>
                    </>
                )}
            </div>
        </section>
    );
}

/** One job on the card: its name, one line on what it does, then the controls. */
function Block({ title, hint, children }: { title: ReactNode; hint: ReactNode; children: ReactNode }) {
    return (
        <div className="p-4">
            <p className="font-medium text-slate-900 dark:text-white">{title}</p>
            <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">{hint}</p>
            <div className="mt-3">{children}</div>
        </div>
    );
}

/**
 * The fields and the button that submits them, on ONE line wherever the card
 * holds them. Stacked, "Set a password" was three full-width 40px rows for two
 * short secrets and a button — the page's tallest card for its smallest job.
 * Each field keeps the floor its own name can be read at (`NameFloor`), so the
 * row breaks by the CARD's width, never a viewport breakpoint: a phone gets the
 * fields one under the other and the button under both, Settings' desktop
 * column gets all of it on one line where the names allow.
 */
/** Fields and the button that sends them. Beside them the button is as wide as
 *  its words (they take 999 of every 1000 spare pixels); under them it is as
 *  wide as they are. */
function FieldRow({ children }: { children: ReactNode }) {
    return <div className="flex flex-wrap items-center gap-3 [&>button]:min-w-fit [&>button]:grow">{children}</div>;
}

/** A password field. The placeholder is the only visible name here, so it is
 *  also given as the accessible one — a placeholder is not a label and some
 *  screen readers skip it. */
function SecretField({ label, value, onChange, autoComplete }: {
    label: string;
    value: string;
    onChange: (v: string) => void;
    autoComplete: string;
}) {
    return (
        <NameFloor name={label} eye>
            <PasswordInput
                autoComplete={autoComplete}
                aria-label={label}
                placeholder={label}
                value={value}
                onChange={e => onChange(e.target.value)}
            />
        </NameFloor>
    );
}

/** How narrow a field in a `FieldRow` may get: an invisible copy of its name,
 *  in the field's own box, holds the space and the field sits over it. The row
 *  then breaks exactly where a placeholder would otherwise be cut, in every
 *  language. A fixed floor could not: 12rem cut the French "Confirmer le mot
 *  de passe", and 14rem pushed the English button under its two fields. The
 *  field over it never changes the floor, so typing never reflows the row. */
function NameFloor({ name, eye = false, children }: { name: string; eye?: boolean; children: ReactNode }) {
    return (
        <div className="relative flex-[999_1_0%]">
            <span aria-hidden="true" className={cx('invisible block whitespace-nowrap border', FIELD_SIZE.md, eye && 'pe-10 touch:pe-12')}>{name}</span>
            <div className="absolute inset-0">{children}</div>
        </div>
    );
}
