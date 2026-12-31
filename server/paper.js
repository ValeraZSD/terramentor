// Paper practice — exercises the learner works BY HAND, photographs, and gets
// marked on.
//
// This measures production (deriving, drawing a construction, laying out
// working), which a tap-the-option feed never touches.
//
// The client photographs, perspective-corrects and contrasts the page
// (src/utils/scan/); the server sends image + rubric + reference solution to the
// model, which grades in ONE pass. The model that looks at the page marks it: a
// transcription step in between loses what marking needs (which working sits
// under which question, whether a drawing's labels are there), and a marker
// rightly refuses to credit what it cannot see. `gradeTranscription` is a
// FALLBACK only, for local models that fumble seeing, judging and emitting JSON
// at once.
//
// The failure to guard against is FABRICATION: a text-only model given an image
// invents a plausible page and grades it. So vision must be verified or
// explicitly vouched for, and an unreadable page is reported as unreadable, never
// guessed.

import db from './database.js';
import { answerId, answerSql } from './answerTime.js';
import {
    transcribeImageToText,
    visionAvailability,
    generateResponse,
    getAISettings,
    AI_PROMPTS,
    questionSource,
    aiProvenance,
} from './ai.js';
import { nodeContext } from './promptContext.js';
import { firstChoice } from './aiJobs.js';
import { parseObjectResponse, LATEX_NR_COMMANDS } from './agentic.js';
import { k, keyed, publicMessage } from './clientError.js';
import { recordOnce, updateMasteryFromAttempt } from './mastery.js';
import { logAnswers, readTiming, verdictOf } from './answerLog.js';
import { getNodeLanguage } from './language.js';
import { verifyQuestion } from './feedQuality.js';
import { isUnverified, markUnverified, feedRowIsProof } from './questionTrust.js';
import vaultStorage from './vaultStorage.js';
import { rowsSettled } from './vaultBlobs.js';
import { readSetting } from './statements.js';
import { holdReading, isMet, isUnread, joinReadings, mergeReading, noteLook, openPart, readingOf, totals, unreadOf } from './paperReading.js';

// Mirrors pdf_recovery_vision (decideVision in pdfRecovery.js): 'auto' trusts
// vision only where it can be VERIFIED.
const VISION_MODE_SETTING = 'paper_vision';        // 'auto' (default) | 'always' | 'never'
const VISION_MODEL_SETTING = 'paper_vision_model'; // '' = use the chat model

function getPaperVisionModel() {
    const configured = (readSetting(VISION_MODEL_SETTING) || '').trim();
    // Fall back to the PDF-recovery vision model before the chat model, so a
    // learner need not name their vision model twice.
    const recovery = (readSetting('pdf_recovery_vision_model') || '').trim();
    return configured || recovery || getAISettings().model;
}

/**
 * The effective vision decision for grading: { use: 'yes'|'no', model }.
 *
 * 'auto' requires a VERIFIED vision capability: Ollama advertises it, or a
 * router with a published catalogue (OpenRouter) lists it ('listed'). An
 * endpoint with no catalogue reports 'maybe', and a text-only model behind it
 * would hallucinate a page, so auto declines and the card falls back to
 * self-marking. 'always' means the user vouches for the endpoint.
 */
export async function decidePaperVision() {
    const mode = readSetting(VISION_MODE_SETTING) ?? 'auto';
    // The vision job's first choice: its own model, else this one on the connection in use.
    const head = firstChoice('vision', { model: getPaperVisionModel() || null });
    const model = head.model;
    if (!model || head.unavailable || mode === 'never' || !getAISettings().enabled) return { use: 'no', model };
    if (mode === 'always') return { use: 'yes', model };
    const cap = await visionAvailability(model, head);
    return { use: cap === 'yes' || cap === 'listed' ? 'yes' : 'no', model };
}

const VALID_MODES = ['document', 'photo'];
const MIN_RUBRIC = 4; // = mastery.js MIN_GATE_QUESTIONS; below this, paper work
const MAX_RUBRIC = 6; //   could never clear the completion gate.

/**
 * Validate and normalize a model-authored exercise. Returns null if it cannot be
 * repaired into something gradeable — the caller then simply does not offer a
 * practice card, which is strictly better than serving a broken one.
 */
