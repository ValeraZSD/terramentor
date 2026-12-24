// Which answers are marked without the computer: those with one right answer,
// compared here. Any other needs a model, and code the page it runs in, which
// comes from the computer too. A check drawn here asks nothing else, for what
// nobody marks is left out of its score. The page's word for the opposite is
// `needsComputer` in src/utils/grading.ts.
import { ANSWER_FORMATS } from '../../../server/answerFormats.js';
import { checkNodeIds } from '../../../server/comparisonTopics.js';
import { MIN_GATE_QUESTIONS } from '../../../server/mastery.js';
import { provenSitting } from '../../../server/questionTrust.js';
import { getGateConfig } from '../../../server/settingsStore.js';

export const marksHere = (question) => (ANSWER_FORMATS[question.type] ?? ANSWER_FORMATS.multiple_choice).grading === 'local';

/** What the server would judge the check by, from the questions this copy has. */
const provenHere = ({ nodeId, asked, score, total }) => provenSitting({ nodeId: Number(nodeId), nodeIds: checkNodeIds(nodeId), asked: Array.isArray(asked) ? asked : null, score, total });

/**
 * Has this copy every question the check asked? Drawn at the computer, it may
 * have asked some written since the download. The server leaves out what is not
 * in the bank, so here half a check would be judged as a whole one.
 */
export const judgedHere = (check) => {
    const proven = provenHere(check);
    return proven.total >= MIN_GATE_QUESTIONS && proven.total === Number(check.total);
};

/**
 * Does a check the computer has count here? By the questions of it that this
 * copy has, where those come to what the whole came to: four right answers out
 * of four are no pass when the other four, written since, were wrong.
 */
export const countsHere = (check) => {
    const proven = provenHere(check), { checkPass } = getGateConfig();
    return proven.total < MIN_GATE_QUESTIONS || (proven.score / proven.total >= checkPass) === (Number(check.score) / Number(check.total) >= checkPass);
};
