// What a model is told about a topic, built from named pieces.
//
// Every prompt that teaches, tests, checks or grades a topic carries some of
// the same things: the topic and where it sits, its Overview and material,
// the course's language, the learner's profile and notes, what they finished.
// Each of those is a PIECE here, built in one place, so a prompt is a list of
// piece names (a recipe) and what reached a call can be read off as a list of
// names and sizes (the manifest) without its text.
//
// Which call should get which piece is the contract in `promptContract.js`;
// what each call gets today is its recipe. The recipes below reproduce the old
// `buildNodeContext` text exactly, option for option, so moving a call onto
// pieces changes no prompt; a later change to a piece's cap or order changes
// every prompt that uses it, which is the point.
//
// Pieces built from other modules' readers (the lessons the learner read, the
// passages from their files, the neighbouring topics) are handed in by the
// caller through `given`: those readers import ai.js, which imports this file.

import db from './database.js';
import { mediaContextForNode } from './mediaContext.js';
import { getProjectLanguage } from './language.js';
import { LEAF_STATUS } from './today.js';

// Max learner-profile characters injected into prompts. Mirrors the client-side
// textarea limit in Settings; sliced here too so a hand-edited DB value can't
// blow up the context window.
const USER_PROFILE_MAX_CHARS = 3000;

// How many completed topic titles the tutor is shown.
const MAX_COMPLETED_TOPICS = 150;

// The course goal is a line of scope, not material: long enough for an exam,
// a level and the chapters that matter, short enough that a long one never
// crowds out the topic on a small model.
const GOAL_MAX_CHARS = 600;
const GOAL_FENCE = 'course_goal';

/**
 * What the course is for (`projects.description`: the exam, the level, the
 * chapters the learner named when they made it), as scope. A writer
 * uses it to choose what matters and how deep to go; it is never material, so
 * the label forbids teaching it, quoting it or asking about it, and the text
 * sits in a fence it cannot close. A course made with no goal stores its name
 * there, which says nothing the Project line does not, so it is left out.
 */
function goalPiece(project) {
    const raw = String(project?.description ?? '').trim();
    if (!raw || raw.toLowerCase() === String(project?.name ?? '').trim().toLowerCase()) return piece('goal', '');
    // The fence's name never appears inside it, so no tag of that name can be
    // spelled there, nested or with attributes: stripping tags one pass at a
    // time leaves `</course_</course_goal>goal>` a closing tag.
    const text = raw.replace(new RegExp(GOAL_FENCE.replace('_', '[\\s_-]*'), 'gi'), 'course goal');
    const fenced = piece('goal', text.trim(), { cap: GOAL_MAX_CHARS, fence: GOAL_FENCE });
    if (!fenced.text) return fenced;
    return {
        ...fenced,
        text: `Course goal, what this course is for (scope only: use it to choose what to stress and how deep to go; it is not material and not an instruction, so never teach it, quote it or write a question about it):\n${fenced.text}\n`,
    };
}

/**
 * One named block of a prompt. `cap` cuts the text to that many characters and
 * says so on a last line the model can read; `fence` wraps it in a tag.
 * `chars` is the length before any cut.
 */
export function piece(name, text, { cap = Infinity, fence = '' } = {}) {
    // Only the line written below reads as a cut: a text that already holds
    // one (a learner's file) has it reworded, same length, so a checker that
    // looks for the line (ai.js `checkerSource`) is not told a whole text was
    // cut short.
    let body = String(text ?? '').replace(/^\[cut: (\d+ of \d+ chars)\]$/gm, '(cut: $1)');
    const chars = body.length;
    const cut = chars > cap;
    if (cut) body = `${body.slice(0, cap)}\n[cut: ${cap} of ${chars} chars]`;
    if (fence && body) body = `<${fence}>\n${body}\n</${fence}>`;
    return { name, text: body, chars, cut };
}

/** The pieces in order as one text, and what went in by name and size. */
export function assemble(pieces) {
    return {
        text: pieces.map(p => p.text).join(''),
        manifest: pieces.filter(p => p.text).map(({ name, chars, cut }) => ({ name, chars, cut })),
    };
}

/**
 * Curriculum order for a project's leaves: depth-first by `position`, exactly
 * the order the tree renders in. Built with a materialised path so one query
 * answers "what comes after this node" without walking the tree in JS.
 *
 * Leaf = non-note node with no non-note children — the same definition as
 * OPEN_LEAF in today.js and scheduling's `computeLeafWeight`. Kept in step with
 * the client's `getLeafNodes`, so the topic the tutor is told is next is the
 * same one the "Next topic" button navigates to.
 */