export function validatePaperExercise(raw) {
    if (!raw || typeof raw !== 'object') return null;

    const brief = restoreProseNewlines(raw.brief).trim();
    const reference = restoreProseNewlines(raw.reference_solution).trim();
    if (brief.length < 20 || reference.length < 20) return null;

    const mode = VALID_MODES.includes(raw.mode) ? raw.mode : 'photo'; // safer default: see prompt rule 1
    const rubricIn = Array.isArray(raw.rubric) ? raw.rubric : [];

    const rubric = rubricIn
        .map((r, i) => {
            const point = restoreProseNewlines(r?.point).trim();
            if (!point) return null;
            // Weights are the model's one arithmetic-adjacent output, so clamp
            // rather than trust: a stray 0 would make a point unscoreable and a
            // stray 10 would let one point swamp the rubric.
            const weight = Math.min(3, Math.max(1, Math.round(Number(r?.weight) || 1)));
            return { id: String(r?.id || `r${i + 1}`), point, weight };
        })
        .filter(Boolean)
        .slice(0, MAX_RUBRIC);

    // Ids must be unique — the grade is matched back by id, and duplicates would
    // silently collapse two points into one.
    const seen = new Set();
    for (const r of rubric) {
        if (seen.has(r.id)) r.id = `${r.id}_${seen.size}`;
        seen.add(r.id);
    }

    if (rubric.length < MIN_RUBRIC) return null;

    return {
        mode,
        brief,
        materials: String(raw.materials || '').trim().slice(0, 120),
        rubric,
        reference_solution: reference,
    };
}

/**
 * Put real line breaks back into prose that came through escapeLatexBackslashes.
 *
 * That helper escapes `\n`, `\t` and `\f` inside JSON strings so LaTeX like
 * `\nabla` and `\frac` survives JSON.parse. A paper brief and solution are
 * multi-paragraph markdown, so every intended line break arrives as a literal
 * backslash-n. The shared helper is load-bearing for the quiz paths, so newlines
 * are restored here, telling `\n` as newline from `\n` starting a LaTeX command
 * by what follows the backslash.
 *
 * Skipping `$…$` spans does not work: `$` also appears in C# interpolation, shell
 * variables and prices, and pairs with the next `$`, protecting everything
 * between. Matching the commands directly has no pairing to get wrong.
 *
 * Tabs and form feeds are NOT restored: markdown has no use for them, while
 * `\times`, `\theta`, `\text` and `\frac` are common.
 */
export function restoreProseNewlines(text) {
    const input = String(text || '');
    if (!input.includes('\\n') && !input.includes('\\r')) return input;

    // `\\` first so an escaped backslash is consumed whole and its trailing
    // character can't be mistaken for the start of a command.
    return input.replace(/\\\\|\\([a-zA-Z]+)|\\([nr])/g, (match, word, bare) => {
        if (match === '\\\\') return match;
        if (bare) return '\n';                       // \n or \r with no letters after it
        if (LATEX_NR_COMMANDS.has(word)) return match; // real LaTeX — leave alone
        const first = word[0];
        if (first === 'n' || first === 'r') {
            // A line break that ran straight into the next word (\npublic).
            return `\n${word.slice(1)}`;
        }
        return match;                                 // \times, \frac, \theta …
    });
}

/**
 * The exercise as the auditor reads it: its brief as an open question and its
 * reference solution as the model answer. One shape for the first audit and
 * every later one (feedGen's re-verification of a stamped exercise).
 */
export function paperAuditQuestion(exercise) {
    return { type: 'short_answer', question: exercise?.brief || '', correct_answer: exercise?.reference_solution || '', explanation: '' };
}

/**
 * May marked work on this exercise count as proof? Not when the auditor never
 * confirmed its reference solution. With a practice row the STORED row
 * decides, read at the moment of writing: a vision grade holds its copy for
 * the length of a model call, while the background chain may confirm the row
 * (it counts) or veto and delete it (a missing row is not proof). Only a call
 * with no row falls back to the copy in hand.
 */
function exerciseIsProof(exercise, feedItemId) {
    if (feedItemId == null) return !isUnverified(exercise);
    const row = db.prepare('SELECT content, meta FROM feed_items WHERE id = ?').get(feedItemId);
    return !!row && feedRowIsProof(row);
}

/**
 * Author one paper exercise for a node. Returns a validated exercise or null.
 * Two attempts: a small model's first shot at a strict schema often misses a
 * field.
 *
 * The reference solution is AUDITED before the exercise is kept
 * (`verifyQuestion`, short-answer mode). A wrong one fails every correct
 * learner, and it is what the no-vision path hands them to self-mark by.
 * Disputed on both attempts means no exercise. An auditor that cannot answer
 * keeps it STAMPED unverified (server/questionTrust.js): marked work on it
 * writes no evidence (`exerciseIsProof`) unless the feed's background chain got
 * a confirming verdict before the mark (a mark consumes the card, so an earlier
 * one stays uncounted).
 */
