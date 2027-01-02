/**
 * What a curriculum node may contain, and the one normalizer both importers run:
 * plain JSON (`POST /api/import`) and a `.studyvault` bundle (`POST
 * /api/import/bundle`). It returns a clean tree the caller only has to insert;
 * every cap and repair lives here where a gate can read it.
 *
 * A course file is something you were *given*: depth and node count are bounded
 * (the importer recurses inside a transaction) and resource URLs are checked
 * (they end up in an `href`).
 *
 * A node may carry graded `questions`, which become a real quiz on the topic. See
 * `normalizeImportQuestions`.
 *
 * **Repairs warn rather than reject.** One bad value should not throw away a
 * large course, and a silent repair hides damage, so every repair is reported in
 * the API response. Only structural damage (not an object, no title, children not
 * an array) and the bounds throw.
 *
 * No-import module on purpose: `tools/import-gates.mjs` applies the same rules
 * without a database. That is why `isSupportedLanguage` is injected:
 * `server/language.js` pulls in `database.js`.
 */

import { sanitizeUrl } from './urlSafety.js';
import { userSearchWords } from './projectFields.js';
import { KeyedError } from './clientError.js';
import { normalizeSpeechMarks, MAX_MARK_TEXT } from './speechMarks.js';
import { storedMarks } from './photoMarkShapes.js';
import { coversFromFile, pictureCredit } from './pictureCovers.js';

export const VALID_NODE_STATUSES = ['not_started', 'in_progress', 'completed', 'skipped'];

/** A topic's own weight (`nodes.estimated_weight`): a finite number, 0 or more.
 *  JSON.parse reads 1e400 as Infinity, which `>= 0` alone lets through. */
export const isNodeWeight = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

// `course_link` is a legacy alias for `course` that real rows still carry, so it
// stays accepted. Anything outside this set renders as `link` (ResourceList's
// `TYPE_CONFIG[type] || TYPE_CONFIG.link`), which is a fine fallback but a bad
// silence — it is normalized here so the importer can say it happened.
export const VALID_RESOURCE_TYPES = [
    'article', 'video', 'book', 'documentation', 'tutorial',
    'tool', 'course', 'course_link', 'practice', 'link',
];

/**
 * Normalize an author- or model-supplied resource type to a known one; anything
 * unknown gives 'article'. The vocabulary and the rule that applies it live
 * together here.
 */
export function sanitizeResourceType(type) {
    if (!type || typeof type !== 'string') return 'article';
    const normalized = type.toLowerCase().trim();
    return VALID_RESOURCE_TYPES.includes(normalized) ? normalized : 'article';
}

/**
 * Bounds. `importNode` recurses inside a `db.transaction`, so a deep `children`
 * chain would overflow the stack mid-transaction. 20 levels is past what any
 * real course uses.
 */
export const MAX_IMPORT_DEPTH = 20;
export const MAX_IMPORT_NODES = 20000;
export const MAX_WARNINGS = 40;

/**
 * How many graded questions one topic may carry, and how many a whole file may.
 * Generous for real courses; they bound the work a hostile or malformed file can
 * ask for inside a transaction.
 */
export const MAX_QUESTIONS_PER_NODE = 200;
export const MAX_IMPORT_QUESTIONS = 50000;

/**
 * How many flashcards one topic may carry, and how many a whole file may. The
 * per-topic cap is generous because a listening topic may carry a clip per
 * sentence; the file cap bounds work inside one transaction.
 */
export const MAX_CARDS_PER_NODE = 500;
export const MAX_IMPORT_CARDS = 20000;

export const LIMITS = {
    projectName: 500,
    projectDescription: 5000,
    projectVersion: 40,
    title: 500,
    description: 10000,
    notes: 50000,
    questionStem: 2000,
    answer: 2000,
    explanation: 4000,
    cardSide: 4000,
    cardExtra: 4000,
    mediaName: 200,
    // As long as a model id Settings accept (settingsSchema.js MODEL_ID): the
    // app stamps its writing with that id, and its export must import marked.
    modelName: 256,
};

/** `nodes.role`, as server/nodeRole.js names it (that module opens the database, so it is not imported here). */
const NODE_ROLES = ['topic', 'pagination'];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** RFC-4122 v4, matching what `database.js` mints from randomblob(). */
export function isValidUuid(value) {
    return typeof value === 'string' && UUID_RE.test(value);
}

/** Structural failure: nothing importable past this point. */
export class ImportError extends KeyedError {
    constructor(key, params) { super(key, params); this.name = 'ImportError'; }
}

