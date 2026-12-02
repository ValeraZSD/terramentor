// Which model call should be told what: one row per call, keyed by the
// `callId` every call passes (generateResponse, streamResponse, structureCall,
// transcribeImageToText, tinyReplyFor and the injected `generate` of the
// creation helpers). Data only, no imports, so the gates read it without a
// library.
//
// A row says what the call is FOR (its family) and, piece by piece, whether
// the call must carry it (true), must not (false), or whether the contract
// does not say (null). The pieces are the ones promptContext.js builds:
//
//   goal        the course goal the learner wrote (projects.description)
//   topic       the topic's title
//   path        the phases and sections above it
//   material    its Overview, subtopics and resources
//   lessons     the lesson parts the learner was taught
//   drills      the drill items in those lessons, prompt and answer
//   passages    the passages from the learner's own files
//   language    a line naming the course's language
//   profile     the About You text
//   notes       the learner's private notes on the topic
//   completed   the topics the learner finished
//   neighbours  the topics around this one
//
// The families, and why each gets what it gets:
//   TEACH       plans, lessons, explanations, the assistant on a topic: the
//               learner's goal, what they were taught, who they are.
//   WRITE-TEST  question, check, quiz, card and exercise writers: the same
//               material, but never the private notes (a learner's notes can
//               be wrong and must not become an answer key) and never the
//               list of finished or neighbouring topics (writers turn filing
//               into questions). The mastery check and placement measure the
//               topic, so the profile stays out of them.
//   VERIFY      a check of an item before a learner sees it: the same text the
//               item's writer read (`verifiedBy` names the pair), never the
//               profile.
//   GRADE       a mark on a learner's answer: small, because it runs on every
//               answer; the item, the answer and the reply language.
//   DRAW        a picture from a brief: the brief stays self-contained, since
//               a drawing is cached and looked up by its kind and brief alone.
//   CREATE      building a course: the goal and the learner's files.
//   UTILITY     one narrow job (a lookup decision, a page reading, a name):
//               only what that job needs.
//
// `numCtx` is the Ollama context step (ollamaContext.js) the whole prompt plus
// its answer room must fit in: the call's own instructions, measured on the
// prompts the app sends, plus the topic context and taught lessons of a long
// topic. `thinking` and `vision` calls get the larger answer room. A row the
// context gate does not drive keeps the step its call needed before.
//
// The code does not meet every row yet. KNOWN_GAPS lists each place it does
// not, with the change that closes it; tools/context-contract-gates.mjs is
// green while every difference is listed and fails when a listed one is gone,
// so the row is deleted in the change that closes it.

const FAMILIES = {
    TEACH: { goal: true, topic: true, path: true, material: true, lessons: true, drills: true, passages: true, language: true, profile: true, notes: true, completed: true, neighbours: true },
    'WRITE-TEST': { goal: true, topic: true, path: true, material: true, lessons: true, drills: true, passages: null, language: true, profile: true, notes: false, completed: false, neighbours: false },
    VERIFY: { goal: false, topic: true, path: true, material: true, lessons: true, drills: true, passages: null, language: true, profile: false, notes: false, completed: false, neighbours: false },
    GRADE: { goal: false, topic: null, path: null, material: false, lessons: false, drills: false, passages: false, language: true, profile: false, notes: false, completed: false, neighbours: false },
    DRAW: { goal: false, topic: null, path: null, material: false, lessons: false, drills: false, passages: false, language: true, profile: false, notes: false, completed: false, neighbours: false },
    CREATE: { goal: true, topic: null, path: null, material: null, lessons: null, drills: null, passages: null, language: true, profile: null, notes: false, completed: null, neighbours: null },
    UTILITY: { goal: null, topic: null, path: null, material: null, lessons: null, drills: null, passages: null, language: null, profile: false, notes: false, completed: null, neighbours: null },
};

export const PIECE_NAMES = Object.freeze(Object.keys(FAMILIES.TEACH));
export const FAMILY_NAMES = Object.freeze(Object.keys(FAMILIES));

const row = (family, at, numCtx, { thinking = false, vision = false, verifiedBy = null, pieces = {}, open = {} } = {}) => Object.freeze({
    family, at, numCtx, thinking, vision, verifiedBy,
    pieces: Object.freeze({ ...FAMILIES[family], ...pieces, ...Object.fromEntries(Object.keys(open).map(k => [k, null])) }),
    // A cell the family asks for that no planned change delivers yet: not
    // checked, and listed so it is decided rather than forgotten.
    open: Object.freeze({ ...open }),
});

const NOT_PLANNED = 'the family asks for it; no change plans it for this call yet';

