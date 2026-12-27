/**
 * Authoring one topic's study material — quizzes and flashcards.
 *
 * The per-node endpoints and the bulk generator (server/bulkGen.js) run this same
 * code, so a bulk quiz is indistinguishable from the one the mastery check makes.
 * Prompt building, parsing, the honesty filters and the DB write live here;
 * callers decide when to run them.
 *
 * Nothing here talks to Express or decides scheduling policy: `decayDays` is
 * passed in.
 */
import db from './database.js';
import { BY_APP, softDelete } from './softDelete.js';
import { questionSource, AI_PROMPTS, aiProvenance, generateResponse, TAUGHT_TEXT_CHARS } from './ai.js';
import { languagePiece, nodeContext, sourceFor } from './promptContext.js';
import { parseJsonWithRepair, escapeLatexBackslashes } from './agentic.js';
import { normalizeQuestionFormat } from './answerFormats.js';
import { questionDefects, verifyQuestion, checkItemKeys } from './feedQuality.js';
import { getGhostQuestions } from './dailyPlan.js';
import { taughtLesson } from './lessonSources.js';
import { MIN_GATE_QUESTIONS } from './mastery.js';
import {
    isUnverified, isPending, markUnverified, markPending, markConfirmed, settleFormFlag, REVERIFY_BASE_WAIT_MS,
} from './questionTrust.js';
import { KeyedError } from './clientError.js';
import { rejected as turnedDown } from './failureFacts.js';
import { getLanguage, getNodeLanguage } from './language.js';
import { normalizeSpeechMarks, speechMarksColumn, scriptsOf } from './speechMarks.js';
import { lessonCardSource, lessonCardRoom, courseCardKeys, cardKey, knownTerms, LESSON_CARDS_MAX } from './lessonCards.js';
import { parseJsonOrNull } from './jsonRepair.js';
import { bankOf, checkOpenFor } from './questionLog.js';
import { sameWords } from './reask.js';

/**
 * What a saved bank is called in the library: its topic's title (as an imported
 * course's banks are), or 'Mastery check' when the node is gone.
 *
 * Never a word plus the date: a stored title would freeze one machine's date
 * format into the library, and a date names nothing.
 */
export function bankTitle(nodeId) {
    try {
        const title = db.prepare('SELECT title FROM live_nodes nodes WHERE id = ?').get(nodeId)?.title;
        if (title && title.trim()) return title.trim().slice(0, 200);
    } catch { /* a missing node is not worth failing an authored bank over */ }
    return 'Mastery check';
}

/**
 * What a topic's mastery check is written from beside its outline: the
 * lessons the learner was taught (`taughtLesson`), once every part its plan
 * names is written. Asked in order after those parts, a check written from the
 * outline alone could ask something in the topic's scope that no part taught.
 *
 * '' (the check stays scope-based, as before) for a topic with no lesson, for
 * one whose last part is not written yet (a check taken early proves the
 * topic, like a head start), and for a REVIEW: a head start's check proves a
 * topic the learner already knows, which is wider than the recap they get.
 */
export function checkLessons(nodeId) {
    const plan = db.prepare(`SELECT content, meta FROM feed_items WHERE node_id = ? AND kind = 'plan' LIMIT 1`).get(nodeId);
    if (!plan || parseJsonOrNull(plan.meta)?.headStart) return '';
    const parts = parseJsonOrNull(plan.content)?.parts;
    if (!Array.isArray(parts) || !parts.length) return '';
    const have = new Set(db.prepare(`SELECT seq FROM feed_items WHERE node_id = ? AND kind = 'lesson'`).all(nodeId).map(r => r.seq));
    if (!parts.every((_, i) => have.has(i * 2 + 1))) return '';
    return taughtLesson(nodeId, TAUGHT_TEXT_CHARS);
}

/**
 * The lessons a bank's answer check reads: the topic's lessons as they are now
 * when the bank was written from them (`quizzes.origin = 'lesson'`), else ''.
 * A part reported since is not read, like the feed's re-check.
 */
export function bankLessons(quizId) {
    const row = db.prepare('SELECT node_id, origin FROM live_quizzes quizzes WHERE id = ?').get(quizId);
    return row?.origin === 'lesson' ? taughtLesson(row.node_id, TAUGHT_TEXT_CHARS) : '';
}

// `quizzes.generated_by` exists since this day. An older row without it is the
// app's own: a person's bank arrives in a course file, and those came later.
const BANKS_NAME_THEIR_MODEL_SINCE = '2026-09-14';

/**
 * The app's banks of a topic that were written before it had lessons to write
 * from (`origin` NULL, `generated_by` set) and that no learner has answered:
 * no question of theirs in `question_log` (a copy asked elsewhere has the same
 * uuid), no `quiz_attempts` row. Once the
 * topic is taught, a bank written from its lessons replaces them
 * (`generateMaterial`). A bank with an answer stays, and so does a person's
 * bank (no `generated_by`).
 * A bank older than the `generated_by` column counts as the app's too, unless
 * a course file put a question in it (`course_base`, as `topic/question`). It is also older than
 * `question_log`, so any check or quiz evidence on its topic keeps it.
 */
