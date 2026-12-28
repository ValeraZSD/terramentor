import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { AudioLines } from 'lucide-react';
import { IconButton } from '../ui/Button';
import type { ControlSize } from '../ui/vocabulary';
import { phoneApp } from '../../phoneApp';
import { useStore } from '../../store';
import { askTalkOnce, startTalk, useTalk, type TalkAbout } from './talk';

/** Talking is switched on in Settings, under Labs. Asked of the server once per page. */
export function useTalkOffered(): boolean {
    const on = useTalk(s => s.status?.on === true && !s.status.refused);
    useEffect(askTalkOnce, []);
    // The phone app asks for no microphone.
    return on && !phoneApp();
}

/**
 * The way into a talk: about a topic, going on with a conversation or starting
 * one. Drawn only while the Labs switch is on. Not a microphone: that mark
 * would promise dictation into the box beside it. Gone while a talk runs: the
 * control that floats over the page is then the way back to it.
 */
export default function TalkButton({ about, conversationId = null, size = 'sm', variant, disabled = false, iconClass = 'w-4 h-4' }: {
    about: TalkAbout;
    conversationId?: number | null;
    size?: ControlSize;
    variant?: 'subtle' | 'quiet';
    disabled?: boolean;
    iconClass?: string;
}) {
    const { t } = useTranslation();
    const offered = useTalkOffered();
    const openAssistant = useStore(s => s.openAssistant);
    const runs = useTalk(s => s.phase !== 'idle');
    // One talk at a time: the floating control is the way to the one that runs.
    if (!offered || runs) return null;
    return (
        <IconButton
            data-talk-start=""
            size={size}
            variant={variant}
            disabled={disabled}
            onClick={() => { openAssistant(); void startTalk(about, conversationId); }}
            label={t("Talk about this topic")}
            icon={<AudioLines className={iconClass} />}
        />
    );
}
