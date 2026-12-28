// server/syncWire.js — what a row of a travelling table looks like between two
// copies of one library, and the checks a row passes before it is written.
//
// The declaration below names, for every table that travels in this protocol,
// every column and what it holds: its kind and limits, which columns point at
// another row (sent as that row's uuid, turned back into this library's number
// on arrival), which JSON or text columns hold row numbers and where, and which
// columns stay on this computer. Nothing outside the declaration is read or
// written by a sync, and integer row ids never cross: tools/sync-wire-gates.mjs
// fails on a travelling column the declaration does not name, and proves on two
// libraries whose row numbers never overlap that no payload carries one.
//
// A row on the wire:  { t: table, k: uuid (a setting: its key), v: { column: value } }
//
// Arriving rows are written by a stranger's build until proven otherwise: each
// is checked on its own (`readRow`), and one that fails is refused with a reason
// from REASONS and its column, never half written; the rest of the batch goes on.
//
// The master's numbering, its rules for two copies that changed one row, and
// the desktop's side of a round are server/syncMaster.js and
// server/syncDevice.js. Not here yet: the plan limit (`over_plan`), card
// schedules checked against their history (the columns are checked one by one
// here), chats, assistant edits and reports.
//
// No database import: the gates and a server both hand in their connection.

import { createHash } from 'node:crypto';
import { CHANGE_GROUPS, LOOSE_POINTERS, TRAVELLING_TABLES } from './syncTables.js';
import { SETTINGS, settingSpec, PROJECT_SETTING_PREFIXES } from './settingsSchema.js';
import { settingTravels } from './extension.js';
import { deviceId, quietly } from './syncChanges.js';
import { STORED_MARK_RULES, storedMarks } from './photoMarkShapes.js';
import { isCatchUpPlan, isDaysOffList } from './daysOffModel.js';

/** The wire's own version, apart from the app's. A changed declaration is a new number. */
export const WIRE_PROTOCOL = 1;

/** Why a row was refused. Fixed: a sender shows each in plain words. */
export const REASONS = Object.freeze([
    'unknown_table',   // not a table this protocol carries
    'unknown_column',  // a column the declaration does not name, or one that stays on its computer
    'bad_value',       // wrong type, too long, out of range, not in its list, unreadable JSON, a broken rule
    'parent_missing',  // it points at a row this library does not have
    'gone',            // its row was removed for good here (the master, P3a)
    'too_far_ahead',   // a time more than CLOCK_SKEW_MS past this computer's clock
    'over_plan',       // past the account's storage (the site, H1)
    'update_needed',   // the sender speaks a protocol this build does not
]);

// scheduleBounds.js CLOCK_SKEW_MS and studyTime.js MAX_ROW_MS, which this
// module cannot import (both open the database); the gate checks they agree.
export const CLOCK_SKEW_MS = 86_400_000;
export const HOUR_MS = 3_600_000;

// Lists owned elsewhere, copied for the same reason; the gate compares each
// with its owner, so a value added there cannot be refused here by surprise.
export const OWNED_LISTS = Object.freeze({
    'mastery.js#VALID_EVIDENCE_TYPES': ['quiz', 'flashcard', 'mastery_check', 'drill', 'paper', 'placement', 'mock'],
    'curriculumSchema.js#VALID_NODE_STATUSES': ['not_started', 'in_progress', 'completed', 'skipped'],
    'projectFields.js#PROJECT_STATUSES': ['active', 'completed', 'archived'],
    'studyTime.js#STUDY_ACTIVITIES': ['reading', 'questions', 'cards', 'checks', 'paper'],
    'answerLog.js#ANSWER_SURFACES': ['feed', 'quiz', 'mastery_check', 'drill', 'mock', 'claim', 'sight', 'paper', 'placement', 'widget'],
    'answerLog.js#VERDICTS': ['right', 'partly', 'wrong', 'unsure', 'not_marked'],
    'instruments/contract.js#KINDS': ['item', 'session'],
    'lessonPrompts.js#PRE_OUTCOMES': ['answered', 'skipped'],
    'lessonRatings.js#LESSON_RATINGS': ['good', 'not_good'],
});
const list = (name) => OWNED_LISTS[name];

// ---- column kinds ----------------------------------------------------------------
// Lengths in characters. A whole document's text is the longest thing a row holds.
const SHORT = 2_000;
const TEXT = 200_000;
const LONG = 4_000_000;
const DOC = 50_000_000;
const INT_MAX = Number.MAX_SAFE_INTEGER;

const text = (max = TEXT) => ({ kind: 'text', max });
const int = (min = 0, max = INT_MAX) => ({ kind: 'int', min, max });
const real = (min = -1e12, max = 1e12) => ({ kind: 'real', min, max });
const flag = () => int(0, 1);
const oneOf = (values) => ({ kind: 'enum', values: [...values] });
/** A lowercase name from a list kept in code (a status, a source): letters, digits, `_`. */
const word = (max = 64) => ({ kind: 'word', max });
/**
 * A time; `future` allows a date ahead (a card due later, a parked card's
 * 9999); `utc` stores it as toISOString writes it, for a column compared
 * with a clock as text.
 */
const time = ({ future = false, utc = false } = {}) => ({ kind: 'time', future, utc });
const day = () => ({ kind: 'day' });
const hour = () => ({ kind: 'hour' });
const hash = () => ({ kind: 'hash' });
/** A uuid that names something other than a row of a travelling table. */
const uuidValue = () => ({ kind: 'uuid' });
/** Which delete took this row with it: 'app', or `<table>:<uuid>` (softDelete.js). */
const deletedBy = () => ({ kind: 'deleted_by' });
/** A pointer at another row: its uuid on the wire. */
const ref = (to) => ({ kind: 'ref', to });
/**
 * A place in another table's numbering ("everything after this row"): on the
 * wire the uuid of the newest row at or before it, which marks the same place
 * in this library.
 */
const mark = (to) => ({ kind: 'mark', to });
/** JSON, its row numbers at `ids` (see `site`), `check` its shape. */
const json = (max, ids = [], check = null) => ({ kind: 'json', max, ids, check });
/** Text holding row numbers in fixed forms (see `form`). */
const coded = (max, forms) => ({ kind: 'coded', max, forms });
/** Never sent and never written by a sync: this computer's own state. */
const local = (why) => ({ kind: 'local', why });
/** A pointer at a cache each copy builds for itself: not sent, null on arrival. */
const dropped = (to, why) => ({ kind: 'dropped', to, why });

/**
 * A place inside JSON that holds a row number. `at` is a path: `$` the value,
 * `.name` a property, `[]` every element, `.*` every property's value.
 *   id(at, to)          the value is `to`'s row number (a number, or digits)
 *   mark(at, to)        a place in `to`'s numbering, as `mark` above
 *   keys(at, to)        the object at `at` is keyed by `to`'s row numbers
 *   forms(at, [...])    the value is text in one of the forms (see `form`)
 *   dropped(at, to)     `to`'s row number, a table this protocol does not
 *                       carry: removed on the wire, refused on arrival
 */
const site = {
    id: (at, to) => ({ at, to, how: 'id' }),
    mark: (at, to) => ({ at, to, how: 'mark' }),
    keys: (at, to) => ({ at, to, how: 'keys' }),
    forms: (at, forms) => ({ at, forms, how: 'forms' }),
    dropped: (at, to) => ({ at, to, how: 'dropped' }),
};

/**
 * A text form holding row numbers: `{table}` a row number of that table,
 * `{table?}` the same or nothing, `{n}` a number that is no row's,
 * `{~table}` a row number of a cache each copy builds itself (left empty on
 * the wire), `{*}` any text without `:` or `|`, `{**}` any text at all.
 * `whole: true` drops the whole value when it holds a `{~table}`: a key that
 * would otherwise read the same for every row. `oneWay: true` is a form the
 * app also writes with the uuid itself: the number becomes the uuid, which
 * stays a uuid on arrival. `orphans: true` is a form whose text must outlive
 * the rows it names (an attempt's name, kept after its probe is retaken): a
 * number naming no row travels as a stand-in uuid (`standIn`), and a uuid
 * naming no row here stays as it is.
 */
const form = (pattern, { whole = false, oneWay = false, orphans = false } = {}) => ({ pattern, whole, oneWay, orphans });
const KEPT = { orphans: true };

// The lesson stream's item keys (feed.js), inside evidence and attempt subjects.
const FEED_KEYS = [
    ['fi-{~feed_items}', { whole: true }], ['saved-{~feed_items}', { whole: true }], ['saved-l{lessons}'],
    ['savedq-{quizzes}-{n}'], ['recall-{nodes}-{quizzes}-{n}'], ['checkpoint-{nodes}'], ['lookback-{projects}'],
    ['fc-{flashcards}'], ['fcnew-{flashcards}'],
];