export async function generatePaperExercise(nodeId, nodeTitle, { signal, priorFault = null } = {}) {
    const { text: context, manifest } = nodeContext(nodeId, { call: 'paper.write', lessons: true });
    const source = questionSource(nodeId);
    const lang = getNodeLanguage(nodeId);
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const { system, user } = AI_PROMPTS.paper_exercise(nodeTitle, context, { lang, priorFault });
            const resp = await generateResponse(user, system, [], { temperature: 0.5, signal, operation: 'questions', callId: 'paper.write', manifest });
            const exercise = validatePaperExercise(parseObjectResponse(resp));
            if (!exercise) continue;
            const audit = await verifyQuestion(nodeTitle, paperAuditQuestion(exercise), { signal, source, locale: lang?.code });
            if (!audit.ok) {
                console.warn(`[Paper] Discarded an exercise on "${nodeTitle}": its reference solution failed the audit (${audit.reason})`);
                continue;
            }
            return audit.available ? exercise : markUnverified(exercise, audit.reason);
        } catch (err) {
            // A final refusal (aiJobs.js fallsOver) says nothing about the
            // topic: the caller must not record it as an exercise that failed.
            if (err?.name === 'AbortError' || err?.final === true) throw err;
        }
    }
    return null;
}

// ONE prompt, both modes: a vision model reads and sees in the same pass, and a
// transcribe-only prompt makes it drop what marks are for (a diagram becomes
// "[diagram: …]").
//
// The contract owed to the marker is EXHAUSTIVENESS, not brevity: the marker
// treats this report as its own sight of the page, so an unmentioned label is
// indistinguishable from an absent one.
const READ_PAGE_PROMPT =
    'You are the marker\'s eyes. You are looking at a photograph of a learner\'s handwritten work — writing, drawings, or both — and your report is the ONLY thing the marker will ever see of this page. Whatever you leave out cannot be credited to them.\n' +
    'Report the page in reading order as GitHub-flavoured Markdown, keeping every question or part label (1, 2, a, b, i, ii, ①) exactly where it sits on the page, so the marker can tell which working answers which part.\n' +
    'WRITING — transcribe it exactly, mathematics in LaTeX (inline $...$, displayed $$...$$). Copy mistakes faithfully: a wrong sign, a dropped term or a slip in arithmetic must survive exactly as written — you are not correcting the work, and silently fixing an error hides the very thing being marked. Mark what you genuinely cannot read, or what runs out of the frame, as [illegible] rather than guessing or skipping it (a grey smear or a washed-out patch where lines of writing should be IS writing). Note crossed-out working as ~~struck through~~ if it is still readable, otherwise ignore it.\n' +
    'DRAWINGS — never write "[diagram]" or a one-line summary. Describe the drawing completely enough that someone who cannot see it could redraw it: what is drawn, how many of each feature, where each sits relative to the others, which lines are straight, parallel or closed, what is shaded and how heavily, and EVERY letter, number and mark written on or beside it together with the thing each one labels ("four dots sit on the axis, one at each end and two evenly between them, each with N written under it; the three arcs between them each have A written above"). Be exhaustive about labels above all — the marker cannot tell an unmentioned label from a missing one.\n' +
    'Say plainly what is ABSENT where the absence is meaningful ("the right-hand end carries no label", "no axes are drawn").\n' +
    'Never judge, grade, score, correct or praise. Report what is there; the marking is not yours.\n' +
    'If the page carries no work at all, reply with exactly: BLANK PAGE\n' +
    'Output ONLY the report — no preamble, no commentary.';

