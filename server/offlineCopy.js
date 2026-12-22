// What a device takes along to study a course without this computer: the rows
// of that course as they are, table by table. The device runs the same study
// code over them (src/offline/engine/), so nothing is worked out here.
//
// Every table of the library is in COPIED, or in LEFT with why
// (tools/study-engine-gates.mjs): a new table is decided on, never sent or
// forgotten by itself. Rows only: a download changes nothing and asks no model.

import { createHash } from 'node:crypto';
import db from './database.js';
import { PROJECT_SETTING_PREFIXES, settingSpec } from './settingsSchema.js';

/** Goes up when a copy made before could not be read as one made now. */
export const COPY_VERSION = 1;

const TOPICS = 'SELECT id FROM live_nodes WHERE project_id = @project';
const CARDS = `SELECT id FROM live_flashcards WHERE node_id IN (${TOPICS})`;
const OF_TOPIC = `node_id IN (${TOPICS})`;
const OF_CARD = `card_id IN (${CARDS})`;
const LIVE = 'deleted_at IS NULL';
/** How long an answer's own id is sent along: past that, the device that gave it has long been told. */
const ANSWER_NAMES_DAYS = 60;

/** Which rows of a table belong to the course. `settings` goes by its key (copiesSetting). */
export const COPIED = Object.freeze({
    projects: `id = @project AND ${LIVE}`,
    nodes: `project_id = @project AND ${LIVE}`,
    resources: `${OF_TOPIC} AND ${LIVE}`,
    flashcards: `${OF_TOPIC} AND ${LIVE}`,
    quizzes: `${OF_TOPIC} AND ${LIVE}`,
    lessons: OF_TOPIC,
    feed_items: OF_TOPIC,
    topic_comparisons: OF_TOPIC,
    node_photos: OF_TOPIC,
    placement_probes: 'project_id = @project',
    review_log: OF_CARD,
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
    item_reports: `(project_id = @project OR ${OF_TOPIC})`,
    study_time: OF_TOPIC,
    study_time_flushes: '1',
    // Named by the device that gave the answer, not by a course: that one is
    // never counted twice. A card's keep what its rating was (cardEvidence.js).
    answer_attempts: `created_at >= datetime('now', '-${ANSWER_NAMES_DAYS} days')
        OR (surface = 'card_rating' AND json_extract(outcome, '$.review') IN (SELECT uuid FROM review_log WHERE ${OF_CARD}))`,
});

/** What a copied table has and the device does not get; it takes the column's default there. */
const LEFT_COLUMNS = Object.freeze({
    projects: ['ai_generating'],
    nodes: ['chat_draft'],
    placement_probes: ['questions', 'answers'],
});
/** A column sent as something else. An answer's outcome repeats what it was about, of any course. */
const SENT_AS = Object.freeze({
    answer_attempts: { outcome: "CASE WHEN surface = 'card_rating' THEN outcome END" },
});

/** What stays, and why. A table of the search or of this computer itself (`index` and `device` in syncTables.js) stays without being named. */
export const LEFT = Object.freeze({
    documents: 'the learner\'s files',
    node_sources: 'the learner\'s files',
    media_files: 'files, not rows',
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
    photos_looked_for: 'photos are looked for here',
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

const collect = db.transaction((project) => {
    const course = db.prepare('SELECT id, uuid, name FROM live_projects WHERE id = ?').get(project);
    if (!course) return null;
    const tables = {};
    for (const [table, { columns, read }] of reads()) {
        const rows = read.all({ project });
        if (rows.length) tables[table] = { columns, rows };
    }
    const settings = db.prepare("SELECT key, value FROM settings WHERE key NOT GLOB 'word_list_pending_*' ORDER BY key").raw().all();
    tables.settings = { columns: ['key', 'value'], rows: settings.filter(([key]) => copiesSetting(key, course.uuid)) };
    // Numbers over every course are only shown by a device that holds them all.
    const courses = db.prepare("SELECT id FROM live_projects WHERE COALESCE(status, 'active') = 'active' ORDER BY id").pluck().all();
    return { version: COPY_VERSION, course, courses, tables };
});

/** The copy of one course, and a tag that changes with anything in it; null when there is no such course. */
export function offlineCopy(project) {
    const copy = collect(project);
    return copy && { copy, tag: `"${createHash('sha256').update(JSON.stringify(copy)).digest('base64url')}"` };
}
