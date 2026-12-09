import db from './database.js';
import { generateResponse, AI_PROMPTS } from './ai.js';
import { parseObjectResponse } from './agentic.js';
import {
    sameCode, parseNumber, normalizeTyped,
    readPieces, templateParts, bankHolds, servedInKeyOrder, assemblyAgrees, ASSEMBLE_LIMITS,
} from './answerFormats.js';
import {
    canonicalOption, sameOption, sameOptionCased, keyEchoesStem, keyIsLengthOutlier, isShapeOnlyOption, symmetricAboutStem } from './questionOptions.js';
import {
    SCRIPTS, getNodeLanguage, closerPatterns, nativeScripts, driftedToEnglish,
} from './language.js';
import { linearCombinationFaults } from './arithmetic.js';
import { sameUpToFiller } from './answerTokens.js';
import { isVisualBrief } from './visualAuthor.js';
import { findDrills, parseDrillBody, drillDefects, answerPool, rewriteDrill, replaceDrill } from './drillCheck.js';

/**
 * Quality gates for AI-authored feed content.
 *
 * The split here is deliberate and it is the whole design: MECHANICAL checks
 * (cheap, deterministic, always run) do everything that can be decided by
 * looking at the text, and MODEL checks (one extra call, background only) do the
 * two things that provably cannot — whether an answer key is actually right, and
 * whether a visual depicts what the prose beside it claims.
 *
 * What each gate does when it says NO, and what it does when it cannot say
 * anything, are two different rules, and both are stated here because the
 * second is where a quality claim quietly stops being true.
 *
 * Fails CLOSED — a verdict against the content removes or rewrites it:
 *   - a mechanical defect (lessonDefects, questionDefects): the lesson is
 *     rewritten with the reason, the question re-authored, and a question that
 *     keeps failing is skipped (the lesson still teaches);
 *   - a disputed answer key (verifyQuestion, ok=false): the question is never
 *     served, never saved in a bank, never asked in a placement probe;
 *   - a visual the checker calls wrong: stripped (the lesson still reads); a
 *     visual that shows the prose is wrong: the prose is rewritten;
 *   - a lesson whose facts or arithmetic the auditor calls broken: rewritten,
 *     and after the last attempt served with the fault recorded and shown on
 *     the card;
 *   - a drill item whose key the cold verifier does not reproduce: taken out
 *     of the drill, and the whole drill removed when too few items survive or
 *     too many were wrong (vetLessonDrills, drillCheck.js).
 *
 * DEGRADES — a checker that gives no verdict (unreachable, or nothing
 * parseable) is not evidence against the content, and blocking on it would
 * stop the feed whenever the model is down, so the content is kept. It is
 * never recorded as checked:
 *   - a question the verifier could not answer about (available=false, after
 *     one more ask) is served and saved, but STAMPED unverified on the stored
 *     question (server/questionTrust.js) and is practice, never proof: its
 *     answer writes no mastery evidence, a mastery-check or practice draw does
 *     not hand it out, a placement probe does not ask it, and the feed's
 *     background chain asks the verifier again later (feedGen.js) — confirmed,
 *     it counts from then on; disputed, it is deleted. The card says it was not
 *     checked;
 *   - a visual the checker could not judge is kept, listed in
 *     `visualsUnchecked`; a drill it could not judge is kept, listed in
 *     `drillsUnchecked`; a lesson the auditor could not read is kept, marked
 *     `unaudited` — none of these rows gets the `audited` stamp.
 *
 * Nothing here ever throws out of the generator — a checker that breaks must
 * not stop the feed.
 */

/**
 * Strip the trailing paragraph that certifies the learner rather than teaching
 * them ("You can now…"). The prompt bans these, but a pattern this deeply worn
 * into instruction-tuned models survives being told not to — so it is also cut
 * mechanically, and only ever as a WHOLE trailing paragraph (never mid-lesson,
 * where the same words can be a legitimate sentence).
 *
 * `lang` is the project's declared language (server/language.js), or null for
 * "unset", which means English patterns — the historical behaviour. A declared
 * language with no patterns in the table strips NOTHING rather than guessing:
 * the closer is a style defect, and deleting a real closing argument because
 * nobody has written a Czech regex yet is the worse of the two failures. Same
 * posture as the rest of this file — fail toward serving less, but never toward
 * destroying teaching.
 *
 * Two shapes are recognised. The ANCHORED `closer` catches the paragraph that
 * opens with the certification ("You can now…"). The unanchored `certify` catches
 * the same claim buried in a subordinate clause ("Mastering this visual scan
 * ensures you can bridge a diagram to a numerical answer") — a real shipped
 * closer that the anchor could never see, because it begins with a gerund. Since
 * an unanchored test is far easier to trip by accident, it applies only to a
 * final paragraph of at most CERTIFY_MAX_SENTENCES sentences: a closing argument
 * that runs three sentences is teaching, a certification is always a flourish.
 */