export function unansweredOutlineBanks(nodeId) {
    return db.prepare(`
        SELECT q.id FROM live_quizzes q
        WHERE q.node_id = ? AND q.origin IS NULL
          AND (q.generated_by IS NOT NULL OR (
              q.created_at < '${BANKS_NAME_THEIR_MODEL_SINCE}'
              AND NOT EXISTS (SELECT 1 FROM mastery_evidence e WHERE e.node_id = q.node_id AND e.evidence_type IN ('mastery_check', 'quiz'))
              AND NOT EXISTS (
                  SELECT 1 FROM json_each(CASE WHEN json_valid(q.questions) THEN q.questions ELSE '[]' END) je
                  JOIN live_nodes n ON n.id = q.node_id
                  JOIN course_base b ON b.kind = 'question' AND b.uuid = n.uuid || '/' || json_extract(je.value, '$.uuid'))
          ))
          AND NOT EXISTS (SELECT 1 FROM question_log l WHERE l.quiz_id = q.id)
          AND NOT EXISTS (
              SELECT 1 FROM json_each(CASE WHEN json_valid(q.questions) THEN q.questions ELSE '[]' END) je
              JOIN question_log l ON l.question_uuid = json_extract(je.value, '$.uuid'))
          AND NOT EXISTS (SELECT 1 FROM quiz_attempts a WHERE a.quiz_id = q.id)
        ORDER BY q.id
    `).pluck().all(nodeId);
}

const lessonBanks = (nodeId) => db.prepare("SELECT questions FROM live_quizzes quizzes WHERE node_id = ? AND origin = 'lesson'").all(nodeId);

/**
 * Is a taught topic owed a check written from its lessons? Yes when
 * `checkLessons` has them and the topic holds a bank that
 * `unansweredOutlineBanks` names. The feed asks for it once per topic (plan
 * meta `lessonCheck`, feedGen.js `pendingMaterial`); a bank from that try that
 * is still too small (its questions waiting on a verifier, or too few kept)
 * takes over later or not at all (`retireOutlineBanks`), and is never written
 * again.
 */
export function checkWantsLessons(nodeId) {
    return unansweredOutlineBanks(nodeId).length > 0 && !!checkLessons(nodeId);
}

const retireLater = new Map(); // nodeId -> timer

/**
 * Withdraw a taught topic's `unansweredOutlineBanks` once its banks from the
 * lessons can hold a check by themselves: at least MIN_GATE_QUESTIONS
 * questions a verifier confirmed. Run when such a bank is written and when one
 * of its questions is confirmed later (feedGen.js `reverifyOne`), so a bank
 * written while the verifier was away still takes over. Withdrawn the app's
 * way (soft delete, BY_APP, never offered for Restore), with the feed plan's
 * placement of their questions by part (`bankParts`), so the stream places the
 * bank it asks now. A bank answered meanwhile is no longer named and stays.
 * A bank whose check may be open on a screen waits until it is answered or an
 * hour has gone by: withdrawn in between, those answers would prove nothing.
 * No model call. Returns how many banks went.
 */
export function retireOutlineBanks(nodeId) {
    const proven = lessonBanks(nodeId).reduce((n, r) => {
        const qs = parseJsonOrNull(r.questions);
        return n + (Array.isArray(qs) ? qs.filter(q => q && !q.isGhost && !isUnverified(q)).length : 0);
    }, 0);
    if (proven < MIN_GATE_QUESTIONS || !checkLessons(nodeId)) return 0;
    const all = unansweredOutlineBanks(nodeId);
    const old = all.filter(id => !checkOpenFor(id));
    if (old.length < all.length && !retireLater.has(nodeId)) {
        retireLater.set(nodeId, setTimeout(() => {
            retireLater.delete(nodeId);
            try { retireOutlineBanks(nodeId); } catch (err) { console.warn('[StudyMaterial] An older bank was not replaced:', err?.message); }
        }, Math.max(...all.map(checkOpenFor)) + 1000).unref());
    }
    if (!old.length) return 0;
    let retired = 0;
    db.transaction(() => {
        for (const id of old) if (softDelete('quizzes', id, { by: BY_APP })) retired++;
        const plan = db.prepare("SELECT id, meta FROM feed_items WHERE node_id = ? AND kind = 'plan' LIMIT 1").get(nodeId);
        const meta = parseJsonOrNull(plan?.meta);
        if (meta && 'bankParts' in meta) {
            delete meta.bankParts;
            db.prepare('UPDATE feed_items SET meta = ? WHERE id = ?').run(JSON.stringify(meta), plan.id);
        }
    })();
    console.log(`[StudyMaterial] The check from the lessons replaced ${retired} unanswered older bank(s)`);
    return retired;
}

/**
 * Build the prompt for a node's quiz, folding in the node's weak past
 * performance so the model can target known gaps. `taught` is the lesson text
 * the prompt carries (`checkLessons`), '' when it is scope-based: the caller
 * hands it to `finalizeQuiz` as `fromLessons`, so the bank says which it is.
 * `call` is the contract row the prompt is sent as (promptContract.js); the
 * topic context's `manifest` comes back with it, for the call's options.
 * `more`: what this quiz has already (`written`, the stems) and which of those
 * failed their check (`failed`), when the call only replaces those; with
 * `retake`, `written` is what the learner was asked before.
 */
