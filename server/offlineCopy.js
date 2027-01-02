// What a device takes along to study a course without this computer: the rows
// of that course as they are, table by table. The device runs the same study
// code over them (src/offline/engine/), so nothing is worked out here.
//
// Every table of the library is in COPIED, or in LEFT with why
// (tools/study-engine-gates.mjs): a new table is decided on, never sent or
// forgotten by itself. Rows only: a download changes nothing and asks no model.

import { createHash } from 'node:crypto';
import { aiConfigured } from './ai.js';
import db from './database.js';
import { MEDIA_IN_USE } from './liveMedia.js';
import { offersRemembering } from './rememberOffers.js';
import { PROJECT_SETTING_PREFIXES, settingSpec } from './settingsSchema.js';
import { projectTeaches } from './nodeRole.js';
import { WORK_LEAF } from './today.js';

/**
 * Goes up when a copy made before could not be read as one made now. The tag
 * changes with it, so a device takes the new one the next time it asks.
 */
export const COPY_VERSION = 1;

const TOPICS = 'SELECT id FROM live_nodes WHERE project_id = @project';
const CARDS = `SELECT id FROM live_flashcards WHERE node_id IN (${TOPICS})`;
const OF_TOPIC = `node_id IN (${TOPICS})`;
const OF_CARD = `card_id IN (${CARDS})`;
const LIVE = 'deleted_at IS NULL';
/** How long an answer's own id is sent along (`counted`): past that, the device that gave it has long been told. */
const ANSWER_NAMES_DAYS = 60;

/** Which rows of a table belong to the course. `settings` goes by its key (copiesSetting). */
export const COPIED = Object.freeze({
    projects: `id = @project AND ${LIVE}`,
    nodes: `project_id = @project AND ${LIVE}`,
    resources: `${OF_TOPIC} AND ${LIVE}`,
    flashcards: `${OF_TOPIC} AND ${LIVE}`,
    quizzes: `${OF_TOPIC} AND ${LIVE}`,
    lessons: OF_TOPIC,
    lesson_ratings: OF_TOPIC,
    feed_items: OF_TOPIC,
    topic_comparisons: OF_TOPIC,
    node_photos: OF_TOPIC,
    placement_probes: 'project_id = @project',
    // A review of a card deleted since still counts in the learner's record (pace.js).
    review_log: 'card_id IN (SELECT f.id FROM flashcards f JOIN nodes n ON n.id = f.node_id WHERE n.project_id = @project /* with deleted */)',
    schedule_events: OF_CARD,
    quiz_attempts: `quiz_id IN (SELECT id FROM live_quizzes WHERE ${OF_TOPIC})`,
    question_log: `quiz_id IN (SELECT id FROM live_quizzes WHERE ${OF_TOPIC})`,
    mastery_evidence: OF_TOPIC,
    sitting_reviews: `evidence_id IN (SELECT id FROM mastery_evidence WHERE ${OF_TOPIC})`,
    mastery_claims: OF_TOPIC,
    node_mastery: OF_TOPIC,
    paper_attempts: OF_TOPIC,
    pre_questions: OF_TOPIC,
    explain_backs: OF_TOPIC,
    answer_log: OF_TOPIC,
    // With the words of a card or question deleted since: the report still shows them.
    item_reports: `(project_id = @project OR ${OF_TOPIC})`,
    study_time: OF_TOPIC,
    // What a rating was, for its undo and its card's report (lateRating.js,
    // cardEvidence.js). Of every other answer only its id goes along (`counted`).
    answer_attempts: `surface = 'card_rating' AND subject IN (SELECT 'card|' || uuid || '|' FROM live_flashcards WHERE ${OF_TOPIC})`,
});

/** What a copied table has and the device does not get; it takes the column's default there. */
const LEFT_COLUMNS = Object.freeze({
    projects: ['ai_generating'],
    nodes: ['chat_draft'],
    placement_probes: ['questions', 'answers'],
});
/** A column sent as something else. A head start can come from another course: which topics, without their names (masteryTransfer.js reads those anew). */
const SENT_AS = Object.freeze({
    node_mastery: {
        transfer_sources: `CASE WHEN json_valid(transfer_sources) THEN (
            SELECT json_group_array(json_remove(json(value), '$.title', '$.project_id', '$.project_name', '$.project_color')) FROM json_each(transfer_sources)) END`,
    },
});

