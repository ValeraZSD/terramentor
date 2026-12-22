import { useRef, useState } from 'react';
import { useAppNavigate } from '../hooks/useAppNavigate';
import { ExternalLink } from 'lucide-react';
import { connectOpenRouter } from '../utils/openRouterConnect';
import { useRowOrStack } from '../hooks/useRowOrStack';
import { phoneApp } from '../phoneApp';
import { useStore } from '../store';
import { Button } from './ui/Button';
import { useTranslation } from 'react-i18next';

/**
 * The way in for a library with no model connected (`describeAIUnavailable`
 * says `connect`): OpenRouter in one press, and Settings for every other way.
 * One component so the home card and the assistant offer the same two buttons
 * with the same words. `onLeave` runs before Settings opens, for a surface that
 * would otherwise stay on top of it (the assistant as an overlay).
 *
 * `onChatbot` adds the way that needs no model at all, a course another chatbot
 * writes, as a third button of the same group (the New course form).
 *
 * Both connect buttons leave the page they are on (Settings, or OpenRouter's
 * own page). `confirmLeave` is asked first by a surface holding work it would
 * lose (a form with typed text): answered false, the press does nothing.
 *
 * In the phone app OpenRouter is connected on the website: a line says so, and
 * the first button opens it in the browser, with this page left as it is.
 */
export default function ConnectAIActions({ returnTo, onLeave, onChatbot, confirmLeave }: {
    /** Where OpenRouter's sign-in comes back to. */
    returnTo: string;
    onLeave?: () => void;
    onChatbot?: () => void;
    confirmLeave?: () => Promise<boolean>;
}) {
    const { t } = useTranslation();
    const navigate = useAppNavigate();
    const [connecting, setConnecting] = useState(false);
    const addToast = useStore(s => s.addToast);
    const inPhone = !!phoneApp();
    const connectLabel = inPhone ? t("Open the website") : t("Connect OpenRouter");

    const toSettings = () => { onLeave?.(); navigate('/settings#ai'); };
    const settings = async () => { if (!confirmLeave || await confirmLeave()) toSettings(); };
    const connect = async () => {
        if (inPhone) {
            try { await connectOpenRouter(returnTo); } catch (e) { addToast('error', (e as Error).message); }
            return;
        }
        if (confirmLeave && !(await confirmLeave())) return;
        setConnecting(true);
        // Already agreed to leave: a start that failed goes to Settings without asking again.
        try { await connectOpenRouter(returnTo); } catch { setConnecting(false); toSettings(); }
    };

    // One row when the buttons fit the group's own width, else one even stack
    // (`useRowOrStack`).
    const rowRef = useRef<HTMLDivElement>(null);
    const stacked = useRowOrStack(rowRef, [connectLabel, t("Other ways"), onChatbot ? t("Use your chatbot") : '']);

    // Beside the chatbot button "Other ways" is one of two alternatives, so
    // both are outlined, and in a stack every button is framed (a quiet one
    // there reads as a line of text); beside the primary alone in a row it
    // stays quiet.
    const alternative = onChatbot || stacked ? 'neutral' : 'quiet';
    const buttons = (
        <div ref={rowRef} className={stacked ? 'flex flex-col gap-2' : 'flex flex-wrap items-center gap-2'}>
            {/* The arrow trails: it says the button leaves the app, so it is
                not an icon its neighbour must match. */}
            <Button
                variant="primary"
                block={stacked}
                busy={connecting}
                onClick={() => void connect()}
                trailing={<ExternalLink className="w-4 h-4" aria-hidden="true" />}
            >
                {connectLabel}
            </Button>
            <Button variant={alternative} block={stacked} onClick={() => void settings()}>
                {t("Other ways")}
            </Button>
            {onChatbot && (
                <Button variant="neutral" block={stacked} onClick={onChatbot}>
                    {t("Use your chatbot")}
                </Button>
            )}
        </div>
    );
    if (!inPhone) return buttons;
    return (
        <div className="space-y-2">
            <p className="text-sm text-slate-600 dark:text-slate-300">{t("OpenRouter is connected on the website, not in the app.")}</p>
            {buttons}
        </div>
    );
}
