import type { CardMediaRef } from './components/CardMedia';
import type { ModelIdentity } from './utils/modelNames';
import type { PhotoMark } from './utils/photoMarks';

/** Anki's four card states, which is the vocabulary a deck's owner already
 *  thinks in — and, unlike "0% complete", each is true of a specific card. */
export type DeckCardState = 'new' | 'learning' | 'young' | 'mature';

export interface DeckStage {
    nodeId: number;
    title: string;
    /** False for a deck with decks under it: no new card goes there. */
    leaf: boolean;
    description: string;
    parentTitle: string | null;
    status: 'not_started' | 'in_progress' | 'completed' | 'skipped';
    cards: number;
    seen: number;
    mature: number;
    due: number;
    newCards: number;
    /** This stage's own four-state breakdown. `seen`/`mature` are roll-ups of
     *  it; the breakdown is what a bar can actually be drawn from. */
    states: Record<DeckCardState, number>;
    /** One character per card (`n`/`l`/`y`/`m`) in deck order, present only on
     *  stages small enough to draw a tick per card. Absent means "draw the
     *  stacked bar instead", never "no data". */
    map?: string;
}

export interface DeckData {
    project: { id: number; name: string; color: string; icon: string; kind: string; description: string };
    totals: Record<DeckCardState, number> & { cards: number };
    /** Reviews genuinely owed — never-seen cards are NOT counted here. */
    dueReviews: number;
    /** New cards this deck may still introduce today. */
    newAvailable: number;
    newRemaining: number;
    newPerDay: number;
    /** Cards that can be asked here, due or not. */
    askable: number;
    /** New or due, but the picture or sound they ask with stayed on the computer (a downloaded course). */
    behind: number;
    introducedToday: number;
    reviewed: number;
    /** Studied cards forgotten at least once. Not "retention": true retention
     *  needs a review log, which this app does not keep. */
    lapsed: number;
    seen: number;
    forecast: { days: number[]; beyond: number };
    stages: DeckStage[];
    matureDays: number;
    currentStageId: number | null;
    /** The recall target its cards are scheduled for (`getRetention`), not observed recall. */
    desiredRetention: number;
    /** A deck made from a word list, while words still wait for a meaning
     *  (`words`, not cards yet) or cards for a sentence (`sentences`), or
     *  while its words are still to be chosen (`choosing`). */
    wordList?: { words: number; sentences: number; running: boolean; held: boolean; choosing?: boolean; subject?: boolean; photos?: number; unwritten?: number; modelReady: boolean };
}

/** GET /api/projects/:id/deck/retention-forecast: answers a day each target would ask for. */
export interface RetentionForecast {
    current: number;
    newPerDay: number;
    days: number;
    choices: { retention: number; perDay: number }[];
}

export interface Project {
    id: number;
    /** Portable global identity (RFC-4122 v4). Integer `id` stays the local key;
     *  `uuid` is stable across export / cross-device sync / import. */
    uuid?: string;
    name: string;
    description: string;
    color: string;
    icon: string;
    position: number;
    ai_generating?: number;
    start_date: string | null;
    deadline: string | null;
    /** 1 = the deadline is an exam date marked "cannot move". */
    deadline_fixed?: number;
    study_days: string;
    baseline_schedule: string | null;
    status?: 'active' | 'completed' | 'archived';
    /** WHERE THIS CAME FROM, and nothing else: `deck` means it arrived as an
     *  Anki import. It does not select a screen or a behaviour — what a
     *  project HAS does that (`topic_count`, `card_count`, `teaches`, a
     *  schedule) — because a shape decided by the import door could never be
     *  changed afterwards. See server/nodeRole.js. */
    kind?: 'curriculum' | 'deck';
    /** Declared study language (ISO code from GET /api/languages). '' or absent
     *  = follow the material, which is how every project behaved before the
     *  column existed. Steers AI authoring AND the feed's quality gates. */
    content_language?: string;
    /** The language the course TEACHES, when it teaches one ('' otherwise):
     *  derived at creation (server/learningLanguage.js), never a field.
     *  Courses made before the column also read '', so a reader that must
     *  know (the search links' `taughtLanguage`) applies the rule to the name. */
    learning_language?: string;
    /** What the search links put in front of a topic's title ("Rust",
     *  "pencil drawing"): null = not written yet, '' = nothing to add.
     *  Written once by the model, editable in Edit project (server/searchWords.js). */
    search_words?: string | null;
    /** The model that wrote `search_words`, or 'user'. */
    search_words_by?: string | null;
    /** Titles of the parts of its files the goal did not ask for, as a JSON
     *  array (server/creationStages.js); null when none were left out. */
    left_out?: string | null;
    /** Where a course made from a link, a file or a title came from, as JSON
     *  (server/shortCourses.js), never its text; NULL for every other course.
     *  Its card names the source (`projects/madeFrom.ts`). */
    made_from?: string | null;
    /** A course made from `made_from` while its topics are written in one
     *  call: `building`, then null; `failed` when none were written, so its
     *  card offers Try again (`creationState`, server/projectSummary.js). */
    creation_state?: 'building' | 'failed' | null;
    /** 0 while a course written in phases has not been finished (a run that
     *  stopped can be continued), 1 once it has; NULL for a course no run wrote. */
    creation_finished?: number | null;
    created_at: string;
    updated_at: string;
    node_count?: number;
    completed_count?: number;
    /** Leaves that are things to KNOW rather than slices of an imported deck's
     *  card order (`nodes.role`). Zero means there is no plan to draw. */
    topic_count?: number;
    /** …and how many of those are closed. `completed_count` counts every leaf,
     *  stages included, and is what tools/leaf-invariant.mjs pins. */
    completed_topic_count?: number;
    /** Rows at the top of the course that hold topics; 0 for a course whose
     *  topics all sit at its top (server/projectSummary.js). */
    phase_count?: number;
    /** When a topic was last closed (ISO), null before the first: the Finished
     *  list's date and order. */
    last_done_at?: string | null;
    /** About what its pictures and sounds weigh. */
    files_bytes?: number;
    /** How much of the project is DONE, 0–1: a closed topic counts 1, a topic
     *  whose content is cards counts the share of them met, every topic weighs
     *  the same (`server/progress.js`). This is the ONLY number drawn as a
     *  percentage — the dashboard and pace read the same function. */
    progress_fraction?: number;
    /** May its topics be taught — lessons generated, checkpoints served? Off by
     *  default for an import, on for anything authored here, and the learner's
     *  to change (PUT /api/projects/:id/teaching). */
    teaches?: boolean;
    /** The share of its cards the learner wants to still know when each comes
     *  up (FSRS desired retention); 0.9 unless the course set its own. */
    desired_retention?: number;
    /** Total cards, and how many have ever been studied. Progress is this ratio
     *  for a project that is not being taught: its nodes are never hand-marked
     *  complete, so the leaf-status counters read 0% forever. */
    card_count?: number;
    seen_card_count?: number;
    /** 1 while a word list of it waits for words or meanings: with no card yet
     *  it is a deck all the same (`cardsOrWaiting`). */
    list_waiting?: number;
    schedule?: ScheduleSummary;
    due_flashcard_count?: number;
    insights?: string | null;
    insights_generated_at?: string | null;
}

/** What `PUT /api/projects/:id` takes: the lock is written as a boolean and
 *  read back as 0/1 (`Project.deadline_fixed`). */
export type ProjectUpdate = Omit<Partial<Project>, 'deadline_fixed'> & { deadline_fixed?: boolean };

/** A row of a course's outline (`GET /api/projects/:id/nodes`). It carries no
 *  text: a topic's Overview (a note's Material) and notes are `NodeText`, read
 *  when the topic is opened (`src/utils/nodeText.ts`). */
export interface Node {
    id: number;
    /** The same topic in every copy of the library; `id` is this database's own. */
    uuid?: string;
    project_id: number;
    parent_id: number | null;
    title: string;
    /** The topic had an Overview, Material or notes when the outline was read.
     *  A hint only: the topic panel always reads the text itself. */
    has_text?: boolean;
    status: 'not_started' | 'in_progress' | 'completed' | 'skipped';
    is_note: number;
    /** What this node IS: something to know, or a slice of an imported deck's
     *  card order that holds cards and is never taught, proven or finished
     *  (`server/nodeRole.js`). Absent on rows written before the column. */
    role?: 'topic' | 'pagination';
    /** Cards on this node, and how many have ever been studied. Carried on the
     *  tree payload so the client's rollup can use the same progress rule the
     *  server does (`topicDone` / `server/progress.js`). */
    cards?: number;
    seen?: number;
    /** Of `cards`, those a lesson wrote (server/lessonCards.js): they add no
     *  weight to the topic (`topicWeight`). */
    lesson_cards?: number;
    /** The learner's own answers on this node in the mastery record — a seeded
     *  prior (placement, transfer) has none. With `seen`, what keeps a topic
     *  being worked on from reading "Not started" (`leafStatus`). */
    attempts?: number;
    /** The mastery gate would pass this topic now (server/readyToProve.js
     *  `canProve`): past its end date it says "ready to prove", not
     *  "Overdue" (`isReadyToProve`). False on every section and closed topic. */
    provable?: boolean;
    /** 1 when the topic has something to TEACH (an overview of reading length,
     *  a note child, or a question bank) — such a topic weighs one unit of its
     *  course however many cards it carries. Mirrors `topicWeight` in
     *  server/progress.js. */
    taught?: number;
    /** The seed still standing on this topic (server/headStart.js), or null:
     *  the outline marks a head start the learner's answers have not withdrawn. */
    head_start?: 'placement' | 'transfer' | null;
    position: number;
    scheduled_start: string | null;
    scheduled_end: string | null;
    estimated_weight: number | null;
}

/** A topic's text, which the outline leaves out (`GET /api/nodes/:id/text`). */
export interface NodeText {
    /** The Overview, or a note's Material: public, what the feed teaches. */
    description: string;
    /** The learner's own notes: private. */
    notes: string;
}

/** A row by name only (`GET /api/projects/:id/nodes?shape=titles`): what the
 *  creation screen's tree draws. */
export type NodeTitle = Pick<Node, 'id' | 'parent_id' | 'title' | 'is_note' | 'position'>;

/** What `PUT /api/nodes/:id` takes. */
export type NodeUpdate = Partial<Node & NodeText> & { override?: boolean };

export interface TreeNode extends Node {
    children: TreeNode[];
    depth: number;
    progress?: {
        total: number;
        completed: number;
        percentage: number;
        /** Cards in this subtree and how many are met (notes excluded), so a
         *  section can be counted the way its project is (`countsInCards`). */
        cards?: number;
        seen?: number;
    };
    effectiveStatus?: 'not_started' | 'in_progress' | 'completed' | 'skipped';
    masteryEstimate?: number;
}

export interface Resource {
    id: number;
    /** Portable global identity (RFC-4122 v4); see Project.uuid. */
    uuid?: string;
    node_id: number;
    title: string;
    url: string;
    type: string;
    completed: number;
    position: number;
}

export interface ExportResource {
    /** Portable identity, so a re-import can tell "the same resource" from "another one like it". */
    uuid?: string;
    title: string;
    url?: string;
    type?: string;
    completed?: boolean;
}

export interface ExportNode {
    title: string;
    uuid?: string;
    description?: string;
    notes?: string;
    status?: string;
    is_note?: boolean;
    resources?: ExportResource[];
    children?: ExportNode[];
}

export interface ExportData {
    /**
     * Legacy. A top-level `version: "2.0"` describing the parser, from exports
     * that carried one; nothing reads it and no v1 branch exists, so new
     * exports write none. Still optional here because a user's older file may
     * have one.
     */
    version?: string;
    exported_at: string;
    project: {
        name: string;
        /** Which course this is — stable across machines and re-exports. */
        uuid?: string;
        /** Which EDITION of it, as the author labelled it ("1.2.0", "2026-08"). */
        version?: string;
        description?: string;
        color: string;
        icon: string;
        content_language?: string;
    };
    nodes: ExportNode[];
}

/** What both import endpoints return: the new project, plus any repairs made to the file. */
export type ImportResult = Project & {
    warnings?: string[];
    questionCount?: number;
    cardCount?: number;
    mediaCount?: number;
    /** Set when the file was a whole-library `.studyvault`: the project above is
     *  the first one imported, and these are all of them. */
    library?: boolean;
    imported?: { id: number; name: string; questionCount?: number; cardCount?: number; mediaCount?: number; warnings?: string[] }[];
    /** Projects of a library that could not be imported, and why. */
    failed?: { name: string; error: string; messageKey?: string; params?: Record<string, unknown>; reason?: string }[];
};

/** One item in a course-update preview. */
export interface CourseUpdateItem {
    kind: 'node' | 'question' | 'card' | 'resource';
    label: string;
    where: string | null;
    /** For a changed item: which of its fields the file changes. */
    fields?: string[];
    /** For a changed item: each changed field as the learner reads it now and after (the first 200 items only). */
    diff?: { field: string; from: string | null; to: string | null }[];
    /** For a moved item: the topic it moves under (null: the top of the course; absent: a place the preview cannot name). */
    to?: string | null;
}

/** A field both the file and the learner changed: the learner's version is kept
 *  unless they choose the file's. `mine` is null for an item they deleted. */
export interface CourseUpdateConflict {
    key: string;
    kind: 'node' | 'question' | 'card' | 'resource' | 'project';
    field: string;
    label: string | null;
    where: string | null;
    mine: string | null;
    file: string | null;
    unknownBase: boolean;
}

export interface CourseUpdateSummary {
    changed: number;
    moved: number;
    added: number;
    removed: number;
    keptRemoved: number;
    conflicts: number;
    ambiguous: number;
    reviewedCardsChanged: number;
    questionsReset: number;
    projectFields: number;
    /** Groups of siblings already in the course whose order the file changes. */
    reordered: number;
    nothing: boolean;
}

/** What `POST /api/course-updates/inspect` says a file would do. `match` is null
 *  when the file's course is not in the library (the importer makes a new one). */
export interface CourseUpdatePreview {
    match: { projectId: number; name: string; version: string | null; fileVersion: string | null } | null;
    refused: 'older' | null;
    message?: string | null;
    summary: CourseUpdateSummary | null;
    items?: {
        changed: (CourseUpdateItem & { fields: string[] })[];
        moved: CourseUpdateItem[];
        added: CourseUpdateItem[];
        removed: CourseUpdateItem[];
        keptRemoved: CourseUpdateItem[];
        reviewedCardsChanged: CourseUpdateItem[];
        ambiguous: CourseUpdateItem[];
        project: string[];
    } | null;
    conflicts?: CourseUpdateConflict[];
    warnings?: string[];
}

export interface Toast {
    id: string;
    type: 'success' | 'error' | 'info';
    message: string;
    details?: string;
    timestamp: number;
    /** How many identical (same type + message) toasts have collapsed into this one. Starts at 1. */
    count: number;
    /** One button on the toast (an Undo); pressing it runs `run` and closes the toast. */
    action?: { label: string; run: () => void | Promise<void> };
}

/** A phase or section the server removed, or would remove, with a move or a delete that left it with nothing in it. */
export interface EmptiedRow {
    id: number;
    title: string;
    parent_id: number | null;
}

/**
 * A studied topic a row was about to go under (the server's 409 `topic_has_work`):
 * the wrap dialog offers to put the topic in a new phase or section first, then
 * the row in after it. `add` is the title of a topic being added, `move` the id
 * of a row being dropped, `moveTitle` its title. Asked from the topic's own menu
 * ("Put it in a phase"), it carries neither: the topic goes in alone.
 */
export interface WrapAsk {
    topic: EmptiedRow;
    add?: string;
    move?: number;
    moveTitle?: string;
}

export interface SearchResult {
    type: 'project' | 'node';
    projectId: number;
    projectName: string;
    projectColor: string;
    nodeId?: number;
    title: string;
    matchField: 'title' | 'description' | 'notes';
    matchText: string;
    matchStart: number;
    matchEnd: number;
}

export interface ScheduleConfig {
    startDate: string;
    deadline: string;
    studyDays: number[];
    /** Set or take off the "exam date, cannot move" mark in the same write. */
    deadlineFixed?: boolean;
}

/**
 * A date judged against the learner's own pace (`judgeDate`, server/paceModel.js).
 * Every pace surface reads this one object: the plan panel, the Projects card
 * pill and the course header.
 */
