import { FormEvent, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from './Modal';
import { Button } from './ui/Button';
import { Field, PasswordInput } from './ui/Field';
import { KeyRound } from 'lucide-react';
import { api, setReauthHandler, type ReauthAnswer } from '../api';
import { uiLocale } from '../utils/locale';

// With a password set, the server keeps a change to an AI key, or to where the
// app sends its requests, behind the password typed again within the last few
// minutes (server/reauth.js). Such a write comes back refused with
// `reauthRequired`; `request()` in api.ts then asks here, and on a right answer
// sends the same write again. So every screen that saves a key (Settings, the
// connection dialog, the welcome) gets this one dialog without a line of its own.

let asking: Promise<ReauthAnswer> | null = null;
let answer: ((result: ReauthAnswer) => void) | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());

/** Open the dialog, or join the one already open: writes refused together share one answer. */
function askForPassword(): Promise<ReauthAnswer> {
    if (!asking) {
        asking = new Promise<ReauthAnswer>(resolve => { answer = resolve; });
        emit();
    }
    return asking;
}

function settle(result: ReauthAnswer, question: Promise<ReauthAnswer> | null = asking) {
    // An answer that arrives after its dialog was cancelled must not settle the next one.
    if (question === null || question !== asking) return;
    const resolve = answer;
    asking = null;
    answer = null;
    emit();
    resolve?.(result);
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const isOpen = () => asking !== null;

export default function PasswordAgainDialog() {
    const { t } = useTranslation();
    const open = useSyncExternalStore(subscribe, isOpen);
    const [password, setPassword] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    // After too many wrong answers the sign-in throttle refuses every try
    // until this moment, the right password included, so Confirm waits too.
    const [lockedUntil, setLockedUntil] = useState(0);
    const field = useRef<HTMLInputElement>(null);
    // Bumped by each refused answer: focus goes back to the field once it is enabled again.
    const [refused, setRefused] = useState(0);
    useEffect(() => { if (refused) field.current?.focus(); }, [refused]);
    const formId = useId();

    useEffect(() => {
        setReauthHandler(askForPassword);
        return () => {
            setReauthHandler(null);
            // A dialog taken away mid-question answers "no": the write it held is not sent.
            if (asking) settle('gone');
        };
    }, []);

    // A fresh field each time it opens.
    useEffect(() => {
        if (open) { setPassword(''); setError(null); setBusy(false); setLockedUntil(0); }
    }, [open]);

    useEffect(() => {
        if (!lockedUntil) return;
        const id = setTimeout(() => { setLockedUntil(0); setError(null); }, Math.max(0, lockedUntil - Date.now()));
        return () => clearTimeout(id);
    }, [lockedUntil]);
    const locked = lockedUntil > 0;

    // Cancel stays live during the check: the write is simply not sent, and a
    // confirmation that lands afterwards only opens the window.
    const cancel = () => settle('cancelled');

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (!password || busy || locked) return;
        const question = asking;
        setBusy(true);
        setError(null);
        try {
            await api.confirmPassword(password);
            setPassword('');
            // The window belongs to the sign-in, not to the question: if this one
            // was cancelled and another opened meanwhile, that one is answered too.
            settle('confirmed');
        } catch (err: any) {
            if (question !== asking) return;
            const wait = Number(err?.data?.retryAfter);
            // A lockout names the time; a "busy, try again in a moment" (a second or two) keeps the server's sentence.
            if (err?.status === 429 && wait >= 30) {
                const until = Date.now() + wait * 1000;
                const time = new Date(until).toLocaleTimeString(uiLocale(), { hour: 'numeric', minute: '2-digit' })
                    .replace(/\s/g, String.fromCharCode(0xa0)); // "1:21 PM" never splits across lines
                setLockedUntil(until);
                setError(t("Too many tries. Try again at {{time}}.", { time }));
            } else {
                setError(err?.message || t("Password is incorrect"));
            }
            // A wrong answer is retyped, not edited: the field is emptied and focused.
            setPassword('');
            setRefused(n => n + 1);
        } finally {
            // Unless another question's own check has taken the dialog over.
            if (asking === null || asking === question) setBusy(false);
        }
    };

    return (
        <Modal
            isOpen={open}
            onClose={cancel}
            title={t("Confirm it's you")}
            maxWidth="max-w-md"
            layer="z-[110]"
            footer={(
                <div className="flex flex-wrap gap-2 ms-auto">
                    <Button variant="quiet" onClick={cancel}>{t("Cancel")}</Button>
                    {/* The icon is what busy swaps for its spinner, so the button keeps its width. */}
                    <Button type="submit" form={formId} variant="primary" icon={<KeyRound className="w-4 h-4" aria-hidden="true" />} busy={busy} disabled={!password || locked}>
                        {t("Confirm")}
                    </Button>
                </div>
            )}
        >
            <form id={formId} onSubmit={submit} className="space-y-4">
                <p className="text-sm text-slate-600 dark:text-slate-300">
                    {t("Changing an AI key or a connection needs your password, so no one else using this browser can send your notes somewhere else. You won't be asked again for five minutes.")}
                </p>
                <div>
                    <Field label={t("Password")}>
                        {id => (
                            <PasswordInput
                                id={id}
                                ref={field}
                                autoFocus
                                autoComplete="current-password"
                                value={password}
                                onChange={e => { setPassword(e.target.value); if (!locked) setError(null); }}
                                disabled={busy}
                                aria-invalid={error ? true : undefined}
                                aria-describedby={error ? `${formId}-error` : undefined}
                            />
                        )}
                    </Field>
                    {/* The line is there before any error, so a wrong answer does not grow the dialog. */}
                    <p id={`${formId}-error`} role="alert" className="mt-1.5 min-h-5 text-sm text-red-600 dark:text-red-400">{error}</p>
                </div>
            </form>
        </Modal>
    );
}
