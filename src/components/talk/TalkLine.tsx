import { useEffect, useLayoutEffect, useState } from 'react';
import { create } from 'zustand';
import { useTranslation } from 'react-i18next';
import { Loader2, MessageSquare, Mic, MicOff, Pause } from 'lucide-react';
import { Button, IconButton } from '../ui/Button';
import { useStudyClock } from '../../hooks/useStudyClock';
import { useStore } from '../../store';
import { endTalk, pauseTalk, resumeTalk, useTalk } from './talk';
import LostWords from './LostWords';
import { useUsd } from '../live/PastSessions';
import { useTalkWords } from './useTalkWords';

/** Full-window screens drawing the line themselves: the page under them leaves it out. */
const useCovered = create<{ by: number }>(() => ({ by: 0 }));

/**
 * The line itself, for a screen that covers the page and its header (a phone's
 * topic, a card review): the microphone is never on without a word of it.
 * `canOpen` is false over a screen that covers the assistant too: an open one
 * is then out of sight, and opening it would show nothing.
 */
export function TalkLineOverPage({ canOpen = true }: { canOpen?: boolean }) {
    useLayoutEffect(() => {
        useCovered.setState(s => ({ by: s.by + 1 }));
        return () => useCovered.setState(s => ({ by: s.by - 1 }));
    }, []);
    return <Line canOpen={canOpen} />;
}

/**
 * One line under the page's header while a talk goes on with the assistant
 * closed: the microphone may be on, so every screen says so and can pause it.
 * An exam or a check of what you know has no tutor in it: starting one pauses
 * the talk. Always mounted, so it also claims the study clock for the topic talked about.
 */
export default function TalkLine() {
    const phase = useTalk(s => s.phase);
    const nodeId = useTalk(s => s.nodeId);
    const tested = useStore(s => s.examFocus || s.masteryGate.isOpen || s.placement.isOpen);
    const covered = useCovered(s => s.by > 0);

    useStudyClock(nodeId === null ? null : { nodeId, activity: 'questions' }, { enabled: phase === 'live' && nodeId !== null, layer: 'session' });
    useEffect(() => { if (tested && phase === 'live') void pauseTalk(); }, [tested, phase]);
    return covered ? null : <Line />;
}

function Line({ canOpen = true }: { canOpen?: boolean }) {
    const { t } = useTranslation();
    const phase = useTalk(s => s.phase);
    const title = useTalk(s => s.title);
    const why = useTalk(s => s.why);
    const panelOpen = useStore(s => s.assistantOpen);
    const examFocus = useStore(s => s.examFocus);
    const openAssistant = useStore(s => s.openAssistant);
    const { head } = useTalkWords();
    const usd = useUsd();
    const spent = useTalk(s => s.usd);
    const heard = useTalk(s => s.phase === 'live' && s.mic && s.linkUp);
    const mic = useTalk(s => s.mic);
    const lost = useTalk(s => s.lost.length > 0);
    const [busy, setBusy] = useState(false);

    if ((phase === 'idle' && !lost) || (panelOpen && canOpen) || examFocus) return null;
    const open = canOpen && <IconButton size="sm" variant="quiet" onClick={() => openAssistant()} label={t("Open the talk")} icon={<MessageSquare className="h-4 w-4" aria-hidden="true" />} />;
    // Ended from here, with the assistant closed: what was lost is said here too, until it is put away.
    if (phase === 'idle') {
        return (
            <div data-talk-line="lost" className="shrink-0 border-b border-line bg-inset safe-px-3 py-2">
                <LostWords>{open}</LostWords>
            </div>
        );
    }
    const live = phase === 'live';
    return (
        <div data-talk-line={phase} className="shrink-0 border-b border-line bg-inset [container-type:inline-size]">
            <div className="flex flex-wrap items-center gap-2 safe-px-3 py-2 text-help text-normal [@container_(min-width:40rem)]:gap-3 [@container_(min-width:40rem)]:safe-px-4">
                {/* The microphone as the talk's own bar draws it: filled while it hears you. */}
                <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full ${heard ? 'bg-accent text-on-accent' : 'bg-fill text-secondary'}`} aria-hidden="true">
                    {phase === 'starting' ? <Loader2 className="h-4 w-4 motion-on:animate-spin" /> : !live ? <Pause className="h-4 w-4" /> : mic ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
                </span>
                <div className="min-w-0 flex-1 basis-24">
                    {/* Why it paused is read in full; a running talk keeps one height. */}
                    <p role="status" className={`${live ? 'truncate' : 'break-words'} font-medium text-strong`}>{head}</p>
                    <p className="truncate text-xs text-secondary"><bdi className="tabular-nums">{usd(spent)}</bdi> · Google Gemini{title && <> · <bdi>{title}</bdi></>}</p>
                </div>
                <div className="ms-auto flex shrink-0 gap-2">
                    {live && <Button size="sm" variant="neutral" onClick={() => void pauseTalk()}>{t("Pause")}</Button>}
                    {/* Past the limit the choice is made where the cost stands. */}
                    {phase === 'paused' && why !== 'limit' && (
                        <Button size="sm" variant="neutral" busy={busy} onClick={async () => { setBusy(true); await resumeTalk(); setBusy(false); }}>{t("Resume")}</Button>
                    )}
                    <Button size="sm" variant="neutral" onClick={() => void endTalk()}>
                        {phase === 'starting' ? t("Cancel") : <>
                            <span className="[@container_(min-width:40rem)]:hidden" aria-hidden="true">{t("End")}</span>
                            <span className="[@container_not_(min-width:40rem)]:sr-only">{t("End the talk")}</span>
                        </>}
                    </Button>
                    {open}
                </div>
            </div>
        </div>
    );
}
