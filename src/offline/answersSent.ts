// One word once the answers that waited on this device are with the computer:
// for whoever was told under the header how many wait, and for those from before
// this page was opened, which no screen of it shows.
import { onServerReachChange, serverDown } from '../utils/serverReach';
import { onAnswerSettled } from './answerSender';
import { allAnswers, answersRead, countsAsAnswer, onAnswersChange, waitingAnswers } from './answerStore';
import { coursesOpen } from './courses';

/**
 * Told how many, when the last of them has gone. One that was taken back was
 * not sent, one that was refused is said elsewhere, and so is what a mastery
 * check came to: checks alone need no word here.
 */
export function onAnswersSent(tell: (count: number) => void): void {
    const owed = new Set<string>(), older = new Set<string>();
    let sent = 0, unsaid = false;
    const owe = () => {
        for (const a of waitingAnswers()) if (countsAsAnswer(a) && (coursesOpen() || older.has(a.id))) owed.add(a.id);
    };
    const look = () => {
        const still = new Set(allAnswers().filter(a => a.refused === undefined).map(a => a.id));
        for (const id of owed) if (!still.has(id)) owed.delete(id);
        if (owed.size || serverDown()) return;
        if (unsaid) tell(sent);
        sent = 0;
        unsaid = false;
    };
    onServerReachChange(() => {
        if (serverDown()) return owed.clear();
        owe();
        look();
    });
    onAnswerSettled(({ answer: { id, kind }, outcome }) => {
        if (outcome !== 'recorded' || !owed.delete(id)) return;
        sent++;
        if (kind !== 'check') unsaid = true;
    });
    // An answer leaves the store a moment before it is said why.
    onAnswersChange(() => queueMicrotask(look));
    void answersRead.then(() => {
        for (const a of waitingAnswers()) older.add(a.id);
        if (!serverDown()) owe();
    });
}
