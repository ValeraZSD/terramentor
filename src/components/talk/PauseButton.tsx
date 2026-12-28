import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';
import type { ControlSize } from '../ui/vocabulary';
import { useUsd } from '../live/PastSessions';
import { pauseTalk, resumeTalk, useTalk } from './talk';

/**
 * Pause, Resume and going on past the limit are one button, so a keyboard keeps its place. While it
 * waits it is switched off, which lets go of the focus: it is given back after.
 */
export default function PauseButton({ size, className }: { size?: ControlSize; className?: string }) {
    const { t } = useTranslation();
    const usd = useUsd();
    const live = useTalk(s => s.phase === 'live');
    const atLimit = useTalk(s => s.why === 'limit');
    const moreUsd = useTalk(s => s.moreUsd);
    const [resuming, setResuming] = useState(false);
    const way = useRef<HTMLButtonElement>(null);
    const focused = useRef(false);
    const goOn = async () => { focused.current = document.activeElement === way.current; setResuming(true); await resumeTalk(); setResuming(false); };
    useEffect(() => {
        if (resuming) return;
        // Let go of, focus is nowhere, or on the panel that keeps it.
        if (focused.current && (document.activeElement === document.body || document.activeElement?.contains(way.current))) way.current?.focus();
        focused.current = false;
    }, [resuming]);
    return (
        // More money is never the button that looks like the way on.
        <Button ref={way} size={size} className={className} variant={live || atLimit ? 'neutral' : 'primary'} busy={resuming && !live} onClick={() => void (live ? pauseTalk() : goOn())}>
            {live ? t("Pause") : atLimit ? t("Go on for {{amount}} more", { amount: usd(moreUsd) }) : t("Resume")}
        </Button>
    );
}
