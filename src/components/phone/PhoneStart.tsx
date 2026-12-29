import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { onSignInEnded, phoneApp, phoneErrorCode, type PhoneErrorCode } from '../../phoneApp';
import { useStore } from '../../store';
import { BrandMark } from '../BrandMark';
import { Button } from '../ui/Button';
import { StartPictures } from './StartPictures';

/** What the phone's browser opens on: a new account, or the one a person has. */
type Way = 'new' | 'have';

/**
 * The phone app before anyone is signed in, and after the site ended the
 * session (`ended`). Both ways in happen in the phone's browser; the app
 * reloads the page when one is done, so this screen only starts it. The
 * buttons stay pressable meanwhile: whoever closed the browser half way presses
 * one again. What went wrong, or what to do now, is said where the line about
 * the app stands, so nothing moves.
 */
export default function PhoneStart({ ended }: { ended: boolean }) {
    const { t } = useTranslation();
    const detailed = useStore(s => s.appIcon.style === 'full');
    const [way, setWay] = useState<Way>(ended ? 'have' : 'new');
    const [step, setStep] = useState<'rest' | 'starting' | 'waiting'>('rest');
    const [error, setError] = useState<PhoneErrorCode | null>(null);

    const over = (code: PhoneErrorCode) => {
        setStep('rest');
        // `denied`: the person closed the browser, so nothing went wrong.
        setError(code === 'denied' ? null : code);
    };
    useEffect(() => onSignInEnded(over), []);

    const start = async (by: Way) => {
        setWay(by);
        setStep('starting');
        setError(null);
        try {
            const started = (await phoneApp()?.signIn({ create: by === 'new' }))?.started;
            if (!started) throw new Error('not started');
            setStep('waiting');
        } catch (e) {
            over(phoneErrorCode(e));
        }
    };

    // The screen's heading: what the app is, or after a session's end its name.
    const Name = ended ? 'h1' : 'div';
    const button = (by: Way, primary: boolean, words: string) => (
        <Button variant={primary ? 'primary' : 'neutral'} size="lg" block wrap busy={step === 'starting' && way === by} disabled={step === 'starting' && way !== by} onClick={() => void start(by)}>
            {step === 'waiting' && way === by ? t("Open the browser again") : words}
        </Button>
    );
    return (
        // Japanese has no spaces to wrap at: a browser that knows its phrases splits no word.
        <main className="h-dvh overflow-y-auto bg-canvas [&:lang(ja)]:[word-break:auto-phrase]">
            {/* On its side a phone has the width for two halves and no height for one column. */}
            <div className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-6 text-center safe-px-6 safe-py-6 [@media(max-height:30rem)_and_(orientation:landscape)]:max-w-4xl [@media(max-height:30rem)_and_(orientation:landscape)]:flex-row [@media(max-height:30rem)_and_(orientation:landscape)]:items-center">
                {!ended && <StartPictures className="mx-auto min-h-0 w-full flex-1 basis-0 max-h-[min(24rem,44dvh)] [@media(max-height:30rem)_and_(orientation:landscape)]:max-h-[80dvh]" />}
                <div className="flex min-w-0 flex-col [@media(max-height:30rem)_and_(orientation:landscape)]:flex-1">
                    <Name dir="ltr" translate="no" className="flex items-center justify-center gap-2.5 text-xl tracking-tight text-strong">
                        <BrandMark grid={detailed} className="h-8 w-8 shrink-0" />
                        <span><span className="font-semibold">Terra</span>mentor</span>
                    </Name>
                    {!ended && <h1 className="mt-3 text-balance text-2xl font-semibold tracking-tight text-strong">{t("Your AI tutor for lifelong learning")}</h1>}
                    {/* Room for three lines, so what is said here never moves the buttons. */}
                    <div className="mt-2 min-h-[4.5rem] text-balance text-base text-secondary">
                        {error ? (
                            <p key="error" role="alert" className="text-danger">
                                {error === 'offline' ? t("The app could not reach the site. Check the connection and try again.")
                                    : error === 'no_app' ? t("Signing in needs a web browser on this phone.")
                                    : t("The sign-in did not finish. Try again.")}
                            </p>
                        ) : step !== 'waiting' && (
                            <p key="about">{ended ? t("You were signed out. Sign in again to open your courses.") : t("Say what you want to learn. It writes the course, tests you on each topic and helps you remember it.")}</p>
                        )}
                        <p role="status">{step === 'waiting' ? t("Finish in the browser. Your courses then open here.") : ''}</p>
                    </div>
                    <div className="mt-4 flex flex-col gap-3">
                        {ended ? button('have', true, t("Sign in")) : <>
                            {button('new', true, t("Create an account"))}
                            {button('have', false, t("I already have an account"))}
                        </>}
                    </div>
                </div>
            </div>
        </main>
    );
}
