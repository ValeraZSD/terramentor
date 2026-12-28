/**
 * A quiz written while somebody waits for it: every question is put to the
 * verifier as soon as it is written, and one that fails is replaced.
 *
 * One call still writes the whole set (it sees its own questions, so it does
 * not repeat itself, and the topic's material is sent once). The set is read
 * out of the reply as it streams, and each finished question starts its check
 * at once. The questions that fail are then asked for again, only as many as
 * are missing, in at most `MAX_EXTRA_ROUNDS` rounds and never past
 * `mostWritten` in all. A first round of at least `TELLING_FAILURES` questions
 * that all fail ends the run: the same model on the same material would most
 * likely fail again.
 *
 * What is stored, and when, is `finalizeQuiz`'s and `writeVetVerdicts`'s rule:
 * a round is saved when its reply is complete, stamped pending, and the
 * verdicts are written together at the end (or at a cancel). So a bank half
 * checked is never drawn as a check, and a crash leaves pending questions for
 * the background chain.
 */
import { firstChoice } from './aiJobs.js';
import { KeyedError } from './clientError.js';
import { isLocalNetworkUrl } from './netSafety.js';
import {
    appendToQuiz, askedKey, checkLessons, finalizeQuiz, nothingPassed, questionChecker, questionKey, readQuizQuestion, shapeQuizReply, writeVetVerdicts,
} from './studyMaterial.js';

/** How often the failed questions are asked for again before the set is left short. */
export const MAX_EXTRA_ROUNDS = 2;
/** The most questions one run stores and checks, replacements included, unless the first reply alone runs over. */
export const mostWritten = (target) => Math.ceil(target * 1.5);
/** Fewer failures than this are bad luck, not a model that cannot write for the topic. */
const TELLING_FAILURES = 3;
/** Questions checked at the same time. */
const CHECKS_AT_ONCE = 2;

/**
 * Reads the objects of a JSON array out of text that is still arriving. Only
 * complete objects are given out; one it cannot parse is skipped, since the
 * full reply is parsed again, with repairs, when it has ended.
 */
export function arrayReader() {
    let text = '';
    let at = 0;
    let depth = 0;
    let start = -1;
    let inString = false;
    let inArray = false;
    return (chunk) => {
        text += chunk;
        const found = [];
        for (; at < text.length; at++) {
            const c = text[at];
            if (inString) {
                // A backslash takes the next character with it, once that is here.
                if (c === '\\') {
                    if (at + 1 >= text.length) break;
                    at++;
                } else if (c === '"') inString = false;
                continue;
            }
            if (!inArray) { if (c === '[') inArray = true; continue; }
            if (c === '"' && depth > 0) inString = true;
            else if (c === '{') { if (depth++ === 0) start = at; }
            else if (c === '}' && depth > 0 && --depth === 0) found.push(text.slice(start, at + 1));
        }
        return found;
    };
}


/**
 * Whether checks may run while the writer is still writing. Not on a model on
 * this computer or network: it serves one request at a time, so a check would
 * wait behind the writer until its own time ran out, or swap the writer out.
 */
async function canCheckWhileWriting() {
    const settings = ['questions', 'checks'].map(job => firstChoice(job));
    for (const s of settings) {
        if (s.provider === 'ollama') {
            if (!/:cloud\b/i.test(s.model ?? '')) return false;
        } else if (await isLocalNetworkUrl(s.baseUrl)) return false;
    }
    return true;
}

/**
 * @param {object} o
 * @param {number} o.nodeId
 * @param {number} o.target how many questions were asked for
 * @param {(ask: { count: number, more: null | { written: string[], failed: { question: string, reason: string }[] }, onText: (chunk: string) => void }) => Promise<string>} o.write
 *   one writer call; hands its text on as it arrives and resolves with all of it
 * @param {boolean} [o.together] check while the writer is still writing; worked out from the models when not given
 * @param {(step: { writing: boolean, written: number, ready: number, total: number, replacing: number }) => void} [o.onStep]
 *   `ready` never goes down and `total` never changes; `written` goes down only when a
 *   later round starts, by the questions that failed; `replacing` says how many of those are asked for again
 */