export function buildQuizPrompt(nodeId, questionCount, questionType, call = 'material.check', more = null) {
    const { text: context, manifest } = nodeContext(nodeId, { call });
    const taught = checkLessons(nodeId);
    let pastPerformance = [];
    try {
        const weakQuizzes = db.prepare(`
            SELECT n.title FROM quiz_attempts qa JOIN live_quizzes q ON q.id = qa.quiz_id JOIN live_nodes n ON n.id = q.node_id
            WHERE n.id = ? AND qa.score * 100.0 / qa.total < 70
        `).all(nodeId);
        pastPerformance = weakQuizzes.map(w => w.title);
    } catch { /* no history is the normal case for a new topic */ }
    return { ...AI_PROMPTS.quiz_generator(context, questionCount, questionType, pastPerformance, taught, more), taught, manifest };
}

/**
 * The language a topic's course teaches, as the card prompt names it, or null
 * when it teaches none (or one whose script the speech check cannot read):
 * then cards carry no speech marks and the prompt does not ask for them.
 */
export function taughtLanguage(nodeId) {
    let code = null;
    try {
        code = db.prepare(`SELECT p.learning_language AS code FROM live_nodes n
            JOIN live_projects p ON p.id = n.project_id WHERE n.id = ?`).get(nodeId)?.code;
    } catch { return null; }
    const lang = getLanguage(code);
    return lang && scriptsOf(lang.code) ? { code: lang.code, name: lang.name } : null;
}

/**
 * The card writer's prompt, sent as contract row `call`, with its context's
 * `manifest`, and as `check` what the cards' check reads
 * (`finalizeFlashcards`): the material the writer is handed, the topic's
 * written lesson parts among it, built at the same moment, so the two read one
 * topic.
 */
export function buildFlashcardPrompt(nodeId, count, call = 'material.cards') {
    const { text: context, manifest } = nodeContext(nodeId, { call, lessons: true });
    return { ...AI_PROMPTS.flashcard_generator(context, count, taughtLanguage(nodeId)), manifest, check: cardCheckSource(nodeId) };
}

/**
 * What a topic's card check reads: its material, the lesson (`lessons`: the
 * text the cards were written from, or `true` for the topic's written parts
 * as the one lesson reader gives them, the default), and the course's
 * language line (promptContext.js).
 */
export function cardCheckSource(nodeId, { lessons = true } = {}) {
    return { source: sourceFor(nodeId, { lessons }).text, language: languagePiece(nodeId).text, locale: getNodeLanguage(nodeId)?.code };
}

/**
 * The card writer's prompt over the topic's written lesson (`lessonCardSource`),
 * for `keep` cards. It is asked for more when the course already has cards
 * (up to twice as many): a writer told "at most 12" spends some of them on
 * words the course has, those are dropped, and the lesson's next words would
 * never be written. What is kept is still the first `keep` new ones, in the
 * writer's order, most useful first. `check` is what the cards' check reads:
 * the topic's material and the same lesson text.
 */
export function buildLessonCardPrompt(nodeId, keep, lesson) {
    const known = knownTerms(nodeId);
    const ask = Math.min(keep * 2, keep + known.length);
    const { text: context, manifest } = nodeContext(nodeId, { call: 'material.lesson_cards' });
    return {
        ...AI_PROMPTS.lesson_card_writer(context, lesson, ask, taughtLanguage(nodeId), known),
        manifest,
        check: cardCheckSource(nodeId, { lessons: lesson }),
    };
}

// A saved quiz is reused by every mastery check on its topic, and the gate must
// produce a verdict with no model in the room — so a format that needs the
// checker (an open answer, code) is admitted only when the learner asked
// for it by name. Locally graded formats are always welcome.
const formatsFor = (questionType) => (format, id) => format.grading === 'local' || id === questionType;

/**
 * One question as the model wrote it, normalized, or null with why. Dropped is
 * any question that cannot be graded honestly: no placeholder options, no
 * guessed key. The format registry matches the intended answer to a real option
 * and shuffles the options (every grader matches by string value).
 * @returns {{ question: object | null, defects?: string[] }}
 */
function shapeQuestion(raw, nodeId, allow) {
    if (!raw || typeof raw !== 'object') return { question: null };
    const shaped = normalizeQuestionFormat(raw, { allow });
    if (!shaped) return { question: null }; // unknown or disallowed format, or no honest key
    // Rebuilt from what the format kept, as the feed and the importer do.
    // Merged onto the model's object instead, a field the format DROPPED
    // (an `accept` naming a piece twice, an unvetted distractor) would
    // survive beside the honest ones and be trusted by the verifier.
    const question = { question: raw.question, type: raw.type, ...shaped };
    // The feed's mechanical gate, here because this quiz can be a mastery
    // check: it catches duplicate options written two ways, an empty
    // explanation and a true/false phrased as a question. Deterministic, no
    // model call; a dropped question beats an unanswerable one.
    const defects = questionDefects(question, nodeId);
    return defects.length ? { question: null, defects } : { question };
}