/**
 * Collects repairs, capped at MAX_WARNINGS lines plus a count, so a hostile
 * file cannot balloon the response.
 */
class Warnings {
    constructor() { this.items = []; this.extra = 0; }
    add(message) {
        if (this.items.length < MAX_WARNINGS) this.items.push(message);
        else this.extra++;
    }
    list() {
        return this.extra
            ? [...this.items, `…and ${this.extra} more of the same kind`]
            : [...this.items];
    }
}

const str = (value, max) => String(value == null ? '' : value).slice(0, max);

/**
 * A learner-written text field as stored, with the repair said: over-long text
 * is cut with a warning; a non-text value (object, list) is left empty rather
 * than stored as "[object Object]".
 */
function text(warnings, value, max, what) {
    if (value == null) return '';
    if (typeof value === 'object') {
        warnings.add(`${what} is not text — left empty.`);
        return '';
    }
    const s = String(value);
    if (s.length > max) warnings.add(`${what} is longer than ${max} characters — cut to fit.`);
    return s.slice(0, max);
}

// The API's own bound on a colour or an icon name (routes/projectRows.js).
const TOKEN_MAX = 64;
function token(warnings, value, fallback, what) {
    if (typeof value !== 'string' || !value.trim()) return fallback;
    if (value.trim().length > TOKEN_MAX) {
        warnings.add(`${what} is longer than ${TOKEN_MAX} characters — the default was used.`);
        return fallback;
    }
    return value.trim();
}

/**
 * Normalize the project header.
 * @param {object} project
 * @param {{isSupportedLanguage: (code: string) => boolean}} deps
 */
export function normalizeImportProject(project, { isSupportedLanguage }) {
    if (!project || typeof project !== 'object') throw new ImportError('Invalid format: missing project object');
    if (typeof project.name !== 'string') throw new ImportError('Invalid format: project must have a name');

    const warnings = new Warnings();
    // A blank name from an older save imports as "Untitled course", not
    // refused.
    let name = project.name;
    if (!name.trim()) {
        name = 'Untitled course';
        warnings.add('The course name is blank — imported as "Untitled course".');
    }

    // An unrecognised code becoming '' would mean "follow the material" and the
    // language would be guessed from titles, so the fallback warns.
    let contentLanguage = String(project.content_language || '').trim();
    if (contentLanguage && !isSupportedLanguage(contentLanguage)) {
        warnings.add(`Unknown content language "${contentLanguage}" — the project will infer its language from the material instead.`);
        contentLanguage = '';
    }
    // The language the course teaches, beside the one it is explained in.
    let learningLanguage = String(project.learning_language || '').trim();
    if (learningLanguage && !isSupportedLanguage(learningLanguage)) {
        warnings.add(`Unknown language "${learningLanguage.slice(0, 20)}" for the language this course teaches — ignored.`);
        learningLanguage = '';
    }

    // The words its search links put in front of a title, as the learner wrote them.
    let searchWords = undefined;
    if (project.search_words != null) {
        const verdict = userSearchWords(project.search_words);
        if (verdict.ok) searchWords = verdict.words;
        else warnings.add(`Ignored search_words (${verdict.reason}) — the app will write its own.`);
    }

    let uuid = null;
    if (project.uuid != null) {
        if (isValidUuid(project.uuid)) uuid = String(project.uuid).toLowerCase();
        else warnings.add('Project uuid is not a valid v4 uuid — a new one was minted.');
    }

    // How many NEW cards a day the course's author thinks is right. Absent
    // means the app's own dial; anything unusable warns.
    let newPerDay = undefined;
    if (project.new_per_day != null) {
        const n = Number(project.new_per_day);
        if (Number.isInteger(n) && n >= 0 && n <= 9999) newPerDay = n;
        else warnings.add(`Ignored new_per_day "${String(project.new_per_day).slice(0, 20)}" — it must be a whole number of cards.`);
    }

    // Whether lessons may be written for its topics. Absent leaves it to the
    // app's own default; only a real boolean is a choice.
    let teaches = undefined;
    if (project.teaches != null) {
        if (typeof project.teaches === 'boolean') teaches = project.teaches;
        else warnings.add(`Ignored teaches "${String(project.teaches).slice(0, 20)}" — it must be true or false.`);
    }

    return {
        project: {
            name: text(warnings, name, LIMITS.projectName, 'The course name'),
            description: text(warnings, project.description, LIMITS.projectDescription, 'The course description'),
            color: token(warnings, project.color, '#3B82F6', 'The course colour'),
            icon: token(warnings, project.icon, 'folder', 'The course icon'),
            content_language: contentLanguage,
            learning_language: learningLanguage,
            search_words: searchWords,
            version: str(project.version, LIMITS.projectVersion).trim(),
            uuid,
            new_per_day: newPerDay,
            teaches,
        },
        warnings: warnings.list(),
    };
}

