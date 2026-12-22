import { FeedCheckpointCard } from '../../types';
import { k } from '../../i18n';

/** How the topic stands, as far as the end card knows. */
export type TopicEndState =
    /** Still open: it can be proven, completed or skipped from here. */
    | 'open'
    /** Skipped. */
    | 'skipped'
    /** Marked done while the check is on, with no proof. */
    | 'unproven'
    /** Completed, and what it says about proof is `proven`'s to say. */
    | 'completed'
    /** Closed, and the server has not said yet how. */
    | 'closed';

export type TopicEndAction = 'check' | 'complete' | 'markDone' | 'skip';

export interface TopicEnd {
    /** The one sentence (an i18n key). */
    line: string;
    tone: 'plain' | 'warning' | 'success';
    /** The main button: filled while the topic is open, outlined once it is closed. */
    main: TopicEndAction | null;
    /** The one other way, always outlined. */
    other: TopicEndAction | null;
}

interface Facts {
    state: TopicEndState;
    gateMode: FeedCheckpointCard['gateMode'];
    /** The answers here clear the gate, and the server has not refused since. */
    proven: boolean;
    /** The server refused a completion this card offered. */
    refused?: boolean;
    checkFailed?: boolean;
    practiceLifted?: boolean;
    borrowed?: boolean;
}

/**
 * What the end-of-topic card says and offers: one sentence, one main button
 * and at most one other way, for every gate mode and state. The numbers behind
 * it are the evidence view's.
 *
 * A sentence says "prove" about the past only when `proven` is true. Every
 * other one says what the check would do, or how the topic was closed.
 * Guard: `tools/finish-topic-gates.mjs` walks the whole table.
 */
export function topicEnd({ state, gateMode, proven, refused, checkFailed, practiceLifted, borrowed }: Facts): TopicEnd {
    const gated = gateMode !== 'off';

    switch (state) {
        case 'closed':
            return { line: k("This topic is closed."), tone: 'plain', main: null, other: null };
        case 'completed':
            return proven
                ? { line: k("Topic completed: your answers prove you know it."), tone: 'success', main: null, other: null }
                : { line: k("Topic completed"), tone: 'success', main: null, other: null };
        case 'unproven':
            return { line: k("Completed, but not proven yet: pass the mastery check to prove it."), tone: 'plain', main: 'check', other: null };
        case 'skipped':
            if (refused) return { line: REFUSED, tone: 'warning', main: 'check', other: null };
            if (proven) return { line: k("You skipped this topic, but your answers prove you know it."), tone: 'plain', main: 'complete', other: null };
            return gated
                ? { line: k("You skipped this topic, but you can still take its mastery check."), tone: 'plain', main: 'check', other: null }
                : { line: k("You skipped this topic, but you can still complete it."), tone: 'plain', main: 'complete', other: null };
        case 'open': {
            if (proven) return { line: k("Your answers prove you know this topic."), tone: 'plain', main: 'complete', other: null };
            if (!gated) return { line: k("Complete this topic when you are ready to move on."), tone: 'plain', main: 'complete', other: null };
            // Advisory may close it without the check; enforced may only skip it.
            const other = gateMode === 'advisory' ? 'markDone' : 'skip';
            const say = (line: string, tone: TopicEnd['tone'] = 'plain'): TopicEnd => ({ line, tone, main: 'check', other });
            if (refused) return say(REFUSED, 'warning');
            if (checkFailed) return say(k("You have not passed the mastery check yet: try again when you are ready."));
            if (practiceLifted) return say(k("Your cards and drills are going well: pass the mastery check to prove you know this topic."));
            if (borrowed) return say(k("You had a head start on this topic: the mastery check shows if you know it."));
            return say(gateMode === 'advisory'
                ? k("The mastery check is optional: a short test that shows if you know this topic.")
                : k("To finish this topic, pass its mastery check, a short test."));
        }
    }
}

const REFUSED = k("Your answers do not prove this topic yet: pass the mastery check to prove it.");
