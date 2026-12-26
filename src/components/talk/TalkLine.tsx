import { useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { useTranslation } from 'react-i18next';
import { MessageSquare } from 'lucide-react';
import { IconButton } from '../ui/Button';
import { useStudyClock } from '../../hooks/useStudyClock';
import { useStore } from '../../store';
import { pauseTalk, talkMode, useTalk } from './talk';
import LostWords from './LostWords';
import { useTalkEnd, useTalkWords } from './useTalkWords';

/** Full-window screens drawing the line themselves: the page under them leaves it out. `whole`: those that cover the assistant too. */
const useCovered = create<{ by: number; whole: number }>(() => ({ by: 0, whole: 0 }));

/**
 * The line itself, for a screen that covers the page and its header (a phone's
 * topic, a card review). `canOpen` is false over a screen that covers the
 * assistant too: an open one is then out of sight, and opening it would show nothing.
 */
export function TalkLineOverPage({ canOpen = true }: { canOpen?: boolean }) {
    useLayoutEffect(() => {
        const whole = canOpen ? 0 : 1;
        useCovered.setState(s => ({ by: s.by + 1, whole: s.whole + whole }));
        return () => useCovered.setState(s => ({ by: s.by - 1, whole: s.whole - whole }));
    }, [canOpen]);
    return <Line canOpen={canOpen} />;
}

/**
 * What a talk needs on every page while the assistant is closed. Its picture is
 * on the assistant's own button (TalkOrb); here are its words for a screen
 * reader, and the line under the header with words that could not be saved.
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
    return <><Said />{!covered && <Line />}</>;
}

/**
 * Said aloud with the assistant closed or covered: what the learner has to
 * know, never whose turn it is. Beside the page, not in it: a card review
 * makes the page inert, and nothing in an inert page is read out.
 */
function Said() {
    const { t } = useTranslation();
    const mode = useTalk(talkMode);
    const idle = useTalk(s => s.phase === 'idle');
    const covered = useCovered(s => s.whole > 0);
    const panelOpen = useStore(s => s.assistantOpen) && !covered;
    const { head } = useTalkWords();
    const end = useTalkEnd();
    const news = idle ? end : mode === 'paused' || mode === 'mic-off' || mode === 'reconnecting' ? head : t("The talk goes on.");
    return createPortal(<p role="status" data-talk-said="" className="sr-only">{panelOpen ? '' : news}</p>, document.body);
}

/** Ended with the assistant closed: what was lost is said here too, until it is put away. */
function Line({ canOpen = true }: { canOpen?: boolean }) {
    const { t } = useTranslation();
    const idle = useTalk(s => s.phase === 'idle');
    const lost = useTalk(s => s.lost.length > 0);
    const panelOpen = useStore(s => s.assistantOpen);
    const examFocus = useStore(s => s.examFocus);
    const openAssistant = useStore(s => s.openAssistant);
    if (!idle || !lost || (panelOpen && canOpen) || examFocus) return null;
    return (
        <div data-talk-line="lost" className="shrink-0 border-b border-line">
            <LostWords className="safe-px-3">
                {canOpen && <IconButton size="sm" variant="quiet" onClick={() => openAssistant()} label={t("Open the talk")} icon={<MessageSquare className="h-4 w-4" aria-hidden="true" />} />}
            </LostWords>
        </div>
    );
}
