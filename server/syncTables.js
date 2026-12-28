// Declares what every table is (its class) and how its rows are named across
// copies of one library: a `uuid` column, or a natural key holding no integer id
// (`settings.key`, `search_providers.id`). tools/sync-identity-gates.mjs fails on
// an unlisted table, a synced table without its uuid column, or a row without a
// uuid.
//
// No database import: database.js reads this while it opens the library, and the
// gates read it without opening one.

import { createHash } from 'node:crypto';

/**
 * The kinds of data, and whether a later sync carries them.
 *   content   rows the learner (or the app for them) writes and edits
 *   history   a record of something that happened: answers, reviews, messages
 *   counter   per-device amounts whose total is the sum of every device's row
 *   settings  the preferences table; which rows travel is settingScope()'s answer
 *   config    which model or search service a job uses (never the credentials)
 *   estimate  a topic's estimate: the sync master folds the history it
 *             receives into it and sends it down; a desktop sends up only
 *             its head-start columns (server/syncMastery.js)
 *   derived   numbers recomputed from history on every device
 *   cache     work that can be done again (some of it costs model money)
 *   index     rebuilt from content on every device
 *   device    this computer's own state: sessions, logs, failures, drafts
 */
export const SYNCED_CLASSES = new Set(['content', 'history', 'counter', 'settings', 'estimate', 'config']);

// `derive`: how a row that existed before it had a uuid is named, so that two
// copies of one library name the same row the same way (see derivedUuid).
//   parents  [column, table] pairs: the parent row's uuid is an input, never its id
//   at       the column holding when the row was written (immutable)
//   kind     further columns that never change after insert
// Order matters: a table comes after every table its parents name, because a
// parent's uuid must exist before a child's can be derived from it.
const D = (parents, at, kind = []) => ({ parents, at, kind });
// `sameAs: [column, table]`: a table with at most one row per row of `table`
// names each row by that row's uuid, which `column` points at. No other copy
// can name it otherwise, so it needs no derived name.

