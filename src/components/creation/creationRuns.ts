/**
 * Every AI project creation this page knows about, and the one being looked at.
 *
 * WHY THIS IS NOT THE GRID'S STATE. Held as `useState`s inside ProjectsGrid, a
 * creation is one run owned by one component, with the "New course" dialog
 * doubling as its progress screen: while a project generates there is no form
 * (no empty project, no import, no second generation), and leaving the page
 * aborts the stream. So a run is a record here, keyed by the client, with its
 * stream consumed in this module — any number of runs can be live at once,
 * the form is always a form, and a run survives the page that started it.
 *
 * The server paces the runs (server/creationSlots.js: one at a time on a local
 * model server, three on a hosted API); a run that waits in line says so.
 *
 * A reloaded page reattaches from GET /api/ai/creation-status, which also keeps
 * a settled run for a few minutes WITH its outcome, so "how did it end" is read,
 * never guessed from the project row.
 */
import { create } from 'zustand';
import { api, type AIProjectProgress, type CourseLook, type CreationTrack, type ShapeBy, type SizeChoice } from '../../api';
import type { AITaskSummary, PartsQuestion, StagedDocument } from '../../types';
import type { FailureFacts } from '../../utils/failureCause';
import i18n from '../../i18n';
import { storedError } from '../../utils/serverText';
import { useStore } from '../../store';
import {
    type LiveNode, addCategories, addElements, addSubElements, markSubElementDone, markSubElementGenerating,
    markAllCreated, markCategoryGenerating, markElementGenerating, markStoppedAsCancelled, markStoppedAsFailed,
    buildLiveTreeFromDB, resumeTreeFromDB, stoppedTreeFromDB,
} from './liveTree';
import { failureReason } from '../../utils/failureCause';
import { type LogEntry, eventToLogEntry } from './creationLog';

/** The New course dialog and a run's Outline have one width and a FIXED height,
 *  so adding a file, typing a goal or switching to Import never resizes the
 *  dialog under the reader: the content changes inside a frame that stays put,
 *  and what does not fit scrolls. */
// 44rem holds the form with several sources and a failed link's fix open
// (35rem held only one file and cut the material list); a window lower than
// that gets 90% of its height and the rest scrolls, with the shade saying so.
// Below `sm` the dialog is the screen's width (the Modal's own `max-w` + `p-4`),
// the fields wrap and the foot stacks: there it takes up to 90% of the screen's
// height.
export const COURSE_DIALOG_SIZE = { maxWidth: 'max-w-2xl', className: 'h-[min(48rem,90dvh)] sm:h-[min(44rem,90vh)]' } as const;

export type CreationStatus ='starting' | 'live' | 'reattached' | 'complete' | 'cancelled' | 'error';

export interface CreationInput {
    name: string;
    description: string;
    color: string;
    icon: string;
    language: string;
    /** Files read in the dialog before the run (POST /api/documents/staged):
     *  the course is built from them, and the project keeps them. A run that
     *  fails before it made a project leaves them staged, so "Back" has them. */
    documents: StagedDocument[];
    /** The form's Size row; absent = Auto. */
    size?: SizeChoice;
    /** The form's Deadline row, YYYY-MM-DD; absent or '' = none. */
    deadline?: string;
    /** The title the app picked the icon and colour for, '' when it has not yet;
     *  absent when they are the learner's own (useCourseLook). */
    lookFor?: string;
}

export interface CreationRun {
    key: string;
    runId: string | null;
    /** This attempt's chip in the task dock: cleared when a new attempt
     *  replaces it, or the dock says "failed" about a course that finished. */
    taskId: string | null;
    input: CreationInput;
    name: string;
    /** What this run's picture is drawn from: `name` may still change. */
    seed: string;
    color: string;
    projectId: number | null;
    status: CreationStatus;
    /** The last frame's pipeline phase, and what it said (a key, never prose). */
    phase: string;
    messageKey: string | null;
    params: Record<string, unknown> | null;
    currentCategory: string | null;
    currentElement: string | null;
    currentSubElement: string | null;
    queuePosition: number | null;
    track: CreationTrack | null;
    /** Client clock when `track` arrived — the countdown runs from here. */
    trackAt: number;
    tree: LiveNode[];
    /** What the run judged the course to be (server/courseShape.js), once it
     *  has: a short course's tree is one level of topics. */
    shape: 'short' | 'phased' | null;
    /** What judged it: 'bounds' = the material's length alone. */
    shapeBy: ShapeBy | null;
    /** The size the learner picked in the form, as the run read it. */
    sizeChoice: SizeChoice | null;
    /** How many topics a short course's write made; `tree` follows the
     *  database after a reload, which the learner may have added to since. */
    topicsWritten: number | null;
    /** Parts of the files the goal did not ask for; null until the outline came in
     *  a stream of this session (after a reload the course's row has them). */
    leftOut: string[] | null;
    /** The run waits for the learner to say which parts to teach (PartsQuestion.tsx). */
    question: PartsQuestion | null;
    log: LogEntry[];
    model: string;
    summary: string;
    thinking: string;
    totalResources: number;
    error: string | null;
    /** The key `error` was filled from, and its values: drawn with storedError(). */
    errorKey: string | null;
    errorParams: Record<string, unknown> | null;
    /** The part of the server's failure record the screen names the cause from
     *  (utils/failureCause.ts); screenFailure in createProject.js picks it. */
    failure: FailureFacts | null;
    /** Client clock. */
    startedAt: number;
    finishedAt: number | null;
    /** How many times this run was continued after it stopped. Each
     *  continuation's log lines get their own ids, so its steps are added
     *  below the first run's instead of overwriting them. */
    attempt: number;
    /** Is `input` what the run was started from? A run picked up after a reload
     *  knows only its name, so "Try again" would start a different course. */
    inputKnown: boolean;
    /** Writes parts put into a finished course (CourseParts.tsx), so its end is a change, not a new course. */
    changes?: boolean;
    /** False from a reload until the outline this run already had is read. */
    outlineRead: boolean;
}