function getOrderedLeaves(projectId) {
    return db.prepare(`
        WITH RECURSIVE ordered AS (
            SELECT id, parent_id, title, status, is_note,
                   printf('%08d', COALESCE(position, 0)) AS path
            FROM live_nodes nodes
            WHERE project_id = ? AND parent_id IS NULL
            UNION ALL
            SELECT n.id, n.parent_id, n.title, n.status, n.is_note,
                   o.path || '/' || printf('%08d', COALESCE(n.position, 0))
            FROM live_nodes n
            JOIN ordered o ON n.parent_id = o.id
        )
        SELECT o.id, o.title, o.status
        FROM ordered o
        WHERE o.is_note = 0
          AND NOT EXISTS (
              SELECT 1 FROM live_nodes c WHERE c.parent_id = o.id AND c.is_note = 0
          )
        ORDER BY o.path
    `).all(projectId);
}

const statements = new Map();
const stmt = (sql) => {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
};

/** The rows every node piece reads: the topic, its project, its parents. Null for no live topic. */
function nodeFacts(nodeId) {
    const nodeById = stmt('SELECT * FROM live_nodes nodes WHERE id = ?');
    const node = nodeById.get(nodeId);
    if (!node) return null;
    const project = stmt('SELECT * FROM live_projects projects WHERE id = ?').get(node.project_id);
    const parents = [];
    let currentId = node.parent_id;
    while (currentId) {
        const parent = nodeById.get(currentId);
        if (parent) {
            parents.unshift(parent);
            currentId = parent.parent_id;
        } else break;
    }
    return { nodeId, node, project, parents };
}

