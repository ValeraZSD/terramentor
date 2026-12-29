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
// `context` is what the call's topic context may take, in estimated tokens
// (promptContext.js `nodeContext`): `numCtx`, less the answer room, the call's
// own instructions and the taught lessons its prompt carries (each measured
// at its largest in Latin script; taught lessons are held in characters and in
// estimated tokens, ai.js TAUGHT_TEXT_CHARS and TAUGHT_TEXT_TOKENS), with room
// to spare. The topic's lesson parts, where a row asks for them, are a piece
// of that context (promptContext.js `lessonsPiece`). Over it, the pieces give
// way in a fixed order and each cut is marked. The answer check's (`verify.question`) is at
// least every question writer's, so it reads all the material they read.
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

const row = (family, at, numCtx, { thinking = false, vision = false, verifiedBy = null, context = null, pieces = {}, open = {} } = {}) => Object.freeze({
    family, at, numCtx, thinking, vision, verifiedBy, context,
    pieces: Object.freeze({ ...FAMILIES[family], ...pieces, ...Object.fromEntries(Object.keys(open).map(k => [k, null])) }),
    // A cell the family asks for that no planned change delivers yet: not
    // checked, and listed so it is decided rather than forgotten.
    open: Object.freeze({ ...open }),
});

const NOT_PLANNED = 'the family asks for it; no change plans it for this call yet';