interface RunsState {
    runs: Record<string, CreationRun>;
    order: string[];
    /** The run whose screen is open, or null. */
    viewing: string | null;
    /** That screen is growing over the form it was started from. */
    rising: boolean;
    /** A form to reopen with what a failed run was started from ("Back"). */
    draft: CreationInput | null;
    /** The stopped run that still holds the draft too (`leaveToSetUp`). */
    draftOf: string | null;
}

export const useCreationRuns = create<RunsState>(() => ({ runs: {}, order: [], viewing: null, rising: false, draft: null, draftOf: null }));

const LIVE: ReadonlySet<CreationStatus> = new Set(['starting', 'live', 'reattached']);
export const isRunLive = (run: Pick<CreationRun, 'status'> | undefined | null) => !!run && LIVE.has(run.status);

// ---- internal plumbing -----------------------------------------------------

const controllers = new Map<string, AbortController>();
const treeSig = new Map<string, string>();
const thinkingVersion = new Map<string, number>();
let pollTimer: number | null = null;

const patch = (key: string, fn: (run: CreationRun) => Partial<CreationRun>) => {
    useCreationRuns.setState(s => {
        const run = s.runs[key];
        if (!run) return s;
        return { runs: { ...s.runs, [key]: { ...run, ...fn(run) } } };
    });
};

const upsertLog = (log: LogEntry[], entry: LogEntry | null): LogEntry[] => {
    if (!entry) return log;
    const i = log.findIndex(e => e.id === entry.id);
    if (i < 0) return [...log, entry];
    const next = log.slice();
    next[i] = entry;
    return next;
};

const settleLog = (log: LogEntry[], status: LogEntry['status']): LogEntry[] =>
    log.some(e => e.status === 'running') ? log.map(e => (e.status === 'running' ? { ...e, status } : e)) : log;

// A reloaded page keeps what the stream wrote to the log: the server's
// snapshot rebuilds the tree, the phase and the thinking, but not the lines.
const LOG_STORE = 'ai-creation-logs';
const LOG_TTL_MS = 24 * 60 * 60 * 1000;
function readSavedLogs(): Record<string, { log: LogEntry[]; savedAt: number }> {
    try { return JSON.parse(localStorage.getItem(LOG_STORE) || '{}') || {}; } catch { return {}; }
}
let saveTimer: number | null = null;
function saveLogsSoon() {
    if (saveTimer) return;
    saveTimer = window.setTimeout(() => {
        saveTimer = null;
        try {
            const saved = readSavedLogs();
            const now = Date.now();
            for (const [id, v] of Object.entries(saved)) if (now - v.savedAt > LOG_TTL_MS) delete saved[id];
            for (const run of Object.values(useCreationRuns.getState().runs)) {
                if (run.runId && run.log.length) saved[run.runId] = { log: run.log.slice(-300), savedAt: now };
            }
            localStorage.setItem(LOG_STORE, JSON.stringify(saved));
        } catch { /* a full or blocked storage costs the log, never the run */ }
    }, 2000);
}
function forgetSavedLog(runId: string | null) {
    if (!runId) return;
    try {
        const saved = readSavedLogs();
        delete saved[runId];
        localStorage.setItem(LOG_STORE, JSON.stringify(saved));
    } catch { /* see above */ }
}

function newRun(key: string, input: CreationInput, over: Partial<CreationRun> = {}): CreationRun {
    // A course from files with no name typed is called after its first file
    // until the server names it.
    const firstFile = input.documents.find(d => d.ok);
    const name = input.name.trim() || (firstFile?.ok ? firstFile.suggestedTitle : '') || input.name;
    return {
        key, runId: null, taskId: null, input, name, seed: name || key, color: input.color, projectId: null,
        status: 'starting', phase: '', messageKey: null, params: null,
        currentCategory: null, currentElement: null, currentSubElement: null,
        queuePosition: null, track: null, trackAt: Date.now(),
        tree: [], shape: null, shapeBy: null, sizeChoice: null, topicsWritten: null, leftOut: null, question: null, log: [], model: '', summary: '', thinking: '', totalResources: 0,
        error: null, errorKey: null, errorParams: null, failure: null, startedAt: Date.now(), finishedAt: null,
        attempt: 0, inputKnown: true, outlineRead: true,
        ...over,
    };
}

/** A run that starts to wait for an answer says so to a learner who is not on its screen, where the question opens by itself. */
function tellQuestion(key: string, question: PartsQuestion | null | undefined) {
    const { runs, viewing } = useCreationRuns.getState();
    if (!question || viewing === key || runs[key]?.question?.id === question.id) return;
    useStore.getState().addToast('info', i18n.t("Which parts should it teach?"), runs[key]?.name, { label: i18n.t("Choose parts"), run: () => openCreationRun(key) });
}

/** The learner's answer. Rejects when the run no longer waits for it. */
export async function answerParts(key: string, questionId: string, picked: string[]) {
    await api.answerCreationParts(useCreationRuns.getState().runs[key]?.runId ?? '', questionId, picked);
    patch(key, run => (run.question?.id === questionId ? { question: null } : {}));
}

/** The ticks as they stand, which the run takes when no answer comes. */
export async function draftParts(key: string, questionId: string, picked: string[]) {
    patch(key, run => (run.question?.id === questionId ? { question: { ...run.question, picked } } : {}));
    await api.answerCreationParts(useCreationRuns.getState().runs[key]?.runId ?? '', questionId, picked, true);
}

