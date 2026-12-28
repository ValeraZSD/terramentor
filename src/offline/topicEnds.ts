// How a topic was closed, and whether it is proven, as the computer last told
// this page.
//
// A course kept on this device can be from before that. What the device says of
// the topic meanwhile, asked for it or composing a stream, gives way to it,
// until something is answered in the topic: from then on the device knows more.
// A copy that was asked for after the computer's word is the newer one.
// The two are kept apart: skipping a topic, or opening it again, says nothing of
// what proves it.
import { EVIDENCE_CHANGED, type EvidenceWrite } from '../api';
import type { FeedCheckpointCard } from '../types';
import { passedHere } from '../utils/keptAnswers';
import { onAnswerSettled } from './answerSender';
import { allAnswers, type WaitingAnswer } from './answerStore';
import { heldCourses } from './courses';

type End = Partial<Pick<FeedCheckpointCard, 'nodeStatus' | 'eligible'>>;

/** The computer's last word on each topic. `at`: when it was asked. */
type Words<T> = Map<number, { at: number; is: T }>;
const ends: Words<End['nodeStatus']> = new Map();
const proofs: Words<boolean> = new Map();
function note<T>(words: Words<T>, nodeId: number, is: T, at: number): void {
    if (at >= (words.get(nodeId)?.at ?? 0)) words.set(nodeId, { at, is });
}

/** When the computer last took an answer in a topic. Under `ANY`: something that does not say in which. */
const taken = new Map<number, number>();
const ANY = 0;

const topicOf = (path: string, body: unknown): number =>
    (body as { nodeId?: number } | null | undefined)?.nodeId ?? Number(/^\/nodes\/(\d+)\//.exec(path)?.[1] ?? ANY);

if (typeof window !== 'undefined') window.addEventListener(EVIDENCE_CHANGED, (e) => {
    const { path = '', body } = (e as CustomEvent<EvidenceWrite | null>).detail ?? {};
    // A rating proves nothing, and takes no proof away. Nor does a change of a picture's cards.
    if (/^\/(ai\/flashcards|covered-pictures)\//.test(path)) return;
    taken.set(topicOf(path, typeof body === 'string' ? JSON.parse(body) : body), Date.now());
});

// Nothing is said there of an answer whose reply was lost, nor of one that another tab sent.
const took = ({ path, body }: WaitingAnswer) => { const topic = topicOf(path, body); if (topic !== ANY) taken.set(topic, Date.now()); };
onAnswerSettled(({ answer, outcome }) => { if (outcome === 'recorded') took(answer); });

/** How far a topic is closed: completed is further than skipped. */
const closedBy = (status: End['nodeStatus']) => (status === 'completed' ? 2 : status === 'skipped' ? 1 : 0);
export const isClosed = (status: End['nodeStatus']): boolean => closedBy(status) > 0;

/** The computer's word on a topic, in its facts or in a stream asked for at `at`, or that it took what closed or opened it: that alone has no `eligible`. */
export function computerSaid(nodeId: number, { nodeStatus, eligible }: End, at = Date.now()): void {
    note(ends, nodeId, nodeStatus, at);
    if (eligible !== undefined) note(proofs, nodeId, eligible, at);
}

/** Has the computer not got a mastery check of this topic that was passed here? */
export const passedOnItsWay = (nodeId: number): boolean => allAnswers().some(a => a.refused === undefined && passedHere(a, nodeId));

/** A topic's facts as this device has them, with what the computer has said since its copy was made. */
export function withTheComputersWord<T extends End>({ nodeId, projectId }: { nodeId: number; projectId: number }, facts: T): T {
    const copied = heldCourses().find(c => c.id === projectId)?.at ?? 0;
    const waits = allAnswers().some(a => a.refused === undefined && topicOf(a.path, a.body) === nodeId);
    const answeredSince = (at: number) => waits || (taken.get(nodeId) ?? 0) > at;
    const end = ends.get(nodeId);
    const proof = proofs.get(nodeId);
    let { nodeStatus, eligible } = facts;
    if (end && end.at >= copied && (!answeredSince(end.at) || closedBy(end.is) > closedBy(nodeStatus))) nodeStatus = end.is;
    // What does not say its topic may have been about this one: it can take a proof away, and gives none.
    if (proof && proof.at >= copied && !answeredSince(proof.at)) eligible = proof.is && (eligible || (taken.get(ANY) ?? 0) <= proof.at);
    return { ...facts, nodeStatus, eligible };
}
