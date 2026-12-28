import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { useTranslation } from 'react-i18next';
import { ListChecks, MessageSquare, X } from 'lucide-react';
import { Button, IconButton } from '../ui/Button';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { useStudyClock } from '../../hooks/useStudyClock';
import { useStore } from '../../store';
import { learnerPage, onLearnerMove } from '../../utils/learnerPage';
import { clearPrepared, lostShown, pauseTalk, preparedCount, showPrepared, talkMode, talkPageMoved, tellTalkPage, useTalk } from './talk';
import LostWords from './LostWords';
import { place } from './TalkGuide';
import { useTalkEnd, useTalkWords } from './useTalkWords';

/** Full-window screens drawing the line themselves: the page under them leaves it out. `whole`: those that cover the assistant too. */
const useCovered = create<{ by: number; whole: number }>(() => ({ by: 0, whole: 0 }));
/** A screen lies over the assistant: what it shows is not seen. */
export const useAssistantCovered = () => useCovered(s => s.whole > 0);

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
 * reader, and the line under the header with words that could not be saved, or
 * with a change that waits for the learner's press.
 * An exam or a check of what you know has no tutor in it: starting one pauses
 * the talk. Always mounted, so it also claims the study clock for the topic talked about,
 * and tells the tutor of each page the learner goes to.
 */
export default function TalkLine() {
    const phase = useTalk(s => s.phase);
    const nodeId = useTalk(s => s.nodeId);
    const tested = useStore(s => s.examFocus || s.masteryGate.isOpen || s.placement.isOpen);
    const covered = useCovered(s => s.by > 0);

    useStudyClock(nodeId === null ? null : { nodeId, activity: 'questions' }, { enabled: phase === 'live' && nodeId !== null, layer: 'session' });
    useEffect(() => { if (tested && phase === 'live') void pauseTalk(); }, [tested, phase]);
    useEffect(() => { tellTalkPage(learnerPage); return onLearnerMove(() => talkPageMoved()); }, []);
    return <><Said />{!covered && <Line />}</>;
}

/**
 * Said aloud with the assistant closed or covered: what the learner has to
 * know, never whose turn it is. With it open, only a change, whose box its silent
 * log shows to the eye alone: until it is in view, and long enough to be read out. Beside the page, not in it: a
 * card review makes the page inert, and nothing in an inert page is read out.
 */
const TOLD_MS = 5000;
function Said() {
    const { t } = useTranslation();
    const covered = useAssistantCovered();
    const idle = useTalk(s => s.phase === 'idle');
    const prepared = useTalk(s => preparedCount(s) > 0);
    const newest = useTalk(s => Math.max(0, ...s.prepared.map(b => b.id)));
    const waits = usePreparedWords();
    const panelOpen = useStore(s => s.assistantOpen) && !covered;
    const news = useTalkNews();
    const [told, setTold] = useState({ id: 0, words: '' });
    useEffect(() => {
        if (prepared) { setTold({ id: newest, words: waits }); return; }
        const id = setTimeout(() => setTold(was => ({ ...was, words: '' })), TOLD_MS);
        return () => clearTimeout(id);
    }, [prepared, newest, waits]);
    // A new element for each change: the same words put in again would not be read out.
    return createPortal(<p role="status" data-talk-said="" className="sr-only"><span key={prepared ? newest : told.id}>{panelOpen ? (prepared ? waits : told.words) : prepared ? [waits, news].filter(Boolean).join(' ') : news || (idle ? '' : t("The talk goes on."))}</span></p>, document.body);
}

/** How many it prepared; the assistant shows what each is. */
function usePreparedWords(): string {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    const waiting = useTalk(preparedCount);
    return waiting > 1 ? t("Changes the tutor prepared for you: {{n}}. Nothing changes until you confirm them in the assistant.", { n: fmt(waiting) })
        : t("The tutor prepared a change for you. Nothing changes until you confirm it in the assistant.");
}

/** That the talk paused, lost its microphone or its link, or ended by itself; nothing while it simply goes on. */
function useTalkNews(): string {
    const mode = useTalk(talkMode);
    const idle = useTalk(s => s.phase === 'idle');
    const { head } = useTalkWords();
    const end = useTalkEnd();
    return idle ? end : mode === 'paused' || mode === 'mic-off' || mode === 'reconnecting' ? head : '';
}

/** With the assistant closed: a change that waits for a press, until it was seen, and, after the talk, what was lost, until it is put away. */
function Line({ canOpen = true }: { canOpen?: boolean }) {
    const { t } = useTranslation();
    const idle = useTalk(s => s.phase === 'idle');
    const lost = useTalk(s => s.lost.some(lostShown)) && idle;
    const prepared = useTalk(s => preparedCount(s) > 0);
    /** Pressed, and the assistant is still busy with something else. */
    const coming = useTalk(s => s.showPrepared);
    const waits = usePreparedWords();
    const news = useTalkNews();
    const panelOpen = useStore(s => s.assistantOpen);
    const examFocus = useStore(s => s.examFocus);
    const openAssistant = useStore(s => s.openAssistant);
    const under = panelOpen && canOpen;
    if (examFocus || !(under ? prepared && coming : lost || prepared)) return null;
    // The press takes its button away: the keyboard goes on at the assistant's own.
    const dismiss = () => { clearPrepared(); requestAnimationFrame(() => { if (document.activeElement === document.body) place()?.focus({ preventScroll: true }); }); };
    return (<>
        {lost && !under && <div data-talk-line="lost" className="shrink-0 border-b border-line">
            <LostWords className="safe-px-3">
                {canOpen && <IconButton size="sm" variant="quiet" onClick={() => openAssistant()} label={t("Open the talk")} icon={<MessageSquare className="h-4 w-4" aria-hidden="true" />} />}
            </LostWords>
        </div>}
        {prepared && (
            <div data-talk-line="prepared" className="shrink-0 border-b border-line bg-surface">
                <div className="safe-px-3 flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-help text-normal">
                    <div className="flex min-w-0 flex-1 basis-64 items-center gap-2">
                        <ListChecks className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                        <p className="min-w-0 flex-1 break-words">{[news, waits].filter(Boolean).join(' ')}</p>
                    </div>
                    <div className="ms-auto flex shrink-0 items-center gap-1">
                        {canOpen && !under && <Button size="sm" variant="neutral" onClick={() => { showPrepared(); openAssistant(); }}>{t("Show")}</Button>}
                        <IconButton size="sm" variant="quiet" onClick={dismiss} label={t("Dismiss")} icon={<X className="h-4 w-4" aria-hidden="true" />} />
                    </div>
                </div>
            </div>
        )}
    </>);
}