/** Fold one stream frame into the run: the same code for every run. */
function applyFrame(key: string, f: AIProjectProgress) {
    const now = Date.now();
    tellQuestion(key, f.question);
    // Its course can be changed once it is there (CourseParts.tsx).
    if (f.answered === false) useStore.getState().addToast('info', i18n.t("No answer came, so the app chose the parts"), i18n.t("You can change them when the course is ready."));
    patch(key, run => {
        const next: Partial<CreationRun> = { phase: f.phase || run.phase };
        if (f.phase) next.question = f.question ?? null;
        if (run.status === 'starting') next.status = 'live';
        if (f.runId && !run.runId) next.runId = f.runId;
        // A continuation's stream names its own task, replacing the stopped attempt's.
        if (f.taskId && f.taskId !== run.taskId) next.taskId = f.taskId;
        if (typeof f.messageKey === 'string') { next.messageKey = f.messageKey; next.params = (f.params as Record<string, unknown>) || null; }
        if (typeof f.currentCategory === 'string') next.currentCategory = f.currentCategory;
        if (typeof f.currentElement === 'string') next.currentElement = f.currentElement;
        if (typeof f.currentSubElement === 'string') next.currentSubElement = f.currentSubElement;
        if (f.phase === 'generating_elements' || f.phase === 'elements_generated') { next.currentElement = null; next.currentSubElement = null; }
        if (f.phase === 'generating_sub_elements' && !f.currentElement) { next.currentElement = null; next.currentSubElement = null; }
        next.queuePosition = typeof f.queuePosition === 'number' ? f.queuePosition : null;
        if (f.track) { next.track = f.track; next.trackAt = now; }
        if (f.projectId && !run.projectId) next.projectId = f.projectId;
        // The shell frame carries the name the identity step settled on.
        if (f.projectId && typeof f.projectName === 'string' && f.projectName) next.name = f.projectName;
        if (f.model) next.model = f.model;
        if (f.summary) next.summary = f.summary;
        if (f.thinkingChunk) next.thinking = run.thinking + f.thinkingChunk;

        let tree = run.tree;
        switch (f.phase) {
            case 'sized':
                if (f.shape === 'short' || f.shape === 'phased') next.shape = f.shape;
                if (f.by) next.shapeBy = f.by;
                if (f.size) next.sizeChoice = f.size;
                break;
            case 'topics_written':
                // A short course: its topics are the whole tree, one level.
                // Drawn as topic rows (depth 1), not as phase headings.
                if (f.topics?.length) {
                    next.topicsWritten = f.topics.length;
                    next.leftOut = f.leftOut ?? [];
                    tree = addCategories([], f.topics.map((t, index) => ({ index, title: t.title, description: t.description || '' })))
                        .map(node => ({ ...node, depth: 1 }));
                }
                break;
            case 'categories_generated':
                if (f.categories?.length) tree = addCategories(tree, f.categories);
                next.leftOut = f.leftOut ?? [];
                break;
            case 'generating_elements':
                if (f.categoryIndex !== undefined) tree = markCategoryGenerating(tree, f.categoryIndex);
                break;
            case 'elements_generated':
                if (f.categoryIndex !== undefined && f.elements?.length) tree = addElements(tree, f.categoryIndex, f.elements);
                break;
            case 'generating_sub_elements':
                // The phase too: a continuation that writes only topics sends no
                // generating_elements, and a phase's batch names no section.
                if (f.categoryIndex !== undefined) tree = markCategoryGenerating(tree, f.categoryIndex);
                if (f.categoryIndex !== undefined && f.elementIndex !== undefined) tree = markElementGenerating(tree, f.categoryIndex, f.elementIndex);
                break;
            case 'sub_elements_generated':
                if (f.categoryIndex !== undefined && f.elementIndex !== undefined && f.subElements?.length) {
                    tree = addSubElements(tree, f.categoryIndex, f.elementIndex, f.subElements);
                }
                break;
            case 'finding_resources':
                if (f.categoryIndex !== undefined && f.elementIndex !== undefined && f.subElementIndex !== undefined) {
                    tree = markSubElementGenerating(tree, f.categoryIndex, f.elementIndex, f.subElementIndex);
                }
                break;
            case 'resources_saved': {
                const rc = f.resourceCount || 0;
                next.totalResources = run.totalResources + rc;
                if (f.categoryIndex !== undefined && f.elementIndex !== undefined && f.subElementIndex !== undefined) {
                    tree = markSubElementDone(tree, f.categoryIndex, f.elementIndex, f.subElementIndex, rc);
                }
                break;
            }
            case 'complete':
                tree = markAllCreated(tree);
                break;
            case 'cancelled':
                tree = markStoppedAsCancelled(tree);
                break;
        }
        if (tree !== run.tree) next.tree = tree;

        let log = run.log;
        if (f.phase !== 'thinking') {
            const entry = eventToLogEntry(f);
            log = upsertLog(log, entry && run.attempt ? { ...entry, id: `${run.attempt}:${entry.id}` } : entry);
        }
        if (f.phase === 'complete') log = settleLog(log, 'success');
        if (f.phase === 'cancelled') log = settleLog(log, 'warning');
        if (f.error) { Object.assign(next, errorOf(f)); log = settleLog(log, 'error'); }
        if (f.failure) next.failure = f.failure;
        if (log !== run.log) next.log = log;
        return next;
    });
    if (f.phase !== 'thinking') saveLogsSoon();
}

type RunError = Pick<CreationRun, 'error' | 'errorKey' | 'errorParams'>;

/** A frame's or snapshot's failure line with its key; a line the client wrote is already in the interface language. */
function errorOf(src: { error?: string | null; errorKey?: string | null; errorParams?: Record<string, unknown> | null } | string): RunError {
    if (typeof src === 'string') return { error: src, errorKey: null, errorParams: null };
    return { error: src.error ?? null, errorKey: src.errorKey ?? null, errorParams: src.errorParams ?? null };
}

