// How a topic was closed, and whether it is proven, as the computer last told
// this page.
//
// A course kept on this device can be from before that. What the device says of
// the topic meanwhile, asked for it or composing a stream, gives way to it,
// until something is answered in the topic: from then on the device knows more.
// A copy that was asked for after the computer's word is the newer one.
import { EVIDENCE_CHANGED, type EvidenceWrite } from '../api';
import type { FeedCheckpointCard } from '../types';
import { passedHere } from '../utils/keptAnswers';
import { allAnswers } from './answerStore';
import { heldCourses } from './courses';

type End = Partial<Pick<FeedCheckpointCard, 'nodeStatus' | 'eligible'>>;

/** `at`: when it was asked. */
const said = new Map<number, { at: number; status: End['nodeStatus']; proven: boolean }>();
/** When the computer last took an answer in a topic. Under `ANY`: something that does not say in which. */
const taken = new Map<number, number>();
const ANY = 0;

const topicOf = (path: string, body: unknown): number =>
    (body as { nodeId?: number } | null | undefined)?.nodeId ?? Number(/^\/nodes\/(\d+)\//.exec(path)?.[1] ?? ANY);

if (typeof window !== 'undefined') window.addEventListener(EVIDENCE_CHANGED, (e) => {
    const { path = '', body } = (e as CustomEvent<EvidenceWrite | null>).detail ?? {};
    // A rating proves nothing, and takes no proof away.
    if (path.startsWith('/ai/flashcards/')) return;
    taken.set(topicOf(path, typeof body === 'string' ? JSON.parse(body) : body), Date.now());
});

/** How far a topic is closed: completed is further than skipped. */
const closedBy = (status: End['nodeStatus']) => (status === 'completed' ? 2 : status === 'skipped' ? 1 : 0);
export const isClosed = (status: End['nodeStatus']): boolean => closedBy(status) > 0;

/** The computer's word on a topic, in its facts or in a stream asked for at `at`, or that it took what closed or opened it. */
export function computerSaid(nodeId: number, { nodeStatus, eligible }: End, at = Date.now()): void {
    if (at >= (said.get(nodeId)?.at ?? 0)) said.set(nodeId, { at, status: nodeStatus, proven: !!eligible });
}

/** Has the computer not got a mastery check of this topic that was passed here? */
export const passedOnItsWay = (nodeId: number): boolean => allAnswers().some(a => a.refused === undefined && passedHere(a, nodeId));

/** A topic's facts as this device has them, with what the computer has said since its copy was made. */
export function withTheComputersWord<T extends End>({ nodeId, projectId }: { nodeId: number; projectId: number }, facts: T): T {
    const last = said.get(nodeId);
    const copy = heldCourses().find(c => c.id === projectId);
    if (!last || (copy && copy.at > last.at)) return facts;
    const answered = Math.max(taken.get(nodeId) ?? 0, taken.get(ANY) ?? 0) > last.at
        || allAnswers().some(a => a.refused === undefined && topicOf(a.path, a.body) === nodeId);
    if (!answered) return { ...facts, nodeStatus: last.status, eligible: last.proven };
    return closedBy(last.status) > closedBy(facts.nodeStatus) ? { ...facts, nodeStatus: last.status } : facts;
}