/**
 * Normalize the node tree into exactly what the importers insert.
 *
 * @param {unknown} nodes
 * @param {object} [deps] required only when a node carries `questions`:
 *   `normalizeQuestionFormat` and `sanitizeQuestionMedia` (`answerFormats.js`,
 *   `agentic.js`) and `questionDefects` (`feedQuality.js`). Injected rather
 *   than imported for the same reason `isSupportedLanguage` is — they reach
 *   `database.js`, and this module must stay openable by a gate that has none.
 *   `learningLanguage`: the language the file's course teaches (its
 *   normalized project header); without it cards keep no speech marks.
 * @returns {{nodes: object[], warnings: string[], count: number, questionCount: number, cardCount: number}}
 */
export function normalizeImportTree(nodes, deps = {}) {
    if (!nodes) throw new ImportError('Invalid format: missing nodes array');
    if (!Array.isArray(nodes)) throw new ImportError('Invalid format: nodes must be an array');

    const warnings = new Warnings();
    let count = 0;
    const questionBudget = { left: MAX_IMPORT_QUESTIONS, total: 0 };
    const cardBudget = { left: MAX_IMPORT_CARDS, total: 0 };

    const walk = (list, path, depth) => {
        if (depth > MAX_IMPORT_DEPTH) {
            throw new ImportError(`Curriculum nests deeper than ${MAX_IMPORT_DEPTH} levels at ${path} — this is almost always a malformed file.`);
        }
        return list.map((node, i) => {
            const at = `${path}[${i}]`;
            if (!node || typeof node !== 'object' || Array.isArray(node)) throw new ImportError(`Invalid node at ${at}: must be an object`);
            if (typeof node.title !== 'string') throw new ImportError(`Invalid node at ${at}: must have a title string`);
            // The app could store a blank title, and its export writes it out:
            // refusing the whole course over one nameless row broke the round trip.
            let title = node.title;
            if (!title.trim()) {
                title = 'Untitled';
                warnings.add(`The title at ${at} is blank — imported as "Untitled".`);
            }

            if (++count > MAX_IMPORT_NODES) {
                throw new ImportError(`Curriculum has more than ${MAX_IMPORT_NODES} nodes — this is almost always a malformed file.`);
            }

            let children = [];
            if (node.children != null) {
                if (!Array.isArray(node.children)) throw new ImportError(`Invalid children at ${at}: must be an array`);
                children = walk(node.children, `${at}.children`, depth + 1);
            }

            // A note holds no topics (the API refuses one). A note with topics
            // under it becomes a section; making the topics notes would drop
            // them from every count. Only true/1 is a note, as on the API: the
            // string "false" is truthy. An unreadable flag is a topic, like an
            // unknown role.
            let isNote = node.is_note === true || node.is_note === 1 ? 1 : 0;
            if (!isNote && node.is_note != null && node.is_note !== false && node.is_note !== 0 && node.is_note !== '') {
                warnings.add(`is_note "${String(node.is_note).slice(0, 20)}" at ${at} is not 0 or 1 — imported as a topic.`);
            }
            if (isNote && children.some(c => !c.is_note)) {
                isNote = 0;
                warnings.add(`A note cannot hold topics at ${at} — imported as a section.`);
            }

            let status = 'not_started';
            if (node.status != null && node.status !== '') {
                if (VALID_NODE_STATUSES.includes(node.status)) status = node.status;
                else warnings.add(`Unknown status "${node.status}" at ${at} — imported as not started.`);
            }

            // A finished topic's date comes in only when the file has one (an
            // export with progress writes it), and none is invented: the day's
            // ledger and the days-studied record read `completed_at`, so a date
            // stamped at import showed a year of finished topics as done today.
            let completedAt = null;
            if (status === 'completed' && !isNote && node.completed_at != null && node.completed_at !== '') {
                const t = typeof node.completed_at === 'string' ? Date.parse(node.completed_at) : NaN;
                // A day of clock skew between two machines, no more.
                if (Number.isFinite(t) && t <= Date.now() + 86_400_000) completedAt = new Date(t).toISOString();
                else warnings.add(`The completion date at ${at} is not a past date — imported without one.`);
            }

            let uuid = null;
            if (node.uuid != null) {
                if (isValidUuid(node.uuid)) uuid = String(node.uuid).toLowerCase();
                else warnings.add(`Invalid uuid at ${at} — a new one was minted.`);
            }

            // Unknown defaults to topic, as nodeRole.js does: being taught
            // something you did not need is recoverable, never being taught is not.
            let role = 'topic';
            if (node.role != null && node.role !== '') {
                if (!NODE_ROLES.includes(node.role)) warnings.add(`Unknown role "${String(node.role).slice(0, 20)}" at ${at} — imported as a topic.`);
                else if (isNote && node.role !== 'topic') warnings.add(`A note cannot be a ${node.role} at ${at} — imported as a note.`);
                else role = node.role;
            }

            return {
                title: text(warnings, title, LIMITS.title, `The title at ${at}`),
                description: text(warnings, node.description, LIMITS.description, `The description at ${at}`),
                notes: text(warnings, node.notes, LIMITS.notes, `The private notes at ${at}`),
                status,
                completed_at: completedAt,
                is_note: isNote,
                uuid,
                role,
                // The model the file says wrote the topic, kept as its claim.
                generated_by: declaredModel(node.generated_by, at, warnings) || undefined,
                resources: normalizeResources(node.resources, at, warnings),
                questions: normalizeImportQuestions(node.questions, at, warnings, deps, questionBudget, isNote),
                flashcards: normalizeImportFlashcards(node.flashcards, at, warnings, cardBudget, isNote, deps.learningLanguage),
                photos: isNote ? [] : normalizeImportPhotos(node.photos, at, warnings),
                children,
            };
        });
    };

    const tree = walk(nodes, 'nodes', 1);
    // One line for every speech mark the check refused, not one per card: a
    // vocabulary course holds thousands.
    if (cardBudget.marksDropped) {
        warnings.add(`Dropped ${cardBudget.marksDropped} speech mark(s) on the cards (${[...cardBudget.markReasons].join('; ')}); those cards keep their other marks, or none.`);
    }
    return { nodes: tree, warnings: warnings.list(), count, questionCount: questionBudget.total, cardCount: cardBudget.total, blankCards: cardBudget.blank ?? [] };
}