// ---- shapes a JSON column must have ---------------------------------------------
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isWeekdays = (v) => Array.isArray(v) && v.length <= 7 && v.every(d => Number.isInteger(d) && d >= 0 && d <= 7);
const anyJson = null;
/** A photo's marks as the app draws them (photoMarkShapes.js), every one of them.
 *  It carries the rules it holds them to, so the digest reads them (`specText`). */
const isMarkList = (v) => Array.isArray(v) && storedMarks(v)?.length === v.length;
isMarkList.madeWith = STORED_MARK_RULES;

// ---- the declaration ------------------------------------------------------------

/**
 * Every column of every table this protocol carries. A table's `uuid` (a
 * setting's `key`) is the row's name on the wire (`k`); its integer `id` never
 * travels. `check(row, ctx)` is a rule across columns, run on the row as it
 * will be written (local numbers); it returns an error text or null.
 */
const DECLARATION = {
    projects: {
        name: text(SHORT), description: text(), summary: text(), color: text(32), icon: text(64),
        position: int(-1e9, 1e9),
        ai_generating: local('whether this computer is writing the course right now'),
        start_date: day(), deadline: day(),
        study_days: json(64, [], isWeekdays),
        baseline_schedule: json(LONG, [site.keys('$.nodes', 'nodes')]),
        content_language: text(16), learning_language: text(16),
        created_at: time(), updated_at: time(),
        deadline_fixed: flag(), paused: flag(),
        status: oneOf(list('projectFields.js#PROJECT_STATUSES')),
        search_words: text(SHORT), search_words_by: text(SHORT), search_words_tries: int(0, 1e6),
        version: text(64), kind: word(),
        insights: json(TEXT, [site.id('$.actions[].nodeId', 'nodes')]), insights_generated_at: time(),
        generated_by: json(SHORT, [], isPlainObject),
        creation_pending_links: local('links this computer\'s model still owes the course it is writing'),
        creation_finished: flag(),
        // shortCourses.js: a course made from a chat's attachment names it by number.
        made_from: json(TEXT, [site.dropped('$.attachment', 'chat_attachments')], isPlainObject),
        exam_on_screen: int(0, 1e6), exam_questions: int(0, 1e6), exam_minutes: int(0, 1e6), exam_pass: int(0, 1e6),
        look_back_skipped_at: time(), size_choice: word(), left_out: json(TEXT, [], Array.isArray),
        deleted_at: time(), deleted_by: deletedBy(),
    },
    nodes: {
        project_id: ref('projects'), parent_id: ref('nodes'),
        title: text(SHORT), description: text(), notes: text(),
        status: oneOf(list('curriculumSchema.js#VALID_NODE_STATUSES')),
        is_note: flag(), position: int(-1e9, 1e9),
        scheduled_start: day(), scheduled_end: day(), estimated_weight: real(0, 1e9),
        completed_at: time(), created_at: time(), updated_at: time(),
        chat_draft: local('a message typed here and not sent'),
        generated_by: json(SHORT, [], isPlainObject), role: word(),
        deleted_at: time(), deleted_by: deletedBy(),
    },
    resources: {
        node_id: ref('nodes'), title: text(SHORT), url: text(8_192), type: word(),
        completed: flag(), position: int(-1e9, 1e9),
        generated_by: json(SHORT, [], isPlainObject),
        deleted_at: time(), deleted_by: deletedBy(),
    },
    flashcards: {
        node_id: ref('nodes'), front: text(), back: text(), extra: text(), extra_front: text(),
        media: json(TEXT, [], anyJson), say: json(TEXT, [], anyJson),
        difficulty: int(0, 10), last_reviewed: time(), next_review: time({ future: true, utc: true }),
        review_count: int(0, 1e6), created_at: time(),
        ease_factor: real(0, 100), last_interval: int(0, 1e6),
        stability: real(0, 1e6), stability_fast: real(0, 1e6), fsrs_difficulty: real(0, 11),
        state: int(0, 3), lapses: int(0, 1e6), learning_steps: int(0, 1e3),
        generated_by: json(SHORT, [], isPlainObject),
        origin: word(), term: text(SHORT), photo_uuid: uuidValue(),
        covers: json(TEXT, [], isPlainObject), cover_set: uuidValue(),
        deleted_at: time(), deleted_by: deletedBy(),
    },
    quizzes: {
        node_id: ref('nodes'), title: text(SHORT),
        questions: json(LONG, [site.id('$[].ghostNodeId', 'nodes')], Array.isArray),
        created_at: time(), generated_by: json(SHORT, [], isPlainObject), origin: word(),
        deleted_at: time(), deleted_by: deletedBy(),
    },
    lessons: {
        node_id: ref('nodes'), part_index: int(0, 1e4), part_count: int(0, 1e4), part_title: text(SHORT),
        content: text(LONG), meta: json(TEXT, [site.id('$.sources[].documentId', 'documents')], isPlainObject),
        generated_by: json(SHORT, [], isPlainObject), source_hash: text(128),
        read_at: time(), reported: flag(), created_at: time(), superseded_at: time(),
    },
    lesson_ratings: {
        lesson_id: ref('lessons'), node_id: ref('nodes'), part_index: int(0, 1e4),
        rating: oneOf(list('lessonRatings.js#LESSON_RATINGS')), generated_by: json(SHORT, [], isPlainObject), rated_at: time(),
    },
    documents: {
        node_id: ref('nodes'), project_id: ref('projects'),
        title: text(SHORT), content: text(DOC), file_type: word(), created_at: time(),
        original_filename: text(SHORT), file_hash: hash(), file_size: int(0, 1e12),
        status: word(), error: text(), page_count: int(0, 1e7),
        recovery_status: word(), recovery_meta: json(TEXT, [], isPlainObject),
        embedding_status: local('how far this computer\'s search index has read it'),
        generated_by: json(SHORT, [], isPlainObject), error_key: text(SHORT), error_params: json(TEXT, [], isPlainObject),
    },
    media_files: {
        project_id: ref('projects'), hash: hash(), filename: text(SHORT), mime: text(128), kind: word(),
        size: int(0, 1e12), description: text(), described_by: word(), created_at: time(),
        generated_by: json(SHORT, [], isPlainObject),
    },
    node_sources: {
        node_id: ref('nodes'), document_id: ref('documents'),
        page_from: int(0, 1e7), page_to: int(0, 1e7), char_from: int(0, INT_MAX), char_to: int(0, INT_MAX),
    },
    topic_comparisons: { node_id: ref('nodes'), compared_id: ref('nodes'), position: int(-1e9, 1e9) },
    placement_probes: {
        project_id: ref('projects'), state: word(),
        targets: json(LONG, [site.id('$[].node_id', 'nodes'), site.id('$[].phase_id', 'nodes')], Array.isArray),
        questions: json(LONG, [site.id('$[].node_id', 'nodes')], Array.isArray),
        answers: json(LONG, [], Array.isArray),
        error: text(), created_at: time(), completed_at: time(),
    },
    exam_papers: {
        project_id: ref('projects'), title: text(SHORT), minutes: int(1, 1e6),
        grade_min: real(), grade_max: real(), pass_grade: real(), n_term: real(0, 4),
        paper_document_id: ref('documents'), solution_document_id: ref('documents'),
        created_at: time(), source: word(), pass_right: int(0, 1e6), look_back: flag(),
    },
    exam_paper_parts: {
        paper_id: ref('exam_papers'), position: int(-1e9, 1e9), question: text(64), part: text(64),
        points: int(1, 1e6), node_id: ref('nodes'), item: json(TEXT, [], isPlainObject),
        quiz_id: ref('quizzes'), question_index: int(0, 1e6),
    },
    node_photos: {
        node_id: ref('nodes'), position: int(-1e9, 1e9), subject: text(SHORT), search: text(SHORT), shows: text(SHORT),
        status: oneOf(['pending', 'found', 'none']), hash: hash(), width: int(0, 1e6), height: int(0, 1e6),
        file_title: text(SHORT), author: text(SHORT), licence: text(SHORT), licence_url: text(8_192), source_url: text(8_192),
        checked_by: text(SHORT), generated_by: json(SHORT, [], isPlainObject), created_at: time(), card_made_at: time(),
        answer: text(SHORT), marks: json(SHORT, [], isMarkList), marked_by: json(SHORT, [], isPlainObject),
    },
    instruments: {
        instrument_uuid: uuidValue(), version: text(128), project_id: ref('projects'), node_id: ref('nodes'),
        kind: oneOf(list('instruments/contract.js#KINDS')), manifest: json(TEXT, [], isPlainObject), code: text(LONG),
        built_by: text(SHORT), created_at: time(),
    },
    review_log: {
        card_id: ref('flashcards'), reviewed_at: time(), rating: int(1, 4), state_before: int(0, 3),
        elapsed_days: real(0, 1e7), scheduled_days: real(0, 1e7),
        stability_before: real(0, 1e6), difficulty_before: real(0, 11), stability_after: real(0, 1e6), difficulty_after: real(0, 11),
        stability_fast_before: real(0, 1e6), stability_fast_after: real(0, 1e6),
        source: word(), external_id: text(SHORT), reclaimed_from: ref('flashcards'),
    },
    // The lesson stream's answers name feed_items rows, a cache: those keys are
    // dropped, so another copy cannot tell that one item was already answered;
    // its stream is its own and holds other rows anyway.
    mastery_evidence: {
        node_id: ref('nodes'), evidence_type: oneOf(list('mastery.js#VALID_EVIDENCE_TYPES')),
        score: real(0, 1e6), total: int(1, 1e6), created_at: time(),
        metadata: json(LONG, [
            site.id('$.quiz_id', 'quizzes'), site.id('$.questions[].quizId', 'quizzes'),
            site.id('$.questions[].ghostNodeId', 'nodes'),
            site.mark('$.from', 'review_log'), site.mark('$.through', 'review_log'),
            site.id('$.attemptId', 'paper_attempts'), site.id('$.probeId', 'placement_probes'),
            site.forms('$.items[].k', [form('c{flashcards}')]),
            site.forms('$.voided[].k', [form('c{flashcards}')]),
            site.forms('$.key', FEED_KEYS.map(([p, o]) => form(p, o))),
        ], isPlainObject),
    },
    quiz_attempts: {
        quiz_id: ref('quizzes'), score: int(0, 1e6), total: int(0, 1e6), answers: json(LONG, [], anyJson), created_at: time(),
    },
    paper_attempts: {
        node_id: ref('nodes'),
        feed_item_id: dropped('feed_items', 'the lesson stream item it answered; each copy builds its own stream'),
        mode: word(), image_hash: hash(), transcription: text(), grade: json(TEXT, [], anyJson),
        score: real(0, 1e6), total: int(0, 1e6), graded_by: word(), created_at: time(),
        generated_by: json(SHORT, [], isPlainObject),
    },
    question_log: {
        quiz_id: ref('quizzes'), question_index: int(0, 1e6), node_id: ref('nodes'), surface: word(),
        correct: flag(), asked_at: time(), question_uuid: uuidValue(),
    },
    sitting_reviews: { evidence_id: ref('mastery_evidence'), items: json(LONG, [], anyJson), created_at: time() },
    mastery_claims: {
        node_id: ref('nodes'), source: word(), correct: flag(), question_type: word(), client: text(SHORT),
        mastery_before: real(0, 1), mastery_after: real(0, 1), evidence_mark: mark('mastery_evidence'), created_at: time(),
    },
    answer_attempts: {
        surface: word(), attempt_id: text(256),
        // `subject` names what was answered (mastery.js recordOnce): a quiz, a
        // topic (a drill names it bare), a mock exam's part or finish, a
        // stream card as `kind|key|topic`, or a photo by its uuid, bare
        // (photoPractice.js). It is matched against a retried attempt only,
        // so it outlives what it names (`orphans`).
        outcome: json(TEXT, [
            site.id('$.id', 'quiz_attempts'), site.id('$.evidence_id', 'mastery_evidence'),
            site.id('$.mastery.evidence_id', 'mastery_evidence'),
            site.id('$.claimId', 'mastery_claims'), site.id('$.nodeId', 'nodes'),
        ], anyJson),
        subject: coded(SHORT, [
            form('node:{nodes}', KEPT), form('quiz:{quizzes}', KEPT), form('part:{mock_sittings}:{exam_paper_parts}', KEPT),
            form('finish:{mock_sittings}', KEPT), form('{nodes}', KEPT),
            ...FEED_KEYS.map(([p, o]) => form(`{*}|${p}|{nodes?}`, { ...o, ...KEPT })),
            form('{*}|{**}|{nodes?}', KEPT),
        ]),
        created_at: time(),
    },
    // `item_ref` is the ref a "this is wrong" flag sends (itemReports.js
    // parseRef); `attempt_id` a placement answer's probe and question, or a
    // paper's attempt (by uuid, by number in a row written before it had one).
    answer_log: {
        surface: oneOf(list('answerLog.js#ANSWER_SURFACES')),
        attempt_id: coded(256, [form('probe:{placement_probes}:{n}', KEPT), form('paper:{paper_attempts}', { oneWay: true, ...KEPT })]),
        answer_index: int(0, 1e6), node_id: ref('nodes'),
        item_ref: coded(SHORT, [
            form('fi:{~feed_items}', { whole: true }), form('drill:{nodes}:{**}:c{flashcards}'), form('drill:{nodes}:{**}'),
            form('probe:{placement_probes}:{n}'), form('card:{flashcards}'),
        ]),
        knobs: json(TEXT, [], anyJson), format: word(),
        response: text(), truncated: flag(), verdict: oneOf(list('answerLog.js#VERDICTS')), measures: json(TEXT, [], anyJson),
        latency_ms: int(0, INT_MAX), shown_ms: int(0, INT_MAX), confidence: real(0, 1), help: int(0, 1e6),
        instrument_id: ref('instruments'), facets: json(TEXT, [site.id('$.claimId', 'mastery_claims')], anyJson),
        evidence_id: ref('mastery_evidence'),
        voided_at: time(), day: day(), created_at: time(),
    },
    pre_questions: {
        node_id: ref('nodes'), outcome: oneOf(list('lessonPrompts.js#PRE_OUTCOMES')),
        asked: int(0, 1e6), answered: int(0, 1e6), correct: int(0, 1e6), items: json(LONG, [], Array.isArray), created_at: time(),
    },
    explain_backs: {
        node_id: ref('nodes'), part_index: int(0, 1e4), explanation: text(), verdict: word(), reason: text(),
        generated_by: json(SHORT, [], isPlainObject), created_at: time(), question: text(), follow_ups: json(LONG, [], anyJson),
    },
    mock_sittings: {
        paper_id: ref('exam_papers'), question: text(), time_allowed: int(0, 1e9), elapsed: int(0, 1e9),
        running_since: time(), status: oneOf(['writing', 'marking', 'done']), started_at: time(), finished_at: time(),
    },
    mock_part_scores: {
        sitting_id: ref('mock_sittings'), part_id: ref('exam_paper_parts'), points: real(0, 1e6),
        answer: text(), in_time_answer: text(), in_time_points: real(0, 1e6), later: flag(), timing: json(SHORT, [], isPlainObject),
    },
    schedule_events: {
        card_id: ref('flashcards'), kind: word(), schedule: json(TEXT, [], isPlainObject), review_uuid: uuidValue(), created_at: time(),
    },
    study_time: {
        node_id: ref('nodes'), hour: hour(), activity: oneOf(list('studyTime.js#STUDY_ACTIVITIES')),
        active_ms: int(0, HOUR_MS), device: uuidValue(),
    },
    // The master's fold, sent down (server/syncMastery.js); a desktop sends only
    // the head start. A head start names the topics it came from.
    node_mastery: {
        node_id: ref('nodes'), mastery_score: real(0, 1), total_attempts: int(0, INT_MAX), correct_attempts: int(0, INT_MAX),
        last_updated: time(), created_at: time(),
        transferred_prior: real(0, 1), transfer_sources: json(TEXT, [site.id('$[].node_id', 'nodes')], Array.isArray), transfer_at: time(),
        placement_prior: real(0, 1), placement_sources: json(TEXT, [site.id('$[].via_node_id', 'nodes')], Array.isArray), placement_at: time(),
    },
    settings: { value: text(LONG) },
};