export type VerdictBand = 'learning' | 'on_pace' | 'under_pace' | 'tight' | 'out_of_reach' | 'done' | 'passed' | 'no_date';
export type PaceOffer =
    | { kind: 'fit_subset'; count: number }
    | { kind: 'plan_weekly'; perWeek: number }
    | { kind: 'check_known' }
    | { kind: 'pause_others' }
    | { kind: 'move_date' };
export interface FinishRange {
    from: string;
    to: string;
    stretch: { start: string; end: string };
}
export interface PaceVerdict {
    unit: 'topics' | 'cards';
    band: VerdictBand;
    /** With one week of data: the date already needs at least twice that week's pace. */
    early: boolean;
    open: number;
    deadline: string | null;
    daysLeft: number | null;
    needed: number | null;
    recent: number | null;
    best: number | null;
    bestStretch: { start: string; end: string } | null;
    fits: number | null;
    weeksOfData: number;
    quietWeeks: number;
    ranges: { recent: FinishRange | null; best: FinishRange | null };
    owner: 'learner' | 'teacher';
    fixed: boolean;
    offers: PaceOffer[];
    otherCourses?: number;
}
/** The learner's weeks in the verdict's unit, newest first. */
export interface LearnerPace {
    weeks: Array<{ start: string; end: string; count: number }>;
    weeksOfData: number;
    recent: number | null;
    best: number | null;
    bestStretch: { start: string; end: string } | null;
    quietWeeks: number;
}

export interface ScheduleResult {
    success: boolean;
    project?: Project;
    nodes?: Node[];
    warnings?: string[];
    stats?: ScheduleStats;
    error?: string;
    suggestedDeadline?: string;
    unchanged?: boolean;
}

export interface ScheduleStats {
    leafCount?: number;
    incompleteLeaves?: number;
    completedLeaves?: number;
    validDays: number;
    totalWeight?: number;
    topicsPerDay: number;
    recalibratedFrom?: string;
}

export interface ScheduleSummary {
    hasSchedule: boolean;
    startDate?: string;
    deadline?: string;
    paceStatus?: PaceStatus;
    expectedProgress?: number;
    actualProgress?: number;
    message?: string;
}

export type PaceStatus = 'no_schedule' | 'no_tasks' | 'ahead' | 'on_track' | 'falling_behind' | 'critical';

export interface PaceData {
    hasSchedule: boolean;
    onTrack: boolean;
    expectedProgress: number;
    actualProgress: number;
    drift?: number;
    daysBehind: number;
    paceStatus: PaceStatus;
    message: string;
    startDate?: string;
    deadline?: string;
    totalDays?: number;
    elapsedDays?: number;
    completedLeaves?: number;
    totalLeaves?: number;
    /** What both percentages count: topics, or cards met for a project that is
     *  measured in cards (`countsInCards`). */
    basis?: 'cards' | 'topics';
    /** The date judged against the learner's own pace; null without a date. */
    verdict?: PaceVerdict | null;
    /** The weeks that verdict was judged from. */
    learnerPace?: LearnerPace | null;
    /** This course's work closed since Monday (`since`), in the verdict's unit. */
    weekSoFar?: WeekSoFar | null;
    /** The whole course so far in the verdict's unit (server/pace.js `workSoFar`). */
    workSoFar?: WorkSoFar | null;
    /** The same day by day since the start (server/pace.js `workOverTime`). */
    workOverTime?: WorkSeries | null;
}
/** What is done of a course and how much there is, in the verdict's unit. */
export interface WorkSoFar { done: number; total: number }
/** A course's work by day since its start: `base` done before it or with no
 *  day, then each day with work on the learner's calendar. */
export interface WorkSeries { from: string; to: string; base: number; days: { day: string; count: number }[] }
/** This week's work on one course, and the week's target fixed from Monday
 *  (null under one a week): server/pace.js `weekSoFar`. */
export interface WeekSoFar { since: string; count: number; target: number | null }

/** A check run on something the assistant prepared (server/assistantChecks.js).
 *  `unchecked` is no verdict — the checker could not be asked, or the web is off. */
export interface AssistantCheck {
    verdict: 'ok' | 'disputed' | 'unchecked';
    reason: string | null;
    /** A link whose page nobody has pressed Save on yet: a preview opens no page. */
    unopened?: boolean;
    /** Not checked because no model is connected: the app says that in its own language. */
    noModel?: boolean;
    /** Why the checker could not be asked, as a sentence of the app's own. */
    cause?: { messageKey: string; params?: Record<string, unknown> };
    detail?: { url?: string; title?: string | null; answer?: string; status?: number };
}

/** What the assistant may change through its one door (server/assistantEdits.js). */
export type AssistantEditKind = 'project' | 'topic';

export interface AssistantEditResult {
    id?: number;
    unchanged?: boolean;
    before?: Record<string, string | number | null>;
    after?: Record<string, string | number>;
    current: Record<string, string | number>;
}

interface AssistantEditRecordBase {
    id: number;
    targetId: number;
    undone: boolean;
    /** A saved file whose Undo kept it (renamed or moved since), and where it is now. */
    kept?: string[];
    current?: { projectId: number; nodeId: number | null };
    /** A setting or link whose Undo found nothing left to put back. */
    gone?: boolean;
    /** What a setting was before, which is what Undo brings back. */
    from?: SaidValue;
}

/** A change of fields: what each field was and what it became. */
interface FieldEditRecord extends AssistantEditRecordBase {
    kind: AssistantEditKind | 'link' | 'attachment';
    before: Record<string, string | number | null>;
    after: Record<string, string | number>;
}

/** An outline change: its record holds the steps it applied instead of fields. */
interface OutlineEditRecord extends AssistantEditRecordBase {
    kind: 'outline';
    before: Record<string, unknown>;
    after: { steps?: OutlineStep[] };
}

/** What became of the deck a word list was made into (server/assistantEdits.js). */
export interface AssistantWordListState {
    /** The deck is still there. */
    live: boolean;
    cards: number;
    /** Words with no card yet; while `choosing`, how many were asked for. */
    words: number;
    running: boolean;
    /** Of a deck on any subject: how many of its cards still wait for a photo. */
    photos?: number;
    /** Of such a deck: how many are not written yet, beside those that wait. */
    unwritten?: number;
    /** It waits for the learner: stopped by them, or asked for too often. */
    held: boolean;
    /** Its words are not chosen yet; neither running nor held, choosing them failed. */
    choosing: boolean;
    /** Why the app took the empty deck away again: the learner has every word,
     *  no word could be used, or they stopped it. */
    ended?: 'owned' | 'none' | 'stopped';
}

/** A word list made into a deck: `targetId` is the deck. */
interface WordListEditRecord extends AssistantEditRecordBase {
    kind: 'word_list';
    before: Record<string, string | number | null>;
    after: Record<string, string | number>;
    list: AssistantWordListState;
}

export type AssistantEditRecord = FieldEditRecord | OutlineEditRecord | WordListEditRecord;

/** A place in a course's outline as a step names it; `new` = a section the same block makes. */
export interface OutlinePlace { id: number | null; title: string; new?: boolean }

/** What a topic holds of the learner's, as a preview names it. */
export interface OutlineFacts {
    status: string; cards: number; cardsSeen: number; answers: number; chats: number; notes: boolean; hasState: boolean;
}

/** One step of an outline change as the server judged it (server/outlineEdits.js). */
export interface OutlineStep {
    op: 'section' | 'add' | 'move' | 'describe' | 'remove' | 'skip';
    ok: boolean;
    /** A refusal: an i18n key, filled in with `params`. */
    reason?: string;
    params?: Record<string, string | number>;
    node?: number;
    title: string | null;
    description?: string | null;
    parent?: OutlinePlace | null;
    from?: OutlinePlace | null;
    anchor?: { where: 'before' | 'after'; id: number; title: string };
    /** A topic that becomes a section by taking topics in. */
    becomesSection?: OutlinePlace;
    /** describe: the old description, and how many unread lesson items it clears. */
    was?: string;
    clears?: number;
    facts?: OutlineFacts;
    /** remove: how many topics go; skip: each topic closed, with what it holds. */
    topics?: number | { id: number; title: string; facts: OutlineFacts }[];
    section?: boolean;
    /** A skip offered because removing would have lost the learner's work. */
    asked?: 'remove';
}

export interface OutlinePlan { projectId: number; course: string; steps: OutlineStep[]; stamp: string }

/**
 * One lookup a turn ran before it answered (server/aiTools.js).
 *
 * `state` is what the learner is watching: a row appears the moment the model
 * asks for the lookup and is filled in when it lands, so the wait has a reason
 * on screen rather than a spinner. Stored with the message, because a record
 * that exists only while the answer streams is one they cannot go back to — and
 * for a web search this is the app's disclosure of what left the machine.
 */
export interface AiAction {
    /** Registry name: `search_web`, `find_in_library`, `project_state`,
     *  `list_documents`, `read_document`, `read_topic`, `find_in_chats`,
     *  `open_attachment`, `past_mistakes`, `calculate_exact`, `find_photos`, `mark_photo`. Unknown ones still render. */
    tool: string;
    /** What was looked for — the model's own words, never the learner's verbatim. */
    arg: string;
    /** What the tool actually looked at, when the argument is not it — the
     *  project's name for `project_state`, where the model usually passes an id. */
    label?: string;
    state?: 'running' | 'done';
    /** What came back, in the tool's own terms: "4 pages", "3 matches", "nothing".
     *  English, because it is written for the MODEL's second round — the screen
     *  reads `count` instead and writes its own sentence around it. */
    summary?: string;
    /** How many results, for the row the learner reads. */
    count?: number;
    /** The lookup could not run (a tool that threw, an engine that refused) —
     *  not one that found nothing. Set by server/aiTools.js. */
    failed?: boolean;
    /** WHERE in the turn it happened: how many characters of reasoning and of
     *  answer the turn had produced when it was announced (server/aiTools.js
     *  `runToolCalls`). Absent on every row written before positions existed,
     *  which then draws where rows always did (utils/turnTimeline.ts). */
    at?: { reasoning: number; content: number };
    /** Which part of a document was read: pages 1–5 of 11, or a character span. */
    part?: { unit: 'page' | 'char'; from: number; to: number; of: number };
    /** The setting or search link this call changed, or prepared for a press. */
    change?: AssistantChange;
}

/** A setting's value in words, as data the page translates (server/settingChanges.js). */
export interface SaidValue {
    k?: string;
    n?: number;
    unit?: 'percent';
    times?: boolean;
    colour?: string;
    list?: string[];
    text?: string;
}

/**
 * One change to a setting or a search link the assistant made or prepared
 * (server/settingChanges.js, which judges it again on the press).
 */
export interface AssistantChange {
    /** Names the change on record: what a reload finds its Undo by. */
    ref: string;
    what: 'setting' | 'link_add' | 'link_switch' | 'link_remove';
    state: 'applied' | 'waiting';
    /** The record Undo takes back; present once applied. */
    edit?: number;
    entry: string;
    key?: string;
    label?: string;
    /** The stored row it replaces; null when it was never written. */
    before?: string | null;
    after?: string;
    from?: SaidValue;
    to?: SaidValue;
    link?: { id?: string; name: string; url: string };
    /** link_switch: what the link becomes. */
    enabled?: boolean;
}

export interface ChatMessage {
    id: number;
    role: 'user' | 'assistant' | 'system';
    content: string;
    /** Persisted reasoning trace of a thinking-capable model (assistant turns
     *  only) — backs the collapsible "Reasoning" panel across reloads. */
    reasoning?: string | null;
    /** What this turn looked up before answering. Null for every turn that
     *  looked nothing up, and for every turn written before the column existed. */
    actions?: AiAction[] | null;
    /** Files sent with a question (user turns only), in the order attached. */
    attachments?: ChatAttachment[];
    /** The model that wrote an answer. Null on a question, and on an answer stored before it was kept. */
    answered_by?: ModelIdentity | null;
    /** What each setting an answer changes held before it, `held` when it waits for a press (server/assistantSettings.js). */
    settings_before?: Record<string, unknown> | null;
    /** The model a question was sent to: a backup may have answered it. Null on an answer, and on a question stored before it was kept. */
    asked_with?: ModelIdentity | null;
    /** Photos an answer placed (assistant turns only), drawn at their `[[photo:<uuid>]]`. */
    photos?: ChatPhoto[];
    /** The sentences this answer took from a source (assistant turns only). Null for a
     *  turn that cited nothing, and for every turn written before the column existed. */
    citations?: Citation[] | null;
    created_at: string;
}

/**
 * A sentence of an answer or a lesson and the words of the source that support
 * it, kept when it was written (server/passageLinks.js `citationsFor`).
 */
export interface Citation {
    /** The last words before the mark, exactly as stored: where its number goes. */
    near: string;
    /** Which copy of those words, from 0, where the text says them more than once; for a mark inside a block (a side-by-side card), which copy inside one, from -1 down. */
    nth?: number;
    /** Which entry of the Sources line it is, from 0. The number shown is one more. */
    entry: number;
    /** The library document, by uuid, and where the words stood in its text. */
    doc?: string;
    from?: number;
    to?: number;
    /** Or the web page. */
    url?: string;
    /** The words. Absent when they were not found: `from`–`to` is then the sentence closest to them, or the whole part the model was given. */
    text?: string;
    /** How that part starts, to tell it from what a changed file has there now. As long as `from`–`to`: all of it. */
    begins?: string;
    /** The marked sentence, kept when the words were not found: it is what the reader has to check. */
    said?: string;
}

/** A cited document open at its words (server/passageLinks.js `openPassage`). */
export type OpenedPassage = { status: 'missing' } | OpenedDocument;
export interface OpenedDocument {
    /** The words are at `start`–`end`; were never found (`start` is where the part begins); or are not in the text any more. */
    status: 'found' | 'part' | 'changed';
    id: number;
    title: string;
    page: number | null;
    original: boolean;
    /** Where the text was read from on the web; `seconds` into a video. */
    address: { url: string; seconds: number | null } | null;
    /** It is an article read from the web, not a file or a video. */
    webPage: boolean;
    content: string;
    cutBefore: boolean;
    cutAfter: boolean;
    start: number;
    end: number;
    /** Of a part that is one sentence: where it ends now, whatever its line breaks. */
    beginsTo?: number;
    /** The page `content` opens inside, for a PDF. */
    firstPage: number | null;
}

/**
 * A photo the assistant placed in an answer, as the server describes it
 * (server/chatPhotos.js `photoView`): the app's own address and the credit.
 */
export interface ChatPhoto {
    uuid: string;
    /** Always `/api/ai/photos/<uuid>`. */
    src: string;
    /** The photo's name in the answer's words; else its archive file's, or the example a course keeps it for. */
    title: string;
    alt: string;
    width: number | null;
    height: number | null;
    author: string | null;
    licence: string | null;
    licenceUrl: string | null;
    sourceUrl: string | null;
    /** The parts the answer pointed at: each a box in fractions of the photo, and the words beside it. */
    marks?: { box: [number, number, number, number]; label: string | null }[];
    /** The parts the learner asked to have marked, each checked by a second look (server/photoMarks.js); drawn as a lesson's marks are. */
    photoMarks?: PhotoMark[];
}

/**
 * A file attached to the assistant chat, as the server describes it
 * (server/chatAttachments.js `attachmentSummary`). Never its text.
 */
export interface ChatAttachment {
    ok: true;
    id: number;
    name: string;
    kind: 'image' | 'document';
    /** What its bytes are: jpg/png/webp/gif, or pdf/docx/xlsx/pptx/text. */
    fileType: string;
    mime: string | null;
    size: number;
    width: number | null;
    height: number | null;
    pages: number | null;
    chars: number | null;
    /** On a sent message (then it goes with its conversation, not with a ✕). */
    sent: boolean;
    /** Said by the upload beside a picture: can the chat model see it? (Not stored.) */
    modelSees?: boolean | null;
}

/** An upload the server refused, with why. */
export interface AttachmentRefusal {
    ok: false;
    name: string;
    reason: 'too_large' | 'unsupported' | 'no_text' | 'too_many' | string;
    error: string;
}

/** One of the assistant's conversations, as the list draws it (server/routes/chat.js). */
export interface ChatConversation {
    id: number;
    /** The first line of its first question. */
    title: string;
    /** The topic it began on, while that topic exists — said in the list, never a scope. */
    nodeId: number | null;
    nodeTitle: string | null;
    projectId: number | null;
    createdAt: string;
    updatedAt: string;
    messageCount: number;
}