function settle(key: string, status: 'complete' | 'cancelled' | 'error', failed: RunError | null = null) {
    // Once only: a local cancel and the server's own "cancelled" frame both
    // arrive here, and the toast must not.
    if (!isRunLive(useCreationRuns.getState().runs[key])) return;
    const said = failed?.error ? failed : null;
    patch(key, run => ({
        status,
        finishedAt: run.finishedAt ?? Date.now(),
        ...(said ?? {}),
        tree: status === 'complete' ? markAllCreated(run.tree) : status === 'cancelled' ? markStoppedAsCancelled(run.tree) : markStoppedAsFailed(run.tree),
        log: settleLog(run.log, status === 'complete' ? 'success' : status === 'cancelled' ? 'warning' : 'error'),
        queuePosition: null, question: null,
    }));
    controllers.delete(key);
    const run = useCreationRuns.getState().runs[key];
    forgetSavedLog(run?.runId ?? null);
    const { loadProjects, addToast, currentProjectId, refreshNodes, loadDashboard } = useStore.getState();
    loadProjects({ silent: true });
    // The course it wrote into may be the open one.
    if (run?.projectId && run.projectId === currentProjectId) {
        void refreshNodes().catch(() => { /* the next load of the page has it */ });
        void loadDashboard(run.projectId);
    }
    // The toast is for a learner who is not watching: the open run screen says
    // the same thing in its own headline, and on a phone the toast sat on the
    // dialog's title (and stayed there through a Continue).
    if (!run || useCreationRuns.getState().viewing === key) return;
    // A failure the task bar holds is said there, with its reason, until it is
    // dismissed: a toast beside it said the same two lines twice.
    if (status === 'error' && run.taskId) return;
    if (status === 'complete') addToast('success', run.changes ? i18n.t("The new topics are ready") : i18n.t("Course \"{{newName}}\" created with AI!", { newName: run.name }));
    else if (status === 'cancelled') addToast('info', i18n.t("Creation stopped"), run.projectId ? i18n.t("Partial course saved.") : i18n.t("No course was created."));
    else addToast('error', i18n.t("“{{name}}” stopped before it was finished", { name: run.name }), run.failure ? failureReason(run.failure, i18n.t) : storedError(said ?? run));
}

// ---- starting and stopping -------------------------------------------------

/** Start a creation. Returns at once with the run's key; the stream runs here.
 *  `coming` is a look the form had asked for and did not have yet when Create was pressed, with the title it is for. */
export function startCreationRun(input: CreationInput, coming: Promise<CourseLook & { lookFor: string } | null> | null = null): string {
    const key = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    useCreationRuns.setState(s => ({
        runs: { ...s.runs, [key]: newRun(key, input) },
        order: [...s.order, key],
    }));
    void consume(key, freshStream(input));
    void coming?.then(look => {
        const made = { icon: input.icon, color: input.color };
        if (!look || !useCreationRuns.getState().runs[key] || changedByHand(key, made)) return;
        looks.set(key, { look, made });
        patch(key, run => ({ color: look.color, input: { ...run.input, ...look } }));
        wearLook(key);
    });
    return key;
}

/** Looks that came after Create, each until its course exists to wear it, beside the look it was made with. */
const looks = new Map<string, { look: CourseLook; made: CourseLook }>();
/** The run's course was given another look since it was made: that one stays. */
function changedByHand(key: string, made: CourseLook) {
    const id = useCreationRuns.getState().runs[key]?.projectId;
    const now = id ? useStore.getState().projects.find(p => p.id === id) : undefined;
    return !!now && (now.icon !== made.icon || now.color?.toLowerCase() !== made.color.toLowerCase());
}
function wearLook(key: string) {
    const late = looks.get(key);
    const id = useCreationRuns.getState().runs[key]?.projectId;
    if (!late || !id) return;
    const { look, made } = late;
    looks.delete(key);
    if (changedByHand(key, made)) return;
    api.updateProject(id, { icon: look.icon, color: look.color })
        .then(() => useStore.getState().loadProjects({ silent: true }), () => { /* it keeps the look it was made with */ });
}

type Stream = (signal: AbortSignal) => AsyncGenerator<AIProjectProgress>;

// The files were read in the dialog; the server claims them into the project
// the moment it exists, so nothing is uploaded from here.
const freshStream = (input: CreationInput): Stream => signal => api.createProjectWithAI(
    input.name, input.description, input.color, input.icon || 'brain', signal, input.language,
    input.documents.flatMap(d => (d.ok ? [d.id] : [])), input.size ?? 'auto', input.deadline ?? '',
);

async function consume(key: string, open: Stream) {
    const controller = new AbortController();
    controllers.set(key, controller);
    let listed = false;
    try {
        for await (const frame of open(controller.signal)) {
            // The api client's own frame for a broken socket carries no runId
            // (every server frame does): the run is still going on the server,
            // so follow it there rather than fail it.
            if (frame.phase === 'error' && !frame.runId && useCreationRuns.getState().runs[key]?.runId) break;
            applyFrame(key, frame);
            const run = useCreationRuns.getState().runs[key];
            wearLook(key);
            if (!listed && run?.projectId) {
                listed = true;
                useStore.getState().loadProjects({ silent: true });
            }
            if (frame.phase === 'complete' || frame.done) { settle(key, 'complete'); return; }
            if (frame.phase === 'cancelled') { settle(key, 'cancelled'); return; }
            if (frame.phase === 'error' || frame.error) { settle(key, 'error', frame.error ? errorOf(frame) : null); return; }
        }
        // The stream ended without an outcome: the socket dropped, not the run.
        // Follow it on the server's snapshot instead.
        const run = useCreationRuns.getState().runs[key];
        if (run && isRunLive(run)) {
            patch(key, () => ({ status: 'reattached' }));
            startPolling();
        }
    } catch (e: any) {
        const run = useCreationRuns.getState().runs[key];
        if (e?.name === 'AbortError' || e?.message === 'Request cancelled.') {
            // A local abort is a cancel we asked for (cancelCreationRun settles).
            if (run && isRunLive(run)) settle(key, 'cancelled');
            return;
        }
        settle(key, 'error', errorOf(e?.message || i18n.t("Something went wrong")));
    } finally {
        controllers.delete(key);
    }
}

