// A mastery check handed in.
//
// It is an answer like any other (`answerSender.ts`): written down on this
// device before it is sent, and sent until the computer has it. What it comes
// to is the computer's to say. Until it can, the study engine says it, from the
// course kept here and by the server's own rules, if that has every question
// the check asked. The computer's word takes the place of that one when it
// comes (`onCheckJudged`, `useCheckSaid`): the topic's questions and the pass
// mark there may have changed since the course was downloaded.
import { useCallback, useSyncExternalStore } from 'react';
import { api } from '../api';
import { confirmUnreachable, noteSilence, onServerReachChange, serverDown } from '../utils/serverReach';
import { giveAnswer, onAnswerSettled, takenMeanwhile } from './answerSender';
import { allAnswers, onAnswersChange, useWaiting, writeAnswer, type WaitingAnswer } from './answerStore';
import { dropBegun } from './begunChecks';
import { keptHere } from './courses';
import { deviceTake } from './engineClient';
// First in line to hear of an answer (`onAnswerSettled`): what the computer makes of a check is its word from after it took it.
import './topicEnds';
import { topicName } from './topicNames';

/** How long a screen waits for a silent computer when a course kept here can answer. */
const SILENCE_MS = 2_500;
/** Between two tries to hear what a check came to: this long at first, then twice as long each time. */
const ASK_AGAIN_MS = 5_000;
const LONGEST_PAUSE_MS = 10 * 60_000;

/** What a check came to (`POST /projects/:id/mastery/mastery-check`). `completed`: the topic is, whatever this check came to. `counted`: the questions it was judged on, by their places in the `asked` sent. */
export interface CheckOutcome { passed?: boolean; completed?: boolean; pass_threshold?: number; unproven?: boolean; proven_score?: number; proven_total?: number; counted?: number[]; filled_on_atlas?: boolean }
/** A check as the dialog hands it in. */
export type CheckGiven = Required<Parameters<typeof api.submitMasteryCheck>>;
/** What the learner was told of a check before the computer had it, and its topic's title. Kept with the answer. */
export interface Told { topic?: string; passed?: boolean }
interface Check { given: CheckGiven; told: Told }

/** The computer has judged a check that this device had to keep; `outcome` is null when it did not take it. `onScreen`: a dialog shows this check, and says it. */
export interface Judged { projectId: number; nodeId: number; outcome: CheckOutcome | null; told: Told; onScreen: boolean }

/** Handed in on this page, and the computer has not said what they came to. `waits`: the screen was told that it waits. */
const unheard = new Map<string, Check & { waits: boolean }>();
/** The computer has said it, or that it does not take it. */
const heard = new Set<string>();
/** What it said of those a screen had stopped waiting for. */
const said = new Map<string, CheckOutcome>();
/** How many dialogs show it. */
const shown = new Map<string, number>();
const readers = new Set<() => void>();

const listeners = new Set<(j: Judged) => void>();
/** Told once of every check the computer has judged after a screen had stopped waiting for it, on this page or an earlier one. */
export function onCheckJudged(fn: (j: Judged) => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}
/** Is this check on the screen, whose dialog says itself what became of it? */
export const checkOnScreen = (id: string): boolean => shown.has(id);
/** Is any, with its result or the word that it is kept? */
export const anyCheckOnScreen = (): boolean => shown.size > 0;

function judged(id: string, { given: [projectId, nodeId], told }: Check, outcome: CheckOutcome | null): void {
    unheard.delete(id);
    heard.add(id);
    if (outcome) said.set(id, outcome);
    for (const r of readers) r();
    for (const l of listeners) l({ projectId, nodeId, outcome, told, onScreen: checkOnScreen(id) });
}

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
export async function giveCheck(given: CheckGiven, topic: string): Promise<{ saved: boolean; outcome: CheckOutcome | null }> {
    const [projectId, nodeId, score, total, questions, asked, id, review, unscored] = given;
    const node = topicName(nodeId);
    const check = { given, told: { topic } as Told, waits: false };
    heard.delete(id);
    said.delete(id);
    unheard.set(id, check);
    const byComputer = (outcome: CheckOutcome) => { unheard.delete(id); heard.add(id); takenMeanwhile(id); return { saved: true, outcome }; };
    const sent = await giveAnswer<CheckOutcome>({
        kind: 'check', id, method: 'POST', path: `/projects/${projectId}/mastery/mastery-check`, subject: `check:${nodeId}`,
        body: { nodeId, score, total, questions, asked, attemptId: id, review, ...(unscored.length ? { unscored } : {}) },
        shown: check.told,
        ...(node ? { node } : {}),
    }).catch((e) => { unheard.delete(id); throw e; });
    if (sent.saved && sent.reply) return byComputer(sent.reply);
    check.waits = !sent.saved;
    if (!serverDown()) {
        // It has only just gone, or it is slow, or its reply came apart on the
        // way: asked once more, for as long as a request may take.
        const again = api.submitMasteryCheck(...given).then((outcome: CheckOutcome) => outcome, () => null);
        const outcome = await Promise.race([again, isGone(projectId).then(gone => (gone ? null : again))]);
        if (outcome) return byComputer(outcome);
    }
    if (sent.saved) { void ask(id, check, 1); return { saved: true, outcome: null }; }
    const here = await deviceTake(id);
    // The computer may have come back while the engine was starting.
    const meanwhile = said.get(id);
    if (meanwhile) return { saved: true, outcome: meanwhile };
    if (here?.status !== 200) return { saved: false, outcome: null };
    const outcome = JSON.parse(here.text) as CheckOutcome;
    check.told.passed = !!outcome.passed;
    // The page that sends it may be another one.
    const held = allAnswers().find(a => a.id === id);
    if (held && held.refused === undefined) void writeAnswer({ ...held, shown: check.told });
    return { saved: false, outcome };
}

