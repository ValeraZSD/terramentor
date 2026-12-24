// A mastery check begun and not handed in, kept while the computer cannot be reached.
//
// Not in localStorage, which Chromium writes up to a minute late
// (`answerStore.ts`): the dialog says that the answers are kept and that it may
// be closed, so they have to be on the disk by then. One a topic, the last.
import type { CheckResult } from '../components/MasteryGateModal';
import type { DrawnQuestion } from '../types';
import type { AnswerTiming } from '../utils/answerClock';
import { allAnswers } from './answerStore';
import { diskOf } from './disk';
import { topicName } from './topicNames';

/** A check as it was sent: its answers as they were compared, how they were marked, and its attempt id. */
export interface SentCheck { answers: string; results: Record<number, CheckResult>; correct: number; id: string; timings: AnswerTiming[] }

export interface BegunCheck {
    node: number;
    /** The topic's identity: its number can be another's by the time it is read (`topicNames.ts`). */
    uuid?: string;
    projectId: number;
    /** When it was last answered, by this device's clock. */
    at: number;
    questions: DrawnQuestion[];
    answers: Record<number, string>;
    helped: number[];
    timings: AnswerTiming[];
    minQ: number;
    retake: boolean;
    /** It was sent, and the page was gone before it knew what became of it. */
    sent?: SentCheck;
}

const STORE = 'checks';
const disk = diskOf('terramentor-checks', { [STORE]: 'node' }, 4_000);
/** A disk that is silent for longer does not hold up a check. */
const PATIENCE_MS = 3_000;

/** What each topic's row is to be, null for none. Written one after the other, and of several for one topic only the last. */
const wanted = new Map<number, BegunCheck | null>();
let writing: Promise<boolean> | null = null;

async function write(): Promise<boolean> {
    let there = true;
    for (const [node, check] of wanted) {
        wanted.delete(node);
        there = await disk!('readwrite', [STORE], s => (check ? s(STORE).put(check) : s(STORE).delete(node)) as IDBRequest<unknown>).then(() => true, () => false);
    }
    writing = null;
    return there;
}

function want(node: number, check: BegunCheck | null): Promise<boolean> {
    if (!disk) return Promise.resolve(false);
    wanted.set(node, check);
    return writing ??= write();
}

/** Resolves once it is on the disk: false when it is not. */
export const keepBegun = (check: BegunCheck): Promise<boolean> => want(check.node, { ...check, uuid: topicName(check.node)?.[1] });
/** Handed in, or no check can be made of it. */
export const dropBegun = (node: number): void => { void want(node, null); };

/** The check of this topic that was begun and not handed in. */
export async function begunCheck(node: number, projectId: number): Promise<BegunCheck | null> {
    if (!disk) return null;
    const read = Promise.resolve(writing).then(() => disk('readonly', [STORE], s => s(STORE).get(node) as IDBRequest<BegunCheck | undefined>)).catch(() => undefined);
    const found = await Promise.race([read, new Promise<undefined>(ok => setTimeout(ok, PATIENCE_MS))]);
    const uuid = topicName(node)?.[1];
    if (!found || found.projectId !== projectId || (uuid && found.uuid && found.uuid !== uuid) || !Object.keys(found.answers).length) return null;
    // It was handed in after all: only its row here had not gone yet.
    if (found.sent && allAnswers().some(a => a.id === found.sent!.id)) { dropBegun(node); return null; }
    return found;
}
