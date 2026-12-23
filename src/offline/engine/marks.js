// Which answers are marked on the device that shows the question, without a
// model: those with one right answer, and code this browser runs against its
// tests. A check drawn here asks nothing else, for what nobody marks is left
// out of its score. The page's word for the same is `needsComputer` in
// src/utils/grading.ts.
import db from '../../../server/database.js';
import { ANSWER_FORMATS } from '../../../server/answerFormats.js';
import { runnableLanguage, testsToGradeBy } from '../../runner/languages.ts';

const runs = () => db.prepare("SELECT value FROM settings WHERE key = 'code_runner'").pluck().get() !== 'off';

export const marksHere = (question) => (ANSWER_FORMATS[question.type] ?? ANSWER_FORMATS.multiple_choice).grading === 'local'
    || (question.type === 'code' && runnableLanguage(question.language) !== null && testsToGradeBy(question.tests).length > 0 && runs());
