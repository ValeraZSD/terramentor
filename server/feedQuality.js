import db from './database.js';
import { generateResponse, AI_PROMPTS } from './ai.js';
import { parseObjectOrNull } from './agentic.js';
import {
    sameCode, parseNumber, normalizeTyped, picksKey,
    readPieces, templateParts, bankHolds, servedInKeyOrder, assemblyAgrees, ASSEMBLE_LIMITS,
} from './answerFormats.js';
import {
    canonicalOption, sameOption, sameOptionCased, keyEchoesStem, keyIsLengthOutlier, isShapeOnlyOption, symmetricAboutStem } from './questionOptions.js';
import {
    SCRIPTS, getNodeLanguage, closerPatterns, nativeScripts, driftedToEnglish,
} from './language.js';
import { linearCombinationFaults } from './arithmetic.js';
import { sameUpToFiller } from './answerTokens.js';
import { numberKeyAgrees, sameQuantity } from './numberAnswers.js';
import { isVisualBrief } from './visualAuthor.js';
import { findDrills, parseDrillBody, drillDefects, answerPool, rewriteDrill, replaceDrill } from './drillCheck.js';

/**
 * Quality gates for AI-authored feed content.
 *
 * MECHANICAL checks (cheap, deterministic, always run) decide everything the text
 * shows. MODEL checks (one extra call, background only) decide what cannot be:
 * whether an answer key is right, and whether a visual depicts its prose.
 *
 * Fails CLOSED (a verdict against the content removes or rewrites it):
 *   - a mechanical defect: the lesson is rewritten, the question re-authored, a
 *     question that keeps failing is skipped;
 *   - a disputed answer key (verifyQuestion ok=false): never served, saved or
 *     probed;
 *   - a visual the checker calls wrong: stripped; one showing the prose is wrong:
 *     the prose is rewritten;
 *   - a lesson whose facts or arithmetic the auditor calls broken: rewritten,
 *     then served with the fault shown on the card;
 *   - a drill item whose key the cold verifier does not reproduce: removed, and
 *     the whole drill when too few survive or too many were wrong
 *     (vetLessonDrills, drillCheck.js).
 *
 * DEGRADES (a checker with no verdict is no evidence against the content, so it
 * is kept, never recorded as checked):
 *   - a question the verifier could not answer about is served and saved but
 *     STAMPED unverified (server/questionTrust.js): practice, never proof. It
 *     writes no mastery evidence, mastery-check/practice draws and placement
 *     probes skip it, and feedGen.js re-asks later (confirmed it counts, disputed
 *     it is deleted);
 *   - an unjudged visual goes in `visualsUnchecked`, a drill in
 *     `drillsUnchecked`, an unreadable lesson is marked `unaudited`; none gets
 *     the `audited` stamp.
 *
 * Nothing here throws out of the generator.
 */

/**
 * CERTIFY_MAX_SENTENCES: the longest final paragraph (in sentences) the unanchored
 * `certify` pattern may strip; a longer closing is teaching.
 *
 * stripSelfCertifyingCloser removes the trailing paragraph that certifies the
 * learner ('You can now…'). The prompt bans it but models persist, so it is also
 * cut mechanically, only as a WHOLE trailing paragraph. `lang` is the project's
 * language (server/language.js); null means English. A declared language with no
 * patterns strips NOTHING: a style defect is better left than a real closing
 * argument deleted. The anchored `closer` catches a paragraph opening with the
 * certification; the unanchored `certify` catches it buried in a clause.
 */
const CERTIFY_MAX_SENTENCES = 2;

function sentenceCount(text) {
    // Decimals and common abbreviations are not sentence ends.
    const masked = String(text).replace(/\d[.,]\d/g, '00').replace(/\b(?:e\.g|i\.e|etc|vs|cf)\./gi, 'xx');
    return (masked.match(/[.!?](?:\s|$)/g) || []).length || 1;
}

export function stripSelfCertifyingCloser(markdown, lang = null) {
    const text = String(markdown || '').trimEnd();
    const patterns = closerPatterns(lang || { code: 'en' });
    if (!patterns) return text;
    const paras = text.split(/\n\s*\n/);
    while (paras.length > 1) {
        const last = paras[paras.length - 1].trim();
        // Only a short, prose-only paragraph qualifies: never touch a fence, a
        // heading, a list, a formula block, or a real closing argument.
        const isProse = last.length < 400
            && !last.includes('```')
            && !last.startsWith('#')
            && !last.startsWith('-')
            && !last.startsWith('$$')
            && !/^\d+\./.test(last);
        const stripped = last.replace(/^[-*\s]+/, '');
        // A closer is ABOUT the learner: requiring a second-person reference
        // spares a final paragraph that merely opens with the same words.
        const opensWithOne = patterns.closer.test(stripped);
        const containsOne = Boolean(patterns.certify)
            && sentenceCount(stripped) <= CERTIFY_MAX_SENTENCES
            && patterns.certify.test(stripped);
        if (!isProse || (!opensWithOne && !containsOne) || !patterns.learnerRef.test(stripped)) break;
        paras.pop();
    }
    return paras.join('\n\n').trimEnd();
}

/**
 * Text deciding which scripts are legitimate in a lesson. Scoped to the whole
 * PROJECT, not the node: a kana topic of a Japanese course may be titled in
 * English, while a Dutch physics course still catches a stray Han character.
 */
const SCRIPT_REFERENCE_CACHE = new Map();

function nodeScriptReference(nodeId) {
    try {
        const projectId = db.prepare('SELECT project_id FROM live_nodes nodes WHERE id = ?').get(nodeId)?.project_id;
        if (projectId == null) return '';
        if (SCRIPT_REFERENCE_CACHE.has(projectId)) return SCRIPT_REFERENCE_CACHE.get(projectId);
        const project = db.prepare('SELECT name, description FROM live_projects projects WHERE id = ?').get(projectId) || {};
        const nodes = db.prepare(
            'SELECT title, description, notes FROM live_nodes nodes WHERE project_id = ? LIMIT 2000',
        ).all(projectId);
        const reference = [project.name, project.description,
            ...nodes.flatMap(n => [n.title, n.description, n.notes])].filter(Boolean).join(' ');
        SCRIPT_REFERENCE_CACHE.set(projectId, reference);
        return reference;
    } catch {
        return '';
    }
}

/**
 * Segments that talk as if the learner had JUST studied the previous topic. The
 * lesson writer is told where its topic sits in the course, and a model still
 * opens with 'As you learned in the previous lesson…', false when topics are
 * weeks apart. English only. Recalling the previous PART of the same topic is
 * fine; what fires names a previous TOPIC, LESSON or SESSION, or a 'last time'
 * addressed to the reader.
 */