/**
 * Tables that travel but not in this protocol: their text names rows in forms
 * still to be translated (assistant chats and their links, the assistant's
 * edits, "this is wrong" reports and their undo snapshots).
 */
export const LATER_TABLES = Object.freeze({
    chat_conversations: 'chats', chat_messages: 'chats', chat_attachments: 'chats', chat_photos: 'chats',
    assistant_edits: 'assistant edits', item_reports: 'reports',
});

/**
 * The tables in the order a whole library is sent: a row's pointers name rows
 * sent before it. Against the travelling order, paper_attempts moves ahead of
 * mastery_evidence (whose metadata names it), documents ahead of lessons (a
 * lesson part names its sources), mock_sittings ahead of answer_attempts (an
 * exam part's subject names its sitting); nodes go parents first, see
 * `encodeTable`. Courses name topics inside their JSON while topics need their
 * course: those columns follow at the end (`LATE_COLUMNS`).
 */
export const WIRE_TABLES = Object.freeze((() => {
    const order = TRAVELLING_TABLES.filter(t => !LATER_TABLES[t]);
    for (const [move, before] of [['paper_attempts', 'mastery_evidence'], ['documents', 'lessons'], ['mock_sittings', 'answer_attempts']]) {
        order.splice(order.indexOf(move), 1);
        order.splice(order.indexOf(before), 0, move);
    }
    return order;
})());

