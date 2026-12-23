// One word once the answers that waited on this device are with the computer:
// for whoever was told under the header how many wait, and for those from before
// this page was opened, which no screen of it shows.
import { onServerReachChange, serverDown } from '../utils/serverReach';
import { allAnswers, answersRead, countsAsAnswer, onAnswersChange, waitingAnswers, type WaitingAnswer } from './answerStore';
import { coursesOpen } from './courses';

/**
 * Told how many, when the last of them has gone. One that was refused is said
 * elsewhere, and so is what a mastery check came to: checks alone need no word here.
 */
export function onAnswersSent(tell: (count: number) => void): void {
    const owed = new Map<string, WaitingAnswer['kind']>(), older = new Set<string>();
    let sent = 0, unsaid = false;
    const owe = () => {
        for (const a of waitingAnswers()) if (countsAsAnswer(a) && (coursesOpen() || older.has(a.id))) owed.set(a.id, a.kind);
    };
    onServerReachChange(() => { if (serverDown()) owed.clear(); else owe(); });
    onAnswersChange(() => {
        if (!owed.size) return;
        const still = new Map(allAnswers().map(a => [a.id, a]));
        for (const [id, kind] of owed) {
            const answer = still.get(id);
            if (answer && answer.refused === undefined) continue;
            owed.delete(id);
            if (answer) continue;
            sent++;
            if (kind !== 'check') unsaid = true;
        }
        if (owed.size) return;
        if (unsaid) tell(sent);
        sent = 0;
        unsaid = false;
    });
    void answersRead.then(() => {
        for (const a of waitingAnswers()) older.add(a.id);
        if (!serverDown()) owe();
    });
}
