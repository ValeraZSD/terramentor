/**
 * Authoring one topic's study material — quizzes and flashcards.
 *
 * Lifted out of index.js so the per-node endpoints and the BULK generator
 * (server/bulkGen.js) run the *same* code: a quiz made for twenty topics at
 * once must be indistinguishable from the one the mastery check makes for one, or
 * "generate for the whole phase" quietly becomes a second-class path with its
 * own bugs. Prompt building, parsing, the honesty filters and the DB write all
 * live here; the callers only decide when to run them and who watches.
 *
 * Nothing here talks to Express, and nothing here decides scheduling policy —
 * `decayDays` is passed in (the setting is read at the edge) so this module
 * stays a pure authoring library.
 */
import db from './database.js';
import { BY_APP, softDelete } from './softDelete.js';
import { buildNodeContext, questionSource, AI_PROMPTS, aiProvenance, generateResponse } from './ai.js';
import { parseJsonWithRepair, escapeLatexBackslashes } from './agentic.js';
import { normalizeQuestionFormat } from './answerFormats.js';
import { questionDefects, verifyQuestion, checkItemKeys } from './feedQuality.js';
import { getGhostQuestions } from './dailyPlan.js';
import {
    isUnverified, isPending, markUnverified, markPending, markConfirmed, settleFormFlag, REVERIFY_BASE_WAIT_MS,
} from './questionTrust.js';
import { KeyedError } from './clientError.js';
import { rejected as turnedDown } from './failureFacts.js';
import { getLanguage } from './language.js';
import { normalizeSpeechMarks, speechMarksColumn, scriptsOf } from './speechMarks.js';
import { lessonCardSource, lessonCardRoom, courseCardKeys, cardKey, knownTerms, LESSON_CARDS_MAX } from './lessonCards.js';

const safeParse = (s) => { try { return JSON.parse(s); } catch { return null; } };

/**
 * What a saved bank is CALLED in the library.
 *
 * Never a word plus the day it was made: "Quiz" is not this app's word for a
 * node's saved questions (they are its mastery check bank, and the Tests tab
 * lists them), a bare `toLocaleDateString()` follows the OPERATING SYSTEM's
 * regional settings rather than the interface language and, unlike a rendered
 * date, a title is STORED, so one machine's format would be frozen into the
 * library for good. And a date names nothing: banks that differ only by the
 * day cannot be told apart on the screen.
 *
 * An imported course already titles each bank after the topic it belongs to, so
 * generated banks now read the same way and the two paths are indistinguishable
 * on the screen. The fallback keeps a title on a node that has since been
 * deleted, in English like every other server-written string.
 */
export function bankTitle(nodeId) {
    try {
        const title = db.prepare('SELECT title FROM live_nodes nodes WHERE id = ?').get(nodeId)?.title;
        if (title && title.trim()) return title.trim().slice(0, 200);
    } catch { /* a missing node is not worth failing an authored bank over */ }
    return 'Mastery check';
}

/**
 * Build the prompt for a node's quiz, folding in the node's weak past
 * performance so the model can target known gaps.
 */
