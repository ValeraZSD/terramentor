// A mastery check handed in.
//
// It is an answer like any other (`answerSender.ts`): written down on this
// device before it is sent, and sent until the computer has it. What it comes
// to is the computer's to say. Without the computer the study engine says it,
// from the course kept here and by the server's own rules. Without that too it
// is said once the computer has the check.
import { api } from '../api';
import { confirmUnreachable, noteSilence, serverDown } from '../utils/serverReach';
import { giveAnswer } from './answerSender';
import { allAnswers, useWaiting } from './answerStore';
import { keptHere } from './courses';
import { deviceTake } from './engineClient';
import { topicName } from './topicNames';

/** How long a screen waits for a silent computer when a course kept here can answer. */
const SILENCE_MS = 2_500;

/** What a check came to (`POST /projects/:id/mastery/mastery-check`). */
export interface CheckOutcome { passed?: boolean; completed?: boolean; pass_threshold?: number; unproven?: boolean; proven_total?: number }

/** Is the computer gone, or silent for longer than a course kept here has to wait for? */
async function isGone(projectId: number): Promise<boolean> {
    const patience = keptHere(projectId) ? [new Promise<true>(ok => setTimeout(() => ok(true), SILENCE_MS))] : [];
    const gone = await Promise.race([confirmUnreachable(), ...patience]);
    if (gone) noteSilence();
    return gone;
}

/**
 * Hand a check in. `saved`: the computer has it; if not, it waits on this
 * device. `outcome` is null when nobody can say it yet. Given again under the
 * same name it is the same check, which the computer counts once. Throws what
 * the server said when it will not take it.
 */
export async function giveCheck(...given: Required<Parameters<typeof api.submitMasteryCheck>>): Promise<{ saved: boolean; outcome: CheckOutcome | null }> {
    const [projectId, nodeId, score, total, questions, asked, attemptId, review, unscored] = given;
    const node = topicName(nodeId);
    const sent = await giveAnswer<CheckOutcome>({
        kind: 'check', id: attemptId, method: 'POST', path: `/projects/${projectId}/mastery/mastery-check`, subject: `check:${nodeId}`,
        body: { nodeId, score, total, questions, asked, attemptId, review, ...(unscored.length ? { unscored } : {}) },
        ...(node ? { node } : {}),
    });
    if (sent.saved && sent.reply) return { saved: true, outcome: sent.reply };
    if (!serverDown()) {
        // It has only just gone, or it is slow, or its reply came apart on the
        // way: asked once more, for as long as a request may take.
        const again = api.submitMasteryCheck(...given).then((outcome: CheckOutcome) => outcome, () => null);
        const outcome = await Promise.race([again, isGone(projectId).then(gone => (gone ? null : again))]);
        if (outcome) return { saved: true, outcome };
    }
    const here = sent.saved ? null : await deviceTake(attemptId);
    const outcome = here?.status === 200 ? JSON.parse(here.text) as CheckOutcome : null;
    // Unproven: the copy may lack questions that were written since, so that is not for this device to say.
    return { saved: sent.saved, outcome: outcome?.unproven ? null : outcome };
}

/** Does this check wait to be sent, or was it saved after it had waited? */
export const useCheckWaits = (id: string | null): 'waits' | 'saved' | null =>
    useWaiting((waiting, saved) => (waiting.some(a => a.id === id) ? 'waits' : saved.some(a => a.id === id) ? 'saved' : null));

/** What the computer said when it would not take this check after it had waited here; null while it has not. */
export const useCheckRefused = (id: string | null): string | null =>
    useWaiting(() => allAnswers().find(a => a.id === id)?.refused ?? null);
