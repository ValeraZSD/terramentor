import { useTranslation } from 'react-i18next';
import { useNumberFormat } from '../../hooks/useNumberFormat';
import { useStore } from '../../store';
import { useUsd } from '../live/PastSessions';
import { preparedCount, talkMode, useTalk, type TalkMode } from './talk';

/** The settings the tutor changes only by preparing it (server/settingActions.js). */
const PREPARES = new Set(['change_setting', 'add_search_link', 'switch_search_link', 'remove_search_link']);

/** Where the tutor is looking, and for what: the words it looks for, never the numbers other look-ups are asked by. */
export function useLookingWords(): { head: string; query: string } {
    const { t } = useTranslation();
    const looking = useTalk(s => s.looking);
    const tool = looking?.tool ?? '', query = looking?.query ?? '';
    switch (tool) {
        case '': return { head: t("Looking in your files…"), query };
        case 'search_web': return { head: t("Searching the web…"), query };
        case 'find_in_library': return { head: t("Looking in your library…"), query };
        case 'find_in_chats': return { head: t("Looking in your old chats…"), query };
        case 'past_mistakes': return { head: t("Looking at your past answers…"), query: '' };
        case 'calculate_exact': return { head: t("Calculating…"), query };
        case 'project_state': case 'list_documents': case 'read_document': case 'read_topic': return { head: t("Looking in your courses…"), query: '' };
        case 'find_setting': case 'read_settings': case 'open_setting': return { head: t("Looking in the settings…"), query: '' };
    }
    return { head: PREPARES.has(tool) ? t("Preparing a change…") : t("Looking it up…"), query: '' };
}

/** The topic the talk began on, and nothing while the learner is on another one or on another card of the feed: the tutor goes along with them. */
export function useTalkTopic(): string {
    const at = useStore(s => s.selectedNodeId);
    const card = useStore(s => s.feedFocusItemId);
    return useTalk(s => (at === s.nodeId || (at === null && (card === null || card === s.feedItemId)) ? s.title : ''));
}

/** How many changes it prepared; the assistant shows what each is. `brief`: only that, for a line that lies over the page. */
export function usePreparedWords(brief = false): string {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    const waiting = useTalk(preparedCount);
    if (brief) return waiting > 1 ? t("Changes the tutor prepared for you: {{n}}.", { n: fmt(waiting) }) : t("The tutor prepared a change for you.");
    return waiting > 1 ? t("Changes the tutor prepared for you: {{n}}. Nothing changes until you confirm them in the assistant.", { n: fmt(waiting) })
        : t("The tutor prepared a change for you. Nothing changes until you confirm it in the assistant.");
}

/**
 * The talk's state in words, for the bar in the assistant and the control that
 * floats over every other screen: one place, so the two never say different things.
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
    const looking = useLookingWords();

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
        case 'looking': return { mode, head: looking.head, line: looking.query && t("For “{{query}}”", { query: looking.query }) };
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

/** Why a talk ended that the learner did not end, or nothing. */
export function useTalkEnd(): string {
    const { t } = useTranslation();
    const why = useTalk(s => s.over?.why);
    return why === 'page-gone' ? t("The talk ended because this page lost its connection to it.")
        : why === 'tutor' ? t("You said goodbye, and the tutor ended the talk.")
        : why === 'engine' || why === 'engine-error' ? t("Google's voice service ended the talk.")
            : why === 'elsewhere' ? t("The talk was ended from another window or device.")
                : why === 'labs-off' ? t("The talk ended because it was switched off in Settings.")
                    : why === 'shutdown' ? t("The talk ended because Terramentor was closed.")
                        : '';
}

/** Why the talk could not start or go on, or has no microphone; or nothing. */
export function useTalkProblem(): string {
    const { t } = useTranslation();
    const problem = useTalk(s => s.problem);
    if (!problem) return '';
    const reason = problem.kind === 'server' ? problem.reason : undefined;
    return problem.kind === 'mic-blocked'
        ? t("The microphone is blocked. Allow it for this page in the browser's address bar, or in your device's privacy settings, then try again.")
        : problem.kind === 'mic-missing'
            ? t("No working microphone was found. Connect one, then try again.")
            : problem.kind === 'mic-address'
                ? t("The browser gives the microphone only to a secure address. Open Terramentor on this computer, or over https.")
                : ('text' in problem && problem.text)
                    || (reason === 'key' && t("Gemini refused the key. Check it in Settings, under AI & Models."))
                    || (reason === 'quota' && t("The Gemini key has run out of quota or credit. Wait a minute and try again, or add credit to it in Google AI Studio."))
                    || t("The talk could not start. Try again in a moment.");
}

/** Why no talk goes on, where the learner did not end it: it ended, or it never began. `of` tells one such end from the next. */
export function useTalkOver(): { words: string; of: object | null } {
    const end = useTalkEnd();
    const problem = useTalkProblem();
    const over = useTalk(s => (s.phase === 'idle' ? s.over : null));
    const failed = useTalk(s => (s.phase === 'idle' && !s.over ? s.problem : null));
    // What the learner can put right goes before that it ended, as in the assistant.
    const fixable = useTalk(s => s.problem?.kind === 'server' && (s.problem.reason === 'key' || s.problem.reason === 'quota'));
    return over && end ? { words: fixable ? problem : end, of: over } : failed ? { words: problem, of: failed } : { words: '', of: null };
}

/** "8 min", or "under a minute". */
export function useTalkLength() {
    const { t } = useTranslation();
    const fmt = useNumberFormat();
    return (ms: number) => (ms < 60_000 ? t("under a minute") : t("{{n}} min", { n: fmt(Math.round(ms / 60_000)) }));
}