/** @type {Array<[string, { class: string, uuid?: boolean, natural?: string, derive?: ReturnType<typeof D>, sameAs?: [string, string], legacy?: boolean }]>} */
const TABLE_LIST = [
    // The first four carry uuids assigned in database.js; their rows are never
    // derived.
    ['projects', { class: 'content', uuid: true }],
    ['nodes', { class: 'content', uuid: true }],
    ['resources', { class: 'content', uuid: true }],
    ['flashcards', { class: 'content', uuid: true }],
    ['quizzes', { class: 'content', uuid: true, derive: D([['node_id', 'nodes']], 'created_at') }],
    // A topic's lesson as the learner was taught it, part by part, and each
    // part's one earlier version (server/savedLessons.js). The stream's copy of
    // the same parts is `feed_items`, a cache.
    ['lessons', { class: 'content', uuid: true, derive: D([['node_id', 'nodes']], 'created_at', ['part_index']) }],
    // Was a lesson text explained well: one row per text, named by it, so a tap
    // on two copies is one rating (server/lessonRatings.js).
    ['lesson_ratings', { class: 'content', uuid: true, sameAs: ['lesson_id', 'lessons'] }],
    ['documents', { class: 'content', uuid: true, derive: D([['node_id', 'nodes'], ['project_id', 'projects']], 'created_at', ['file_hash']) }],
    ['chat_conversations', { class: 'content', uuid: true, derive: D([['node_id', 'nodes']], 'created_at') }],
    ['media_files', { class: 'content', uuid: true, derive: D([['project_id', 'projects']], 'created_at', ['hash']) }],
    ['node_sources', { class: 'content', uuid: true, derive: D([['node_id', 'nodes'], ['document_id', 'documents']], null, ['page_from', 'page_to', 'char_from', 'char_to']) }],
    ['topic_comparisons', { class: 'content', uuid: true, derive: D([['node_id', 'nodes'], ['compared_id', 'nodes']], null) }],
    // A probe's questions and answers are rewritten while it runs (placement.js).
    ['placement_probes', { class: 'content', uuid: true, derive: D([['project_id', 'projects']], 'created_at') }],
    // A past paper the learner added, and its points table (server/mockExams.js).
    ['exam_papers', { class: 'content', uuid: true, derive: D([['project_id', 'projects']], 'created_at') }],
    ['exam_paper_parts', { class: 'content', uuid: true, derive: D([['paper_id', 'exam_papers']], null, ['question', 'part']) }],
    // A topic's photos and their credit (server/topicPhotos.js).
    ['node_photos', { class: 'content', uuid: true, derive: D([['node_id', 'nodes']], 'created_at', ['position']) }],
    // A model-written instrument version (server/instruments/store.js); its
    // version is the hash of its content, so it names the row with the course.
    ['instruments', { class: 'content', uuid: true, derive: D([['project_id', 'projects']], 'created_at', ['version']) }],

    ['review_log', { class: 'history', uuid: true, derive: D([['card_id', 'flashcards']], 'reviewed_at', ['rating', 'source', 'external_id']) }],
    ['mastery_evidence', { class: 'history', uuid: true, derive: D([['node_id', 'nodes']], 'created_at', ['evidence_type']) }],
    ['quiz_attempts', { class: 'history', uuid: true, derive: D([['quiz_id', 'quizzes']], 'created_at') }],
    ['paper_attempts', { class: 'history', uuid: true, derive: D([['node_id', 'nodes']], 'created_at', ['mode']) }],
    ['question_log', { class: 'history', uuid: true, derive: D([['quiz_id', 'quizzes'], ['node_id', 'nodes']], 'asked_at', ['question_uuid', 'surface']) }],
    ['sitting_reviews', { class: 'history', uuid: true, derive: D([['evidence_id', 'mastery_evidence']], 'created_at') }],
    ['chat_messages', { class: 'history', uuid: true, derive: D([['conversation_id', 'chat_conversations'], ['node_id', 'nodes']], 'created_at', ['role']) }],
    ['chat_attachments', { class: 'history', uuid: true, derive: D([['message_id', 'chat_messages'], ['conversation_id', 'chat_conversations']], 'created_at', ['file_hash', 'name']) }],
    ['chat_photos', { class: 'history', uuid: true, derive: D([['message_id', 'chat_messages'], ['conversation_id', 'chat_conversations']], 'created_at', ['file_hash', 'title']) }],
    // `target_id` is an integer whose table depends on `kind`; the time, kind and
    // source name the edit, and the collision rule separates true twins.
    ['assistant_edits', { class: 'history', uuid: true, derive: D([], 'applied_at', ['kind', 'source']) }],
    ['item_reports', { class: 'history', uuid: true, derive: D([['node_id', 'nodes'], ['project_id', 'projects']], 'created_at', ['kind', 'reason']) }],
    ['mastery_claims', { class: 'history', uuid: true, derive: D([['node_id', 'nodes']], 'created_at', ['source']) }],
    ['answer_attempts', { class: 'history', uuid: true, derive: D([], 'created_at', ['surface', 'attempt_id']) }],
    // Every answer as given (server/answerLog.js).
    ['answer_log', { class: 'history', uuid: true, derive: D([['node_id', 'nodes'], ['evidence_id', 'mastery_evidence']], 'created_at', ['surface', 'attempt_id', 'answer_index']) }],
    // Answers that are not evidence (server/lessonPrompts.js).
    ['pre_questions', { class: 'history', uuid: true, derive: D([['node_id', 'nodes']], 'created_at') }],
    ['explain_backs', { class: 'history', uuid: true, derive: D([['node_id', 'nodes']], 'created_at', ['part_index']) }],
    // One go at a past paper, and the points the learner gave each part.
    ['mock_sittings', { class: 'content', uuid: true, derive: D([['paper_id', 'exam_papers']], 'started_at') }],
    ['mock_part_scores', { class: 'content', uuid: true, derive: D([['sitting_id', 'mock_sittings'], ['part_id', 'exam_paper_parts']], null) }],
    // A card schedule change that is not a review (server/softDelete.js).
    ['schedule_events', { class: 'history', uuid: true, derive: D([['card_id', 'flashcards']], 'created_at', ['kind']) }],

    // A topic's estimate, one row per topic, named by its topic's uuid (the
    // insert trigger in database.js copies it), so every copy names one
    // topic's row the same way however it came to have one. After the
    // history it is folded from: a push sends its evidence first.
    ['node_mastery', { class: 'estimate', uuid: true, sameAs: ['node_id', 'nodes'] }],

    // ---- counters ----------------------------------------------------------------------
    // Keyed by (topic, hour, activity, device): each device adds to its own row.
    ['study_time', { class: 'counter', uuid: true, derive: D([['node_id', 'nodes']], null, ['hour', 'activity', 'device']) }],

    // Named by its key: two devices that set one key set the same row, which a per-row uuid
    // would hide. Project-specific keys are re-keyed by uuid (settingsSchema.js
    // PROJECT_SETTING_PREFIXES).
    ['settings', { class: 'settings', natural: 'key' }],
    ['ai_connections', { class: 'config', uuid: true, derive: D([], 'created_at', ['kind']) }],
    ['ai_job_routes', { class: 'config', uuid: true, derive: D([], null, ['job', 'position']) }],
    // Named by the provider's own id ('wikipedia', or the id in an added manifest).
    ['search_providers', { class: 'config', natural: 'id' }],

    ['feed_items', { class: 'cache' }],
    ['visual_builds', { class: 'cache' }],
    ['widget_builds', { class: 'cache' }],
    ['region_names', { class: 'cache' }],
    ['assistant_checks', { class: 'cache' }],
    // An instrument's check reports: every device runs the checks itself.
    ['instrument_checks', { class: 'cache' }],
    ['document_chunks', { class: 'index' }],
    ['node_embeddings', { class: 'index' }],
    ['documents_fts', { class: 'index' }],
    // The conversations' search index and the messages it has yet to read.
    ['chat_messages_fts', { class: 'index' }],
    ['chat_search_stale', { class: 'index' }],
    ['vec_chunks', { class: 'index' }],
    ['vec_nodes', { class: 'index' }],
    // Where the map drew them: worked out from this device's own vectors.
    ['map_regions', { class: 'index' }],
    ['map_places', { class: 'index' }],
    ['map_state', { class: 'index' }],

    ['activity_log', { class: 'device' }],
    // The screen teacher's past sessions on this computer, with what each cost on its key.
    ['live_sessions', { class: 'device' }],
    ['auth_devices', { class: 'device' }],
    ['auth_sessions', { class: 'device' }],
    ['staged_documents', { class: 'device' }],
    ['page_readings', { class: 'device' }],
    // Where a document's text was read from on the web (passageLinks.js); a
    // copy without it still opens the text at the passage.
    ['document_addresses', { class: 'device' }],
    ['study_time_flushes', { class: 'device' }],
    ['visual_build_failures', { class: 'device' }],
    ['region_name_failures', { class: 'device' }],
    ['ai_job_fallbacks', { class: 'device' }],
    // The AI tasks this process was running (taskStore.js). `device` is a class isSyncedTable()
    // refuses, so its rows never leave this library.
    ['ai_tasks', { class: 'device' }],
    // Which schema steps ran on THIS file (database.js): another copy has its own.
    ['schema_ledger', { class: 'device' }],
    // Which file each installed course came from, and the undo of its last
    // update. Keyed by this library's project id; a sync would have to
    // re-key them by the project's uuid before they could travel.
    ['course_base', { class: 'device' }],
    ['course_upstream', { class: 'device' }],
    // What a stopped creation read, for the run that continues it here.
    ['creation_context', { class: 'device' }],
    // Legacy tables; nothing creates them.
    ['generation_state', { class: 'device', legacy: true }],
    ['resource_cache', { class: 'device', legacy: true }],
    // The change list and what goes with it (server/syncChanges.js); made only
    // when sync is turned on.
    ['sync_changes', { class: 'device' }],
    ['sync_rows', { class: 'device' }],
    ['sync_meta', { class: 'device' }],
    ['sync_quiet', { class: 'device' }],
    // A round's own state (server/syncDevice.js): rows pulled and not yet
    // written, and versions this copy gave up, kept for the learner to open.
    ['sync_inbox', { class: 'device' }],
    ['sync_kept', { class: 'device' }],
    // Which stored files the master holds too, and which stay on this
    // computer (server/syncFiles.js).
    ['sync_files', { class: 'device' }],
    // Files whose last row a sync removed, until they are deleted
    // (server/syncFreed.js).
    ['sync_unnamed', { class: 'device' }],
    // The master's numbered changes and each row's newest number
    // (server/syncMaster.js); made only on the copy that is the master.
    ['sync_log', { class: 'device' }],
    ['sync_heads', { class: 'device' }],
];

