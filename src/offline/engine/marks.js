// Which answers are marked without the computer: those with one right answer,
// compared here. Any other needs a model, and code the page it runs in, which
// comes from the computer too. A check drawn here asks nothing else, for what
// nobody marks is left out of its score. The page's word for the opposite is
// `needsComputer` in src/utils/grading.ts.
import { ANSWER_FORMATS } from '../../../server/answerFormats.js';

export const marksHere = (question) => (ANSWER_FORMATS[question.type] ?? ANSWER_FORMATS.multiple_choice).grading === 'local';