export const CONTRACT = Object.freeze({
    // ---- building a course ----------------------------------------------------
    'create.identity': row('CREATE', 'projectIdentity.js', 8192),
    'create.shape': row('CREATE', 'courseShape.js', 8192),
    'create.thinking': row('CREATE', 'ai.js streamProjectThinking', 16384, { thinking: true }),
    'create.summary': row('CREATE', 'routes/createProject.js', 8192),
    'create.phases': row('CREATE', 'creationStages.js', 16384),
    'create.sections': row('CREATE', 'creationStages.js', 16384),
    'create.topics_batch': row('CREATE', 'creationStages.js', 16384),
    'create.topics_one': row('CREATE', 'creationStages.js', 16384),
    'create.queries_section': row('CREATE', 'agentic.js', 8192),
    'create.queries_topic': row('CREATE', 'agentic.js', 8192),
    'create.links': row('CREATE', 'agentic.js', 8192),
    'create.search_words': row('UTILITY', 'searchWords.js', 8192),
    'short.write_now': row('CREATE', 'shortCourses.js', 16384),
    'short.build': row('CREATE', 'shortCourses.js', 16384),
    'wordlist.batch': row('CREATE', 'wordListDeck.js', 8192),

    // ---- the feed: plan, lessons, questions, and their checks ---------------
    'feed.outline': row('TEACH', 'feedGen.js', 8192, {
        pieces: { lessons: null, drills: null },
        open: { passages: NOT_PLANNED, completed: NOT_PLANNED },
    }),
    'feed.bank_map': row('UTILITY', 'feedGen.js', 8192),
    'feed.lesson': row('TEACH', 'feedGen.js', 32768, { verifiedBy: 'verify.lesson' }),
    'feed.question': row('WRITE-TEST', 'feedGen.js', 16384, { verifiedBy: 'verify.question' }),
    'feed.explain_back': row('GRADE', 'lessonPrompts.js', 16384, { pieces: { lessons: true, drills: true } }),
    'verify.question': row('VERIFY', 'feedQuality.js verifyQuestion', 16384),
    'verify.lesson': row('VERIFY', 'feedQuality.js auditLesson', 16384),
    // The visual check reads the prose around the block it checks, and only that.
    'verify.visual': row('VERIFY', 'feedQuality.js vetLessonVisuals', 8192, {
        pieces: { topic: null, path: null, material: null, lessons: null, drills: null, language: null },
    }),
    'verify.items': row('VERIFY', 'feedQuality.js checkItemKeys', 8192),
    'verify.items_arbiter': row('VERIFY', 'feedQuality.js checkItemKeys', 8192),
    'verify.card': row('VERIFY', 'assistantChecks.js', 8192),
    'verify.card_arbiter': row('VERIFY', 'assistantChecks.js', 8192),

    // ---- study material ------------------------------------------------------
    'material.check': row('WRITE-TEST', 'studyMaterial.js', 16384, { verifiedBy: 'verify.question', pieces: { profile: false } }),
    'material.cards': row('WRITE-TEST', 'studyMaterial.js', 8192, { verifiedBy: 'verify.items' }),
    // Cards written from the lessons a learner has read: a prompt of its own.
    'material.lesson_cards': row('WRITE-TEST', 'studyMaterial.js', 8192, { verifiedBy: 'verify.items' }),
    'quiz.write': row('WRITE-TEST', 'routes/quizzes.js', 16384, { verifiedBy: 'verify.question', pieces: { profile: false } }),
    'quiz.stream': row('WRITE-TEST', 'routes/quizzes.js', 32768, { thinking: true, verifiedBy: 'verify.question', pieces: { profile: false } }),
    'cards.write': row('WRITE-TEST', 'routes/flashcards.js', 8192, { verifiedBy: 'verify.items' }),
    'cards.stream': row('WRITE-TEST', 'routes/flashcards.js', 16384, { thinking: true, verifiedBy: 'verify.items' }),
    'explain.question': row('TEACH', 'routes/quizzes.js', 16384, {
        open: { passages: NOT_PLANNED, completed: NOT_PLANNED, neighbours: NOT_PLANNED },
    }),
    'explain.selection': row('TEACH', 'routes/quizzes.js', 16384, {
        open: { passages: NOT_PLANNED, neighbours: NOT_PLANNED },
    }),
    'grade.answer': row('GRADE', 'ai.js checkAnswerWithAI', 8192),
    'placement.write': row('WRITE-TEST', 'placement.js', 16384, { verifiedBy: 'verify.question', pieces: { profile: false } }),
    'paper.write': row('WRITE-TEST', 'paper.js', 8192, { verifiedBy: 'verify.question' }),
    'paper.read': row('UTILITY', 'paper.js readSheet', 16384, { vision: true }),
    'paper.grade_page': row('GRADE', 'paper.js gradePage', 16384, { vision: true }),
    'paper.grade_text': row('GRADE', 'paper.js gradeTranscription', 8192),

    // ---- pictures ----------------------------------------------------------------
    'vision.pdf': row('UTILITY', 'pdfRecovery.js', 16384, { vision: true }),
    'vision.describe': row('DRAW', 'mediaDescribe.js', 16384, { vision: true }),
    'visual.author': row('DRAW', 'visualAuthor.js', 16384, { thinking: true }),
    'visual.caption': row('DRAW', 'ai.js captionVisual', 8192),
    'visual.revise': row('DRAW', 'ai.js streamReviseVisualSpec', 8192),
    'visual.repair': row('DRAW', 'ai.js streamRepairVisualSpec', 8192),
    'widget.compile': row('UTILITY', 'widgets.js', 16384, { thinking: true }),

    // ---- small jobs ----------------------------------------------------------------
    'atlas.region_name': row('UTILITY', 'regionNaming.js', 8192, { pieces: { language: true } }),
    'connection.probe': row('UTILITY', 'aiConnections.js', 8192),

    // ---- the assistant -----------------------------------------------------------
    'assistant.answer': row('TEACH', 'chatTurn.js', 32768, { thinking: true }),
    'assistant.native': row('TEACH', 'chatTurn.js', 32768, { thinking: true }),
    'assistant.continue': row('TEACH', 'chatTurn.js', 32768),
    'assistant.lookup_decision': row('UTILITY', 'aiTools.js', 32768),
});

