import { useTranslation } from 'react-i18next';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { useUsd } from '../live/PastSessions';
import { talkMode, useTalk, type TalkMode } from './talk';

/**
 * The talk's state in words, for the bar in the assistant and the assistant's
 * button on every other screen: one place, so the two never say different things.
 * `line` says what the learner can do now, or what became of the microphone.
 */
export function useTalkWords(): { mode: TalkMode; head: string; line: string } {
    const { t } = useTranslation();
    const usd = useUsd();
    const mode = useTalk(talkMode);
    const askingMic = useTalk(s => s.askingMic);
    const why = useTalk(s => s.why);
    const limitUsd = useTalk(s => s.limitUsd);
    const mic = useTalk(s => s.mic);
    const half = useTalk(s => s.half);
    const looking = useTalk(s => s.looking);

    switch (mode) {
        case 'starting': return askingMic
            ? { mode, head: t("Allow the microphone"), line: t("Your browser is asking. The tutor hears you only while a talk runs.") }
            : { mode, head: t("Starting…"), line: t("The tutor is reading your topic.") };
        case 'paused': return {
            mode,
            head: why === 'limit' ? t("Paused at your {{limit}} limit", { limit: usd(limitUsd) }) : why === 'quiet' ? t("Paused: nobody spoke for 3 minutes") : t("Paused"),
            line: t("Your microphone is off. Nothing is charged while it is paused."),
        };
        case 'reconnecting': return { mode, head: t("Reconnecting…"), line: t("Wait a moment before you speak.") };
        case 'speaking': return { mode, head: t("The tutor is speaking"), line: mic ? t("Talk over it to interrupt.") : t("Your microphone is off.") };
        case 'looking': return { mode, head: t("Looking in your files…"), line: t("For “{{query}}”", { query: looking }) };
        case 'thinking': return { mode, head: t("Thinking…"), line: t("Say more if you were not finished.") };
        case 'mic-off': return { mode, head: t("Your microphone is off"), line: t("You can type. The talk still costs.") };
        case 'listening': return { mode, head: t("Listening"), line: half ? t("Take your time.") : t("Answer out loud, or type.") };
    }
}

/** Every line a running talk can show, to leave room for the longest: no button under it moves when the turn passes. */
export function useTalkLines(): string[] {
    const { t } = useTranslation();
    return [t("Talk over it to interrupt."), t("Your microphone is off."), t("Wait a moment before you speak."), t("Say more if you were not finished."),
        t("You can type. The talk still costs."), t("Take your time."), t("Answer out loud, or type.")];
}

/** One word for each state, for the place where the assistant's name stands: the one now, and all of them, to measure. */
export function useTalkWord(): { word: string; all: string[] } {
    const { t } = useTranslation();
    const mode = useTalk(talkMode);
    const words: Record<TalkMode, string> = {
        starting: t("Connecting", { context: 'talk' }), reconnecting: t("Connecting", { context: 'talk' }), listening: t("Listening"), speaking: t("Answering"),
        thinking: t("Thinking", { context: 'talk' }), looking: t("Searching"), 'mic-off': t("Mic off"), paused: t("Paused"),
    };
    return { word: words[mode], all: [...new Set(Object.values(words))] };
}

/** Why a talk ended that the learner did not end, or nothing. */
export function useTalkEnd(): string {
    const { t } = useTranslation();
    const why = useTalk(s => s.over?.why);
    return why === 'page-gone' ? t("The talk ended because this page lost its connection to it.")
        : why === 'engine' || why === 'engine-error' ? t("Google's voice service ended the talk.")
            : why === 'elsewhere' ? t("The talk was ended from another window or device.")
                : why === 'labs-off' ? t("The talk ended because it was switched off in Settings.")
                    : why === 'shutdown' ? t("The talk ended because Terramentor was closed.")
                        : '';
}

/** "8 min", or "under a minute". */
export function useTalkLength() {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    return (ms: number) => (ms < 60_000 ? t("under a minute") : t("{{n}} min", { n: fmt(Math.round(ms / 60_000)) }));
}
