import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AudioLines, MicOff } from 'lucide-react';
import { Button } from '../ui/Button';
import { useStudyClock } from '../../hooks/useStudyClock';
import { useStore } from '../../store';
import { pauseTalk, resumeTalk, useTalk } from './talk';
import { useTalkWords } from './useTalkWords';

/**
 * One line under the page's header while a talk goes on with the assistant
 * closed: the microphone may be on, so every screen says so and can pause it.
 * An exam has no tutor in it: starting one pauses the talk. Always mounted, so
 * it also claims the study clock for the topic talked about.
 */
export default function TalkLine() {
    const { t } = useTranslation();
    const phase = useTalk(s => s.phase);
    const title = useTalk(s => s.title);
    const nodeId = useTalk(s => s.nodeId);
    const why = useTalk(s => s.why);
    const panelOpen = useStore(s => s.assistantOpen);
    const examFocus = useStore(s => s.examFocus);
    const openAssistant = useStore(s => s.openAssistant);
    const { head } = useTalkWords();
    const [busy, setBusy] = useState(false);

    useStudyClock(nodeId === null ? null : { nodeId, activity: 'questions' }, { enabled: phase === 'live' && nodeId !== null, layer: 'session' });
    useEffect(() => { if (examFocus && phase === 'live') void pauseTalk(); }, [examFocus, phase]);

    if (phase === 'idle' || panelOpen || examFocus) return null;
    const live = phase === 'live';
    return (
        <div data-talk-line={phase} className="shrink-0 border-b border-line bg-inset safe-px-3 py-2 sm:safe-px-4">
            <div className="flex flex-wrap items-center gap-2 text-help text-normal sm:gap-3">
                {live ? <AudioLines className="h-5 w-5 shrink-0 text-accent-fg" aria-hidden="true" /> : <MicOff className="h-5 w-5 shrink-0 text-secondary" aria-hidden="true" />}
                <p role="status" className="min-w-0 flex-1 basis-40 truncate">
                    <span className="font-medium text-strong">{head}</span>
                    {title && <span className="text-secondary" dir="auto"> · {title}</span>}
                </p>
                <div className="ms-auto flex shrink-0 gap-2">
                    {live && <Button size="sm" variant="neutral" onClick={() => void pauseTalk()}>{t("Pause")}</Button>}
                    {/* Past the limit the choice is made where the cost stands. */}
                    {phase === 'paused' && why !== 'limit' && (
                        <Button size="sm" variant="neutral" busy={busy} onClick={async () => { setBusy(true); await resumeTalk(); setBusy(false); }}>{t("Go on")}</Button>
                    )}
                    <Button size="sm" variant="neutral" onClick={() => openAssistant()}>{t("Open the talk")}</Button>
                </div>
            </div>
        </div>
    );
}