/** What stays, and why. A table of the search or of this computer itself (`index` and `device` in syncTables.js) stays without being named. */
export const LEFT = Object.freeze({
    documents: 'the learner\'s files',
    node_sources: 'the learner\'s files',
    media_files: 'files, not rows: `files` of the copy names those the course shows',
    exam_papers: 'practice exams are sat here',
    exam_paper_parts: 'practice exams are sat here',
    mock_sittings: 'practice exams are sat here',
    mock_part_scores: 'practice exams are sat here',
    instruments: 'run with their files',
    instrument_checks: 'run with their files',
    widget_builds: 'made by a model',
    visual_builds: 'made by a model',
    region_names: 'made by a model',
    chat_conversations: 'chats',
    chat_messages: 'chats',
    chat_attachments: 'chats',
    chat_photos: 'chats',
    assistant_edits: 'chats',
    assistant_checks: 'chats',
    search_providers: 'where this computer searches',
    ai_connections: 'model connections and keys',
    ai_job_routes: 'model connections and keys',
});

/** Preferences that stay although the phone's study code reads them, or they are about the screen. */
export const LEFT_SETTINGS = Object.freeze({
    user_profile: 'what the learner wrote about themselves, for the model',
    library_notice_dismissed: 'a folder of this computer',
    app_placement_notice_dismissed: 'of this computer',
    activity_log_enabled: 'of this computer',
    placement_dismissed: 'a placement test needs a model',
    ai_enabled: 'a pasted link is opened, and a lesson written, here',
    photos_looked_for: 'photos are looked for here',
    photos_owed: 'photos are looked for here',
    word_list_pending_: 'a model\'s work still to do',
    time_zone: 'the device has its own',
    paper_vision_model: 'a model reads the paper',
    pdf_recovery_vision_model: 'a model reads the paper',
    node_roles_backfilled: 'a step this library has behind it',
});
/** Kept by the app itself, and read while studying. */
const ALSO = new Set(['first_lesson_read_at', 'study_time_since']);

/** Does this settings row go along? `uuid` is the course's: a row about another course stays. */
export function copiesSetting(key, uuid = '') {
    const spec = settingSpec(key);
    if (!spec || key in LEFT_SETTINGS || spec.prefix in LEFT_SETTINGS) return false;
    if (spec.perProject && PROJECT_SETTING_PREFIXES.some(p => key.startsWith(p)) && key !== spec.prefix + uuid) return false;
    return spec.sensitivity === 'ui' || spec.sensitivity === 'learning' || ALSO.has(key);
}

/**
 * The pictures and sounds the course shows, with their sizes: the device
 * fetches each from /api/media after the text (src/offline/media.ts).
 */
const filesOf = (project) => db.prepare(`WITH ${MEDIA_IN_USE}, shown(hash) AS (
    SELECT hash FROM media_in_use WHERE project_id = @project
    UNION SELECT hash FROM node_photos WHERE ${OF_TOPIC} AND status = 'found')
    SELECT hash, COALESCE(size, 0) FROM media_files WHERE project_id = @project AND hash IN (SELECT hash FROM shown) ORDER BY hash`).raw().all({ project });

const quoted = (name) => `"${name}"`;
let statements = null;
/** Prepared once: the columns of a table do not change while the app runs. */
function reads() {
    if (statements) return statements;
    statements = new Map();
    for (const [table, where] of Object.entries(COPIED)) {
        const columns = db.pragma(`table_info(${quoted(table)})`).map(c => c.name).filter(c => !LEFT_COLUMNS[table]?.includes(c));
        const values = columns.map(c => SENT_AS[table]?.[c] ?? quoted(c)).join();
        statements.set(table, { columns, read: db.prepare(`SELECT ${values} FROM ${quoted(table)} WHERE ${where} ORDER BY rowid`).raw() });
    }
    return statements;
}

/**
 * What the learner is told about a course on a device (src/offline/downloads.ts):
 * the topics it teaches, those of them with all of their lesson (a model writes
 * the rest once it is reached; with none here there is no more to come), and
 * whether it has pictures or sounds (`files` of the copy names them).
 */