export const WIRE = Object.freeze(Object.fromEntries(WIRE_TABLES.map(t => [t, Object.freeze(DECLARATION[t])])));

/** The column naming a row on the wire. */
export const keyColumn = (table) => (table === 'settings' ? 'key' : 'uuid');

// ---- the digest ------------------------------------------------------------------

/**
 * A hash of the declaration as data: two builds with one digest read and write
 * the same columns the same way, and send them in the same groups. Recorded per protocol below; the gate fails
 * when the declaration changes and the protocol does not.
 */
export function declarationDigest() {
    const parts = WIRE_TABLES.map(t => `${t}{${Object.keys(WIRE[t]).sort().map(c => `${c}=${specText(WIRE[t][c])}`).join(';')}}`);
    parts.push(`rules ${specText(TABLE_RULES)}`, `settings ${specText(SERVER_SETTING_CHECKS)}`, `groups ${specText(CHANGE_GROUPS)}`);
    return createHash('sha256').update(`protocol ${WIRE_PROTOCOL}\n${parts.join('\n')}`).digest('hex');
}

/**
 * A part of the declaration as the digest reads it. A check is its code and
 * the limits it was made with (`made`): a changed body or limit is a changed
 * declaration.
 */
export function specText(spec) {
    return JSON.stringify(spec, (key, v) => {
        if (key === 'why') return undefined;
        if (typeof v === 'function') {
            const code = createHash('sha256').update(String(v).replace(/\r\n/g, '\n')).digest('hex').slice(0, 16);
            return `fn:${v.name || 'anonymous'}:${code}${v.madeWith ? `:${specText(v.madeWith)}` : ''}`;
        }
        if (v instanceof RegExp) return `re:${v.source}`;
        return v;
    });
}

/**
 * The digest each protocol was released with. Until a build that sends
 * protocol 1 ships, a change to the declaration records its new digest here;
 * after that, it is protocol 2.
 */
export const DECLARATION_DIGESTS = Object.freeze({
    1: 'f8752dbc09ec05f351a9ab9c7f6754074ea221e6e46245adbbd6494431e49ef7',
});

/**
 * Whether a sender speaking `protocol` can be served: this build speaks
 * WIRE_PROTOCOL and the one before. Null when it can; else a refusal whose
 * `side` says who must update.
 */
export function checkProtocol(protocol) {
    if (!Number.isInteger(protocol)) return { reason: 'update_needed', side: 'sender', detail: 'no protocol number' };
    if (protocol > WIRE_PROTOCOL) return { reason: 'update_needed', side: 'receiver', detail: `speaks ${WIRE_PROTOCOL}, sent ${protocol}` };
    if (protocol < WIRE_PROTOCOL - 1) return { reason: 'update_needed', side: 'sender', detail: `speaks ${WIRE_PROTOCOL}, sent ${protocol}` };
    return null;
}

// ---- JSON paths and text forms -----------------------------------------------------