export async function writeCheckedQuiz({ nodeId, target, questionType, includeGhosts = false, decayDays, fromLessons = false, signal, write, onStep, together = null }) {
    // Ends the checks already under way when the writer itself fails.
    const stop = new AbortController();
    const checkSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    const early = together ?? await canCheckWhileWriting();
    const check = questionChecker(nodeId, { taught: fromLessons ? checkLessons(nodeId) : '', signal: checkSignal });

    const verdictOf = new Map();   // questionKey → promise of the verdict
    const settled = new Map();     // questionKey → verdict
    const passed = (v) => v?.ok === true && v.available !== false;
    let running = 0;
    const waiting = [];
    const next = () => {
        while (running < CHECKS_AT_ONCE && waiting.length) {
            running++;
            const done = () => { running--; next(); };
            waiting.shift()().then(done, done);
        }
    };
    const startCheck = (question) => {
        const key = questionKey(question);
        if (verdictOf.has(key)) return verdictOf.get(key);
        const p = new Promise((resolve, reject) => {
            waiting.push(() => check(question).then((v) => { settled.set(key, v); resolve(v); report(); }, reject));
        });
        // Awaited below, unless the run ends first.
        p.catch(() => { });
        verdictOf.set(key, p);
        next();
        return p;
    };

    let quizId = null;
    let left = mostWritten(target); // questions that may still be added
    let own = [];                  // every stored question of this run, in order
    let writing = false;
    let written = 0;
    let ready = 0;
    let replacing = 0;
    const report = () => {
        ready = Math.max(ready, [...settled.values()].filter(passed).length);
        onStep?.({ writing, written: Math.min(written, target), ready: Math.min(ready, target), total: target, replacing });
    };
    const allows = { questionType };

    let failure = null;
    try {
        for (let round = 0; round <= MAX_EXTRA_ROUNDS; round++) {
            const verdict = (q) => settled.get(questionKey(q));
            const failed = own.filter(q => verdict(q)?.ok === false).map(q => ({ question: q.question, reason: verdict(q).reason }));
            const missing = Math.min(target - (own.length - failed.length), left);
            if (round > 0 && missing <= 0) break;
            // Questions that are only short of the number asked for replace nothing.
            replacing = Math.min(failed.length, missing);
            // Only what still stands counts as written: the failed ones are being replaced.
            written = own.length - failed.length;
            writing = true;
            report();

            const read = arrayReader();
            // A new question may not repeat one the quiz keeps, nor a failed one
            // as it was; a failed one put right is welcome.
            const seen = new Set(own.map(questionKey));
            const kept = new Set(own.filter(q => verdict(q)?.ok !== false).map(askedKey));
            const isNew = (q) => !kept.has(askedKey(q)) && !seen.has(questionKey(q)) && !!seen.add(questionKey(q));
            const alreadyRead = new Map();   // askedKey → question, read while the reply came in
            const onText = (chunk) => {
                for (const text of read(chunk)) {
                    const question = readQuizQuestion(text, nodeId, allows);
                    if (!question || kept.has(askedKey(question)) || seen.has(questionKey(question)) || alreadyRead.has(askedKey(question))) continue;
                    // More than were asked for is not checked before it is known to be kept.
                    if (round > 0 && alreadyRead.size >= missing) continue;
                    alreadyRead.set(askedKey(question), question);
                    written++;
                    if (early) startCheck(question);
                    report();
                }
            };

            let fresh;
            try {
                let reply = '';
                try {
                    reply = await write({
                        count: missing,
                        more: round > 0 ? { written: own.map(q => q.question), failed } : null,
                        onText,
                    });
                } catch (err) {
                    // A replacement that arrived whole before the call broke is kept,
                    // unless the model declined: nothing of that reply is used.
                    if (round === 0 || signal?.aborted || !alreadyRead.size || err?.finishReason === 'content_filter') throw err;
                    console.warn(`[Quiz] A replacement reply for node ${nodeId} broke off (${err.message}); kept ${alreadyRead.size} question(s) of it`);
                }
                if (round === 0) {
                    const quiz = finalizeQuiz(nodeId, reply, includeGhosts, { decayDays, questionType, fromLessons });
                    quizId = quiz.id;
                    fresh = quiz.questions.filter(q => !q.isGhost);
                } else {
                    let shaped = [];
                    try { shaped = shapeQuizReply(nodeId, reply, allows).filter(isNew); } catch { /* cut off, or nothing usable in it */ }
                    // Already counted, and perhaps passed: a cut-off reply does not lose them.
                    if (!shaped.length) shaped = [...alreadyRead.values()];
                    // Nothing new in this reply: the next round asks once more.
                    if (!shaped.length) continue;
                    // More than were missing is not kept: the learner asked for a number.
                    fresh = appendToQuiz(quizId, shaped.slice(0, missing));
                }
            } catch (err) {
                // The questions that passed are a quiz without the replacements;
                // only a cancel, or a first round with nothing, ends the run.
                if (round === 0 || signal?.aborted) throw err;
                console.warn(`[Quiz] Could not replace ${missing} question(s) for node ${nodeId}: ${err.message}`);
                break;
            }
            // The quiz was deleted meanwhile.
            if (!fresh.length) break;
            own = own.concat(fresh);
            // A reply that broke off or repeated itself counts only for what it added.
            left -= fresh.length;
            writing = false;
            written = Math.max(written, own.length - failed.length);
            report();

            const verdicts = await Promise.all(fresh.map(startCheck));
            // A verifier that answered about none of them would not answer about more.
            if (verdicts.every(v => v?.available === false)) break;
            if (round === 0 && fresh.length >= TELLING_FAILURES && verdicts.every(v => v?.ok === false && v.available !== false)) break;
        }
    } catch (err) {
        failure = err;
    } finally {
        // Checks of a reply that failed, or of a question that was not kept.
        stop.abort();
    }

    if (quizId == null) throw failure;
    // What was decided before a cancel is still written; what was not stays
    // pending, and the background chain asks later.
    const outcome = writeVetVerdicts(nodeId, quizId, own, own.map(q => settled.get(questionKey(q))));
    if (failure) throw failure;
    if (!outcome.questions.some(q => q && !q.isGhost)) throw outcome.dropped.length ? nothingPassed() : new KeyedError('Quiz not found');
    return { id: quizId, questions: outcome.questions, dropped: outcome.dropped, unverified: outcome.unverified };
}
