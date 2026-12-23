import { useTranslation } from 'react-i18next';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { useUsd } from '../live/PastSessions';
import { useTalk } from './talk';

/** What the talk is doing, as the learner should read it. */
export type TalkMode = 'starting' | 'listening' | 'speaking' | 'thinking' | 'looking' | 'mic-off' | 'paused' | 'reconnecting';

/**
 * The talk's state in words, for the bar in the assistant and the line under
 * the page's header: one place, so the two never say different things.
 * `line` says what the learner can do now, or what became of the microphone.
 */
export function useTalkWords(): { mode: TalkMode; head: string; line: string } {
    const { t } = useTranslation();
    const usd = useUsd();
    const phase = useTalk(s => s.phase);
    const askingMic = useTalk(s => s.askingMic);
    const why = useTalk(s => s.why);
    const limitUsd = useTalk(s => s.limitUsd);
    const linkUp = useTalk(s => s.linkUp);
    const mic = useTalk(s => s.mic);
    const speaking = useTalk(s => s.speaking);
    const thinking = useTalk(s => s.thinking);
    const half = useTalk(s => s.half);
    const looking = useTalk(s => s.looking);

    if (phase === 'starting') {
        return askingMic
            ? { mode: 'starting', head: t("Allow the microphone"), line: t("Your browser is asking. The tutor hears you only while a talk runs.") }
            : { mode: 'starting', head: t("Starting…"), line: t("The tutor is reading your topic.") };
    }
    if (phase === 'paused') {
        const line = t("Your microphone is off. Nothing is charged while it is paused.");
        if (why === 'limit') return { mode: 'paused', head: t("Paused at your {{limit}} limit", { limit: usd(limitUsd) }), line };
        if (why === 'quiet') return { mode: 'paused', head: t("Paused: nobody spoke for 3 minutes"), line };
        return { mode: 'paused', head: t("Paused"), line };
    }
    if (!linkUp) return { mode: 'reconnecting', head: t("Reconnecting…"), line: t("The talk goes on by itself.") };
    if (speaking) {
        return { mode: 'speaking', head: t("The tutor is speaking"), line: mic ? t("Talk over it to interrupt.") : t("Your microphone is off.") };
    }
    if (looking !== null) return { mode: 'looking', head: t("Looking in your files…"), line: t("For “{{query}}”", { query: looking }) };
    if (thinking) return { mode: 'thinking', head: t("Thinking…"), line: t("Say more if you were not finished.") };
    if (!mic) return { mode: 'mic-off', head: t("Your microphone is off"), line: t("Switch it on to speak, or type your answer.") };
    return { mode: 'listening', head: t("Listening"), line: half ? t("Take your time.") : t("Answer out loud, or type.") };
}

/** "8 min", or "under a minute". */
export function useTalkLength() {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    return (ms: number) => (ms < 60_000 ? t("under a minute") : t("{{n}} min", { n: fmt(Math.round(ms / 60_000)) }));
}