/** A conversation found by a search (server/chatSearch.js). */
export interface ChatConversationHit extends ChatConversation {
    /** The message that matched best, or null when only the title did. */
    match: {
        messageId: number;
        role: 'user' | 'assistant' | 'system';
        /** A few of its words around the match, as the learner reads them. */
        snippet: string;
        /** `[start, end)` of each matched word in `snippet`. */
        ranges: [number, number][];
    } | null;
}

// BACKGROUND AI TASKS (server/tasks.js registry)

// Every kind the server can put on the dock. `KIND_LABEL` in TaskDock.tsx is
// keyed by this union, so a kind added here fails the build until it is named —
// which is the only thing that catches the gap: a kind the client does not know
// still draws a row, it just draws it as the generic "AI task".
export type AITaskKind =
    | 'today_chat' | 'quiz' | 'mastery_check'
    | 'flashcards' | 'create_project' | 'widget' | 'visual' | 'feed' | 'embed'
    | 'bulk' | 'recover' | 'placement' | 'atlas'
    | 'media_describe' | 'srs_optimize' | 'search_words' | 'short_course' | 'instruments'
    | 'find_photos' | 'scan';

export type AITaskStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

/**
 * Where a background task was started from (server/tasks.js normalizeOrigin):
 * the surface a person was on, or — `surface: 'app'` — which of the app's own
 * jobs started it. Ids only; the dialog resolves a title when it draws.
 */
export interface AITaskOrigin {
    surface: 'assistant' | 'feed' | 'topic' | 'project' | 'projects' | 'settings' | 'atlas' | 'app';
    detail?: string;
    job?: 'feed' | 'index_document' | 'index_topics' | 'name_regions' | 'describe_media' | 'recover_pdf' | 'search_words' | 'find_photos';
    projectId?: number;
    nodeId?: number;
    messageId?: number;
}

export interface AITaskProgress {
    /** Reasoning characters emitted so far. */
    thinking: number;
    /** Answer characters emitted so far. */
    content: number;
    /** 0–100 where a real total exists (project creation), else null. */
    percent: number | null;
    phase: string | null;
    message: string | null;
    /** The i18next key `message` was filled from, and its values: drawn with progressLine() (src/utils/serverText.ts). */
    messageKey?: string | null;
    params?: Record<string, unknown> | null;
    /**
     * Milliseconds left, where the JOB itself can measure it (bulk generation
     * times its own calls on this machine's model). Null everywhere else — the
     * dock then derives an estimate from `percent` and elapsed time, which is
     * all that can be done from outside, and says that it is an estimate.
     */
    etaMs?: number | null;
}

/**
 * Why a background task failed, in enough detail to act on.
 *
 * Two layers on purpose: `message` is the sentence shown to the person, the
 * rest is the technical record they can copy into a bug report. Everything
 * after `phase` is absent for a failure that never reached a model.
 */
export interface AITaskFailure {
    message: string;
    /** The key `message` was filled from, and its values: shown with failureMessage() (src/utils/serverText.ts). */
    messageKey?: string | null;
    params?: Record<string, unknown> | null;
    name: string;
    at: string;
    kind: string;
    label: string;
    /** See AITaskSummary.labelKey. */
    labelKey?: string | null;
    labelParams?: Record<string, unknown> | null;
    projectId: number | null;
    nodeId: number | null;
    /** Where the failed task was started from (ids and a closed vocabulary). */
    origin?: AITaskOrigin | null;
    phase: string | null;
    lastMessage: string | null;
    produced: { thinkingChars: number; contentChars: number; percent: number | null };
    queuedAt: string | null;
    startedAt: string | null;
    elapsedMs: number | null;
    provider: string | null;
    model: string | null;
    endpoint: string | null;
    httpStatus: number | null;
    code: string | number | null;
    /** How many times the request was actually sent (the server retries transient failures). */
    attempts?: number | null;
    /** The model was stopped for repeating itself in its reasoning. */
    looped?: boolean | null;
    /** The endpoint answered with no answer in it. */
    emptyReply?: boolean | null;
    /** The stream went quiet for `idleMs` and was ended (server/ai.js STREAM_IDLE). */
    stalled?: boolean | null;
    idleMs?: number | null;
    /** The app stopped while the task ran or waited (server/taskStore.js). */
    interrupted?: boolean | null;
    /** What the model spent before it stopped, when the endpoint reported it. */
    reasoningTokens?: number | null;
    /** Who ended the reply: 'stop', 'length', 'content_filter', … */
    finishReason?: string | null;
    /** A refusal that says it is final (server/tasks.js finalSentence); its keyed sentence is messageKey/params above. */
    final?: boolean | null;
    /** The final refusal is "no AI model is connected" (server/ai.js noModelError). */
    noModel?: boolean | null;
    /** Only the learner's yes to the model was missing (server/modelPermission.js). */
    modelPermission?: boolean | null;
    responseBody: string | null;
    rawResponse: string | null;
    causes: string[];
    stack: string | null;
}

/** One entry in the global AI task queue (the bottom task dock). */
export interface AITaskSummary {
    id: string;
    kind: AITaskKind;
    /** English. Draw it through `taskTitle`, which prefers `labelKey`. */
    label: string;
    /** The i18next key when the label is the app's own sentence ("Mapping
     *  12 topics") rather than the learner's words (a topic's title). */
    labelKey?: string | null;
    labelParams?: Record<string, unknown> | null;
    projectId: number | null;
    nodeId: number | null;
    projectName: string | null;
    projectColor: string | null;
    status: AITaskStatus;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
    progress: AITaskProgress;
    /** 1-based position while queued, null once running/finished. */
    queuePosition: number | null;
    error: string | null;
    /** The key `error` was filled from, and its values: shown with storedError() (src/utils/serverText.ts). */
    errorKey?: string | null;
    errorParams?: Record<string, unknown> | null;
    /** The full record behind `error` — present only when status is 'error'. */
    failure?: AITaskFailure | null;
    /** Where it was started from; null from a server that predates the field. */
    origin?: AITaskOrigin | null;
    /**
     * An assistant turn's question, and the conversation it was asked in. A stored
     * record too long to keep the question has its first characters, length and
     * hash instead (server/taskStore.js keptMeta).
     */
    meta: { message?: string; messageHead?: string; messageLength?: number; messageHash?: string; conversationId?: number; picked?: boolean } | null;
    /** A visual build's key (`widget:<hash>` / `visual:<hash>`); null for any other task. */
    buildKey?: string | null;
}

/**
 * `mastery_check` is what "quiz" always was: a node's saved questions ARE the pool
 * the mastery gate draws from, so generating them ahead of time is gate prep,
 * not a separate practice artifact.
 */
export type BulkKind = 'mastery_check' | 'flashcards';

/** One topic bulk generation could target, with what it already has. */
export interface BulkCandidate {
    nodeId: number;
    title: string;
    /** Ancestor titles ("Phase 2 › Recursion") — half of all leaves are "Introduction". */
    path: string;
    status: Node['status'];
    scheduledEnd: string | null;
    /** Top-level section title — what the picker groups rows under. */
    section: string;
    /** Saved quiz ROWS (kept for display); coverage is judged on `questions`. */
    quizzes: number;
    /** Non-ghost questions the mastery check would actually find on this node. */
    questions: number;
    /** Enough of its own questions to count as a real assessment. */
    gateReady: boolean;
    flashcards: number;
}

/** The single running bulk job, polled while the dialog is open. */
export interface BulkJobStatus {
    id: string;
    projectId: number;
    kinds: BulkKind[];
    total: number;
    done: number;
    failed: number;
    skipped: number;
    current: { nodeId: number; title: string; kind: BulkKind } | null;
    /** Paused because the learner is using the model right now. */
    waiting: boolean;
    /** Milliseconds left, from this run's own measurements. Null until it has any. */
    etaMs: number | null;
    status: 'running' | 'done' | 'failed' | 'cancelled';
    failures: Array<{ nodeId: number; title: string; kind: BulkKind; error: string; messageKey?: string; params?: Record<string, unknown> }>;
    startedAt: string;
    finishedAt: string | null;
}

export interface QuizQuestion {
    question: string;
    /** A bank question's identity, stamped by the database (`q:<uuid>` names it in a report). */
    uuid?: string;
    /**
     * The answer FORMAT — how the learner answers, and therefore what
     * `correct_answer` holds: an option's text, "True"/"False", a model
     * answer, a reference solution, an ordering as JSON. The set is the answer
     * format registry (`server/answerFormats.js`, mirrored in
     * `src/components/answer/formats.ts`); every surface renders it through
     * `AnswerInput` rather than switching on it.
     */
    type: 'multiple_choice' | 'true_false' | 'short_answer' | 'fill_in' | 'numeric' | 'code' | 'sequence' | 'assemble';
    options?: string[];
    correct_answer: string;
    explanation: string;
    /**
     * `fill_in`: other answers that are equally correct — a synonym, a second
     * admissible spelling, a word order that is also right. Compared the same
     * way the key is (`sameTyped`), so a variant that differs only in capitals
     * or the punctuation of words is redundant and is dropped on the way in.
     * `assemble`: other complete arrangements that are equally right, each
     * written as `correct_answer` is (a JSON list, one piece per gap).
     */
    accept?: string[];
    /**
     * `numeric`: the unit the typed number must be in ("m/s^2", "kg", "%").
     * SHOWN beside the input and never graded — no string comparison can agree
     * that "m/s^2", "m/s²" and "meters per second squared" are one answer.
     */
    unit?: string;
    /**
     * `numeric`: how far the answer may be from the key, as an absolute amount
     * in `unit`. Absent means half a unit in the last place `correct_answer`
     * was written to (`defaultTolerance`), which is what "9.81" already claims.
     */
    tolerance?: number;
    /** `code`: the language the editor highlights and the checker reads ("python", "sql"). */
    language?: string;
    /** `code`: optional scaffolding the editor opens with — a signature, a stub. Never the solution. */
    starter?: string;
    /**
     * `code`: inputs the answer is run on (a call, or a standard input). What
     * each should produce is what `correct_answer`, the reference, produces;
     * an `expect` is the author's cross-check. Read through `codeTestsOf`.
     */
    tests?: { call?: string; stdin?: string; expect?: string }[];
    /** `sequence`: the items in the SERVED (shuffled) order; the key is `correct_answer`. */
    items?: string[];
    /**
     * `assemble`: what is being built, with `___` for each gap; a newline
     * starts a new row. The key (`correct_answer`) is the piece for each gap,
     * in gap order, as JSON; `accept` holds other right arrangements the same
     * way.
     */
    template?: string;
    /** `assemble`: the bank as SERVED — shuffled, or each piece once and sorted when `reuse`. Drawn by the server from the key and the distractors. */
    tokens?: string[];
    /** `assemble`: pieces that fit no gap. */
    distractors?: string[];
    /** `assemble`: one piece may fill several gaps (coefficients), so placing it does not take it out of the bank. */
    reuse?: boolean;
    /**
     * `short_answer`, `fill_in`: the task tests FORM (a verb form, an ending,
     * an article, agreement, word order, spelling), so a right meaning in the
     * wrong form is wrong. Its writer sets it and the verifier must agree;
     * read through `formTested`, which ignores it on an unchecked question.
     */
    tests_form?: boolean;
    /**
     * Pictures (or clips) the question is ASKED ABOUT — a road situation, a
     * radiograph, a specimen. Structured for the same three reasons card media
     * is (see CardMedia.tsx): there is no markdown for a sound, question text
     * is not ours to start reparsing, and the blob store has to be able to
     * enumerate what the database still points at.
     *
     * No model writes this — a question writer has no picture to reference — so
     * in practice it arrives only from something importing real material. It
     * lives in the `quizzes.questions` JSON, which is a free-form TEXT column,
     * so carrying it needed no migration.
     */
    media?: CardMediaRef[];
    // "Ghost question" — interleaved review drawn from a previously-mastered topic
    // whose mastery is decaying (the "Remember" loop / cumulative-exam effect).
    isGhost?: boolean;
    ghostNodeId?: number;
    ghostNodeTitle?: string;
}

// Learning feed (server/feed.js, GET /api/feed) — the home page card stream.
// A discriminated union: `kind` selects the card component; `key` is the
// stable identity used for exclude-list paging and consume calls.
export interface FeedCardCommon {
    key: string;
    nodeId: number;
    projectId: number;
    projectName: string;
    projectColor: string;
    nodeTitle: string;
}

/** The learner's word on how well a lesson part was explained (`server/lessonRatings.js`). */
export type LessonRating = 'good' | 'not_good';

export interface FeedLessonCard extends FeedCardCommon {
    kind: 'lesson';
    /** feed_items row id for generated lessons; null for degraded reading cards. */
    feedItemId: number | null;
    partIndex: number;
    partCount: number;
    partTitle: string | null;
    markdown: string;
    /** The record of the text shown, which a rating is given on; absent when
     *  no model wrote the part for this lesson (a topic's own Overview). */
    lessonId?: number;
    rating?: LessonRating | null;
    /** The sentences it took from the course's sources. Absent when none, and on parts written before they were kept. */
    citations?: Citation[];
    /** true = composed from the node's own notes (AI off / not generated yet). */
    degraded: boolean;
    source: 'generated' | 'authored';
    /** On a degraded reading card only: a model wrote its Overview or a
     *  Material note in it (`server/feed.js` overviewWriterOf), so it carries
     *  the "Written by AI" mark. Absent = the learner's own text. */
    writtenBy?: { model: string | null };
    /** Every rewrite still failed a truth check: the audit of a part's
     *  arithmetic (`math`) or of its facts (`fact`), or the prose disagreeing
     *  with its own (correct) diagram. Absent = no standing fault. */
    checkFault?: 'math' | 'fact' | 'visual';
    /** On the topic's first unread part only: the parts before it that were
     *  read on an earlier visit, so the card can offer them again. Absent when
     *  the topic starts at part 1 or nothing earlier is kept. */
    readBefore?: FeedReadPart[];
    /** On a topic's first part, met for the first time, and only when the app
     *  holds an unspent head start on it: ONE of its own tap questions, asked
     *  before the part is shown. Never evidence
     *  (`server/lessonPrompts.js`). A feed row by its id, a bank question by its uuid. */
    preQuestions?: { feedItemId: number | null; question: QuizQuestion }[];
    /** A model is set up to mark the learner's own account of this part. */
    explainBack?: boolean;
    /** A topic learned by sight: the photos this part's text places with
     *  `[[photo:<uuid>]]` lines, drawn where each line stands. */
    photos?: TopicPhoto[];
    /** The topic's photos no part places, drawn after the text, on one part only. */
    photoStrip?: TopicPhoto[];
    /** A part of a finished or skipped topic, kept to read again
     *  (`server/savedLessons.js`): read-only, nothing to press. With
     *  `degraded` it is the topic's Overview, when no part was kept. */
    saved?: boolean;
    /** When a saved part was first read; null when it never was. */
    readAt?: string | null;
    /** Set by the page itself (`placeSaved`): this part took the place of the
     *  version that was on screen. */
    newVersion?: boolean;
    /** On a topic's first part: the topic before it in the course, when it
     *  has a lesson to read again. */
    previousTopic?: { nodeId: number; title: string };
}

/** Under a finished or skipped topic's kept lesson: practise from its
 *  questions, or have its lesson written again. */
export interface FeedRevisitCard extends FeedCardCommon {
    kind: 'revisit';
    /** How many lesson parts are kept (0: the Overview stands in). */
    saved: number;
    /** How many of the topic's own questions there are to practise. */
    practice: number;
    /** A model is set up, so a lesson can be written. */
    canWrite: boolean;
    /** From the course kept on this device: only the computer writes one. */
    needsComputer?: boolean;
    /** A new version (or the first lesson) is being written now. */
    writing: boolean;
    /** The last try at writing it failed; the press is offered again. */
    failed?: boolean;
    /** Why it failed, when the writer still holds it. */
    write?: LessonWrite | null;
    /** The topic's Overview or Material was edited after its lesson was written. */
    changed?: boolean;
}

/** A topic's saved lesson in brief (`lessonSummary`, server/savedLessons.js). */
export interface LessonSummary {
    /** Parts kept, a reported one not counted. */
    parts: number;
    /** Of those, parts read. */
    read: number;
    /** The topic was edited after its lesson was written. */
    changed: boolean;
}

/** One photo of a topic learned by sight (server/topicPhotos.js `photoView`):
 *  the stored file and the archive's credit. */