/** `open`, clearing the dock chip of the attempt it replaces once the server
 *  has answered with a frame of its own: an attempt that never started (the
 *  server refused it, the network was down) leaves the old chip where it was.
 *  Best effort: a chip left behind has its own dismiss. */
const replacing = (taskId: string | null, open: Stream): Stream => async function* (signal) {
    let dropped = !taskId;
    for await (const frame of open(signal)) {
        if (!dropped && frame.runId) {
            dropped = true;
            api.dismissTask(taskId!).catch(() => { /* see above */ });
        }
        yield frame;
    }
};

export const canContinue = (run: CreationRun | undefined): run is CreationRun & { projectId: number } =>
    !!run && stoppedWithCourse(run);
const stoppedWithCourse = (run: Pick<CreationRun, 'status' | 'projectId'>) =>
    run.projectId != null && (run.status === 'error' || run.status === 'cancelled');

/**
 * Carry on a run that stopped with a project: the same record goes live again,
 * keeps its log, and the server writes only what the project is missing
 * (POST /api/ai/continue-creation). The outline starts from what the database
 * holds, so the frames that follow fill it in exactly as they would have.
 */
export async function continueCreationRun(key: string) {
    const run = useCreationRuns.getState().runs[key];
    if (!canContinue(run)) return;
    const { projectId, taskId } = run;
    const attempt = run.attempt + 1;
    // Live at once, so a second press finds nothing to continue.
    patch(key, () => ({
        // taskId stays the stopped attempt's until the new stream names its own
        // (applyFrame), so a Stop before that still knows which chip it replaces.
        status: 'starting', runId: null, attempt,
        phase: '', messageKey: null, params: null,
        currentCategory: null, currentElement: null, currentSubElement: null,
        queuePosition: null, track: null, trackAt: Date.now(),
        thinking: '', error: null, errorKey: null, errorParams: null, failure: null, startedAt: Date.now(), finishedAt: null,
    }));
    // Stopped again while the outline loaded, or stopped and continued anew:
    // only the latest attempt draws its outline and opens a stream.
    const current = () => {
        const now = useCreationRuns.getState().runs[key];
        return now?.status === 'starting' && now.attempt === attempt;
    };
    try {
        const tree = resumeTreeFromDB(await api.getNodeTitles(projectId));
        if (current()) patch(key, () => ({ tree }));
    } catch { /* the outline the run drew is the next best thing */ }
    if (!current()) return;
    void consume(key, replacing(taskId, signal => api.continueCreation(projectId, signal)));
}

/**
 * "Continue creating" from the course itself, when the page that watched the
 * run is gone (a reload, the app closed, another day). A run this page still
 * knows for the project is opened, and carried on if it stopped; otherwise a
 * record is made the way a stopped run's looks, and carried on: one stream
 * consumer and one screen, never a second.
 */
export function continueCreationForProject(projectId: number, name: string, color: string, changes = false) {
    const { runs, order } = useCreationRuns.getState();
    const known = order.map(k => runs[k]).filter(r => r?.projectId === projectId);
    const live = known.find(r => isRunLive(r));
    if (live) { openCreationRun(live.key); return; }
    const stopped = known.filter(r => canContinue(r)).pop();
    const key = stopped?.key ?? `continue-${projectId}-${Date.now().toString(36)}`;
    if (!stopped) {
        const input: CreationInput = { name, description: '', color, icon: '', language: '', documents: [] };
        useCreationRuns.setState(s => ({
            runs: { ...s.runs, [key]: newRun(key, input, { projectId, status: 'cancelled', inputKnown: false, finishedAt: Date.now() }) },
            order: [...s.order, key],
        }));
    }
    patch(key, () => ({ changes }));
    // A change is pressed for in a form that may hold unsaved words: its screen comes only over another run's.
    if (!changes || useCreationRuns.getState().viewing) openCreationRun(key);
    void continueCreationRun(key);
}

/** A finished run draws its course as it is now, once the course's parts were changed or changed back. */
export async function redrawFinishedRuns(projectId: number) {
    const { runs } = useCreationRuns.getState();
    const keys = Object.keys(runs).filter(k => runs[k].projectId === projectId && runs[k].status === 'complete');
    if (!keys.length) return;
    // What the run said it left out no longer holds: the course's own list does.
    for (const key of keys) patch(key, () => ({ leftOut: null }));
    try {
        const tree = resumeTreeFromDB(await api.getNodeTitles(projectId));
        for (const key of keys) patch(key, () => ({ tree }));
    } catch { /* the outline it was made with stays */ }
}

export const canRetry = (run: CreationRun | undefined): run is CreationRun =>
    !!run && run.status === 'error' && run.projectId == null && run.inputKnown;