const parsePath = (path) => path.replace(/^\$/, '').match(/\.[^.[]+|\[\]/g) || [];

/** Call `fn(holder, key)` for every place `path` reaches inside `box.$`. */
function eachAt(box, segs, fn, holder = box, key = '$', i = 0) {
    const v = holder[key];
    if (i === segs.length) { fn(holder, key); return; }
    const s = segs[i];
    if (s === '[]') {
        if (Array.isArray(v)) for (let j = 0; j < v.length; j++) eachAt(box, segs, fn, v, j, i + 1);
    } else if (s === '.*') {
        if (isPlainObject(v)) for (const k of Object.keys(v)) eachAt(box, segs, fn, v, k, i + 1);
    } else if (isPlainObject(v) && Object.hasOwn(v, s.slice(1))) {
        eachAt(box, segs, fn, v, s.slice(1), i + 1);
    }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_SRC = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);
/** A row number as JSON may hold it: a positive integer, or its digits. */
const asId = (v) => {
    if (Number.isSafeInteger(v) && v > 0) return v;
    if (typeof v === 'string' && /^[1-9]\d{0,15}$/.test(v)) return Number(v);
    return null;
};

/** A form's parts: literal text and slots `{ kind: 'id'|'n'|'cache'|'any', table }`. */
function compileForm(f) {
    const parts = [];
    let rest = f.pattern;
    while (rest) {
        const m = rest.match(/\{(~?)([a-z_]+|\*\*?)(\??)\}/);
        if (!m) { parts.push(rest); break; }
        if (m.index) parts.push(rest.slice(0, m.index));
        const [, tilde, name, optional] = m;
        parts.push(name === 'n' ? { kind: 'n' } : name === '*' ? { kind: 'any' } : name === '**' ? { kind: 'all' }
            : { kind: tilde ? 'cache' : 'id', table: name, optional: !!optional });
        rest = rest.slice(m.index + m[0].length);
    }
    const slot = (local) => (p) => (typeof p === 'string' ? escapeRe(p)
        : p.kind === 'n' ? '(\\d+)'
            : p.kind === 'any' ? '([^:|]*)'
                : p.kind === 'all' ? '(.*)'
                    : p.kind === 'cache' ? (local ? '(\\d+)' : '()')
                        : local ? `(\\d${p.optional ? '*' : '+'})` : `(${UUID_SRC}${p.optional ? '|' : ''})`);
    return {
        ...f, parts,
        local: new RegExp(`^${parts.map(slot(true)).join('')}$`),
        wire: new RegExp(`^${parts.map(slot(false)).join('')}$`),
    };
}
const compiled = new Map();
const compiledForms = (forms) => {
    if (!compiled.has(forms)) compiled.set(forms, forms.map(compileForm));
    return compiled.get(forms);
};

/** The tables a JSON or text column names (caches aside). */
function namedTables(spec) {
    if (spec.kind === 'json') {
        return spec.ids.filter(site => site.how !== 'dropped').flatMap(site => (site.to ? [site.to]
            : compiledForms(site.forms || []).flatMap(f => f.parts.filter(p => p.kind === 'id').map(p => p.table))));
    }
    if (spec.kind === 'coded') return compiledForms(spec.forms).flatMap(f => f.parts.filter(p => p.kind === 'id').map(p => p.table));
    return [];
}

/**
 * Columns whose JSON or text names a table sent after their own: a whole
 * library sends them once every table is in (`encodeLibrary`).
 */
export const LATE_COLUMNS = Object.freeze(Object.fromEntries(WIRE_TABLES.map(t => [t, Object.entries(WIRE[t])
    .filter(([, spec]) => namedTables(spec).some(to => WIRE_TABLES.indexOf(to) > WIRE_TABLES.indexOf(t)))
    .map(([c]) => c)]).filter(([, cols]) => cols.length)));

// ---- this library's numbers and names ----------------------------------------------

const STATEMENTS = new WeakMap();
/**
 * One prepared statement per connection and SQL text, kept for the
 * connection's life. A round prepares the same few statements for every row,
 * and each new one held its compiled program in native memory until a garbage
 * collection that native memory never prompts: 1.8 GB for a library file of
 * 22,726 cards. Handed out with pluck mode off, which `.pluck()` turns on.
 */
export function cached(db, sql) {
    let m = STATEMENTS.get(db);
    if (!m) STATEMENTS.set(db, m = new Map());
    let s = m.get(sql);
    if (!s) m.set(sql, s = db.prepare(sql));
    return s.reader ? s.pluck(false) : s;
}

/** How many statements a connection holds (the gates watch it stay bounded). */
export const cachedCount = (db) => STATEMENTS.get(db)?.size ?? 0;

/**
 * What a sync needs of one library while it encodes or reads rows: its row
 * numbers by uuid and back (cached; a miss is asked again, since rows arrive),
 * and what encoding had to leave out.
 */
export function wireContext(db, { now = Date.now() } = {}) {
    const toUuid = new Map(), toId = new Map();
    const prep = (sql) => cached(db, sql);
    const tableMap = (m, t) => { if (!m.has(t)) m.set(t, new Map()); return m.get(t); };
    const ctx = {
        db,
        /** This computer's clock, read once: a time past it by more than CLOCK_SKEW_MS is too far ahead. */
        now,
        uuidOf(table, id) {
            const m = tableMap(toUuid, table);
            if (m.has(id)) return m.get(id);
            const u = prep(`SELECT uuid FROM "${table}" WHERE id = ?`).pluck().get(id) ?? null;
            if (u) { m.set(id, u); tableMap(toId, table).set(u, id); }
            return u;
        },
        /** The uuid of the newest row at or before `id`: the same place in another copy's numbering. */
        markOf(table, id) {
            return prep(`SELECT uuid FROM "${table}" WHERE id <= ? AND uuid IS NOT NULL ORDER BY id DESC LIMIT 1`).pluck().get(id) ?? null;
        },
        idOf(table, uuid) {
            const m = tableMap(toId, table);
            if (m.has(uuid)) return m.get(uuid);
            const id = prep(`SELECT id FROM "${table}" WHERE uuid = ?`).pluck().get(uuid) ?? null;
            if (id != null) { m.set(uuid, id); tableMap(toUuid, table).set(id, uuid); }
            return id;
        },
        /** What encoding left out, by place: `{ dropped, dangling }` → Map('table.column path' → count). */
        left: { dropped: new Map(), dangling: new Map() },
        note(kind, place, n = 1) { this.left[kind].set(place, (this.left[kind].get(place) || 0) + n); },
        prep,
    };
    return ctx;
}

// ---- encoding: a local row to the wire ----------------------------------------------

/**
 * One id, local to wire: a uuid, or null when the row is not here. A place
 * mark with no row at or before it (claims.js writes 0 for a topic with no
 * evidence yet) is the place before every row: 0 on the wire too.
 */
function idToWire(ctx, table, id, how) {
    if (id == null) return null;
    return how === 'mark' ? ctx.markOf(table, id) ?? 0 : ctx.uuidOf(table, id);
}

/**
 * A stand-in uuid for a row number that names no row here (a placement probe
 * retaken, a paper attempt deleted) inside text that must keep it: the
 * answers of one gone attempt stay one attempt. Seeded by the sending
 * library's device id, so two copies' gone rows never share one.
 */
function standIn(ctx, table, id) {
    ctx.seed ??= deviceId(ctx.db) ?? 'library';
    const h = createHash('sha256').update(`${ctx.seed}|${table}|${id}`).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * A text value in one of `forms`, local to wire. Returns { value } (value
 * null when it must be left out) or null when no form matches (no id inside).
 */
function formToWire(ctx, forms, value, place) {
    if (typeof value !== 'string') return null;
    for (const f of compiledForms(forms)) {
        const m = f.local.exec(value);
        if (!m) continue;
        let out = '', g = 1, lost = false;
        for (const p of f.parts) {
            if (typeof p === 'string') { out += p; continue; }
            const v = m[g++];
            if (p.kind === 'n' || p.kind === 'any' || p.kind === 'all' || (p.optional && v === '')) { out += v; continue; }
            if (p.kind === 'cache') {
                ctx.note('dropped', place);
                if (f.whole) return { value: null };
                continue;
            }
            let u = ctx.uuidOf(p.table, Number(v));
            if (!u && f.orphans) { ctx.note('dangling', place); u = standIn(ctx, p.table, v); }
            if (!u) { lost = true; break; }
            out += u;
        }
        if (lost) { ctx.note('dangling', place); return { value: null }; }
        return { value: out };
    }
    return null;
}

function jsonToWire(ctx, table, column, spec, raw) {
    if (raw == null || !spec.ids.length) return raw;
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return raw; }
    const box = { $: parsed };
    for (const s of spec.ids) {
        const place = `${table}.${column} ${s.at}`;
        eachAt(box, parsePath(s.at), (holder, key) => {
            const v = holder[key];
            if (v == null) return;
            if (s.how === 'dropped') {
                ctx.note('dropped', place);
                setOrRemove(holder, key, null);
            } else if (s.how === 'keys') {
                if (!isPlainObject(v)) return;
                const pairs = [];
                for (const [k, x] of Object.entries(v)) {
                    const id = asId(k);
                    const u = id == null ? null : ctx.uuidOf(s.to, id);
                    if (u) pairs.push([u, x]); else ctx.note('dangling', place);
                }
                // In uuid order: a copy keeps the keys in its own row numbers'
                // order, and the same map must read the same from every copy.
                holder[key] = Object.fromEntries(pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
            } else if (s.how === 'forms') {
                const r = formToWire(ctx, s.forms, v, place);
                if (r) setOrRemove(holder, key, r.value);
            } else {
                const id = asId(v);
                const u = id == null ? null : idToWire(ctx, s.to, id, s.how);
                if (u == null) ctx.note('dangling', place);
                holder[key] = u;
            }
        });
    }
    return JSON.stringify(box.$);
}

/** A value that must go: a property is removed, an array element becomes null (indexes keep their meaning). */
function setOrRemove(holder, key, value) {
    if (value != null) holder[key] = value;
    else if (Array.isArray(holder)) holder[key] = null;
    else delete holder[key];
}

/**
 * A local row (as SELECT * returns it) as it travels. Pointers become uuids,
 * row numbers inside JSON and text become uuids, cache pointers and this
 * computer's own columns stay behind.
 */
export function encodeRow(ctx, table, row, { only = null, without = null } = {}) {
    const decl = WIRE[table];
    if (!decl) throw new Error(`${table} does not travel in protocol ${WIRE_PROTOCOL}`);
    const k = row[keyColumn(table)];
    const v = {};
    for (const [c, spec] of Object.entries(decl)) {
        if ((only && !only.includes(c)) || without?.includes(c)) continue;
        const x = row[c];
        switch (spec.kind) {
            case 'local': continue;
            case 'dropped': if (x != null) ctx.note('dropped', `${table}.${c}`); continue;
            case 'ref': case 'mark': {
                const u = x == null ? null : idToWire(ctx, spec.to, x, spec.kind === 'mark' ? 'mark' : 'id');
                if (x != null && u == null) ctx.note('dangling', `${table}.${c}`);
                v[c] = u;
                break;
            }
            case 'json': v[c] = jsonToWire(ctx, table, c, spec, x); break;
            case 'coded': {
                const r = formToWire(ctx, spec.forms, x, `${table}.${c}`);
                v[c] = r ? r.value : x;
                break;
            }
            default: v[c] = x;
        }
    }
    return { t: table, k, v };
}

/** Rows and bytes one read of a table holds at most (a single larger row is read alone). */
export const PAGE_ROWS = 2_000;
export const PAGE_BYTES = 16 * 1_048_576;

/**
 * Every row of `table` on the wire, in an order a receiver can write: nodes
 * parents first. Iterates, so a large library is never held in memory.
 * `how` passes to `encodeRow` (`only`/`without` a list of columns).
 */
export function* encodeTable(ctx, table, how = {}) {
    const db = ctx.db;
    if (table === 'settings') {
        for (const row of db.prepare('SELECT key, value FROM settings ORDER BY key').iterate()) {
            if (!settingTravels(row.key)) continue;
            const w = settingToWire(ctx, row);
            if (w) yield w;
        }
        return;
    }
    // A page of row names with their sizes, then the rows themselves in reads
    // of at most PAGE_BYTES: a page of whole documents could outgrow the heap.
    // Collected, not iterated: a lookup needs the connection an open iterator
    // would hold. Deleted rows travel too (their delete marks are columns).
    const size = schemaOf(db, table).wide.map(c => `COALESCE(octet_length(t."${c}"), 0)`).join(' + ') || '0';
    const keys = table === 'nodes'
        ? `WITH RECURSIVE depth(id, d) AS (
             SELECT id, 0 FROM nodes /* with deleted */ WHERE parent_id IS NULL OR parent_id NOT IN (SELECT id FROM nodes /* with deleted */)
             UNION ALL SELECT t.id, depth.d + 1 FROM nodes /* with deleted */ t JOIN depth ON t.parent_id = depth.id)
           SELECT t.rowid AS r, ${size} AS s FROM nodes /* with deleted */ t JOIN depth ON depth.id = t.id WHERE t.uuid IS NOT NULL ORDER BY depth.d, t.id`
        : `SELECT t.rowid AS r, ${size} AS s FROM "${table}" t WHERE t.uuid IS NOT NULL ORDER BY t.rowid`;
    const page = db.prepare(`${keys} LIMIT ? OFFSET ?`);
    const read = db.prepare(`SELECT t.* FROM json_each(?) j JOIN "${table}" t ON t.rowid = j.value ORDER BY j.key`);
    let sent = 0;
    for (let off = 0; ; off += PAGE_ROWS) {
        const named = page.all(PAGE_ROWS, off);
        for (let i = 0; i < named.length;) {
            const ids = [];
            for (let bytes = 0; i < named.length && (!ids.length || bytes + named[i].s <= PAGE_BYTES); i++) {
                ids.push(named[i].r);
                bytes += named[i].s;
            }
            for (const r of read.all(JSON.stringify(ids))) { sent++; yield encodeRow(ctx, table, r, how); }
        }
        if (named.length < PAGE_ROWS) break;
    }
    // Topics in a cycle (a broken library) are reached from no root: they
    // stay home, counted.
    if (table === 'nodes') {
        const cycled = db.prepare('SELECT COUNT(*) FROM nodes /* with deleted */ WHERE uuid IS NOT NULL').pluck().get() - sent;
        if (cycled > 0) ctx.note('dangling', 'nodes.parent_id (in a cycle)', cycled);
    }
}

/**
 * Every travelling row of the library, parents before the rows that point at
 * them. The columns that name a later table follow in a last pass, for every
 * row, empty or not: an empty one empties a copy that had a value.
 */
export function* encodeLibrary(ctx) {
    for (const t of WIRE_TABLES) yield* encodeTable(ctx, t, { without: LATE_COLUMNS[t] });
    for (const [t, cols] of Object.entries(LATE_COLUMNS)) yield* encodeTable(ctx, t, { only: cols });
}

/**
 * The row of `table` named `key` (a uuid; a setting's key) as it travels, or
 * null when this library has no such row or it does not travel.
 */
export function encodeByKey(ctx, table, key) {
    if (table === 'settings') {
        const row = ctx.prep('SELECT key, value FROM settings WHERE key = ?').get(key);
        return row && settingTravels(row.key) ? settingToWire(ctx, row) : null;
    }
    const row = ctx.prep(`SELECT * FROM "${table}" WHERE uuid = ?`).get(key);
    return row ? encodeRow(ctx, table, row) : null;
}

// A per-course setting is keyed by the course's uuid (projectSettings.js), so
// its key travels as it is; one keyed by a number is left behind.
function settingToWire(ctx, row) {
    const prefix = PROJECT_SETTING_PREFIXES.find(p => row.key.startsWith(p) && row.key.length > p.length);
    if (prefix && !isUuid(row.key.slice(prefix.length))) { ctx.note('dangling', `settings.${prefix}`); return null; }
    return { t: 'settings', k: row.key, v: { value: row.value } };
}

// ---- reading: a wire row checked and turned local ------------------------------------

class Refusal extends Error {
    constructor(reason, column, detail) {
        super(detail);
        this.reason = reason;
        this.column = column ?? null;
        this.detail = detail;
    }
}
const refuse = (reason, column, detail) => { throw new Refusal(reason, column, detail); };

// The forms SQLite's date functions read: an offset needs its colon, and
// julianday() reads no offset past 14 hours.
const ISO_TIME = /^\d{4}-\d\d-\d\d[T ]([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,9})?)?(Z|[+-](0\d|1[0-4]):[0-5]\d)?$/;
const DAY = /^\d{4}-\d\d-\d\d$/;
const HOUR = /^\d{4}-\d\d-\d\dT\d\d$/;
const WORD = /^[a-z][a-z0-9_]*$/;
const HASH = /^[0-9a-f]{64}$/;
// eslint-disable-next-line no-control-regex
const NUL = /\u0000/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_JSON_DEPTH = 64;

/** Milliseconds of a stored time: SQLite's 'YYYY-MM-DD HH:MM:SS' is UTC. */
export function timeMs(s) {
    const iso = s.includes('T') ? s : s.replace(' ', 'T');
    return Date.parse(/Z|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
}
const realDay = (s) => {
    const ms = Date.parse(`${s}T00:00:00Z`);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s;
};
/** A time in a form SQLite reads, on a day the calendar has, not before 1970. */
export const readableTime = (x) => typeof x === 'string' && ISO_TIME.test(x) && realDay(x.slice(0, 10)) && timeMs(x) >= 0;

/** Depth and keys a stranger's JSON must keep to. */
function checkJsonTree(v, column, depth = 0) {
    if (depth > MAX_JSON_DEPTH) refuse('bad_value', column, 'JSON nested too deep');
    if (Array.isArray(v)) { for (const x of v) checkJsonTree(x, column, depth + 1); return; }
    if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
            if (FORBIDDEN_KEYS.has(k)) refuse('bad_value', column, `JSON key ${k}`);
            checkJsonTree(x, column, depth + 1);
        }
    }
}