export interface TopicPhoto {
    uuid: string;
    hash: string;
    /** The example it shows ("Tōdai-ji Great Buddha Hall"). */
    subject: string;
    /** What to look at in it, written by the model; may be empty. */
    shows: string;
    width: number | null;
    height: number | null;
    author: string | null;
    licence: string | null;
    licenceUrl: string | null;
    sourceUrl: string | null;
    /** A model that sees images confirmed it shows the example. */
    checked: boolean;
    /** The parts a model marked on it, each passed by a second look
     *  (server/photoMarks.js). A lesson's photos carry them; practice never
     *  does, where a label could give the answer away. */
    marks?: PhotoMark[];
}

/** What a picture's credit is written from. */
export type PhotoCreditFields = Pick<TopicPhoto, 'author' | 'licence' | 'licenceUrl' | 'sourceUrl'>;

/** `GET /api/nodes/:id/photos`. `state` null = the topic is not learned by sight. */
export interface TopicPhotos {
    state: 'pending' | 'found' | 'none' | null;
    photos: TopicPhoto[];
    /** The course's run is still deciding which topics are learned by sight. */
    planning?: boolean;
    /** With `none`: a photo was found and did not fit (utils/serverText.ts). */
    refusal?: { error: string; messageKey?: string; params?: Record<string, unknown> };
    /** The course's run is marking photos, some of this topic's among them. */
    marking?: boolean;
}

/** `GET /api/projects/:id/photo-practice`: offered when the photos show two or more kinds. */
export interface PhotoPracticeState {
    topics: number;
    photos: number;
    /** How many kinds of thing the photos show: practice needs two. */
    kinds: number;
    available: boolean;
    /** A run is looking for the course's photos now. */
    finding?: boolean;
    /** How the course's last whole-course run ended, since the server started. */
    lastRun?: { outcome: 'done' | 'busy' | 'failed' | 'cancelled'; topics: number; found: number; refusal?: { error: string; messageKey?: string; params?: Record<string, unknown> } } | null;
    /** A whole-course run went through the course: it is not offered again. */
    looked?: boolean;
}

/** One "which one is this?": the photo alone, nothing that names its answer. */
export interface PhotoRoundItem {
    photo: string;
    nodeId: number;
    hash: string;
    width: number | null;
    height: number | null;
    /** What the photo may be: each kind by its `key` (sent back as the pick) and the words it is named by. */
    options: { key: string; title: string }[];
}

/** The server's verdict on a pick, with the photo shown and (when wrong) one of the topic picked. */
export interface PhotoVerdict {
    correct: boolean;
    /** What the photo is, and the topic it was answered on. */
    answer: { key: string; title: string; nodeId: number };
    shown: TopicPhoto & { topic: string };
    picked: (TopicPhoto & { topic: string }) | null;
    duplicate?: boolean;
}

/** One marking of an explain-back (`markExplanation`, server/lessonPrompts.js):
 *  the verdict, why, and on a weak or unclear account maybe ONE question back,
 *  the `n`th of at most `of`. `id` is the marking an answer replies to. */
export interface ExplainMarking {
    id: number;
    verdict: 'good' | 'weak' | 'unsure';
    reason: string;
    question: { text: string; n: number; of: number } | null;
}

/** A lesson part already read (`readLessonParts`, server/feed.js); the text
 *  comes only from `/feed/nodes/:id/read-parts`. */
export interface FeedReadPart {
    partIndex: number;
    partCount: number | null;
    partTitle: string | null;
    readAt: string | null;
    markdown?: string;
    citations?: Citation[];
}

export interface FeedQuestionCard extends FeedCardCommon {
    kind: 'question';
    feedItemId: number | null;
    question: QuizQuestion;
    source: 'generated' | 'saved';
    /** Drawn by Practice: on a finished or skipped topic, or from a course's weakest topics. */
    practice?: boolean;
    /** One of a set that mixes topics: a card of its own, which names its topic once it is answered. */
    mixed?: boolean;
    /** Its topic's Overview, offered under a miss; `writtenBy` when a model wrote it. */
    overview?: { markdown: string; writtenBy?: { model: string | null } };
}

export interface FeedFlashcardCard {
    key: string;
    kind: 'flashcard';
    card: GlobalDueFlashcard;
    /** Never-reviewed card being introduced (capped/day) vs a genuine due review. */
    isNew: boolean;
    /**
     * Epoch ms this card became due again, set only on a copy the CLIENT put
     * back into the stream after an "Again" (see `requeueFeedCard` in store.ts).
     * The server never sends it. Present so the card can say why it is here a
     * second time — meeting the same word twice in one scroll with no
     * explanation reads as a duplicate, not as a repetition.
     */
    requeuedAt?: number;
}

export interface FeedRecallCard extends FeedCardCommon {
    kind: 'recall';
    /** One of the review round that opens the stream (server/feed.js), drawn under one header. */
    review?: boolean;
    /** Back because it was answered wrong in a look back (server/fading.js SLIPPED_TOPIC), not because time passed. */
    slipped?: boolean;
    daysSince: number | null;
    quizId: number;
    question: QuizQuestion;
}

/** A question missed in the feed, asked once more in other words (server/reask.js). */
export interface FeedReaskCard extends FeedCardCommon {
    kind: 'reask';
    feedItemId: number;
    question: QuizQuestion;
}

export interface FeedCheckpointCard extends FeedCardCommon {
    kind: 'checkpoint';
    feedCorrect: number;
    feedTotal: number;
    masteryScore: number;
    eligible: boolean;
    /**
     * Part of `masteryScore` was seeded — from a proven topic in another
     * project, or from a placement answer — and hasn't been earned here yet, so
     * the BKT clause of the gate is suspended: the card says the head start
     * does not count until the check confirms it.
     */
    borrowedEstimate?: boolean;
    /** Which seed set the borrowed part, transfer or placement. */
    borrowedFrom?: 'transfer' | 'placement' | null;
    /**
     * `masteryScore` is over the threshold only because of card reviews and
     * drills, which the gate does not count: the card says so, for the same
     * reason as `borrowedEstimate`.
     */
    practiceLifted?: boolean;
    /**
     * The estimate the gate counts (practice taken out). Absent on an old payload.
     */
    gateScore?: number;
    /**
     * The end card shows no score: this, `practiceCeiling`, `practiceRight` and
     * `practiceTotal` stay for older clients.
     * What the evidence view and a refusal print: `gateScore`, raised by right card and drill answers
     * up to `practiceCeiling` (under the line). Absent on an old payload.
     */
    shownScore?: number;
    practiceCeiling?: number;
    /** Card ratings and drill answers on this topic: right, of total. */
    practiceRight?: number;
    practiceTotal?: number;
    /** Rows the evidence view lists for this topic; none = nothing to open. */
    evidenceCount?: number;
    /** A mastery check was taken on this topic and none has passed. */
    checkFailed?: boolean;
    /** The topic's stored status: its own page serves it after it closed, too. */
    nodeStatus?: Node['status'];
    gateMode: 'off' | 'advisory' | 'enforced';
    scheduledEnd: string | null;
    isOverdue: boolean;
    deadline: { daysLeft: number; paceStatus: string | null } | null;
}

export interface PaperRubricPoint {
    id: string;
    point: string;
    weight: number;
}

/**
 * Work-it-on-paper exercise. `mode` drives the client scan pipeline:
 * 'document' flattens written working to black-on-white, 'photo' keeps tone and
 * colour for drawings and constructions (see src/utils/scan/warp.ts).
 *
 * The reference solution is deliberately NOT here — it is the answer key, and
 * it is fetched only after the learner submits or asks to self-mark.
 */
export interface FeedPracticeCard extends FeedCardCommon {
    kind: 'practice';
    feedItemId: number;
    mode: 'document' | 'photo';
    brief: string;
    materials: string;
    rubric: PaperRubricPoint[];
    /** Its worked solution was never confirmed, so a mark on it is practice only. */
    unchecked?: true;
    /** What earlier photos of the work could not show; the rest is read and kept. */
    unread?: PaperUnreadPoint[];
}

/** A rubric point a photo did not show legibly: `comment` says where on the page. */
export interface PaperUnreadPoint {
    id: string;
    comment: string;
}

export interface PaperRubricResult extends PaperRubricPoint {
    met: boolean;
    comment: string;
}

export interface PaperGrade {
    readable: boolean;
    results: PaperRubricResult[];
    score: number;
    total: number;
    feedback: string;
    nextAction: string;
}

/** Result of POST /api/paper/:id/grade — see gradePaperAttempt in server/paper.js. */
export type PaperGradeResponse =
    | { status: 'graded'; attemptId: number; imageHash: string; transcription: string; grade: PaperGrade; mastery: unknown; unproven?: true }
    | { status: 'unreadable'; imageHash?: string; transcription?: string; reason: string; messageKey?: string; unread?: PaperUnreadPoint[]; again?: boolean }
    | { status: 'no_vision'; reason: string }
    | { status: 'error'; imageHash?: string; transcription?: string; error: string };

/* ---- Placement probe (server/placement.js) --------------------------------
 *
 * A short assessment taken BEFORE studying, whose answers seed the BKT prior on
 * the topics it asked about and the ones those answers vouch for. The client
 * never receives an answer key with a question — `correctAnswer` and
 * `explanation` arrive only in the answer response, which is why they live on
 * `PlacementAnswerResult` and not on `PlacementQuestion`.
 */
export interface PlacementQuestion {
    index: number;
    nodeId: number;
    nodeTitle: string;
    phaseTitle: string;
    type: 'multiple_choice' | 'short_answer';
    question: string;
    options?: string[];
    /** False when the cold-solve verifier could not be reached while authoring. */
    verified: boolean;
    answered: boolean;
    correct: boolean | null;
}

export interface PlacementProbe {
    id: number;
    projectId: number;
    state: 'generating' | 'ready' | 'done' | 'failed';
    error: string | null;
    total: number;
    answeredCount: number;
    questions: PlacementQuestion[];
}

export interface PlacementSummary {
    answered: number;
    correct: number;
    total: number;
    topicsSeeded: number;
    /**
     * Set on the response to Finish only: whether the project's dates were
     * re-laid inside its own window to give the head-start topics less time
     * (only happens while nothing in the project has been closed).
     */
    rescheduled?: boolean;
}

/** `available: false` always carries a `reason` — it is an answer, not an error. */
export interface PlacementStatus {
    available: boolean;
    reason?: 'done' | 'in-progress' | 'too-small';
    candidates?: number;
    questions?: number;
    /** The learner said "Not now" to the offer on this project's dashboard. */
    dismissed?: boolean;
    probe: PlacementProbe | null;
    summary: PlacementSummary | null;
}

export interface PlacementAnswerResult {
    correct: boolean;
    explanation: string;
    correctAnswer: string;
    /** No verdict (the AI model could not be reached): nothing was recorded,
     *  the question is still unanswered, and the key is not sent. */
    ungraded?: boolean;
    /** Absent with `ungraded`: nothing was seeded. */
    seeding?: { seeded: number; considered: number; answers: number };
    probe: PlacementProbe;
}

/* ---- Anki import (server/ankiImport.js) -----------------------------------
 *
 * Two phases: `inspect` parses and reports, `commit` writes. Nothing reaches the
 * library until the learner has seen a preview, which is what makes the one
 * mistake positional field-picking can make — a reversed front/back — catchable
 * before it becomes two thousand backwards cards.
 */
/** Who wrote a picture's description: the deck's author, the learner, or a vision model. */
export type MediaDescriber = 'author' | 'learner' | 'vision';

/** `GET /api/media/:hash/info`. */
export interface MediaInfo {
    hash: string;
    filename: string;
    kind: 'image' | 'audio' | string;
    description: string | null;
    described_by: MediaDescriber | null;
}

/** One picture in the description review list (`GET /api/media-descriptions`). */
export interface MediaDescriptionRow {
    hash: string;
    filename: string;
    description: string | null;
    described_by: MediaDescriber | null;
    /** The model that wrote it, when one did. */
    generated_by: string | null;
    /** Its place in the list's order, as it was read: the next page starts after it. */
    cursor: string;
}

/** Progress of the card-image description sweep (server/mediaDescribe.js). */
export interface MediaDescriptionStatus {
    images: number;
    described: number;
    byLearner?: number;
    /** Written by the deck's author (alt text) — never overwritten by a model. */
    byAuthor: number;
    byVision: number;
    pending: number;
    running: boolean;
    total?: number;
    done?: number;
    failed?: number;
    projectId?: number | null;
}

export interface AnkiSample {
    front: string;
    back: string;
    /** The reading / example sentence / translation shown under the answer. */
    extra?: string;
    deck: string;
    cloze: boolean;
    noteType: string;
    /** The real pictures and clips, already in the blob store — a sample card
     *  renders exactly what the imported card will. */
    media: { front: CardMediaRef[]; back: CardMediaRef[] };
    /** The card asks for a covered part of its picture (server/pictureCovers.js). */
    covers?: import('./utils/covers').CardCovers;
}

export interface AnkiStats {
    notes: number;
    cards: number;
    /** Cards that ask for a covered part of a picture: without the pictures they stay out. */
    coverCards?: number;
    coverPictures?: number;
    skipped: number;
    withImages: number;
    withSounds: number;
    /** How the deck stored its media index: 'v3' (zstd protobuf), 'legacy'
     *  (a JSON map), 'none', or 'unreadable' — the last of which is the only
     *  one that costs the learner their pictures. */
    mediaFormat?: string;
    /** Distinct FILES stored, and how they split. A file used by forty cards
     *  is stored and counted once. */
    mediaFiles?: number;
    mediaImages?: number;
    mediaSounds?: number;
    mediaBytes?: number;
    /** References resolved onto cards (counts repeats), vs referenced-but-absent. */
    mediaAttached?: number;
    mediaUnresolved?: number;
    mediaSkipped?: number;
    cardsWithMedia?: number;
    /** DISTINCT URLs the deck's own `<a href>`s point at — a Khan Academy unit
     *  linked from every card in it is one link, not thirty. They stay on the
     *  card AND become resources on the topic they were written under. */
    links?: number;
    cardsWithLinks?: number;
    /** `stages` is how many topics this deck will be cut into, computed by the
     *  server with the same function that will do the cutting — the client must
     *  never carry a second copy of that rule. 0 or 1 = the deck stays whole. */
    decks: { name: string; count: number; stages?: number }[];
    /** What comes when the pictures are left out, and with them the cards about a covered one. Absent where that changes nothing. */
    withoutPictures?: Pick<AnkiStats, 'cards' | 'decks' | 'links' | 'skipped' | 'skipReasons'>;
    noteTypes: { name: string; count: number }[];
    /** reason -> how many notes were dropped for it. Never hidden. */
    skipReasons: Record<string, number>;
}

export interface AnkiPreview {
    stagingId: string;
    stats: AnkiStats;
    warnings: string[];
    samples: AnkiSample[];
    suggestedName: string;
}

export interface AnkiImportResult {
    projectId: number;
    name: string;
    imported: number;
    skipped: number;
    skipReasons: Record<string, number>;
    decks: number;
    /** Stages the deck was cut into, so it has something the engine can teach —
     *  see server/deckStructure.js. 0 means the deck was small enough to stay
     *  whole. */
    stages?: number;
    /** Distinct media files registered to the new project. */
    media?: number;
}

/** What `POST /api/decks/word-list` made (server/wordListDeck.js). */
export interface WordListDeckResult {
    projectId: number;
    name: string;
    /** Cards made now: the rows that had a meaning. */
    cards: number;
    stages: number;
    /** Lines left out (no word, too long, a repeat, the header). */
    skipped: number;
    /** Words with no meaning yet: cards once a model has written and checked one. */
    waitingTranslation: number;
    /** Cards waiting for an example sentence. */
    waitingExample: number;
    /** A task writing them started now. */
    modelWork: boolean;
    taskId: string | null;
}

export interface FeedNoticeCard {
    key: string;
    kind: 'notice';
    message: string;
    /** Said by this device of itself (`src/offline/engine/across.js`): no longer so once the computer is back. */
    away?: true;
}

/**
 * What the stream offers a course now and then (server/lookBack.js): a look
 * back over what it has taught, the one left open, or the full mock in the
 * weeks before a real exam.
 */
export type LookBackOffer =
    | { kind: 'look_back'; projectId: number; questions: number }
    | { kind: 'resume'; projectId: number; sittingId: number; answered: number; questions: number }
    | { kind: 'mock'; projectId: number; daysLeft: number; questions: number };