/**
 * What the run screen's foot holds. `firstLesson`: the topic the course's Study
 * opens on has a written lesson (GET /api/feed/projects/:id/first-lesson).
 *
 * Stop creating and Close stand in the corners of the picture, not here.
 *
 *  - `live`: no button, only the line that says closing stops nothing.
 *  - `live-study`: Start Studying: the course can be studied while it is written.
 *  - `continue`: stopped with a course; carrying on comes first, and the
 *    course as it is can be opened. Not Study as well: a third button.
 *  - `finished` / `finished-study`: Go to Course, with Start Studying as the
 *    way on once the lesson is there, so a button offered mid-run stays put
 *    when the run ends.
 *  - `setup`: failed before it made a course; `close`: nothing more to do.
 */
export type RunFoot = 'live' | 'live-study' | 'continue' | 'finished' | 'finished-study' | 'setup' | 'close';

export function runFoot(run: Pick<CreationRun, 'status' | 'projectId' | 'inputKnown'>, firstLesson: boolean): RunFoot {
    const study = firstLesson && footOffersStudy(run);
    if (isRunLive(run)) return study ? 'live-study' : 'live';
    if (stoppedWithCourse(run)) return 'continue';
    if (run.status === 'complete' && run.projectId != null) return study ? 'finished-study' : 'finished';
    return run.status === 'error' && run.projectId == null ? 'setup' : 'close';
}

/** Could this run's foot offer Study: a course, live or finished. The screen
 *  asks whether the first lesson is written only then. */
export const footOffersStudy = (run: Pick<CreationRun, 'status' | 'projectId'> | undefined | null): boolean =>
    !!run && run.projectId != null && (isRunLive(run) || run.status === 'complete');

/** Start a run that failed before it made a project again, from the same
 *  input. Its files are still staged: no project claimed them. */
export function retryCreationRun(key: string) {
    const run = useCreationRuns.getState().runs[key];
    if (!canRetry(run)) return;
    forgetSavedLog(run.runId);
    treeSig.delete(key);
    thinkingVersion.delete(key);
    looks.delete(key);
    const { input, taskId } = run;
    // Sent again: the form does not offer the same course a second time. A
    // draft from another run stays.
    useCreationRuns.setState(s => (s.draftOf === key ? { draft: null, draftOf: null } : s));
    patch(key, () => newRun(key, input));
    void consume(key, replacing(taskId, freshStream(input)));
}

/** Stop one run on the server; whatever it wrote is kept. */
export async function cancelCreationRun(key: string) {
    const run = useCreationRuns.getState().runs[key];
    if (!run || !isRunLive(run)) return;
    try {
        await api.cancelProjectWithAI({ runId: run.runId, projectId: run.projectId });
    } catch { /* best effort — the local stop below still happens */ }
    controllers.get(key)?.abort();
    settle(key, 'cancelled');
}

/** Forget a SETTLED run (its screen was closed, its project opened, or the New
 *  course form took its text). A failure was read by then, so its row leaves
 *  the task bar too: nothing else would take it off. */
export function dismissCreationRun(key: string) {
    const run = useCreationRuns.getState().runs[key];
    if (!run || isRunLive(run)) return;
    if (run.status === 'error' && run.taskId) api.dismissTask(run.taskId).catch(() => { /* its own X is still there */ });
    forgetSavedLog(run.runId);
    treeSig.delete(key);
    thinkingVersion.delete(key);
    looks.delete(key);
    useCreationRuns.setState(s => {
        const runs = { ...s.runs };
        delete runs[key];
        return { runs, order: s.order.filter(k => k !== key), viewing: s.viewing === key ? null : s.viewing };
    });
}

/** What a run's screen grows out of: a pressed button (its middle, its size,
 *  its corners, its colour), and what to do once the screen covers the page. */
interface Opening { key: string; at: { x: number; y: number; w: number; h: number; r: number; fill: [number, number, number] | null } | null; covered?: () => void }
let opening: Opening | null = null;
const COVER_MS = 5000;

/** A colour as three parts of one; one that is mostly see-through has none of its own. A button under the pointer is a little so. */
function solid(color: string): [number, number, number] | null {
    const [r, g, b, a = 1] = (/^rgba?\((.+)\)$/.exec(color)?.[1] ?? '').split(/[\s,/]+/).map(Number);
    return a > 0.5 && b !== undefined ? [r / 255, g / 255, b / 255] : null;
}

/**
 * Open the screen of a run. `from`: the button it was opened with, else the
 * one that has the focus. `covered` is called once, when the screen stands
 * over the page or is gone again: the New course form stays under it until
 * then, or the page would show through between the two. A screen whose code
 * never arrives does not keep the form.
 */
export function openCreationRun(key: string, from?: Element | null, covered?: () => void) {
    if (useCreationRuns.getState().viewing !== key) {
        const active = typeof document === 'undefined' ? null : document.activeElement;
        const el = from ?? (active === document.body ? null : active);
        const r = el?.getBoundingClientRect();
        const look = el && getComputedStyle(el);
        let told = false;
        // Another screen that was still coming: its form has waited long enough.
        opening?.covered?.();
        opening = {
            key,
            at: look && r && r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, r: parseFloat(look.borderRadius) || 0, fill: solid(look.backgroundColor) } : null,
            covered: covered && (() => { if (!told) { told = true; useCreationRuns.setState({ rising: false }); covered(); } }),
        };
        if (covered) {
            window.setTimeout(opening.covered!, COVER_MS);
            useCreationRuns.setState({ rising: true });
        }
    } else covered?.();
    useCreationRuns.setState({ viewing: key });
}

/** The opening of this run's screen, for the screen itself. */
export const takeOpening = (key: string): Opening | null => (opening?.key === key ? opening : null);

/** Close the run's screen. A live run keeps going; a settled one is done with. */
export function closeCreationView() {
    const key = useCreationRuns.getState().viewing;
    useCreationRuns.setState({ viewing: null });
    if (key) dismissCreationRun(key);
}

