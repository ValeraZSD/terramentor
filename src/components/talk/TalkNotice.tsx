import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CircleCheck, X } from 'lucide-react';
import ActionLine from '../ui/ActionLine';
import { Button, IconButton } from '../ui/Button';
import { useAppNavigate } from '../../hooks/useAppNavigate';
import { useUsd } from '../live/PastSessions';
import { clearTalkNotice, retryTalk, switchMic, takeOverTalk, useTalk } from './talk';
import { useTalkLength } from './useTalkWords';

/** Reasons only Settings can put right. */
const IN_SETTINGS = new Set(['labs-off', 'no-key', 'key']);

/**
 * What stands above the bar or the message box once something has to be said
 * about a talk: why it could not start or lost the microphone, with the press
 * that puts it right; or, after it ended, how long it was and what it cost.
 */
export default function TalkNotice({ onLeave }: { onLeave: () => void }) {
    const { t } = useTranslation();
    const usd = useUsd();
    const length = useTalkLength();
    const navigate = useAppNavigate();
    const problem = useTalk(s => s.problem);
    const over = useTalk(s => s.over);
    const phase = useTalk(s => s.phase);
    const lost = useTalk(s => s.lost.length > 0);
    const [busy, setBusy] = useState(false);

    // A talk ended before it was heard has no length and no cost worth a line.
    const sum = over && over.liveMs > 0 ? t("You talked for {{length}}. It cost about {{cost}}.", { length: length(over.liveMs), cost: usd(over.usd) }) : '';
    if (problem) {
        const running = phase !== 'idle';
        const reason = problem.kind === 'server' ? problem.reason : undefined;
        const text = problem.kind === 'mic-blocked'
            ? t("The microphone is blocked. Allow it for this page in the browser's address bar, or in your device's privacy settings, then try again.")
            : problem.kind === 'mic-missing'
                ? t("No working microphone was found. Connect one, then try again.")
                : problem.kind === 'mic-address'
                    ? t("The browser gives the microphone only to a secure address. Open Terramentor on this computer, or over https.")
                    : ('text' in problem && problem.text)
                        || (reason === 'key' && t("Gemini refused the key. Check it in Settings, under AI & Models."))
                        || (reason === 'quota' && t("The Gemini key has run out of quota or credit. Wait a minute and try again, or add credit to it in Google AI Studio."))
                        || t("The talk could not start. Try again in a moment.");
        const again = async () => {
            setBusy(true);
            if (reason === 'busy') await takeOverTalk();
            else if (running) switchMic(true);
            else retryTalk();
            setBusy(false);
        };
        const press = problem.kind === 'mic-address' || (running && problem.kind === 'server') ? null
            : IN_SETTINGS.has(reason ?? '') ? <Button size="sm" variant="neutral" onClick={() => { clearTalkNotice(); navigate('/settings#ai'); onLeave(); }}>{t("Open Settings → AI & Models")}</Button>
                : <Button size="sm" variant="neutral" busy={busy} onClick={() => void again()}>{reason === 'busy' ? t("End it and talk here") : t("Try again")}</Button>;
        return (
            <div role="alert" data-talk-notice={reason ?? problem.kind} className="space-y-2 rounded-lg bg-warning-soft px-3 py-2">
                <div className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                    <p className="min-w-0 flex-1 text-help text-normal">{[text, !running && sum].filter(Boolean).join(' ')}</p>
                    <IconButton size="sm" onClick={clearTalkNotice} label={t("Dismiss")} tooltip={false} icon={<X className="h-4 w-4" />} />
                </div>
                {press && <ActionLine>{press}</ActionLine>}
            </div>
        );
    }

    if (!over || phase !== 'idle') return null;
    const why = over.why === 'page-gone' ? t("The talk ended because this page lost its connection to it.")
        : over.why === 'engine' || over.why === 'engine-error' ? t("Google's voice service ended the talk.")
            : over.why === 'elsewhere' ? t("The talk was ended from another window or device.")
                : over.why === 'labs-off' ? t("The talk ended because it was switched off in Settings.")
                    : over.why === 'shutdown' ? t("The talk ended because Terramentor was closed.")
                        : '';
    if (!why && !sum) return null;
    return (
        <div role="status" data-talk-notice="over" className="flex items-center gap-2 rounded-lg bg-inset px-3 py-2">
            {/* No tick beside words that were lost. */}
            {!lost && <CircleCheck className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />}
            <p className="min-w-0 flex-1 text-help text-secondary">{[why, sum].filter(Boolean).join(' ')}</p>
            <IconButton size="sm" onClick={clearTalkNotice} label={t("Dismiss")} tooltip={false} icon={<X className="h-4 w-4" />} />
        </div>
    );
}