/** The offer at the head of the stream's opening page; no topic of its own. */
export interface FeedLookBackCard {
    key: string;
    kind: 'lookback';
    projectId: number;
    projectName: string;
    projectColor: string;
    offer: LookBackOffer;
}

/**
 * Where a course's written lessons end on the home or course stream and its
 * cards begin (`reviews-<course>`, server/feed.js): the page says there what
 * comes next (`FeedResponse.courseNext`), not a run of cards with no word on why.
 */
export interface FeedReviewsCard {
    key: string;
    kind: 'reviews';
    projectId: number;
    projectName: string;
    projectColor: string | null;
}

export type FeedCard =
    | FeedLessonCard
    | FeedQuestionCard
    | FeedFlashcardCard
    | FeedRecallCard
    | FeedReaskCard
    | FeedCheckpointCard
    | FeedPracticeCard
    | FeedRevisitCard
    | FeedNoticeCard
    | FeedLookBackCard
    | FeedReviewsCard;

/**
 * What comes next where a course's lessons ran out (`courseNext`, by course):
 * the topic whose next part is being written, or failed to be (the
 * `LessonWrite` facts), or the next topic and the day it is planned for.
 */
export type CourseNext =
    | (LessonWrite & { title: string; part?: number })
    | { state: 'later'; nodeId: number; title: string; date: string | null };

export interface FeedStats {
    itemsDoneToday: number;
    lessonsReadToday: number;
    questionsAnsweredToday: number;
    accuracyToday: number | null;
    cardsReviewedToday: number;
    newCardsIntroducedToday: number;
}

export interface FeedCatchUp {
    active: boolean;
    overdueLeaves: number;
    projects: { projectId: number; name: string; overdue: number }[];
}

export interface FeedDeadline {
    projectId: number;
    name: string;
    color: string;
    deadline: string;
    daysLeft: number;
    /** The date's verdict against the learner's pace (server/paceModel.js). */
    band: VerdictBand;
    /** The band as three steps: what the chip's colour reads. */
    paceStatus: 'critical' | 'falling_behind' | 'on_track';
}

/** One thing the learner actually did today (GET /api/today/activity). */
export interface TodayActivityEvent {
    /** ISO-8601, UTC — normalised server-side from two different stored shapes. */
    at: string;
    kind: 'card' | 'question' | 'lesson' | 'topic';
    /** For a question: where it was answered ('feed', or the evidence type). */
    source?: string;
    projectId: number;
    projectName: string;
    projectColor: string | null;
    nodeId: number;
    nodeTitle: string;
    title: string;
    /** Facts, worded by the dialog in the learner's language — never a sentence. */
    rating?: number;      // card: 1 Again · 2 Hard · 3 Good · 4 Easy
    score?: number;       // question: right answers …
    total?: number;       // … of this many
    part?: number;        // lesson: its part number, 0 = a lesson with no parts
    skipped?: boolean;    // topic: skipped rather than completed
    /** question: a check or quiz kept with its answers — opens as a `SittingReview`. */
    evidenceId?: number;
    /** null where the event has no right-or-wrong (a lesson, a closed topic). */
    correct: boolean | null;
}

export interface TodayActivitySummary {
    /** Distinct cards met. `cardAnswers` is ratings given — a card on the
     *  (re)learning ladder is answered more than once, so these differ. */
    cards: number;
    cardAnswers: number;
    againAnswers: number;
    lessonsRead: number;
    /** Finished or skipped; `topicsSkipped` is the skipped part of it. */
    topicsClosed: number;
    topicsSkipped: number;
    /** Feed questions only, matching the header chip exactly. */
    questionsAnswered: number;
    questionsCorrect: number;
    accuracy: number | null;
    /** Assessments taken somewhere other than the feed (mastery check, paper…). */
    otherAssessments: number;
}

export interface TodayActivity {
    date: string;
    summary: TodayActivitySummary;
    projects: { projectId: number; name: string; color: string | null; events: number }[];
    events: TodayActivityEvent[];
    /** Events beyond the payload cap, so the dialog can say "and N more". */
    truncated: number;
    /** What the study clock counted on this day, and the seven days up to it. Null from a downloaded course, which has not all of it. */
    time: {
        totalMs: number;
        byActivity: StudyTimeByActivity;
        topics: StudyTimeTopic[];
        week: { day: string; ms: number }[];
    } | null;
}

/** One topic's share of a day (server/studyTime.js `dayStudyTime`). */
export interface StudyTimeTopic {
    nodeId: number;
    nodeTitle: string;
    projectId: number;
    projectName: string;
    projectColor: string | null;
    ms: number;
}

/** Milliseconds per activity; an activity never done is absent. */
export type StudyTimeByActivity = Partial<Record<import('./utils/studyTime').StudyActivity, number>>;

/** A topic, or a section with everything under it (`GET /api/study-time/nodes/:id`). */
export interface NodeStudyTime {
    totalMs: number;
    byActivity: StudyTimeByActivity;
    /** Newest first, at most 60; `moreDays` counts the rest. */
    days: { day: string; ms: number }[];
    moreDays: number;
    studyDays: number;
    firstDay: string | null;
    lastDay: string | null;
    /** The UTC day the clock started in this library. */
    countedSince: string | null;
    /** The course is older than the clock, so this is time since `countedSince`, not all of it. */
    predates: boolean;
}

/** A project's time (`GET /api/study-time/projects/:id`). */
export interface ProjectStudyTime {
    totalMs: number;
    byActivity: StudyTimeByActivity;
    studyDays: number;
    firstDay: string | null;
    lastDay: string | null;
    bestDay: { date: string; ms: number } | null;
    /** The last fourteen UTC days, oldest first, zeros kept. */
    recent: { day: string; ms: number }[];
    /** Where the time went, most first. */
    topics: { nodeId: number; title: string; ms: number }[];
    countedSince: string | null;
    predates: boolean;
}

/** A topic the plan has for today, in the order its course teaches them. */
export interface TodayTopic {
    nodeId: number;
    title: string;
    projectId: number;
    /** Its course's name. */
    project: string;
}

export interface FeedHeaderData {
    date: string;
    /** Null from a device that holds only some of the courses (src/offline/engine/across.js): its numbers would be smaller ones in the same words. */
    stats: FeedStats | null;
    /** Absent while the server is one version behind the page. */
    topics?: TodayTopic[];
    /** Reviews owed now over every active course, as the phone counts them. Absent like `topics`. */
    reviews?: number;
    catchUp: FeedCatchUp;
    deadline: FeedDeadline | null;
    /** Today has a card about a day off or a catch-up, which `/api/breaks` draws. */
    away?: boolean;
}

// ---- Atlas (GET /api/atlas — server/atlas.js) --------------------------------

/**
 * What colour MEANS on the atlas map: how much of a region is proven (the
 * default), or which course its topics come from. Lightness carries mastery in
 * both, so choosing `course` adds a dimension rather than trading one away.
 */
export type AtlasColorMode = 'mastery' | 'course';

/**
 * Which surface the atlas is drawn on: the flat map, or Terra — the library as
 * a planet you turn.
 *
 * A preference rather than view state, like `AtlasColorMode`: a reader who
 * prefers the globe should still get the globe tomorrow.
 */
export type AtlasSurface = 'map' | 'globe';

export interface AtlasTopic {
    id: number;
    title: string;
    status: Node['status'];
    projectId: number;
    projectName: string;
    projectColor: string | null;
    mastery: number;
    attempts: number;
    /** The cards in its subtree and how many are met — present only when there
     *  are any. A deck section is worked through these rather than answered. */
    cards?: number;
    seen?: number;
    /** A section heading's topics and how many are closed (headings only). */
    topics?: number;
    closed?: number;
    /** Its project is counted in cards (`countsInCards`), so its cards are its
     *  progress. Absent = false. */
    inCards?: boolean;
    /** This topic's estimate was seeded from a twin elsewhere. */
    transferred: boolean;
    /**
     * The nearest ancestor that is ALSO on the map, or null for a root.
     *
     * Not `parent_id`: a chapter heading can be off the map for three ordinary
     * reasons (it is a note, it is a deck's pagination slice, its vector has
     * not been written yet), and an edge to something with no coordinates
     * cannot be drawn. Walking to the nearest mapped ancestor keeps the course
     * connected through the gap.
     */
    parentId: number | null;
    /** Depth in the DRAWN tree — how many mapped ancestors this topic has. */
    depth: number;
    /** A topic the course counts, not a section heading (absent on an older cached payload). */
    leaf?: boolean;
    /** When it was closed (ISO, UTC), or null. The journey's only ordering. */
    completedAt: string | null;
    /** How representative of its region — 1 = the region's most central topic. */
    centrality: number;
    /** Where it sits inside its region's bubble, in the map's coordinates. */
    x: number;
    y: number;
}

export interface AtlasRegionProject {
    id: number;
    name: string;
    color: string | null;
    /**
     * When the course began (ISO, UTC): its scheduled start, or the day it
     * entered the library. The left edge of the journey's timeline — the first
     * finish is a place ON that timeline, never the start of it.
     */
    start: string | null;
    /** What it has here, headings too, and how many of those are topics. */
    count: number;
    topics: number;
}

export interface AtlasRegion {
    id: number;
    /**
     * What the map calls this place. A model-written name where one has been
     * earned, the learner's own where they typed one, and otherwise the most
     * central topic's title with curriculum numbering stripped.
     */
    label: string;
    /** The member the medoid label came from — the name's provenance. */
    labelTopicId: number;
    /** Who named it. Decides what the region card offers to do about it. */
    labelSource: 'medoid' | 'model' | 'user';
    /** What the medoid rule would have said, so a written name is auditable. */
    medoidLabel: string;
    /**
     * The region's stable identity: a hash of the topics it started with, kept
     * while it grows. Indices renumber on every rebuild, so this is what a
     * rename addresses.
     */
    signature: string;
    /** Everything on it, headings too. How many topics that is: `topicsOf` (atlas/topicStatus.ts). */
    size: number;
    projects: AtlasRegionProject[];
    /** Drawn from more than one project: where the library actually overlaps. */
    crossProject: boolean;
    /** Its topics by how far they are; a heading is in none of the three. */
    mastery: { proven: number; learning: number; untouched: number; avg: number };
    /** Big enough to carry a label on the map. */
    isLandmark: boolean;
    /** Layout, in [-1, 1]; `radius` is in the same units. */
    x: number;
    y: number;
    radius: number;
    /**
     * Where this region sits on the GLOBE: a unit 3-vector, from a three-
     * component projection of the same centroids the flat layout uses two of
     * (`server/globe.js`).
     *
     * The globe view is a different projection of the material, not the flat
     * map wrapped round a ball — which is why this is its own coordinate and
     * not derived from `x`/`y`.
     */
    u: [number, number, number];
    /**
     * How wide the region is on the globe, as an angular radius in radians —
     * the sphere's `radius`, and derived the same way: from the cap's AREA, so
     * what tracks the topic count is the ink rather than the width.
     */
    cap: number;
    /** Radius of one topic dot inside this bubble, in the same units. */
    topicRadius: number;
    topics: AtlasTopic[];
}

/** A cross-project pair that means the same thing. `a` is the better-known side. */
export interface AtlasBridgeSide {
    id: number;
    title: string;
    projectId: number;
    projectName: string;
    projectColor: string | null;
    status: Node['status'];
    mastery: number;
}

export interface AtlasBridge {
    similarity: number;
    /** `a` is proven — this bridge is a head start waiting to be claimed. */
    proven: boolean;
    a: AtlasBridgeSide;
    b: AtlasBridgeSide;
}

/** The map with the parts of a course being written that are saved so far. */
export interface AtlasArrivals {
    atlas: AtlasData;
    /** The course's nodes by the creation screen's own names (`p0s1t2`). */
    nodes: { id: number; path: string; waits?: boolean }[];
    /** Every one of them has its vector; false when no embedding model answered. */
    ready: boolean;
}

export interface AtlasData {
    /** false when the topic space can't be read — `reason` says why. */
    available: boolean;
    reason: string | null;
    /** This computer makes no vectors, so the map will not fill by itself. */
    off?: boolean;
    /** The library has no topics at all: nothing to map, whatever the model. */
    empty?: boolean;
    stats: {
        topics: number;
        mapped: number;
        projects: number;
        regions: number;
        crossProjectRegions?: number;
        proven: number;
        learning: number;
        untouched: number;
        regionSimilarity?: number;
        regionCap?: number;
        capped?: boolean;
        regionSizeCap?: number;
        largestRegion?: number;
        /** Mapped topics carrying a usable finish date — the journey's length. */
        dated?: number;
        /** Finished topics with no usable date, which no path can place in time. */
        undated?: number;
    };
    regions: AtlasRegion[];
    bridges: AtlasBridge[];
    /** What to study next, best first (`server/studyNext.js`); absent when the map is unavailable. */
    next?: AtlasNext[];
    builtAt?: string;
}

/** A topic not yet started that sits closest in meaning to one already finished, in a course under way. */
export interface AtlasNext {
    topicId: number;
    regionId: number;
    /** The finished topic it is closest to, and that topic's name. */
    nearId: number;
    nearTitle: string;
    similarity: number;
}

/** How region naming is going (`GET /api/atlas/naming`), shown in Settings beside the naming model. */
export interface AtlasNamingStats {
    cached: number;
    newest: string | null;
    byUser: number;
    /** Regions on the last map built that the naming model has failed enough
     *  times to be left alone; null when no map has been built since the
     *  server started (nothing is claimed). */
    givenUp: number | null;
    model: string | null;
}

/** One already-proven topic a head start was borrowed from. */
export interface TransferSource {
    node_id: number;
    title: string;
    project_id: number;
    project_name: string;
    project_color: string | null;
    similarity: number;
    mastery: number;
    decayed: number;
    contribution: number;
}

/**
 * "You have studied this before, somewhere else." The seeded BKT prior for a
 * topic, plus the proven twins it came from (see server/masteryTransfer.js).
 *
 * `prior` is capped well below the mastery threshold by construction and can
 * never close a gate on its own — this is a head start on the *teaching*, and
 * the learner still proves the topic here. `spent` marks a head start the
 * learner has already answered past: worth explaining, not worth offering.
 */
export interface TransferInfo {
    prior: number;
    sources: TransferSource[];
    at: string | null;
    spent: boolean;
    /** The topic's lessons were planned as a short review (server/headStart.js). */
    review?: boolean;
}

/**
 * "Your placement answer says you know this." The seed a placement probe put on
 * a topic (server/headStart.js `getPlacementInfo`), for the chapter banner.
 * `direct` = the probe asked about this topic; `implied` = a correct answer
 * later in the same section vouched for it, and `via` names that topic (null
 * when it has since been deleted). Same `spent` / `review` meaning as a transfer.
 */
export interface PlacementHeadStart {
    prior: number;
    kind: 'direct' | 'implied';
    via: { node_id: number; title: string } | null;
    at: string | null;
    spent: boolean;
    review?: boolean;
}


/**
 * FOUR SCOPES, ONE STREAM — mirrors `composeFeed` in server/feed.js.
 * `null` is the whole library (the home feed); `project` is one course, read
 * by the same urgency rules; `node` is one topic or section, schedule
 * ignored; `practice` is saved questions from a course's weakest topics,
 * under one section or (null) anywhere in it. It lives here rather than in the store so `api.ts` can name it
 * without importing the store back.
 */
export type FeedScope = { kind: 'project' | 'node'; id: number } | { kind: 'practice'; id: number; section: number | null } | null;
/** Scopes are compared by KEY, never by identity — a fresh object is a
 *  different object, and a slow load for an old scope must not land on a new one. */
export const scopeKey = (s: FeedScope): string => (!s ? '' : s.kind === 'practice' ? `practice:${s.id}:${s.section ?? 0}` : `${s.kind}:${s.id}`);
/** Practice pressed `rounds` times on a finished topic's own page; with no topic, on the page of a course's weakest topics. */
export type FeedPractice = { nodeId: number | null; rounds: number };