/** Leave a stopped run to put the AI right. With nothing made yet the run is
 *  the only holder of what was typed and of its files: it stays, for Try again
 *  in the task bar, and the New course form gets them too: whichever is used
 *  first has them alone (`takeDraft`, `retryCreationRun`), so one course is
 *  made and its files are not let go from under it. One with a course stays
 *  in the task bar as well: that is where it is continued from. */
export function leaveToSetUp(key: string) {
    const run = useCreationRuns.getState().runs[key];
    if (canRetry(run)) useCreationRuns.setState({ draft: { ...run.input }, draftOf: key, viewing: null });
    else useCreationRuns.setState({ viewing: null });
}

/** "Back" from a run that never made a project: the form, with what was typed. */
export function reopenFormFrom(key: string) {
    const run = useCreationRuns.getState().runs[key];
    if (!run) return;
    // The files are still staged: the run never made a project to claim them.
    useCreationRuns.setState({ draft: { ...run.input }, draftOf: null, viewing: null });
    dismissCreationRun(key);
}
export const takeDraft = (): CreationInput | null => {
    const { draft: d, draftOf } = useCreationRuns.getState();
    if (d) useCreationRuns.setState({ draft: null, draftOf: null });
    if (d && draftOf) dismissCreationRun(draftOf);
    return d;
};

/** The dock chip of a creation: open ITS run, found by project, else by name. */
export function openCreationRunForTask(task: AITaskSummary): boolean {
    const hit = runForTask(task);
    if (!hit) return false;
    openCreationRun(hit.key);
    return true;
}

function runForTask(task: AITaskSummary): CreationRun | undefined {
    const { runs, order } = useCreationRuns.getState();
    const list = order.map(k => runs[k]).filter(Boolean);
    // The attempt it was, else its course.
    const own = list.find(r => r.taskId === task.id) || (task.projectId != null && list.find(r => r.projectId === task.projectId));
    if (own) return own;
    // By name only while one side has no course yet: two courses can share a name.
    const named = list.filter(r => r.name === task.label && (task.projectId == null || r.projectId == null));
    return named.find(isRunLive) || named[0];
}

/** What sends a failed creation again from its failure dialog, on its own
 *  screen: from the start, or on from what it wrote. A page that no longer
 *  holds the run (a reload) can still carry its course on. Undefined for a
 *  task that is no creation, or one that made no course and whose input is gone. */
export function retryForTask(task: AITaskSummary): (() => void) | undefined {
    if (task.kind !== 'create_project') return undefined;
    const run = runForTask(task);
    const { projectId } = task;
    if (!run && projectId != null) return () => continueCreationForProject(projectId, task.label, '');
    if (!run || run.status !== 'error') return undefined;
    const { key } = run;
    if (canContinue(run)) return () => { openCreationRun(key); void continueCreationRun(key); };
    return canRetry(run) ? () => { openCreationRun(key); retryCreationRun(key); } : undefined;
}

/** Is a live run writing into this project? (The project row's flag says so too.) */
export function liveRunForProject(projectId: number): CreationRun | null {
    const { runs } = useCreationRuns.getState();
    return Object.values(runs).find(r => r.projectId === projectId && isRunLive(r)) ?? null;
}

// ---- reattaching after a reload --------------------------------------------

type Snapshot = Awaited<ReturnType<typeof api.getCreationStatus>>['generations'][number];

/** Tries, and the wait between them, for a reattached run's tree when its
 *  read fails: a run already settled has no poll to retry it. */
const TREE_TRIES = 3;
const TREE_RETRY_MS = 1500;

/**
 * The log a reloaded page saved, beside what the server says the run became.
 * The page may have closed between "A short course" / "Writing the topics" and
 * the frames of the fallback to phases: the size row then says what the run
 * became, and a short write still spinning is the warning the fallback's own
 * frame would have made, never a success when the phased run completes.
 */
function reconcileShapeLog(log: LogEntry[], g: Snapshot): LogEntry[] {
    if (g.shape !== 'short' && g.shape !== 'phased') return log;
    const own = (e: LogEntry, id: string) => e.id === id || e.id.endsWith(`:${id}`);
    const same = (a: LogEntry, b: LogEntry) => a.message === b.message && a.status === b.status;
    // The same array when nothing changed: this runs on every poll.
    const replace = (rows: LogEntry[], id: string, entry: LogEntry | null) =>
        entry && rows.some(e => own(e, id) && !same(e, entry))
            ? rows.map(e => (own(e, id) ? { ...entry, id: e.id } : e))
            : rows;
    let next = replace(log, 'size', eventToLogEntry({ phase: 'sized', shape: g.shape, by: g.shapeBy, size: g.sizeChoice ?? undefined }));
    const writing = next.some(e => own(e, 'short-topics') && e.status === 'running');
    if (writing && g.shape === 'phased') {
        next = replace(next, 'short-topics', eventToLogEntry({ phase: 'topics_written', failed: true }));
    } else if (writing && g.shape === 'short' && g.topicsWritten != null) {
        // Written while the page was away: "N topics written", as its frame says.
        next = replace(next, 'short-topics', eventToLogEntry({ phase: 'topics_written', topics: Array.from({ length: g.topicsWritten }) }));
    }
    return next;
}

