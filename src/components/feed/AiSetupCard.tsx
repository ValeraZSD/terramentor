import { useCallback, useEffect, useState } from 'react';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { Bot, RefreshCw, X } from 'lucide-react';
import { api } from '../../api';
import type { AIStatus } from '../../types';
import { describeAIUnavailable, isAIUsable } from '../../utils/aiStatus';
import { Button, IconButton } from '../ui/Button';
import AIUnavailableNotice from '../AIUnavailableNotice';
import ConnectAIActions from '../ConnectAIActions';
import LineCard from './LineCard';
import { arrivalOf } from './ArrivingCourses';
import { modelSetHere } from '../../refusedSettings';
import { useStore } from '../../store';
import { useTranslation } from 'react-i18next';
import { useSyncState } from '../../hooks/useSyncState';
import { OUR_HOST } from '../../utils/syncHost';

const DISMISS_KEY = 'ai_setup_dismissed';

/**
 * The "no model reachable" state, at the top of the feed.
 *
 * The app is built to be taught by a model: lessons, questions, visuals and the
 * tutor all come from one. A library with none is not a working app minus a
 * feature, it is the course shelf without the teacher, so this card says what
 * is missing and how to get it in one press. What still works without a model
 * (saved lessons, questions and flashcards) is said once, as a fact, not as the
 * headline.
 *
 * It renders only while AI is enabled but unusable (no model chosen, or the
 * endpoint does not answer). Turning AI off in Settings is a decision, not a
 * problem, so that state shows nothing. "Not now" hides it for good on this
 * library (a setting, so the phone agrees with the desktop); a later working
 * endpoint retires it anyway, because the check is live.
 *
 * A library with no model connected gets "Connect OpenRouter" as its one
 * primary action — the same one-press path as the welcome screen, and the same
 * words and buttons the assistant shows (`describeAIUnavailable`). A library
 * whose chosen model has stopped answering is sent to its own settings, where
 * that model is.
 */
export default function AiSetupCard() {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const [status, setStatus] = useState<AIStatus | null | undefined>(undefined);
    const [dismissed, setDismissed] = useState<boolean | null>(null);
    const [checking, setChecking] = useState(false);
    const sync = useSyncState();
    const courses = useStore(s => s.projects.length);

    const check = useCallback(async () => {
        setChecking(true);
        try {
            const s = await api.getAIStatus();
            setStatus(s);
            // Only a library that actually needs the card pays for the second
            // request; a working endpoint never asks whether it was dismissed.
            if (!isAIUsable(s) && s.enabled) {
                const settings = await api.getSettings();
                setDismissed(settings[DISMISS_KEY] === 'true');
            }
        } catch {
            setStatus(null);
        } finally {
            setChecking(false);
        }
    }, []);

    useEffect(() => { void check(); }, [check]);

    if (status === undefined || status === null) return null;   // still checking, or no server
    if (!status.enabled || isAIUsable(status)) return null;
    if (dismissed !== false) return null;
    // While an account's first courses come down, their card says what is happening.
    if (arrivalOf(sync)) return null;

    // The words and the way in come from the one status rule the assistant
    // reads too, so the two never describe the same library differently.
    const info = describeAIUnavailable(status);
    // Paused by the site or the account: nothing to set up here.
    if (info.paused) return <AIUnavailableNotice status={status} />;
    // Nor where the server sets the model: it can only be asked again.
    if (modelSetHere()) return <AIUnavailableNotice status={status} onRetry={() => void check()} />;

    const dismiss = async () => {
        setDismissed(true);
        try { await api.setSetting(DISMISS_KEY, 'true'); } catch { /* cosmetic only */ }
    };

    // Courses that came with an account have their lessons: "connect a model to
    // start learning" over them read as if they had not come. One line then,
    // which also answers why the AI they had online is not here.
    if (info.connect && sync?.connection && courses > 0) return (
        <LineCard icon={<Bot className="w-4 h-4" />} title={t("Your courses are ready to study")} action={t("Connect a model")}
            onAction={() => navigate('/settings#ai')} onDismiss={() => void dismiss()}>
            {sync.connection.host === OUR_HOST
                ? t("To write new lessons on this computer, connect an AI model. The AI in your account works in your browser.")
                : t("To write new lessons on this computer, connect an AI model.")}
        </LineCard>
    );

    return (
        <section
            aria-label={t("Set up AI")}
            className="rounded-2xl border border-amber-300/60 dark:border-amber-500/30 canvas-card-amber overflow-hidden"
        >
            <div className="flex items-start gap-3 px-4 sm:px-5 py-4">
                <span className="p-1.5 rounded-lg bg-amber-100 dark:bg-amber-500/15 shrink-0 mt-0.5">
                    <Bot className="w-4 h-4 text-amber-700 dark:text-amber-300" aria-hidden="true" />
                </span>
                <div className="flex-1 min-w-0">
                    {/* Re-check and dismiss are the card's own chrome, top-right
                        like the Getting started card below it. Four buttons of
                        mixed styles wrapping over two rows read as a toolbar
                        with no order. */}
                    <div className="flex flex-wrap items-start justify-end gap-2">
                        <h2 className="min-w-0 grow basis-24 pt-1 text-sm font-semibold text-slate-900 dark:text-white">
                            {info.headline}
                        </h2>
                        <IconButton
                            size="sm"
                            onClick={() => void check()}
                            busy={checking}
                            label={t("Check again")}
                            icon={<RefreshCw className="w-4 h-4" aria-hidden="true" />}
                            className="-mt-0.5"
                        />
                        <IconButton
                            size="sm"
                            onClick={dismiss}
                            label={t("Not now")}
                            icon={<X className="w-4 h-4" aria-hidden="true" />}
                            className="-mt-0.5 -me-1.5"
                        />
                    </div>
                    <p className="text-sm text-slate-600 dark:text-slate-300 mt-0.5">
                        {info.detail}
                    </p>
                    <p className="text-sm text-slate-600 dark:text-slate-300 mt-2">
                        {t("Until then you can still study what is already saved: lessons, questions and flashcards.")}
                    </p>

                    {/* The text column's own left edge, so the buttons line up
                        with the heading rather than with the icon. */}
                    <div className="mt-3">
                    {info.connect ? (
                        <ConnectAIActions returnTo="/" />
                    ) : (
                        <Button variant="primary" onClick={() => navigate('/settings#ai')}>
                            {t("Set up AI")}
                        </Button>
                    )}
                    </div>
                </div>
            </div>
        </section>
    );
}