const CERTIFY_MAX_SENTENCES = 2;

function sentenceCount(text) {
    // Protect decimals and common abbreviations from being read as sentence ends
    // — "0.65 m" must not count as two sentences.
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
        // A closer is ABOUT the learner. Requiring a second-person reference
        // keeps a legitimate final paragraph that merely opens with the same
        // words ("With this equation, the period follows directly").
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
 * Text used to decide which scripts are legitimate in this lesson.
 *
 * Scoped to the whole PROJECT, not the node. A course on Japanese is entitled to
 * kana everywhere in it, but the individual topic that needs them most ("Test
 * yourself with the kana quiz") can easily be titled and described entirely in
 * English — so a node-scoped reference rejects the very lessons that are
 * supposed to contain the script. Project scope is the honest unit: a Dutch
 * physics course contains no Han characters anywhere, so a Chinese word dropped
 * into one of its lessons is still caught.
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
 * Mechanical checks on a freshly written lesson. Returns an array of problem
 * strings — empty means it passes. Caller retries on a non-empty result.
 */
/**
 * A segment that talks as if the learner had JUST studied the topic before
 * this one. The feed's lesson writer is told where its topic sits in the course
 * (courseContext.js), including that the previous topic was finished "7 weeks
 * ago" — and a model handed a neighbour's text will still open with "As you
 * learned in the previous lesson…", which is false for anyone who reaches
 * topics weeks apart. The prompt forbids it; this is the half that catches it.
 *
 * Deliberately narrow, and English only (the prompt that invites the phrasing
 * is English; a lesson in Dutch is not scanned). Recalling the previous PART of
 * the same topic is fine — the parts are read in one sitting — so "as you saw
 * in Part 1" never fires; what fires names a previous TOPIC, LESSON or SESSION,
 * or a "last time" addressed to the reader.
 */
const STALE_RECALL = [
    /\b(?:in|from|during|since) (?:the|our|your) (?:previous|last|preceding) (?:topic|lesson|session|chapter|module)\b/i,
    /\blast time,? (?:we|you)\b/i,
    /\bas (?:you|we) (?:just|recently) (?:learned|learnt|studied|covered) in (?:the|our) (?:previous|last) (?:topic|lesson)\b/i,
    /\byou(?: have|'ve|’ve)? (?:just|recently) (?:finished|completed) (?:the|a) (?:previous|last|topic|lesson)\b/i,
];

/**
 * A line drawn out of characters — a `+------+` box edge or a `|______|` rule.
 *
 * NOT a markdown table's delimiter row. `| --- | --- |` has exactly the shape
 * the rule looks for, and a table is a real markdown construct that renders as
 * a table, not a drawing that collapses on a phone. Sending a draft back for
 * one costs model calls and teaches nothing.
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

    // An unclosed fence means a visual (or code block) will swallow the rest of
    // the lesson. clampLesson drops a fence it had to cut; this catches a model
    // that simply never closed one.
    const fences = text.match(/^```/gm) || [];
    if (fences.length % 2 !== 0) problems.push('a fenced block was opened and never closed');

    // Script leakage. A script is legitimate if the project DECLARES a language
    // that writes in it, or (unchanged) if the project's own material already
    // uses it — a Japanese course inside an otherwise-Dutch project keeps its
    // kana either way.
    const lang = getNodeLanguage(nodeId);
    const native = nativeScripts(lang);
    const reference = nodeScriptReference(nodeId);
    for (const { name, re } of SCRIPTS) {
        if (native.has(name)) continue;
        if (re.test(text) && !re.test(reference)) {
            problems.push(`${name} characters leaked into a lesson whose subject does not use them`);
        }
    }

    // Language drift — the failure the script check is structurally blind to.
    // A model asked for Polish and reverting to English produces text in the
    // SAME script, so nothing above sees it, and most of the languages people
    // actually study in are Latin-script. Only checkable once the project has
    // declared what it is supposed to be, which is the whole reason the
    // declaration exists.
    if (driftedToEnglish(text, lang)) {
        problems.push(`the segment is written in English, but this project is studied in ${lang.name}`);
    }

    // ASCII art: the guide bans it because it collapses on a phone, and it is
    // otherwise invisible to every other check.
    if (asciiArtLine(text)) problems.push('the segment draws a picture out of characters');

    // Arithmetic the segment states and gets wrong, where it can be settled with
    // no model at all: a sum of multiples of one symbol that does not add up.
    // Mechanical-before-model is the standing preference here, and it is the one
    // arithmetic check that still works when no model is reachable.
    for (const fault of linearCombinationFaults(stripSpecFences(text))) {
        problems.push(`the equation "${fault.statement}" does not add up — ${fault.expected}`);
    }

    return problems;
}

/**
 * Is this question about the APP's own bookkeeping rather than the subject?
 *
 * `buildNodeContext` hands the author the topic's material and the app's record
 * of it — the project's name, the tree path down to the node, the node's status
 * — in one undifferentiated block, and a model asked to write a question about
 * "the context" will sometimes write one about the record, such as
 *
 *   "According to the schedule status, how many days behind is the project?"
 *   "Under which path is the 'Download Past Papers' task located?"
 *      options: 01 — Study Phase | 00 — Setup, Logistics & Official Requirements | …
 *
 * Served, graded and written into BKT, such a question is evidence about the
 * app's filing, not the subject. The `Path:` and `Project:` lines of the context
 * block stay quizzable, so the rule lives here, where any leak gets caught.
 *
 * PRECISION IS THE WHOLE DESIGN, because plenty of real subjects talk this way.
 * Project management genuinely asks whether something is behind schedule; a
 * Linux course genuinely asks under which path a binary sits. So a plan word on
 * its own is never enough — the question must also point at THIS record, by the
 * project's own name, by one of this node's ancestor titles, or deictically
 * ("this course", "the path"). The one exception is citing the record as the
 * source of truth ("according to the schedule status"), which is the same fault
 * as the banned "according to the material" and is never about a subject.
 *
 * It must not fire on questions about an exam's timing, a licensing authority's
 * steps, a calculator rule or an investor's milestone tranches — the shapes a
 * looser rule reaches for first.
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

// The lesson writer is told where its topic sits in the course and when the
// learner was last at each neighbour (courseContext.js: "Beats (finished 7
// weeks ago)"). That is the same kind of filing as the Path line, and it gets
// quizzed the same way — "Which topic comes right before this one?", "When did
// you finish Beats?" — so these forms fire alone: no subject asks the learner
// about their own study history or about this course's running order.
const LEARNER_HISTORY = /\b(?:when|how long ago) did (?:you|the learner) (?:last |first )?(?:finish|complete|study|start|read|review)\b|\bwhich (?:topic|lesson) (?:comes|came|is|was) (?:right |directly |immediately )?(?:before|after|next)\b|\b(?:previous|next|preceding|following) topic in (?:this|the) (?:course|curriculum|project)\b/i;

// The question writers are handed the course goal the learner wrote (the
// exam, the level, the chapters), as scope for what to stress. Asked about,
// it becomes a question on the learner's own plans: "According to your goal,
// which exam are you preparing for?", "What is the aim of this course?". Only
// forms that cite the goal or point at THIS course fire: subjects ask about the
// goal of a balance sheet, a function or a saving plan all the time.
// A word problem states "your goal" ("According to your goal, you want to
// retire at 60"), and "this course" can be a course of antibiotics, a course
// marker or a golf course, so "your" alone is never enough and "this course"
// counts only where the sentence ends with it.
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

// A heading the app numbered or labelled — "00 — Setup…", "Phase 1: …",
// "Domain B — …", "1.1 Understand…". A question that reproduces one of THESE is
// quoting the curriculum's filing; a question that happens to contain a plain
// topic title is usually just naming its subject, which is why "Under which path
// does the Filesystem Hierarchy Standard place binaries?" must survive a course
// whose chapter is called "Filesystem Hierarchy".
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
            // decoration may be dropped: the real case wrote the heading
            // "00 — Setup, Logistics & Official Requirements" as just
            // "'Setup, Logistics & Official Requirements'".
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
        // Same posture as the rest of this file: a checker that breaks must not
        // stop the feed. A missed scaffolding question is recoverable; a
        // generator that throws is not.
        return [];
    }
}

/**
 * A question that carries a lesson's citation apparatus instead of its subject.
 *
 * A lesson written from the course's own documents ends with a resolved
 * `Sources: <document titles>` line and was drafted with `[[src:N]]` markers
 * (server/lessonSources.js). The question writer is handed the lesson with that
 * line cut off, so this should never fire; it is the gate behind that, because
 * a question asking which document a fact came from tests the filing, not the
 * subject (`scaffoldingFaults`' rule), and a leaked marker is scaffolding the
 * learner would read.
 *
 * Deliberately NOT part of `questionDefects`: that runs on imported courses
 * too, where a hand-written explanation may well end on a line citing a
 * textbook. Only the feed's question writer, which is handed a lesson, calls it.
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
 * Mechanical checks on a freshly generated question — everything decidable
 * without a model call, run BEFORE the (expensive) answer-key verifier so a
 * malformed candidate costs nothing to reject. Returns problem strings; empty
 * means it passes. Same contract as `lessonDefects`: the caller retries.
 *
 * These are all defects the verifier is structurally blind to. It is asked "what
 * is the answer", so it never looks at whether the OTHER options are well-formed
 * or whether the learner will be told why they were wrong — and all three
 * examples below shipped past it with `verified: true`.
 */
export function questionDefects(question, nodeId = null) {
    const problems = [];
    if (!question) return ['the question could not be parsed'];

    const stem = String(question.question || '').trim();
    if (stem.length < 10) problems.push('the question stem is empty or too short to answer');
    // A picture that reached the stem as text: a fence marker or a visual's
    // kind name run into an escaped line break (`…?\n\nplot\n{"data":…}`). The
    // reader keeps a stem's lines now; this is the gate that fails closed if a
    // path ever flattens them again, instead of printing the spec at a learner.
    if (STEM_PICTURE_AS_TEXT.test(stem) || STEM_SPEC_UNFENCED.test(stem)) {
        problems.push('the question\'s picture arrived as text (its fence was flattened onto one line)');
    }

    // The app's own bookkeeping is not the subject. Needs the node, so it is
    // skipped by the callers that have none (a gate case, a repair tool).
    if (nodeId != null) problems.push(...scaffoldingFaults(question, nodeId));

    // An explanation is not decoration: on a missed answer it IS the teaching,
    // and "Not quite" with nothing under it is the one outcome the feed must
    // never produce. One live true/false card had `explanation: ""`.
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
        // The unit belongs beside the input, not inside the key: a key written
        // "9.81 m/s^2" grades a learner who typed 9.81 as wrong on some future
        // parser, and reads as two answers on the margin.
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
        // The input draws the template under the question, gaps and all. A
        // stem that copies it shows every gap twice, the copy as bare
        // underscores (seen from a real model, behind a literal "\n\n").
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
 * Quality problems that are real but do NOT make a question unservable.
 *
 * Split from `questionDefects` on purpose. A hard defect (no explanation, key
 * matching no option) means the card would mislead, so it is never served and a
 * retry that keeps failing ends in a skipped question. A weakness means the card
 * WORKS but measures less than it should — and a skipped question measures
 * nothing at all, which is strictly worse. So the caller retries on a weakness
 * and, if every attempt is weak, serves the last one with the weakness recorded.
 *
 * All three below are ways a learner scores without understanding, which matters
 * more here than in an ordinary quiz: feed answers drive BKT, BKT drives the
 * retention readout, the decay timer and the advisory completion gate. A
 * multiple-choice item is credited at a 0.25 guess floor (GUESS_BY_QUESTION_TYPE);
 * an item with two giveaway distractors has a real floor near 0.5 and is being
 * scored as if it were four times harder to fluke.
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
 * Does this segment make claims that arithmetic can falsify?
 *
 * Decides whether the audit below is also told to recompute numbers. A history
 * segment, a grammar segment or a purely qualitative explanation has nothing
 * to recompute, and an auditor handed a rule about arithmetic on a page with
 * none goes looking for something else to object to.
 *
 * VISUAL SPEC fences are stripped first: a chart's numbers are the renderer's
 * business (the model emits the formula and the engine computes the
 * values), and whether the picture matches the prose is `vetLessonVisuals`'s job,
 * not this one. Fences in a REAL language are kept, because in a programming
 * topic the code is the taught material and `int total = 5 * 3; // 15` is exactly
 * the kind of claim worth rechecking. Two independent signals are required so a
 * single stray figure — a date, a page reference, one given constant — does not
 * bring the arithmetic rule in.
 */
export const SPEC_FENCE_RE = /^```(?:mermaid|vega-lite|vega|plot|animation|p5|widget|drill|smiles|svg)\b[\s\S]*?^```/gm;

/** A `<Timeline>` / `<TimelineEvent …>` tag, opening or closing (see src/utils/timeline.ts). */
const TIMELINE_TAG_RE = /<\/?timeline(?:-?event)?(\s[^<>]*)?>/gi;

/**
 * Flatten `<Timeline>` markup to the text a reader actually sees: each event's
 * `title` survives as a line of prose (it is teaching, and the language gates
 * must still see it), the tags and the `time` badge do not.
 *
 * Without this, `time="08:30 AM"` reads to `hasComputation` as an equation with
 * a number on the right-hand side — two events would be enough to trigger the
 * expensive numeric audit on a lesson containing no arithmetic at all.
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
 * Check a lesson segment's facts and its own arithmetic, and check it against
 * what earlier parts of the same topic established.
 *
 * It runs on EVERY segment, not only those `hasComputation` says compute
 * something: a language, history or grammar lesson can state a false fact or
 * retract itself halfway, and only an audit sees it. The arithmetic rule is
 * only put to the auditor when there is arithmetic, because an auditor told to
 * recompute numbers in a segment that has none goes looking for something else
 * to object to.
 *
 * THE ARITHMETIC RULE exists because the worked examples in the teaching itself
 * are where most of a lesson's numbers live, and where being wrong is worst: a
 * question at least gets a second opinion on its key before it is served. A
 * lesson can sum a standing wave's lengths wrongly, conclude the wrong harmonic
 * from it and contradict a correct derivation given earlier in the same topic,
 * while every other gate passes (fences closed, language right, diagram
 * accurate) because no model was asked to add it up.
 *
 * This is the "function, not values" discipline applied to prose. Charts get it
 * from the renderer (the engine computes the points) and
 * open-question keys get it from the verifier's audit branch; prose got nothing,
 * because prose is exactly where a model hand-computes.
 *
 * Deliberately NARROW. It judges false facts (only those it is certain of),
 * arithmetic, internal contradiction, conflict with earlier parts and a
 * retraction left in the text — never style, coverage, difficulty or pedagogy.
 * A general critic would find something wrong with every draft and the retry
 * budget would be spent rewriting good lessons.
 *
 * Fails OPEN: an audit that cannot run is not evidence of a bad lesson. But
 * it is not an audit either, so `available` says whether one happened, and a
 * caller stamps a lesson `audited` only when it did (verifyQuestion's rule).
 * Returns { ok, available, reason, quote, computes } — `computes` says whether
 * the arithmetic rule was in play, which is how the card words a fault that
 * survived every rewrite.
 *
 * `source` is what the segment's writer read (promptContext.js `sourceFor`,
 * the passages from the learner's files included), so a statement taken from
 * the learner's own document is read against it and not called false from
 * memory; `language` is the course's language line (`languagePiece`).
 */
export async function auditLesson(nodeTitle, partTitle, markdown, { priorParts = [], signal, source = '', language = '' } = {}) {
    const computes = hasComputation(markdown);
    try {
        const { system, user } = AI_PROMPTS.feed_lesson_audit(
            nodeTitle, partTitle, stripSpecFences(markdown), priorParts, { computes, source, language },
        );
        const resp = await generateResponse(user, system, [], { temperature: 0.1, signal, operation: 'verify', callId: 'verify.lesson' });
        const parsed = parseObject(resp, 'verdict');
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
 * An ```animation whose SVG carries no SMIL animation element at all. Purely
 * mechanical and worth its own check because the failure is invisible: the
 * scene renders, perfectly still, and every syntactic sanitizer passes it.
 */
export function isStaticAnimation(kind, spec) {
    return kind === 'animation' && !/<animate(Transform|Motion)?\b/i.test(spec);
}

function parseObject(resp, key) {
    try {
        return parseObjectResponse(resp, { key });
    } catch {
        return null;
    }
}

/**
 * Loose equality for comparing two answers to the same question.
 *
 * "Loose" has to mean tolerant of PACKAGING — `$525$ Hz`, "The answer is
 * 525 Hz", a stray period — and nothing else, because this one boolean is the
 * entire verdict of the answer-key verifier. The original was a lowercase
 * `[^a-z0-9À-ɏ]` squash plus a raw `includes`, and it was wrong in both
 * directions at once:
 *
 *  - FAILS OPEN on numbers. Raw substring containment made "5 Hz" agree with
 *    "525 Hz", "15 Hz" with "515 Hz", "2" with "12" — and stripping the minus
 *    sign made "x = 3" agree with "x = -3". Those are the exact option sets a
 *    maths or physics question is built from, so the one gate that exists to
 *    veto a wrong key was quietly rubber-stamping it.
 *  - FAILS CLOSED on script. `À-ɏ` is Latin only, so every Japanese, Cyrillic,
 *    Greek, CJK, Arabic or Hebrew answer normalized to the empty string and was
 *    reported as "answer key disputed" — the feed then dropped the question and
 *    recorded a skip reason. A kana or Russian project could not serve a
 *    multiple-choice question whose answer is written in its own script.
 *
 * So: tokenize instead of squashing (Unicode letters, and numbers WITH their
 * sign and decimals intact).
 *
 * Containment on whole tokens then forgave too much: any extra word was packaging, so "not
 * oxygen" agreed with "oxygen", and the operators were not tokens at all, so
 * "2x+3" agreed with "2x-3" and "x<3" with "x>3". Now the two must say the
 * same thing up to articles and copulas (answerTokens.js `sameUpToFiller`),
 * and failing that, the packaging the verifier writes around a copied option
 * ("The answer is", "Option 3:", the option's number) is cut off one side
 * and the two compared again, then the other side. Never both at once: a
 * leading number cut off both would make "1. Weltkrieg" agree with
 * "2. Weltkrieg". A one-letter symbol in brackets closing the answer ("The
 * ohm (Ω)", "nitrogen (N₂)") restates it and is cut the same way, one side
 * at a time; a Roman numeral is not ("copper (I)" names an oxidation state).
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

export function sameAnswer(a, b) {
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
 * Independent second opinion on a question's answer key.
 *
 * The verifier never sees the intended answer — it solves the question cold, so
 * agreement is real evidence rather than assent. Returns
 * { ok, available, reason }: ok=false means DO NOT SERVE this question.
 *
 * `available` is the load-bearing half, and it is separate from `ok` on purpose.
 * An unreachable model — or one that answered with nothing parseable — is NOT
 * evidence that a question is fine, so this returns ok=true (the interactive
 * paths must degrade toward serving, like every other model-dependent gate here)
 * together with available=false. Every caller that KEEPS such a question stamps
 * it unverified (server/questionTrust.js), which makes it practice and never
 * proof until a later call here comes back available. Any caller that reports a
 * VERDICT over a batch must refuse to call that batch clean when the flag is
 * down: ten failed requests are not "0 unsound out of 10".
 *
 * Only closed questions (multiple choice, true/false) are vetoed on an ANSWER
 * mismatch — an open question has many right phrasings, so a differently-worded
 * answer is not evidence of a bad key. Open questions are instead AUDITED (the
 * prompt switches mode): the verifier recomputes the model answer's arithmetic
 * and checks it against its own explanation, and a fault there comes back as
 * verdict "broken", which is rejected below like any other.
 *
 * `source` is the text the question's writer had (`questionSource(nodeId)` in
 * ai.js, plus the lesson part on the feed). Every caller of this function
 * passes it (tools/verifier-source-gates.mjs): without it, a question about
 * that text cannot be answered and is deleted as unsound. The key is still
 * never shown.
 *
 * `taught` is the lessons a mastery check bank was written from
 * (studyMaterial.js `bankLessons`): a question they do not teach is then
 * "broken" too, its reason starting "Not taught:".
 */
export async function verifyQuestion(nodeTitle, question, { signal, source = '', taught = '' } = {}) {
    try {
        const { system, user } = AI_PROMPTS.feed_question_verify(nodeTitle, question, { source, taught });
        const resp = await generateResponse(user, system, [], { temperature: 0.1, signal, operation: 'verify', callId: 'verify.question' });
        const parsed = parseObject(resp, 'verdict');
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
        // subject. Reported, never vetoed: it is a weakness (the item measures
        // less than it claims), and a skipped question measures nothing at all.
        // Collected here because the verifier has already had to weigh every
        // option in order to answer, so it costs one extra JSON field rather
        // than another call — and asking AFTER the cold solve keeps the primary
        // job (what is the answer) uncontaminated by a critique framing.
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
        // True/false is compared strictly. The verifier is told to answer with
        // exactly "True" or "False", and the key is already normalized to one of
        // those — so containment buys nothing here and costs everything: "it is
        // not true" contains "true", and a negation reading as agreement is the
        // one mistake a two-option question cannot survive.
        const agrees = question.type === 'true_false'
            ? String(parsed.answer ?? '').trim().toLowerCase() === String(question.correct_answer).trim().toLowerCase()
            : sameAnswer(parsed.answer, question.correct_answer);
        if (!agrees) {
            return { ok: false, available: true, reason: `answer key disputed (verifier chose "${String(parsed.answer).slice(0, 80)}")`, eliminable };
        }
        return { ok: true, available: true, reason: 'verified', eliminable, ...(question.type === 'fill_in' ? { form } : {}) };
    } catch (err) {
        // A final refusal (aiJobs.js fallsOver) is not a verifier that had no
        // verdict: it ends the caller's run instead of storing the item
        // unverified or asking the refused model again.
        if (err?.name === 'AbortError' || err?.final === true) throw err;
        return { ok: true, available: false, reason: `verifier unavailable (${err.message})`, eliminable: null };
    }
}

// Two giveaway distractors put a four-option item's real guess floor near 0.5
// while BKT still credits it at 0.25. One is ordinary question writing.
export const MAX_ELIMINABLE_OPTIONS = 1;

/**
 * Check a lesson's visuals against the prose around them.
 * Returns { markdown, removed, disputes, unchecked } — each a list of {kind, reason}.
 *
 * The check finds a DISAGREEMENT between a spec and the prose beside it. Which
 * half is wrong is a separate question, and the original design answered it by
 * assumption — always the visual — which was right often enough to be worth
 * shipping and wrong in the case that matters most.
 *
 * Removal is still correct when the SPEC is at fault: the repair loop already
 * exists for specs that fail to RENDER, and one that renders beautifully while
 * teaching something false is not a rendering problem — asking the same model to
 * fix its own misconception tends to produce a second confident wrong picture. A
 * lesson missing a visual still teaches.
 *
 * But the prose can be the faulty half: it miscounts a standing wave's segments
 * while the mermaid diagram beside it is exactly right. Removing
 * the diagram there would have deleted the accurate half and shipped the false
 * half with its contradicting evidence gone — the gate actively making the card
 * worse. So the checker reports WHICH side it believes (`text-wrong`), those
 * come back as `disputes`, the visual is left alone, and the caller rewrites the
 * prose instead. An unrecognised verdict counts as ok, so a smaller model that
 * ignores the third option degrades to removing the visual.
 *
 * A SCENE BRIEF (an ```animation in plain words, `isVisualBrief`) is the form
 * the lesson prompt asks for, and the specialist pass draws it when the card
 * is shown. Nothing here can judge it: it has no markup for the still-scene
 * test to find, and the judge compares a finished drawing with its prose. So
 * a brief is passed over and stays in the lesson as written.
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
                const parsed = parseObject(resp, 'verdict');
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
 * The cold check behind every model-written prompt → answer set: a drill's
 * items, a batch of flashcards. `set` is `{ title, promptLabel?, answerLabel?,
 * items: [{ prompt, answer, distractors? }] }`.
 *
 * Each item is answered COLD (`feed_drill_check`): the verifier sees the
 * prompts and the set's whole pool of values, never the pairing. An item whose
 * key it does not reproduce fails; so does one it calls AMBIGUOUS, because a
 * choice round that offers two right answers marks one of them wrong. Like the
 * question verifier this catches CONFUSION — a slip, a skipped letter, a
 * mismatched pair — and not a misconception the verifier shares with the
 * author.
 *
 * TWO passes of different kinds, and an item must survive both. The first is
 * shown the pool; the second (FREE) is shown no pool and answers from the
 * subject alone. Over a pool with no Q in it, a model asked for "the letter
 * after P" often answers R — agreeing with the wrong key — while with no pool
 * it answers Q. A free answer can only be compared with
 * a SHORT key (a letter, a number, a word or two: `isShortKey`), so on a
 * long key — a definition, a card's explanation — only the pool pass decides.
 * One card checked `alone` is the exception: a pool of one is its key, so it
 * gets one free pass, any key length, and the second look on a disagreement.
 *
 * Two answers are read as no verdict rather than a dispute, both seen on one
 * mixed-direction drill (shape → kana beside kana → romaji): the item's own
 * PROMPT repeated back ("シ" for "シ"), and the key's PARTNER in the same
 * drill ("shi" for a shape whose kana is シ, when the drill also pairs
 * シ → shi). Disputing either would have deleted a correct drill.
 *
 * A DIFFERENT answer is not yet a dispute. The free pass differs from correct
 * keys by transliteration ("хе (gee)" for "хэ"), by notation ("×" for "x"), and
 * by answering a diphthong's sound where the drill asked for the word's
 * transcription. So every differing answer goes to one
 * more call that sees both side by side, unlabelled (`feed_drill_arbiter`),
 * and an item is removed only when that look rejects its key.
 *
 * `exact`: only the same answer agrees, so a cold answer that merely contains
 * the key ("not expensive" for "expensive") goes to the second look too. A
 * word's meaning needs it; a drill's numbers and names do not.
 *
 * `fit`: the set's QUESTION (`promptLabel`) was written by the model and is
 * printed above every prompt, and a right key under the wrong question still
 * reads as a bad drill ("Which roof ranks higher?" over "Roof form of the Hall
 * of Supreme Harmony"). So both passes may answer MISFIT, and an item both
 * call so is returned in `misfit` rather than judged on its key: which half is
 * wrong, the question or the item, is the caller's call (`vetLessonDrills`).
 * A question the app wrote itself (a word list's) is not asked about.
 *
 * `source` and `language`: the text the items' writer read and the course's
 * language line (promptContext.js `sourceFor`, `languagePiece`), read by both
 * passes and the second look. An item about the learner's own file has no
 * answer from the subject alone.
 *
 * Returns `{ gone: Map<index, reason>, misfit: Set<index>, unchecked: string | null, judged: Set<index>, judgedEveryPass: Set<index>, failedPasses: number }`:
 * `unchecked` says why some items got no verdict from either pass, and an item
 * with no verdict is never in `gone` — a checker that could not answer is not
 * evidence against the item (verifyQuestion's rule).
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

export async function checkItemKeys(nodeTitle, set, { signal, exact = false, fit = false, alone = false, source = '', language = '' } = {}) {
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
    // second look, as the assistant's card check does (assistantChecks.js).
    // A word list's batch of one is not `alone`: it keeps both passes.
    const single = alone && items.length === 1;
    const passes = single ? 1 : ITEM_CHECK_PASSES;
    for (let pass = 0; pass < passes; pass++) {
        const free = single || pass > 0;
        let verdicts = null;
        try {
            const { system, user } = AI_PROMPTS.feed_drill_check(nodeTitle, set, free ? null : answerPool(items), { fit: askFit, source, language });
            const resp = await generateResponse(user, system, [], { temperature: 0.1, signal, operation: 'verify', callId: 'verify.items' });
            const answers = parseObject(resp, 'answers')?.answers;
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
            const agrees = sameOption(theirs, it.answer) || (!exact && sameAnswer(theirs, it.answer));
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
            const list = parseObject(resp, 'verdicts')?.verdicts;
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
    // A pass that failed means the set was not checked twice, so it is
    // reported and checked again later. An item the checker only ever echoed
    // is not: asking again gets the same echo, and a retry a day for ever
    // would be the cost of one mislabelled drill.
    // A prompt that does not ask the set's question counts only when EVERY
    // pass says so: one MISFIT beside a real answer is a checker's slip, and
    // the other pass has judged the key.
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
 * Check the answer key of every ```drill in a lesson, and take out what fails.
 * Returns { markdown, removed, unchecked, changed } — `removed` lists
 * `{ drill, prompt, key, reason }` per item taken out (`{ drill, label, reason }`
 * for a question taken off, `{ drill, reason }` for a whole drill), `unchecked`
 * the drills no full verdict was had on.
 *
 * A drill whose question NO item asks loses the question and keeps its items,
 * re-checked without it; a few items that do not ask a question the rest
 * answer go like wrong keys.
 *
 * Items are removed rather than the lesson rewritten, for the reason
 * `vetLessonVisuals` removes a lying visual: asking the same model to fix its
 * own misconception tends to produce a second confident wrong key, and a
 * drill one item shorter still practises. It fails toward serving less: a
 * drill with too few items left, or too many disputed to trust the rest, goes
 * whole (drillCheck.js). A verifier that cannot be asked keeps the drill,
 * unchecked and reported.
 */
export async function vetLessonDrills(markdown, nodeTitle, { signal, source = '', language = '' } = {}) {
    let text = String(markdown || '');
    const removed = [];
    const unchecked = [];
    for (const drill of findDrills(text)) {
        const parsed = parseDrillBody(drill.body);
        // The player cannot read it either and serves nothing: no key to check.
        if (!parsed || parsed.items.length < 2) continue;
        let { gone, misfit, unchecked: why } = await checkItemKeys(nodeTitle, parsed, { signal, fit: true, source, language });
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
            ({ gone, unchecked: why } = await checkItemKeys(nodeTitle, target, { signal, source, language }));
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