export const SYNC_TABLES = Object.freeze(Object.fromEntries(TABLE_LIST));

/** Tables whose rows carry a `uuid` column, parents before children. */
export const UUID_TABLES = TABLE_LIST.filter(([, t]) => t.uuid).map(([name]) => name);

/** The four tables that had a uuid before the rest; their rows were never derived. */
export const FIRST_UUID_TABLES = ['projects', 'nodes', 'resources', 'flashcards'];

/**
 * The tables whose rows are deleted softly: a deleted row keeps its place with
 * `deleted_at` set, and every read goes through `live_<table>`. Parents first.
 */
export const CONTENT_TABLES = ['projects', 'nodes', 'resources', 'flashcards', 'quizzes'];

/** Whether rows of `table` may leave this library. Unknown tables never do. */
export const isSyncedTable = (table) => SYNCED_CLASSES.has(SYNC_TABLES[table]?.class);

/**
 * The tables whose changes the change list records (server/syncChanges.js),
 * parents first. `config` is left out: a library that could re-point another
 * copy's model requests could collect that copy's key, so each copy keeps its
 * own model set-up.
 */
export const TRAVELLING_TABLES = TABLE_LIST
    .filter(([, t]) => ['content', 'history', 'counter', 'settings', 'estimate'].includes(t.class))
    .map(([name]) => name);

