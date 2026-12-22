import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { phoneApp, phoneErrorCode } from '../../phoneApp';
import { Button } from '../ui/Button';

/**
 * The phone app before anyone is signed in, and after the site ended the
 * session (`ended`). Signing in happens in the phone's browser; the app reloads
 * the page when it is done, so this screen only starts it. The button stays
 * pressable meanwhile: whoever closed the browser half way presses it again.
 */
export default function PhoneStart({ ended }: { ended: boolean }) {
    const { t } = useTranslation();
    const [step, setStep] = useState<'rest' | 'starting' | 'waiting'>('rest');
    const [error, setError] = useState('');

    const signIn = async () => {
        setStep('starting');
        setError('');
        try {
            const started = (await phoneApp()?.signIn())?.started;
            if (!started) throw new Error('not started');
            setStep('waiting');
        } catch (e) {
            setStep('rest');
            setError(phoneErrorCode(e) === 'offline'
                ? t("The app could not reach the site. Check the connection and try again.")
                : t("The sign-in could not be started. Try again."));
        }
    };

    return (
        <main className="min-h-screen flex items-center justify-center bg-slate-100 dark:bg-slate-900 safe-px-4 safe-py-8">
            <div className="w-full max-w-sm text-center">
                <h1 className="text-2xl font-semibold text-slate-900 dark:text-white">Terramentor</h1>
                <p className="mt-2 mb-6 text-slate-600 dark:text-slate-300">
                    {ended ? t("You were signed out. Sign in again to open your courses.") : t("Sign in to open your courses.")}
                </p>
                <Button variant="primary" size="lg" block busy={step === 'starting'} onClick={() => void signIn()}>
                    {t("Sign in")}
                </Button>
                {error && <p role="alert" className="mt-4 text-sm text-red-600 dark:text-red-400">{error}</p>}
                <p role="status" className="mt-4 text-sm text-slate-600 dark:text-slate-300">
                    {step === 'waiting' ? t("Finish signing in in the browser. Your courses then open here.") : ''}
                </p>
            </div>
        </main>
    );
}