const STALE_RECALL = [
    /\b(?:in|from|during|since) (?:the|our|your) (?:previous|last|preceding) (?:topic|lesson|session|chapter|module)\b/i,
    /\blast time,? (?:we|you)\b/i,
    /\bas (?:you|we) (?:just|recently) (?:learned|learnt|studied|covered) in (?:the|our) (?:previous|last) (?:topic|lesson)\b/i,
    /\byou(?: have|'ve|’ve)? (?:just|recently) (?:finished|completed) (?:the|a) (?:previous|last|topic|lesson)\b/i,
];

/**
 * A line drawn out of characters (`+------+`, `|______|`). Not a markdown
 * table's delimiter row, which has the same shape but renders as a table.
 */
const ART_LINE = /^\s*[|+][-=+|_\s]{6,}[|+]\s*$/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;

export function asciiArtLine(markdown) {
    const lines = String(markdown || '').split(/\r?\n/);
    return lines.some((line, i) => ART_LINE.test(line)
        && !(TABLE_DELIMITER.test(line) && i > 0 && lines[i - 1].includes('|')));
}

export function staleRecallFaults(markdown) {
    const text = String(markdown || '');
    for (const re of STALE_RECALL) {
        const m = text.match(re);
        if (m) {
            return [`the segment talks as if the learner had just studied the previous topic ("${m[0]}") — they may have finished it weeks ago; recall what you need neutrally ("earlier in the course…") and restate it`];
        }
    }
    return [];
}

export function lessonDefects(markdown, nodeId) {
    const problems = [];
    const text = String(markdown || '');

    if (text.trim().length < 200) problems.push('the segment is too short to teach anything');

    problems.push(...staleRecallFaults(stripSpecFences(text)));

    // An unclosed fence (visual or code block) swallows the rest of the lesson.
    const fences = text.match(/^```/gm) || [];
    if (fences.length % 2 !== 0) problems.push('a fenced block was opened and never closed');

    // Script leakage. A script is legitimate if the project declares a language
    // that writes in it, or its own material already uses it.
    const lang = getNodeLanguage(nodeId);
    const native = nativeScripts(lang);
    const reference = nodeScriptReference(nodeId);
    for (const { name, re } of SCRIPTS) {
        if (native.has(name)) continue;
        if (re.test(text) && !re.test(reference)) {
            problems.push(`${name} characters leaked into a lesson whose subject does not use them`);
        }
    }

    // Language drift: a model asked for Polish that reverts to English stays in
    // the same script, so the script check cannot see it. Only checkable once
    // the project declares its language.
    if (driftedToEnglish(text, lang)) {
        problems.push(`the segment is written in English, but this project is studied in ${lang.name}`);
    }

    // ASCII art collapses on a phone and no other check sees it.
    if (asciiArtLine(text)) problems.push('the segment draws a picture out of characters');

    // Arithmetic settled with no model: a sum of multiples of one symbol that
    // does not add up. Works when no model is reachable.
    for (const fault of linearCombinationFaults(stripSpecFences(text))) {
        problems.push(`the equation "${fault.statement}" does not add up — ${fault.expected}`);
    }

    return problems;
}

/**
 * Is this question about the APP's own bookkeeping (project name, tree path, node
 * status) rather than the subject?
 *
 * `buildNodeContext` hands the author the topic's material and the app's record in
 * one block, and a model may quiz the record ('According to the schedule status, how
 * many days behind is the project?'). That is evidence about filing, not the subject.
 * The `Path:` and `Project:` lines stay quizzable, so the rule lives here.
 *
 * PRECISION IS THE DESIGN: project management and Linux courses genuinely ask about
 * schedules and paths. So a plan word alone is never enough: the question must also
 * point at THIS record, by the project's name, an ancestor title of this node, or
 * deictically ('this course', 'the path'). Citing the record as the source of truth
 * is always a fault. It must not fire on exam timing, licensing steps, calculator
 * rules or investor tranches.
 */
// Forms that are only ever ABOUT the record, so they need no second signal:
// citing it as the source of truth (the same fault as the banned "according to
// the material"), or naming the node's own `status` column.
const CITED_RECORD = /\b(?:according to|based on|per|as (?:shown|stated|listed) in) the (?:schedule|project) status\b|\bstatus of this (?:topic|project)\b|\bthis (?:topic|project)'?s status\b/i;

// Words for a plan's STATE or SHAPE. Project management and logistics use every
// one of them about their own subject, so they count only alongside a reference
// to THIS record.
const PLAN_TERM = /\b(?:schedule status|project status|on schedule|behind schedule|ahead of schedule|on track|off track|days? (?:behind|ahead)|section of the path|under which path)\b/i;

const DEICTIC_RECORD = /\b(?:this|the current) (?:project|course|curriculum|roadmap|study plan)\b|\bthe path\b/i;

// The lesson writer is told where its topic sits and when each neighbour was
// finished (courseContext.js). That filing gets quizzed ('Which topic comes
// right before this one?'), so these forms fire alone: no subject asks about
// the learner's own study history or this course's running order.
const LEARNER_HISTORY = /\b(?:when|how long ago) did (?:you|the learner) (?:last |first )?(?:finish|complete|study|start|read|review)\b|\bwhich (?:topic|lesson) (?:comes|came|is|was) (?:right |directly |immediately )?(?:before|after|next)\b|\b(?:previous|next|preceding|following) topic in (?:this|the) (?:course|curriculum|project)\b/i;

// The writers are handed the learner's course goal as scope, and may quiz it
// ('What is the aim of this course?'). Only forms that cite the goal or point at
// THIS course fire. A word problem states 'your goal', and 'this course' can be
// antibiotics or golf, so 'your' alone is never enough and 'this course' counts
// only where the sentence ends with it.
const COURSE_END = String.raw`(?:course|curriculum|study plan)(?=\s*(?:[?.,;:!)]|$))`;
const LEARNER_GOAL = new RegExp([
    // the goal cited as the source of truth
    String.raw`\b(?:according to|based on|as (?:stated|described|given|set) in|per) (?:the learner'?s|your (?:stated|study|learning|course)|the course'?s?|this course'?s) (?:goal|aim|objective)s?\b(?!\s+of\b)`,
    // the goal of THIS course
    String.raw`\b(?:goal|aim|purpose|objective)s? (?:of|for) this ${COURSE_END}`,
    String.raw`\bthis (?:course|curriculum)'?s (?:goal|aim|purpose|objective)s?\b`,
    String.raw`\b(?:your|the learner'?s) (?:own )?(?:goal|aim)s? (?:for|in|with) this ${COURSE_END}`,
].join('|'), 'i');

// …and the standing phrases themselves as options: two of them means the
// question's answer is a line of that block.
const STANDING_OPTION = /^\s*(?:(?:finished|started,? last studied|last studied)\s+(?:today|yesterday|\d+\s+(?:days?|weeks?|months?|years?)\s+ago|over a year ago)|not (?:yet )?studied(?: yet)?|skipped)\s*\.?\s*$/i;

// A heading the app numbered or labelled ('00 — Setup…', 'Phase 1: …', '1.1
// Understand…'). Reproducing one quotes the curriculum's filing; a plain topic
// title in a question usually just names its subject.
const DECORATED_HEADING = /^\s*(?:\d+[.)\-—:\s]|(?:phase|domain|chapter|module|unit|part|section|stage|week)\b\s*[\dA-Z]+\b)/i;

/** Letters and digits only: the em dash in a project's name is not a difference. */
const flatten = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Does the text name the app's record of THIS course? Short names are ignored
 * on purpose — a project called "C" would otherwise match every question.
 */