/**
 * Which columns change together, per table. A change list line names a row and
 * one group; two copies that changed different groups of one row both keep
 * their change. Columns that must never be written apart share a group (a
 * card's schedule: `stability` and `stability_fast` are one memory state,
 * server/cardWrite.js). Every column not named here is in DEFAULT_GROUP, and
 * the soft-delete mark of a CONTENT_TABLES row is in 'deleted'.
 *
 * `updated_at` is a group of its own ('edited'): it is bumped with most real
 * edits, and also by writes that leave every other column as it was. Left
 * unrecorded, such a bump would never travel and two copies would differ in it
 * for good; in DEFAULT_GROUP it would make a move and a rename collide.
 */
export const CHANGE_GROUPS = Object.freeze({
    projects: { place: ['position'], edited: ['updated_at'] },
    nodes: { place: ['project_id', 'parent_id', 'position'], progress: ['status', 'completed_at'], edited: ['updated_at'] },
    resources: { place: ['node_id', 'position'], progress: ['completed'] },
    flashcards: {
        place: ['node_id'],
        // The drawing with the picture it is true of. An edit of one part writes it to every card of the picture.
        drawing: ['media', 'covers', 'cover_set'],
        schedule: ['difficulty', 'last_reviewed', 'next_review', 'review_count', 'ease_factor', 'last_interval',
            'stability', 'stability_fast', 'fsrs_difficulty', 'state', 'lapses', 'learning_steps'],
    },
    quizzes: { place: ['node_id'] },
    // A head start (mastery.js SEED_COLUMNS) is the one part a desktop sends,
    // a line per kind, so a kind this copy never touched never goes up with it;
    // the rest is the master's fold (server/syncMastery.js).
    node_mastery: {
        transfer: ['transferred_prior', 'transfer_sources', 'transfer_at'],
        placement: ['placement_prior', 'placement_sources', 'placement_at'],
    },
    // The text a rating names is let go of when that text goes (ON DELETE SET
    // NULL): in the rating's own group, that would undo a tap made before it.
    lesson_ratings: { place: ['lesson_id'] },
    chat_conversations: { edited: ['updated_at'] },
});

/**
 * Columns whose change alone is no edit, so it writes no line: this process's
 * own state (`ai_generating`, a topic's unsent chat draft, a file's place in
 * this computer's search index). None of them travels.
 */
export const UNRECORDED_COLUMNS = Object.freeze({
    projects: ['ai_generating'],
    nodes: ['chat_draft'],
    documents: ['embedding_status'],
});

/**
 * Columns that hold another row's id with no foreign key behind them, so the
 * schema does not say they point; the plain id columns a derived name reads
 * (`derive.parents`) are pointers already. A string names the table; `by`
 * names the column whose value picks it (assistantEdits.js, outlineEdits.js).
 */
export const LOOSE_POINTERS = Object.freeze({
    exam_paper_parts: { quiz_id: 'quizzes' },
    review_log: { reclaimed_from: 'flashcards' },
    answer_log: { instrument_id: 'instruments' },
    assistant_edits: {
        target_id: { by: 'kind', tables: { project: 'projects', outline: 'projects', topic: 'nodes', link: 'nodes', attachment: 'chat_attachments', word_list: 'projects' } },
    },
});

export const DEFAULT_GROUP = 'row';
/** The group of a line for a row that is new to the list's last trade, and of a gravestone. */
export const NEW_LINE = 'new';
export const GONE_LINE = 'gone';

