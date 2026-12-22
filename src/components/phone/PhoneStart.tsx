import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { onSignInEnded, phoneApp, phoneErrorCode, type PhoneErrorCode } from '../../phoneApp';
import { useStore } from '../../store';
import { BrandMark } from '../BrandMark';
import { Button } from '../ui/Button';

/**
 * The phone app before anyone is signed in, and after the site ended the
 * session (`ended`). Signing in happens in the phone's browser, on a page that
 * also makes a new account; the app reloads the page when it is done, so this
 * screen only starts it. The button stays pressable meanwhile: whoever closed
 * the browser half way presses it again.
 */
export default function PhoneStart({ ended }: { ended: boolean }) {
    const { t } = useTranslation();
    const detailed = useStore(s => s.appIcon.style === 'full');
    const [step, setStep] = useState<'rest' | 'starting' | 'waiting'>('rest');
    const [error, setError] = useState<PhoneErrorCode | null>(null);

    const over = (code: PhoneErrorCode) => {
        setStep('rest');
        // `denied`: the person closed the browser, so nothing went wrong.
        setError(code === 'denied' ? null : code);
    };
    useEffect(() => onSignInEnded(over), []);

    const signIn = async () => {
        setStep('starting');
        setError(null);
        try {
            const started = (await phoneApp()?.signIn())?.started;
            if (!started) throw new Error('not started');
            setStep('waiting');
        } catch (e) {
            over(phoneErrorCode(e));
        }
    };

    const waiting = step === 'waiting';
    return (
        // Japanese has no spaces to wrap at: a browser that knows its phrases splits no word.
        <main className="h-dvh overflow-y-auto bg-slate-100 dark:bg-slate-900 [&:lang(ja)]:[word-break:auto-phrase]">
            <div className="mx-auto flex min-h-full max-w-sm flex-col text-center safe-px-6 safe-py-6">
                <div className="my-auto py-6">
                    <BrandMark grid={detailed} className="mx-auto h-[min(6rem,12dvh)] w-[min(6rem,12dvh)] text-slate-900 dark:text-white" />
                    <h1 dir="ltr" translate="no" className="mt-6 text-3xl tracking-tight text-slate-900 dark:text-white">
                        <span className="font-semibold">Terra</span>mentor
                    </h1>
                    <p className="mt-2 text-balance text-lg text-slate-600 dark:text-slate-300">
                        {ended ? t("You were signed out. Sign in again to open your courses.") : t("Learn anything, from scratch to proven mastery.")}
                    </p>
                </div>
                {/* Room for three lines, so what is said here never moves the screen. */}
                <div className="flex min-h-[4.5rem] flex-col justify-end text-balance text-base text-slate-600 dark:text-slate-300">
                    {error && (
                        <p role="alert" className="text-red-700 dark:text-red-300">
                            {error === 'offline' ? t("The app could not reach the site. Check the connection and try again.")
                                : error === 'no_app' ? t("Signing in needs a web browser on this phone.")
                                : t("The sign-in did not finish. Try again.")}
                        </p>
                    )}
                    <p role="status">{waiting ? t("Finish in the browser. Your courses then open here.") : ''}</p>
                    {step === 'rest' && !error && !ended && <p>{t("New here? Create your account on the page that opens.")}</p>}
                </div>
                <Button variant="primary" size="lg" block wrap busy={step === 'starting'} onClick={() => void signIn()} className="mt-4">
                    {waiting ? t("Open the browser again") : t("Sign in")}
                </Button>
            </div>
        </main>
    );
}