/** One value of a declared column, wire to local; throws a Refusal. */
function readValue(ctx, table, column, spec, x) {
    if (x === null) return null;
    const bad = (detail) => refuse('bad_value', column, detail);
    switch (spec.kind) {
        case 'text': case 'coded': {
            if (typeof x !== 'string') bad('not text');
            if (x.length > spec.max) bad(`longer than ${spec.max}`);
            if (NUL.test(x)) bad('holds a NUL');
            if (spec.kind === 'coded') return codedToLocal(ctx, column, spec, x);
            return x;
        }
        case 'word':
            if (typeof x !== 'string' || x.length > spec.max || !WORD.test(x)) bad('not a name from a list');
            return x;
        case 'enum':
            if (!spec.values.includes(x)) bad('not in its list');
            return x;
        case 'int':
            if (!Number.isSafeInteger(x) || x < spec.min || x > spec.max) bad(`not a whole number from ${spec.min} to ${spec.max}`);
            return x;
        case 'real':
            if (typeof x !== 'number' || !Number.isFinite(x) || x < spec.min || x > spec.max) bad(`not a number from ${spec.min} to ${spec.max}`);
            return x;
        case 'time': {
            if (!readableTime(x)) bad('not a time');
            const ms = timeMs(x);
            if (!spec.future && ms > ctx.now + CLOCK_SKEW_MS) refuse('too_far_ahead', column, x);
            return spec.utc ? new Date(ms).toISOString() : x;
        }
        case 'day':
            if (typeof x !== 'string' || !DAY.test(x) || !realDay(x)) bad('not a day');
            return x;
        case 'hour': {
            if (typeof x !== 'string' || !HOUR.test(x) || !realDay(x.slice(0, 10)) || Number(x.slice(11)) > 23) bad('not an hour');
            if (Date.parse(`${x}:00:00Z`) > ctx.now + CLOCK_SKEW_MS) refuse('too_far_ahead', column, x);
            return x;
        }
        case 'hash':
            if (typeof x !== 'string' || !HASH.test(x)) bad('not a SHA-256');
            return x;
        case 'uuid':
            if (!isUuid(x)) bad('not a lowercase uuid');
            return x;
        case 'deleted_by': {
            if (x === 'app') return x;
            const [t, u, ...more] = typeof x === 'string' ? x.split(':') : [];
            if (more.length || !TRAVELLING_TABLES.includes(t) || !isUuid(u)) bad('not a delete mark');
            return x;
        }
        case 'ref': case 'mark': {
            if (spec.kind === 'mark' && x === 0) return 0;
            if (!isUuid(x)) bad('a pointer is a uuid');
            const id = ctx.idOf(spec.to, x);
            if (id == null) refuse('parent_missing', column, `${spec.to} ${x}`);
            return id;
        }
        case 'json': return jsonToLocal(ctx, table, column, spec, x);
        default: return bad('not a column that travels');
    }
}

/** The slots of form `f` that hold a row number in `m` (a match of its local pattern). */
const rowNumbersIn = (f, m) => f.parts.filter(p => typeof p !== 'string')
    .some((p, i) => (p.kind === 'id' || p.kind === 'cache') && m[i + 1] !== '');

function codedToLocal(ctx, column, spec, x) {
    const forms = compiledForms(spec.forms);
    // A row number on the wire is an old or broken sender's: refused, never
    // read as this library's number.
    for (const f of forms) {
        const m = f.local.exec(x);
        if (m && rowNumbersIn(f, m)) refuse('bad_value', column, 'a row number where a uuid belongs');
    }
    for (const f of forms) {
        const m = f.wire.exec(x);
        if (!m) continue;
        if (f.oneWay) return x;
        let out = '', g = 1;
        for (const p of f.parts) {
            if (typeof p === 'string') { out += p; continue; }
            const v = m[g++];
            if (p.kind !== 'id' || v === '') { out += v; continue; }
            const id = ctx.idOf(p.table, v);
            if (id == null && f.orphans) { out += v; continue; }
            if (id == null) refuse('parent_missing', column, `${p.table} ${v}`);
            out += id;
        }
        return out;
    }
    return x;
}

