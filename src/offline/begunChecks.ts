// A mastery check begun and not handed in, kept while the computer cannot be reached.
//
// Not in localStorage, which Chromium writes up to a minute late
// (`answerStore.ts`): the dialog says that the answers are kept and that it may
// be closed, so they have to be on the disk by then.
//
// A check is kept under the attempt id it will be handed in under, so however
// often that happens, from a second tab or after a page that died, the
// computer counts it once. Like the answers that wait to be sent it stays when
// its course is taken off this device or the learner signs out: it is there
// again after the next sign-in.
import type { DrawnQuestion } from '../types';
import type { AnswerTiming } from '../utils/answerClock';
import { dayLabel } from '../utils/locale';
import { allAnswers, answersKnown, hasFirstCopy, isStored } from './answerStore';
import { diskOf, withRoom } from './disk';
import { topicName } from './topicNames';

export interface BegunCheck {
    /** Its attempt id. */
    id: string;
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
}

const STORE = 'checks';
/** A check waits for this one to be read, twice as long at worst: shorter than the answers' own. */
const disk = diskOf('terramentor-checks', { [STORE]: 'id' }, 2_000);

/** Those this page has found or put there. One that is gone since was handed in or passed by in another tab, and is not put back. */
const known = new Set<string>();
/** Those that are to go. One whose removal failed is not offered again by this page. */
const gone = new Set<string>();
/** What each row is to be, null for none. Written one after the other, and of several for one check only the last. */
const wanted = new Map<string, BegunCheck | null>();
let writing: Promise<boolean> | null = null;

async function put(check: BegunCheck): Promise<boolean> {
    const again = known.has(check.id);
    const row = await withRoom(() => disk!('readwrite', [STORE], (s) => {
        const asked = s(STORE).get(check.id) as IDBRequest<BegunCheck | undefined>;
        asked.onsuccess = () => {
            const there = asked.result;
            // What was answered only in another tab stays: that tab has said it is kept.
            if (there) s(STORE).put({ ...check, answers: { ...there.answers, ...check.answers }, helped: [...new Set([...there.helped, ...check.helped])] });
            else if (!again) s(STORE).put(check);
        };
        return asked;
    }));
    known.add(check.id);
    return !!row || !again;
}

async function write(): Promise<boolean> {
    let there = true;
    for (const [id, check] of wanted) {
        wanted.delete(id);
        there = await (check ? put(check) : disk!('readwrite', [STORE], s => s(STORE).delete(id)).then(() => true)).catch(() => false);
    }
    writing = null;
    return there;
}

function want(id: string, check: BegunCheck | null): Promise<boolean> {
    if (!disk) return Promise.resolve(false);
    wanted.set(id, check);
    return writing ??= write();
}

/** Resolves once it is on the disk: false when it is not. */
export const keepBegun = (check: BegunCheck): Promise<boolean> => want(check.id, { ...check, uuid: topicName(check.node)?.[1] });
/** The computer has it, it was passed by, or no check can be made of it. */
export const dropBegun = (id: string): void => { known.add(id); gone.add(id); void want(id, null); };
/** It waits to be sent. It goes once that answer is on the disk: with localStorage alone a killed browser has lost it. */
export const begunWaits = (id: string): void => { if (isStored(id) && !hasFirstCopy(id)) dropBegun(id); };

/** The day it was last answered, for a line that never ends inside it. */
export const begunDay = (at: number): string => dayLabel(new Date(at).toISOString()).replace(/ /g, '\u00a0');

/** The check of this topic that was begun last and not handed in. Rejects when the disk does not say. */
export async function begunCheck(node: number, projectId: number): Promise<BegunCheck | null> {
    if (!disk) return null;
    await writing;
    const [rows] = await Promise.all([disk('readonly', [STORE], s => s(STORE).getAll() as IDBRequest<BegunCheck[]>), answersKnown()]);
    const uuid = topicName(node)?.[1];
    const mine = rows.filter(c => (uuid && c.uuid ? c.uuid === uuid : c.node === node && c.projectId === projectId)).sort((a, b) => b.at - a.at);
    for (const check of mine) {
        known.add(check.id);
        if (gone.has(check.id)) dropBegun(check.id);
        else if (allAnswers().some(a => a.id === check.id && a.refused === undefined)) begunWaits(check.id);
        else return check;
    }
    return null;
}