const stemOf = (q) => String(q?.question ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** What a question asks and the answer it takes: two that share this ask the same thing. */
export const askedKey = (q) => JSON.stringify([stemOf(q), q?.template ?? null, q?.correct_answer ?? null]);

/**
 * Which question this is, to the last choice, whatever order the choices were
 * shuffled into: one put right in any of these is another question to check.
 */
export const questionKey = (q) => {
    // `tokens`, an assembly's shuffled pieces, are its key and distractors again.
    const lists = ['options', 'items', 'distractors', 'accept'].map(k => (Array.isArray(q?.[k]) ? q[k].map(v => JSON.stringify(v)).sort() : null));
    const rest = ['type', 'template', 'reuse', 'unit', 'tolerance', 'language', 'tests'].map(k => q?.[k] ?? null);
    return JSON.stringify([askedKey(q), lists, rest]);
};

/** One complete question object read out of a reply still being written, or null (`quizWriter.js`). */
export function readQuizQuestion(text, nodeId, { questionType = null } = {}) {
    try {
        return shapeQuestion(parseJsonWithRepair(escapeLatexBackslashes(text, { lineBreaks: true })), nodeId, formatsFor(questionType)).question;
    } catch { return null; }
}

/** A key without what only typesets the whole of it: "$0.5$" is "0.5". */
const plainKey = (q) => (typeof q?.correct_answer === 'string'
    ? q.correct_answer.replace(/^\s*(?:(\$+|`+|\*\*)([^$`]+)\1|\\\((.+)\\\))\s*$/su, '$2$3').trim() : JSON.stringify(q?.correct_answer ?? null));
const numbersIn = (text) => (text.match(/\p{Nd}+(?:[.,]\p{Nd}+)*/gu) ?? []).sort().join(' ');

/** The same words with the same answer. */
const sameTask = (a, b) => stemOf(a) === stemOf(b) && JSON.stringify(a?.template ?? null) === JSON.stringify(b?.template ?? null) && plainKey(a) === plainKey(b);

/** A short key is a symbol, where a capital counts: "Co" is not "CO". @param {string} k */
const foldKey = (k) => (k.length > 3 ? k.toLowerCase() : k);

/** Does one question ask what the other asked: the same task, or nearly its words again with the same numbers and answer? */
function asksAgain(a, b) {
    if (sameTask(a, b)) return true;
    const [x, y] = [a, b].map(q => ({ question: `${q?.question ?? ''} ${typeof q?.template === 'string' ? q.template : JSON.stringify(q?.template ?? '')}` }));
    return foldKey(plainKey(a)) === foldKey(plainKey(b)) && numbersIn(x.question) === numbersIn(y.question) && sameWords(x, y);
}

/**
 * Parse the model's whole reply into normalized questions; throws when none can
 * be used. `known`: questions the topic has already, one asking the same is dropped.
 */
export function shapeQuizReply(nodeId, aiResponse, { questionType = null, known = [] } = {}) {
    const jsonMatch = aiResponse.match(/\[[\s\S]*\]/);
    if (!jsonMatch) throw turnedDown(new Error('No JSON array found in response'), 'unusableReply');

    // `lineBreaks`: a stem's paragraphs and its fenced picture are lines.
    const written = parseJsonWithRepair(escapeLatexBackslashes(jsonMatch[0], { lineBreaks: true }));
    if (!Array.isArray(written)) throw turnedDown(new Error('Quiz response was not a JSON array'), 'unusableReply');

    const allow = formatsFor(questionType);
    let gateDropped = false;
    const questions = [];
    for (const raw of written) {
        const { question, defects } = shapeQuestion(raw, nodeId, allow);
        if (question) {
            if (known.some(k => asksAgain(k, question))) continue;
            // The same question twice in one reply would be asked twice.
            if (!questions.some(q => sameTask(q, question))) questions.push(question);
        }
        else if (defects) {
            console.warn(`[Quiz] Dropped a question for node ${nodeId}: ${defects.join('; ')}`);
            gateDropped = true;
        }
    }
    if (questions.length === 0) {
        throw turnedDown(new KeyedError('The model did not return any gradeable questions. Try again or lower the question count.'), gateDropped ? 'vetoed' : 'unusableReply');
    }
    return questions;
}

/** A question as a bank stores it before its check (server/questionTrust.js). */
const pendingQuestion = (q) => markPending(q, { delayMs: REVERIFY_BASE_WAIT_MS });

/**
 * Add questions to a stored quiz, pending like the ones `finalizeQuiz` stored,
 * and return them as the database holds them (each with its uuid). Empty when
 * the quiz is gone.
 */
export function appendToQuiz(quizId, questions) {
    return db.transaction(() => {
        const read = () => parseJsonOrNull(db.prepare('SELECT questions FROM live_quizzes quizzes WHERE id = ?').get(quizId)?.questions);
        const now = read();
        if (!Array.isArray(now) || !questions.length) return [];
        db.prepare('UPDATE quizzes SET questions = ? WHERE id = ?').run(JSON.stringify([...now, ...questions.map(pendingQuestion)]), quizId);
        return read().slice(now.length);
    })();
}

/**
 * Parse the model's raw output into normalized questions, optionally interleave
 * ghost (review) questions, persist the quiz, and return { id, questions }.
 */