export interface FeedResponse {
    date: string;
    header: FeedHeaderData;
    items: FeedCard[];
    exhausted: boolean;
    /** Set when the stream was scoped to one topic or section ("Study this"). */
    nodeId?: number | null;
    /** Set when the stream was scoped to one course. */
    projectId?: number | null;
    /** The uuid of every topic in `items`, keyed by node id (`src/offline/topicNames.ts`). */
    topics?: Record<number, string>;
    /** Head starts for the topics in `items`, keyed by node id. */
    transfers?: Record<number, TransferInfo>;
    /** Placement head starts for the topics in `items`, keyed by node id. */
    placements?: Record<number, PlacementHeadStart>;
    /** On a topic's own page: its first lesson is being written, or failed to be. */
    lessonWrite?: LessonWrite | null;
    /** On the home and course streams: the same, by topic, for each topic whose Overview stands in for its lesson. */
    lessonWrites?: Record<number, LessonWrite>;
    /** On the home and course streams: what comes next at each course's `reviews` marker, on this page or held. */
    courseNext?: Record<number, CourseNext>;
    /** On a topic's own page: its cards, and how many of them the day's limits kept off it. At the end of a course's stream: the same for its first topic with cards waiting. */
    topicCards?: TopicCards | null;
    /** On practice of a course's weakest topics: what it practises, and how many questions another round could ask. */
    weakest?: WeakestTopics & { left: number };
}

/** The cards of the topic being studied (`topicCardsLeft`, server/feed.js). */
export interface TopicCards {
    /** The topics they belong to: one, or a section's. */
    nodeIds: number[];
    total: number;
    /** New or due now, and not on the page. */
    waiting: number;
    /** The cards answered Again today. */
    missed: number[];
    /** Of a downloaded course: those whose picture or sound stayed on the computer. */
    behind?: number;
    /** On a course's stream: the topic's name. */
    title?: string;
}

/** The background writer on a topic's first lesson (`lessonWriteState`, server/feedGen.js). */
export interface LessonWrite {
    nodeId: number;
    state: 'writing' | 'failed';
    /** Why the write stopped, as the model or the writer said it. */
    reason?: string;
    /** What `plainCause` and `failureFix` read to say it in plain words. */
    httpStatus?: number | null;
    model?: string | null;
    /** Sent with a 402 only: whose credits page to link. */
    endpoint?: string | null;
    attempts?: number | null;
    looped?: boolean | null;
    emptyReply?: boolean | null;
    finishReason?: string | null;
    reasoningTokens?: number | null;
    thinkingChars?: number | null;
    final?: boolean | null;
    noModel?: boolean | null;
    /** Only the learner's yes to the model is missing (src/modelPermission.ts): nothing failed. */
    modelPermission?: boolean | null;
    messageKey?: string | null;
    params?: Record<string, unknown> | null;
}

/** Payload recorded when a lesson/question/recall card is consumed. */
export interface FeedConsumeResult {
    correct?: boolean;
    answer?: string;
    gradedBy?: 'local' | 'ai' | 'fallback' | 'run';
    read?: boolean;
    /** Explain was pressed before the answer. */
    helped?: boolean;
    /** Half right; only beside `correct` false. */
    partial?: boolean;
    /** The checker declined to judge. */
    unsure?: boolean;
}

/** Due card from any active project (GET /api/flashcards/due). */
export interface GlobalDueFlashcard extends ProjectFlashcard {
    project_id: number;
    project_name: string;
    project_color: string;
}

export interface Quiz {
    id: number;
    node_id: number;
    title: string;
    questions: QuizQuestion[];
    created_at: string;
    attempt_count?: number;
    best_score?: number | null;
}

/** A question drawn from a bank, naming where it lives so the sitting can report what it asked. */
export interface DrawnQuestion extends QuizQuestion {
    quizId?: number;
    index: number;
}

/** What a sitting reports back: which bank entries it asked, and how they went. */
/** One question of a finished sitting, as the learner saw and answered it. */
export interface SittingReviewItem {
    question: QuizQuestion;
    answer: string;
    correct: boolean;
    /** Half right; only beside `correct` false, and counted as not right. */
    partial?: boolean;
    /** The grader's own explanation, when it gave one beyond the question's. */
    explanation?: string;
}

/** A mastery check or quiz opened from the day's ledger (GET /api/today/sittings/:id). */
export interface SittingReview {
    evidenceId: number;
    kind: string;
    at: string;
    score: number;
    total: number;
    nodeId: number;
    nodeTitle: string;
    projectId: number;
    items: SittingReviewItem[];
}

/** The one word for what the app thinks a learner knows about a topic (server/evidenceTrail.js). */
export type EstimateLevel = 'none' | 'borrowed' | 'proven' | 'fading' | 'practice' | 'few' | 'close' | 'early';

/** One piece of evidence about a topic, as the trail lists it. */
export interface EvidenceRow {
    id: number;
    type: 'quiz' | 'flashcard' | 'mastery_check' | 'drill' | 'paper' | 'placement' | string;
    at: string;
    score: number;
    total: number;
    /** The gate's estimate before and after this row; null for practice and placement. */
    before: number | null;
    after: number | null;
    /** A single feed answer's question, when the bank still holds it. */
    question: string | null;
    /** That question's ref for the "this is wrong" flag. */
    ref: string | null;
    recall: boolean;
    /** A check or quiz whose answers were kept: it opens (GET /api/today/sittings/:id). */
    reviewable: boolean;
    /** Questions a report took out of this row. */
    voided: number;
}

/** GET /api/nodes/:nodeId/evidence */
export interface EvidenceTrail {
    nodeId: number;
    title: string;
    status: string;
    projectKind: 'curriculum' | 'deck';
    threshold: number;
    /** Whether proof is asked for here (Settings → Learning). Absent from an older server. */
    gateMode?: 'off' | 'advisory' | 'enforced';
    estimate: {
        level: EstimateLevel;
        /** 0..1, what every learner-facing reader prints; null with no estimate. */
        score: number | null;
        /** What the proving answers alone give; under `score` when practice lifted it. */
        answersScore: number | null;
        seed: 'placement' | 'transfer' | null;
        ownAnswers: number;
        practiceRight: number;
        practiceTotal: number;
        /** Proven by a passed sitting while the estimate is under the bar. */
        byCheck: boolean;
        lastEvidenceAt: string | null;
    };
    count: number;
    rows: EvidenceRow[];
    /** Questions missed twice or more in a row with no right answer since, most misses first.
     *  Absent from a server older than the client. */
    shaky?: ShakyQuestion[];
    /** All of them; `shaky` lists the first SHAKY_LIMIT. */
    shakyCount?: number;
}

export interface ShakyQuestion {
    question: string;
    /** The "this is wrong" flag's ref (`q:<uuid>`), or null for a question with no uuid. */
    ref: string | null;
    /** Misses since the last right answer. */
    misses: number;
}

export interface AskedQuestion {
    quizId?: number;
    index: number;
    correct?: boolean;
}

export interface Flashcard {
    id: number;
    /** The same card in every copy of the library; `id` is this database's own. */
    uuid?: string;
    node_id: number;
    /** Its course, on a card from a session over several courses. */
    project_id?: number;
    front: string;
    back: string;
    difficulty: number;
    last_reviewed: string | null;
    next_review: string | null;
    review_count: number;
    /** SM-2 ease factor (>= 1.3). Defaults to 2.5 for new cards. */
    ease_factor?: number;
    /** Last scheduled interval in days (FSRS `scheduled_days`). */
    last_interval?: number;
    /** FSRS memory state (the slow trace under FSRS-7). NULL stability = never
     *  scheduled by FSRS, which is what the SM-2 migration path in
     *  src/utils/srs.ts keys on. */
    stability?: number | null;
    /** FSRS-7's fast trace. NULL with a stability set = last scheduled by
     *  FSRS-6: the client seeds it from `stability` until the next review. */
    stability_fast?: number | null;
    /** FSRS's own difficulty, 1-10. Distinct from `difficulty` (app 0-5). */
    fsrs_difficulty?: number | null;
    /** FSRS card state: 0 New, 1 Learning, 2 Review, 3 Relearning. */
    state?: number | null;
    lapses?: number | null;
    /** Which rung of the (re)learning ladder the card is on. 0 for anything not
     *  mid-ladder. Persisted because FSRS's next step depends on it. */
    learning_steps?: number | null;
    /** The topic photo a card was made from (server/photoCards.js); reported as that photo. */
    photo_uuid?: string | null;
    /** Set on a card that asks for one covered part of a picture: the drawing and
     *  the number it asks, as the JSON string the column holds
     *  (server/pictureCovers.js `parseCovers`). `cover_set` is what the cards of
     *  one picture share. */
    covers?: string | null;
    cover_set?: string | null;
    /** Supporting lines shown under the ANSWER — a reading, an example sentence,
     *  its translation. Newline-separated; never part of the answer itself. */
    extra?: string | null;
    /** Supporting lines the deck's author printed on the QUESTION, beside the
     *  prompt — for a vocabulary deck, the example sentence, which is how Anki
     *  shows it and most of why the sentence is on the card. Read from the card
     *  TEMPLATE at import; NULL when nothing said so (a hand-made or AI-written
     *  card, or an unreadable template), and then `contextSentence` infers one
     *  line instead. */
    extra_front?: string | null;
    /** Pictures/audio for each side, as the JSON string the column holds
     *  (`{front:[{hash,kind,name,alt}],back:[…]}`). Parsed in exactly one place,
     *  `parseCardMedia` in `CardMedia.tsx` — every endpoint `SELECT *`s this
     *  column, so parsing at the render site keeps the query sites untouched. */
    media?: string | null;
    /** What the card says aloud in a language course, line by line, as the
     *  model that wrote it marked it: the JSON the column holds
     *  (server/speechMarks.js). NULL = not marked, and the rules
     *  (`spokenLine`) decide its speakers. */
    say?: string | null;
    created_at: string;
}

// Practice drills (D-023) — an AI-authored (or flashcard-degraded) mini practice
// game. The model emits ONLY this structured spec in a ```drill fence (data, not
// code), and a native React player renders the loop. That keeps drills reliable
// on any model size (no code to get wrong) and general across every subject: the
// loop is fixed, only the item bank varies.
export type DrillMode = 'choice' | 'type';

export interface DrillItem {
    /** Shown to the learner (the kana, the element symbol, the term, the date). */
    prompt: string;
    /** The correct response. */
    answer: string;
    /** Optional near-miss wrong options for choice mode; sampled from siblings when absent. */
    distractors?: string[];
    /** Optional one-line explanation revealed after answering. */
    note?: string;
    /** The card it was made from, in the flashcard drill: a report on it is a report on the card. */
    cardId?: number;
    /** The only answers this item may borrow as wrong options, when set (the
     *  flashcard drill: answers of cards of the same kind, never the whole deck),
     *  in tiers: a later tier is drawn from only once the earlier ones run out.
     *  Nothing in it means nothing fits as a wrong option: the item is typed. */
    pool?: string[][];
    /** The line the card's author printed beside the question ("de или het?",
     *  "переведите на русский"), shown in place of the drill's own label. */
    context?: string;
    /** The card's question-side media JSON (`flashcards.media`): a listening card's sound IS its question. */
    media?: string;
}

export interface DrillSpec {
    /** Informational genre tag ("recognition", "recall", …); not behavioural. */
    kind?: string;
    title?: string;
    /** Question stem, e.g. "What sound is this?". */
    promptLabel?: string;
    /** Noun for the answer, e.g. "reading" — used in labels/placeholders. */
    answerLabel?: string;
    /** Response modes offered; the player lets the learner switch when both are present. */
    modes: DrillMode[];
    items: DrillItem[];
    /** Round length + optional per-item countdown (the speed pressure). */
    target?: { count?: number; secondsPerItem?: number | null };
    /** Node this drill practises — set by the launcher so a full round records mastery. */
    nodeId?: number;
    /** That node's title, where the launcher knows it (Explain names the topic a card goes to). */
    nodeTitle?: string;
    /** Where the spec came from (AI fence vs synthesised from the node's flashcards). */
    source?: 'ai' | 'flashcards';
    /** Which drill on the topic this is (`drillKeyOf`), so its last full round can be shown again after a reload. */
    key?: string;
}

/** The last FULL round of one drill, as the server recorded it. */
export interface DrillScore {
    correct: number;
    total: number;
    at: string;
}

/** Outcome of one completed drill round, reported up for mastery recording. */
export interface DrillRoundResult {
    correct: number;
    total: number;
    /** False for a "only the ones I missed" round (a biased subset — never recorded as evidence). */
    full: boolean;
    /** Wall-clock seconds the round took. */
    seconds: number;
    /** Each scored item by its key (`drillItemKey`) and whether it was right, so a report can take one out later. */
    items?: { k: string; c: boolean }[];
    /** Beside `items`, in their order: what was answered, and its answer clock (`utils/answerClock.ts`). */
    responses?: string[];
    timings?: ({ latencyMs: number; shownMs: number } | null)[];
}

/** A line from the server: its English, its key and values (serverText()). */
type ServerLine = { error?: string; messageKey?: string; params?: Record<string, unknown> };

/** A PDF's pages that are pictures without text (server/scannedPages.js), counted by state. */
export interface FileScan extends Record<'pages' | 'read' | 'blank' | 'unread' | 'unreadable' | 'ocrOnly', number> {
    hash: string;
    running: { waiting: boolean; done: number; total: number; stopping: boolean } | null;
    /** Why the last run ended before its last page. */
    ending: ServerLine | null;
    /** What would read the rest; only on the scan's own route. `none` says why in words;
     *  `appOnly`: the learner chose "OCR only". */
    reader?: { kind: 'model' | 'ocr' | 'none'; model: string | null; appOnly?: boolean } & ServerLine;
}

export interface Document {
    id: number;
    node_id: number | null;
    project_id: number | null;
    title: string;
    content?: string;
    file_type: string;
    // Vault: original-file metadata (null for text-only docs created via API).
    original_filename?: string | null;
    file_hash?: string | null;
    file_size?: number | null;
    status?: 'ready' | 'failed' | string;
    /** Why a failed file could not be read, with the key and values it was filled from (serverText()). */
    error?: string | null;
    messageKey?: string;
    params?: Record<string, unknown>;
    page_count?: number | null;
    // Semantic-search indexing state: null/'pending' = queued/in-flight,
    // 'indexed' = vectors written, 'unavailable' = no embedding model reachable,
    // 'error' = embedding failed. Drives the Vault indexing badge.
    embedding_status?: 'pending' | 'indexed' | 'unavailable' | 'error' | null;
    // Math-recovery state for PDFs whose text layer dropped their formulas
    // (subsetted fonts, no ToUnicode). null = n/a (clean text layer or not a PDF),
    // 'running' = re-reading pages in the background, 'recovered' = formulas
    // re-read from the render, 'failed' = attempted but nothing gained, 'skipped'
    // = analysed and no recovery needed. See server/pdfRecovery.js.
    recovery_status?: 'running' | 'recovered' | 'failed' | 'skipped' | 'pending' | null;
    // JSON: { method:'vision'|'ocr'|'mixed', recovered:N, degradedPages:[…], perPage:{…} }
    recovery_meta?: string | null;
    scan?: FileScan | null;
    // Number of characters extracted for RAG (from LENGTH(content) in the list query).
    char_count?: number | null;
    created_at: string;
}

/** One entry of an answer's Sources line, matched to a document of the library
 *  (GET /api/documents/cited). */
export interface CitedFile {
    entry: string;
    id: number;
    title: string;
    /** The page the answer read, when the entry names one. */
    page: number | null;
    /** An original is stored (not a text-only document, not a failed import). */
    original: boolean;
    /** The browser shows that original (a PDF, a picture, plain text) rather than downloading it. */
    inline: boolean;
}

/** What GET /api/documents/cited says of one entry: its document, or none (`shared`: two different files carry that name). */
export type CitedDocument = CitedFile | { entry: string; id: null; shared?: boolean };

// Semantic-search (Vault embeddings) config + status, from GET /api/embeddings/status.
export type EmbeddingProvider = 'auto' | 'ollama' | 'openai';
export interface EmbeddingConfig {
    enabled: boolean;
    model: string;
    /** No model was chosen: `model` is the server's default for the endpoint. */
    modelIsDefault?: boolean;
    /** Which endpoint serves embeddings; 'auto' follows the chat provider. */
    provider: EmbeddingProvider;
    dim: number | null;
    vecAvailable: boolean;
}
export interface EmbeddingStatus {
    config: EmbeddingConfig;
    stats: {
        indexed: number;
        pending: number;
        unavailable: number;
        error: number;
        total: number;
        vectors: number;
    };
    probe: { ok: boolean; dim?: number | null; model?: string | null; reason?: string; error?: string; messageKey?: string; noModel?: boolean } | null;
    /** The connection makes no embeddings at all (a chat-only one, or none). */
    refused?: boolean;
}