/**
 * The graded questions attached to one topic.
 *
 * Structure lives here: an array, capped, strings bounded; a broken entry is
 * DROPPED WITH A WARNING rather than throwing away the course around it.
 *
 * What makes a question honest is injected: `normalizeQuestionFormat` (the
 * answer-format registry), `questionDefects` (the mechanical gate the feed and
 * quiz apply) and `sanitizeQuestionMedia`. They reach `database.js`, which this
 * module must not import. There is no fallback: a caller that forgets them would
 * import unvetted questions silently.
 *
 * `questionDefects` is called with no node id on purpose: its scaffolding rule
 * needs a node that does not exist yet at import, and it guards against faults
 * of app-authored questions, not imported ones.
 */
function normalizeImportQuestions(questions, at, warnings, deps, budget, isNote) {
    if (questions == null) return [];
    if (!Array.isArray(questions)) throw new ImportError(`Invalid questions at ${at}: must be an array`);
    if (!questions.length) return [];

    // A note carries no weight and is never scheduled, so evidence against one
    // would count for nothing. Questions belong on the topic that owns the note;
    // a file that puts them elsewhere is told.
    if (isNote) {
        warnings.add(`Ignored ${questions.length} question(s) at ${at}: they are on a reference note, and questions belong on the topic it explains.`);
        return [];
    }

    const { normalizeQuestionFormat, questionDefects, sanitizeQuestionMedia } = deps;
    if (!normalizeQuestionFormat || !questionDefects || !sanitizeQuestionMedia) {
        throw new Error('normalizeImportTree: questions need normalizeQuestionFormat, questionDefects and sanitizeQuestionMedia injected');
    }

    const out = [];
    const seenUuids = new Set();
    // Nothing inside a question is TRUNCATED: half a key grades every right
    // answer wrong, and half an ordering is not parseable JSON. Over a cap, the
    // question is dropped with a warning.
    for (const [j, raw] of questions.slice(0, MAX_QUESTIONS_PER_NODE).entries()) {
        const where = `${at}.questions[${j}]`;
        if (budget.left <= 0) { budget.exhausted = true; break; }
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            warnings.add(`Dropped a question at ${where}: it is not an object.`);
            continue;
        }
        const stem = typeof raw.question === 'string' ? raw.question.trim() : '';
        if (!stem) {
            warnings.add(`Dropped a question at ${where}: it has no question text.`);
            continue;
        }
        if (stem.length > LIMITS.questionStem) {
            warnings.add(`Dropped a question at ${where}: its text is longer than ${LIMITS.questionStem} characters.`);
            continue;
        }

        // The format registry owns everything that differs between formats and
        // returns null rather than guess a key: a wrong key writes wrong
        // mastery.
        const shaped = normalizeQuestionFormat(raw, { stored: true });
        if (!shaped) {
            warnings.add(`Dropped "${stem.slice(0, 50)}" (${where}): "${String(raw.type ?? '').slice(0, 40)}" is not an answer format this app can grade, or the question has no identifiable answer.`);
            continue;
        }

        const question = { question: stem, type: raw.type, ...shaped };
        // Without this a picture question loses its image and is unanswerable.
        // Undefined when there is none, so the row stays clean.
        const media = sanitizeQuestionMedia(raw.media);
        if (media) question.media = media;

        if (String(question.correct_answer ?? '').length > LIMITS.answer) {
            warnings.add(`Dropped "${stem.slice(0, 50)}" (${where}): its answer is longer than ${LIMITS.answer} characters.`);
            continue;
        }
        if (String(question.explanation ?? '').length > LIMITS.explanation) {
            warnings.add(`Dropped "${stem.slice(0, 50)}" (${where}): its explanation is longer than ${LIMITS.explanation} characters.`);
            continue;
        }

        const defects = questionDefects(question);
        if (defects.length) {
            warnings.add(`Dropped "${stem.slice(0, 50)}" (${where}): ${defects.join('; ')}.`);
            continue;
        }
        // The question's identity, so a later edition can say which question it
        // means. Scoped to the topic (a question is found through its topic's
        // uuid). Absent or unusable, the database mints one.
        const uuid = itemUuid(raw.uuid, where, warnings, seenUuids);
        if (uuid) question.uuid = uuid;
        const model = declaredModel(raw.generated_by, where, warnings);
        if (model) question.generated_by = model;
        // The exporting library's verifier never confirmed it: the importer
        // stamps it so this library's checks it before it counts
        // (server/questionTrust.js `importedQuestion`). Only the literal true.
        if (raw.unchecked === true) question.unchecked = true;
        out.push(question);
        budget.left--;
        budget.total++;
    }

    if (questions.length > MAX_QUESTIONS_PER_NODE) {
        warnings.add(`A topic at ${at} carried ${questions.length} questions — only the first ${MAX_QUESTIONS_PER_NODE} were imported.`);
    }
    // Once per file, not once per node: the budget runs out in the middle of a
    // tree and every node after it would otherwise repeat the same line.
    if (budget.exhausted && !budget.reported) {
        budget.reported = true;
        warnings.add(`The file holds more than ${MAX_IMPORT_QUESTIONS} questions — the rest were ignored.`);
    }
    return out;
}

