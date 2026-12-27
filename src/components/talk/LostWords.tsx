import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Check, Copy, X } from 'lucide-react';
import { Button, IconButton } from '../ui/Button';
import { useStore } from '../../store';
import { copyText } from '../../utils/clipboard';
import { clearLostWords, lostShown, useTalk } from './talk';

/**
 * Says that the last words of a talk were lost, and which, with the press that copies them,
 * and that a change the tutor prepared was.
 * Only its own Dismiss puts it away: trying again, a message sent and the other
 * notices leave the words where they can still be copied.
 */
export default function LostWords({ className = '', children }: { className?: string; children?: ReactNode }) {
    const { t } = useTranslation();
    const lost = useTalk(s => s.lost);
    const addToast = useStore(s => s.addToast);
    /** The words that were copied: more of them lost since are not. */
    const [copied, setCopied] = useState('');
    if (!lost.some(lostShown)) return null;
    const words = lost.filter(turn => turn.text.trim());
    const change = lost.some(turn => turn.sure && turn.changes);
    const maybe = !change && lost.some(turn => turn.changes && lostShown(turn));
    const text = words.map(turn => `${turn.role === 'user' ? t("You said:") : t("Assistant said:")} ${turn.text}`).join('\n\n');
    const done = copied === text;
    const copy = async () => {
        if (await copyText(text)) setCopied(text);
        else addToast('error', t("Could not copy"), t("Your browser blocked clipboard access."));
    };
    return (
        <div data-lost-words="" className={`flex flex-wrap items-center gap-x-3 gap-y-1 bg-warning-soft py-2 text-help text-normal ${className}`}>
            <div className="flex min-w-0 flex-1 basis-64 items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                    {change && <p role="alert" className="break-words">{t("A change the tutor prepared could not be saved. Ask for it again.")}</p>}
                    {maybe && <p role="alert" className="break-words">{t("A change the tutor prepared may not have been saved. If it is not in the conversation, ask for it again.")}</p>}
                    {words.length > 0 && <>
                        <p role="alert" className="break-words">{words.every(turn => turn.sure)
                            ? t("The last words could not be saved. Copy them if you need them.")
                            : t("The last words may not have been saved. Copy them if you need them.")}</p>
                        <p dir="auto" className="truncate text-secondary">{words.map(turn => turn.text).join(' · ')}</p>
                    </>}
                </div>
            </div>
            <div className="ms-auto flex shrink-0 items-center gap-1">
                {words.length > 0 && <Button size="sm" variant="neutral" onClick={() => void copy()} icon={done ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}>{done ? t("Copied") : t("Copy")}</Button>}
                {children}
                <IconButton size="sm" variant="quiet" onClick={clearLostWords} label={t("Dismiss")} icon={<X className="h-4 w-4" aria-hidden="true" />} />
            </div>
        </div>
    );
}