export const CONTRACT = Object.freeze({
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
    'short.parts': row('CREATE', 'courseParts.js', 16384),
    'wordlist.choose': row('CREATE', 'wordChoice.js', 8192),
    'wordlist.batch': row('CREATE', 'wordListDeck.js', 8192),
    'deck.choose': row('CREATE', 'deckSubject.js', 8192),
    'deck.batch': row('CREATE', 'deckSubject.js', 8192),

    'feed.outline': row('TEACH', 'feedGen.js', 8192, { context: 3000,
        pieces: { lessons: null, drills: null },
        open: { passages: NOT_PLANNED, completed: NOT_PLANNED },
    }),
    'feed.bank_map': row('UTILITY', 'feedGen.js', 8192),
    // Which part of a lesson shows each photo of a topic learned by sight.
    'feed.photo_parts': row('UTILITY', 'feedGen.js givePhotosParts', 8192),
    'feed.lesson': row('TEACH', 'feedGen.js', 32768, { context: 12000, verifiedBy: 'verify.lesson' }),
    'feed.question': row('WRITE-TEST', 'feedGen.js', 16384, { context: 5000, verifiedBy: 'verify.question' }),
    // The same prompt for a question missed there, asked again in other words.
    'feed.reask': row('WRITE-TEST', 'feedGen.js writeReask', 16384, { context: 5000, verifiedBy: 'verify.question' }),
    'feed.explain_back': row('GRADE', 'lessonPrompts.js', 16384, { pieces: { lessons: true, drills: true } }),
    'verify.question': row('VERIFY', 'feedQuality.js verifyQuestion', 16384, { context: 5000 }),
    // Two questions side by side with their keys, and nothing else.
    'verify.same_point': row('VERIFY', 'feedQuality.js samePoint', 8192, {
        pieces: { topic: null, path: null, material: null, lessons: null, drills: null, language: null },
    }),
    'verify.lesson': row('VERIFY', 'feedQuality.js auditLesson', 16384),
    // The visual check reads the prose around the block it checks, and only that.
    'verify.visual': row('VERIFY', 'feedQuality.js vetLessonVisuals', 8192, {
        pieces: { topic: null, path: null, material: null, lessons: null, drills: null, language: null },
    }),
    // The item and card checks read their writer's material, the lessons and
    // the passages from the learner's files beside the items: the question
    // check's step. The lessons when their writer read them: the check of
    // cards written before any part (material.cards) has none to read, and
    // the gate holds every check to its writer's pieces.
    'verify.items': row('VERIFY', 'feedQuality.js checkItemKeys', 16384, { pieces: { lessons: null, drills: null } }),
    'verify.items_arbiter': row('VERIFY', 'feedQuality.js checkItemKeys', 16384, { pieces: { lessons: null, drills: null } }),
    'verify.card': row('VERIFY', 'assistantChecks.js', 16384),
    'verify.card_arbiter': row('VERIFY', 'assistantChecks.js', 16384),
    'verify.card_open': row('VERIFY', 'assistantChecks.js', 16384),

    'material.check': row('WRITE-TEST', 'studyMaterial.js', 16384, { context: 5000, verifiedBy: 'verify.question', pieces: { profile: false } }),
    // Cards from the outline: written only while no part of the lesson is
    // (a written part makes them lesson cards), so no lessons to read.
    'material.cards': row('WRITE-TEST', 'studyMaterial.js', 8192, { context: 3000, verifiedBy: 'verify.items', pieces: { lessons: null, drills: null } }),
    // Cards written from the lessons a learner has read: a prompt of its own.
    'material.lesson_cards': row('WRITE-TEST', 'studyMaterial.js', 8192, { context: 3000, verifiedBy: 'verify.items' }),
    'quiz.write': row('WRITE-TEST', 'routes/quizzes.js', 16384, { context: 5000, verifiedBy: 'verify.question', pieces: { profile: false } }),
    'quiz.stream': row('WRITE-TEST', 'routes/quizzes.js', 32768, { context: 5000, thinking: true, verifiedBy: 'verify.question', pieces: { profile: false } }),
    'cards.write': row('WRITE-TEST', 'routes/flashcards.js', 8192, { context: 3000, verifiedBy: 'verify.items' }),
    'cards.stream': row('WRITE-TEST', 'routes/flashcards.js', 16384, { context: 3000, thinking: true, verifiedBy: 'verify.items' }),
    'explain.question': row('TEACH', 'routes/quizzes.js', 16384, { context: 5000,
        open: { passages: NOT_PLANNED, completed: NOT_PLANNED, neighbours: NOT_PLANNED },
    }),
    'explain.selection': row('TEACH', 'routes/quizzes.js', 16384, { context: 2000,
        open: { passages: NOT_PLANNED, neighbours: NOT_PLANNED },
    }),
    'grade.answer': row('GRADE', 'ai.js checkAnswerWithAI', 8192),
    'placement.write': row('WRITE-TEST', 'placement.js', 16384, { context: 5000, verifiedBy: 'verify.question', pieces: { profile: false } }),
    'paper.write': row('WRITE-TEST', 'paper.js', 8192, { context: 2000, verifiedBy: 'verify.question' }),
    'paper.read': row('UTILITY', 'paper.js readSheet', 16384, { vision: true }),
    'paper.grade_page': row('GRADE', 'paper.js gradePage', 16384, { vision: true }),
    'paper.grade_text': row('GRADE', 'paper.js gradeTranscription', 8192),

    'vision.pdf': row('UTILITY', 'pdfRecovery.js', 16384, { vision: true }),
    'vision.page': row('UTILITY', 'scannedPages.js', 16384, { vision: true }),
    'vision.describe': row('DRAW', 'mediaDescribe.js', 16384, { vision: true }),
    'visual.author': row('DRAW', 'visualAuthor.js', 16384, { thinking: true }),
    'visual.caption': row('DRAW', 'ai.js captionVisual', 8192),
    'visual.revise': row('DRAW', 'ai.js streamReviseVisualSpec', 8192),
    'visual.repair': row('DRAW', 'ai.js streamRepairVisualSpec', 8192),
    'widget.compile': row('UTILITY', 'widgets.js', 16384, { thinking: true }),
    // Photos for topics learned by sight (topicPhotos.js): the examples a
    // course's topics are shown by, the pick among the archive's search
    // results, and a look at the photo picked.
    'covers.picture_searches': row('UTILITY', 'pictureSearches.js', 8192),
    // The icon and colour the New course form offers, from the title alone.
    'create.look': row('UTILITY', 'courseLook.js', 8192),
    'photos.plan': row('CREATE', 'topicPhotos.js planPhotos', 16384),
    'photos.choose': row('UTILITY', 'topicPhotos.js choosePhotos', 8192),
    'photos.look': row('UTILITY', 'topicPhotos.js lookAtPhoto', 16384, { vision: true }),
    'photos.mark': row('UTILITY', 'photoMarks.js placeMarks', 16384, { vision: true, pieces: { language: true } }),
    'photos.mark_asked': row('UTILITY', 'photoMarks.js markAsked', 16384, { vision: true }),
    'photos.mark_check': row('UTILITY', 'photoMarks.js checkMarks', 16384, { vision: true }),

    'atlas.region_name': row('UTILITY', 'regionNaming.js', 8192, { pieces: { language: true } }),
    'connection.probe': row('UTILITY', 'aiConnections.js', 8192),

    // The builder writes practice for a topic: what a question writer reads.
    'instrument.build': row('WRITE-TEST', 'instruments/builder.js', 32768, { context: 12000, thinking: true, vision: true, pieces: { profile: false } }),
    // The checks of what it built read the item, the brief or the rubric alone.
    'instrument.verify': row('UTILITY', 'instruments/modelChecks.js', 8192, { vision: true }),
    'instrument.verify_blind': row('UTILITY', 'instruments/modelChecks.js', 8192),
    'instrument.brief_check': row('UTILITY', 'instruments/modelChecks.js', 8192),
    'instrument.rubric_review': row('UTILITY', 'instruments/modelChecks.js', 8192),
    'instrument.cross_anchors': row('UTILITY', 'instruments/modelChecks.js', 16384),
    'instrument.grade': row('UTILITY', 'instruments/modelChecks.js', 32768),

    'assistant.answer': row('TEACH', 'chatTurn.js', 32768, { thinking: true }),
    'assistant.native': row('TEACH', 'chatTurn.js', 32768, { thinking: true }),
    'assistant.continue': row('TEACH', 'chatTurn.js', 32768),
    // What the tutor knows of the topic before a spoken talk (server/talk/): read again at every
    // turn of it, so held smaller than a written answer's.
    'talk.start': row('TEACH', 'routes/talk.js', 32768, { context: 6000 }),
    // An answer that claimed a change nobody made, written once more with the facts.
    'assistant.native_again': row('TEACH', 'chatTurn.js', 32768),
    'assistant.again': row('TEACH', 'chatTurn.js', 32768),
    'assistant.lookup_decision': row('UTILITY', 'aiTools.js', 32768),
    // Which refused kinds one sentence offered for About you holds: the
    // sentence alone, never the profile it would join.
    'remember.check': row('UTILITY', 'rememberLine.js', 8192),
    // Whether what the learner typed asks for one change to a setting: their
    // typed words and the change, never a page, a file or an answer.
    'settings.asked': row('UTILITY', 'askedFor.js', 8192),
    // Whether an answer says a setting was changed in a turn that changed none.
    'settings.claimed': row('UTILITY', 'changeClaims.js', 8192),
});

export const inContract = (id) => Object.hasOwn(CONTRACT, id);

// The changes that close the known gaps, by the name a KNOWN_GAPS row gives.
export const CHANGES = Object.freeze({
    assistant: 'the assistant\'s page block within the caps',
});

// Where the code differs from a row today, and the change that closes it.
//   missing       the row asks for the piece and the call does not carry it
//   must-go       the row forbids the piece and the call carries it
//   over-budget   with a very long topic, the prompt does not fit `numCtx`
//   other-source  the call's checker does not read the text its writer read
const gaps = (change, kind, piece, calls) => calls.map(call => Object.freeze({ call, piece, kind, change }));

export const KNOWN_GAPS = Object.freeze([]);
