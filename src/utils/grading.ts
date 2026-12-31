import { api } from '../api';
import { QuizQuestion } from '../types';
import { useStore } from '../store';
import {
    formatOf, parseSequence, parseNumber, defaultTolerance, normalizeTyped, acceptedAnswers, spellingSlipOf,
    readPieces, arrangementsOf, foldPiece, formTested,
} from '../components/answer/formats';
import { markedNumber } from '../../server/typedNumber.js';
import { testsToGradeBy, runnableLanguage } from '../runner/languages';
import { runVerdict } from '../runner/verdict';
import { loadRunner } from '../runner/load';
import type { RunResult } from '../runner/protocol';
import { gotNoAnswer, isUnreached, slowCheckError, unreachedError } from './serverReach';

/** Result of grading one question — reported up exactly once. */
export interface GradedAnswer {
    correct: boolean;
    answer: string;
    /** `fallback` = the AI grader was unreachable and the server compared
     *  strings; a wrong verdict from it is not written as mastery evidence.
     *  `run` = the code was run against the question's tests on this device. */
    gradedBy: 'local' | 'ai' | 'fallback' | 'run';
    explanation: string;
    /** The checker declined to judge: not marked either way (assessments read it as wrong). */
    unsure?: boolean;
    /** Half right: a required part right, another missing, nothing false.
     *  Only with `correct` false, and recorded exactly as a wrong answer. */
    partial?: boolean;
    /**
     * Wrong on FORM alone, on a task that tests form (`formTested`): the
     * meaning was right. A typed gap graded on this device is all form (the
     * sentence fixes the meaning), so any miss there counts. The stream
     * offers one more try on it; `hint` points
     * at the slip without giving the answer ('' when there is none to show).
     */
    formMiss?: boolean;
    hint?: string;
    /** The run behind a `run` verdict: one row per test, or why the code was stopped. */
    run?: RunResult;
    /** Explain was pressed on the question before this answer
     *  (`useExplainHelp`): shown and marked as usual, recorded as no evidence. */
    helped?: boolean;
    /** With `fallback`: only the learner's yes to the model is missing
     *  (src/modelPermission.ts). The server's sentence, to show in place of
     *  "could not be reached". */
    refusal?: string;
}

/** Can this code question be graded by running it here, in the browser? */
function runsHere(question: QuizQuestion): boolean {
    return question.type === 'code' && !!useStore.getState().codeRunner
        && !!runnableLanguage(question.language) && testsToGradeBy(question.tests).length > 0;
}

/**
 * Only the computer can mark it: by a model, or by running code, for the page
 * that runs it comes from there. The study engine's word for the opposite is
 * `marksHere` (src/offline/engine/marks.js).
 */
export const needsComputer = (question: QuizQuestion): boolean => formatOf(question).grading !== 'local';

/**
 * A code answer in a language the runner knows, on a question that carries
 * tests: run the reference and the answer on them, here, and let the rows
 * decide. Null when the run cannot speak for the answer (see `runVerdict`),
 * and the model judges it instead.
 */
async function gradeByRunning(question: QuizQuestion, answer: string): Promise<GradedAnswer | null> {
    if (!runsHere(question)) return null;
    const language = runnableLanguage(question.language)!;
    const tests = testsToGradeBy(question.tests);
    let run: RunResult;
    try {
        const { checkCode } = await loadRunner();
        run = await checkCode(language, question.correct_answer, answer, tests);
    } catch {
        return null;
    }
    const correct = runVerdict(run);
    if (correct === null) return null;
    return { correct, answer, gradedBy: 'run', explanation: question.explanation, run };
}

const norm = (s: string) => s.toLowerCase().trim();

/**
 * Verdict for a locally graded format; null when the format needs the checker.
 * Mirror of `gradeLocally` in `server/answerFormats.js` — the two must agree,
 * because the client grades the feed and the quiz while the server grades the
 * placement probe, and the same answer must earn the same verdict on both.
 */
export function gradeLocally(
    question: QuizQuestion,
    answer: string,
    { forgiveSpelling = useStore.getState().forgiveSpelling }: { forgiveSpelling?: boolean } = {},
): boolean | null {
    if (formatOf(question).grading !== 'local') return null;
    if (question.type === 'sequence') {
        const given = parseSequence(answer);
        const key = parseSequence(question.correct_answer);
        if (!given || !key || given.length !== key.length) return false;
        return given.every((item, i) => item.trim() === key[i].trim());
    }
    if (question.type === 'assemble') {
        // The whole arrangement, or nothing: every gap holds the key's piece,
        // or every gap holds one declared other arrangement's. An empty gap
        // (null) matches no piece.
        const given = readPieces(answer, { holes: true });
        if (!given) return false;
        return arrangementsOf(question).some(a => a.length === given.length
            && a.every((p, i) => typeof given[i] === 'string' && foldPiece(given[i]) === foldPiece(p)));
    }
    if (question.type === 'fill_in') {
        const given = normalizeTyped(answer);
        // An empty box is not an accidental match against an empty key: a key
        // with nothing gradeable in it never survives normalisation.
        if (!given) return false;
        if (acceptedAnswers(question).includes(given)) return true;
        return !!forgiveSpelling && spellingSlipOf(question, answer) !== null;
    }
    if (question.type === 'numeric') {
        const key = parseNumber(question.correct_answer);
        const given = markedNumber(answer, question.correct_answer, key);
        if (given === null || key === null) return false;
        const stated = Number(question.tolerance);
        const tol = Number.isFinite(stated) && stated >= 0 ? stated : defaultTolerance(question.correct_answer);
        // The same hair of slack the server allows: 0.1 + 0.2 is not 0.3, and a
        // difference of exactly the tolerance must still pass.
        return Math.abs(given - key) <= tol * (1 + 1e-9) + 1e-12;
    }
    return norm(answer) === norm(question.correct_answer);
}