export function buildQuizPrompt(nodeId, questionCount, questionType) {
    const context = buildNodeContext(nodeId);
    let pastPerformance = [];
    try {
        const weakQuizzes = db.prepare(`
            SELECT n.title FROM quiz_attempts qa JOIN live_quizzes q ON q.id = qa.quiz_id JOIN live_nodes n ON n.id = q.node_id
            WHERE n.id = ? AND qa.score * 100.0 / qa.total < 70
        `).all(nodeId);
        pastPerformance = weakQuizzes.map(w => w.title);
    } catch { /* no history is the normal case for a new topic */ }
    return AI_PROMPTS.quiz_generator(context, questionCount, questionType, pastPerformance);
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

export function buildFlashcardPrompt(nodeId, count) {
    return AI_PROMPTS.flashcard_generator(buildNodeContext(nodeId), count, taughtLanguage(nodeId));
}

/**
 * The card writer's prompt over the topic's written lesson (`lessonCardSource`),
 * for `keep` cards. It is asked for more when the course already has cards
 * (up to twice as many): a writer told "at most 12" spends some of them on
 * words the course has, those are dropped, and the lesson's next words would
 * never be written. What is kept is still the first `keep` new ones, in the
 * writer's order, most useful first.
 */
export function buildLessonCardPrompt(nodeId, keep, lesson) {
    const known = knownTerms(nodeId);
    const ask = Math.min(keep * 2, keep + known.length);
    return AI_PROMPTS.lesson_card_writer(buildNodeContext(nodeId), lesson, ask, taughtLanguage(nodeId), known);
}

/**
 * Parse the model's raw output into normalized questions, optionally interleave
 * ghost (review) questions, persist the quiz, and return { id, questions }.
 */
export function finalizeQuiz(nodeId, aiResponse, includeGhosts, { decayDays = 14, questionType = null } = {}) {
    const jsonMatch = aiResponse.match(/\[[\s\S]*\]/);
    if (!jsonMatch) throw turnedDown(new Error('No JSON array found in response'), 'unusableReply');

    // `lineBreaks`: a stem's paragraphs and its fenced picture are lines.
    let questions = parseJsonWithRepair(escapeLatexBackslashes(jsonMatch[0], { lineBreaks: true }));
    if (!Array.isArray(questions)) throw turnedDown(new Error('Quiz response was not a JSON array'), 'unusableReply');

    // A saved quiz is reused by every mastery check on its topic, and the gate must
    // produce a verdict with no model in the room — so a format that needs the
    // checker (an open answer, code) is admitted only when the learner asked
    // for it by name. Locally graded formats are always welcome.
    const allow = (format, id) => format.grading === 'local' || id === questionType;

    // Normalize, and DROP any question we can't grade honestly. Fabricating
    // placeholder options, or silently declaring option A the answer whenever
    // correct_answer doesn't string-match an option, would poison the mastery
    // gate with wrong keys. The format registry tolerant-matches
    // the intended answer to a real option and shuffles the options (local
    // models put the key first far too often; every grader matches by string
    // VALUE, so reordering cannot desync the key); if no key can be identified
    // it returns null and the question is discarded.
    let gateDropped = false;
    questions = questions.reduce((acc, raw) => {
        if (!raw || typeof raw !== 'object') return acc;
        const shaped = normalizeQuestionFormat(raw, { allow });
        if (!shaped) return acc; // unknown or disallowed format, or no honest key
        // Rebuilt from what the format kept, as the feed and the importer do.
        // Merged onto the model's object instead, a field the format DROPPED
        // (an `accept` naming a piece twice, an unvetted distractor) would
        // survive beside the honest ones and be trusted by the verifier.
        const q = { question: raw.question, type: raw.type, ...shaped };

        // The same mechanical gate the feed applies, on the path that matters
        // MORE: this quiz can be a mastery check. It catches two options that are
        // the same value written two ways ($1.5$ vs $\frac{3}{2}$), an empty
        // explanation (a wrong answer that teaches nothing), and a true/false
        // phrased as a question. Cheap, deterministic, no model call — and a
        // dropped question is always better than an unanswerable one, because
        // the count is a request and the honesty is not.
        const defects = questionDefects(q, nodeId);
        if (defects.length) {
            console.warn(`[Quiz] Dropped a question for node ${nodeId}: ${defects.join('; ')}`);
            gateDropped = true;
            return acc;
        }
        acc.push(q);
        return acc;
    }, []);

    if (questions.length === 0) {
        throw turnedDown(new KeyedError('The model did not return any gradeable questions. Try again or lower the question count.'), gateDropped ? 'vetoed' : 'unusableReply');
    }

    // "Remember" loop: interleave a couple of ghost questions drawn from
    // previously-mastered topics whose mastery is now decaying. This turns an
    // ordinary practice quiz into a mini cumulative exam. Opt-in (off for the
    // mastery check gate, which must stay a pure assessment of its own node).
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

    // Stored PENDING (server/questionTrust.js): no verifier has seen these yet,
    // so until `vetQuiz` confirms each one it is practice, never proof — the
    // draws do not hand it out and an answer to it writes no evidence. Stored
    // plain, a check drawn while the vetting runs (minutes on a local model)
    // would count every question, and a vetting cancelled from the task dock
    // would leave the whole row counting for good with nothing ever asking
    // about it again. The wait keeps the
    // background chain off questions `vetQuiz` is asking about right now; after
    // an abort it is how soon the chain takes them over. A ghost is a copy of a
    // question checked in its own bank (a stamped one was skipped above).
    const stored = questions.map(q => (q.isGhost ? q : markPending(q, { delayMs: REVERIFY_BASE_WAIT_MS })));
    const result = db.prepare('INSERT INTO quizzes (node_id, title, questions, generated_by) VALUES (?, ?, ?, ?)')
        .run(nodeId, bankTitle(nodeId), JSON.stringify(stored), aiProvenance({ job: 'questions' }));

    // Read back: the database gave each question its uuid on the way in
    // (database.js), and that is how `vetQuiz` finds it again after anything
    // else has touched the row.
    const saved = safeParse(db.prepare('SELECT questions FROM live_quizzes quizzes WHERE id = ?').get(result.lastInsertRowid)?.questions);
    return { id: result.lastInsertRowid, questions: Array.isArray(saved) ? saved : stored };
}

/**
 * Second opinion on a saved quiz: solve every question cold and delete the ones
 * that do not survive it.
 *
 * Why this exists at all, given the feed has had it for months: the feed ran the
 * verifier on questions that CANNOT trip the gate's raw-assessment clause, while
 * this path — the mastery check, the one assessment that decides whether a topic
 * counts as proven — had only the mechanical checks. The stakes and the gates
 * were the wrong way round.
 *
 * The defect it is here for is not a wrong key, it is an UNDER-DETERMINED stem:
 * "you hear 5 beats against a 520 Hz reference, what is your frequency?" is
 * answered equally by 515 and 525, and a mastery check can offer both as options
 * with 525 keyed. `OPTION_RULES` already forbids exactly this ("never ship a
 * question with two defensible answers") and a model can write it anyway — which
 * is the whole argument for a gate over a prompt. The verifier calls such a stem
 * broken and passes a control with the stem closed ("their instrument is
 * sharp").
 *
 * A vetoed question is DELETED rather than repaired, because repair means another
 * authoring call and this is already the slow path — `tools/quiz-audit.mjs` does
 * the repair offline, where time is free. Ghost questions are left alone: they
 * belong to another topic and were vetted (or not) when that topic authored them,
 * and re-verifying them would double the cost of every practice quiz.
 */
const VERIFY_CONCURRENCY = 2;

export async function vetQuiz(nodeId, quiz, { signal, onProgress } = {}) {
    const title = db.prepare('SELECT title FROM live_nodes nodes WHERE id = ?').get(nodeId)?.title || 'this topic';
    // The STORED row is what is vetted: it carries the uuids the database gave
    // the questions, and the verdicts are written back to it by those.
    const storedQs = safeParse(db.prepare('SELECT questions FROM live_quizzes quizzes WHERE id = ?').get(quiz.id)?.questions);
    const source = Array.isArray(storedQs) ? storedQs : quiz.questions;
    const own = source.filter(q => q && typeof q === 'object' && !q.isGhost);
    // The material the writer had (buildQuizPrompt), so a question about the
    // topic's own text is answered from that text.
    const material = questionSource(nodeId);

    const verdicts = new Array(own.length);
    let finished = 0;
    let cursor = 0;
    const worker = async () => {
        while (cursor < own.length) {
            const i = cursor++;
            // Asked about the question, never about its stamp.
            const { unverified: _stamp, ...question } = own[i];
            let verdict = await verifyQuestion(title, question, { signal, source: material });
            // No verdict is not a pass: ask once more before keeping the
            // question on the strength of nothing.
            if (verdict?.available === false) verdict = await verifyQuestion(title, question, { signal, source: material });
            verdicts[i] = verdict;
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
        throw turnedDown(new KeyedError('Every question the model wrote failed the answer check — none could be graded honestly. Try again.'), 'vetoed');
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
function writeVetVerdicts(nodeId, quizId, own, verdicts) {
    return db.transaction(() => {
        const row = db.prepare('SELECT questions FROM live_quizzes quizzes WHERE id = ?').get(quizId);
        const qs = safeParse(row?.questions);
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
            : safeParse(db.prepare('SELECT questions FROM live_quizzes quizzes WHERE id = ?').get(quizId)?.questions) || qs;
        return { questions: after, dropped, unverified: after.filter(q => q && !q.isGhost && isUnverified(q)).length };
    })();
}

/**
 * Persist generated flashcards. A card the COURSE already teaches is skipped
 * rather than inserted (`courseCardKeys`: the front or the term of any card in
 * the course, and a lesson card the learner removed): bulk generation is meant
 * to be re-runnable ("fill in whatever is missing"), two lessons gloss the same
 * word, and a second card for one word doubles its reviews for nothing.
 *
 * Every card is CHECKED first (`checkItemKeys`, the drill's cold check), one
 * card alone included: the verifier gets the fronts and the pool of backs,
 * never the pairing, and a card whose back it does not reproduce is not saved.
 * A card is reviewed for months on a schedule built to make it stick, so a
 * wrong back is the most durable mistake the app can teach. A checker that
 * cannot be asked keeps the cards — a card is practice, never proof
 * (cardEvidence.js keeps it out of the gate) — and says so in the log.
 *
 * `fromLesson`: written from the topic's lesson (`origin = 'lesson'`, its
 * `term` and the lesson's sentence kept), at most `max` of them; a reply whose
 * every card the course already has is a lesson with nothing new to teach,
 * not a failure. `capped`: written ahead by the feed, so the topic's room
 * (`lessonCardRoom`) holds too, read again as the cards are saved.
 * `replacing`: one card a learner reported is being rewritten.
 */
export async function finalizeFlashcards(nodeId, aiResponse, { signal, fromLesson = false, max = Infinity, capped = false, replacing = false } = {}) {
    const jsonMatch = aiResponse.match(/\[[\s\S]*\]/);
    if (!jsonMatch) throw turnedDown(new Error('No JSON array found in response'), 'unusableReply');

    const parsed = parseJsonWithRepair(jsonMatch[0]);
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
    const known = courseCardKeys(nodeId);
    let duplicates = 0;
    const usable = [];
    for (const c of drafts) {
        if (!c.front || !c.back || usable.length >= max) continue;
        const keys = [cardKey(c.front), cardKey(c.term)].filter(Boolean);
        if (keys.some(k => known.has(k))) { duplicates++; continue; }
        keys.forEach(k => known.add(k));
        usable.push(c);
    }
    let rejected = 0;
    let cards = usable;
    if (usable.length) {
        const title = bankTitle(nodeId);
        const { gone, unchecked } = await checkItemKeys(title, {
            title: `${title} — flashcards`,
            items: usable.map(c => ({ prompt: c.front, answer: c.back, distractors: [] })),
        }, { signal });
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
    // lands between this read and the inserts.
    const insertedIds = [];
    let crowded = 0;
    db.transaction(() => {
        const now = courseCardKeys(nodeId);
        const room = capped ? lessonCardRoom(nodeId) : Infinity;
        for (const card of cards) {
            const keys = [cardKey(card.front), cardKey(card.term)].filter(Boolean);
            if (insertedIds.length >= room || keys.some(k => now.has(k))) { crowded++; continue; }
            keys.forEach(k => now.add(k));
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
        throw turnedDown(new Error(rejected
            ? `A second check disputed ${rejected} of the cards and the rest were empty or already in this course, so none were saved.`
            : 'Every card the model returned was empty or already in this course.'), rejected ? 'vetoed' : 'unusableReply');
    }
    return { count: insertedIds.length, ids: insertedIds, skipped, rejected };
}

/**
 * The two kinds of study material a topic needs at the END of its stream, and
 * the one call that writes either of them.
 *
 * Three callers now ask for exactly this: the bulk dialog ("generate for the
 * whole phase"), the feed's own look-ahead (feedGen, so the material is already
 * there when the learner arrives), and — for the mastery check — the gate
 * itself when it opens and finds nothing. They must stay indistinguishable: a
 * bank written an hour early by the background chain has to be the same bank,
 * vetted the same way, as one the learner waited 24 seconds for. Two copies of
 * these twelve lines is how "generated ahead of time" quietly becomes the
 * unchecked path.
 *
 * `includeGhosts` is not a parameter: material made before the learner reaches
 * the topic must never carry ghost questions, because a decaying-topic question
 * chosen now is not the "what is decaying right now" signal the Remember loop
 * reads. The one caller that wants ghosts (the per-node practice quiz) goes
 * through finalizeQuiz directly.
 *
 * `priorFault`: what was wrong with the version this replaces (a learner's
 * report, server/itemReports.js), put LAST in the prompt as the generators'
 * `priorFault` convention does. The output still goes through the same gates.
 *
 * @param {number} nodeId
 * @param {'mastery_check'|'flashcards'} kind
 * @returns {Promise<{kind: string, count: number}>} what was written
 */
export async function generateMaterial(nodeId, kind, { questionCount = 10, cardCount = 8, decayDays = 14, signal, priorFault = null, capped = false } = {}) {
    const withFault = (user) => priorFault
        ? `${user}\n\nA PREVIOUS VERSION WAS REPORTED BY THE LEARNER. Write a DIFFERENT one — not a reworded version of the same one — and do not repeat this fault:\n${priorFault}`
        : user;
    if (kind === 'mastery_check') {
        const { system, user } = buildQuizPrompt(nodeId, questionCount, 'both');
        const raw = await generateResponse(withFault(user), system, [], { signal, operation: 'questions' });
        const vetted = await vetQuiz(nodeId, finalizeQuiz(nodeId, raw, false, { decayDays }), { signal });
        return { kind, count: vetted.questions.filter(q => !q.isGhost).length };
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
            const { system, user } = buildLessonCardPrompt(nodeId, max, lesson);
            const raw = await generateResponse(withFault(user), system, [], { signal, operation: 'questions' });
            return { kind, count: (await finalizeFlashcards(nodeId, raw, { signal, fromLesson: true, max, capped, replacing: !!priorFault })).count };
        }
        const { system, user } = buildFlashcardPrompt(nodeId, cardCount);
        const raw = await generateResponse(withFault(user), system, [], { signal, operation: 'questions' });
        return { kind, count: (await finalizeFlashcards(nodeId, raw, { signal })).count };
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