function jsonToLocal(ctx, table, column, spec, x) {
    if (typeof x !== 'string') refuse('bad_value', column, 'JSON travels as text');
    if (x.length > spec.max) refuse('bad_value', column, `longer than ${spec.max}`);
    let parsed;
    try { parsed = JSON.parse(x); } catch { refuse('bad_value', column, 'not JSON'); }
    checkJsonTree(parsed, column);
    if (spec.check && !spec.check(parsed)) refuse('bad_value', column, 'not the shape this column holds');
    if (!spec.ids.length) return x;
    const box = { $: parsed };
    for (const s of spec.ids) {
        eachAt(box, parsePath(s.at), (holder, key) => {
            const v = holder[key];
            if (v == null) return;
            if (s.how === 'dropped') refuse('bad_value', column, `${s.at} names a ${s.to} row, which does not travel`);
            if (s.how === 'keys') {
                if (!isPlainObject(v)) refuse('bad_value', column, `${s.at} is not an object`);
                const next = {};
                for (const [k, val] of Object.entries(v)) {
                    if (!isUuid(k)) refuse('bad_value', column, `${s.at} is keyed by uuids`);
                    const id = ctx.idOf(s.to, k);
                    if (id == null) refuse('parent_missing', column, `${s.to} ${k}`);
                    next[id] = val;
                }
                holder[key] = next;
            } else if (s.how === 'forms') {
                if (typeof v !== 'string') return;
                holder[key] = codedToLocal(ctx, column, { forms: s.forms }, v);
            } else {
                if (s.how === 'mark' && v === 0) return;
                if (!isUuid(v)) refuse('bad_value', column, `${s.at} holds a uuid`);
                const id = ctx.idOf(s.to, v);
                if (id == null) refuse('parent_missing', column, `${s.to} ${v}`);
                holder[key] = id;
            }
        });
    }
    return JSON.stringify(box.$);
}

// The schema's view of a table, cached per connection: which columns must
// hold a value when a row is new.
const schemaCache = new WeakMap();
function schemaOf(db, table) {
    if (!schemaCache.has(db)) schemaCache.set(db, new Map());
    const m = schemaCache.get(db);
    if (!m.has(table)) {
        const cols = db.prepare(`PRAGMA table_info("${table}")`).all();
        m.set(table, {
            names: new Set(cols.map(c => c.name)),
            /** Columns that can hold text or bytes of any length: what a row's size is made of. */
            wide: cols.filter(c => !/INT|REAL|FLOA|DOUB|NUM|BOOL/i.test(c.type)).map(c => c.name),
            required: cols.filter(c => c.notnull && c.dflt_value == null && !(c.pk && /INT/i.test(c.type))).map(c => c.name),
            notNull: new Set(cols.filter(c => c.notnull).map(c => c.name)),
        });
    }
    return m.get(table);
}

function readSetting(ctx, w) {
    const key = w.k;
    if (typeof key !== 'string' || key.length > 200 || !/^[A-Za-z0-9_-]+$/.test(key)) refuse('bad_value', 'key', 'not a setting name');
    if (!settingTravels(key)) refuse('unknown_column', 'key', `${key} stays on its computer`);
    const cols = Object.keys(w.v);
    if (cols.length !== 1 || cols[0] !== 'value') refuse('unknown_column', cols.find(c => c !== 'value') ?? 'value', 'a setting carries its value');
    const value = readValue(ctx, 'settings', 'value', WIRE.settings.value, w.v.value);
    if (value == null) refuse('bad_value', 'value', 'a setting has a value');
    const prefix = PROJECT_SETTING_PREFIXES.find(p => key.startsWith(p) && key.length > p.length);
    if (prefix) {
        const u = key.slice(prefix.length);
        if (!isUuid(u)) refuse('bad_value', 'key', 'a course setting is keyed by the course\'s uuid');
        if (ctx.idOf('projects', u) == null) refuse('parent_missing', 'key', `projects ${u}`);
    }
    const spec = settingSpec(key);
    const validate = spec?.validate ?? SERVER_SETTING_CHECKS[prefix ?? key];
    if (!validate) refuse('unknown_column', 'key', `${key} has no check`);
    try {
        const stored = validate(value);
        if (stored !== value) refuse('bad_value', 'value', 'not stored as sent');
    } catch (e) {
        if (e instanceof Refusal) throw e;
        refuse('bad_value', 'value', e?.message || 'refused by its check');
    }
    return { key, value };
}

/** A check that closes over limits carries them, so the digest reads them (`specText`). */
const made = (check, madeWith) => Object.assign(check, { madeWith });
const jsonCheck = (max, pred) => made((value) => {
    if (value.length > max) throw new Error(`longer than ${max}`);
    const parsed = JSON.parse(value);
    checkJsonTree(parsed, 'value');
    if (!pred(parsed)) throw new Error('not the shape this setting holds');
    return value;
}, { max, pred });
const numberIn = (min, max, whole = false) => made((value) => {
    const n = Number(value);
    if (!/^-?\d+(\.\d+)?$/.test(value) || n < min || n > max || (whole && !Number.isInteger(n))) throw new Error(`not a number from ${min} to ${max}`);
    return value;
}, { min, max, whole });
const yesOrNo = (v) => { if (!['0', '1', 'true', 'false'].includes(v)) throw new Error('not a yes or no'); return v; };
/** The check makers, for the gate to prove their limits reach the digest. */
export const CHECK_MAKERS = Object.freeze({ numberIn, jsonCheck });
const isNumbers = (v) => (Array.isArray(v) ? v : isPlainObject(v) ? Object.values(v) : [null]).every(x => typeof x === 'number' && Number.isFinite(x));

/**
 * Library settings the server writes itself (settingsSchema.js marks them
 * `server`, with no validator of their own): the shape each one is written in.
 */
export const SERVER_SETTING_CHECKS = Object.freeze({
    bkt_params: jsonCheck(4_096, isNumbers),
    fsrs_params: jsonCheck(4_096, isNumbers),
    bkt_params_meta: jsonCheck(16_384, isPlainObject),
    fsrs_params_meta: jsonCheck(16_384, isPlainObject),
    days_off: jsonCheck(49_152, isDaysOffList),
    catch_up: jsonCheck(1_024, isCatchUpPlan),
    onboarding_dismissed: yesOrNo,
    first_lesson_read_at: (v) => { if (!readableTime(v)) throw new Error('not a time'); return v; },
    deck_new_per_day_: numberIn(0, 100_000, true),
    teach_topics_: yesOrNo,
    desired_retention_: numberIn(0.5, 0.999),
});

/**
 * Check one wire row against the declaration and this library, and turn it
 * local: pointers and the row numbers inside its JSON and text become this
 * library's. Writes nothing.
 * @returns {{ ok: true, table: string, key: string, existing: number|null, row: Record<string, unknown> }
 *         | { ok: false, table: unknown, key: unknown, reason: string, column: string|null, detail: string }}
 */
export function readRow(ctx, w) {
    const table = w?.t, key = w?.k;
    try {
        if (!isPlainObject(w)) refuse('bad_value', null, 'a row is an object');
        if (typeof table !== 'string' || !Object.hasOwn(WIRE, table)) refuse('unknown_table', null, typeof table === 'string' ? table.slice(0, 64) : typeof table);
        if (!isPlainObject(w.v)) refuse('bad_value', null, 'a row carries its columns');
        for (const extra of Object.keys(w)) if (!['t', 'k', 'v'].includes(extra)) refuse('bad_value', null, `unexpected ${extra.slice(0, 64)}`);
        if (table === 'settings') {
            const s = readSetting(ctx, w);
            const existing = ctx.prep('SELECT 1 FROM settings WHERE key = ?').pluck().get(s.key) ? 1 : null;
            return { ok: true, table, key: s.key, existing, row: { value: s.value } };
        }
        if (!isUuid(key)) refuse('bad_value', 'uuid', 'a row is named by a lowercase uuid');
        const decl = WIRE[table];
        const schema = schemaOf(ctx.db, table);
        const row = {};
        for (const [c, x] of Object.entries(w.v)) {
            const spec = Object.hasOwn(decl, c) ? decl[c] : null;
            if (!spec || spec.kind === 'local' || spec.kind === 'dropped' || !schema.names.has(c)) refuse('unknown_column', c.slice(0, 64), `${table}.${c.slice(0, 64)}`);
            const value = readValue(ctx, table, c, spec, x);
            if (value === null && schema.notNull.has(c)) refuse('bad_value', c, 'cannot be empty');
            row[c] = value;
        }
        // By rowid: some tables have no `id` (study time, topic comparisons, attempts).
        const existing = ctx.prep(`SELECT rowid FROM "${table}" WHERE uuid = ?`).pluck().get(key) ?? null;
        if (existing == null) {
            const missing = schema.required.find(c => c !== 'uuid' && !(c in row));
            if (missing) refuse('bad_value', missing, 'a new row needs it');
        }
        if (TABLE_RULES[table]) {
            // Judged on the row as it will stand: what it holds here, with what was sent over it.
            const before = existing == null ? {} : ctx.prep(`SELECT * FROM "${table}" WHERE uuid = ?`).get(key);
            const rule = TABLE_RULES[table](ctx, { ...before, ...row, uuid: key }, existing);
            if (rule) refuse('bad_value', rule.column, rule.detail);
        }
        return { ok: true, table, key, existing, row };
    } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        return {
            ok: false,
            table: typeof table === 'string' ? table.slice(0, 64) : null,
            key: typeof key === 'string' ? key.slice(0, 200) : null,
            reason: e.reason, column: e.column, detail: String(e.detail ?? '').slice(0, 300),
        };
    }
}