/**
 * Grade one answer the way every question surface does: closed formats by
 * local match, open ones through the checker with an honest fallback when it
 * answers with an error, and an `isUnreached` throw when the computer could
 * not be reached at all (no verdict, nothing to record). The feed and the
 * quiz carrying their own copies, with slightly different fallbacks, leaves a
 * format added to one silently ungradeable in the other — so there is exactly
 * one.
 */
export async function gradeAnswer(
    question: QuizQuestion,
    answer: string,
    { nodeId }: { nodeId?: number | null } = {},
): Promise<GradedAnswer> {
    const form = formTested(question);
    const local = gradeLocally(question, answer);
    if (local !== null) {
        // A typed gap that tests form is all form: a miss there is a form miss,
        // with no hint to give but the generic one.
        const formMiss = form && !local && question.type === 'fill_in' && !!normalizeTyped(answer);
        return { correct: local, answer, gradedBy: 'local', explanation: question.explanation, ...(formMiss ? { formMiss: true, hint: '' } : {}) };
    }
    if (question.type === 'code') {
        const ran = await gradeByRunning(question, answer);
        if (ran) return ran;
    }
    try {
        const res = await api.checkAnswer(question.question, question.correct_answer, answer, {
            format: question.type,
            language: question.language,
            tests: question.type === 'code' ? question.tests : undefined,
            // A task that tests form: the server then marks the form, in the
            // language of the topic's course, the language every explanation
            // is written in.
            ...(form ? { testsForm: true } : {}),
            ...(nodeId ? { nodeId } : {}),
        });
        return {
            correct: !!res.correct,
            answer,
            gradedBy: res.graded === false ? 'fallback' : 'ai',
            explanation: res.explanation || question.explanation,
            ...(res.unsure ? { unsure: true } : {}),
            ...(res.partial && !res.correct ? { partial: true } : {}),
            ...(form && res.formMiss && !res.correct ? { formMiss: true, hint: typeof res.hint === 'string' ? res.hint : '' } : {}),
        };
    } catch (err) {
        // No answer from the computer at all: there is no verdict to give. A
        // letter-by-letter comparison here marked a right answer in other
        // words "Not quite" on a phone that had lost the computer, so the
        // question says it could not be checked and keeps the answer instead
        // (`isUnreached` at the caller). A timeout may be a slow model on a
        // server that is fine: the probe decides which it was.
        if (await gotNoAnswer(err)) throw isUnreached(err) ? err : unreachedError();
        // Timed out with the computer there (a slow model, or an answer that
        // came in while the probe was out): still no verdict from the checker,
        // so none is made up here either.
        if ((err as { timedOut?: unknown } | null)?.timedOut === true) throw slowCheckError();
        // A 200 whose JSON ends early (the connection closed mid-body): the
        // checker's verdict never arrived whole, so there is none to show.
        if (err instanceof SyntaxError) throw unreachedError();
        // The server answered with an error: the same bare comparison the
        // server would have made, and reported as such so it is never written
        // as evidence.
        // On a form task every letter counts, but capitals and punctuation
        // only when the task is about them, which a bare comparison cannot
        // tell: the server's fallback leaves both out the same way.
        const same = form ? normalizeTyped(answer) === normalizeTyped(question.correct_answer) : norm(answer) === norm(question.correct_answer);
        const refused = (err as { data?: { modelPermission?: boolean } } | null)?.data?.modelPermission === true;
        return { correct: same, answer, gradedBy: 'fallback', explanation: question.explanation, ...(refused ? { refusal: (err as Error).message } : {}) };
    }
}

/**
 * No verdict came: the checker could not be reached, or gave none it could
 * read, and the bare comparison behind it found no match. Not `unsure`, which
 * is a verdict. An assessment leaves such an answer out of its score and its
 * total, as it does a reported question; a drill offers it again.
 */
export function notMarked(graded: Pick<GradedAnswer, 'correct' | 'gradedBy' | 'unsure'>): boolean {
    return graded.gradedBy === 'fallback' && !graded.unsure && !graded.correct;
}