export function finalizeQuiz(nodeId, aiResponse, includeGhosts, { decayDays = 14, questionType = null, fromLessons = false, known = [] } = {}) {
    const questions = shapeQuizReply(nodeId, aiResponse, { questionType, known });

    // Interleave a couple of ghost questions from previously-mastered topics
    // whose mastery is decaying. Opt-in: off for the mastery check gate, which
    // must assess its own node only.
    if (includeGhosts) {
        try {
            const nodeRow = db.prepare('SELECT project_id FROM live_nodes nodes WHERE id = ?').get(nodeId);
            if (nodeRow) {
                const ghosts = getGhostQuestions(nodeRow.project_id, 2, decayDays);
                for (const ghost of ghosts) {
                    if (ghost.nodeId === Number(nodeId)) continue; // never ghost the node being quizzed
                    for (const gq of ghost.questions) {
                        // A copy is never re-verified (it is checked in its own
                        // bank), so an unconfirmed one would stay unconfirmed here
                        // for good. Its refreshed decay timer is evidence; skip it.
                        if (isUnverified(gq)) continue;
                        questions.push({
                            ...gq,
                            isGhost: true,
                            ghostNodeId: ghost.nodeId,
                            ghostNodeTitle: ghost.title,
                        });
                    }
                }
            }
        } catch (ghostErr) {
            console.error('[Ghost] Failed to inject ghost questions:', ghostErr.message);
        }
    }

    // Stored PENDING (server/questionTrust.js): until `vetQuiz` confirms a
    // question it is practice, never proof, so draws skip it and an answer
    // writes no evidence. The wait keeps the background chain off questions
    // `vetQuiz` is asking about now; after an abort it sets how soon the chain
    // takes them over. A ghost is a copy of a question checked in its own bank
    // (a stamped one was skipped above).
    const stored = questions.map(q => (q.isGhost ? q : pendingQuestion(q)));
    const result = db.prepare('INSERT INTO quizzes (node_id, title, questions, generated_by, origin) VALUES (?, ?, ?, ?, ?)')
        .run(nodeId, bankTitle(nodeId), JSON.stringify(stored), aiProvenance({ job: 'questions' }), fromLessons ? 'lesson' : null);

    // Read back: the database gave each question its uuid on the way in
    // (database.js), and that is how `vetQuiz` finds it again after anything
    // else has touched the row.
    const saved = parseJsonOrNull(db.prepare('SELECT questions FROM live_quizzes quizzes WHERE id = ?').get(result.lastInsertRowid)?.questions);
    return { id: result.lastInsertRowid, questions: Array.isArray(saved) ? saved : stored };
}

/**
 * Second opinion on a saved quiz: solve every question cold and delete the ones
 * that do not survive.
 *
 * The mastery check decides whether a topic counts as proven, so it gets the
 * verifier, not only the mechanical checks. It targets UNDER-DETERMINED stems (two
 * options both defensible) that a prompt rule cannot prevent.
 *
 * A vetoed question is deleted, not repaired: repair is another authoring call,
 * `tools/quiz-audit.mjs` repairs offline, and a quiz somebody waits for replaces
 * it (`quizWriter.js`). Ghost questions are left alone:
 * their own topic vetted them.
 */
const VERIFY_CONCURRENCY = 2;

/**
 * Asks the verifier about one of a topic's questions. It gets the material the
 * writer had (buildQuizPrompt), so a question about the topic's own text is
 * answered from that text; and for a bank written from the lessons, those
 * lessons (`taught`), so a question they never taught is vetoed. A bank checked
 * against its whole lesson is not sent the lesson a second time inside the
 * material.
 */
export function questionChecker(nodeId, { taught = '', signal } = {}) {
    const title = db.prepare('SELECT title FROM live_nodes nodes WHERE id = ?').get(nodeId)?.title || 'this topic';
    const material = questionSource(nodeId, { lessons: !taught });
    const locale = getNodeLanguage(nodeId)?.code;
    return async (stored) => {
        // Asked about the question, never about its stamp.
        const { unverified: _stamp, ...question } = stored;
        const verdict = await verifyQuestion(title, question, { signal, source: material, taught, locale });
        // No verdict is not a pass: ask once more before keeping the
        // question on the strength of nothing.
        return verdict?.available === false ? verifyQuestion(title, question, { signal, source: material, taught, locale }) : verdict;
    };
}

/** The refusal for a set whose every question failed its check. */
export const nothingPassed = () => turnedDown(new KeyedError('Every question the model wrote failed the answer check — none could be graded honestly. Try again.'), 'vetoed');

export async function vetQuiz(nodeId, quiz, { signal, onProgress } = {}) {
    // The STORED row is what is vetted: it carries the uuids the database gave
    // the questions, and the verdicts are written back to it by those.
    const storedQs = parseJsonOrNull(db.prepare('SELECT questions FROM live_quizzes quizzes WHERE id = ?').get(quiz.id)?.questions);
    const source = Array.isArray(storedQs) ? storedQs : quiz.questions;
    const own = source.filter(q => q && typeof q === 'object' && !q.isGhost);
    const check = questionChecker(nodeId, { taught: bankLessons(quiz.id), signal });

    const verdicts = new Array(own.length);
    let finished = 0;
    let cursor = 0;
    const worker = async () => {
        while (cursor < own.length) {
            const i = cursor++;
            verdicts[i] = await check(own[i]);
            onProgress?.(++finished, own.length);
        }
    };
    let aborted = null;
    try {
        await Promise.all(
            Array.from({ length: Math.min(VERIFY_CONCURRENCY, own.length) }, worker),
        );
    } catch (err) {
        // A cancel (the task dock, a closed stream) rethrows from the
        // verifier. What was decided before it is still written below; what
        // was not stays stamped pending, and the background chain asks later.
        aborted = err;
    }

    const outcome = writeVetVerdicts(nodeId, quiz.id, own, verdicts);
    if (aborted) throw aborted;

    if (outcome.unverified) console.warn(`[Quiz] ${outcome.unverified} question(s) for node ${nodeId} kept as practice, without a verdict: ${verdicts.find(v => v?.available === false)?.reason}`);
    if (!outcome.questions.some(q => q && !q.isGhost)) {
        // Every question was unsound. Leaving the row behind would hand the mastery
        // check a saved quiz it can never use, so the row went and the caller
        // reports the failure.
        throw nothingPassed();
    }
    return { ...quiz, questions: outcome.questions, dropped: outcome.dropped, unverified: outcome.unverified };
}

