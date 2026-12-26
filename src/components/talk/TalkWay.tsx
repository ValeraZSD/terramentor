import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from '../ui/Button';
import { PanelPopover } from '../ui/Popover';
import type { ControlSize } from '../ui/vocabulary';
import { useStore } from '../../store';
import { useUsd } from '../live/PastSessions';
import { endTalk, pauseTalk, resumeTalk, useTalk } from './talk';
import TalkOrb, { TalkEdge } from './TalkOrb';
import { usePhoneNav } from '../../hooks/usePhoneNav';
import { useTalkWords } from './useTalkWords';

/** A talk goes on and the assistant that shows it is closed: the assistant's button shows it instead. */
export function useTalkAway(): boolean {
    const on = useTalk(s => s.phase !== 'idle');
    return useStore(s => !s.assistantOpen) && on;
}

/** The topic the talk began on, and nothing while the learner is on another one or on another card of the feed: the tutor goes along with them. */
export function useTalkTopic(): string {
    const at = useStore(s => s.selectedNodeId);
    const card = useStore(s => s.feedFocusItemId);
    return useTalk(s => (at === s.nodeId || (at === null && (card === null || card === s.feedItemId)) ? s.title : ''));
}

/** The name of a button that leads back to the talk, and what its tooltip adds: the cost so far and the topic. */
export function useTalkWayName(): { label: string; title: string } {
    const { t } = useTranslation();
    const { head } = useTalkWords();
    const usd = useUsd();
    const spent = useTalk(s => s.usd);
    const title = useTalkTopic();
    return {
        label: t("Assistant, {{state}}. Open the talk", { state: head.replace(/[.…。]+$/, '') }),
        title: [head, usd(spent), title].filter(Boolean).join(' · '),
    };
}

/**
 * The orb as a button of its own, on a screen that covers the bar with the
 * assistant's place: the full-screen map, a phone's header while the keyboard
 * hides the bar. It leads back to the talk.
 */
export default function TalkWay({ size = 'sm', className }: { size?: ControlSize; className?: string }) {
    const openAssistant = useStore(s => s.openAssistant);
    const away = useTalkAway();
    const { label, title } = useTalkWayName();
    if (!away) return null;
    return <IconButton data-talk-way="" size={size} round label={label} title={title} aria-haspopup="dialog" onClick={() => openAssistant()} className={className} icon={<TalkOrb size={size === 'lg' ? 2.25 : 1.75} place="way" />} />;
}

/** The bar's moving edge for a page that lies over it (a phone's topic, which ends right above the bar). */
export function TalkEdgeOverPage() {
    const away = useTalkAway();
    return usePhoneNav() && away ? <TalkEdge side="top" over /> : null;
}

/**
 * The same orb over a screen that covers the assistant too (a card review, a
 * drill): opening the assistant would show nothing there, so the press opens a
 * small panel with what the talk is doing, its cost and its two ways out.
 */
export function TalkWayHere({ className }: { className?: string }) {
    const { t } = useTranslation();
    const usd = useUsd();
    const { label } = useTalkWayName();
    const { head } = useTalkWords();
    const phase = useTalk(s => s.phase);
    const why = useTalk(s => s.why);
    const spent = useTalk(s => s.usd);
    const topic = useTalkTopic();
    const anchor = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    if (phase === 'idle') return null;
    const ACTION = { variant: 'neutral', className: 'flex-1' } as const;
    return (
        <>
            <IconButton ref={anchor} data-talk-way="here" size="sm" round label={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(o => !o)} className={className} icon={<TalkOrb size={1.75} place="way" />} />
            <PanelPopover open={open} onClose={() => setOpen(false)} anchorRef={anchor} label={t("Talk with the tutor")} align="end" width="w-72" className="space-y-3">
                <div>
                    <p className="text-body font-semibold text-strong">{head}</p>
                    <p className="text-help text-secondary"><bdi className="tabular-nums">{usd(spent)}</bdi>{topic && <> · <bdi>{topic}</bdi></>}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    {phase === 'live' && <Button {...ACTION} onClick={() => void pauseTalk()}>{t("Pause")}</Button>}
                    {/* Past the limit the choice is made where the cost stands, in the assistant. */}
                    {phase === 'paused' && why !== 'limit' && <Button {...ACTION} busy={busy} onClick={async () => { setBusy(true); await resumeTalk(); setBusy(false); }}>{t("Resume")}</Button>}
                    <Button {...ACTION} onClick={() => { setOpen(false); void endTalk(); }}>{phase === 'starting' ? t("Cancel") : t("End the talk")}</Button>
                </div>
            </PanelPopover>
        </>
    );
}