/**
 * A card's media as the file WRITES it: by name, never by hash. Storage keys a
 * clip by content hash (`flashcards.media`, database.js), which a file cannot
 * know. The bundle importer hashes the shipped bytes (`media/<name>`) and
 * resolves each name; an unresolvable name is dropped with a warning and the
 * card survives. The plain JSON door carries no bytes, so every name is
 * unresolvable there.
 */
const MEDIA_SIDES = ['front', 'back'];
export const CARD_MEDIA_KINDS = ['image', 'audio'];

/**
 * Take out the cards a missing file left with a blank side, and return them.
 * `files`: what arrived, by name; null for a file that carries none. A covered
 * part of a picture stays: whoever stores it says what a missing picture means.
 */
export function dropBlankCards(nodes, files, warnings) {
    const dropped = [];
    const walk = (list) => list.forEach(n => {
        const whole = n.flashcards.filter(c => c.covers || MEDIA_SIDES.every(s => c[s] || c.media?.[s]?.some(m => files?.has(m.name))));
        dropped.push(...n.flashcards.filter(c => !whole.includes(c)));
        n.flashcards = whole;
        walk(n.children);
    });
    walk(nodes);
    if (dropped.length) warnings.push(`${dropped.length} card(s) were left out: one side is only a picture or a sound, and that file did not come along.`);
    return dropped;
}