/**
 * Write `vetQuiz`'s verdicts onto the row AS IT IS NOW, each question found by
 * its uuid (the background chain may have confirmed, re-stamped or deleted one
 * while this pass ran, and a position is not an identity):
 *   - disputed → deleted, like any vetoed question;
 *   - no verdict, twice → stamped as a failed verification (`tries: 1`), so
 *     the chain asks again after its wait — unless the chain already holds it
 *     (a stamp that is no longer pending) or already confirmed it;
 *   - confirmed → the stamp comes off, and it counts from now on;
 *   - not reached (the pass was cancelled) → left exactly as stored.
 * A row left with no questions of its own is deleted, unless somebody has
 * already sat it (the whole-row practice path shows a pending bank), whose
 * attempts would go with it.
 */
export function writeVetVerdicts(nodeId, quizId, own, verdicts) {
    return db.transaction(() => {
        const row = db.prepare('SELECT questions FROM live_quizzes quizzes WHERE id = ?').get(quizId);
        const qs = parseJsonOrNull(row?.questions);
        if (!Array.isArray(qs)) return { questions: [], dropped: [], unverified: 0 };
        const dropped = [];
        let changed = false;
        own.forEach((orig, i) => {
            const v = verdicts[i];
            if (!v) return;
            const at = orig.uuid
                ? qs.findIndex(q => q && q.uuid === orig.uuid)
                : qs.findIndex(q => q && !q.isGhost && q.question === orig.question);
            if (at < 0) return;
            const cur = qs[at];
            if (v.ok === false) {
                dropped.push({ question: cur.question, reason: v.reason });
                console.warn(`[Quiz] Vetoed a question for node ${nodeId}: ${v.reason}`);
                qs.splice(at, 1);
                changed = true;
            } else if (v.available === false) {
                if (isPending(cur) || (!isUnverified(cur) && !cur.verifiedAt)) {
                    qs[at] = markUnverified(cur, v.reason);
                    changed = true;
                }
            } else {
                // Judged sound: the writer's form flag stands only where the
                // verifier also said the task tests form.
                let next = settleFormFlag(cur, v);
                if (isUnverified(next)) next = markConfirmed(next);
                if (next !== cur) {
                    qs[at] = next;
                    changed = true;
                }
            }
        });
        const emptied = !qs.some(q => q && !q.isGhost);
        const sat = emptied && !!db.prepare('SELECT 1 FROM quiz_attempts WHERE quiz_id = ? LIMIT 1').get(quizId);
        if (emptied && !sat) {
            softDelete('quizzes', quizId, { by: BY_APP });
        } else if (changed) {
            db.prepare('UPDATE quizzes SET questions = ? WHERE id = ?').run(JSON.stringify(qs), quizId);
        }
        // Read back after the write, so the caller hands out the uuids the
        // database holds (a rewrite stamps any question that lacked one).
        const after = emptied && !sat ? qs
            : parseJsonOrNull(db.prepare('SELECT questions FROM live_quizzes quizzes WHERE id = ?').get(quizId)?.questions) || qs;
        return { questions: after, dropped, unverified: after.filter(q => q && !q.isGhost && isUnverified(q)).length };
    })();
}

/**
 * Persist generated flashcards. A card the COURSE already teaches is skipped
 * (`courseCardKeys`: the front or term of any card in the course, its back too in
 * a language course, and a lesson card the learner removed). Bulk generation is
 * re-runnable, and a second card for one word doubles its reviews for nothing.
 *
 * Every card is CHECKED first (`checkItemKeys`): the verifier gets the fronts and
 * the pool of backs, never the pairing, and a card whose back it does not
 * reproduce is not saved. One card alone (a reported card rewritten) is checked
 * cold. A wrong back is the most durable mistake the app can teach. A checker
 * that cannot be asked keeps the cards (practice, never proof: cardEvidence.js)
 * and says so in the log.
 *
 * `fromLesson`: written from the topic's lesson (`origin = 'lesson'`, its `term`
 * and the lesson's sentence kept), at most `max`; a reply whose every card the
 * course already has is a lesson with nothing new, not a failure. `capped`:
 * written ahead by the feed, so the topic's room (`lessonCardRoom`) holds too,
 * read again as the cards are saved. `replacing`: one reported card is being
 * rewritten.
 */