// ---- the computer's word -----------------------------------------------------------

/** A check an earlier page has written down, as it was given. */
function asGiven({ id, path, body }: WaitingAnswer): Check['given'] {
    const b = body as { nodeId: number; score: number; total: number; questions?: CheckGiven[4]; asked?: CheckGiven[5]; review?: CheckGiven[7]; unscored?: CheckGiven[8] };
    return [Number(/^\/projects\/(\d+)\//.exec(path)?.[1]), b.nodeId, b.score, b.total, b.questions ?? [], b.asked ?? [], id, b.review ?? [], b.unscored ?? []];
}

const asking = new Set<string>();
/**
 * The computer has the check, and what it said was lost on its way, or went to
 * another tab. It says the same again to the same name; `tries`: how often it
 * was asked already.
 */
async function ask(id: string, check: Check, tries = 0): Promise<void> {
    if (asking.has(id)) return;
    asking.add(id);
    for (let n = tries; !heard.has(id); n++) {
        if (n > 0) await new Promise(ok => setTimeout(ok, Math.min(LONGEST_PAUSE_MS, ASK_AGAIN_MS * 2 ** (n - 1))));
        while (serverDown()) await new Promise<void>((ok) => { const stop = onServerReachChange(() => { stop(); ok(); }); });
        if (heard.has(id)) break;
        try {
            const outcome: CheckOutcome | null = await api.submitMasteryCheck(...check.given);
            if (outcome && !heard.has(id)) judged(id, check, outcome);
        } catch (e) {
            // Its topic is gone since: there is nothing more to hear.
            if ([400, 404, 409, 413, 422].includes((e as { status?: number })?.status ?? 0) && !heard.has(id)) judged(id, check, null);
        }
    }
    asking.delete(id);
}

onAnswerSettled(({ answer, outcome, watched, reply }) => {
    // The page it was handed in on may have died before it let go of it.
    if (answer.kind === 'check' && outcome === 'recorded') dropBegun(answer.id);
    // While the screen that handed it in waits, `giveCheck` has the reply, or asks for it.
    if (answer.kind !== 'check' || watched || heard.has(answer.id)) return;
    const check = unheard.get(answer.id) ?? { given: asGiven(answer), told: (answer.shown ?? {}) as Told };
    if (outcome === 'refused') judged(answer.id, check, null);
    else if (reply) judged(answer.id, check, reply as CheckOutcome);
    else void ask(answer.id, check);
});

// One that waited here and is gone without a word was sent by another tab. This
// page's own sender says so in the same go, after it has let go of the answer.
onAnswersChange(() => queueMicrotask(() => {
    if (!unheard.size) return;
    const held = new Set(allAnswers().map(a => a.id));
    for (const [id, check] of unheard) if (check.waits && !held.has(id)) void ask(id, check);
}));

// ---- for the dialog ---------------------------------------------------------------

/** Does this check wait to be sent, or was it saved after it had waited? */
export const useCheckWaits = (id: string | null): 'waits' | 'saved' | null =>
    useWaiting((waiting, saved) => (waiting.some(a => a.id === id) ? 'waits' : saved.some(a => a.id === id) ? 'saved' : null));

/** What the computer said when it would not take this check after it had waited here; null while it has not. */
export const useCheckRefused = (id: string | null): string | null =>
    useWaiting(() => allAnswers().find(a => a.id === id)?.refused ?? null);

/** What the computer made of this check once the dialog had stopped waiting for it. From here on that is the dialog's to say (`checkOnScreen`). */
export function useCheckSaid(id: string | null): CheckOutcome | null {
    const subscribe = useCallback((read: () => void) => {
        readers.add(read);
        if (id) shown.set(id, (shown.get(id) ?? 0) + 1);
        return () => {
            readers.delete(read);
            const left = id ? (shown.get(id) ?? 1) - 1 : 0;
            if (id) { if (left) shown.set(id, left); else shown.delete(id); }
        };
    }, [id]);
    const now = () => (id && said.get(id)) || null;
    return useSyncExternalStore(subscribe, now, now);
}