function normalizeCardMedia(raw, where, warnings) {
    if (raw == null) return null;
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        warnings.add(`Ignored the media of a card at ${where}: it must be an object with "front" and/or "back" lists.`);
        return null;
    }
    const out = {};
    let any = false;
    for (const side of MEDIA_SIDES) {
        const list = raw[side];
        if (list == null) continue;
        if (!Array.isArray(list)) {
            warnings.add(`Ignored the ${side} media of a card at ${where}: it must be a list.`);
            continue;
        }
        const clean = [];
        for (const m of list) {
            const name = typeof m?.name === 'string' ? m.name.trim() : '';
            if (!name || name.length > LIMITS.mediaName || /[\\/]|\.\./.test(name)) {
                warnings.add(`Dropped a media reference at ${where}: a file is named by a plain file name, nothing else.`);
                continue;
            }
            const kind = typeof m.kind === 'string' && CARD_MEDIA_KINDS.includes(m.kind) ? m.kind : null;
            // `at`: the card line a clip belongs to, so it is drawn beside that
            // line (CardFace). Kept whole or not at all: a cut line matches no
            // line, and the clip would only fall back to the row under the card.
            const at = typeof m.at === 'string' && m.at.trim() && m.at.length <= LIMITS.cardSide ? m.at : null;
            // `say`: the words a recording says (its card's speech mark,
            // server/speechMarks.js), so its button is named by them. Whole or not at all.
            const say = typeof m.say === 'string' && m.say.trim() && m.say.length <= MAX_MARK_TEXT ? m.say.trim() : null;
            // Who made a photo and its licence: it has to travel with the picture.
            const credit = pictureCredit(m.credit);
            clean.push({ name, ...(kind ? { kind } : {}), ...(typeof m.alt === 'string' && m.alt ? { alt: m.alt.slice(0, 500) } : {}), ...(at ? { at } : {}), ...(say ? { say } : {}), ...(credit ? { credit } : {}) });
        }
        if (clean.length) { out[side] = clean; any = true; }
    }
    return any ? out : null;
}

/**
 * The flashcards attached to one topic.
 *
 * Same doctrine as the questions: nothing is truncated, a bad card costs only
 * itself, a note carries none, budgets report once per file. Input is the card
 * row: `front`, `back`, `extra` (answer-side lines), `extra_front`
 * (question-side lines), `media` by file name. Schedule state is the learner's
 * and never travels in a course file, so every card starts new.
 */
function normalizeImportFlashcards(cards, at, warnings, budget, isNote, learningLanguage = '') {
    if (cards == null) return [];
    if (!Array.isArray(cards)) throw new ImportError(`Invalid flashcards at ${at}: must be an array`);
    if (!cards.length) return [];
    if (isNote) {
        warnings.add(`Ignored ${cards.length} flashcard(s) at ${at}: they are on a reference note, and cards belong on the topic it explains.`);
        return [];
    }

    const side = (v) => (typeof v === 'string' ? v.trim() : '');
    const out = [];
    for (const [j, raw] of cards.slice(0, MAX_CARDS_PER_NODE).entries()) {
        const where = `${at}.flashcards[${j}]`;
        if (budget.left <= 0) { budget.exhausted = true; break; }
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            warnings.add(`Dropped a flashcard at ${where}: it is not an object.`);
            continue;
        }
        const front = side(raw.front);
        const back = side(raw.back);
        // A covered part of a picture (server/pictureCovers.js) asks with the
        // picture: its heading and the part's name may both be empty.
        const covers = raw.covers == null ? null : coversFromFile(raw.covers, isValidUuid);
        if (raw.covers != null && !covers) {
            warnings.add(`Dropped a flashcard at ${where}: its "covers" name no part of the picture to ask for.`);
            continue;
        }
        const media = normalizeCardMedia(raw.media, where, warnings);
        // A side may be a picture or a sound alone.
        if (!covers && ((!front && !media?.front) || (!back && !media?.back))) {
            warnings.add(`Dropped a flashcard at ${where}: it needs both a front and a back.`);
            // A plain course file carries no pictures, so this may be a card with one.
            if (typeof raw.uuid === 'string') (budget.blank ??= []).push(raw.uuid);
            continue;
        }
        if (front.length > LIMITS.cardSide || back.length > LIMITS.cardSide) {
            warnings.add(`Dropped "${front.slice(0, 50)}" (${where}): a side is longer than ${LIMITS.cardSide} characters.`);
            continue;
        }
        const extra = side(raw.extra);
        const extraFront = side(raw.extra_front);
        if (extra.length > LIMITS.cardExtra || extraFront.length > LIMITS.cardExtra) {
            warnings.add(`Dropped "${front.slice(0, 50)}" (${where}): its supporting lines are longer than ${LIMITS.cardExtra} characters.`);
            continue;
        }
        const card = { front, back, extra: extra || null, extra_front: extraFront || null };
        if (media) card.media = media;
        if (covers) card.covers = covers;
        // What the card says aloud (server/speechMarks.js), checked against its
        // own lines and the language the file says the course teaches.
        if (raw.say != null) {
            if (!Array.isArray(raw.say)) {
                warnings.add(`Ignored the speech marks of a card at ${where}: "say" must be a list.`);
            } else {
                const { marks, dropped } = normalizeSpeechMarks(raw.say, card, learningLanguage);
                if (dropped.length) {
                    budget.marksDropped = (budget.marksDropped || 0) + dropped.length;
                    budget.markReasons ??= new Set();
                    for (const d of dropped) budget.markReasons.add(d.reason);
                }
                if (marks) card.say = marks;
            }
        }
        // A card's uuid is unique across the whole library (the column is
        // UNIQUE), so a repeat is caught across the file, not per topic.
        const uuid = itemUuid(raw.uuid, where, warnings, budget.uuids ??= new Set());
        if (uuid) card.uuid = uuid;
        const model = declaredModel(raw.generated_by, where, warnings);
        if (model) card.generated_by = model;
        out.push(card);
        budget.left--;
        budget.total++;
    }

    if (cards.length > MAX_CARDS_PER_NODE) {
        warnings.add(`A topic at ${at} carried ${cards.length} flashcards — only the first ${MAX_CARDS_PER_NODE} were imported.`);
    }
    if (budget.exhausted && !budget.reported) {
        budget.reported = true;
        warnings.add(`The file holds more than ${MAX_IMPORT_CARDS} flashcards — the rest were ignored.`);
    }
    return out;
}