// Per-file result returned by POST /api/documents/upload.
export interface UploadedDocument {
    ok: boolean;
    id: number;
    title: string;
    file_type?: string;
    /** Null for a text-only file (`text_only`). */
    file_hash?: string | null;
    file_size?: number;
    page_count?: number | null;
    status: 'ready' | 'failed' | string;
    chunks?: number;
    /** Over the 100 MB keep limit: read for its text, its original not stored. */
    text_only?: boolean;
    /** Its text ran past the characters that are read; the rest is not used. */
    truncated?: boolean;
    error?: string;
    messageKey?: string;
    params?: Record<string, unknown>;
    /** `no_room`: refused before it was written (server/storageRoom.js). */
    reason?: string;
}

/**
 * A file dropped into the New project dialog, read by the server before the
 * project exists (POST /api/documents/staged). `id` is the staging id a
 * creation claims; `structure` is what the outline will be built from.
 */
export type StagedDocument =
    | {
        ok: true;
        id: string;
        title: string;
        file_type: string;
        file_size: number | null;
        page_count: number | null;
        /** Characters of real text (page marks not counted). */
        char_count: number;
        /** A scan with no text layer: it goes into the project but cannot shape the outline. */
        noText: boolean;
        scan?: FileScan | null;
        /** Over the 100 MB keep limit: read for its text, its original not stored. */
        textOnly: boolean;
        /** Its text ran past the characters that are read; the rest is not used. */
        truncated: boolean;
        suggestedTitle: string;
        /** `metadata`: the file's own title (offered as the name); `filename`: made from its name. */
        titleFrom: 'metadata' | 'filename';
        structure: {
            method: 'bookmarks' | 'contents' | 'headings' | 'none';
            sections: number;
            top: string[];
            topCount: number;
        };
        /** The language the file is written in (catalog code), or null when unsure. */
        language: string | null;
        /** Read from a link in the New course window (a page, a video, a PDF
         *  behind a link), or a transcript pasted for a video. Null for a file. */
        source?: { kind: 'page' | 'video' | 'pdf' | 'file'; url: string | null; host: string | null; minutes: number | null; pasted: boolean } | null;
    }
    | { ok: false; title: string; error: string; reason: 'no_text' | 'unreadable' | 'no_room' | 'not_kept' };

export type AIProvider = 'ollama' | 'openai';

export interface AIStatus {
    provider: AIProvider;
    ollamaUrl: string;
    /** OpenAI-compatible API root (llama-swap, llama.cpp, LM Studio, OpenRouter, …) */
    baseUrl: string;
    /** A key will be SENT with calls to `baseUrl` (saved, and bound to its origin). */
    hasApiKey: boolean;
    /** The origin the saved key belongs to. */
    apiKeyOrigin?: string;
    /** A key is saved but belongs to another origin, so it is not being sent. */
    apiKeyWithheld?: boolean;
    /** False when this library has never connected a model (`aiConnected`, server/aiConnections.js). */
    connected?: boolean;
    /** False when the assistant could not answer: AI off, or no model on the list its turn reads. */
    chatReady?: boolean;
    /** The same for writing a course (the `courses` job). */
    coursesReady?: boolean;
    /** False when a course started now would be refused: no model for it, none
     *  that answers (`available` is the main model's alone), or an extension
     *  holds every model back for now (a spent allowance). */
    coursesNow?: boolean;
    /** The same for a word list the assistant offers (the `questions` job writes it). */
    wordsNow?: boolean;
    /** The server sets the model itself and refuses a change to it (an
     *  extension's `settingRefusal` on the provider), so no screen offers one. */
    modelFixed?: boolean;
    /** The learner has not said yes to this model yet, where a deployment asks first (src/modelPermission.ts). */
    modelPermission?: 'needed';
    /** Who answers the assistant: the `conversation` job's first model, which can differ from `model`. */
    chatModel?: ModelIdentity | null;
    /** How requests are written: `chatgpt` is a plan signed in to, at OpenAI's address. */
    apiFormat?: string;
    model: string;
    enabled: boolean;
    available: boolean;
    /** Not available on purpose and for now (the site or the account has AI paused); `error` says it whole. */
    paused?: boolean;
    models?: { name: string }[];
    error?: string;
}

export interface ConfirmDialogState {
    isOpen: boolean;
    title: string;
    message: string;
    confirmLabel: string;
    cancelLabel: string;
    // danger = destructive (delete/remove), warning = reversible-but-notable,
    // info = benign confirmation (e.g. bulk upload) — never red/trash.
    variant: 'danger' | 'warning' | 'info';
    /** The answer the message advises, which gets the filled button: `cancel` where going ahead is the lesser choice. */
    advise?: 'cancel';
    resolvePromise: ((value: boolean) => void) | null;
}

export interface ShowConfirmOptions {
    title: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
    variant?: 'danger' | 'warning' | 'info';
    advise?: 'cancel';
}

// Study Dashboard Types

export interface DashboardFlashcardDeck {
    categoryId: number;
    categoryTitle: string;
    totalCards: number;
    dueCount: number;
    weakCount: number;
}

/** A course's weakest group of topics, to practise (server/weakest.js). `section` null: the whole course. */
export interface WeakestTopics {
    section: number | null;
    title: string | null;
    topics: { nodeId: number; title: string }[];
}

export interface DashboardQuizAttempt {
    score: number;
    total: number;
    node_title: string;
    quiz_title: string;
    created_at: string;
}

export interface DashboardTodayTopic {
    id: number;
    title: string;
    status: string;
    scheduled_start: string | null;
    scheduled_end: string | null;
    parent_id: number | null;
}

export interface DashboardOverdueTopic {
    id: number;
    title: string;
    status: string;
    scheduled_end: string;
    parent_id: number | null;
    daysOverdue: number;
    /** Still overdue, and the learner already knows it (server/readyToProve.js). */
    readyToProve?: boolean;
}

export interface DashboardMilestoneSegment {
    id: number;
    title: string;
    completed: boolean;
    skipped?: boolean;
}

export interface DashboardReviewTopic {
    id: number;
    title: string;
    masteryScore: number;
    /** Time-faded mastery estimate; the honest "current" score for this card. */
    decayedScore?: number;
    status: string;
    lastReviewed: string | null;
}

export interface DashboardMilestone {
    id: number;
    title: string;
    percentage: number;
    completed: number;
    total: number;
    segments?: DashboardMilestoneSegment[];
}

/** A head start standing on "Next up" (server/headStart.js `headStartFor`);
 *  `review` when its lessons really were planned as a short review. */
export interface DashboardHeroHeadStart {
    prior: number;
    source: 'placement' | 'transfer';
    review: boolean;
    /** Answered here since, in agreement: it still shapes the teaching, but
     *  it is no longer an offer (the banner's `spent`). */
    spent: boolean;
}

export interface DashboardData {
    todaySchedule: DashboardTodayTopic[];
    overdueTopics: DashboardOverdueTopic[];
    heroTask: ((DashboardTodayTopic | DashboardOverdueTopic) & { headStart?: DashboardHeroHeadStart | null }) | null;
    milestones: DashboardMilestone[];
    reviewTopics?: DashboardReviewTopic[];
    /** True when the learner has proven at least one topic (drives the "all fresh" empty state). */
    provenTopics?: boolean;
    flashcardSummary: {
        totalCards: number;
        /** Reviews OWED — never-seen cards are not a debt (server/decks.js). */
        dueCount: number;
        /** Unseen cards today's allowance still permits. */
        newAvailable: number;
        newPerDay: number;
        introducedToday: number;
        weakCount: number;
        retention: number | null;
        decks: DashboardFlashcardDeck[];
    };
    quizSummary: {
        totalQuizzes: number;
        averageScore: number | null;
        recentAttempts: DashboardQuizAttempt[];
    };
    insights: string | null;
    pace: PaceData | null;
    /** Null while no two topics of a section are both answered and weak. */
    weakest: WeakestTopics | null;
    stats: {
        totalNodes: number;
        completedNodes: number;
        progressPercent: number;
        daysUntilDeadline: number | null;
        /** A model wrote its topics (server/itemReports.js `courseWriter`): said once, on the course page. */
        writtenBy?: { model: string | null } | null;
    };
}

export interface ProjectFlashcard extends Flashcard {
    node_title?: string;
    /** On the due lists (`src/offline/topicNames.ts`). */
    node_uuid?: string;
    parent_id?: number | null;
    categoryTitle?: string;
    categoryId?: number | null;
}

//
// Unified Search Types
//

export type SearchMatchType = 'exact' | 'contains' | 'wordStart' | 'trigram' | 'levenshtein' | 'fuzzy';

export interface SearchMatchRange {
    start: number;
    end: number;
}

export interface SearchProjectResult {
    type: 'project';
    projectId: number;
    title: string;
    color: string;
    icon: string;
    matchField: string;
    snippet: string;
    matchRanges: SearchMatchRange[];
    /** Found only by a near-miss (a misspelt word). */
    fuzzy?: boolean;
    score: number;
}

export interface SearchNodeResult {
    type: 'node';
    projectId: number;
    projectName?: string;
    projectColor?: string;
    nodeId: number;
    title: string;
    status: string;
    matchField: string;
    snippet: string;
    matchRanges: SearchMatchRange[];
    /** Found only by a near-miss (a misspelt word). */
    fuzzy?: boolean;
    score: number;
}

export interface SearchResourceResult {
    type: 'resource';
    resourceId: number;
    projectId: number;
    projectName?: string;
    projectColor?: string;
    nodeId: number;
    nodeTitle?: string;
    title: string;
    url: string;
    resourceType: string;
    matchField: string;
    snippet: string;
    matchRanges: SearchMatchRange[];
    /** Found only by a near-miss (a misspelt word). */
    fuzzy?: boolean;
    score: number;
}

export interface SearchDocumentResult {
    type: 'document';
    projectId: number;
    projectName?: string;
    projectColor?: string;
    documentId: number;
    nodeId: number | null;
    title: string;
    matchField: string;
    snippet: string;
    matchRanges: SearchMatchRange[];
    /** Found only by a near-miss (a misspelt word). */
    fuzzy?: boolean;
    score: number;
}

/** One row of Settings found by search (`server/settingsSearch.js`); its
 * strings arrive already in the interface language. */
export interface SearchSettingResult {
    type: 'setting';
    id: string;
    page: string;
    /** Opens the page at the row and highlights it, e.g. `/settings#general/theme`. */
    href: string;
    title: string;
    pageLabel: string;
    /** Empty when the row has no group heading. */
    groupLabel: string;
    matchField: string;
    /** The word or phrase that matched when it is not in the title ("dark" for Theme); else empty. */
    matched: string;
    matchRanges: SearchMatchRange[];
    score: number;
}

export type SearchResultItem = SearchProjectResult | SearchNodeResult | SearchResourceResult | SearchDocumentResult | SearchSettingResult;

export interface SearchResults {
    projects: SearchProjectResult[];
    nodes: SearchNodeResult[];
    resources: SearchResourceResult[];
    documents: SearchDocumentResult[];
    /** Absent from a server older than this field. */
    settings?: SearchSettingResult[];
}

export interface SearchSuggestion {
    type: 'node';
    projectId: number;
    projectName?: string;
    projectColor?: string;
    nodeId: number;
    title: string;
    status: string;
}
/**
 * One project's row of `GET /api/schedule/overview`, read by the Projects page's
 * line about courses behind schedule (`projects/behind.ts`).
 *
 * Carries BOTH the declared project window (`start_date`/`deadline`) and the
 * true extent of its scheduled leaves, because the two can disagree and the
 * page's job is to say so ("Some topics are planned outside the course's dates")
 * rather than hide it behind one tidy range.
 */
export interface ScheduleOverviewRow {
    id: number;
    uuid?: string;
    name: string;
    color: string;
    icon: string;
    position: number;
    status?: 'active' | 'completed' | 'archived';
    start_date: string | null;
    deadline: string | null;
    /** 1 = the deadline is an exam date marked "cannot move". */
    deadline_fixed?: number;
    study_days: string;
    /** Leaves still open — the number a reschedule would move. */
    openLeaves: number;
    totalLeaves: number;
    scheduledLeaves: number;
    firstScheduledStart: string | null;
    lastScheduledEnd: string | null;
    /** Cards in the project, and how many have been met at least once — the
     *  same pair the Projects grid counts. A collection of cards has no topics
     *  to report, so this is what it reports instead. */
    cardCount: number;
    seenCardCount: number;
    /** May its topics be taught (`projectTeaches`)? With `totalLeaves`, this
     *  decides whether the card is measured in topics or in cards. */
    teaches: boolean;
    /** Where the plan says you should be against where you are. Null when the
     *  project has no window — there is nothing to be behind. The sentence is
     *  built on the client: server-written text stays English. */
    pace: {
        paceStatus: PaceStatus;
        expectedProgress: number;
        actualProgress: number;
        /** expected − actual, in points. Negative is ahead. */
        drift: number;
        totalDays: number;
    } | null;
    /** The date judged against the learner's own pace; null without a date. */
    verdict: PaceVerdict | null;
}

export interface ScheduleOverview {
    projects: ScheduleOverviewRow[];
    today: string;
}

/* --- Authoring a course with an external chat model ----------------------- *
 * Two prompts, because one chat reply cannot hold both a curriculum and its
 * teaching (see server/authoringBrief.js for the measurement). Pass one writes
 * the tree; pass two fills one phase with real material and is merged into the
 * project that already exists.
 * -------------------------------------------------------------------------- */

export interface OutlineBriefFields {
    subject?: string;
    level?: string;
    goal?: string;
    depth?: string;
    language?: string;
    /** YYYY-MM-DD: the brief then says how many topics fit before it. */
    deadline?: string;
}

export interface AuthoringPhase {
    id: number;
    title: string;
    leaves: number;
    withMaterial: number;
}

export interface AuthoringPhases {
    project: { id: number; name: string };
    phases: AuthoringPhase[];
}

export interface MaterialBrief {
    prompt: string;
    phase: { id: number; title: string } | null;
    leaves: number;
}

export interface MaterialMergeResult {
    added: number;
    topics: { title: string; readings: number; replaced: boolean }[];
    unmatched: { title: string; reason: string }[];
    warnings: string[];
}

/** Identity of the running build. Served by `GET /api/version` — one source of
 *  truth, so a bug report and the update check can never disagree about what is
 *  running. `commit` is null on an unpacked copy with no `.git` and no build arg. */
export interface AppVersion {
    version: string;
    commit: string | null;
    commitShort: string | null;
    builtAt: string | null;
    node: string;
    platform: string;
    deployment: 'docker' | 'git' | 'source';
    updateCommand: string | null;
    repoUrl: string;
}

/** Which releases an install is offered (server/version.js). */
export type UpdateChannel = 'stable' | 'nightly';

/** A published release, as the update check reports it. The last three are
 *  absent on an answer stored before channels existed. */
export interface ReleaseInfo {
    version: string;
    tag: string;
    name: string | null;
    url: string;
    publishedAt: string | null;
    prerelease?: boolean;
    channel?: UpdateChannel;
    /** The release's manifest.json (per platform: zip URL, size, SHA-256), or
     *  null for a release that has none (1.0.0). */
    manifestUrl?: string | null;
    /** Bytes of this platform's whole package: the most an update downloads. */
    packageSize?: number | null;
    /** What changed since the running version (server/version.js `notesSince`).
     *  Absent from an answer stored before notes existed. */
    notes?: ReleaseNotes;
}

/** One release's notes as the app shows them. */
export interface ReleaseNote {
    version: string;
    publishedAt: string | null;
    /** A full release's headline; null for a nightly. */
    title: string | null;
    items: string[];
    /** Lines not kept. */
    more: number;
    /** Lines the release build marked as not news for a learner (build,
     *  tests, tooling): counted, never listed. Absent in an older answer. */
    technical?: number;
    /** Library bumps, counted rather than listed. */
    libraries: number;
    /** Per line of `items`: `big` is always shown, `small` folds under a
     *  count. Absent when the release does not size its lines: then every
     *  line is shown. */
    sizes?: Array<'big' | 'small'>;
    /** The headline and lines per interface language code, when the release
     *  carries them (`en` may reword the English); absent means English only. */
    local?: Record<string, { title: string | null; items: string[] }>;
}

export interface ReleaseNotes {
    /** Newest first. */
    releases: ReleaseNote[];
    /** Releases not kept. */
    omitted: number;
    /** On `install.notes`: the version they were written for coming from. */
    from?: string | null;
}