/**
 * The group a change to `table.column` is recorded under, or null when the
 * column records nothing (the row's own id and uuid, a settings row's key, an
 * unrecorded column). A uuid that is set or changed is recorded as a new row.
 */
export function changeGroupOf(table, column) {
    if (!TRAVELLING_TABLES.includes(table)) return null;
    if (column === 'id' || column === 'uuid' || (table === 'settings' && column === 'key')) return null;
    if (UNRECORDED_COLUMNS[table]?.includes(column)) return null;
    if (CONTENT_TABLES.includes(table) && (column === 'deleted_at' || column === 'deleted_by')) return 'deleted';
    for (const [group, cols] of Object.entries(CHANGE_GROUPS[table] || {})) {
        if (cols.includes(column)) return group;
    }
    return DEFAULT_GROUP;
}

/** What `study_time.device` holds for time measured here before devices had ids. */
export const LOCAL_DEVICE = 'local';

/**
 * A random RFC 4122 v4 uuid in plain SQL, evaluated per row. Plain SQL so the
 * trigger that uses it works for any build that opens the library, older ones
 * included, with no function the app must register first.
 */
export const UUID_SQL = `lower(
    hex(randomblob(4)) || '-' ||
    hex(randomblob(2)) || '-4' ||
    substr(hex(randomblob(2)), 2) || '-' ||
    substr('89ab', abs(random()) % 4 + 1, 1) ||
    substr(hex(randomblob(2)), 2) || '-' ||
    hex(randomblob(6))
  )`;

// Fixed for good: changing it renames every derived row in every library.
const NAMESPACE = Buffer.from('6f1c2a3e9b7d4e0a8c5f2d1b3a4e5f60', 'hex');

/**
 * RFC 4122 v5 (name-based, SHA-1) uuid of `parts`, a list of strings, numbers
 * and nulls. The same parts give the same uuid on every machine.
 */
export function derivedUuid(parts) {
    const name = JSON.stringify(parts.map(p => (p === undefined ? null : p)));
    const h = createHash('sha1').update(NAMESPACE).update(name, 'utf8').digest();
    h[6] = (h[6] & 0x0f) | 0x50;
    h[8] = (h[8] & 0x3f) | 0x80;
    const x = h.subarray(0, 16).toString('hex');
    return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/**
 * Give every row of `table` that has no uuid a derived one.
 *
 * Inputs: the table's name, each parent's uuid, the row's time and its `kind`
 * columns, never an integer id. Rows with identical inputs are told apart by
 * insertion order: the first takes the plain name, the n-th adds `#n`. A name
 * already taken moves on to the next ordinal, so the UNIQUE index never refuses
 * it.
 *
 * Only rows that predate their table's uuid column are named this way; later
 * rows get a random uuid from the table's trigger.
 *
 * @returns {number} rows named
 */
export function deriveMissingUuids(db, table) {
    const spec = SYNC_TABLES[table]?.derive;
    if (!spec) return 0;
    const parentCols = spec.parents.map(([col, parent], i) =>
        `(SELECT p.uuid FROM ${parent} p WHERE p.id = t.${col}) AS p${i}`);
    const cols = [
        't.rowid AS rid',
        ...parentCols,
        spec.at ? `t.${spec.at} AS at` : 'NULL AS at',
        ...spec.kind.map((k, i) => `t.${k} AS k${i}`),
    ];
    const rows = db.prepare(`SELECT ${cols.join(', ')} FROM ${table} t WHERE t.uuid IS NULL ORDER BY t.rowid`).all();
    if (!rows.length) return 0;
    const taken = db.prepare(`SELECT 1 FROM ${table} WHERE uuid = ?`).pluck();
    const set = db.prepare(`UPDATE ${table} SET uuid = ? WHERE rowid = ?`);
    const seen = new Map();
    for (const r of rows) {
        const parts = [table, ...spec.parents.map((_, i) => r[`p${i}`]), r.at, ...spec.kind.map((_, i) => r[`k${i}`])];
        const base = JSON.stringify(parts);
        let n = seen.get(base) ?? 0;
        let uuid = derivedUuid(n ? [...parts, `#${n}`] : parts);
        while (taken.get(uuid)) { n++; uuid = derivedUuid([...parts, `#${n}`]); }
        seen.set(base, n + 1);
        set.run(uuid, r.rid);
    }
    return rows.length;
}