/**
 * A question's or a card's uuid as the file wrote it: lower-cased when it is a
 * v4 uuid nobody earlier in its scope claimed, otherwise null with a warning —
 * never a dropped item, because a missing id costs only the ability to update
 * that one item in place, and the database mints a fresh one on insert.
 */
function itemUuid(value, where, warnings, seen) {
    if (value == null) return null;
    if (!isValidUuid(value)) {
        warnings.add(`Invalid uuid at ${where} — not a valid v4 uuid, so a new one was minted.`);
        return null;
    }
    const uuid = String(value).toLowerCase();
    if (seen.has(uuid)) {
        warnings.add(`Duplicate uuid at ${where} — an earlier item claimed the same uuid, so this one gets a new one.`);
        return null;
    }
    seen.add(uuid);
    return uuid;
}

/**
 * Which model the FILE says wrote a question or a card, kept as the file's claim:
 * a shared course must not pass a model's work off as its author's. Anything that
 * is not a plain name is ignored with a warning; the item survives.
 */
function declaredModel(value, where, warnings, field = 'generated_by', did = 'wrote the item') {
    if (value == null || value === '') return null;
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name || name.length > LIMITS.modelName) {
        warnings.add(`Ignored the ${field} at ${where} — it must be the name of the model that ${did}.`);
        return null;
    }
    return name;
}

/** The licences a kept photo may carry (server/topicPhotos.js `licenceOf`). */
export const FREE_PHOTO_LICENCE = /^(cc0\b|public domain\b|cc by(-sa)? \d(\.\d)?\b)/i;
export const NOT_FREE = /\b(nc|nd)\b/i;
const MAX_PHOTOS_PER_NODE = 8;

/** An https address on one of `hosts` (compared with any port), whose path
 *  starts with `path` when given, or ''. Too long is refused, never cut. */
function httpsUrl(value, hosts, path = '') {
    try {
        const u = new URL(String(value ?? ''));
        if (u.protocol !== 'https:' || u.username || u.password) return '';
        if (!hosts.includes(u.host) || !u.pathname.startsWith(path)) return '';
        const out = u.toString();
        return out.length <= 600 ? out : '';
    } catch { return ''; }
}

/**
 * A topic's photos from a course file: the examples, and for a photo the
 * credit it was kept under. The credit is the file's claim, read under the
 * same rules the app keeps a photo by: a free licence, a source page on the
 * photo archive, an author unless it is CC0 or public domain. A photo whose
 * credit fails them keeps its example and loses the photo, so the importing
 * library can look for one again.
 */