function applySnapshot(key: string, g: Snapshot) {
    const now = Date.now();
    tellQuestion(key, g.question);
    patch(key, run => ({
        runId: g.runId,
        taskId: g.taskId ?? run.taskId,
        phase: g.phase,
        messageKey: g.messageKey,
        params: g.params,
        currentCategory: g.currentCategory,
        currentElement: g.currentElement,
        currentSubElement: g.currentSubElement,
        queuePosition: g.queuePosition,
        track: g.track ?? run.track,
        trackAt: g.track ? now : run.trackAt,
        projectId: g.projectId ?? run.projectId,
        model: g.model || run.model,
        summary: run.summary || g.summary,
        totalResources: g.resourceTotal || run.totalResources,
        ...(g.error ? errorOf(g) : {}),
        failure: g.failure ?? run.failure,
        shape: g.shape ?? run.shape,
        shapeBy: g.shapeBy ?? run.shapeBy,
        sizeChoice: g.sizeChoice ?? run.sizeChoice,
        topicsWritten: g.topicsWritten ?? run.topicsWritten,
        leftOut: g.leftOut ?? run.leftOut,
        question: g.question ?? null,
        log: reconcileShapeLog(run.log, g),
        // No course yet: nothing to read, and what the plan brings is new.
        outlineRead: run.outlineRead || !(g.projectId ?? run.projectId),
    }));
    wearLook(key);
    if (thinkingVersion.get(key) !== g.thinkingVersion) {
        thinkingVersion.set(key, g.thinkingVersion);
        patch(key, () => ({ thinking: g.thinking || '' }));
    }
    // Rebuild the tree from the database only when the activity front moved,
    // from the rows by name only: this runs at every step of a long course.
    const sig = [g.phase, g.currentCategoryIndex, g.currentElementIndex, g.currentSubElementIndex, g.resourceTotal].join('|');
    if (g.projectId && sig !== treeSig.get(key)) {
        treeSig.set(key, sig);
        const projectId = g.projectId;
        const load = (triesLeft: number) => {
            api.getNodeTitles(projectId).then(nodes => {
                if (treeSig.get(key) !== sig) return; // a newer tick won
                // Before the build has a front, what is there was written by the
                // attempt this one carries on.
                const built = g.outcome === 'cancelled' || g.outcome === 'error' ? stoppedTreeFromDB(nodes, g, g.outcome)
                    : g.currentCategoryIndex == null ? resumeTreeFromDB(nodes, g.resourceCounts) : buildLiveTreeFromDB(nodes, g);
                // A short course's top-level rows are topics, drawn as on its stream.
                const tree = g.shape === 'short' ? built.map(node => ({ ...node, depth: 1 })) : built;
                patch(key, () => ({ tree: g.outcome === 'complete' ? markAllCreated(tree) : tree, outlineRead: true }));
            }).catch(() => {
                // Asked again on its own: a settled run has no next tick. Out of
                // tries, a live run's next tick may ask once more.
                if (treeSig.get(key) !== sig) return;
                if (triesLeft > 1) window.setTimeout(() => load(triesLeft - 1), TREE_RETRY_MS);
                else treeSig.delete(key);
            });
        };
        load(TREE_TRIES);
    }
}

async function pollOnce() {
    let generations: Snapshot[];
    try {
        ({ generations } = await api.getCreationStatus());
    } catch { return; }
    const { runs } = useCreationRuns.getState();
    for (const run of Object.values(runs)) {
        if (run.status !== 'reattached') continue;
        const g = generations.find(x => x.runId === run.runId);
        if (!g) {
            // Neither running nor recently settled: the server restarted under it.
            settle(run.key, 'error', errorOf(i18n.t('The app was closed or restarted while this was running. Anything it saved before then is kept. To finish, start it again.')));
            continue;
        }
        applySnapshot(run.key, g);
        if (g.outcome !== 'running') settle(run.key, g.outcome, errorOf(g));
    }
    if (!Object.values(useCreationRuns.getState().runs).some(r => r.status === 'reattached')) stopPolling();
}

function startPolling() {
    if (pollTimer) return;
    pollTimer = window.setInterval(() => {
        if (document.visibilityState === 'hidden') return;
        void pollOnce();
    }, 2000);
}
function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

let reattached = false;
let reattaching = false;
let reattachFailures = 0;
/** The app can open before the server answers (a desktop launch, a reload
 *  while it restarts): a failed first read is asked again a few times. */
const REATTACH_RETRY_MS = 2000;
const REATTACH_MAX_FAILURES = 5;
/**
 * Once per page: pick up every run the server is still working on (and any this
 * browser was watching that settled while it reloaded), so each has a chip, a
 * screen and a live ETA again. Done only once the server has answered.
 */
export async function reattachCreationRuns() {
    if (reattached || reattaching) return;
    reattaching = true;
    try { localStorage.removeItem('ai-creation-progress'); } catch { /* the single-run store this replaced */ }
    let generations: Snapshot[];
    try {
        ({ generations } = await api.getCreationStatus());
    } catch {
        reattaching = false;
        if (++reattachFailures < REATTACH_MAX_FAILURES) window.setTimeout(() => { void reattachCreationRuns(); }, REATTACH_RETRY_MS);
        return;
    }
    reattached = true;
    reattaching = false;
    const saved = readSavedLogs();
    const known = new Set(Object.values(useCreationRuns.getState().runs).map(r => r.runId));
    for (const g of generations) {
        if (!g.runId || known.has(g.runId)) continue;
        const mine = saved[g.runId];
        if (g.outcome !== 'running' && !mine) continue; // settled, and never watched here
        const key = g.runId;
        const input: CreationInput = { name: g.name, description: '', color: '', icon: '', language: '', documents: [] };
        useCreationRuns.setState(s => ({
            runs: { ...s.runs, [key]: newRun(key, input, {
                runId: g.runId, status: 'reattached', log: mine?.log ?? [], inputKnown: false, outlineRead: false, changes: g.changes,
                startedAt: g.startedAt || Date.now(),
            }) },
            order: [...s.order, key],
        }));
        applySnapshot(key, g);
        if (g.outcome !== 'running') settle(key, g.outcome, errorOf(g));
    }
    if (Object.values(useCreationRuns.getState().runs).some(r => r.status === 'reattached')) startPolling();
}
