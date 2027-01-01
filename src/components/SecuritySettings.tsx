import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Copy, Check, RefreshCw, Trash2 } from 'lucide-react';
import { useStore } from '../store';
import { api } from '../api';
import { clientExtension } from '../clientExtension';
import { copyText } from '../utils/clipboard';
import { useTranslation } from 'react-i18next';
import { settingTargetId } from '../utils/settingTarget';
import ActionLine from './ui/ActionLine';
import { Button, IconButton } from './ui/Button';
import { PasswordInput, TextInput } from './ui/Field';
import { SettingGroup, SettingRow } from './ui/SettingRow';
import { DEVICES_CHANGED } from './OtherDevices';
import PasswordForm, { NameFloor, RowResult, SecretField } from './settings/PasswordForm';
import MarkedText, { marked } from './ui/MarkedText';
import { failureText } from '../utils/failureText';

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

    // What a press came to, said in the row it was made in.
    const [msg, setMsg] = useState<{ at: Row; kind: 'ok' | 'err'; text: string } | null>(null);
    // The one row whose form is open. Each of these needs the password typed, so
    // at rest it is a row with a button and the fields come when it is pressed.
    const [form, setForm] = useState<Row | null>(null);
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
    const flash = (at: Row, kind: 'ok' | 'err', text: string) => {
        if (flashTimer.current) clearTimeout(flashTimer.current);
        flashTimer.current = null;
        setMsg({ at, kind, text });
        if (kind === 'ok') flashTimer.current = setTimeout(() => setMsg(null), 4000);
    };

    // The form takes the place of the button that opened it, so focus goes back to
    // that button when it closes, unless it has moved on while the answer was awaited;
    // the first field takes it when it opens.
    const card = useRef<HTMLDivElement>(null);
    const clear = () => {
        setNewPass(''); setConfirmPass(''); setSetupCode('');
        setCurPass(''); setChangePass(''); setSignOutPass(''); setDisablePass('');
    };
    // Set or removed meanwhile (another tab): the open form was for the other state.
    useEffect(() => { setForm(null); clear(); }, [authEnabled]);
    const open = (at: Row) => { setMsg(null); clear(); setForm(at); };
    const close = (at: Row) => {
        setForm(null);
        clear();
        requestAnimationFrame(() => {
            const now = document.activeElement;
            if (!now || now === document.body) card.current?.querySelector<HTMLElement>(`[data-security-row="${at}"] button`)?.focus();
        });
    };
    const cancel = (at: Row) => { setMsg(null); close(at); };

    const doSetup = async () => {
        if (newPass.length < 10) return flash('password', 'err', t("Password must be at least 10 characters."));
        if (newPass !== confirmPass) return flash('password', 'err', t("Passwords do not match."));
        if (elsewhere && !setupCode.trim()) return flash('password', 'err', t("Enter the setup code from the server log."));
        setBusy('setup');
        try {
            await api.setupPassword(newPass, elsewhere ? setupCode.trim() : undefined);
            await loadAuth();
            close('password');
            flash('password', 'ok', t("Password set. Other devices will need it to sign in."));
        } catch (e: any) { flash('password', 'err', failureText(e, t("Your password wasn't saved. Try again."))); }
        finally { setBusy(null); }
    };

    const doChange = async () => {
        if (changePass.length < 10) return flash('password', 'err', t("New password must be at least 10 characters."));
        setBusy('change');
        try {
            await api.changePassword(curPass, changePass);
            close('password');
            flash('password', 'ok', t("Password changed. Other devices have been signed out."));
        } catch (e: any) { flash('password', 'err', failureText(e, t("Your password wasn't changed. Try again."))); }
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
            close('signout');
            window.dispatchEvent(new Event(DEVICES_CHANGED));
            flash('signout', 'ok', t("Every other device has been signed out, connected ones included."));
        } catch (e: any) { flash('signout', 'err', failureText(e, t("Could not sign out the other devices."))); }
        finally { setBusy(null); }
    };

    const doDisable = async () => {
        setBusy('disable');
        try {
            await api.disableAuth(disablePass);
            await loadAuth();
            // This form's row is gone with the password; "Password" is the one that stays.
            close('password');
            flash('password', 'ok', t("Password removed. The app is now open on this machine."));
        } catch (e: any) { flash('disable', 'err', failureText(e, t("Your password wasn't removed. Try again."))); }
        finally { setBusy(null); }
    };

    const regenKey = async () => {
        setBusy('regenKey');
        try {
            const r = await api.regenerateApiKey();
            setApiKey(r.apiKey); setShowKey(true);
            flash('key', 'ok', t("New API key generated. Update any scripts/bots that used the old one."));
        } catch (e: any) { flash('key', 'err', failureText(e, t("The key wasn't changed. Try again."))); }
        finally { setBusy(null); }
    };

    const removeKey = async () => {
        setBusy('removeKey');
        try {
            await api.deleteApiKey();
            setApiKey(null); setShowKey(false);
            flash('key', 'ok', t("API key deleted. Anything still sending it will be refused."));
        } catch (e: any) { flash('key', 'err', failureText(e, t("The key wasn't removed"))); }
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

    // A row at rest, or the form its button opened, and what the last press came to.
    const row = (at: Row, rest: ReactNode, opened?: ReactNode) => (
        <div data-security-row={at} className="flow-root">
            {form === at && opened ? opened : rest}
            <RowResult msg={msg?.at === at ? msg : null} />
        </div>
    );
    const opener = (at: Row, label: string, variant: 'neutral' | 'danger' = 'neutral', name?: string) => (
        <Button variant={variant} aria-label={name} disabled={busy !== null} onClick={() => open(at)}>{label}</Button>
    );

    return (
        <SettingGroup title={t("Security")}>
            <div ref={card} className="divide-y divide-hairline">
                {!authEnabled ? row('password',
                    <SettingRow
                        id={settingTargetId('password')}
                        label={t("Password")}
                        hint={elsewhere
                            ? t("Set it on the computer Terramentor runs on. A server with no screen: enter the setup code printed in its log.")
                            : t("Optional: a phone connected above needs none. While a password is set, Tailscale alone lets no device in.")}
                        control={opener('password', t("Set a password"))}
                    />,
                    <PasswordForm
                        id={settingTargetId('password')}
                        title={t("Set a password")}
                        hint={elsewhere
                            ? t("Set it on the computer Terramentor runs on. A server with no screen: enter the setup code printed in its log.")
                            : t("At least 10 characters. You'll stay signed in on this device; connected devices are signed out and sign in with it or a new code.")}
                        action={t("Enable password")}
                        busy={busy === 'setup'}
                        disabled={busy !== null}
                        onCancel={() => cancel('password')}
                        onSubmit={doSetup}
                    >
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
                    </PasswordForm>,
                ) : (
                    <>
                        {row('password',
                            <SettingRow
                                id={settingTargetId('password')}
                                label={t("Password")}
                                hint={t("Changing it signs out every other device, connected ones included.")}
                                control={opener('password', t("Change password"))}
                            />,
                            <PasswordForm
                                id={settingTargetId('password')}
                                title={t("Change password")}
                                hint={t("Changing it signs out every other device, connected ones included.")}
                                action={t("Update password")}
                                busy={busy === 'change'}
                                disabled={busy !== null}
                                onCancel={() => cancel('password')}
                                onSubmit={doChange}
                            >
                                <SecretField autoComplete="current-password" label={t("Current password")} value={curPass} onChange={setCurPass} />
                                <SecretField autoComplete="new-password" label={t("New password")} value={changePass} onChange={setChangePass} />
                            </PasswordForm>,
                        )}

                        {row('signout',
                            <SettingRow
                                label={t("Sign out everywhere")}
                                hint={t("Signs out every other device and removes the connected ones, without changing the password.")}
                                control={opener('signout', t("Sign out"))}
                            />,
                            <PasswordForm
                                title={t("Sign out everywhere")}
                                hint={t("Signs out every other device and removes the connected ones, without changing the password.")}
                                action={t("Sign out everywhere")}
                                busy={busy === 'signout'}
                                disabled={busy !== null || !signOutPass}
                                onCancel={() => cancel('signout')}
                                onSubmit={doSignOutEverywhere}
                            >
                                <SecretField autoComplete="current-password" label={t("Current password")} value={signOutPass} onChange={setSignOutPass} />
                            </PasswordForm>,
                        )}

                        {/* Two different questions, so two controls.
                            Regenerate answers "this leaked"; Delete answers
                            "nothing uses one any more", which had no answer
                            at all short of taking the password off the whole
                            app, i.e. removing more security to remove a
                            credential. */}
                        {row('key',
                            <SettingRow
                                id={settingTargetId('api-key')}
                                label={t("API key")}
                                hint={<MarkedText as="code" className="px-1 rounded bg-fill" text={t("For scripts and bots. Send it as {{header}}.", { header: marked('Authorization: Bearer <key>') })} />}
                                control={!apiKey && (
                                    <Button busy={busy === 'regenKey'} disabled={busy !== null} onClick={regenKey}>{t("Generate key")}</Button>
                                )}
                                more={apiKey && (
                                    <>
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
                                                icon={copied ? <Check className="w-4 h-4 text-success" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}
                                            />
                                        </div>
                                        <ActionLine end className="mt-3">
                                            <Button busy={busy === 'regenKey'} disabled={busy !== null} onClick={regenKey} icon={<RefreshCw className="w-4 h-4" aria-hidden="true" />}>
                                                {t("Regenerate key")}
                                            </Button>
                                            <Button variant="danger" busy={busy === 'removeKey'} disabled={busy !== null} onClick={removeKey} icon={<Trash2 className="w-4 h-4" aria-hidden="true" />}>
                                                {t("Delete key")}
                                            </Button>
                                        </ActionLine>
                                    </>
                                )}
                            />,
                        )}

                        {row('disable',
                            <SettingRow
                                label={t("Remove password")}
                                hint={t("Other devices then open the app only if they are connected above.")}
                                // Every connected device above has a Remove too.
                                control={opener('disable', t("Remove"), 'danger', t("Remove password"))}
                            />,
                            <PasswordForm
                                title={t("Remove password")}
                                hint={t("Other devices then open the app only if they are connected above.")}
                                action={t("Remove password")}
                                danger
                                busy={busy === 'disable'}
                                disabled={busy !== null || !disablePass}
                                onCancel={() => cancel('disable')}
                                onSubmit={doDisable}
                            >
                                <SecretField autoComplete="current-password" label={t("Current password")} value={disablePass} onChange={setDisablePass} />
                            </PasswordForm>,
                        )}
                    </>
                )}
            </div>
        </SettingGroup>
    );
}

/** The rows of the card. */
type Row = 'password' | 'signout' | 'key' | 'disable';