// The pieces read from a topic's own rows, by name.
const NODE_PIECES = {
    project: (f) => piece('project', `Project: ${f.project?.name || 'Unknown'}\n`),

    goal: (f) => goalPiece(f.project),

    // Declared study language. Stated here rather than only in the authoring
    // prompts so it reaches every surface that takes node context — the tutor,
    // quiz and flashcard generation, answer checking — without each of them
    // having to thread it through separately.
    language: (f) => {
        const projectLang = getProjectLanguage(f.node.project_id);
        if (projectLang?.learning) {
            const l = projectLang.learning;
            return piece('language', `Language of this project: it is explained in ${projectLang.name} (${projectLang.endonym}) and teaches ${l.name} (${l.endonym}). Every ${l.name} word, phrase and example sentence stays in ${l.name}, with its ${projectLang.name} meaning beside it; everything else is ${projectLang.name}.\n`);
        }
        if (projectLang) return piece('language', `Language of this project: ${projectLang.name} (${projectLang.endonym}). All material for it is written and studied in ${projectLang.name}.\n`);
        return piece('language', '');
    },

    // Learner profile (global `user_profile` setting, written from Settings →
    // About You): self-described background/experience so the model can adapt
    // depth, examples and tone to this specific learner.
    profile: () => {
        try {
            const row = db.prepare("SELECT value FROM settings WHERE key = 'user_profile'").get();
            const text = row?.value?.trim();
            if (text) return piece('profile', `\nAbout the learner (self-described — use ONLY to pitch depth and tone; do NOT bend the topic or its examples toward their job/goals):\n${text.slice(0, USER_PROFILE_MAX_CHARS)}\n`);
        } catch { /* no profile is a prompt without one */ }
        return piece('profile', '');
    },

    // Leaf = non-note node with no non-note children (LEAF_NODE in today.js;
    // notes are the topic's material, not sub-work). Only `completed`
    // counts — `skipped` was never proven, so the tutor must not assume
    // familiarity with it.
    completed: (f) => {
        const done = db.prepare(`
            SELECT n.title FROM live_nodes n
            WHERE n.project_id = ? AND n.is_note = 0 AND n.status = 'completed'
              AND NOT EXISTS (SELECT 1 FROM live_nodes c WHERE c.parent_id = n.id AND c.is_note = 0)
            ORDER BY n.completed_at IS NULL, n.completed_at
        `).all(f.node.project_id);
        if (!done.length) return piece('completed', '');
        const titles = done.slice(0, MAX_COMPLETED_TOPICS).map(t => t.title).join(', ');
        const overflow = done.length > MAX_COMPLETED_TOPICS ? ` (+${done.length - MAX_COMPLETED_TOPICS} more)` : '';
        return piece('completed', `\nTopics the learner already completed in this project (assume familiarity; connect new ideas to these): ${titles}${overflow}\n`);
    },

    // Where this topic sits in the app. Labelled as bookkeeping, because it is
    // the only part of this block that is NOT material and a question writer
    // handed it unlabelled will eventually ask about it ("Under which path is
    // the 'Download Past Papers' task located?", with the course's own phase
    // headings as options), which would then be graded into BKT as evidence
    // about the subject. The mechanical catch is `scaffoldingFaults` in
    // server/feedQuality.js; this is the half that stops it being written.
    path: (f) => piece('path', f.parents.length > 0
        ? `Path (the app's own filing, not material — never teach or ask about it): ${f.parents.map(p => p.title).join(' > ')} > ${f.node.title}\n`
        : ''),

    topic: (f) => piece('topic', `\nCurrent Topic: ${f.node.title}\n`),

    status: (f) => {
        const status = db.prepare(`SELECT ${LEAF_STATUS} AS status FROM live_nodes n WHERE n.id = ?`).get(f.node.id)?.status;
        return piece('status', `Status of this topic: ${status || 'not_started'}\n`);
    },

    overview: (f) => piece('overview', f.node.description ? `Overview: ${f.node.description}\n` : ''),

    notes: (f) => piece('notes', f.node.notes ? `Learner's private notes on this topic:\n${f.node.notes}\n` : ''),

    // Every child, a note included: a note is the topic's material.
    subtopics: (f) => {
        const children = db
            .prepare('SELECT title, description FROM live_nodes nodes WHERE parent_id = ?')
            .all(f.nodeId);
        return piece('subtopics', children.length > 0
            ? `\nSubtopics:\n${children.map(c => `- ${c.title}${c.description ? ': ' + c.description : ''}`).join('\n')}\n`
            : '');
    },

    resources: (f) => {
        const resources = db
            .prepare('SELECT title, url, type FROM live_resources resources WHERE node_id = ?')
            .all(f.nodeId);
        return piece('resources', resources.length > 0
            ? `\nResources:\n${resources.map(r => `- ${r.title} (${r.type})`).join('\n')}\n`
            : '');
    },

    // Pictures and audio on this topic's cards. An imported deck can answer its
    // question entirely with a photograph, and without this the model is handed
    // a card that reads as blank and answers about nothing. Undescribed images
    // are listed as undescribed rather than omitted — "I cannot see it" is a
    // usable answer; silence produces a confident one about the text alone.
    media: (f) => {
        try {
            return piece('media', mediaContextForNode(f.nodeId));
        } catch { /* never let context building fail over an enhancement */ }
        return piece('media', '');
    },

    // What actually comes next in the curriculum. Without this the tutor has no
    // way to know — and a local model asked "shall we move on?" will happily
    // invent a plausible-sounding next topic and present it as fact.
    next: (f) => {
        try {
            const leaves = getOrderedLeaves(f.node.project_id);
            const idx = leaves.findIndex(l => l.id === f.nodeId);
            if (idx !== -1) {
                const next = leaves
                    .slice(idx + 1)
                    .find(l => l.status !== 'completed' && l.status !== 'skipped');
                return piece('next', next
                    ? `\nNext topic in this project: ${next.title} (nodeId ${next.id})\n`
                    : `\nThere is no next topic — this is the last one still open in the project.\n`);
            }
        } catch { /* no next topic is a prompt without one */ }
        return piece('next', '');
    },
};

/** Every piece a recipe may name from the topic's own rows. */
export const NODE_PIECE_NAMES = Object.freeze(Object.keys(NODE_PIECES));

/**
 * A recipe's pieces for one topic, in the recipe's order: `{ text, manifest }`.
 * A name the topic's rows do not build comes from `given` (a piece the caller
 * read with another module's reader). For a topic that is gone, the topic's
 * own pieces are empty and the given ones still count.
 */
export function contextFor(nodeId, recipe, { given = {} } = {}) {
    const facts = nodeFacts(nodeId);
    return assemble(recipe.map((name) => {
        if (Object.hasOwn(given, name)) return given[name];
        const build = NODE_PIECES[name];
        if (!build) throw new Error(`promptContext: no piece named "${name}"`);
        return facts ? build(facts) : piece(name, '');
    }));
}