/** What `/api/install-count` answers (server/installCount.js). `counts` is false
 *  for a copy that is not one to count: a checkout, a hosted site. */
export type InstallCountStatus = { counts: false } | {
    counts: true;
    on: boolean;
    /** Switched off where the app is started: the switch cannot turn it on. */
    byEnvironment: boolean;
    ask: 'question' | 'notice' | null;
    details: { version: string; system: string; chip: string };
    /** Whether this device may answer for the copy, as for updates. */
    controls: boolean;
};

/** What `GET /api/updates` answers. `available` is false whenever the check
 *  could not tell — "I don't know" must never render as "you are behind".
 *  `ahead` means this install is newer than its channel's newest release (a
 *  nightly switched to stable): nothing is offered until one passes it. */
export interface UpdateStatus {
    enabled: boolean;
    channel: UpdateChannel;
    current: string;
    latest: ReleaseInfo | null;
    available: boolean;
    ahead: boolean;
    checkedAt: string | null;
    error: string | null;
    /** The key `error` was filled from, and its values: shown with storedError() (src/utils/serverText.ts). */
    errorKey?: string | null;
    errorParams?: Record<string, unknown> | null;
    repoUrl: string;
    deployment: 'docker' | 'git' | 'source' | 'desktop';
    updateCommand: string | null;
    throttled?: boolean;
    /** The one-time "check for updates?" question has been answered. */
    asked?: boolean;
    /** False for a device in without the password: it reads the panel and
     *  presses nothing on it. Absent means it may. */
    controls?: boolean;
    /** False where whoever runs the server updates it, so no device ever can
     *  (server/extension.js `serverControls`): Settings leaves the row out.
     *  Absent means it is offered. */
    offered?: boolean;
    /** Installing on this copy (server/appUpdate.js). Absent from a server
     *  older than one-click updates. */
    install?: UpdateInstall;
}

/** What a desktop copy can do about an update, and what it is doing. */
export interface UpdateInstall {
    /** This copy can download and install an update itself. */
    supported: boolean;
    /** Why not: `docker` | `git` | `source` | `checkout` | `no-file-list` |
     *  `no-launcher` | `read-only` | `translocated` (macOS runs a temporary
     *  copy of an app opened where it was unzipped). */
    reason: string | null;
    phase: 'idle' | 'downloading' | 'ready' | 'failed';
    /** The version downloading, or staged and ready. */
    version: string | null;
    /** While downloading: `checking` the installed files it can keep,
     *  `downloading` the rest at the same time, then `finishing`. `received`
     *  and `total` are the download's bytes in every step. */
    step?: 'checking' | 'downloading' | 'finishing' | null;
    /** While downloading: how much of the whole job is done, 0 to 1, never
     *  going down. Null until it is known; absent from an older server. */
    progress?: number | null;
    received: number;
    total: number;
    /** `delta`: only changed files; `full`: the whole package. */
    mode: 'delta' | 'full' | null;
    downloadBytes: number | null;
    error: { kind: string; message: string } | null;
    /** The last install attempt, as the updater left it, until dismissed. */
    result: UpdateResult | null;
    /** This copy was just updated and the updater has not finished watching
     *  it start: `result` is about to appear. */
    trial?: boolean;
    /** What changed in the version now running, kept from the update that
     *  brought it. */
    notes?: ReleaseNotes | null;
    /** A staged version that a newer release overtook. */
    overtaken?: string | null;
}

export interface UpdateResult {
    ok: boolean;
    from?: string;
    to?: string | null;
    /** Where a failed attempt stopped: wait | verify | swap | start | rollback | updater. */
    step?: string;
    reason?: string;
    /** The system's error code when a file could not be written (ENOSPC: the disk is full). */
    code?: string | null;
    /** A version that did not start here. */
    failed?: string;
    /** What a version that would not start reported about itself. */
    said?: string;
    at?: string;
}

/**
 * One line of the local activity log (server/activityLog.js).
 *
 * There is no field here for a topic title, a prompt or an answer, and that is
 * the design rather than an omission: the log is what the SOFTWARE did, so the
 * file it exports can be handed to a developer or a coding agent without
 * reading it first. `projectTitle` is resolved on the way to the screen and is
 * never stored — a project deleted since leaves the id and no title, which is
 * itself the answer to "what happened to it".
 */
export interface ActivityEvent {
    id: number;
    at: string;
    level: 'info' | 'warn' | 'error';
    area: string;
    event: string;
    detail: string | null;
    ms: number | null;
    projectId: number | null;
    nodeId: number | null;
    projectTitle: string | null;
}

export interface ActivityStats {
    rows: number;
    problems: number;
    oldest: string | null;
    newest: string | null;
    /** The row cap: the log is a ring buffer, not an archive. */
    max: number;
    enabled: boolean;
}

/**
 * The record of a finished project (`GET /api/projects/:id/completion`).
 *
 * Returned whether or not the project is finished: `complete` is the only field
 * that decides whether anything is shown, and the rest is needed anyway when
 * the summary is reopened from the project's own menu months later.
 *
 * The effort axis is days — first to last, days with any activity, the longest
 * run of them — and `time` is the study clock's total, which exists only from
 * the day the clock started (`partial` when the course is older than that).
 */
export interface ProjectCompletion {
    complete: boolean;
    /** Already seen and dismissed. Stops the screen opening itself twice. */
    celebrated: boolean;
    /** Opened up again after an earlier ending: this one gets the short film. */
    again: boolean;
    project: {
        id: number;
        name: string;
        icon: string;
        color: string;
        status: 'active' | 'completed' | 'archived';
        deadline: string | null;
        startDate: string | null;
    };
    work: {
        fraction: number;
        /** `completed` was proven; `skipped` was closed without being proven. */
        topics: { total: number; completed: number; skipped: number };
        cards: { total: number; met: number };
    };
    effort: {
        /** Rows in `review_log`, this app's own only — never an imported revlog. */
        reviews: number;
        cardsSeen: number;
        /** Graded questions. Card ratings are reviews, not questions. */
        answers: number;
        correct: number;
        /** Null when nothing was ever asked — which is not the same as 0%. */
        accuracy: number | null;
        sittings: number;
        quizzes: number;
        papers: number;
    };
    mastery: { tracked: number; proven: number; average: number | null; threshold: number };
    span: {
        firstDay: string;
        lastDay: string;
        calendarDays: number;
        studyDays: number;
        longestStreak: number;
        bestDay: { date: string; count: number };
    } | null;
    /** Against the plan, if there was one. Positive `daysEarly` is early. */
    schedule: { deadline: string; daysEarly: number } | null;
    /** Equal-width buckets spanning first → last; null when there is no shape
     *  to see (fewer than three buckets, or no dated activity at all). */
    /** `measure` says what a bucket's `count` IS: milliseconds studied (`time`,
     *  when the clock saw the whole course) or things done (`count`). */
    timeline: { days: number; buckets: { start: string; count: number }[]; measure: 'time' | 'count' } | null;
    /** The study clock's total; null when it never ran on this project (no tile, never a zero). */
    time: {
        totalMs: number;
        studyDays: number;
        bestDay: { date: string; ms: number } | null;
        since: string | null;
        /** Something was done here before the clock started: the total is real but not the whole. */
        partial: boolean;
    } | null;
}

/**
 * The walk through a finished course (`GET /api/projects/:id/completion/scene`),
 * for the globe that ends it. Nothing in it is estimated: what nobody dated or
 * timed is null.
 */
export interface CompletionScene {
    /** In the order they were finished, the undated last. `order` is the place in the outline. */
    topics: {
        id: number;
        title: string;
        section: string | null;
        sectionId: number | null;
        order: number;
        day: string | null;
        ms: number | null;
        skipped: boolean;
    }[];
    /** Section headings: they have land on the map but are not topics. */
    headings: number[];
    /** A deck's cards by the day they were first met, the undated first. Null for a course of topics. */
    cards: { day: string | null; n: number }[] | null;
    /** What a day's value counts: milliseconds studied, or things done. */
    measure: 'time' | 'count';
    /** Every calendar day from the first to the last, the days without study with 0 and, among things done, a day only read on with a sliver. */
    days: { day: string; value: number }[];
}

/** One row of Recently deleted (GET /api/deleted, server/softDelete.js `listDeleted`). */
export interface DeletedItem {
    table: 'projects' | 'nodes' | 'resources' | 'flashcards' | 'quizzes';
    id: number;
    uuid: string | null;
    kind: 'course' | 'deck' | 'topic' | 'note' | 'link' | 'card' | 'quiz';
    title: string;
    deletedAt: string;
    /** The course it was in; null for a course or deck itself. */
    projectId: number | null;
    projectName: string | null;
    /** Rows that went with it and come back with it. */
    took: number;
    /** The cards of one picture, deleted in one go: how many. */
    cards?: number;
}

/** A device connected from Settings by scanning its QR code (server/devices.js). */
export interface ConnectedDevice {
    id: number;
    name: string;
    via: string;
    createdAt: string;
    lastSeenAt: string | null;
    /** The device this page is open on. */
    current: boolean;
    /** Whether this page may remove it: with a password set, a device's key
     *  alone removes only itself. */
    removable: boolean;
}

/** What the lock screen may say about Tailscale (`/api/auth/status`). */
export type AuthTailscaleHint = 'available' | 'other-account';

/** How much a library holds, as the first connection compares them (server/syncLibrary.js). */
export interface SyncLibraryCounts {
    courses: number;
    topics: number;
    cards: number;
    reviews: number;
    files: number;
}

/**
 * Where this computer's sync is (`GET /api/sync-client/state`, server/syncDriver.js
 * `status()`). `available: false` on any copy that cannot connect to an account
 * (a server, not the desktop app).
 */
export type SyncPhase = 'waiting' | 'checking' | 'choose' | 'off' | 'removed' | 'copying' | 'syncing' | 'paused' | 'offline' | 'error' | 'idle';
export type SyncConnectError = 'expired' | 'cancelled' | 'offline' | 'busy' | 'refused';
export type SyncBeginRefusal = 'is_master' | 'connected' | 'bad_address' | 'offline' | 'busy' | 'unreachable' | 'no_answer' | 'not_a_master';

export interface SyncState {
    available: boolean;
    /** This page is on the computer itself: only there can its browser open for the sign-in. */
    onComputer: boolean;
    /** This page may press (on the computer, or with the password). */
    mayPress: boolean;
    phase?: SyncPhase;
    defaultMaster?: string;
    /** Other computers sync with this library: it is a server, not a computer that connects. */
    isMaster?: boolean;
    connection?: { url: string; host: string; label: string | null; name: string; connectedAt: string } | null;
    /** `page` is null for a reader that is not on the computer: only its own browser can use it. */
    handover?: { page: string | null; host: string; startedAt: number; expiresAt: number } | null;
    connectError?: SyncConnectError | null;
    /** `question` goes back with the answer. `arriving`: another computer may still be sending what the account holds. */
    choice?: { question: number; here: SyncLibraryCounts; there: SyncLibraryCounts; replaced: boolean; arriving: boolean } | null;
    /** `replacing`: this computer's own library is still here, and goes once the copy is whole. `files`: the rows are done, stored files follow. */
    firstCopy?: { way: 'up' | 'down'; replacing?: boolean; files?: boolean; up: { left: number; total: number }; down: { done: number; total: number } } | null;
    /** Connected, no course here, and the account not asked yet what it holds: its courses may still come. */
    awaiting?: boolean;
    lastRound?: { at: number; sent: number; accepted: number; merged: number; refused: number; held: number; pulled: number; applied: number; waiting: number; filesUp: number; filesDown: number } | null;
    /** Rounds that brought rows from the account since the app started: moves whenever the library changed. */
    changes?: number;
    lastAttemptAt?: number | null;
    retryAt?: number | null;
    paused?: { refused: string | null; side: string | null } | null;
    /** `offline` (no answer) or `later` (the server asked to wait), while `phase` is `offline`. */
    offline?: 'offline' | 'later' | null;
    error?: { kind: string; status: number | null } | null;
    waiting?: { lines: number; inbox: number };
    kept?: number;
    /** How many of `kept` are texts a Restore replaced that had synced. */
    keptReplaced?: number;
    files?: { named: number; here: number; waiting: number; local: number; localReasons: Record<string, number> } | null;
    clockWarning?: boolean;
    storage?: { used: number; limit: number } | null;
    notices?: string[];
    backup?: { file: string; at: number } | null;
}

/** A computer that syncs with the same account. `name` is '' where it has none; a time is null where the server gave none. */
export interface SyncComputer {
    id: number;
    name: string;
    /** The computer this app runs on. */
    current: boolean;
    connectedAt: string | null;
    /** When it last reached the account: about once a minute while its app runs. */
    lastSeenAt: string | null;
}

/**
 * `GET /api/sync-client/computers`. `computers` null: no list to show (a server
 * older than the list), which is no failure. `at`: the server's clock when it answered.
 */
export interface SyncComputers {
    at: string | null;
    computers: SyncComputer[] | null;
    failed: boolean;
}

/** A version of a row the server did not take, kept on this computer (`sync_kept`). */
export interface SyncKeptItem {
    id: number;
    table: string;
    group: string | null;
    reason: string;
    detail: string | null;
    keptAt: string;
    title: string | null;
    /** For a setting: the key of its row, by which its name is found (server/settingsIndex.js). */
    setting?: string;
    /** `now`: what the course holds in its place, which a Restore would replace. */
    fields: { column: string; text: string; now?: string }[];
    /** What Restore can do with it now (server/syncRestore.js). */
    restore?: SyncRestoreState;
    /** For `topic_first`: the name of the topic to restore before it. */
    topic?: string | null;
}

export type SyncRestoreState = 'ready' | 'same' | 'deleted' | 'topic_first' | 'no_place' | 'clock' | 'by_hand' | 'no_text';

/** `made`: the row was gone and is made again; `replaced`: the text it took the place of is on the list now. */
export type SyncRestoreResult =
    | { ok: true; table: string; made: boolean; replaced: boolean }
    | { ok: false; why: Exclude<SyncRestoreState, 'ready'> | 'not_listed' };

/**
 * A QR code's address, or why there is none: `url` null and `tailscale` true
 * means Tailscale runs here but passes nothing to this app yet; `command` is
 * the line to run by hand when the app could not do it itself.
 */
export interface PairingOffer {
    url: string | null;
    expiresAt?: string;
    tailscale?: boolean;
    /** Sharing it on Tailscale was tried and did not take. */
    failed?: boolean;
    command?: string | null;
    /** Why it did not take, read from what the Tailscale CLI said; null when its status could not be read. */
    problem?: ServeProblem | null;
}

/**
 * Why `tailscale serve` did not share the app (server/devices.js
 * `serveProblemOf`). `link` (enable only) turns Serve on for the tailnet, on
 * login.tailscale.com; `reason` is the CLI's own first line (denied, other).
 */
export interface ServeProblem {
    kind: 'enable' | 'denied' | 'signed-out' | 'not-running' | 'timeout' | 'other';
    link?: string;
    reason?: string;
}

/** The parts of a course's files (server/courseParts.js). */
export interface CoursePart { title: string; depth: number; from: number | null; to: number | null; units: string[]; /** Topics still here though their part is out. */ kept: string[]; /** A course being made cannot tell whether the goal means it. */ unsure?: boolean }
export interface CourseParts {
    files: { documentId: number; title: string; parts: CoursePart[] }[];
    /** The units the course teaches now. */
    picked: string[];
    /** Left-out titles no file holds any more. */
    missing: string[];
    locked: 'writing' | 'unfinished' | null;
    ai: boolean;
    /** The last change still undoable, with the parts it added and removed. */
    undo: { id: number; added: string[]; removed: string[] } | null;
}
/** What a course being made asks (server/fileParts.js `partsQuestion`): `picked` is its own choice, taken when no answer came by `until`. */
export interface PartsQuestion { id: string; files: CourseParts['files']; picked: string[]; until: number }
/** `add`: the parts ticked now; of those, `write` are still to be written and `back` names the topics an earlier change took out. `keep`: the learner's own; of those, `skip` get marked Skipped. */
export interface CoursePartsPlan { add: string[]; write: string[]; back: string[]; remove: string[]; /** How many topics each of `remove` stands for. */ removeTopics: number[]; cards: number; keep: string[]; skip: string[]; stamp: string; ai?: boolean }