/** Is `id` a call the contract knows? */
export const inContract = (id) => Object.hasOwn(CONTRACT, id);

// The changes that close the known gaps, by the name a KNOWN_GAPS row gives.
export const CHANGES = Object.freeze({
    caps: 'each piece capped with its cut marked; private notes out of question writers and checkers; the profile out of the mastery check and placement',
    goal: 'the course goal reaches teaching and question writing, fenced as scope',
    lessons: 'one lesson reader for every call that should see the lessons',
    source: 'checkers read the text their writer read',
    language: 'a language line on every call',
    assistant: 'the assistant\'s page block within the caps',
});

// Where the code differs from a row today, and the change that closes it.
//   missing       the row asks for the piece and the call does not carry it
//   must-go       the row forbids the piece and the call carries it
//   over-budget   with a very long topic, the prompt does not fit `numCtx`
//   other-source  the call's checker does not read the text its writer read
const gaps = (change, kind, piece, calls) => calls.map(call => Object.freeze({ call, piece, kind, change }));
const otherSource = (call, writers) => writers.map(writer => Object.freeze({ call, piece: null, kind: 'other-source', writer, change: 'source' }));

export const KNOWN_GAPS = Object.freeze([
    ...gaps('goal', 'missing', 'goal', [
        'feed.outline', 'feed.lesson', 'feed.question', 'material.check', 'material.cards', 'material.lesson_cards',
        'quiz.write', 'cards.write', 'explain.question', 'explain.selection', 'placement.write', 'paper.write',
    ]),
    // Calls that do not read the lessons at all.
    ...gaps('lessons', 'missing', 'lessons', ['material.cards', 'cards.write', 'explain.question', 'placement.write', 'paper.write']),
    ...gaps('lessons', 'missing', 'drills', ['material.cards', 'cards.write', 'explain.question', 'placement.write', 'paper.write']),
    // The feed's question on a part with no lesson read yet, and the checker
    // of every writer above that reads no lessons.
    ...gaps('lessons', 'missing', 'lessons', ['feed.question', 'verify.question']),
    ...gaps('lessons', 'missing', 'drills', ['feed.question', 'verify.question']),
    ...gaps('caps', 'must-go', 'notes', [
        'feed.question', 'verify.question', 'material.check', 'material.cards', 'material.lesson_cards',
        'quiz.write', 'cards.write', 'placement.write', 'paper.write',
    ]),
    ...gaps('caps', 'must-go', 'profile', ['material.check', 'quiz.write', 'placement.write']),
    ...gaps('caps', 'over-budget', null, [
        'feed.lesson', 'feed.question', 'material.check', 'material.cards', 'material.lesson_cards', 'quiz.write',
        'cards.write', 'explain.question', 'placement.write', 'paper.write',
    ]),
    ...gaps('language', 'missing', 'language', [
        'grade.answer', 'feed.explain_back', 'paper.grade_text', 'visual.caption', 'visual.revise', 'visual.repair',
        'verify.lesson', 'verify.items', 'verify.items_arbiter', 'verify.card', 'verify.card_arbiter',
    ]),
    ...gaps('source', 'missing', 'path', ['verify.lesson', 'verify.items', 'verify.items_arbiter', 'verify.card', 'verify.card_arbiter']),
    ...gaps('source', 'missing', 'material', ['verify.lesson', 'verify.items', 'verify.items_arbiter', 'verify.card', 'verify.card_arbiter']),
    ...gaps('source', 'missing', 'lessons', ['verify.items', 'verify.items_arbiter', 'verify.card', 'verify.card_arbiter']),
    ...gaps('source', 'missing', 'drills', ['verify.items', 'verify.items_arbiter', 'verify.card', 'verify.card_arbiter']),
    // The question checker does not read the lessons and drills the feed's
    // writer read, and cuts a long Overview before the end the other writers read.
    ...otherSource('verify.question', ['feed.question', 'material.check', 'quiz.write', 'placement.write', 'paper.write']),
    ...otherSource('verify.items', ['material.cards', 'material.lesson_cards', 'cards.write']),
    // The lesson check reads the part, not the Overview and passages it was written from.
    ...otherSource('verify.lesson', ['feed.lesson']),
]);