function holds(project) {
    const taught = projectTeaches(project) ? db.prepare(`SELECT COUNT(*) AS topics, COALESCE(SUM(EXISTS (
        SELECT 1 FROM lessons l WHERE l.node_id = n.id AND l.superseded_at IS NULL AND l.reported = 0
        GROUP BY l.node_id HAVING COUNT(*) >= COALESCE(MAX(l.part_count), 1))), 0) AS lessons
        FROM live_nodes n WHERE n.project_id = ? AND ${WORK_LEAF}`).get(project) : { topics: 0, lessons: 0 };
    if (!aiConfigured()) taught.lessons = taught.topics;
    const files = db.prepare(`SELECT EXISTS (SELECT 1 FROM node_photos WHERE ${OF_TOPIC} AND status = 'found')
        OR EXISTS (SELECT 1 FROM live_flashcards WHERE ${OF_TOPIC} AND CASE WHEN json_valid(media)
            THEN COALESCE(json_array_length(media, '$.front'), 0) + COALESCE(json_array_length(media, '$.back'), 0) ELSE 0 END > 0)
        OR EXISTS (SELECT 1 FROM live_quizzes q, json_each(CASE WHEN json_valid(q.questions) THEN q.questions ELSE '[]' END) asked
            WHERE q.${OF_TOPIC} AND json_array_length(q.questions, asked.fullkey || '.media') > 0)`).pluck().get({ project });
    return { ...taught, files: !!files };
}

const collect = db.transaction((project) => {
    const course = db.prepare('SELECT id, uuid, name FROM live_projects WHERE id = ?').get(project);
    if (!course) return null;
    const tables = {};
    for (const [table, { columns, read }] of reads()) {
        const rows = read.all({ project });
        if (rows.length) tables[table] = { columns, rows };
    }
    const settings = db.prepare("SELECT key, value FROM settings WHERE key NOT GLOB 'word_list_pending_*' ORDER BY key").raw().all();
    // Untouched, the switch is where this deployment has it (rememberOffers.js), which only the computer knows.
    if (!settings.some(([key]) => key === 'remember_offers')) settings.push(['remember_offers', String(offersRemembering())]);
    tables.settings = { columns: ['key', 'value'], rows: settings.filter(([key]) => copiesSetting(key, course.uuid)) };
    // A deck whose words still wait has no card yet and is a deck all the same (projectSummary.js): that they wait goes along, the words do not.
    const waiting = `word_list_pending_${course.uuid}`;
    if (db.prepare('SELECT 1 FROM settings WHERE key = ?').get(waiting)) tables.settings.rows.push([waiting, '{}']);
    // Numbers over every course are only shown by a device that holds them all:
    // `courses` are those being studied, `library` those the learner's pace is read from.
    const courses = db.prepare("SELECT id FROM live_projects WHERE COALESCE(status, 'active') = 'active' ORDER BY id").pluck().all();
    const library = db.prepare(`SELECT id FROM projects p /* with deleted */ WHERE ${LIVE} OR EXISTS (
        SELECT 1 FROM nodes n JOIN flashcards f ON f.node_id = n.id JOIN review_log r ON r.card_id = f.id WHERE n.project_id = p.id) /* with deleted */ ORDER BY id`).pluck().all();
    // Every answer this library has, by the id its device gave it: which of
    // them this course has in it (src/offline/engine/counted.js). Of any
    // course, for not every answer is kept with the topic it was about. Whole
    // days: a day compares right with both shapes a time is kept in here.
    const counted = db.prepare(`SELECT attempt_id FROM answer_attempts WHERE created_at >= date('now', '-${ANSWER_NAMES_DAYS} days')
        UNION ALL SELECT id FROM study_time_flushes`).pluck().all();
    return { version: COPY_VERSION, course, holds: holds(project), courses, library, tables, files: filesOf(project), counted };
});

/**
 * The copy of one course, and a tag that changes with anything of the course;
 * null when there is no such course. `counted` is not in the tag: an answer that
 * changed nothing here is no reason to fetch the course again.
 */
export function offlineCopy(project) {
    const copy = collect(project);
    if (!copy) return null;
    const { counted: _, ...course } = copy;
    return { copy, tag: `"${createHash('sha256').update(JSON.stringify(course)).digest('base64url')}"`, filesBytes: copy.files.reduce((all, [, size]) => all + size, 0) };
}