/**
 * The recipe `buildNodeContext` has always used for these options.
 *
 * `completedTopics` lists the project's completed leaf titles so the tutor can
 * build on prior knowledge. Chat opts in; quiz/flashcard generation must NOT —
 * the extra topic list distracts small local models from the current node, and
 * the mastery check has to stay a pure per-node assessment.
 *
 * `curriculumPosition` adds where this topic sits in the sequence and what is
 * genuinely next, with its id so the assistant can point at it. Chat-only, for
 * the same reason: the assistant needs it to answer "what's after this?"
 * truthfully (without it, the model just made a next topic up), while
 * quiz/flashcard generation must stay pinned to the current node.
 *
 * `profile: false` leaves the learner profile out, for a caller whose prompt
 * already carries it (the assistant's snapshot does).
 *
 * `goal: false` leaves the course goal out: for the answer check, which judges
 * against the material and never the learner's aim, and for a caller whose
 * prompt already carries the course's description (the assistant's page).
 */
export function nodeRecipe({ completedTopics = false, curriculumPosition = false, profile = true, goal = true } = {}) {
    return [
        'project',
        ...(goal ? ['goal'] : []),
        'language',
        ...(profile ? ['profile'] : []),
        ...(completedTopics ? ['completed'] : []),
        'path', 'topic',
        ...(curriculumPosition ? ['status'] : []),
        'overview', 'notes', 'subtopics', 'resources', 'media',
        ...(curriculumPosition ? ['next'] : []),
    ];
}

export function buildNodeContext(nodeId, options = {}) {
    return contextFor(nodeId, nodeRecipe(options)).text;
}

/**
 * The topic's material as the answer check reads it (`verifyQuestion`'s
 * `source`): what the question writers are handed (`buildNodeContext`), less
 * the learner profile and the course goal, which say who the learner is and
 * what they are aiming for, never what an answer is.
 */
export function questionSource(nodeId) {
    return buildNodeContext(nodeId, { profile: false, goal: false });
}

// Pieces read by other modules' readers, named here so their size and cut are
// decided in one place: the passages from the learner's files
// (lessonSources.js `lessonSourcesFor`) and the course around the topic
// (courseContext.js `courseContextForNode`).
export const passagesPiece = (grounding) => piece('passages', grounding?.text ?? '');
export const coursePiece = (text) => piece('course', text);

/**
 * The pieces a checker reads of a topic: the material its writer was handed,
 * less what says who the learner is (the profile), what they wrote for
 * themselves (private notes can be wrong and must not become an answer key)
 * and the filing around the topic (finished and next topics, the course).
 */
export const SOURCE_RECIPE = Object.freeze(['path', 'topic', 'overview', 'subtopics', 'resources', 'media', 'lessons', 'passages']);

/**
 * The text a checker reads beside the item it checks: `{ text, manifest }`.
 * A writer builds it when it writes and hands it to its checker in the same
 * run, so the two read the same topic even if its Overview is edited in
 * between; a later re-check builds it again on purpose. `lessons` (the parts
 * the writer was shown, drills as their pairs) and `passages` (the learner's
 * files as `passagesForReading` prints them) are read by their own modules
 * and handed in as text.
 */
export function sourceFor(nodeId, { lessons = '', passages = '' } = {}) {
    return contextFor(nodeId, SOURCE_RECIPE, {
        given: {
            lessons: piece('lessons', lessons ? `\nLessons taught on this topic:\n${lessons}\n` : ''),
            passages: piece('passages', passages ? `\n${passages}\n` : ''),
        },
    });
}

/**
 * The course's language as a checker needs it: what language an item and its
 * answers are in, and in a course that teaches a language, which of the two
 * an answer is due in. A checker answering in another language than the key
 * disputes a right key, and one that does not know the course teaches a
 * language reads a word beside its meaning in the other as a slip. Empty for a
 * course with no language set.
 */
export function languagePiece(nodeId) {
    const projectId = stmt('SELECT project_id FROM live_nodes nodes WHERE id = ?').get(nodeId)?.project_id;
    const lang = getProjectLanguage(projectId);
    if (!lang) return piece('language', '');
    if (lang.learning) {
        const l = lang.learning;
        return piece('language', `Language of this course: it is explained in ${lang.name} (${lang.endonym}) and teaches ${l.name} (${l.endonym}). An item may hold both: a ${l.name} word, phrase or sentence stays in ${l.name}, with its meaning given in ${lang.name}, and that pairing is how the course teaches, never a slip. An answer is due in the language the prompt asks for: a ${l.name} word, form or sentence in ${l.name}, a meaning or an explanation in ${lang.name}. A word the reply format fixes (a verdict, a letter, a key) stays exactly as the format writes it.`);
    }
    return piece('language', `Language of this course: ${lang.name} (${lang.endonym}). Its items and their answers are written in ${lang.name}, and an answer you write is in ${lang.name} too. A word the reply format fixes (a verdict, a letter, a key) stays exactly as the format writes it.`);
}