/**
 * Rules across one table's columns, on the row as it will stand once written
 * (the columns it holds here, with the ones sent over them). Each returns
 * `{ column, detail }` or null.
 * Study time: a new row names its device (the schema's default is this
 * computer's own name), and one device adds at most an hour to one clock
 * hour, over every topic and activity, as studyTime.js writes it (time measured
 * twice around a restore has its second part under a name of its own,
 * syncMaster.js `studyDeviceFor`). Topics: a
 * topic's parent is in its course, and a topic is never moved under itself or
 * under a topic below it (a cycle the tree's recursive walks would never leave).
 */
const TABLE_RULES = {
    study_time(ctx, row, existing) {
        if (existing == null && row.device == null) return { column: 'device', detail: 'a new row names its device' };
        if (row.device == null || row.hour == null) return null;
        const others = ctx.prep('SELECT COALESCE(SUM(active_ms), 0) FROM study_time WHERE device = ? AND hour = ? AND uuid IS NOT ?')
            .pluck().get(row.device, row.hour, row.uuid);
        return others + (row.active_ms ?? 0) > HOUR_MS ? { column: 'active_ms', detail: 'more than an hour in one hour for one device' } : null;
    },
    nodes(ctx, row, existing) {
        if (row.parent_id == null) return null;
        const parentCourse = ctx.prep('SELECT project_id FROM nodes /* with deleted */ WHERE id = ?').pluck().get(row.parent_id);
        if (parentCourse !== row.project_id) return { column: 'parent_id', detail: 'a parent in another course' };
        if (existing == null) return null;
        // UNION, not UNION ALL: a cycle already here ends the walk.
        const under = ctx.prep(`WITH RECURSIVE up(id) AS (SELECT ? UNION SELECT n.parent_id FROM nodes /* with deleted */ n JOIN up ON n.id = up.id WHERE n.parent_id IS NOT NULL)
            SELECT 1 FROM up WHERE id = ?`).pluck().get(row.parent_id, row.id);
        return under ? { column: 'parent_id', detail: 'a topic under itself' } : null;
    },
    // An answer counts whole questions, as mastery.js applyAttempt records them:
    // the master folds it into counters every copy holds as whole numbers.
    mastery_evidence(ctx, row) {
        if (row.score == null || row.total == null) return null;
        return Number.isInteger(row.score) && row.score <= row.total ? null : { column: 'score', detail: 'whole questions, at most the total' };
    },
    // One row per topic, named by the topic (syncTables.js `sameAs`).
    node_mastery(ctx, row) {
        const topic = ctx.prep('SELECT uuid FROM nodes /* with deleted */ WHERE id = ?').pluck().get(row.node_id);
        return topic === row.uuid ? null : { column: 'node_id', detail: 'a topic\'s estimate is named by its topic' };
    },
    // One row per lesson text, named by it; a text no longer kept leaves the name.
    lesson_ratings(ctx, row) {
        if (row.lesson_id == null) return null;
        const lesson = ctx.prep('SELECT uuid, node_id FROM lessons WHERE id = ?').get(row.lesson_id);
        if (lesson?.uuid !== row.uuid) return { column: 'lesson_id', detail: 'a rating is named by the lesson part it rates' };
        return lesson.node_id === row.node_id ? null : { column: 'node_id', detail: 'a rating is in its lesson\'s topic' };
    },
};

/** SQLite's codes for a row that breaks a rule of the schema (a unique pair, a CHECK, a foreign key, a type). */
const ROW_FAULTS = /^SQLITE_(CONSTRAINT|MISMATCH|TOOBIG)/;

/**
 * Check and write wire rows into this library in one transaction that records
 * no change (rows a sync writes are not edits). A refused row is left out and
 * named; a row that breaks a rule of the schema itself (a unique pair, a
 * topic deleted here) is refused as `bad_value` with SQLite's code and no
 * column. Any other failure of the write (no room left, a locked or broken
 * file) throws, and the whole batch is rolled back for the caller to send
 * again. A known row has only the columns sent written over; a new one is
 * inserted.
 * @returns {{ written: number, refused: Array<{ table: unknown, key: unknown, reason: string, column: string|null, detail: string }> }}
 */
export function applyRows(db, rows, ctx = wireContext(db)) {
    const refused = [];
    let written = 0;
    const writeOne = db.transaction((r) => writeRow(ctx, r));
    quietly(db, () => {
        for (const w of rows) {
            const r = readRow(ctx, w);
            if (!r.ok) { refused.push(r); continue; }
            try {
                writeOne(r);
                written++;
            } catch (e) {
                // Only a rule of the schema is the row's fault; a full disk, a
                // locked or broken file is this library's, and throws.
                if (!ROW_FAULTS.test(e?.code ?? '')) throw e;
                refused.push({ table: r.table, key: r.key, reason: 'bad_value', column: null, detail: `refused by the schema (${e.code})` });
            }
        }
    });
    return { written, refused };
}

/**
 * Write one row `readRow` passed: a known row has only the columns it carries
 * written over, a new one is inserted. Throws what SQLite throws
 * (`isRowFault` tells a rule of the schema from the library's own trouble).
 * @param {ReturnType<typeof wireContext>} ctx
 * @param {{ table: string, key: string, existing: number|null, row: Record<string, unknown> }} r
 */
export function writeRow(ctx, r) {
    // Sorted: the sender's column order would otherwise make a statement per order.
    const cols = Object.keys(r.row).sort();
    if (r.table === 'settings') {
        ctx.prep('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(r.key, r.row.value);
    } else if (r.existing != null) {
        if (cols.length) {
            ctx.prep(`UPDATE "${r.table}" SET ${cols.map(c => `"${c}" = ?`).join(', ')} WHERE uuid = ?`).run(...cols.map(c => r.row[c]), r.key);
        }
    } else {
        const all = [...cols, 'uuid'];
        ctx.prep(`INSERT INTO "${r.table}" (${all.map(c => `"${c}"`).join(', ')}) VALUES (${all.map(() => '?').join(', ')})`)
            .run(...cols.map(c => r.row[c]), r.key);
    }
}

/** Whether an error SQLite threw is a row breaking a rule of the schema, not the library's own trouble. */
export const isRowFault = (e) => ROW_FAULTS.test(e?.code ?? '');

/** Every pointer the declaration names, for the gate: `table.column` → target table. */
export function declaredPointers() {
    const out = [];
    for (const t of WIRE_TABLES) {
        for (const [c, spec] of Object.entries(WIRE[t])) {
            if (spec.kind === 'ref' || spec.kind === 'mark' || spec.kind === 'dropped') out.push({ table: t, column: c, to: spec.to, kind: spec.kind });
            if (spec.kind === 'json') for (const s of spec.ids) {
                if (s.to) out.push({ table: t, column: c, at: s.at, to: s.to, kind: s.how });
                for (const f of compiledForms(s.forms || [])) for (const p of f.parts) {
                    if (typeof p !== 'string' && p.table) out.push({ table: t, column: c, at: s.at, to: p.table, kind: p.kind });
                }
            }
            if (spec.kind === 'coded') for (const f of compiledForms(spec.forms)) for (const p of f.parts) {
                if (typeof p !== 'string' && p.table) out.push({ table: t, column: c, to: p.table, kind: p.kind });
            }
        }
    }
    return out;
}

export { LOOSE_POINTERS, SETTINGS };