function normalizeImportPhotos(photos, at, warnings) {
    if (photos == null) return [];
    if (!Array.isArray(photos)) { warnings.add(`The photos at ${at} are not a list — ignored.`); return []; }
    const out = [];
    let dropped = 0;
    const line = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
    for (const p of photos.slice(0, MAX_PHOTOS_PER_NODE)) {
        if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
        // The words reach the course's model and the archive's search, so an
        // address in them goes, as it does from a model's own answer.
        const words = (v, n) => line(typeof v === 'string' ? v.replace(/\b(?:https?|ftp|data|file):\S*/gi, ' ').replace(/\bwww\.\S+/gi, ' ') : v, n);
        const subject = words(p.subject, 160);
        if (!subject) continue;
        // The file's claim of which model wrote the example's words, kept as a claim (courseFiles.js).
        const photo = { subject, search: words(p.search, 160), shows: words(p.shows, 300), answer: words(p.answer, 80) || null, generated_by: declaredModel(p.generated_by, `the photo "${subject}" at ${at}`, warnings), media: null, credit: null };
        // The archive member's name as written (a card's media rule): a
        // plain file name, never collapsed or cut, or no photo.
        const named = typeof p.media === 'string' ? p.media.trim() : '';
        const media = named && named.length <= LIMITS.mediaName && !/[\\/]|\.\./.test(named) ? named : '';
        if (media) {
            const licence = line(p.licence, 80);
            const credit = {
                file_title: line(p.file_title, 300) || null,
                author: line(p.author, 200) || null,
                licence,
                // A link labelled with a licence opens that licence's deed;
                // the source is the file's own page on the archive.
                licence_url: httpsUrl(p.licence_url, ['creativecommons.org']) || null,
                source_url: httpsUrl(p.source_url, ['commons.wikimedia.org'], '/wiki/File:'),
                width: Number.isSafeInteger(p.width) && p.width > 0 ? p.width : null,
                height: Number.isSafeInteger(p.height) && p.height > 0 ? p.height : null,
            };
            const attributed = /^(cc0|public domain)\b/i.test(licence) || !!credit.author;
            if (FREE_PHOTO_LICENCE.test(licence) && !NOT_FREE.test(licence.replace(/-/g, ' ')) && credit.source_url && attributed) {
                photo.media = media;
                photo.credit = credit;
                // The marks on it, held to the shapes the app draws; the
                // file's word on which models placed and checked them is kept as a claim.
                // An empty list is a photo marked with none: no model is asked again.
                const marks = storedMarks(p.marks);
                if (marks) {
                    photo.marks = marks;
                    photo.marked_by = declaredModel(p.marked_by, `the photo "${subject}" at ${at}`, warnings, 'marked_by', 'placed its marks');
                    photo.marks_checked_by = declaredModel(p.marks_checked_by, `the photo "${subject}" at ${at}`, warnings, 'marks_checked_by', 'checked its marks');
                }
            } else dropped++;
        }
        out.push(photo);
    }
    if (photos.length > MAX_PHOTOS_PER_NODE) warnings.add(`A topic at ${at} carried ${photos.length} photos — only the first ${MAX_PHOTOS_PER_NODE} were imported.`);
    if (dropped) warnings.add(`${dropped} photo(s) at ${at} had no free licence or no source on record — imported without the photo.`);
    return out;
}

function normalizeResources(resources, at, warnings) {
    if (resources == null) return [];
    if (!Array.isArray(resources)) throw new ImportError(`Invalid resources at ${at}: must be an array`);

    const out = [];
    for (let j = 0; j < resources.length; j++) {
        const resource = resources[j];
        const where = `${at}.resources[${j}]`;
        if (!resource || typeof resource !== 'object' || Array.isArray(resource)) throw new ImportError(`Invalid resource at ${where}`);
        if (!resource.title || typeof resource.title !== 'string') throw new ImportError(`Invalid resource at ${where}: must have a title`);

        // The link is dropped, never the resource: its title still tells the
        // learner what the author meant them to look at.
        let url = '';
        const checked = sanitizeUrl(resource.url);
        if (checked.ok) url = checked.url;
        else warnings.add(`Dropped unsafe link on "${str(resource.title, 60)}" (${where}): ${checked.reason}.`);

        let type = 'link';
        if (resource.type != null && resource.type !== '') {
            if (VALID_RESOURCE_TYPES.includes(resource.type)) type = resource.type;
            else warnings.add(`Unknown resource type "${resource.type}" at ${where} — imported as a plain link.`);
        }

        let uuid = null;
        if (resource.uuid != null) {
            if (isValidUuid(resource.uuid)) uuid = String(resource.uuid).toLowerCase();
            else warnings.add(`Invalid uuid at ${where} — a new one was minted.`);
        }

        // Only true/1 is completed, as is_note is read: the string "false" is
        // truthy.
        const completed = resource.completed === true || resource.completed === 1 ? 1 : 0;
        const flag = resource.completed;
        if (!completed && flag != null && flag !== false && flag !== 0 && flag !== '') {
            warnings.add(`completed "${String(flag).slice(0, 20)}" at ${where} must be the boolean true or 1 — imported as not completed.`);
        }
        out.push({ title: str(resource.title, LIMITS.title), url, type, completed, uuid });
    }
    return out;
}

/** An Overview at least this long is a READING, not the 2–5 sentence signpost a
 *  new course starts with (typically 150–500 characters). */
export const MATERIAL_MIN_CHARS = 1200;