// Phrases a model emits when it cannot see the image. A text-only model behind an
// OpenAI-compatible endpoint either says this or invents a page; this catches the
// honest half (`decidePaperVision`'s verified-only default covers the rest).
//
// This guard separates "bad photo, nothing recorded" from "a fabricated grade in
// mastery evidence", so it is not English-only: a model refuses in the language
// it was prompted in, which is the project's.
//
// The patterns also run over a learner's own transcribed page, so a verb alone
// ("я не могу", "I don't see") is never enough: it starts worked answers too. The
// English, Ukrainian and Russian ones name the image they cannot see, directly or
// after up to four words of the same sentence.
const NO_IMAGE_PATTERNS = [
    // English
    /\b(?:(?:i (?:can(?:not|['’]t)|do not|don['’]t)|i(?: am|['’]m) unable to|unable to) (?:see|view|access|process|read|open|analy[sz]e|make out)\s+(?:(?:[a-z'’]+\s+){0,4}?(?:in|on|from|of)\s+)?(?:(?:the|any|this|that|an?|your|attached|uploaded)\s+)*(?:image|photo|picture|page|attachment|file|scan|handwriting)s?\b(?!\s+(?:number|name|size))|no image (?:was )?(?:provided|attached|found)|as an ai(?: language)? model|i don['’]t have the ability to (?:see|view))/i,
    // Dutch
    /\b(?:ik kan (?:de |het )?(?:afbeelding|beeld|foto)? ?niet (?:zien|bekijken|openen|verwerken|lezen)|geen (?:afbeelding|foto) (?:ontvangen|gevonden|aangeleverd)|als (?:een )?ai[- ]?(?:taal)?model)/i,
    // German
    /\b(?:ich kann (?:das |die |kein )?(?:bild|foto)? ?nicht (?:sehen|anzeigen|öffnen|verarbeiten|lesen)|kein bild (?:vorhanden|gefunden|übermittelt)|als (?:ein )?ki[- ]?(?:sprach)?modell)/i,
    // French
    /\b(?:je ne (?:peux|suis) pas (?:voir|capable de voir|en mesure de voir)|je ne vois (?:pas|aucune) (?:d'|l')?image|aucune image (?:n'a été )?(?:fournie|trouvée|jointe)|en tant que mod[èe]le (?:de langage |d'ia)?)/i,
    // Spanish
    /\b(?:no puedo (?:ver|acceder a|procesar|leer) (?:la |ninguna )?imagen|no (?:se ha |he )?(?:recibido|encontrado|proporcionado) (?:ninguna )?imagen|como (?:un )?modelo de (?:lenguaje|ia))/i,
    // Italian
    /\b(?:non posso (?:vedere|accedere|elaborare|leggere) (?:l'|nessuna )?immagine|non vedo (?:alcuna |nessuna )?immagine|nessuna immagine (?:fornita|trovata|allegata)|come (?:un )?modello (?:linguistico|di ia))/i,
    // Portuguese
    /\b(?:não (?:posso|consigo) (?:ver|acessar|processar|ler) (?:a |nenhuma )?imagem|nenhuma imagem (?:foi )?(?:fornecida|encontrada|anexada)|como (?:um )?modelo de (?:linguagem|ia))/i,
    // Polish
    /(?:nie (?:mogę|moge) (?:zobaczyć|zobaczyc|wyświetlić|odczytać|przetworzyć)|nie widzę (?:żadnego )?(?:obrazu|zdjęcia)|brak (?:obrazu|zdjęcia)|jako model (?:językowy|ai))/i,
    // Romanian
    /(?:nu (?:pot|reu[șs]esc s[ăa]) (?:vedea|v[ăa]d|accesa|accesez|procesa|procesez|citi|citesc)|nu v[ăa]d (?:nicio )?imagine|nicio imagine (?:nu a fost )?(?:furnizat[ăa]|g[ăa]sit[ăa])|ca (?:un )?model (?:lingvistic|de ia))/i,
    // Ukrainian
    /(?:я не (?:можу|бачу)\s+(?:(?:побачити|переглянути|обробити|прочитати)\s+)?(?:\p{L}+\s+){0,4}?(?:зображенн|фото|картинк|знімк|сторінк|файл)|зображенн\p{L}* не (?:надано|знайдено)|як (?:мовна )?модель шту)/iu,
    // Russian
    /(?:я не (?:могу|вижу)\s+(?:(?:увидеть|просмотреть|обработать|прочитать)\s+)?(?:\p{L}+\s+){0,4}?(?:изображени|фото|картинк|снимк|страниц|файл)|изображени\p{L}* не (?:предоставлено|найдено)|как (?:языкова́?я )?модель ии|как ии[- ]модель)/iu,
];

function looksLikeNoImage(text) {
    return NO_IMAGE_PATTERNS.some(re => re.test(text));
}

/**
 * Exported so the fabrication guard can be tested without a model call.
 */
export function isUnreadable(text) {
    const t = String(text || '').trim();
    return t.length < 12 || isBlankOrRefusal(t);
}

/** The reader's own "nothing here" and a model's "I can't see it", with no length rule. */
function isBlankOrRefusal(t) {
    return /^BLANK PAGE\.?$/i.test(t) || looksLikeNoImage(t);
}

/**
 * Read a photographed page into words. Throws on transport/model failure so the
 * caller can tell a broken model from a blank page.
 *
 * Takes no `mode`: it shapes the scan and the marker's framing, not what the
 * reader may see.
 */
export async function readSheet(imageBuffer, { signal, model, mime = 'image/jpeg' } = {}) {
    const text = await transcribeImageToText(imageBuffer, { signal, model, prompt: READ_PAGE_PROMPT, mime, timeout: 180000, callId: 'paper.read' });
    return String(text || '').trim();
}

function normalizeGrade(raw, exercise) {
    if (!raw || typeof raw !== 'object') return null;

    const rubric = exercise.rubric || [];
    const entries = (Array.isArray(raw.rubric_results) ? raw.rubric_results : []).filter(r => r && r.id != null);
    // An entry with no ruling in it leaves its point out, whatever it says.
    const byId = new Map(entries.filter(r => String(r.met ?? '').trim()).map(r => [String(r.id), r]));
    // Rulings that name none of the points are not a mark: ask again.
    if (raw.readable !== false && !rubric.some(p => byId.has(p.id))) return null;
    // Points listed as hidden count only with the place that hides them named.
    const place = [raw.unclear].flat().filter(p => typeof p === 'string' && p.trim()).map(p => restoreProseNewlines(p).trim()).join('; ');
    const hidden = new Set(place && Array.isArray(raw.hidden) ? raw.hidden.map(String) : []);
    // Asked about the open points only (paperReading.js openPart), an answer that
    // names any other numbered them its own way: which is which is a guess.
    if (rubric.some(p => p.of) && [...entries.map(r => String(r.id)), ...hidden].some(id => !rubric.some(p => p.id === id))) return null;

    // Build results from the AUTHORED rubric, not the model's list: a model that
    // returns five results for a four-point rubric, or renames an id, must not be
    // able to change what the learner is being marked on. A point it passed over
    // was not ruled on, which is not the same as missed.
    // A small model names the blurred place and still says "nothing is drawn": a
    // miss it also lists as `hidden` in such a place is a point it could not read.
    const results = rubric.map(point => {
        const hit = byId.get(point.id);
        const own = restoreProseNewlines(hit?.comment).trim();
        const covered = !isMet(hit) && hidden.has(point.id);
        const unread = covered || !hit || isUnread(hit);
        return {
            id: point.of ?? point.id,
            point: point.point,
            weight: point.weight,
            met: isMet(hit),
            // Its own words about a point it calls a miss may be a verdict: the place stands in.
            comment: (covered && !(own && isUnread(hit)) ? place : own).slice(0, 400),
            ...(unread ? { unread } : {}),
            ...(!hit && !covered ? { skipped: true } : {}),
        };
    });

    return {
        readable: raw.readable !== false,
        // Present on the one-pass path, absent when marking pre-read words. It is
        // multi-paragraph markdown inside JSON, so it needs the same newline
        // restoration as the prose fields.
        transcription: restoreProseNewlines(raw.transcription).trim(),
        results,
        // Counted here, never taken from the model's own arithmetic.
        ...totals(results),
        feedback: restoreProseNewlines(raw.feedback).trim(),
        nextAction: restoreProseNewlines(raw.next_action).trim().slice(0, 300),
    };
}

/** A point the marker said nothing about is worth one more ask before the learner is sent for another photo; one it called unreadable is not. */
const passedOver = (grade) => grade.readable && grade.results.some(r => r.skipped);

/** That second ask fills in only what the first left out: a point already ruled on keeps its ruling. */
function fillIn(first, second) {
    if (!second.readable) return first;
    const results = first.results.map((r, i) => (r.skipped ? second.results[i] : r));
    // The words that go with the rulings, and what was read of the page, are the
    // second answer's only when it agrees with every ruling.
    const agrees = results.every((r, i) => r.met === second.results[i].met && !r.unread === !second.results[i].unread);
    const { feedback, nextAction } = agrees ? second : first;
    return { ...first, transcription: first.transcription || (agrees ? second.transcription : ''), results, ...totals(results), feedback, nextAction };
}

/**
 * Read and mark the page in ONE pass. Returns `{ grade, raw }`: `grade` is null
 * when the model's answer is not a usable object, and `raw` is its last reply so
 * the caller can tell a refusal from a malformed grade. Throws only on
 * transport/model failure.
 */
export async function gradePage(exercise, imageBuffer, { signal, model, mime = 'image/jpeg', lang = null, earlier = null } = {}) {
    const prompt = AI_PROMPTS.paper_grade_visual(exercise, exercise.mode === 'photo', { lang, earlier });
    let raw = '';
    let lastErr = null;
    let part = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            raw = String(await transcribeImageToText(imageBuffer, { signal, model, prompt, mime, timeout: 180000, callId: 'paper.grade_page' }) || '').trim();
            const grade = normalizeGrade(parseObjectResponse(raw), exercise);
            if (grade && part) return { grade: fillIn(part, grade), raw };
            if (grade && !passedOver(grade)) return { grade, raw };
            part ??= grade;
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            lastErr = err;
        }
    }
    if (lastErr && !raw) throw lastErr;
    return { grade: part, raw };
}

/**
 * Mark a transcription against the exercise. Returns a normalized grade, or null
 * if the model produced nothing usable after two attempts.
 */
export async function gradeTranscription(exercise, transcription, { signal, lang = null, earlier = null } = {}) {
    const isDrawing = exercise.mode === 'photo';
    let part = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const { system, user } = AI_PROMPTS.paper_grade(exercise, transcription, isDrawing, { lang, earlier });
            const resp = await generateResponse(user, system, [], { temperature: 0.2, signal, job: 'checks', callId: 'paper.grade_text' });
            const grade = normalizeGrade(parseObjectResponse(resp), exercise);
            if (grade && part) return fillIn(part, grade);
            if (grade && !passedOver(grade)) return grade;
            part ??= grade;
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
        }
    }
    return part;
}

/** Why a photo was not marked: `reason` in English, its key for the learner's language. */
const unreadable = (key) => ({ reason: key, messageKey: key });

/** A mark's verdict: right with every point met, partly with some, wrong with none. */
const paperVerdict = (score, total) => verdictOf({ correct: total > 0 && score >= total ? true : score > 0 ? null : false, partial: score > 0 && score < total });

/** The paper's answer row, in the transaction that writes its attempt and evidence. */
function logPaperAnswer({ attemptRowId, nodeId, feedItemId, response, score, total, partsRight, parts, timing, evidenceId, selfGraded }) {
    const uuid = db.prepare('SELECT uuid FROM paper_attempts WHERE id = ?').get(attemptRowId)?.uuid;
    logAnswers('paper', `paper:${uuid ?? attemptRowId}`, [{
        nodeId, itemRef: feedItemId ? `fi:${feedItemId}` : null, format: 'paper', response,
        verdict: paperVerdict(score, total), measures: { partsRight, parts, score, total },
        ...readTiming(timing), evidenceId: evidenceId ?? null, ...(selfGraded ? { facets: { selfGraded: true } } : {}),
    }]);
}

/**
 * Remember a kept answer's mark (server/answerTime.js), in the transaction that
 * writes it, so the same answer sent again gets it back. Named by uuid: the
 * outcome syncs, and a row number means nothing on another device.
 */
function rememberMark(attemptRowId, feedItemId) {
    if (!answerId()) return;
    recordOnce('paper', answerId(), () => ({ attempt: db.prepare('SELECT uuid FROM paper_attempts WHERE id = ?').get(attemptRowId)?.uuid ?? null }), paperSubject(feedItemId));
}
/**
 * What a kept answer's id stands for here: this exercise, whichever way it was
 * marked. Three parts, the third (a topic) left out: the shape of a stream
 * card's subject, which sync translates (server/syncWire.js).
 */
export const paperSubject = (feedItemId) => `practice|fi-${feedItemId}|`;

/**
 * Full submit path: store the processed image, read it, mark it, record the
 * evidence. Returns { status, ... }:
 *   'graded'     a real grade; evidence written under evidence_type 'paper'
 *   'unreadable' nothing is recorded and the learner retakes: a bad photo is not a
 *   wrong answer, and recording it would poison the mastery estimate. With
 *   `unread`, only those points could not be read: the rest is kept for the
 *   next photo (paperReading.js). With `again`, the model gave no reading of
 *   the photo, so the same one may be sent again
 *   'no_vision'  no trustworthy vision model; the card self-marks
 */
export async function gradePaperAttempt(attempt) {
    const held = [];
    try { return await markPhoto(attempt, held); } finally { rowsSettled(held); }
}

async function markPhoto({ nodeId, feedItemId = null, exercise, imageBuffer, signal, claim = null, timing = null }, held) {
    const mode = exercise.mode === 'photo' ? 'photo' : 'document';

    const { use, model } = await decidePaperVision();
    if (use !== 'yes') {
        return { status: 'no_vision', reason: 'No verified vision model — mark your own work against the solution.' };
    }

    // Store the PROCESSED image before grading, so a failed model call leaves
    // the attempt retryable without a re-shoot.
    // Not asked for room (storageRoom.js): an answer is never refused for it.
    const { hash } = vaultStorage.put(imageBuffer, { rowLater: true });
    held.push(hash);

    // The transcription follows the page; the feedback is read by the learner, so
    // it follows the PROJECT's language.
    const lang = getNodeLanguage(nodeId);
    // An earlier photo settled some points (paperReading.js): this one is asked
    // about the rest. The same photo to the same model is not looked at twice.
    const earlier = readingOf(feedItemId);
    const seen = (reading) => !!reading?.photos.some(p => p.hash === hash && p.model === model);
    const partly = (reading) => ({
        status: 'unreadable', imageHash: hash, unread: reading.open,
        ...unreadable(k('Part of your work could not be read, so it is not marked yet.')),
    });
    if (seen(earlier)) return partly(earlier);
    // Read again: another photo may have settled points while this one was with the model.
    const nothing = (text, feedback = '') => {
        // No answer, or a model that saw no image, is not a look: the photo may be sent again.
        const again = !text.trim() || looksLikeNoImage(text);
        if (!again) noteLook(feedItemId, { hash, model });
        const now = readingOf(feedItemId);
        // With points settled a close-up will do, and the marker's feedback may say how those were marked.
        if (now) return { ...partly(now), transcription: text, again };
        return {
            status: 'unreadable', imageHash: hash, transcription: text, again,
            ...(feedback ? { reason: feedback } : unreadable(k('Nothing in that photo could be read. Check the light, and that the whole page is in the frame.'))),
        };
    };
    const asked = openPart(exercise, earlier);
    let transcription = '';
    let grade = null;
    try {
        const pass = await gradePage(asked, imageBuffer, { signal, model, lang, earlier });
        grade = pass.grade;
        transcription = grade ? grade.transcription : pass.raw;
        // A model that cannot actually see the image refuses in prose rather than
        // JSON, so the refusal lands in `raw` and never parses. Catch it here or
        // the fallback below spends a second call re-asking a blind model.
        if (!grade && isUnreadable(pass.raw)) {
            // Too short to be a mark, and not the word for a blank page: no reading of the photo.
            return nothing(isBlankOrRefusal(pass.raw) ? pass.raw : '');
        }
    } catch (err) {
        if (err?.name === 'AbortError') throw err;
        return { status: 'error', imageHash: hash, ...keyed('Could not read the photo: {{why}}', { why: publicMessage(err) }) };
    }

    // One pass asks a model to see, read, judge and emit JSON at once, a heavy ask
    // for a 9-14B local model. When it comes back unusable, split the work instead
    // of failing. Never the default: the split costs marks.
    if (!grade) {
        try {
            transcription = await readSheet(imageBuffer, { signal, model });
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            return { status: 'error', imageHash: hash, ...keyed('Could not read the photo: {{why}}', { why: publicMessage(err) }) };
        }
        // A close-up of one line can be a few characters: no length rule there.
        if (earlier ? !transcription || isBlankOrRefusal(transcription) : isUnreadable(transcription)) {
            return nothing(transcription);
        }
        grade = await gradeTranscription(asked, transcription, { signal, lang, earlier });
    }

    if (!grade) {
        return { status: 'error', imageHash: hash, transcription, ...keyed('The model did not return a usable grade.') };
    }
    // A short answer is a real answer, so the one-pass marker's transcription is
    // not length-checked: it is unreadable when it is empty (a marker that never
    // read the page leaves it out), blank or a refusal, and the marker's own
    // `readable` veto below speaks for the rest. A transcription the reader wrote
    // on the fallback path was length-checked above.
    const blank = !transcription.trim() || isBlankOrRefusal(transcription.trim());
    if (blank) return nothing(transcription);
    // The grader gets its own veto: it read the transcription and concluded there
    // was no attempt on the page. Trust it over the length heuristic above.
    if (!grade.readable || grade.total === 0) {
        return nothing(transcription, grade.feedback);
    }
    if (grade.results.every(r => r.unread)) return nothing(transcription);

    // One grade per exercise: the caller's `claim` (consuming the feed card)
    // runs in the same transaction as the attempt and its evidence, so a
    // second grade of the same card that finished while this one was with
    // the model writes nothing, and a failed write leaves the card to retake.
    const look = grade;
    const written = db.transaction(() => {
        // What another photo settled while this one was with the model stands.
        const now = readingOf(feedItemId);
        if (seen(now)) return { partly: now };
        grade = mergeReading(exercise, now, look);
        // Not marked until every point is read: a mark over the readable points
        // alone would score a page higher the worse its photo is.
        if (unreadOf(grade).length) {
            const reading = holdReading(feedItemId, now, { grade, transcription, photo: hash, model });
            return reading ? { partly: reading } : null;
        }
        if (claim && !claim(grade)) return null;
        transcription = joinReadings(now, transcription);
        grade.transcription = transcription;
        // The first photo is the page; a later one may be a close-up of a part.
        const page = now?.photos.map(p => p.hash).find(h => vaultStorage.exists(h)) ?? hash;
        // `graded_by` says HOW it was marked ('vision' vs 'self'); `generated_by`
        // says WHICH model did it. The self-grade path below deliberately leaves the
        // latter NULL — a person marked that one.
        const attempt = db.prepare(`
            INSERT INTO paper_attempts (node_id, feed_item_id, mode, image_hash, transcription, grade, score, total, graded_by, generated_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'vision', ?, ?)
        `).run(nodeId, feedItemId, mode, page, transcription, JSON.stringify(grade), grade.score, grade.total, aiProvenance({ job: 'checks' }), answerSql());
        rememberMark(attempt.lastInsertRowid, feedItemId);

        // Evidence is recorded in rubric-weight units, so a 6-weight exercise carries
        // more than a 4-weight one — and clears MIN_GATE_QUESTIONS the same way a
        // real quiz does. Marked against a reference solution nobody confirmed,
        // the attempt is kept as history and writes no evidence.
        const answer = (evidenceId) => logPaperAnswer({
            attemptRowId: attempt.lastInsertRowid, nodeId, feedItemId,
            response: { transcription, imageHash: page }, score: grade.score, total: grade.total,
            partsRight: grade.results.filter(r => r.met).length, parts: grade.results.length, timing, evidenceId,
        });
        if (!exerciseIsProof(exercise, feedItemId)) { answer(null); return { attempt, page, mastery: null, unproven: true }; }
        const mastery = updateMasteryFromAttempt(nodeId, grade.score, grade.total, 'paper', {
            source: 'paper',
            mode,
            attemptId: attempt.lastInsertRowid,
        });
        answer(mastery?.evidence_id);
        return { attempt, page, mastery };
    })();
    if (!written) return { status: 'duplicate' };
    if (written.partly) return partly(written.partly);
    const { attempt, page, mastery, unproven } = written;

    return {
        status: 'graded',
        attemptId: attempt.lastInsertRowid,
        imageHash: page,
        transcription,
        grade,
        mastery,
        ...(unproven ? { unproven: true } : {}),
    };
}

/**
 * The no-vision path: the learner marks their own work against the reference
 * solution. Recorded as `graded_by: 'self'` so history tells a machine grade
 * from a self-assessment, but it still feeds BKT: comparing working line by
 * line against a worked solution is real learning. Exception: an exercise whose
 * reference no auditor confirmed keeps the attempt and writes no evidence, like
 * a vision mark.
 */
export function recordSelfGrade({ nodeId, feedItemId = null, exercise, metCount, timing = null }) {
    const rubric = exercise.rubric || [];
    const total = rubric.reduce((sum, r) => sum + (r.weight || 1), 0);
    const clamped = Math.max(0, Math.min(rubric.length, Math.round(Number(metCount) || 0)));
    // The learner reports how many points they hit, not which — scale it onto the
    // weighted total so self-grades and machine grades live on one scale.
    const score = rubric.length === 0 ? 0 : Math.round((clamped / rubric.length) * total);

    // The attempt, its evidence and its answer row commit together.
    return db.transaction(() => {
        const attempt = db.prepare(`
            INSERT INTO paper_attempts (node_id, feed_item_id, mode, score, total, graded_by, created_at)
            VALUES (?, ?, ?, ?, ?, 'self', ?)
        `).run(nodeId, feedItemId, exercise.mode === 'photo' ? 'photo' : 'document', score, total, answerSql());
        rememberMark(attempt.lastInsertRowid, feedItemId);
        const answer = (evidenceId) => logPaperAnswer({
            attemptRowId: attempt.lastInsertRowid, nodeId, feedItemId, response: { met: clamped },
            score, total, partsRight: clamped, parts: rubric.length, timing, evidenceId, selfGraded: true,
        });

        if (!exerciseIsProof(exercise, feedItemId)) {
            answer(null);
            return { status: 'graded', attemptId: attempt.lastInsertRowid, score, total, mastery: null, selfGraded: true, unproven: true };
        }
        const mastery = updateMasteryFromAttempt(nodeId, score, total, 'paper', {
            source: 'paper',
            selfGraded: true,
            attemptId: attempt.lastInsertRowid,
        });
        answer(mastery?.evidence_id);
        return { status: 'graded', attemptId: attempt.lastInsertRowid, score, total, mastery, selfGraded: true };
    })();
}