function namesThisRecord(nodeId, raw, flat) {
    if (DEICTIC_RECORD.test(raw)) return true;
    const node = db.prepare('SELECT project_id, parent_id FROM live_nodes nodes WHERE id = ?').get(nodeId);
    if (!node) return false;

    const project = db.prepare('SELECT name FROM live_projects projects WHERE id = ?').get(node.project_id);
    if (project) {
        const full = flatten(project.name);
        // Courses are named "Subject — Qualifier", and both the learner and the
        // model refer to one by the head alone ("the Physics project").
        const head = flatten(String(project.name).split(/[—–:|(]/)[0]);
        if (full.length >= 12 && flat.includes(full)) return true;
        if (head.length >= 8 && flat.includes(head)) return true;
    }

    let id = node.parent_id;
    for (let depth = 0; id && depth < 20; depth++) {
        const parent = db.prepare('SELECT parent_id, title FROM live_nodes nodes WHERE id = ?').get(id);
        if (!parent) break;
        if (DECORATED_HEADING.test(parent.title)) {
            // Numbering is not reproduced when someone means the subject, so the
            // decoration is dropped before comparing.
            const bare = flatten(String(parent.title).replace(DECORATED_HEADING, ''));
            if (bare.length >= 12 && flat.includes(bare)) return true;
        }
        id = parent.parent_id;
    }
    return false;
}

/**
 * Options that are, verbatim, other topics in this same course. Independent of
 * any vocabulary: a question whose choices are the curriculum's own headings is
 * asking the learner to navigate the app, whatever words it used to ask it.
 */
function optionsAreCurriculumTitles(question, nodeId) {
    const options = Array.isArray(question.options) ? question.options : [];
    if (options.length < 2) return false;
    const projectId = db.prepare('SELECT project_id FROM live_nodes nodes WHERE id = ?').get(nodeId)?.project_id;
    if (projectId == null) return false;
    const titles = new Set(
        db.prepare('SELECT title FROM live_nodes nodes WHERE project_id = ?').all(projectId).map(r => flatten(r.title)),
    );
    // Two, not one: a topic legitimately named after the thing it teaches
    // ("Newton's Three Laws of Motion") can be a correct answer on its own.
    let matched = 0;
    for (const option of options) {
        const flat = flatten(option);
        if (flat.length >= 6 && titles.has(flat)) matched++;
    }
    return matched >= 2;
}

export function scaffoldingFaults(question, nodeId) {
    try {
        const options = Array.isArray(question?.options) ? question.options.join(' ‖ ') : '';
        const raw = `${question?.question || ''} ${options}`;
        const flat = flatten(raw);

        if (CITED_RECORD.test(raw) || (PLAN_TERM.test(raw) && namesThisRecord(nodeId, raw, flat))) {
            return ['the question is about this course\'s own schedule or place in the app, not about the subject — ask about the material instead'];
        }
        const standing = (Array.isArray(question?.options) ? question.options : [])
            .filter(o => STANDING_OPTION.test(String(o))).length;
        if (LEARNER_HISTORY.test(raw) || standing >= 2) {
            return ['the question is about the learner\'s own study history or this course\'s running order, not about the subject — ask about the material instead'];
        }
        if (LEARNER_GOAL.test(raw)) {
            return ['the question is about the learner\'s own goal for this course, not about the subject — ask about the material instead'];
        }
        if (optionsAreCurriculumTitles(question, nodeId)) {
            return ['the options are this course\'s own topic titles, so the question tests navigating the curriculum rather than knowing anything'];
        }
        return [];
    } catch {
        // A checker that breaks must not stop the feed; a missed scaffolding
        // question is recoverable.
        return [];
    }
}

/**
 * A question that carries a lesson's citation apparatus instead of its subject.
 *
 * A lesson written from the course's documents ends with a resolved `Sources:`
 * line and was drafted with `[[src:N]]` markers (server/lessonSources.js). The
 * question writer gets the lesson with that line cut, so this is a backstop.
 *
 * NOT part of `questionDefects`: that runs on imported courses too, where an
 * explanation may end on a textbook citation. Only the feed's question writer
 * calls it.
 */
export function citationFaults(question) {
    const fields = [question?.question, question?.explanation, question?.correct_answer,
        ...(Array.isArray(question?.options) ? question.options : [])].map(v => String(v ?? ''));
    const out = [];
    if (fields.some(f => /\[\[\s*src\s*:/i.test(f))) out.push('the question carries a citation marker ([[src:N]]) from the lesson it was written from');
    // The resolved line's own shape: the LAST line of a multi-line field. A
    // one-line stem that merely begins "Sources:" (a history course asking
    // about primary sources) is left alone.
    if (fields.some(f => /\n[ \t]*Sources:[ \t][^\n]*\s*$/.test(f))) out.push('the question quotes the lesson\'s Sources line, which names documents rather than teaching anything');
    return out;
}

/**
 * A stem visual's kind (QUIZ_VISUALS_GUIDE) on a "line" of its own between
 * literal `\n`s, or right after a fence: `…?\n\nplot\n{…}`, "```plot\n{…}".
 * A code stem that prints the word (`print("plot\n")`, `plt.plot\n`) or a
 * fence in a string (`"```\n"`) is not one.
 */
const STEM_PICTURE_AS_TEXT = /(?:(?:^|\\n)[ \t]*(?:```[ \t]*)?|```[ \t]*)(?:plot|mermaid|vega-lite|vega|smiles)[ \t]*\\n/;
/**
 * The same picture after the reader kept its lines but its fence was lost:
 * the kind alone on a real line with its JSON spec on the next one. Only the
 * JSON kinds: a line reading "plot" above prose is a stem's own word. Mermaid
 * is caught by the diagram keyword its spec opens with instead of a brace.
 */
const STEM_SPEC_UNFENCED = /(?:^|\n)[ \t]*(?:(?:plot|vega-lite|vega)[ \t]*\r?\n[ \t]*\{|mermaid[ \t]*\r?\n[ \t]*(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|journey|mindmap|timeline|gitGraph)\b)/;

/**
 * Mechanical checks on a freshly generated question: everything decidable without
 * a model, run BEFORE the expensive verifier so a malformed candidate costs
 * nothing. Returns problem strings; empty means it passes. The caller retries.
 *
 * The verifier is blind to these: it is only asked 'what is the answer', so it
 * never judges the other options or whether a wrong answer is explained.
 */
export function questionDefects(question, nodeId = null) {
    const problems = [];
    if (!question) return ['the question could not be parsed'];

    const stem = String(question.question || '').trim();
    if (stem.length < 10) problems.push('the question stem is empty or too short to answer');
    // A picture that reached the stem as text (a fence marker or a kind name run
    // into an escaped line break). Fails closed if a path ever flattens a stem's
    // lines.
    if (STEM_PICTURE_AS_TEXT.test(stem) || STEM_SPEC_UNFENCED.test(stem)) {
        problems.push('the question\'s picture arrived as text (its fence was flattened onto one line)');
    }

    // The app's own bookkeeping is not the subject. Needs the node, so it is
    // skipped by the callers that have none (a gate case, a repair tool).
    if (nodeId != null) problems.push(...scaffoldingFaults(question, nodeId));

    // An explanation is the teaching on a missed answer; 'Not quite' with
    // nothing under it must never be produced.
    if (!String(question.explanation || '').trim()) {
        problems.push('the question has no explanation, so a wrong answer teaches nothing');
    }

    if (question.type === 'multiple_choice') {
        const options = Array.isArray(question.options) ? question.options : [];
        if (options.length < 2) problems.push('a multiple-choice question needs at least two options');
        for (let i = 0; i < options.length; i++) {
            for (let j = i + 1; j < options.length; j++) {
                if (sameOptionCased(options[i], options[j])) {
                    problems.push(`options ${i + 1} and ${j + 1} are the same value written two ways ("${String(options[i]).slice(0, 40)}" / "${String(options[j]).slice(0, 40)}")`);
                }
            }
        }
        if (options.length && !options.some(o => canonicalOption(o) === canonicalOption(question.correct_answer))) {
            problems.push('the correct answer matches none of the options');
        }
    }

    if (question.type === 'true_false') {
        if (/\?\s*$/.test(stem)) problems.push('a true/false item must be a statement to judge, not a question');
        if (!/^(true|false)$/i.test(String(question.correct_answer || '').trim())) {
            problems.push('a true/false answer must be exactly "True" or "False"');
        }
    }

    // A typed answer is compared to the key by machine, with no model to read
    // past a mistake, so the two ways this format goes wrong are both fatal to
    // the question: a key nothing could match, and a key the stem hands over.
    if (question.type === 'fill_in') {
        const key = normalizeTyped(question.correct_answer);
        if (!key) {
            problems.push('the answer to a typed question has nothing in it to grade');
        } else if (key.length > 200) {
            // Past a couple of lines, an exact-match grader is measuring
            // typing. That question wants `short_answer` and a real grader.
            problems.push('the answer is too long to be typed back exactly — this wants a short answer, not a gap');
        }
        // Precision over recall, as everywhere in this file: only a key of four
        // characters or more, and a single word only when it stands as a WHOLE
        // token in the stem. "de" appearing inside a Dutch sentence is not the
        // stem giving away an article; "gewerkt" appearing there is.
        if (key && key.length >= 4) {
            const stemText = normalizeTyped(stem);
            const gives = key.includes(' ')
                ? stemText.includes(key)
                : stemText.split(' ').includes(key);
            if (gives) problems.push(`the stem already contains the answer ("${key.slice(0, 40)}")`);
        }
    }

    if (question.type === 'numeric') {
        const key = parseNumber(question.correct_answer);
        if (key === null) problems.push('the answer to a numeric question is not a number');
        const tolerance = Number(question.tolerance);
        if (question.tolerance !== undefined && (!Number.isFinite(tolerance) || tolerance < 0)) {
            problems.push('the tolerance is not a distance the answer may be off by');
        }
        // A tolerance past half the answer's own size accepts the wrong order of
        // magnitude, which is the one error this format exists to catch.
        if (key !== null && key !== 0 && Number.isFinite(tolerance) && tolerance > Math.abs(key) * 0.5) {
            problems.push(`a tolerance of ${tolerance} accepts more than half of the answer ${key} itself`);
        }
        // The unit belongs beside the input, not inside the key.
        if (/[a-zA-Z°%]/.test(String(question.correct_answer || '').replace(/[eE][-+]?\d+$/, ''))) {
            problems.push('the key carries a unit or words; a numeric key is the number alone');
        }
    }

    if (question.type === 'code') {
        if (!String(question.language || '').trim()) problems.push('a code question must name its language');
        const solution = String(question.correct_answer || '');
        if (solution.split('\n').length > 40) problems.push('the reference solution is over 40 lines — the task must be solvable in at most 15');
        // Prose in the key means the model explained instead of solving; the
        // learner would be shown an essay as "the solution".
        if (/^(?:the|this|you|here|to)\s+\w+\s+\w+/i.test(solution.trim()) && !/[;{}()=\[\]<>]/.test(solution)) {
            problems.push('the reference solution reads as prose, not code');
        }
        if (question.starter && sameCode(question.starter, solution)) problems.push('the starter code is the solution');
    }

    if (question.type === 'sequence') {
        const items = Array.isArray(question.items) ? question.items : [];
        if (items.length < 3) problems.push('an ordering question needs at least three items');
        if (items.some(i => /^\s*(?:\d{1,2}|[a-hA-H])[.)]\s/.test(String(i)))) problems.push('an item carries its own number, which gives the order away');
        let key = null;
        try { key = JSON.parse(String(question.correct_answer)); } catch { /* reported below */ }
        if (!Array.isArray(key) || key.length !== items.length || !items.every(i => key.includes(i))) {
            problems.push('the ordering key does not list exactly the items shown');
        }
    }

    // An assembly is graded by machine on the whole arrangement, so each way it
    // goes wrong leaves a learner unable to be right, or able to be right
    // without knowing anything.
    if (question.type === 'assemble') {
        const key = readPieces(question.correct_answer);
        const parts = templateParts(question.template);
        const tokens = Array.isArray(question.tokens) ? question.tokens : [];
        if (!key || key.length !== parts.length - 1) {
            problems.push('the key does not fill the template\'s gaps one for one');
        } else if (!bankHolds(tokens, key, question.reuse === true)) {
            problems.push('the pieces offered do not include every piece of the key');
        } else if (question.reuse !== true && servedInKeyOrder(tokens, key, question.distractors)) {
            problems.push('the pieces are served in the answer\'s order, so tapping them left to right builds it');
        }
        // The input draws the template under the question, gaps and all. A stem
        // that copies it shows every gap twice.
        if (/_{3,}/.test(stem)) {
            problems.push('the question repeats the template\'s gaps: the app draws the template under the question, so the question says only what to build');
        }
        // A formula split by a gap renders as two broken halves of raw TeX.
        if (parts.some(p => (p.replace(/\\\$/g, '').match(/\$/g) || []).length % 2)) {
            problems.push('a formula crosses a gap: each $...$ must close before the next ___');
        }
        if (tokens.some(t => String(t).length > ASSEMBLE_LIMITS.maxPiece)) {
            problems.push('a piece is too long to be a piece; this wants a short answer');
        }
        // Rows that are nothing but one letter or a number ("A ___", "2. ___")
        // name the parts of a figure. Without the figure no piece can be
        // placed by knowing anything, and no model writes the picture: only
        // an imported question carries one. ONE letter: two are a word or a
        // symbol a row may well start with ("ik ___", "Na ___").
        const LABEL = /^[(\[]?([A-Za-z]|\d{1,2})[.):\]]?$/;
        const rows = String(question.template || '').split('\n').map(r => r.replace(/_{3,}/g, '').trim());
        // The same labels on one line ("A ___  B ___  C ___"): a label before
        // every gap, nothing after the last, and the labels running in order
        // (A B C, 1 2 3), since a sentence of one-letter words does not ("I ___ a ___").
        const before = parts.map(p => p.trim());
        const marks = before.slice(0, -1).map(p => LABEL.exec(p)?.[1]);
        const code = (m) => (/\d/.test(m) ? Number(m) : m.toLowerCase().charCodeAt(0));
        const inLine = marks.length >= 2 && before.at(-1) === '' && marks.every(Boolean)
            && marks.every((m, i) => i === 0 || (/\d/.test(m) === /\d/.test(marks[0]) && code(m) === code(marks[i - 1]) + 1));
        const lettered = inLine || (rows.length >= 2 && rows.every(r => LABEL.test(r)));
        const pictured = Array.isArray(question.media) && question.media.some(m => m?.kind === 'image');
        if (lettered && !pictured) {
            problems.push('the template names the parts of a picture the question does not have: describe each part in the template instead');
        }
        // The stem that already shows the built answer in order hands it over,
        // as a typed question's stem can (above): the key's pieces side by
        // side, or the whole template filled in (gaps apart, "Ik ___ morgen
        // ___"). Whole tokens only, and only an answer long enough that its
        // words cannot be there by chance.
        if (key && key.length === parts.length - 1) {
            const shown = ` ${normalizeTyped(stem)} `;
            const filled = parts.map((p, i) => (i < key.length ? `${p} ${key[i]} ` : p)).join('');
            for (const built of new Set([normalizeTyped(key.join(' ')), normalizeTyped(filled)])) {
                if (built.length >= 8 && shown.includes(` ${built} `)) {
                    problems.push(`the question already shows the answer ("${built.slice(0, 40)}")`);
                    break;
                }
            }
        }
    }

    return problems;
}

/**
 * Quality problems that do NOT make a question unservable.
 *
 * A hard defect means the card would mislead, so it is never served. A weakness
 * means the card works but measures less than it should, and a skipped question
 * measures nothing. So the caller retries on a weakness and, if every attempt is
 * weak, serves the last with the weakness recorded.
 *
 * Each is a way to score without understanding, which matters because feed answers
 * drive BKT. Multiple choice is credited at a 0.25 guess floor
 * (GUESS_BY_QUESTION_TYPE); two giveaway distractors put the real floor near 0.5.
 */
export function questionWeaknesses(question) {
    const problems = [];
    if (!question || question.type !== 'multiple_choice') return problems;
    const options = Array.isArray(question.options) ? question.options : [];
    if (options.length < 3) return problems;

    if (keyEchoesStem(question.question, options, question.correct_answer)) {
        problems.push('the correct option just repeats a number the question already states, and no distractor does — it can be picked without understanding anything');
    }
    if (keyIsLengthOutlier(options, question.correct_answer)) {
        problems.push('the correct option is far longer than every distractor, so it can be spotted by shape alone');
    }
    const sym = symmetricAboutStem(question.question, options, question.correct_answer);
    if (sym) {
        problems.push(`the key (${sym.key}) and a distractor (${sym.distractor}) sit symmetrically about ${sym.reference} in the stem — the stem does not say which side, so both are defensible; state the direction (sharp/flat, above/below, faster/slower)`);
    }
    const shapeOnly = options.filter(isShapeOnlyOption);
    if (shapeOnly.length) {
        problems.push(`"${String(shapeOnly[0]).slice(0, 40)}" is not an answer about the subject, and the options are shuffled before display so there is no "above"`);
    }
    return problems;
}

/**
 * SPEC_FENCE_RE: visual spec fences, stripped before `hasComputation` looks: a
 * chart's numbers are the renderer's business, and `vetLessonVisuals` checks
 * picture against prose. Fences in a real language are kept, since in a
 * programming topic the code is the taught material. The tag in any case, as the
 * reader takes it (`SCENE-3D`, registry.ts lower-cases it).
 *
 * `hasComputation` decides whether the audit is also told to recompute numbers. It
 * needs two independent signals, so a stray date or constant does not bring the
 * arithmetic rule in.
 */
export const SPEC_FENCE_RE = /^```(?:mermaid|vega-lite|vega|plot|animation|svg-animation|svg-anim|p5|p5-js|scene3d|3d|scene-3d|widget|drill|smiles|svg)(?![\w-])[\s\S]*?^```/gim;

/** A `<Timeline>` / `<TimelineEvent …>` tag, opening or closing (see src/utils/timeline.ts). */
const TIMELINE_TAG_RE = /<\/?timeline(?:-?event)?(\s[^<>]*)?>/gi;

/**
 * Flatten `<Timeline>` markup to what a reader sees: each event's `title` stays
 * as a line of prose (the language gates must see it), the tags and `time` badge
 * go. Otherwise `time="08:30 AM"` reads to `hasComputation` as an equation.
 */
export function stripTimelineTags(markdown) {
    return String(markdown || '').replace(TIMELINE_TAG_RE, (tag, attrs) => {
        const title = attrs && /\btitle\s*=\s*"([^"]*)"/i.exec(attrs);
        return title ? `\n${title[1]}\n` : '';
    });
}

export function stripSpecFences(markdown) {
    return stripTimelineTags(String(markdown || '').replace(SPEC_FENCE_RE, ''));
}

export function hasComputation(markdown) {
    const text = stripSpecFences(markdown);
    if (!/\d/.test(text)) return false;
    const equations = (text.match(/=\s*[^=\n]{0,30}?\d/g) || []).length;
    const arithmetic = (text.match(/\d\s*(?:\\times|\\cdot|\\div|\\frac|[*/×÷^])\s*\\?\{?\s*\d/g) || []).length;
    return equations + arithmetic >= 2;
}

/**
 * Check a lesson segment's facts and its own arithmetic, and against what earlier
 * parts of the topic established.
 *
 * Runs on EVERY segment (a history or grammar lesson can state a false fact or
 * retract itself). The arithmetic rule is put to the auditor only when
 * `hasComputation` finds arithmetic: told to recompute a page with none, it
 * objects to something else. The rule exists because worked examples hold most of
 * a lesson's numbers and no other gate adds them up.
 *
 * Deliberately NARROW: false facts it is certain of, arithmetic, internal
 * contradiction, conflict with earlier parts, a retraction left in the text;
 * never style, coverage, difficulty or pedagogy.
 *
 * Fails OPEN: an audit that cannot run is no evidence. `available` says whether
 * one happened, and a caller stamps `audited` only when it did. Returns { ok,
 * available, reason, quote, computes }; `computes` says whether the arithmetic
 * rule was in play.
 *
 * `source` is what the segment's writer read (promptContext.js `sourceFor`, the
 * learner's files included), so a statement from their document is not called
 * false; `language` is the course's language line (`languagePiece`).
 */
export async function auditLesson(nodeTitle, partTitle, markdown, { priorParts = [], signal, source = '', language = '' } = {}) {
    const computes = hasComputation(markdown);
    try {
        const { system, user } = AI_PROMPTS.feed_lesson_audit(
            nodeTitle, partTitle, stripSpecFences(markdown), priorParts, { computes, source, language },
        );
        const resp = await generateResponse(user, system, [], { temperature: 0.1, signal, operation: 'verify', callId: 'verify.lesson' });
        const parsed = parseObjectOrNull(resp, 'verdict');
        if (!parsed || typeof parsed.verdict !== 'string') {
            return { ok: true, available: false, reason: 'auditor returned nothing usable', computes };
        }
        if (parsed.verdict.toLowerCase() !== 'broken') return { ok: true, available: true, reason: 'audited', computes };
        return {
            ok: false,
            available: true,
            reason: String(parsed.reason || 'a statement in the segment does not check out').slice(0, 240),
            quote: String(parsed.quote || '').slice(0, 240),
            computes,
        };
    } catch (err) {
        if (err?.name === 'AbortError' || err?.final === true) throw err;
        return { ok: true, available: false, reason: `auditor unavailable (${err.message})`, computes };
    }
}

/** Fenced visual blocks worth checking for semantic honesty, with surrounding prose. */
const CHECKABLE_VISUALS = new Set(['plot', 'vega-lite', 'animation', 'mermaid']);
const VISUAL_PROSE_CHARS = 1200;

export function extractCheckableVisuals(markdown) {
    const text = String(markdown || '');
    const out = [];
    const re = /^```([\w-]+)\n([\s\S]*?)^```/gm;
    let m;
    while ((m = re.exec(text)) !== null) {
        const kind = m[1].toLowerCase();
        if (!CHECKABLE_VISUALS.has(kind)) continue;
        const before = text.slice(Math.max(0, m.index - VISUAL_PROSE_CHARS), m.index);
        const after = text.slice(re.lastIndex, re.lastIndex + 400);
        out.push({ kind, spec: m[2], block: m[0], prose: `${before}\n[VISUAL HERE]\n${after}`.trim() });
    }
    return out;
}

/**
 * An ```animation whose SVG has no SMIL animation element: it renders perfectly
 * still and passes every syntactic sanitizer.
 */
export function isStaticAnimation(kind, spec) {
    return kind === 'animation' && !/<animate(Transform|Motion)?\b/i.test(spec);
}

/**
 * Loose equality for two answers to the same question. Loose means tolerant of PACKAGING
 * (`$525$ Hz`, 'The answer is 525 Hz', a stray period) and of how a number is written
 * (`sameQuantity`), and nothing else: this boolean is the whole verdict of the answer-key
 * verifier. It never marks a learner's answer.
 *
 * Tokenized on Unicode letters and numbers with sign and decimals intact, so '5 Hz' does
 * not match '525 Hz', 'x = 3' not 'x = -3', and non-Latin scripts work. The two must say
 * the same thing up to articles and copulas (answerTokens.js `sameUpToFiller`), operators
 * included. Failing that, packaging the verifier writes around a copied option ('The answer
 * is', 'Option 3:', the option's number) is cut off one side, then the other. Never both at
 * once: '1. Weltkrieg' would agree with '2. Weltkrieg'. A one-letter symbol in brackets
 * closing the answer ('The ohm (Ω)') is cut the same way; a Roman numeral is not ('copper
 * (I)').
 */
const PACKAGING = /^\s*(?:(?:the\s+)?(?:correct\s+|right\s+)?answer\s*(?:is\b|:)|option\s*\d{1,2}\s*[:.)]|\(?\d{1,2}[.)]\s+(?=\S))\s*/i;
const SYMBOL_GLOSS = /(?<=[\p{L}\p{M}])\s+\(\s*([^()\s]{1,4})\s*\)\s*$/u;

/** `s` without a closing symbol gloss, or null when it has none. */
function withoutGloss(s) {
    const m = SYMBOL_GLOSS.exec(s);
    if (!m) return null;
    const letters = m[1].match(/\p{L}/gu) || [];
    return letters.length === 1 && !/^[ivxlcdm]$/i.test(letters[0]) ? s.slice(0, m.index) : null;
}

/** Each reading of `s` with its packaging, its symbol gloss or both cut off. */
function unwrapped(s) {
    const t = String(s ?? '');
    const u = t.replace(PACKAGING, '');
    const unpacked = u === t ? null : u;
    return [unpacked, withoutGloss(t), unpacked === null ? null : withoutGloss(unpacked)].filter(x => x !== null);
}

export function sameAnswer(a, b, { stem = '', options = null, language = '' } = {}) {
    // Two numbers with their units are compared by value (numberAnswers.js):
    // "m = 0.75" is 0.75, "13 m" is not "13 cm". `stem` and `options` say
    // where the way it is written is the answer, `language` how "1,250" reads.
    const number = sameQuantity(a, b, { stem, options, language });
    if (number !== null) return number;
    if (sameUpToFiller(a, b)) return true;
    return unwrapped(a).some(x => sameUpToFiller(x, b)) || unwrapped(b).some(x => sameUpToFiller(a, x));
}

/**
 * The verify prompt lists an ordering's items as "1. Serve", "2. Boil", and a
 * verifier may copy that number along with the text. The number is dropped
 * only when it is the one the item was listed under and the text left is that
 * item; an answer that already reads as a shown item is kept whole.
 */
function withoutListNumber(answer, items) {
    const shown = Array.isArray(items) ? items : [];
    if (shown.some(item => sameOption(answer, item))) return answer;
    const m = /^(\d+)[.)]\s+(.+)$/s.exec(answer);
    const listed = m ? shown[Number(m[1]) - 1] : undefined;
    return listed !== undefined && sameOption(m[2], listed) ? m[2] : answer;
}

/**
 * Independent second opinion on a question's answer key. The verifier never sees
 * the key: it solves the question cold, so agreement is real evidence. Returns {
 * ok, available, reason }; ok=false means DO NOT SERVE.
 *
 * `available` is separate from `ok` on purpose. An unreachable model, or one
 * answering with nothing parseable, is no evidence either way, so this returns
 * ok=true with available=false. A caller that keeps such a question stamps it
 * unverified (server/questionTrust.js): practice, never proof, until a later call
 * is available. A caller reporting a verdict over a batch must not call it clean
 * when the flag is down.
 *
 * Only closed questions (multiple choice, true/false) are vetoed on an ANSWER
 * mismatch; an open question has many right phrasings, so it is AUDITED instead
 * (the prompt switches mode) and a fault comes back as verdict 'broken'.
 *
 * `source` is the text the writer had (`questionSource(nodeId)` in ai.js, plus
 * the lesson part on the feed). Every caller passes it
 * (tools/verifier-source-gates.mjs); without it a question about that text is
 * deleted as unsound. The key is still never shown.
 *
 * `taught` is the lessons a mastery check bank was written from (studyMaterial.js
 * `bankLessons`): a question they do not teach is 'broken', its reason starting
 * 'Not taught:'.
 *
 * `locale` is the course language's code: it settles whether "1,250" is a
 * thousand or one and a quarter (numberAnswers.js).
 */
export async function verifyQuestion(nodeTitle, question, { signal, source = '', taught = '', locale = '' } = {}) {
    try {
        const { system, user } = AI_PROMPTS.feed_question_verify(nodeTitle, question, { source, taught });
        const resp = await generateResponse(user, system, [], { temperature: 0.1, signal, operation: 'verify', callId: 'verify.question' });
        const parsed = parseObjectOrNull(resp, 'verdict');
        if (!parsed || typeof parsed.verdict !== 'string') {
            // A verifier that produced nothing usable is not evidence of a bad
            // question, nor of a good one: the caller serves it as practice,
            // stamped unverified (the mechanical gates already passed).
            return { ok: true, available: false, reason: 'verifier returned nothing usable' };
        }
        const verdict = parsed.verdict.trim().toLowerCase();
        // The prompt allows two words. Anything else (`unsure`, an echoed
        // `ok | broken`) is no verdict at all, never a pass: an open question
        // would otherwise count as audited on it.
        if (verdict !== 'ok' && verdict !== 'broken') {
            return { ok: true, available: false, reason: `verifier gave no verdict ("${parsed.verdict.slice(0, 40)}")` };
        }
        const reason = String(parsed.reason || '').slice(0, 200);
        if (verdict === 'broken') {
            return { ok: false, available: true, reason: reason || 'verifier called the question broken' };
        }
        // How many options the verifier could rule out WITHOUT knowing the
        // subject. Reported, never vetoed: it is a weakness, and a skipped
        // question measures nothing. One extra JSON field rather than another
        // call, asked after the cold solve so the primary job stays
        // uncontaminated.
        const eliminable = Number.isFinite(parsed.eliminable) ? Math.max(0, Math.trunc(parsed.eliminable)) : null;
        // Whether a typed task tests FORM, as the verifier reads it without
        // seeing the writer's `tests_form` (answerFormats.js `settleFormFlag`
        // keeps the flag only on a true here). null: not asked, or not said.
        const form = parsed.form === true || parsed.form === 'true' ? true
            : parsed.form === false || parsed.form === 'false' ? false : null;

        // An open answer and a reference solution are AUDITED, never solved
        // cold: many right phrasings, many right programs.
        if (question.type === 'short_answer') return { ok: true, available: true, reason: 'open question, key not vetoed', eliminable, form };
        if (question.type === 'code') return { ok: true, available: true, reason: 'reference solution audited, not vetoed', eliminable };
        // An ordering IS solvable cold, and it is exactly the closed format
        // where a disputed key must veto: the verifier orders the same items
        // and the two orders must agree item for item.
        if (question.type === 'sequence') {
            const theirs = Array.isArray(parsed.answer) ? parsed.answer.map(s => withoutListNumber(String(s).trim(), question.items)) : null;
            let key = [];
            try { key = JSON.parse(String(question.correct_answer)); } catch { /* defects already caught it */ }
            const agreesInOrder = !!theirs && theirs.length === key.length
                && theirs.every((item, i) => sameOption(item, key[i]));
            if (!agreesInOrder) {
                return { ok: false, available: true, reason: `order disputed (verifier put "${String(theirs?.[0] ?? parsed.answer).slice(0, 60)}" first)`, eliminable };
            }
            return { ok: true, available: true, reason: 'verified', eliminable };
        }
        // An assembly is solved cold the same way: the verifier fills the
        // gaps from the bank, and its fill must be the key or one of the
        // arrangements the author declared equally right.
        if (question.type === 'assemble') {
            const theirs = Array.isArray(parsed.answer) ? parsed.answer.map(s => String(s ?? '')) : null;
            if (!theirs || !assemblyAgrees(theirs, question)) {
                return { ok: false, available: true, reason: `arrangement disputed (verifier filled "${(theirs ?? [String(parsed.answer)]).join(' | ').slice(0, 80)}")`, eliminable };
            }
            return { ok: true, available: true, reason: 'verified', eliminable };
        }
        // True/false is compared strictly: the verifier answers exactly 'True' or
        // 'False', and containment would let 'it is not true' agree.
        // Another option given word for word is another answer, whatever it
        // equals once capitals are folded ("mW" is not "MW").
        const agrees = question.type === 'true_false'
            ? String(parsed.answer ?? '').trim().toLowerCase() === String(question.correct_answer).trim().toLowerCase()
            : question.type === 'multiple_choice' && question.options?.includes(parsed.answer) ? picksKey(question.options, question.correct_answer, parsed.answer)
            : (question.type === 'numeric' ? numberKeyAgrees(parsed.answer, question, { language: locale }) : null)
                ?? sameAnswer(parsed.answer, question.correct_answer, { stem: question.question, options: question.options, language: locale });
        if (!agrees) {
            return { ok: false, available: true, reason: `answer key disputed (verifier chose "${String(parsed.answer).slice(0, 80)}")`, eliminable };
        }
        return { ok: true, available: true, reason: 'verified', eliminable, ...(question.type === 'fill_in' ? { form } : {}) };
    } catch (err) {
        // A final refusal (aiJobs.js fallsOver) is not a verifier that had no
        // verdict: it ends the caller's run instead of storing the item
        // unverified or asking the refused model again.
        if (err?.name === 'AbortError' || err?.final === true) throw err;
        return { ok: true, available: false, away: true, reason: `verifier unavailable (${err.message})`, eliminable: null };
    }
}

/**
 * Do two questions test the same point: one fact, rule or skill that settles
 * both? Asked of the model, with both keys, for a missed question written again
 * (feedGen.js `writeReask`). Words cannot settle it: the likest pairs in a bank
 * are its parallel ones ("a perfect fourth" / "a perfect fifth"), which are two
 * points. Returns { ok, available, reason }; no readable verdict is
 * `available: false`, never a yes, and `away` when the call itself failed.
 */
export async function samePoint(missed, candidate, { signal } = {}) {
    try {
        const { system, user } = AI_PROMPTS.feed_same_point(missed, candidate);
        const resp = await generateResponse(user, system, [], { temperature: 0.1, signal, operation: 'verify', callId: 'verify.same_point' });
        const parsed = parseObjectOrNull(resp, 'same');
        const same = parsed?.same === true || parsed?.same === 'true' ? true : parsed?.same === false || parsed?.same === 'false' ? false : null;
        if (same == null) return { ok: false, available: false, reason: 'no verdict on whether it tests the same point' };
        const point = (v) => String(v ?? '').replace(/\s+/g, ' ').slice(0, 160);
        return same ? { ok: true, available: true, reason: 'same point' } : {
            ok: false, available: true,
            reason: `it tests another point ("${point(parsed.second_point)}") than the question that was missed ("${point(parsed.first_point)}")`,
        };
    } catch (err) {
        if (err?.name === 'AbortError' || err?.final === true) throw err;
        return { ok: false, available: false, away: true, reason: `same-point check unavailable (${err.message})` };
    }
}

// Two giveaway distractors put a four-option item's real guess floor near 0.5
// while BKT still credits it at 0.25. One is ordinary question writing.
export const MAX_ELIMINABLE_OPTIONS = 1;

/**
 * Check a lesson's visuals against the prose around them. Returns { markdown, removed,
 * disputes, unchecked }, each a list of {kind, reason}.
 *
 * The check finds a DISAGREEMENT; which half is wrong is separate. When the SPEC is at
 * fault the visual is removed: asking the same model to fix its own misconception
 * tends to give a second confident wrong picture, and a lesson without a visual still
 * teaches. When the PROSE is at fault, the checker answers `text-wrong`, it comes back
 * as `disputes`, the visual stays and the caller rewrites the prose. An unrecognised
 * verdict counts as ok.
 *
 * A SCENE BRIEF (an ```animation in plain words, `isVisualBrief`) is passed over: it
 * has no markup to test, and the specialist pass draws it when the card is shown.
 */
export async function vetLessonVisuals(markdown, partTitle, { signal } = {}) {
    let text = String(markdown || '');
    const removed = [];
    const disputes = [];
    // Kept because the checker could not be asked or did not answer — kept,
    // not checked, and reported so the row does not claim otherwise.
    const unchecked = [];
    for (const v of extractCheckableVisuals(text)) {
        if (isVisualBrief(v.kind, v.spec)) continue;
        let reason = null;
        if (isStaticAnimation(v.kind, v.spec)) {
            reason = 'nothing in the scene actually moves';
        } else {
            try {
                const { system, user } = AI_PROMPTS.feed_visual_check(partTitle, v.prose, v.kind, v.spec);
                const resp = await generateResponse(user, system, [], { temperature: 0.1, signal, operation: 'verify', callId: 'verify.visual' });
                const parsed = parseObjectOrNull(resp, 'verdict');
                const verdict = String(parsed?.verdict || '').toLowerCase();
                if (!verdict) unchecked.push({ kind: v.kind, reason: 'checker returned nothing usable' });
                if (verdict === 'text-wrong' || verdict === 'text_wrong') {
                    disputes.push({
                        kind: v.kind,
                        reason: String(parsed.reason || 'the prose contradicts a correct visual').slice(0, 200),
                    });
                    continue;
                }
                if (verdict === 'wrong') {
                    reason = String(parsed.reason || 'the visual contradicts the text').slice(0, 200);
                }
            } catch (err) {
                if (err?.name === 'AbortError' || err?.final === true) throw err;
                // Unavailable checker = keep the visual. Same posture as the
                // rest of the AI layer: an enhancement, never a dependency.
                unchecked.push({ kind: v.kind, reason: `checker unavailable (${String(err?.message || err).slice(0, 120)})` });
            }
        }
        if (reason) {
            text = text.replace(v.block, '').replace(/\n{3,}/g, '\n\n');
            removed.push({ kind: v.kind, reason });
        }
    }
    return { markdown: text.trim(), removed, disputes, unchecked };
}

/**
 * The cold check behind every model-written prompt → answer set (a drill's items, a batch of
 * flashcards). `set` is `{ title, promptLabel?, answerLabel?, items: [{ prompt, answer,
 * distractors? }] }`.
 *
 * Each item is answered COLD (`feed_drill_check`): the verifier sees the prompts and the set's pool
 * of values, never the pairing. An item whose key it does not reproduce fails, and so does one it
 * calls AMBIGUOUS (a choice round with two right answers marks one wrong). It catches confusion,
 * not a misconception the verifier shares with the author.
 *
 * Two passes, and an item must survive both. The first sees the pool. The second (FREE) sees none,
 * because a pool with no Q makes 'the letter after P' answer R. A free answer is compared only with
 * a SHORT key (`isShortKey`); on a long key only the pool pass decides. One card checked `alone`
 * gets one free pass at any key length, plus the second look on a disagreement.
 *
 * The item's own prompt repeated back, or the key's partner in the same drill, is no verdict rather
 * than a dispute. A DIFFERENT answer is not yet a dispute (transliteration, notation, a diphthong's
 * sound): it goes to one more call that sees both side by side, unlabelled (`feed_drill_arbiter`),
 * and the item goes only if that look rejects its key.
 *
 * `exact`: only the same answer agrees, so a containing answer ('not expensive' for 'expensive')
 * also gets the second look.
 *
 * `fit`: `promptLabel` is model-written and printed above every prompt, so both passes may answer
 * MISFIT. An item both call so is returned in `misfit`; which half is wrong is the caller's call
 * (`vetLessonDrills`).
 *
 * `source` and `language`: the writer's text and the course's language line (promptContext.js
 * `sourceFor`, `languagePiece`), read by every pass.
 *
 * Returns `{ gone: Map<index, reason>, misfit: Set<index>, unchecked: string | null, judged:
 * Set<index>, judgedEveryPass: Set<index>, failedPasses: number }`. `unchecked` says why some items
 * got no verdict; such an item is never in `gone`.
 */
export const ITEM_CHECK_PASSES = 2;

/**
 * Which drill check a lesson row cleared, stamped as `meta.drillsChecked`.
 * 2 added the MISFIT question check; a row stamped `true` (the key check
 * alone) whose drill has a question is read again (`pendingLessonCheck`).
 */
export const DRILL_CHECK_GENERATION = 2;

/** A key a free answer can be compared with: at most 4 words and 32 characters. */
export function isShortKey(key) {
    const s = String(key || '').trim();
    return s.length > 0 && s.length <= 32 && s.split(/\s+/).length <= 4;
}

export async function checkItemKeys(nodeTitle, set, { signal, exact = false, fit = false, alone = false, source = '', language = '', locale = '' } = {}) {
    const items = set.items;
    const askFit = fit && Boolean(set.promptLabel);
    const gone = new Map(drillDefects(items).map(d => [d.i, d.reason]));
    const judged = new Set();
    const judgedIn = []; // per pass: the items that pass gave a verdict on
    const echoed = new Set();
    const contested = new Map(); // index → { theirs, free }: a cold answer that is not the key
    const misfitVotes = new Map(); // index → passes that called the prompt a MISFIT for the set's question
    const failures = [];
    // The value each prompt is paired with elsewhere in the set, both ways:
    // answering a key's partner is a direction mix-up, not a different answer.
    const partners = (v) => items.flatMap(o => (sameOption(o.prompt, v) ? [o.answer] : sameOption(o.answer, v) ? [o.prompt] : []));
    // `alone`: one card checked on its own (a reported card written again). A
    // pool of its one answer hands the checker the key, so it gets ONE cold
    // pass, and a cold answer to a long key is not skipped but goes to the
    // second look (feed_drill_arbiter).
    // A word list's batch of one is not `alone`: it keeps both passes.
    const single = alone && items.length === 1;
    const passes = single ? 1 : ITEM_CHECK_PASSES;
    for (let pass = 0; pass < passes; pass++) {
        const free = single || pass > 0;
        let verdicts = null;
        try {
            const { system, user } = AI_PROMPTS.feed_drill_check(nodeTitle, set, free ? null : answerPool(items), { fit: askFit, source, language });
            const resp = await generateResponse(user, system, [], { temperature: 0.1, signal, operation: 'verify', callId: 'verify.items' });
            const answers = parseObjectOrNull(resp, 'answers')?.answers;
            if (Array.isArray(answers)) {
                verdicts = new Map();
                answers.forEach((a, k) => {
                    const n = Number.isInteger(a?.n) ? a.n : k + 1;
                    const answer = typeof a?.answer === 'string' ? a.answer.trim() : (a?.answer == null ? '' : String(a.answer));
                    if (n >= 1 && n <= items.length && answer) verdicts.set(n - 1, answer);
                });
            }
        } catch (err) {
            if (err?.name === 'AbortError' || err?.final === true) throw err;
            failures.push(`checker unavailable (${String(err?.message || err).slice(0, 120)})`);
            continue;
        }
        if (!verdicts || verdicts.size === 0) { failures.push('checker returned nothing usable'); continue; }
        const passJudged = new Set();
        judgedIn.push(passJudged);
        items.forEach((it, i) => {
            if (!verdicts.has(i)) return;
            const theirs = verdicts.get(i);
            if (askFit && /^["'«\s]*misfit["'».!\s]*$/i.test(theirs)) { misfitVotes.set(i, (misfitVotes.get(i) || 0) + 1); return; }
            const agrees = sameOption(theirs, it.answer) || (!exact && sameAnswer(theirs, it.answer, { stem: it.prompt, language: locale }));
            const echo = !agrees && (sameOption(theirs, it.prompt) || partners(it.answer).some(p => sameOption(p, theirs)));
            if (echo) { echoed.add(i); return; }
            // A free answer says nothing about a long key, nor about whether
            // the drill's own values are ambiguous: only the pool pass shows them.
            if (free && !single && (!isShortKey(it.answer) || /^ambiguous$/i.test(theirs))) return;
            judged.add(i);
            passJudged.add(i);
            if (gone.has(i) || agrees || contested.has(i)) return;
            if (/^ambiguous$/i.test(theirs)) gone.set(i, single ? 'the prompt has no single right answer' : 'more than one value in the set answers it');
            else contested.set(i, { theirs, free });
        });
    }
    // Every cold answer that differs from its key gets a second look, side by
    // side and unlabelled (`feed_drill_arbiter`); only a key judged wrong goes.
    // A look that cannot be had leaves the item reported, not removed.
    let arbiterFailed = null;
    if (contested.size) {
        const rows = [...contested].map(([i, c], k) => {
            const keyFirst = k % 2 === 0;
            return { i, c, keyLabel: keyFirst ? 'A' : 'B', n: k + 1, prompt: items[i].prompt,
                a: keyFirst ? items[i].answer : c.theirs, b: keyFirst ? c.theirs : items[i].answer };
        });
        let verdicts = null;
        try {
            const { system, user } = AI_PROMPTS.feed_drill_arbiter(nodeTitle, set, rows, { source, language });
            const resp = await generateResponse(user, system, [], { temperature: 0.1, signal, operation: 'verify', callId: 'verify.items_arbiter' });
            const list = parseObjectOrNull(resp, 'verdicts')?.verdicts;
            if (Array.isArray(list)) verdicts = new Map(list.map((v, k) => [Number.isInteger(v?.n) ? v.n : k + 1, String(v?.correct || '').trim().toLowerCase()]));
        } catch (err) {
            if (err?.name === 'AbortError' || err?.final === true) throw err;
            arbiterFailed = `second look unavailable (${String(err?.message || err).slice(0, 120)})`;
        }
        for (const r of rows) {
            const v = verdicts?.get(r.n);
            if (!['a', 'b', 'both', 'neither'].includes(v)) { arbiterFailed ??= 'second look returned nothing usable'; judged.delete(r.i); continue; }
            if (v === 'both' || v === r.keyLabel.toLowerCase()) continue;
            gone.set(r.i, `the verifier answered "${r.c.theirs.slice(0, 60)}"${r.c.free ? ' with no pool shown' : ''}, and a second look sided with it`);
        }
    }
    // A failed pass means the set was not checked twice: it is reported and
    // checked again later. An item the checker only echoed is not, since asking
    // again gets the same echo. A MISFIT counts only when EVERY pass says so;
    // one beside a real answer is a slip.
    const misfit = new Set([...misfitVotes].filter(([i, v]) => v === passes && !gone.has(i)).map(([i]) => i));
    const unjudged = items.filter((_, i) => !judged.has(i) && !gone.has(i) && !echoed.has(i) && !misfit.has(i)).length;
    const unchecked = failures.length ? failures[0]
        : arbiterFailed ? arbiterFailed
            : unjudged ? `${unjudged} of ${items.length} items got no verdict` : null;
    // `judged`: the items a pass gave a verdict on. A caller that must fail
    // closed per item (a word list) keeps only items in `judgedEveryPass` and
    // not gone: one pass's verdict alone is not the two-pass check, even when
    // both passes ran and each answered a different part of the set.
    const judgedEveryPass = new Set(judgedIn.length < passes ? []
        : [...judged].filter(i => judgedIn.every(s => s.has(i))));
    return { gone, misfit, unchecked, judged, judgedEveryPass, failedPasses: failures.length };
}

/**
 * Check the answer key of every ```drill in a lesson and take out what fails.
 * Returns { markdown, removed, unchecked, changed }. `removed` lists `{ drill,
 * prompt, key, reason }` per item, `{ drill, label, reason }` for a question taken
 * off, `{ drill, reason }` for a whole drill; `unchecked` the drills without a
 * full verdict.
 *
 * A drill whose question NO item asks loses the question and is re-checked without
 * it; a few items that do not ask it go like wrong keys.
 *
 * Items are removed rather than the lesson rewritten, as `vetLessonVisuals` does.
 * It fails toward serving less: too few items left, or too many disputed, removes
 * the whole drill (drillCheck.js). A verifier that cannot be asked keeps the
 * drill, unchecked and reported.
 */
export async function vetLessonDrills(markdown, nodeTitle, { signal, source = '', language = '', locale = '' } = {}) {
    let text = String(markdown || '');
    const removed = [];
    const unchecked = [];
    for (const drill of findDrills(text)) {
        const parsed = parseDrillBody(drill.body);
        // The player cannot read it either and serves nothing: no key to check.
        if (!parsed || parsed.items.length < 2) continue;
        let { gone, misfit, unchecked: why } = await checkItemKeys(nodeTitle, parsed, { signal, fit: true, source, language, locale });
        let target = parsed;
        let fence = drill;
        if (misfit.size > parsed.items.length / 2 && parsed.items.every((_, i) => misfit.has(i) || gone.has(i))) {
            // No item asks the drill's question: the QUESTION is the wrong
            // half. It comes off, and the items' keys are checked again
            // without it, since every answer so far was a MISFIT, not a key.
            const obj = { ...parsed.obj };
            delete obj.prompt_label;
            delete obj.promptLabel;
            target = { ...parsed, obj, promptLabel: '' };
            fence = { ...drill, block: `\`\`\`${drill.lang}\n${JSON.stringify(obj)}\n\`\`\`` };
            removed.push({ drill: parsed.title, label: parsed.promptLabel.slice(0, 120), reason: 'no item asks the drill\'s question, so the question was taken off and the items checked again without it' });
            ({ gone, unchecked: why } = await checkItemKeys(nodeTitle, target, { signal, source, language, locale }));
        } else {
            // A few items do not ask a question the rest answer: those ITEMS
            // are the wrong half, and go like a wrong key.
            for (const i of misfit) gone.set(i, `the prompt does not ask the drill's question "${parsed.promptLabel.slice(0, 80)}"`);
        }
        if (why) unchecked.push({ drill: parsed.title, reason: why });
        if (!gone.size) {
            if (fence !== drill) text = replaceDrill(text, drill.block, fence.block);
            continue;
        }
        for (const [i, reason] of gone) {
            removed.push({ drill: parsed.title, prompt: parsed.items[i].prompt.slice(0, 120), key: parsed.items[i].answer.slice(0, 120), reason });
        }
        const replacement = rewriteDrill(fence, target, [...gone.keys()]);
        if (replacement == null) removed.push({ drill: parsed.title, reason: `${gone.size} of ${parsed.items.length} items failed — the whole drill was removed` });
        text = replaceDrill(text, drill.block, replacement);
    }
    return { markdown: text, removed, unchecked, changed: removed.length > 0 };
}
