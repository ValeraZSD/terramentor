import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, X } from 'lucide-react';
import CopyButton from '../CopyButton';
import { IconButton } from '../ui/Button';
import { useStore } from '../../store';
import { clearLostWords, useTalk } from './talk';

/**
 * Says that the last words of a talk were lost, with the press that copies them.
 * Only its own Dismiss puts it away: trying again, a message sent and the other
 * notices leave the words where they can still be copied.
 */
export default function LostWords({ className = '', children }: { className?: string; children?: ReactNode }) {
    const { t } = useTranslation();
    const lost = useTalk(s => s.lost);
    const addToast = useStore(s => s.addToast);
    if (!lost.length) return null;
    const text = lost.map(turn => `${turn.role === 'user' ? t("You said:") : t("Assistant said:")} ${turn.text}`).join('\n\n');
    return (
        <div data-lost-words="" className={`flex items-center gap-2 text-help text-normal ${className}`}>
            <AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            <p role="alert" className="min-w-0 flex-1 break-words">{t("The last words could not be saved. Copy them if you need them.")}</p>
            <CopyButton text={text} onFailed={() => addToast('error', t("Could not copy"), t("Your browser blocked clipboard access."))} />
            {children}
            <IconButton size="sm" variant="quiet" onClick={clearLostWords} label={t("Dismiss")} icon={<X className="h-4 w-4" aria-hidden="true" />} />
        </div>
    );
}
