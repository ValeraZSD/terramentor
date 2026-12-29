import { useEffect, useRef, useState } from 'react';
import { Loader2, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { connectOpenRouter, takeOpenRouterReturnPath } from '../../utils/openRouterConnect';
import { Button } from '../ui/Button';
import { failureText } from '../../utils/failureText';

/**
 * Where openrouter.ai sends the browser back to (`/connect/openrouter?code=…&state=…`).
 *
 * It hands the code to the server, which trades it for a key and saves it, and
 * then RELOADS onto the page the learner left — a reload rather than a route
 * change, so every panel that read the old provider reads the new one. The
 * code is single-use, so the exchange runs once even under StrictMode's double
 * effect.
 */
export default function OpenRouterReturn() {
    const { t } = useTranslation();
    const [returnTo] = useState(takeOpenRouterReturnPath);
    const [error, setError] = useState<string | null>(null);
    const [retrying, setRetrying] = useState(false);
    const started = useRef(false);

    useEffect(() => {
        if (started.current) return;
        started.current = true;
        const query = new URLSearchParams(window.location.search);
        const code = query.get('code');
        if (!code) {
            setError(t("OpenRouter sent no code back, so no key was made. The sign-in may have been cancelled."));
            return;
        }
        // The `state` the server made when Connect was pressed, handed back
        // by openrouter.ai; the server refuses a code that comes without it.
        api.finishOpenRouterConnect(code, query.get('state') || '')
            .then(() => window.location.replace(returnTo))
            .catch((e: any) => setError(failureText(e, t("Could not connect OpenRouter"))));
    }, [returnTo, t]);

    return (
        <div className="min-h-screen flex items-center justify-center bg-slate-100 dark:bg-slate-900 safe-px-4 safe-py-0">
            <div className="w-full max-w-sm bg-white dark:bg-slate-800 rounded-2xl shadow-xl p-8 text-center">
                {error ? (
                    <>
                        <TriangleAlert className="w-7 h-7 mx-auto mb-3 text-amber-500" aria-hidden="true" />
                        <h1 className="text-lg font-semibold text-slate-900 dark:text-white">{t("OpenRouter is not connected")}</h1>
                        <p role="alert" className="mt-2 text-sm text-slate-600 dark:text-slate-300 break-words">{error}</p>
                        <div className="mt-5 flex flex-wrap justify-center gap-2">
                            <Button
                                variant="primary"
                                busy={retrying}
                                onClick={() => {
                                    setRetrying(true);
                                    connectOpenRouter(returnTo).catch((e: any) => { setRetrying(false); setError(failureText(e, t("Could not connect OpenRouter"))); });
                                }}
                            >
                                {t("Try again")}
                            </Button>
                            <Button variant="neutral" onClick={() => window.location.replace(returnTo)}>{t("Go back")}</Button>
                        </div>
                    </>
                ) : (
                    <p className="flex items-center justify-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> {t("Connecting OpenRouter…")}
                    </p>
                )}
            </div>
        </div>
    );
}