export async function finalizeFlashcards(nodeId, aiResponse, { signal, check = null, fromLesson = false, max = Infinity, capped = false, replacing = false } = {}) {
    const jsonMatch = aiResponse.match(/\[[\s\S]*\]/);
    if (!jsonMatch) throw turnedDown(new Error('No JSON array found in response'), 'unusableReply');

    // A card states a formula as often as a question does: read its TeX the
    // way `finalizeQuiz` does, or `\frac` arrives as a form feed and `\sqrt`
    // (no JSON escape at all) loses the whole reply.
    const parsed = parseJsonWithRepair(escapeLatexBackslashes(jsonMatch[0], { lineBreaks: true }));
    if (!Array.isArray(parsed)) throw turnedDown(new Error('Flashcard response was not a JSON array'), 'unusableReply');

    const text = (v) => (typeof v === 'string' ? v.trim() : '');
    const drafts = parsed
        .map(card => ({
            front: text(card?.front),
            back: text(card?.back),
            term: fromLesson ? text(card?.term).slice(0, 200) : '',
            extra: text(card?.extra).slice(0, 1000),
            say: card?.say,
        }));
    // In a course that teaches a language, a word a card already gives as its answer is taught too.
    const answers = !!taughtLanguage(nodeId);
    const known = courseCardKeys(nodeId, { answers });
    let duplicates = 0;
    const usable = [];
    // Up to twice `max` go to the check, so a card it disputes is replaced
    // by a spare draft when the writer returned more than may be kept;
    // `max` is applied to what passes.
    const toCheck = Number.isFinite(max) ? max * 2 : Infinity;
    for (const c of drafts) {
        if (!c.front || !c.back || usable.length >= toCheck) continue;
        const keys = [cardKey(c.front), cardKey(c.term)].filter(Boolean);
        if (keys.some(k => known.has(k))) { duplicates++; continue; }
        // Its answer joins the taught words too, as the course's do: one reply
        // asking "desk" -> "het bureau" and "het bureau" -> "desk" keeps one.
        [...keys, answers && cardKey(c.back)].filter(Boolean).forEach(k => known.add(k));
        usable.push(c);
    }
    let rejected = 0;
    let cards = usable;
    if (usable.length) {
        const title = bankTitle(nodeId);
        const { gone, unchecked } = await checkItemKeys(title, {
            title: `${title} — flashcards`,
            items: usable.map(c => ({ prompt: c.front, answer: c.back, distractors: [] })),
        }, { signal, alone: usable.length === 1, ...(check || cardCheckSource(nodeId)) });
        for (const [i, reason] of gone) {
            console.warn(`[Flashcards] Dropped a card on node ${nodeId}: "${usable[i].front.slice(0, 80)}" (${reason})`);
        }
        if (unchecked) console.warn(`[Flashcards] Cards on node ${nodeId} saved without a full check: ${unchecked}`);
        rejected = gone.size;
        cards = usable.filter((_, i) => !gone.has(i));
    }

    const insertStmt = db.prepare('INSERT INTO flashcards (node_id, front, back, extra, generated_by, say, origin, term) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const provenance = aiProvenance({ job: 'questions' });
    // What each card says aloud, in a course that teaches a language: checked
    // against the card's own lines, a bad mark dropped and the card kept
    // (server/speechMarks.js). A course that teaches none stores no marks.
    const taught = taughtLanguage(nodeId);
    const marksOf = (card) => {
        if (!taught) return null;
        const { marks, dropped } = normalizeSpeechMarks(card.say, { front: card.front, back: card.back, extra: card.extra }, taught.code);
        if (dropped.length) {
            console.warn(`[Flashcards] Dropped ${dropped.length} speech mark(s) on node ${nodeId}: ${[...new Set(dropped.map(d => d.reason))].join('; ')}`);
        }
        return speechMarksColumn(marks);
    };
    // The course's cards are read AGAIN as these are saved: the check above
    // awaited a model, and another write of this course (the look-ahead, a
    // bulk run, a report's rewrite) may have saved the same word meanwhile,
    // or filled the topic's room. The transaction is synchronous, so nothing
    // lands between this read and the inserts. `max` is applied here, not
    // before: a checked spare takes the place of a card that write took.
    const insertedIds = [];
    let crowded = 0;
    db.transaction(() => {
        const now = courseCardKeys(nodeId, { answers });
        const room = Math.min(max, capped ? lessonCardRoom(nodeId) : Infinity);
        for (const card of cards) {
            const keys = [cardKey(card.front), cardKey(card.term)].filter(Boolean);
            if (insertedIds.length >= room) { if (!insertedIds.length) crowded++; continue; }
            if (keys.some(k => now.has(k))) { crowded++; continue; }
            [...keys, answers && cardKey(card.back)].filter(Boolean).forEach(k => now.add(k));
            insertedIds.push(insertStmt.run(
                nodeId, card.front, card.back, card.extra || null, provenance, marksOf(card),
                fromLesson ? 'lesson' : null, card.term || null,
            ).lastInsertRowid);
        }
    })();
    const skipped = drafts.length - insertedIds.length - rejected;

    // A report's replacement that came back as words the course has is not a
    // replacement: it fails, as any rewrite that wrote nothing does.
    const nothingNew = fromLesson && !replacing && !insertedIds.length && !rejected && duplicates + crowded > 0;
    if (insertedIds.length === 0 && drafts.length > 0 && !nothingNew) {
        const err = turnedDown(new Error(rejected
            ? `A second check disputed ${rejected} of the cards and the rest were empty or already in this course, so none were saved.`
            : 'Every card the model returned was empty or already in this course.'), rejected ? 'vetoed' : 'unusableReply');
        // Nothing wrong was written: the course already has these cards. A
        // learner who asked for new cards is told so; a bulk run counts the
        // topic as covered, not as a failure (server/bulkGen.js).
        if (!rejected && !replacing && duplicates + crowded > 0) err.alreadyCarded = true;
        throw err;
    }
    return { count: insertedIds.length, ids: insertedIds, skipped, rejected };
}

/** How many earlier questions a retake's writer is shown, newest first kept. The reply is held against all of them. */
const RETAKE_STEMS = 30;

/**
 * The two kinds of study material a topic needs at the END of its stream, and the one call
 * that writes either.
 *
 * The bulk dialog, the feed's look-ahead and the mastery gate all come through here, so a
 * bank written early is the same bank, vetted the same way, as one the learner waited for.
 *
 * `includeGhosts` is not a parameter: material made before the learner reaches the topic
 * must not carry ghost questions, since the Remember loop reads what is decaying right now.
 * The per-node practice quiz goes through finalizeQuiz directly.
 *
 * `priorFault`: what was wrong with the version this replaces (a learner's report,
 * server/itemReports.js), put LAST in the prompt as the generators' `priorFault` convention
 * does.
 *
 * `retake`: the check is about to be taken again, so its writer is shown what the topic's banks
 * hold and writes other questions (feedGen.js `needsFreshCheck`).
 *
 * @param {number} nodeId
 * @param {'mastery_check'|'flashcards'} kind
 * @returns {Promise<{kind: string, count: number, replaced?: number, noLesson?: boolean}>}
 *   what was written, for a check from the lessons how many older banks it
 *   replaced (`retireOutlineBanks`), and for cards written ahead whether the
 *   lesson had no text to write them from
 */
export async function generateMaterial(nodeId, kind, { questionCount = 10, cardCount = 8, decayDays = 14, signal, priorFault = null, capped = false, retake = false } = {}) {
    const withFault = (user) => priorFault
        ? `${user}\n\nA PREVIOUS VERSION WAS REPORTED BY THE LEARNER. Write a DIFFERENT one — not a reworded version of the same one — and do not repeat this fault:\n${priorFault}`
        : user;
    if (kind === 'mastery_check') {
        const known = retake ? bankOf(nodeId).map(b => b.question) : [];
        const { system, user, taught, manifest } = buildQuizPrompt(nodeId, questionCount, 'both', 'material.check',
            known.length ? { written: known.slice(-RETAKE_STEMS).map(q => q.question), failed: [], retake: true } : null);
        const raw = await generateResponse(withFault(user), system, [], { signal, operation: 'questions', callId: 'material.check', manifest });
        const vetted = await vetQuiz(nodeId, finalizeQuiz(nodeId, raw, false, { decayDays, fromLessons: !!taught, known }), { signal });
        const count = vetted.questions.filter(q => !q.isGhost).length;
        return { kind, count, replaced: taught ? retireOutlineBanks(nodeId) : 0 };
    }
    if (kind === 'flashcards') {
        // A topic whose lesson is written gets cards FROM it: what the learner
        // read comes back. Written ahead by the feed (`capped`) they stop at
        // the topic's cap; a count the learner asked for (the bulk dialog, a
        // report's one replacement) is theirs. The outline-only writer stays
        // for a topic with no lesson text (an imported course's, a reported one).
        const lesson = lessonCardSource(nodeId);
        if (lesson) {
            const max = capped ? Math.min(cardCount, lessonCardRoom(nodeId)) : cardCount;
            if (max <= 0) return { kind, count: 0 };
            const { system, user, manifest, check } = buildLessonCardPrompt(nodeId, max, lesson);
            const raw = await generateResponse(withFault(user), system, [], { signal, operation: 'questions', callId: 'material.lesson_cards', manifest });
            return { kind, count: (await finalizeFlashcards(nodeId, raw, { signal, check, fromLesson: true, max, capped, replacing: !!priorFault })).count };
        }
        // Written ahead for a lesson that has no readable text right now (every
        // part reported since it was picked): nothing to card yet, and the
        // outline writer would add cards the lesson's cap never counted.
        if (capped) return { kind, count: 0, noLesson: true };
        const { system, user, manifest, check } = buildFlashcardPrompt(nodeId, cardCount, 'material.cards');
        const raw = await generateResponse(withFault(user), system, [], { signal, operation: 'questions', callId: 'material.cards', manifest });
        return { kind, count: (await finalizeFlashcards(nodeId, raw, { signal, check })).count };
    }
    throw new Error(`Unknown material kind: ${kind}`);
}

/**
 * A topic's lesson cards as the feed writes them ahead, once its lesson is
 * written (feedGen `pendingLessonCards`): from the lesson, up to the topic's
 * cap (`LESSON_CARDS_MAX`).
 */
export function writeLessonCards(nodeId, { signal } = {}) {
    return generateMaterial(nodeId, 'flashcards', { cardCount: LESSON_CARDS_MAX, capped: true, signal });
}
