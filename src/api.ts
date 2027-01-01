import type { TimeLeft } from '../server/timeLeft.js';
import type { BreaksData, CatchUpChoice, DaysOffPreview } from './components/breaks/breakData';
import { SearchProvider } from './utils/searchProviders';
import type { RepairProgress } from './components/visuals/repairProgress';
import type { ClientSettingKey } from './settingKeys';
import type { ModelIdentity } from './utils/modelNames';
import type { AnswerTiming } from './utils/answerClock';
import { newAttemptId } from './utils/attemptId';
import { dueChanged } from './utils/dueChanged';
import type { ItemReport, ItemReportTarget, ReportedVisual, ReportReason, ReportSurface, ScreenItem, WrittenBy } from './utils/itemReports';
import { todayStr } from './utils/tree';
import type { FailureFacts } from './utils/failureCause';
import { serverText } from './utils/serverText';
import { readSse } from './utils/sse';
import type { WaitingAnswer } from './offline/answerStore';
import { readServerClock } from './offline/serverClock';
import { noteTopic } from './offline/topicNames';
import { noteSource } from './offline/fromDevice';
import { answeredByServer, markUnreached, noteAnswered, noteNoAnswer, serverDown, unreachedError } from './utils/serverReach';
import { phoneApp, PhoneError, takesForms, type DueTimes } from './phoneApp';
import { phoneSignedOut, takeSignedOut } from './phoneSession';
import { filenameFrom, saveBlob } from './utils/openOrSave';
import { holdReload } from './utils/freshness';
import { sendFormThroughApp } from './utils/formThroughApp';
import { noteCancelledRefusal } from './cancelledRefusal';
import type { Cover, FoundLabel, NewPicture } from './utils/covers';
import { askForModel, asksForModel, keepRefusalQuiet, needsModelPermission } from './modelPermission';
import { trackRead } from './utils/screenSwap';
import type { ShortCourseCreate, ShortRead } from './components/shortCourses/shortCourseTypes';
import type { EmptiedRow, ExplainMarking, PhotoCreditFields, LessonRating, LessonSummary, LessonWrite, LookBackOffer, NodeText, NodeTitle, NodeUpdate, PhotoPracticeState, PhotoRoundItem, PhotoVerdict, ProjectUpdate, QuizQuestion, RetentionForecast, TopicPhotos } from './types';
import type { CourseMockDetail, ExamPaper, ExamPaperInput, MockDetail, MockExamList, MockSitting, RealExam } from './components/mockExam/mockExamTypes';
import { Project, Node, Resource, ExportData, ImportResult, ChatMessage, ChatConversation, ChatConversationHit, ChatAttachment, ChatPhoto, AttachmentRefusal, AiAction, AssistantChange, Quiz, Flashcard, Document, CitedDocument, UploadedDocument, StagedDocument, AIStatus, ScheduleConfig, ScheduleResult, PaceData, DashboardData, ProjectFlashcard, SearchResults, SearchSuggestion, FeedResponse, GlobalDueFlashcard, TodayActivity, AITaskSummary, AITaskFailure, EmbeddingStatus, EmbeddingConfig, PaperRubricPoint, PaperGradeResponse, BulkCandidate, BulkJobStatus, BulkKind, ScheduleOverview, AtlasArrivals, AtlasData, AtlasNamingStats, PlacementStatus, PlacementProbe, PlacementAnswerResult, PlacementSummary, AnkiPreview, AnkiImportResult, DeckData, OutlineBriefFields, AuthoringPhases, MaterialBrief, MaterialMergeResult, AppVersion, InstallCountStatus, UpdateStatus, UpdateChannel, ActivityEvent, ActivityStats, ProjectCompletion, CompletionScene, FeedScope, FeedPractice, FeedReadPart, FeedCheckpointCard, DrawnQuestion, AskedQuestion, DrillScore, SittingReview, SittingReviewItem, EvidenceTrail, AssistantCheck, AssistantEditKind, AssistantEditResult, AssistantEditRecord, ConnectedDevice, AuthTailscaleHint, PairingOffer, SyncState, SyncBeginRefusal, SyncComputers, SyncKeptItem, SyncRestoreResult, DeletedItem, CourseUpdatePreview, CourseUpdateSummary, OutlinePlan, OutlineStep, CourseParts, CoursePartsPlan, PartsQuestion } from './types';
import type { OutlineOp } from './utils/assistantWrites';
import type { LiveEvent, LiveHelpLevel, LiveHistory, LiveRecord, LiveState, LiveStatus, LiveWindow } from './components/live/liveTypes';
import type { TalkEvent, TalkShown, TalkStatus } from './components/talk/talkTypes';
import type { LearnerPage } from './utils/learnerPage';
import type { ExplainKind } from './utils/lessonSelection';
import type { Citation, FileScan, OpenedPassage } from './types';

const BASE = '/api';

/** GET /api/review: every review owed now over all active courses, and when the next one comes due. */
export interface ReviewStart {
    owed: number;
    courses: { id: number; name: string; color: string | null; icon: string | null; owed: number }[];
    next: string | null;
}

// When a protected request comes back 401 (session expired or gate switched on),
// the app registers a handler here so it can flip to the locked/login state
// instead of surfacing a raw error. Login failures do NOT trigger this — only
// responses flagged `authRequired` by the server's requireAuth middleware.
let onAuthRequired: (() => void) | null = null;
export function setAuthRequiredHandler(fn: (() => void) | null) {
    onAuthRequired = fn;
}

// With a password set, a change to an AI key or to where the app sends its
// requests is refused until the password is typed again (server/reauth.js,
// `reauthRequired`). The dialog that asks registers here
// (components/PasswordAgainDialog.tsx); a right answer sends the write again,
// once. Without a handler, or after "Cancel", the refusal is the error.
/** How the question ended: the right password, the person's Cancel, or the dialog went away (unmount). */
export type ReauthAnswer = 'confirmed' | 'cancelled' | 'gone';
let onReauthRequired: (() => Promise<ReauthAnswer>) | null = null;
export function setReauthHandler(fn: (() => Promise<ReauthAnswer>) | null) {
    onReauthRequired = fn;
}

// Told of every such reply, whoever handles it: what this device keeps of the
// courses is shut (src/offline/courses.ts).
let onSignedOut: (() => void) | null = null;
export function setSignedOutHandler(fn: () => void) {
    onSignedOut = fn;
}

function authRequired(body: Record<string, unknown> | null | undefined) {
    onSignedOut?.();
    // A client extension or the phone app may take a signed-out answer elsewhere (src/phoneSession.ts).
    if (takeSignedOut(body ?? {})) return;
    onAuthRequired?.();
}

/** The phone app is signed out: a request could only be refused, so none is
 *  sent. Null in a browser, and while signed in. */
function signedOutRefusal(): Error | null {
    if (!phoneApp() || !phoneSignedOut()) return null;
    return Object.assign(new Error('API error: 401'), { status: 401, data: { authRequired: true } });
}

// SSE streams go through the same relative `/api` as everything else. In dev
// that is the Vite proxy, which carries event streams (vite.config.ts disables
// the socket timeout on them); in standalone it is the same origin. The old
// dev-only shortcut to `http://<host>:3001` predates two changes it did not
// survive: Express now binds to 127.0.0.1 (so a phone on the LAN could not
// reach it at all in dev) and CORS is an origin allowlist rather than open.
const SSE_BASE = '/api';

/**
 * The learner's own time zone. A name only (`Europe/Amsterdam`); the server
 * checks it against its zone database and ignores anything it does not know.
 * Sent as `X-Time-Zone` on every call (`apiFetch`) so "today" on the server is
 * this device's day, and in each chat turn's body so the model reads "today"
 * and "tonight" on the learner's clock and not the server's.
 */
function clientTimeZone(): string | undefined {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; }
}

/**
 * Answers a read from a course kept on this device when the computer does not
 * (src/offline/deviceReplies.ts registers it). Null: not one it could answer.
 */
type DeviceReplies = (url: string, init: RequestInit & { headers: Headers }, network: (signal?: AbortSignal) => Promise<Response>) => Promise<Response> | null;
let onDevice: DeviceReplies | null = null;
export function setDeviceReplies(fn: DeviceReplies | null) {
    onDevice = fn;
}

/**
 * `fetch` for this app's API, carrying the device's zone (server/studyDay.js):
 * a phone in another zone than the desktop is served its own day. Headers the
 * caller passes are kept as passed; a FormData body still gets no
 * Content-Type, so the browser writes its boundary.
 *
 * A request that waits for the learner's yes to the model asks for it and is
 * sent again once (`modelPermission.ts`); after "Not now" its caller gets the
 * refusal. `clock` stops a caller's own timeout while the question is open.
 * `unasked`: nobody pressed for this request, so nobody is asked. `carry` sends
 * it in the place of `fetch`.
 */
type Carry = (url: string, init: RequestInit) => Promise<Response>;
type OwnInit = RequestInit & { own?: boolean };
interface AskFirst { unasked?: boolean; clock?: { stop: () => void; start: () => void }; carry?: Carry }
async function apiFetch(url: string, init: OwnInit = {}, background = false, { unasked = false, clock, carry }: AskFirst = {}): Promise<Response> {
    const sentAt = performance.now();
    const res = await sendOnce(url, init, background, carry);
    if (!needsModelPermission(res) || unasked || background) return res;
    clock?.stop();
    const answer = await askForModel(sentAt);
    // A caller that gave up while the question was open gets its cancel: nothing is sent, and nothing was refused.
    if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (answer === 'allowed') {
        clock?.start();
        return sendOnce(url, init, background, carry);
    }
    if (answer === 'declined') await keepRefusalQuiet(res, serverText);
    return res;
}

function sendOnce(url: string, init: OwnInit, background: boolean, carry: Carry = fetch): Promise<Response> {
    const refusal = signedOutRefusal();
    if (refusal) return Promise.reject(refusal);
    const headers = new Headers(init.headers);
    const zone = clientTimeZone();
    if (zone && !headers.has('X-Time-Zone')) headers.set('X-Time-Zone', zone);
    // Every answer and every silence is reported to `utils/serverReach.ts`,
    // which decides when to say the computer cannot be reached. A request the
    // caller (or our own timeout) aborted is not a silence here: `sendRequest`
    // reports its timeouts itself, and a caller's abort says nothing.
    const network = (signal = init.signal) => carry(url, { ...init, headers, signal }).then(
        (res) => {
            if (answeredByServer(res)) { noteAnswered(); readServerClock(res, init.method); }
            else noteNoAnswer(undefined, background);
            // In the phone app every kind of request may bring the news, a
            // stream or an export as well as a call.
            if (res.status === 401 && phoneApp()) {
                void res.clone().json().then((body) => { if (body?.authRequired) takeSignedOut(body); }, () => { /* not ours */ });
            }
            return res;
        },
        (err) => {
            // Nor is what the app itself could not do.
            if (!signal?.aborted && !(err instanceof PhoneError && err.code !== 'offline')) {
                noteNoAnswer(undefined, background);
                markUnreached(err, background);
            }
            throw err;
        },
    );
    return (init.own ? null : onDevice?.(url, { ...init, headers }, network)) ?? network();
}

type UploadAnswer = Pick<Response, 'ok' | 'status' | 'json'>;

/**
 * Every upload: one form, one POST. In the iPhone app the app sends it. The
 * page does not load itself again meanwhile.
 *
 * With `onProgress` (a fraction) it goes by XMLHttpRequest, because fetch
 * cannot report how far an upload is. A stop through `signal` rejects with an
 * AbortError; no answer at all rejects, in the words of `unreached` for one
 * with progress and one the app sends.
 */
function sendUpload(path: string, form: FormData, how: UploadHow = {}): Promise<UploadAnswer> {
    return postForm(path, form, how).finally(holdReload('upload'));
}

interface UploadHow { signal?: AbortSignal; onProgress?: (fraction: number) => void; unreached?: string }

function postForm(path: string, form: FormData, { signal, onProgress, unreached = 'The upload could not reach the app.' }: UploadHow): Promise<UploadAnswer> {
    const phone = phoneApp();
    const carry: Carry | undefined = phone && takesForms()
        ? (url, init) => sendFormThroughApp(phone, url, form, init, onProgress).catch((e) => { throw e instanceof PhoneError ? new PhoneError(e.code, unreached) : e; })
        : undefined;
    if (!onProgress || carry) {
        return apiFetch(`${BASE}${path}`, { method: 'POST', body: form, signal }, false, { carry }).then((res) => {
            if (res.ok) noteDueWrite(path, 'POST');
            return res;
        });
    }
    const refusal = signedOutRefusal();
    if (refusal) return Promise.reject(refusal);
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${BASE}${path}`);
        xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
        xhr.onload = () => {
            let body: any = null;
            try { body = JSON.parse(xhr.responseText); } catch { /* the caller says it by the status */ }
            if (xhr.status === 401 && body?.authRequired && phoneApp()) takeSignedOut(body);
            resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, json: async () => body });
        };
        xhr.onerror = () => {
            noteNoAnswer();
            reject(Object.assign(new Error(unreached), { unreached: true }));
        };
        xhr.onabort = () => reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
        signal?.addEventListener('abort', () => xhr.abort(), { once: true });
        xhr.send(form);
    });
}

/**
 * `seen`: called with the head of the server's reply, whatever its status and before its body. `read`: what is made of the body, JSON by itself;
 * `alive`, called with each piece of a long one, starts the wait for the timeout again.
 * `own`: only the computer's word will do, not that of a course kept on this device.
 */
type RequestOptions = RequestInit & { timeout?: number; seen?: (res: Response) => void; read?: (res: Response, alive: () => void) => Promise<unknown>; own?: boolean };

/** Every JSON call, its reads counted while open (`utils/screenSwap.ts`: a new
 *  screen is shown once the reads it started have come back). */
function request<T>(url: string, options?: RequestOptions): Promise<T> {
    return trackRead(sendRequest<T>(url, options), options?.method, `${BASE}${url}`);
}

async function sendRequest<T>(url: string, options?: RequestOptions, reauthAsked = false): Promise<T> {
    const timeout = options?.timeout ?? 30000;
    const controller = new AbortController();
    let timeoutId = setTimeout(() => controller.abort(), timeout);
    const clock = {
        stop: () => clearTimeout(timeoutId),
        start: () => { timeoutId = setTimeout(() => controller.abort(), timeout); },
    };
    const alive = () => { clock.stop(); clock.start(); };

    const userSignal = options?.signal;
    if (userSignal?.aborted) controller.abort();
    userSignal?.addEventListener('abort', () => controller.abort(), { once: true });

    try {
        let res: Response;
        try {
            res = await apiFetch(`${BASE}${url}`, {
                headers: { 'Content-Type': 'application/json' },
                ...options,
                signal: controller.signal,
            }, false, { clock });
        } catch (err) {
            // Our own timeout, not the caller's abort: the server may only be
            // slow (a model call), so the probe decides; the error says it
            // timed out for a caller that wants to ask (`utils/grading.ts`).
            if (controller.signal.aborted && !userSignal?.aborted && err && typeof err === 'object') {
                (err as { timedOut?: boolean }).timedOut = true;
                noteNoAnswer(err);
            }
            throw err;
        }
        // A proxy in front of the server answering for it (`answeredByServer`):
        // the same as no answer to every caller.
        if (!answeredByServer(res)) throw unreachedError(`API error: ${res.status}`);
        options?.seen?.(res);

        if (!res.ok) {
            let errorMessage = `API error: ${res.status}`;
            let errorData: any = {};

            try {
                errorData = await res.json();
                errorMessage = serverText(errorData) ?? errorMessage;
            } catch {
                // Response body is not JSON — fall back to the HTTP status
            }

            if (res.status === 401 && errorData.authRequired) authRequired(errorData);
            if (res.status === 403 && errorData.reauthRequired && !reauthAsked && onReauthRequired) {
                clearTimeout(timeoutId);
                const answer = await onReauthRequired();
                // A caller that gave up while the dialog was open does not get its write sent.
                if (answer === 'confirmed' && !options?.signal?.aborted) return sendRequest<T>(url, options, true);
                if (answer === 'cancelled') noteCancelledRefusal(errorMessage);
            }

            const err = new Error(errorMessage) as any;
            err.status = res.status;
            err.data = errorData;
            err.rawResponse = errorData.rawResponse || errorData.raw_response || errorData.rawOutput || errorData.raw_output || errorData.raw;
            throw err;
        }

        let body: T;
        try {
            body = await (options?.read ? options.read(res, alive) as Promise<T> : res.json());
        } catch (err) {
            // The headers came, the body did not: our own timeout ran out
            // while it streamed (the probe decides, as above), or the
            // connection dropped mid-body. A body that came whole but is not
            // JSON is the server's answer and stays an ordinary error.
            if (!(err instanceof SyntaxError) && !userSignal?.aborted && err && typeof err === 'object') {
                if (controller.signal.aborted) (err as { timedOut?: boolean }).timedOut = true;
                else markUnreached(err);
                noteNoAnswer(err);
            }
            throw err;
        }
        noteEvidenceWrite(url, options);
        noteDueWrite(url, options?.method);
        // Back while this device's reply was being read: no screen would ask the computer any more.
        if (noteSource(res, body) && !serverDown()) return sendRequest<T>(url, options);
        return body;
    } finally {
        clearTimeout(timeoutId);
    }
}

/**
 * Writes that add, void or undo evidence about a topic. A screen that shows
 * the evidence (the topic panel's card) listens for EVIDENCE_CHANGED, so an
 * answer given beside it shows without reopening the topic. A placement
 * probe's finish applies its seeds and a DELETE of the placement withdraws them.
 */
const EVIDENCE_WRITE = /^\/(ai\/quizzes\/\d+\/attempt|nodes\/\d+\/mastery\/drill|ai\/flashcards\/\d+|covered-pictures\/\d+|projects\/\d+\/mastery\/mastery-check|feed\/consume|paper\/|placement\/(probe\/\d+\/(answer|finish)|\d+$)|item-reports)/;
export const EVIDENCE_CHANGED = 'terramentor:evidence-changed';
/** The event's detail, where this page wrote it: what was sent, and where. */
export interface EvidenceWrite { path: string; body?: unknown }

/** After a successful write: tell the evidence readers if it was evidence. */
function noteEvidenceWrite(url: string, options?: RequestInit) {
    const m = options?.method?.toUpperCase();
    if (m && m !== 'GET' && EVIDENCE_WRITE.test(url)) window.dispatchEvent(new CustomEvent<EvidenceWrite>(EVIDENCE_CHANGED, { detail: { path: url, body: options?.body } }));
}

/** The writes that tell who counts what is due (`dueChanged`): a course's status or schedule, a course, topic or card deleted or brought back, a topic added or moved, a check, an import, an update, a report, days off and how the reviews after them are shared out.
 *  A review and a change of a topic say it themselves (store.ts, `updateNode`): most of them move nothing. */
const DUE_WRITE = /^(PUT|DELETE) \/projects\/\d+$|^(POST|DELETE) \/projects\/\d+\/schedule$|^POST \/projects\/\d+\/(authoring\/material|mastery\/mastery-check)$|^DELETE \/(nodes|ai\/flashcards|item-reports)\/\d+$|^PUT \/nodes\/(reorder|\d+\/move)$|^POST \/(nodes|nodes\/\d+\/(wrap|undo-move)|deleted\/.+\/restore|import(\/bundle|\/anki\/commit)?|item-reports|course-updates\/(commit|\d+\/undo)|assistant\/edits(\/\d+\/undo)?|breaks(\/\d+\/(end|study)|\/spread(\/undo)?|\/more)?)$|^DELETE \/breaks\/\d+(\?whole=1)?$|^(PUT|DELETE) \/covered-pictures\/\d+$/;
/** What of a topic decides whether, and on which day, the plan has it. */
const PLANNED_BY = ['status', 'is_note', 'estimated_weight', 'position', 'parent_id'] as const;

/** After a successful write: tell who counts what is due if it can have moved. */
function noteDueWrite(url: string, method?: string) {
    if (method && DUE_WRITE.test(`${method} ${url}`)) dueChanged('plan');
}

/** How far a quiz being written and checked is, in questions. */
export interface QuizSteps {
    written?: number;
    verified?: number;
    verifyTotal?: number;
    replacing?: number;
}

/** What the server says after a study-clock flush (server/studyTime.js). */
export interface StudyTimeFlushResult {
    duplicate: boolean;
    written: number;
    dropped: number;
    /** The learner's date today, and the library's study time on it after this write. */
    date: string;
    todayMs: number;
}

export interface AnkiExportStats {
    project: string;
    notes: number;
    /** More than `notes` when a picture asks for several of its parts. */
    cards: number;
    skipped: number;
    decks: number;
    mediaFiles: number;
    missingMedia: string[];
}

export interface OllamaModel {
    name: string;
    size: number;
    modified_at: string;
    digest: string;
}

export interface ModelsResponse {
    success: boolean;
    models: OllamaModel[];
    /** false: the provider publishes no model list; the model is typed. */
    listed?: boolean;
    error?: string;
}

/** One machine that can serve the chosen model, as the endpoint reports it.
 *  `available: false` means this endpoint does not publish such a list — every
 *  local engine, and most hosted ones — and the panel hides the control. */
export interface ServingEndpoint {
    slug: string;
    name: string;
    /** Dollars per million tokens, in and out. 0 when the endpoint says nothing. */
    promptPrice: number;
    completionPrice: number;
    quantization: string | null;
    contextLength: number | null;
    /** Percent over the last half hour, or null when not reported. */
    uptime: number | null;
}

export interface EndpointsResponse {
    available: boolean;
    model?: string;
    endpoints: ServingEndpoint[];
}

/** Every way to connect a model (server/aiConnections.js `CONNECTION_KINDS`). */
export type ConnectionKind = 'openrouter' | 'anthropic' | 'openai' | 'gemini' | 'chatgpt'
    | 'deepseek' | 'zai' | 'qwen' | 'kimi' | 'ollama' | 'custom';

/** Why a connection test failed — a code the screen words in the learner's language. */
export type ConnectionFailure = 'key' | 'credit' | 'rate' | 'model' | 'unreachable' | 'timeout' | 'empty'
    | 'needs_model' | 'plan_limit' | 'plan_not_eligible' | 'spend_limit' | 'other';

export interface ConnectionTest {
    ok: boolean;
    /** How far it got: the model list (the key may look) or a reply (it may spend). */
    step: 'list' | 'reply';
    models?: number;
    /** false: the provider publishes no model list, and the typed model's reply was the test. */
    listed?: boolean;
    model?: string;
    reason?: ConnectionFailure;
    status?: number | null;
    detail?: string;
    /** What was tested (address, model, key), as `SavedConnection.setup` names it. */
    setup?: string;
}

export interface SavedConnection {
    id: number;
    kind: ConnectionKind;
    baseUrl: string;
    /** Which of its kind's regions the address is ('' when the kind has none). */
    region: string;
    model: string;
    hasKey: boolean;
    /** `…abcd`: the last four characters, never more. */
    keyHint: string;
    /** Its address, model and key as one opaque value: a test result is about this one only. */
    setup: string;
    /** A key (or a ChatGPT sign-in) was saved, and the credentials file beside
     *  this library does not hold it: the library was moved or restored
     *  without it, so the connection needs its key again. */
    keyMissing?: boolean;
    /** A ChatGPT sign-in's email. */
    account: string;
    signedIn?: boolean;
    planEnabled?: boolean;
    needsPlanNotice: boolean;
    active: boolean;
    test: { at: string; ok: boolean; reason: ConnectionFailure | '' } | null;
    createdAt: string;
}

/** One place in a job's list. `connectionId` is null when that connection was
 *  removed; `model` '' is the connection's own saved model; `effort` '' is automatic. */
export interface AIJobEntry {
    connectionId: number | null;
    model: string;
    effort: string;
}

export interface AIJobsResponse {
    jobs: string[];
    /** The name of the list tried behind the main model. */
    backups: string;
    maxRoute: number;
    routes: Record<string, AIJobEntry[]>;
    /** The last time each job moved on to its next model, since its list was set. */
    fallbacks: Record<string, AIFallbackNote>;
}

/** `kind`: http (see `status`) | credit | limit | unreachable | empty | error. `place` counts from 1;
 *  `model` is the one that failed, as named then ('' when it had no name). */
export interface AIFallbackNote { at: string; place: number; model: string; kind: string; status: number | null; times: number }

/** What the per-job screen shows beside one model. `price` is US dollars per
 *  million tokens, null where the provider publishes none; `vision` is
 *  yes | listed (its catalogue says it reads pictures) | no | maybe (unknown). */
export interface ModelFacts { levels: string[] | null; price: { input: number; output: number } | null; vision: string }

export interface ConnectionsResponse {
    activeId: number | null;
    connections: SavedConnection[];
    kinds?: Record<ConnectionKind, ConnectionKindRules>;
    /** The server sets the model itself and refuses a connection
     *  (server/extension.js `modelFixed`): nothing is offered to connect. */
    modelFixed?: boolean;
}

/** What one kind fixes (server/aiConnections.js `CONNECTION_KINDS`). */
export interface ConnectionKindRules {
    baseUrl: string;
    key: 'required' | 'optional' | 'none';
    editable: boolean;
    keyUrl: string;
    /** The provider's own page of model names, for a model that has to be typed. */
    modelsUrl?: string;
    /** The form takes the model: the provider may publish no list to choose from. */
    typedModel?: boolean;
    /** Separate accounts per region, each with its own address and key page. */
    regions?: { id: string; baseUrl: string; keyUrl: string; modelsUrl?: string }[];
}

export interface PullProgress {
    status: string;
    digest?: string;
    total?: number;
    completed?: number;
    done?: boolean;
    error?: string;
}

export interface SrsFitStats {
    cards: number;
    reviews: number;
    predicted: number;
    trainReviews: number;
    valReviews: number;
    trainDefault: number;
    valDefault: number;
    trainFitted: number | null;
    valFitted: number | null;
    steps: number;
    ms: number;
    /** Why the fit ended early: its time limit, no better step, or null (all steps). */
    stoppedBy?: 'time' | 'patience' | null;
}
export interface SrsFitResult {
    accepted: boolean;
    w: number[];
    stats: SrsFitStats;
    reason: string | null;
}
export interface RetentionBin { lo: number; hi: number; n: number; predicted: number; observed: number }
export interface RetentionReport {
    reviews: number;
    recalled: number;
    /** Share of predicted reviews answered correctly — retention itself. */
    observed: number | null;
    /** Mean predicted recall over the same reviews — what the scheduler promised. */
    expected: number | null;
    bins: RetentionBin[];
}
export interface BktFitStats {
    topics: number; attempts: number; trainAttempts: number; valAttempts: number;
    trainDefault: number; valDefault: number; trainFitted: number | null; valFitted: number | null;
    evaluations: number; ms: number;
}
export interface BktFitResult { accepted: boolean; params: { p_T: number; p_S: number }; stats: BktFitStats; reason: string | null }
export interface MasteryModelStatus {
    attempts: number;
    topics: number;
    minAttempts: number;
    params: { p_T: number; p_S: number } | null;
    defaults: { p_T: number; p_S: number };
    meta: { at: string; stats: BktFitStats; source: string } | null;
}
export interface SrsStatus {
    log: { rows: number; cards: number; app: number; anki: number; first: string | null; last: string | null };
    retention: RetentionReport;
    /** Day-level reviews with a memory state before them — what a fit uses. */
    predicted: number;
    minReviews: number;
    params: number[] | null;
    /** A stored fit that is not an FSRS-7 vector (an FSRS-6 one): unused. */
    staleParams?: boolean;
    meta: { at: string; stats: SrsFitStats; source: string } | null;
    defaults: number[];
    running: boolean;
}

export interface AnswerCheckResult {
    /** false when the AI grader was unreachable and the verdict is a bare string comparison. */
    graded?: boolean;
    /** The checker could not tell either way; `graded` is false alongside it. */
    unsure?: boolean;
    /** Half right (a required part right, another missing, nothing false); `correct` is false beside it. */
    partial?: boolean;
    correct: boolean;
    explanation: string;
    /** Wrong on form alone, on a task sent with `testsForm`; never on a content task. */
    formMiss?: boolean;
    /** With `formMiss`: where to look, without the answer ('' when the model's hint gave it away). */
    hint?: string;
}

export type AIPlanNodeStatus = 'pending' | 'creating' | 'created' | 'cancelled' | 'error';

export interface AIProjectPlanNode {
    key: string;
    title: string;
    description?: string;
    depth: number;
    parentKey: string | null;
    phaseNumber?: number;
    hasResources: boolean;
    resourceCount: number;
    status?: AIPlanNodeStatus;
    children: AIProjectPlanNode[];
}

export interface AIProjectProgressCounts {
    plannedNodes: number;
    createdNodes: number;
    plannedResources: number;
    createdResources: number;
    phaseNodeTotal?: number;
    phaseNodeCreated?: number;
}

export interface LiveTreeNode {
    key: string;
    title: string;
    status: 'pending' | 'generating' | 'created' | 'error';
    children: LiveTreeNode[];
    resourceCount: number;
    resourcesCreated: number;
    depth: number;
}

/** What decided a new course's size (server/courseShape.js); 'learner' = the
 *  New course form's Size row, 'date' = its deadline is too near for phases. */
export type ShapeBy = 'bounds' | 'model' | 'fallback' | 'learner' | 'date';

/** The New course form's Size row (server/courseSize.js SIZE_CHOICES). */
export type SizeChoice = 'auto' | 'short' | 'medium' | 'full';

export interface AIProjectProgress {
    phase: string;
    message: string;
    /** i18next key the client renders instead of the server's English prose —
     *  the banner never shows a raw server string. `params` interpolates it. */
    messageKey?: string;
    params?: Record<string, unknown>;
    task?: string;
    model?: string;
    summary?: string;
    projectId?: number;
    /** On the frame that made the project: the name the run settled on. */
    projectName?: string;
    /** On the `sources` frame: the files the course is built from. */
    sources?: { title: string; pages: number | null; method: string; sections: number }[];
    overallProgress?: number;
    totalWorkUnits?: number;
    completedWorkUnits?: number;
    phaseNumber?: number;
    phaseTitle?: string;
    nodeKey?: string;
    nodeStatus?: AIPlanNodeStatus;
    plan?: AIProjectPlanNode[];
    counts?: AIProjectProgressCounts;
    currentCategory?: string;
    currentElement?: string;
    currentSubElement?: string;
    warning?: boolean;
    liveTree?: LiveTreeNode[];
    elements?: Array<{ title: string; description: string }>;
    subElements?: Array<{ title: string; description: string }>;
    node?: {
        id: number;
        title: string;
        parentId: number | null;
        depth: number;
        hasResources?: boolean;
        childCount?: number;
    };
    totalNodes?: number;
    totalCategories?: number;
    categoryIndex?: number;
    categoryTitle?: string;
    resourceCount?: number;
    project?: Project;
    stats?: {
        totalNodes: number;
        categories: number;
    };
    done?: boolean;
    cancelled?: boolean;
    error?: string;
    /** The key `error` was filled from, and its values (`messageKey` is the
     *  progress line's): shown with storedError() (src/utils/serverText.ts). */
    errorKey?: string | null;
    errorParams?: Record<string, unknown> | null;
    /** On the `error` frame: the part of the task's failure record the screen
     *  reads (screenFailure in server/routes/createProject.js). */
    failure?: FailureFacts | null;
    rawOutput?: string;
    tokensPerSecond?: number;
    thinkingChunk?: string;
    thinkingText?: string;

    // Delta event fields
    categories?: Array<{ index: number; title: string; description: string }>;
    /** Comes with `categories` or `topics`: parts of the files the goal did not ask for. */
    leftOut?: string[];
    /** On `choosing_parts`: the run waits for the learner to say which parts to teach. */
    question?: PartsQuestion;
    /** On `parts_chosen`: false when no answer came in time. */
    answered?: boolean;
    elementIndex?: number;
    // Coordinates of the leaf a `resources_saved` event refers to. The live
    // tree is keyed by these, not by title — two phases may name a topic
    // identically.
    subElementIndex?: number;
    // False when resource hunting is off: the event still advances the tree,
    // but no search ran, so it is not an activity worth logging.
    curated?: boolean;
    // How many topics one batched sub-element call managed to expand.
    batched?: number;
    totalResources?: number;
    nodeId?: number;
    nodeTitle?: string;
    /** The run's own id — known before the project row exists; cancel and
     *  reattach go by it, so two runs never answer to one name. */
    runId?: string;
    /** The run's chip in the task dock. */
    taskId?: string;
    /** Where the run is and what is left (server/creationEta.js). Absent on
     *  streamed-chunk frames. */
    track?: CreationTrack;
    /** 1-based place in line while the run waits for a model slot. */
    queuePosition?: number;
    /** On `sized`: what the course became (server/courseShape.js). */
    shape?: 'short' | 'phased';
    /** On `sized`: what judged it; 'bounds' = the material's length alone. */
    by?: ShapeBy;
    /** On `sized`: the size the learner picked in the form ('auto' = none). */
    size?: SizeChoice;
    /** On `topics_written`: a short course's topics, written in one call. */
    topics?: Array<{ title: string; description: string }>;
    /** On `topics_written`: the short course's answer was unusable, and the
     *  run goes on in phases. */
    failed?: boolean;
}

/**
 * One creation run's position and time left, as `server/creationEta.js`
 * computes it. Times are the SERVER's clock (`at` is when it was computed);
 * the client counts down from when it RECEIVED the frame, never from `at`.
 */
export interface CreationTrack {
    stage: 'queued' | 'think' | 'prepare' | 'outline' | 'build' | 'done' | null;
    stageTimes: Partial<Record<'queued' | 'think' | 'prepare' | 'outline' | 'build' | 'done', { start: number; end: number | null }>>;
    phases: number | null;
    phaseIndex: number | null;
    topicsDone: number;
    topicsKnown: number;
    /** Written + still to write; an estimate while `topicsExact` is false. Null while not estimable. */
    topicsTotal: number | null;
    topicsExact: boolean;
    linksOn: boolean;
    /** The number of topics to say: rounded and calm until it is exact. */
    topicsAbout: { n: number; exact: boolean } | null;
    /** The raw estimate, or null while the run cannot yet say (never a guess). It jumps; show `left`. */
    etaMs: number | null;
    /** What is left after the call in flight — a countdown never dips under it. */
    etaFloorMs: number | null;
    /** What a person is shown: read with `leftAt`, `noteAt`, `lateAt` (server/timeLeft.js). Null while estimating. */
    left: TimeLeft | null;
    etaMeasured: boolean;
    /** The part of the topics written, for the bar; never goes back. */
    share: number | null;
    activeMs: number;
    /** The run waits for the learner's answer: its clocks stand still. */
    paused?: boolean;
    /** The run finishes a course an earlier one began, so `activeMs` is only its own part. */
    carriedOn?: boolean;
    at: number;
}

// Dashboard-specific types for API responses

export interface DashboardFlashcardDeck {
    categoryId: number;
    categoryTitle: string;
    totalCards: number;
    dueCount: number;
    weakCount: number;
}

export interface DashboardWeakTopic {
    node_id: number;
    title: string;
    avg_score: number;
    attempt_count: number;
}

export interface DashboardQuizAttempt {
    score: number;
    total: number;
    node_title: string;
    quiz_title: string;
    created_at: string;
}

interface ChatStreamHandlers {
    signal?: AbortSignal;
    /** `content` and `actions` are the STORED turn — a pair, measured in the same text. */
    onDone?: (meta: { assistantMessageId: number | null; cancelled?: boolean; content?: string | null; actions?: AiAction[] | null; answeredBy?: ModelIdentity | null; settingsBefore?: ChatMessage['settings_before']; photos?: ChatPhoto[] | null; citations?: Citation[] | null }) => void;
    onThinking?: (chars: number) => void;
    onThinkingChunk?: (text: string) => void;
    onTask?: (taskId: string) => void;
    /**
     * A short status line about what the turn is doing BEFORE the model starts
     * — today only "Searching the web…". Without it a web-enabled question is
     * several silent seconds longer than a normal one, which reads as a hang.
     */
    onNote?: (note: string) => void;
    /**
     * The lookups this turn is running, as a WHOLE LIST each time rather than a
     * delta - six rows at most, and the caller then never has to merge anything
     * or reason about the order two frames arrived in.
     */
    onActions?: (actions: AiAction[]) => void;
    /** Which conversation the turn is in — the first frame, so a new chat learns its id. */
    onConversation?: (conversationId: number) => void;
}

/**
 * A quiet SSE socket is a dead one.
 *
 * The server writes a keepalive comment every 15s on every task-backed stream
 * (startSseResponse), so nothing arriving for this long means the socket is
 * gone — and on a phone that happens without any error ever being raised: the
 * OS drops the connection when the app goes to the background and, on return,
 * `reader.read()` simply never resolves. Meanwhile the task finished on the
 * server. Every task-backed stream below hands this deadline to `readSse`,
 * which then ends the stream as closed; a timer is suspended along with the
 * page, so on foreground it fires at once and the caller reconnects or
 * re-reads the persisted state. The same rule
 * every large chat client applies: the socket is a view of the server's
 * state, never the state itself.
 */
export const SSE_STALE_MS = 50_000;
/** The screen teacher's stream (server keep-alive every 15 s) is given up sooner: a page that cannot
 *  hear its session must stop sending within its 35-second limit (useLiveTeacher). */
export const LIVE_STALE_MS = 20_000;

export interface BundleExportOptions {
    /** The learner's private notes. Off unless asked for, on every export path. */
    includeNotes?: boolean;
    includeProgress?: boolean;
    /** Links and videos under each topic. On unless switched off. */
    includeResources?: boolean;
}

/** The query string both bundle exports read; the server reads only the literal
 *  `true` (resources: the literal `false`), so an absent option is the default. */
function bundleParams(options?: BundleExportOptions): URLSearchParams {
    return new URLSearchParams({
        includeNotes: String(options?.includeNotes ?? false),
        includeProgress: String(options?.includeProgress ?? false),
        includeResources: String(options?.includeResources ?? true),
    });
}

/** A course file sent to the course-update door, multipart like the bundle door. */
async function courseUpdateUpload<T>(step: 'inspect' | 'commit', file: File, fields: Record<string, string> = {}): Promise<T> {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append('file', file);
    const res = await sendUpload(`/course-updates/${step}`, form);
    if (!res.ok) {
        let msg = `Update failed: ${res.status}`;
        try { const d = await res.json(); msg = serverText(d) ?? msg; } catch { /* non-JSON */ }
        throw Object.assign(new Error(msg), { status: res.status });
    }
    return res.json();
}

/**
 * One assistant turn over SSE: `taskId` first, then `chunk` / `thinking` /
 * `thinkingChunk` deltas, then a terminal `done` or `cancelled`. It carries
 * four separately-earned edge cases (non-2xx before any stream, abort
 * mid-read, partial JSON lines, cancel-persists-the-turn).
 */
async function* streamChatSse(
    url: string,
    payload: unknown,
    { signal, onDone, onThinking, onThinkingChunk, onTask, onNote, onActions, onConversation }: ChatStreamHandlers,
): AsyncGenerator<string> {
    const response = await apiFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
    });
    // A proxy answering for a server that is gone: no answer, as in `sendRequest`.
    if (!answeredByServer(response)) throw unreachedError(`Chat request failed (HTTP ${response.status})`);

    // A non-2xx never carries an SSE stream (e.g. 409 while a previous turn
    // is still generating) — surface the server's JSON error instead of
    // silently finding no `data:` lines.
    if (!response.ok) {
        let msg = `Chat request failed (HTTP ${response.status})`;
        let data: any = null;
        try { data = await response.json(); msg = serverText(data) ?? msg; } catch { /* non-JSON */ }
        if (response.status === 401 && data?.authRequired) authRequired(data);
        // `data` rides along: a 409 for attached files names which (`missing`).
        throw Object.assign(new Error(msg), { data, status: response.status });
    }

    const body = response.body;
    if (!body) throw new Error('No response body');

    // User stopped the stream: end the generator cleanly so the caller keeps
    // whatever was produced so far.
    for await (const json of readSse(body, { signal, endOnAbort: true, staleMs: SSE_STALE_MS })) {
        // First frame of a task subscription — lets the caller
        // remember the task id for Stop (server-side cancel) and
        // later reattach.
        if (typeof json.taskId === 'string') onTask?.(json.taskId);
        if (typeof json.conversationId === 'number') onConversation?.(json.conversationId);
        if (json.chunk) yield json.chunk;
        // Running reasoning-character count while the model thinks
        // (before any content arrives) — drives the live
        // "Thinking (N chars)…" indicator.
        if (typeof json.thinking === 'number') onThinking?.(json.thinking);
        // Raw reasoning text delta — accumulated by the caller into
        // a collapsible "Reasoning" panel (not just its length).
        if (typeof json.thinkingChunk === 'string') onThinkingChunk?.(json.thinkingChunk);
        // Pre-model status ("Searching the web…").
        if (typeof json.note === 'string') onNote?.(json.note);
        // What the turn is looking up: announced before each lookup
        // runs, and again when it lands. Not from the terminal
        // frame, whose list is the STORED one (below) — measured in
        // the stored text, not in the streamed text still on screen.
        if (Array.isArray(json.actions) && !json.done && !json.cancelled) onActions?.(json.actions as AiAction[]);
        // An error frame is the turn's last frame: the server ended
        // it. `turnEnded` tells the caller this is not a socket that
        // died under a running turn, which it would follow again.
        // `noModel`: the refusal is "no AI model is connected"
        // (the failure record's own flag, server/tasks.js).
        if (json.error) throw Object.assign(new Error(serverText(json) ?? String(json.error)), { turnEnded: true, noModel: json.failure?.noModel === true, failure: json.failure ?? null });
        if (json.done || json.cancelled) {
            // On cancel the server already persisted the partial
            // turn (with reasoning) — same finalize path as done.
            // `content` is the STORED answer: the streamed text with
            // its `[[src:N]]` grounding markers resolved into the
            // documents they named (server/citations.js). The caller
            // swaps it in, so what stays on screen is what a reload
            // would show — and `actions` with it, whose positions
            // are measured in that same stored text.
            onDone?.({
                assistantMessageId: json.assistantMessageId ?? null,
                cancelled: !!json.cancelled,
                content: typeof json.content === 'string' ? json.content : null,
                actions: Array.isArray(json.actions) ? json.actions as AiAction[] : null,
                answeredBy: json.answeredBy ?? null,
                settingsBefore: json.settingsBefore ?? null,
                // The photos the stored answer placed, drawn at its `[[photo:<id>]]` lines.
                photos: Array.isArray(json.photos) ? json.photos as ChatPhoto[] : null,
                citations: Array.isArray(json.citations) ? json.citations as Citation[] : null,
            });
            return;
        }
    }
}

/** What a course wears: an icon's stored name and a `#rrggbb`. */
export interface CourseLook { icon: string; color: string }

/**
 * One AI project creation over SSE, fresh (`/ai/create-project`) or carried on
 * (`/ai/continue-creation`): both send the same frames. A failure before or
 * during the stream comes out as an `error` frame; only a cancel we asked for
 * is thrown, as 'Request cancelled.'.
 */
async function* streamCreationSse(path: string, payload: unknown, signal?: AbortSignal): AsyncGenerator<AIProjectProgress> {
    let response: Response;

    try {
        try {
            response = await apiFetch(`${SSE_BASE}${path}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal,
                body: JSON.stringify(payload)
            });
        } catch (fetchError: any) {
            const errorMessage = fetchError.message || 'Unknown fetch error';
            if (fetchError.name === 'TypeError' && fetchError.message.includes('fetch')) {
                throw new Error('Cannot reach the API server. Is the backend running?');
            } else if (fetchError.name === 'AbortError') {
                throw new Error('Request cancelled.');
            }
            throw new Error(errorMessage);
        }

        if (!response.ok) {
            let errorMessage = `API error: ${response.status} ${response.statusText}`;
            try {
                // The server's own sentence, in the interface language; an
                // English "Server error:" glued in front would not be.
                const errorData = await response.json();
                errorMessage = serverText(errorData)
                    ?? (response.status === 503 ? 'Service unavailable. Is Ollama running?' : errorMessage);
            } catch {
                errorMessage = `Server returned ${response.status}: ${response.statusText}`;
            }
            throw new Error(errorMessage);
        }

        const body = response.body;
        if (!body) throw new Error('No response body received from server');

        // A cancel we asked for ends the run quietly; any other failed read
        // comes out as the interrupted-connection frame.
        try {
            for await (const json of readSse(body, { signal, endOnAbort: true })) {
                yield json as AIProjectProgress;
                if (json.done || json.error) return;
            }
        } catch (readError: any) {
            const errorMsg = readError.name === 'AbortError'
                ? 'Stream was cancelled'
                : `Failed to read server response: ${readError.message}`;
            yield {
                phase: 'error',
                message: errorMsg,
                task: 'Connection to the server was interrupted',
                error: readError.message || 'Stream read error'
            };
            return;
        }
    } catch (error: any) {
        if (error.message === 'Request cancelled.' || error.name === 'AbortError') {
            throw error;
        }
        yield {
            phase: 'error',
            message: error.message || 'Unknown error',
            task: 'AI project creation failed',
            error: error.message || 'Unknown error'
        };
    }
}

/**
 * For a press that changes the screen before its request goes (a message sent,
 * a course started): asks for the learner's yes first, so "Not now" leaves
 * everything as it was. Starts at once where no deployment asks; a second
 * press while the first is being answered starts nothing.
 */
let asking = false;
export function withModel(start: () => void): void {
    if (!asksForModel()) { start(); return; }
    if (asking) return;
    asking = true;
    void (async () => {
        let needed = false;
        try { needed = (await api.getAIStatus()).modelPermission === 'needed'; } catch { /* its own request will say what is wrong */ }
        return !needed || await askForModel() === 'allowed';
    })().finally(() => { asking = false; }).then(go => { if (go) start(); });
}

// One presentation of an answer's id (`utils/attemptId.ts`), named here for every caller.
export { newAttemptId };

function noteCardTopics<C extends ProjectFlashcard>(cards: C[]): C[] {
    for (const c of cards) noteTopic(c.node_id, c.node_uuid);
    return cards;
}

/** This window's name on the task feed: a message it rewrote comes back
 *  announced with it, and `streamTaskList` drops that echo here. */
const WINDOW_ID = newAttemptId();

/** What the cover editor saves: the drawing, and what every card of the picture shares. */
export interface CoverSetEdit { shapes: Cover[]; hide: 'all' | 'one'; heading: string; note: string; /** The one the edit was made on: a save on an older one is refused. */ revision?: string }
/** A picture with covered parts and the card each part has. */
export interface CoverSet extends CoverSetEdit {
    set: string;
    cardId: number;
    nodeId: number;
    projectId: number;
    picture: { hash: string; name: string | null; w: number | null; h: number | null; credit?: PhotoCreditFields | null };
    cards: { id: number; n: number; name: string; reviews: number }[];
    /** The highest number the picture ever gave a part, removed ones included. */
    highest: number;
}

/** A picture an archive has for a learner's words, held by the server for an hour (server/pictureSources.js). */
export interface FoundPictures {
    pictures: FoundPicture[];
    /** What the archive was asked. */
    searches: string[];
    /** True when a connected model wrote those searches for the learner's words. */
    written: boolean;
}
export interface FoundPicture {
    id: string;
    name: string;
    width: number;
    height: number;
    /** The archive's name. */
    source: string;
    credit: PhotoCreditFields;
    /** False when it only mentions the words that were searched for. */
    close: boolean;
    /** The topic has cards from it already. */
    used: boolean;
}

export const api = {
    /** Selectable study languages. Served from server/language.js so the catalog
     *  is defined once — the gates key off the same list. */
    getLanguages: () => request<{ code: string; name: string; endonym: string }[]>('/languages'),

    /** Search-provider manifests (server/searchProviders.js). Declarative data — never code. */
    getSearchProviders: () => request<{ providers: SearchProvider[]; kinds: string[]; icons: string[]; surfaces: string[] }>('/search-providers'),
    addSearchProvider: (manifest: unknown) => request<SearchProvider>('/search-providers', { method: 'POST', body: JSON.stringify(manifest) }),
    setSearchProviderEnabled: (id: string, enabled: boolean) => request<SearchProvider>(`/search-providers/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ enabled }) }),
    removeSearchProvider: (id: string) => request<{ success: boolean }>(`/search-providers/${encodeURIComponent(id)}`, { method: 'DELETE' }),

    // Projects
    getProjects: (own = false) => request<Project[]>('/projects', { own }),

    /** Just the ids that are mid-generation. The whole project list runs to hundreds
     *  of kB on a large library and this answer is a few bytes, which is the difference
     *  between a poll that is free and one that is not — see `NodeTree`. */
    getGenerationStatus: () => request<{ generating: { id: number; name: string; ai_generating: number }[] }>('/ai/generation-status'),
    /** Live snapshot of every in-flight AI creation (server/routes/createProject.js) — what a
     *  reloaded page reattaches from. `thinking` rides along each call; it is
     *  local traffic and the poll stops growing it once the run leaves the
     *  thinking phase (`thinkingVersion` stops moving). */
    getCreationStatus: () => request<{
        generations: Array<{
            projectId: number | null;
            /** The run writes parts added to a finished course, not a new one. */
            changes: boolean;
            name: string;
            startedAt: number;
            resourceCounts: Record<string, number>;
            resourceTotal: number;
            phase: string;
            messageKey: string | null;
            params: Record<string, unknown> | null;
            overallProgress: number;
            summary: string;
            model: string | null;
            thinking: string;
            thinkingVersion: number;
            currentCategory: string | null;
            currentElement: string | null;
            currentSubElement: string | null;
            currentCategoryIndex: number | null;
            currentElementIndex: number | null;
            currentSubElementIndex: number | null;
            error: string | null;
            errorKey?: string | null;
            errorParams?: Record<string, unknown> | null;
            failure?: FailureFacts | null;
            runId: string;
            taskId: string | null;
            /** 'running' until it settles; then how it ended (kept ~5 min). */
            outcome: 'running' | 'complete' | 'cancelled' | 'error';
            finishedAt: number | null;
            queuePosition: number | null;
            track: CreationTrack | null;
            /** Once judged: short (one level of topics) or in phases. */
            shape?: 'short' | 'phased' | null;
            shapeBy?: ShapeBy | null;
            sizeChoice?: SizeChoice | null;
            /** How many topics a short course's write made. */
            topicsWritten?: number | null;
            /** The parts of the files the goal leaves out, once planned. */
            leftOut?: string[] | null;
            question?: PartsQuestion | null;
        }>;
    }>('/ai/creation-status'),
    answerCreationParts: (runId: string, questionId: string, picked: string[], draft = false) =>
        request<{ success: boolean }>('/ai/creation-parts', { method: 'POST', body: JSON.stringify({ runId, questionId, picked, draft }) }),
    getProject: (id: number) => request<Project>(`/projects/${id}`),
    createProject: (projectData: Partial<Project>) => request<Project>('/projects', { method: 'POST', body: JSON.stringify(projectData) }),
    updateProject: (id: number, updates: ProjectUpdate) => request<Project>(`/projects/${id}`, { method: 'PUT', body: JSON.stringify(updates) }),
    deleteProject: (id: number) => request<{ success: boolean }>(`/projects/${id}`, { method: 'DELETE' }),
    reorderProjects: (projectIds: number[]) => request<Project[]>('/projects/reorder', { method: 'PUT', body: JSON.stringify({ projectIds }) }),

    // Recently deleted: a delete keeps the row until the learner empties the list.
    listDeleted: () => request<{ items: DeletedItem[] }>('/deleted'),
    restoreDeleted: (table: DeletedItem['table'], id: number) => request<{ restored: number }>(`/deleted/${table}/${id}/restore`, { method: 'POST' }),
    emptyDeleted: (upTo: string) => request<{ removed: number }>(`/deleted?upTo=${encodeURIComponent(upTo)}`, { method: 'DELETE' }),
    purgeDeleted: (table: DeletedItem['table'], id: number) => request<{ removed: boolean }>(`/deleted/${table}/${id}`, { method: 'DELETE' }),

    // Nodes
    getNodes: (projectId: number, timeout?: number) => request<Node[]>(`/projects/${projectId}/nodes`, timeout ? { timeout } : undefined)
        .then((nodes) => { for (const n of nodes) noteTopic(n.id, n.uuid); return nodes; }),
    /** The rows by name only, for the creation screen's tree. */
    getNodeTitles: (projectId: number) => request<NodeTitle[]>(`/projects/${projectId}/nodes?shape=titles`),
    /** A topic's Overview (a note's Material) and notes, which the outline leaves out. */
    getNodeText: (id: number) => request<NodeText & { id: number }>(`/nodes/${id}/text`),
    // `first_topic` makes a phase together with its first topic, in one write.
    createNode: (nodeData: Partial<Node> & { first_topic?: string }) =>
        request<Node & { first_topic?: Node }>('/nodes', { method: 'POST', body: JSON.stringify(nodeData) }),
    updateNode: async (id: number, updates: NodeUpdate) => {
        const saved = await request<Node>(`/nodes/${id}`, { method: 'PUT', body: JSON.stringify(updates) });
        if (PLANNED_BY.some((field) => updates[field] !== undefined)) dueChanged('plan');
        return saved;
    },
    // `removed`: the phase or section that went with it, having held nothing else.
    deleteNode: (id: number) => request<{ success: boolean; removed?: EmptiedRow | null }>(`/nodes/${id}`, { method: 'DELETE' }),
    deleteEffect: (id: number) => request<{ removes: EmptiedRow | null }>(`/nodes/${id}/delete-effect`),
    moveNode: (id: number, parent_id: number | null, position: number) =>
        request<Node[]>(`/nodes/${id}/move`, { method: 'PUT', body: JSON.stringify({ parent_id, position }) }),
    reorderNodes: (nodeIds: number[], parentId: number | null) =>
        request<{ success: boolean; removed?: EmptiedRow[] }>('/nodes/reorder', { method: 'PUT', body: JSON.stringify({ nodeIds, parentId }) }),
    // A topic into a new phase or section (it keeps its id), with a topic to
    // add (`add`) or a row to move in (`move`) after it.
    wrapNode: (id: number, body: { title: string; add?: string; move?: number }) =>
        request<{ container: Node; nodes: Node[]; removed: EmptiedRow[] }>(`/nodes/${id}/wrap`, { method: 'POST', body: JSON.stringify(body) }),
    // Takes back a move that removed an emptied phase or section (`restore`).
    undoMove: (id: number, body: { parent_id: number; position: number; restore: number; from: number | null }) =>
        request<Node[]>(`/nodes/${id}/undo-move`, { method: 'POST', body: JSON.stringify(body) }),

    // Resources
    getResources: (nodeId: number) => request<Resource[]>(`/nodes/${nodeId}/resources`),
    createResource: (resData: Partial<Resource>) => request<Resource>('/resources', { method: 'POST', body: JSON.stringify(resData) }),
    /** Name a pasted link by its page's title; the row comes back as it was when that cannot be told. */
    nameResource: (id: number) => request<Resource>(`/resources/${id}/title`, { method: 'POST' }),
    updateResource: (id: number, updates: Partial<Resource>) => request<Resource>(`/resources/${id}`, { method: 'PUT', body: JSON.stringify(updates) }),
    deleteResource: (id: number) => request<{ success: boolean }>(`/resources/${id}`, { method: 'DELETE' }),
    reorderResources: (resourceIds: number[]) => request<{ success: boolean }>('/resources/reorder', { method: 'PUT', body: JSON.stringify({ resourceIds }) }),

    // Version and updates. `checkUpdates` is the only one that reaches the
    // network, and only because a person pressed a button — see server/version.js.
    getVersion: () => request<AppVersion>('/version'),
    getUpdates: () => request<UpdateStatus>('/updates'),
    checkUpdates: () => request<UpdateStatus>('/updates/check', { method: 'POST' }),
    setAutoUpdateCheck: (enabled: boolean) =>
        request<UpdateStatus>('/updates/auto', { method: 'PUT', body: JSON.stringify({ enabled }) }),
    setUpdateChannel: (channel: UpdateChannel) =>
        request<UpdateStatus>('/updates/channel', { method: 'PUT', body: JSON.stringify({ channel }) }),
    // Desktop copies only (server/appUpdate.js): fetch the release the last
    // check found, then hand over to the launcher to install it.
    downloadUpdate: () => request<UpdateStatus>('/updates/download', { method: 'POST' }),
    // `stays`: this page waits for the new version and loads it, so the window
    // it is in need not be closed and opened again.
    restartToUpdate: () => request<{ restarting: boolean; version: string; before?: string | null }>('/updates/restart', { method: 'POST', body: JSON.stringify({ stays: true }) }),
    dismissUpdateResult: () => request<UpdateStatus>('/updates/result/dismiss', { method: 'POST' }),
    cancelUpdateDownload: () => request<UpdateStatus>('/updates/cancel', { method: 'POST' }),

    // Counting the copies in use (server/installCount.js).
    countOpened: () => request<InstallCountStatus>('/install-count/opened', { method: 'POST' }),
    setInstallCount: (change: { on: boolean } | { told: 'shown' | 'done' }) =>
        request<InstallCountStatus>('/install-count', { method: 'PUT', body: JSON.stringify(change) }),

    // Settings
    /** The local activity log (server/activityLog.js). Metadata only — it holds
     *  no topic titles, prompts, notes or model output, which is what makes the
     *  export safe to hand to someone. */
    getActivity: (opts: { limit?: number; level?: string; area?: string; before?: number } = {}) => {
        const q = new URLSearchParams();
        if (opts.limit) q.set('limit', String(opts.limit));
        if (opts.level) q.set('level', opts.level);
        if (opts.area) q.set('area', opts.area);
        if (opts.before) q.set('before', String(opts.before));
        const qs = q.toString();
        return request<{ stats: ActivityStats; events: ActivityEvent[] }>(`/activity${qs ? `?${qs}` : ''}`);
    },
    clearActivity: () => request<{ success: boolean }>('/activity', { method: 'DELETE' }),
    /** Not a fetch: the browser downloads it, so the file never passes through JS. */
    // A plain link sends no X-Time-Zone header, so the zone rides in the URL:
    // the summary's days are this device's days (server/routes/settings.js).
    activityExportUrl: () => { const zone = clientTimeZone(); return `${BASE}/activity/export${zone ? `?tz=${encodeURIComponent(zone)}` : ''}`; },

    /** The screen teacher (Labs): its switch, whether a Gemini key is saved, the session running. */
    liveStatus: () => request<LiveStatus>('/live'),
    liveHistory: () => request<LiveHistory>('/live/history'),
    liveRecord: (id: number) => request<LiveRecord>(`/live/history/${id}/record`),
    liveRecordPicture: (id: number, n: number) => `${BASE}/live/history/${id}/pictures/${n}`,
    liveRecordDelete: (id: number) => request<{ deleted: boolean }>(`/live/history/${id}/record`, { method: 'DELETE' }),
    /** The windows the desktop helper could watch, and its pause key (the desktop app on Windows only). */
    liveWindows: () => request<{ windows: LiveWindow[]; key: string | null }>('/live/windows', { timeout: 15000 }),
    /** Waits for the engine to be ready, so longer than a plain call. `record`: the page said a record is
     *  kept; the server keeps one only when this and the setting agree. On `window` the desktop helper
     *  watches that window, with the strip beside it in the page's words (`labels`) and look. */
    liveStart: (helpLevel: LiveHelpLevel, record: boolean, onWindow?: { window: string; labels: Record<string, string>; look: { theme: 'light' | 'dark'; accent: string; dir: 'ltr' | 'rtl' } }) =>
        request<LiveState>('/live/sessions', { method: 'POST', body: JSON.stringify({ helpLevel, record, ...onWindow }), timeout: 45000 }),
    /** Another window for a window session whose window was closed. */
    liveWindow: (id: string, window: string) => request<LiveState>(`/live/sessions/${encodeURIComponent(id)}/window`, { method: 'POST', body: JSON.stringify({ window }), timeout: 15000 }),
    liveMute: (id: string, on: boolean, press?: string, seen?: number) => request<LiveState>(`/live/sessions/${encodeURIComponent(id)}/mute`, { method: 'POST', body: JSON.stringify({ on, press, seen }) }),
    liveHelp: (id: string, level: LiveHelpLevel) => request<LiveState>(`/live/sessions/${encodeURIComponent(id)}/help`, { method: 'POST', body: JSON.stringify({ level }) }),
    liveControl: (id: string, action: 'pause' | 'resume' | 'end', body: { press?: string; after?: string; seen?: number } = {}) => request<LiveState>(`/live/sessions/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: JSON.stringify(body) }),
    /** Microphone audio (16 kHz 16-bit) or one JPEG frame, as raw bytes. A lost one is not sent again: the next is newer.
     *  `epoch` is the session's epoch it was captured in and `n` a picture's number (both checked by the server:
     *  409 `stale` for media from before a pause or a picture overtaken by a newer one). */
    liveSend: (id: string, kind: 'audio' | 'frame', body: ArrayBuffer | Blob, at: { epoch: number; n?: number; signal?: AbortSignal }) => {
        const q = new URLSearchParams({ e: String(at.epoch) });
        if (at.n !== undefined) q.set('n', String(at.n));
        return apiFetch(`${BASE}/live/sessions/${encodeURIComponent(id)}/${kind}?${q}`, {
            method: 'POST', body, signal: at.signal, headers: { 'Content-Type': kind === 'audio' ? 'application/octet-stream' : 'image/jpeg' },
        }, true);
    },
    /** The session's events, until it ends, `signal` fires or the stream goes silent past
     *  LIVE_STALE_MS; `onBytes` runs on everything it brings (keep-alives too), and only that
     *  says the stream is alive: headers with no body after them do not. A refusal throws with
     *  its `status` (404: no such session is running). */
    liveEvents: async function* (id: string, signal: AbortSignal, { onBytes }: { onBytes?: () => void } = {}): AsyncGenerator<LiveEvent> {
        const res = await apiFetch(`${BASE}/live/sessions/${encodeURIComponent(id)}/events`, { signal }, true);
        if (!res.ok || !res.body) throw Object.assign(new Error(`API error: ${res.status}`), { status: res.status });
        for await (const json of readSse(res.body, { signal, endOnAbort: true, staleMs: LIVE_STALE_MS, onBytes })) yield json as LiveEvent;
    },

    /** Talking with the tutor (Labs): its switch, whether a Gemini key is saved, the talk running. */
    talkStatus: () => request<TalkStatus>('/talk'),
    /** Waits for the engine to be ready, so longer than a plain call. Letting go of it calls the start off. */
    talkStart: (about: { nodeId: number } | { feedItemId: number }, conversationId: number | null, signal: AbortSignal, page: LearnerPage | null) =>
        request<TalkShown>('/talk', { method: 'POST', body: JSON.stringify({ ...about, conversationId, page }), timeout: 45000, signal }),
    /** The learner went to another page while the talk goes on. */
    talkPage: (id: string, page: LearnerPage) => request<{ ok: true }>(`/talk/${encodeURIComponent(id)}/page`, { method: 'POST', body: JSON.stringify({ page }) }),
    /** `keepalive`: the end sent as the page goes away outlives the page. `heard`, here and below: how much of
     *  the tutor's voice the page has played, in ms; null when it cannot tell. */
    talkControl: (id: string, action: 'pause' | 'resume' | 'end', keepalive = false, heard: number | null = null) =>
        request<TalkShown>(`/talk/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: JSON.stringify({ heard }), keepalive }),
    /** Ends the talk another page or device runs: the one the `busy` answer named, not one begun since. */
    talkEndRunning: (talk: number | null) => request<{ ok: true }>('/talk/end', { method: 'POST', body: JSON.stringify({ talk }) }),
    talkStop: (id: string, heard: number | null) => apiFetch(`${BASE}/talk/${encodeURIComponent(id)}/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ heard }) }),
    /** A turn typed instead of said. */
    talkSay: (id: string, text: string, heard: number | null) => request<{ ok: true }>(`/talk/${encodeURIComponent(id)}/say`, { method: 'POST', body: JSON.stringify({ text, heard }) }),
    /** Microphone sound (16 kHz 16-bit) captured in `epoch`; a lost piece is not sent again. */
    talkAudio: (id: string, pcm: ArrayBuffer, epoch: number, signal?: AbortSignal, heard: number | null = null) =>
        apiFetch(`${BASE}/talk/${encodeURIComponent(id)}/audio?e=${epoch}${heard === null ? '' : `&h=${heard}`}`, { method: 'POST', body: pcm, signal, headers: { 'Content-Type': 'application/octet-stream' } }, true),
    /** The talk's events, as `liveEvents` reads the screen teacher's. */
    talkEvents: async function* (id: string, signal: AbortSignal, { onBytes }: { onBytes?: () => void } = {}): AsyncGenerator<TalkEvent> {
        const res = await apiFetch(`${BASE}/talk/${encodeURIComponent(id)}/events`, { signal }, true);
        if (!res.ok || !res.body) throw Object.assign(new Error(`API error: ${res.status}`), { status: res.status });
        for await (const json of readSse(res.body, { signal, endOnAbort: true, staleMs: LIVE_STALE_MS, onBytes })) yield json as TalkEvent;
    },

    /** As the computer has them: a form filled from an older copy would save that copy. `here`: a downloaded course's will do. */
    getSettings: ({ here = false } = {}) => request<Record<string, string>>('/settings', { own: !here }),
    /** `keepalive`: a write sent as the page goes away outlives the page. */
    setSetting: (key: ClientSettingKey, value: string, keepalive = false) => request<{ success: boolean }>(`/settings/${key}`, { method: 'PUT', body: JSON.stringify({ value }), keepalive }),

    /** The background section is open: the server gets this photo's looks ready
     *  to be redrawn in any colour (server/pagePhotoWorker.js). */
    warmPagePhoto: (id: string, dark: boolean) => apiFetch(`${BASE}/page-photo/${id}/warm?dark=${dark ? 1 : 0}`, { method: 'POST' }),

    /** Your photo behind the page (Settings → Appearance → Background), sent
     *  already redrawn (`prepareImage`). Resolves with the id the setting
     *  names it by; rejects with the server's reason in the interface language. */
    uploadPagePhoto: async (photo: Blob, name: string): Promise<{ id: string; width: number; height: number }> => {
        const form = new FormData();
        form.append('photo', photo, name);
        const res = await sendUpload('/page-photo', form);
        if (!res.ok) {
            let msg = `Upload failed: ${res.status}`;
            try { const d = await res.json(); msg = serverText(d) ?? msg; } catch { /* non-JSON */ }
            throw new Error(msg);
        }
        return res.json();
    },
    removePagePhoto: (id: string) => request<{ removed: boolean }>(`/page-photo/${encodeURIComponent(id)}`, { method: 'DELETE' }),

    // Auth (single-user gate)
    // VISUAL FEEDBACK — the learner's own record of a drawing that came out
    // wrong. Written to a local JSONL file and never sent anywhere; the point
    // of keeping it is that they can choose to attach it to an issue later.
    reportVisual: (body: {
        kind: string; language?: string; spec: string; feedback: string;
        surface?: string; nodeId?: number | null; messageId?: number | null; theme?: string;
    }) => request<{ id: string }>('/visual-feedback', { method: 'POST', body: JSON.stringify(body) }),
    visualFeedbackSummary: () =>
        request<{ count: number; bytes: number; path: string; lastAt: string | null }>('/visual-feedback'),
    clearVisualFeedback: () =>
        request<{ success: boolean; path: string }>('/visual-feedback', { method: 'DELETE' }),

    // The one request the FIRST PAINT waits on (App.tsx renders nothing until it
    // settles, so as not to flash the app at someone who needs a password), which
    // makes the 30 s default a blank white window for half a minute whenever the
    // server cannot be reached — for example on a phone whose service worker
    // serves the shell from cache while the desktop is asleep or Tailscale is
    // renegotiating. A forty-byte answer from a machine on the same tailnet is
    // never four seconds away, and failing this probe is already designed to fail
    // OPEN (see loadAuth), so waiting longer cannot change the outcome — it only
    // delays it. Any real error still surfaces on the requests behind it.
    // `setupRequired`: this device is not the server's machine and no password
    // exists, so the lock screen says how to connect it. `tailscale`: signing in
    // to Tailscale would let it in ('available'), or it came through Tailscale
    // as an account that is not the computer's ('other-account').
    // `exposed`: no password, and the server is set up to be reachable from
    // other machines (HOST beyond loopback, a listed public name); the app
    // shows a banner until a password is set. `elsewhere`: no password, and
    // this is a device let in without one; setting the first one here takes
    // the setup code, like the lock screen.
    getAuthStatus: () => request<{ enabled: boolean; authenticated: boolean; setupRequired?: boolean; launchRequired?: boolean; tailscale?: AuthTailscaleHint; exposed?: boolean; elsewhere?: boolean; [field: string]: unknown }>('/auth/status', { timeout: 4000 }),
    // Spend the one-time code from a QR shown in Settings (server/devices.js).
    claimPairing: (code: string) => request<{ ok: boolean }>('/auth/pair', { method: 'POST', body: JSON.stringify({ code }) }),
    getDevices: () => request<{ devices: ConnectedDevice[]; tailscale: { login: string | null; on: boolean; served: boolean } }>('/devices'),
    // `url` is null when no phone could reach this app; `tailscale` then says
    // Tailscale runs here and `serveOnTailnet` can make it reachable.
    // With a password set, both take it again (`password`).
    pairDevice: (password?: string) => request<PairingOffer>('/devices/pair', { method: 'POST', body: JSON.stringify({ password }) }),
    serveOnTailnet: (password?: string) => request<PairingOffer>('/devices/tailscale/serve', { method: 'POST', body: JSON.stringify({ password }), timeout: 45000 }),
    removeDevice: (id: number) => request<{ ok: boolean }>(`/devices/${id}`, { method: 'DELETE' }),
    setTailscaleTrust: (on: boolean) => request<{ on: boolean }>('/devices/tailscale', { method: 'PUT', body: JSON.stringify({ on }) }),
    login: (password: string) => request<{ ok: boolean }>('/auth/login', { method: 'POST', body: JSON.stringify({ password }) }),
    logout: () => request<{ ok: boolean }>('/auth/logout', { method: 'POST' }),
    // From another machine the server also wants the one-time code from its log.
    setupPassword: (password: string, setupCode?: string) =>
        request<{ ok: boolean }>('/auth/setup', { method: 'POST', body: JSON.stringify({ password, setupCode }) }),
    changePassword: (currentPassword: string, newPassword: string) =>
        request<{ ok: boolean }>('/auth/change', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) }),
    disableAuth: (password: string) => request<{ ok: boolean }>('/auth/disable', { method: 'POST', body: JSON.stringify({ password }) }),
    /** The password again, before a change server/reauth.js keeps behind it (PasswordAgainDialog). */
    confirmPassword: (password: string) =>
        request<{ ok: boolean }>('/auth/confirm', { method: 'POST', body: JSON.stringify({ password }) }),
    // Ends every other password session and every connected device, password
    // unchanged; this browser gets a fresh session.
    signOutEverywhere: (password: string) => request<{ ok: boolean }>('/auth/sign-out-everywhere', { method: 'POST', body: JSON.stringify({ password }) }),
    getApiKey: () => request<{ apiKey: string | null }>('/auth/apikey'),
    regenerateApiKey: () => request<{ apiKey: string }>('/auth/apikey/regenerate', { method: 'POST' }),
    // Withdraw the key. Regenerating answers "it leaked"; this answers "nothing
    // uses one any more", which would otherwise need the password gate removed
    // from the whole app.
    deleteApiKey: () => request<{ apiKey: null }>('/auth/apikey', { method: 'DELETE' }),

    // Sync with an account (server/routes/sync.js, the desktop end). Every
    // press acts on the computer; a phone reads the state.
    getSyncState: () => request<SyncState>('/sync-client/state', { timeout: 8000 }),
    /** Opens the person's browser at the account's connect page; `address` names a server of their own. */
    syncConnect: (address?: string) =>
        request<{ url: string; opened: boolean } | { refused: SyncBeginRefusal; status?: number }>('/sync-client/connect', { method: 'POST', body: JSON.stringify({ address: address || null }), timeout: 15000 }),
    syncCancel: () => request<SyncState>('/sync-client/cancel', { method: 'POST' }),
    syncChoose: (keep: 'computer' | 'account', question: number) => request<{ ok?: boolean; refused?: string }>('/sync-client/choose', { method: 'POST', body: JSON.stringify({ keep, question }) }),
    syncNow: () => request<{ ok?: boolean; refused?: string }>('/sync-client/now', { method: 'POST' }),
    syncFocus: () => request<{ ok: boolean }>('/sync-client/focus', { method: 'POST' }),
    syncDisconnect: () => request<SyncState>('/sync-client/disconnect', { method: 'POST', timeout: 20000 }),
    /** The computers that sync with the same account; the computer asks the server for each read. */
    getSyncComputers: () => request<SyncComputers>('/sync-client/computers', { timeout: 15000 }),
    getSyncKept: () => request<{ kept: SyncKeptItem[] }>('/sync-client/kept'),
    /** An entry is named by its number and its time: the computer uses a freed number again. */
    forgetSyncKept: (item: SyncKeptItem) => request<{ ok: boolean }>(`/sync-client/kept/${item.id}?at=${encodeURIComponent(item.keptAt)}`, { method: 'DELETE' }),
    restoreSyncKept: (item: SyncKeptItem) =>
        request<SyncRestoreResult>(`/sync-client/kept/${item.id}/restore`, { method: 'POST', body: JSON.stringify({ keptAt: item.keptAt }) }),
    /** A server of the person's own (`/connect`): may a computer connect to this library. */
    getSyncConnectInfo: () => request<{ available: boolean; owner?: boolean; name: string }>('/sync/connect/info'),
    /** The owner pressed Connect: a one-time code for that computer, and where the browser takes it. */
    syncConnectOffer: (ask: { return: string; state: string; challenge: string; name: string }) =>
        request<{ redirect: string }>('/sync/connect/offer', { method: 'POST', body: JSON.stringify(ask) }),

    // Import/Export
    exportProject: (projectId: number, options: { includeNotes: boolean; includeResources: boolean; includeProgress: boolean }) => {
        const params = new URLSearchParams({
            includeNotes: String(options.includeNotes),
            includeResources: String(options.includeResources),
            includeProgress: String(options.includeProgress),
        });
        return request<ExportData>(`/export/${projectId}?${params}`);
    },
    importProject: (exportData: ExportData) => request<ImportResult>('/import', { method: 'POST', body: JSON.stringify(exportData) }),

    // Authoring with an external chat model. Nothing here calls a model: the
    // server only assembles the prompt text and, later, merges the reply the
    // learner brings back.
    /** The study week and pace a new course with a deadline is sized with. */
    newCoursePace: () => request<{ today: string; studyDays: number[]; perWeek: number | null; daysOff: { first: string; last: string }[] }>('/pace/new-course'),

    // Days off, and the reviews shared out after days away (server/routes/breaks.js).
    // Every write answers with the whole view.
    getBreaks: () => request<BreaksData>('/breaks'),
    previewDaysOff: (first: string, last: string, without: number[] = []) => request<DaysOffPreview>(`/breaks/preview?${new URLSearchParams({ first, last, ...(without.length ? { without: without.join() } : {}) })}`),
    /** `without`: ids taken out in the same write. With no dates, only that. */
    addDaysOff: (first?: string, last?: string, without?: number[]) => request<BreaksData>('/breaks', { method: 'POST', body: JSON.stringify({ first, last, without }) }),
    /** `whole`: Undo. Otherwise the days of it that passed stay days off. */
    removeDaysOff: (id: number, whole = false) => request<BreaksData>(`/breaks/${id}${whole ? '?whole=1' : ''}`, { method: 'DELETE' }),
    endDaysOff: (id: number) => request<BreaksData>(`/breaks/${id}/end`, { method: 'POST' }),
    studyOnDayOff: (id: number) => request<BreaksData>(`/breaks/${id}/study`, { method: 'POST' }),
    previewSpread: (days: number) => request<CatchUpChoice | null>(`/breaks/spread?days=${days}`),
    spreadReviews: (days: number) => request<BreaksData>('/breaks/spread', { method: 'POST', body: JSON.stringify({ days }) }),
    /** Back to the plan stored before (`to`), while `from` is still the one in force. */
    undoSpread: (from: string, to: string) => request<BreaksData>('/breaks/spread/undo', { method: 'POST', body: JSON.stringify({ from, to }) }),
    reviewMoreToday: () => request<BreaksData>('/breaks/more', { method: 'POST' }),
    outlineBrief: (fields: OutlineBriefFields) =>
        request<{ prompt: string }>('/authoring/outline-brief', { method: 'POST', body: JSON.stringify(fields) }),
    authoringPhases: (projectId: number) =>
        request<AuthoringPhases>(`/projects/${projectId}/authoring/phases`),
    materialBrief: (projectId: number, phaseId?: number) =>
        request<MaterialBrief>(`/projects/${projectId}/authoring/material-brief${phaseId ? `?phaseId=${phaseId}` : ''}`),
    // A big phase of material is a large body and a slow parse on the server, so
    // this one does not run on the default 30s request timeout.
    mergeMaterial: (projectId: number, payload: unknown, replace = false) =>
        request<MaterialMergeResult>(`/projects/${projectId}/authoring/material`, {
            method: 'POST',
            body: JSON.stringify({ ...(payload as object), replace }),
            timeout: 120000,
        }),

    // Vault-aware bundle (.studyvault zip = manifest + original files).
    // Private notes and progress are opt-in here exactly as they are for the
    // plain JSON export — a bundle is the shape a shared course ships in.
    bundlePath: (projectId: number, options?: BundleExportOptions) => `${BASE}/export/${projectId}/bundle?${bundleParams(options)}`,
    exportBundle: async (projectId: number, options?: BundleExportOptions): Promise<{ blob: Blob; filename: string }> => {
        const res = await apiFetch(api.bundlePath(projectId, options));
        if (!res.ok) {
            let msg = `Export failed: ${res.status}`;
            try { const d = await res.json(); msg = serverText(d) ?? msg; } catch { /* binary */ }
            throw new Error(msg);
        }
        return { blob: await res.blob(), filename: filenameFrom(res, `project-${projectId}.studyvault`) };
    },

    /**
     * Export a project's flashcards as an Anki .apkg.
     *
     * The exit door: cards, their media and the intervals they have earned leave
     * in the format the rest of the world reads. Mastery, placement and the
     * curriculum's prose do not travel this way — `exportBundle` is for those.
     */
    exportAnki: async (projectId: number, { includeProgress = true } = {}): Promise<{ blob: Blob; filename: string; stats: AnkiExportStats | null }> => {
        const res = await apiFetch(`${BASE}/export/${projectId}/anki${includeProgress ? '' : '?progress=0'}`);
        if (!res.ok) {
            let msg = `Export failed: ${res.status}`;
            try { const d = await res.json(); msg = serverText(d) ?? msg; } catch { /* binary */ }
            throw new Error(msg);
        }
        let stats: AnkiExportStats | null = null;
        try { stats = JSON.parse(res.headers.get('X-Export-Stats') || 'null'); } catch { /* header is advisory */ }
        return { blob: await res.blob(), filename: filenameFrom(res, `project-${projectId}.apkg`), stats };
    },

    importBundle: async (file: File): Promise<ImportResult> => {
        const form = new FormData();
        form.append('bundle', file);
        const res = await sendUpload('/import/bundle', form);
        if (!res.ok) {
            let msg = `Import failed: ${res.status}`;
            let data: unknown;
            try { data = await res.json(); msg = serverText(data) ?? msg; } catch { /* non-JSON */ }
            throw Object.assign(new Error(msg), { data });
        }
        return res.json();
    },

    /** The course file the desktop app was asked to open, by the one-use token
     *  its window was opened with (server/openedFiles.js). Imports nothing. */
    openedFile: async (token: string): Promise<File> => {
        const res = await apiFetch(`${BASE}/desktop/opened-file/${encodeURIComponent(token)}`);
        if (!res.ok) {
            let msg = `Error ${res.status}`;
            try { const d = await res.json(); msg = serverText(d) ?? msg; } catch { /* non-JSON */ }
            throw new Error(msg);
        }
        let name = '';
        try { name = decodeURIComponent(res.headers.get('X-File-Name') ?? ''); } catch { /* malformed: the default */ }
        // The server sends only .studyvault files; the name decides which door imports it.
        if (!/\.studyvault$/i.test(name)) name = 'course.studyvault';
        return new File([await res.blob()], name, { type: 'application/octet-stream' });
    },

    // UPDATING AN INSTALLED COURSE FROM A NEWER FILE

    /** What a course file would change in the copy of its course already in
     *  the library. Writes nothing. */
    inspectCourseUpdate: (file: File) => courseUpdateUpload<CourseUpdatePreview>('inspect', file),
    /** Apply it. `choices` takes the file's version of a conflict by its key. */
    commitCourseUpdate: (file: File, projectId: number, choices: Record<string, 'file' | 'mine'>) =>
        courseUpdateUpload<{ projectId: number; summary: CourseUpdateSummary; undo: { available: boolean } }>('commit', file, {
            projectId: String(projectId), choices: JSON.stringify(choices),
        }),
    courseUpdateUndoAvailable: (projectId: number) =>
        request<{ available: boolean; at?: string; version?: string | null }>(`/course-updates/${projectId}/undo`),
    undoCourseUpdate: (projectId: number) =>
        request<{ ok: true }>(`/course-updates/${projectId}/undo`, { method: 'POST' }),

    // SCHEDULING

    scheduleProject: (projectId: number, config: ScheduleConfig) =>
        request<ScheduleResult>(`/projects/${projectId}/schedule`, {
            method: 'POST',
            body: JSON.stringify({
                startDate: config.startDate,
                deadline: config.deadline,
                studyDays: config.studyDays,
                deadlineFixed: config.deadlineFixed,
            }),
        }),

    /** `series`: also the work day by day since the start (the plan dialog's chart). */
    getProjectPace: (projectId: number, { series = false }: { series?: boolean } = {}) =>
        request<PaceData>(`/projects/${projectId}/pace${series ? '?series=1' : ''}`),

    removeSchedule: (projectId: number) =>
        request<{ success: boolean }>(`/projects/${projectId}/schedule`, { method: 'DELETE' }),

    // STUDY DASHBOARD

    getStudyDashboard: (projectId: number) =>
        request<DashboardData>(`/projects/${projectId}/study-dashboard`),

    /** Is this project finished, and what did finishing it take? */
    getProjectCompletion: (projectId: number) =>
        request<ProjectCompletion>(`/projects/${projectId}/completion`),

    /** The course as a dated walk, for the globe on that screen. */
    getCompletionScene: (projectId: number) =>
        request<CompletionScene>(`/projects/${projectId}/completion/scene`),

    /** "I have seen the summary." Does NOT change the project's status — moving
     *  it to Completed is a separate decision, made with a separate button. */
    markCompletionSeen: (projectId: number) =>
        request<{ success: boolean }>(`/projects/${projectId}/completion/seen`, { method: 'POST' }),

    getProjectFlashcards: (projectId: number) =>
        request<ProjectFlashcard[]>(`/projects/${projectId}/flashcards`),

    getDueFlashcards: (projectId: number) =>
        request<ProjectFlashcard[]>(`/projects/${projectId}/flashcards/due`).then(noteCardTopics),

    // ---- deck projects ------------------------------------------------------
    //
    // `getDeck` backs the deck dashboard; `getDeckQueue` is the session queue
    // and is deliberately NOT `/flashcards/due` — that endpoint counts every
    // never-reviewed card as due, which on a 1,500-card import means the whole
    // deck (see server/decks.js).

    getDeck: (projectId: number, days?: number) =>
        request<DeckData>(`/projects/${projectId}/deck${days ? `?days=${days}` : ''}`),

    getDeckQueue: (projectId: number, opts: { stage?: number; newLimit?: number; ahead?: number } = {}) => {
        const q = new URLSearchParams();
        if (opts.stage != null) q.set('stage', String(opts.stage));
        if (opts.newLimit != null) q.set('newLimit', String(opts.newLimit));
        // `ahead` (days) refills the new-card allowance AND pulls not-yet-due
        // reviews forward — the learner overruling the day's rationing.
        if (opts.ahead != null) q.set('ahead', String(opts.ahead));
        const qs = q.toString();
        return request<{ cards: ProjectFlashcard[]; counts: DeckData; reviews: number; fresh: number }>(
            `/projects/${projectId}/deck/queue${qs ? `?${qs}` : ''}`);
    },

    setDeckNewPerDay: (projectId: number, newPerDay: number) =>
        request<{ newPerDay: number }>(`/projects/${projectId}/deck/settings`, {
            method: 'PUT',
            body: JSON.stringify({ newPerDay }),
        }),

    /** The course's recall target (0.7-0.97); 0.9 stores no row. */
    setDeckRetention: (projectId: number, retention: number) =>
        request<{ newPerDay: number; retention: number }>(`/projects/${projectId}/deck/settings`, {
            method: 'PUT',
            body: JSON.stringify({ retention }),
        }),

    /** Answers a day each recall target would ask of this course; a simulation, no model. */
    getRetentionForecast: (projectId: number) =>
        request<RetentionForecast>(`/projects/${projectId}/deck/retention-forecast`),

    /** Whether this project's topics may be taught (lessons, checkpoints). Off
     *  by default for an import — see server/nodeRole.js. */
    setProjectTeaching: (projectId: number, teaches: boolean) =>
        request<{ teaches: boolean }>(`/projects/${projectId}/teaching`, {
            method: 'PUT',
            body: JSON.stringify({ teaches }),
        }),

    // AI
    // `fresh`: a person pressed a check button; otherwise the server may answer
    // from a status a few seconds old (server/ai.js statusHealth).
    getAIStatus: (opts: { fresh?: boolean } = {}) => request<AIStatus>(opts.fresh ? '/ai/status?fresh=1' : '/ai/status'),
    // The provider key is write-only: /api/ai/status says whether one is saved,
    // the key itself is never sent back to any client. It is bound to the
    // origin of `baseUrl` (the one on screen), and sent nowhere else.
    setAIKey: (apiKey: string, baseUrl?: string) =>
        request<{ success: boolean; hasApiKey: boolean }>('/ai/key', { method: 'PUT', body: JSON.stringify({ apiKey, baseUrl }) }),
    clearAIKey: () =>
        request<{ success: boolean; hasApiKey: boolean }>('/ai/key', { method: 'DELETE' }),
    // "Connect OpenRouter": `start` returns the openrouter.ai sign-in URL for
    // this origin's callback; `finish` trades the code it sends back for a key,
    // which the server stores and never returns (utils/openRouterConnect.ts).
    startOpenRouterConnect: (callbackUrl: string) =>
        request<{ url: string }>('/ai/openrouter/start', { method: 'POST', body: JSON.stringify({ callbackUrl }) }),
    finishOpenRouterConnect: (code: string, state: string) =>
        request<{ success: boolean; hasApiKey: boolean; baseUrl: string }>('/ai/openrouter/finish', { method: 'POST', body: JSON.stringify({ code, state }) }),

    // The hosted search backends' keys are write-only, like the provider key:
    // the status endpoint says whether one is saved, never its value.
    getSearchKeys: () => request<Record<'tavily' | 'brave' | 'jina', boolean>>('/search/keys'),
    setSearchKey: (provider: 'tavily' | 'brave' | 'jina', key: string) =>
        request<{ success: boolean; hasKey: boolean }>(`/search/keys/${provider}`, { method: 'PUT', body: JSON.stringify({ key }) }),
    clearSearchKey: (provider: 'tavily' | 'brave' | 'jina') =>
        request<{ success: boolean; hasKey: boolean }>(`/search/keys/${provider}`, { method: 'DELETE' }),
    /** Spends one real search to find out whether the saved key works.
     *  `configured: false` means there is no key yet — not a failure. */
    testSearchKey: (provider: 'tavily' | 'brave' | 'jina') =>
        request<{ configured: boolean; ok: boolean; error?: string }>(`/search/keys/${provider}/test`, { method: 'POST' }),

    testSearxng: (url: string) =>
        request<{ ok: boolean; error?: string }>('/searxng/test', {
            method: 'POST',
            body: JSON.stringify({ url }),
        }),
    getModels: () => request<ModelsResponse>('/ai/models'),

    // Saved AI connections (server/aiConnections.js). Keys and sign-in tokens
    // go in and never come back: a connection says whether a key is saved and
    // its last four characters. Adding one TESTS it first; a refused test is a
    // 422 whose `data.test` carries the reason.
    getConnections: () => request<ConnectionsResponse>('/ai/connections'),
    addConnection: (body: { kind: ConnectionKind; apiKey?: string; baseUrl?: string; region?: string; model?: string; use?: boolean; saveAnyway?: boolean }) =>
        request<ConnectionsResponse & { id: number; test: ConnectionTest | null }>('/ai/connections', { method: 'POST', body: JSON.stringify(body), timeout: 90000 }),
    /** Try a key or address without saving it (a replacement for one that works). */
    tryConnection: (body: { kind: ConnectionKind; apiKey?: string; baseUrl?: string; region?: string; model?: string }) =>
        request<{ test: ConnectionTest }>('/ai/connections', { method: 'POST', body: JSON.stringify({ ...body, testOnly: true }), timeout: 90000 }),
    getConnectionModels: (id: number) => request<ModelsResponse>(`/ai/connections/${id}/models`, { timeout: 20000 }),
    testConnection: (id: number) =>
        request<ConnectionTest>(`/ai/connections/${id}/test`, { method: 'POST', timeout: 90000 }),
    useConnection: (id: number) =>
        request<ConnectionsResponse>(`/ai/connections/${id}/use`, { method: 'POST' }),
    updateConnection: (id: number, patch: { model?: string; apiKey?: string; baseUrl?: string; region?: string }) =>
        request<ConnectionsResponse>(`/ai/connections/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    removeConnection: (id: number) =>
        request<ConnectionsResponse & { revoked: boolean | null }>(`/ai/connections/${id}`, { method: 'DELETE' }),
    planNoticeSeen: (id: number) =>
        request<{ success: boolean }>(`/ai/connections/${id}/plan-notice`, { method: 'POST' }),
    /** The thinking levels a model offers, weakest first; null = its provider publishes none. */
    getEfforts: (model?: string, connectionId?: number) => {
        const q = new URLSearchParams();
        if (model) q.set('model', model);
        if (connectionId) q.set('connection', String(connectionId));
        const qs = q.toString();
        return request<{ levels: string[] | null; defaultEffort?: string }>(`/ai/efforts${qs ? `?${qs}` : ''}`);
    },
    /** Which models each job runs on, in the order they are tried (server/aiJobs.js). */
    getAIJobs: () => request<AIJobsResponse>('/ai/jobs'),
    /** Replace one job's list; `[]` gives the job back to the main model. */
    setAIJob: (job: string, route: AIJobEntry[]) =>
        request<Pick<AIJobsResponse, 'routes' | 'fallbacks'>>(`/ai/jobs/${encodeURIComponent(job)}`, { method: 'PUT', body: JSON.stringify({ route }) }),
    /** Every job back on the main model, and no backups, in one write. */
    clearAIJobs: () => request<Pick<AIJobsResponse, 'routes' | 'fallbacks'>>('/ai/jobs', { method: 'DELETE' }),
    /** Reasoning levels, price and picture reading of one model on one saved connection. */
    getModelFacts: (connectionId: number, model: string, pictures = false) => {
        const q = new URLSearchParams({ connection: String(connectionId) });
        if (model) q.set('model', model);
        if (pictures) q.set('pictures', '1');
        return request<ModelFacts>(`/ai/model-facts?${q}`);
    },
    /** "Continue with ChatGPT": the authorize URL, or a 409 `not-local` off this computer. */
    startChatgptSignIn: (returnPath: string, connectionId?: number) =>
        request<{ url: string }>('/ai/chatgpt/start', { method: 'POST', body: JSON.stringify({ returnPath, connectionId }) }),

    getServingEndpoints: (model?: string) =>
        request<EndpointsResponse>(`/ai/endpoints${model ? `?model=${encodeURIComponent(model)}` : ''}`),

    pullModel: async function* (modelName: string): AsyncGenerator<PullProgress> {
        const response = await apiFetch(`${SSE_BASE}/ai/models/pull`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: modelName })
        });

        if (!response.ok) {
            const error = await response.json();
            throw new Error(serverText(error) || 'Failed to pull model');
        }

        const body = response.body;
        if (!body) throw new Error('No response body');

        for await (const json of readSse(body)) {
            yield json as PullProgress;
            if (json.done || json.error) return;
        }
    },

    deleteModel: (modelName: string) =>
        request<{ success: boolean }>(`/ai/models/${encodeURIComponent(modelName)}`, { method: 'DELETE' }),

    /**
     * One assistant turn. `conversationId` null starts a new conversation; the
     * server says which one it made in the turn's first frame (`onConversation`).
     * `context` says only WHERE the learner is; the server turns those ids into
     * prose from its own database (server/pageContext.js) — with a topic open,
     * the topic's whole context.
     */
    streamAssistant: async function* (
        message: string,
        { conversationId, context, attachments = [], picked = false, untyped }: {
            conversationId: number | null;
            context: {
                view?: string; projectId?: number | null; nodeId?: number | null; feedItemId?: number | null;
                /** The items on screen and answered earlier this sitting, newest first (`screenItems()`). */
                items?: (ScreenItem & { current?: boolean })[];
            };
            /** Ids of files already uploaded from the composer (`uploadAttachment`). */
            attachments?: number[];
            /** The message is an answer pressed under the assistant's question, not typed. */
            picked?: boolean;
            /** Text in the message the learner did not type (pasted, dropped,
             *  filled in by a screen): never offered back as theirs. `[]` says
             *  all of it was typed; left out, none of it counts as typed. */
            untyped?: string[];
        },
        handlers: ChatStreamHandlers,
    ) {
        yield* streamChatSse(
            `${SSE_BASE}/ai/assistant/stream`,
            { message, conversationId, context, attachments, timeZone: clientTimeZone(), ...(picked ? { picked: true } : {}), ...(untyped ? { untyped } : {}) },
            handlers,
        );
    },

    /**
     * Upload ONE file attached in the assistant composer, whose chip shows how
     * far the upload is. Resolves with the server's verdict on the file — its
     * summary, or a refusal with the reason — and rejects only when the
     * request itself failed (offline, aborted, a refused body).
     */
    uploadAttachment: async (file: Blob, name: string, { onProgress = () => { }, signal }: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {}): Promise<ChatAttachment | AttachmentRefusal> => {
        const form = new FormData();
        form.append('files', file, name);
        const res = await sendUpload('/ai/attachments', form, { onProgress, signal });
        const body: any = await res.json();
        if (res.ok && body?.attachments?.[0]) {
            const first = body.attachments[0];
            return first.ok ? { ...first, modelSees: body.modelSees ?? null } : { ...first, error: serverText(first) ?? first.error };
        }
        if (res.status === 401 && body?.authRequired) authRequired(body);
        // A refused body (too big, too many) is an answer about the file.
        if (res.status === 413 || (res.status === 400 && body?.reason)) {
            return { ok: false, name, reason: body?.reason || 'too_large', error: serverText(body) || 'Upload refused' };
        }
        throw Object.assign(new Error(serverText(body) || `Upload failed (HTTP ${res.status})`), { status: res.status });
    },
    getAttachment: (id: number) => request<ChatAttachment>(`/ai/attachments/${id}`),
    discardAttachment: (id: number) => request<{ removed: boolean }>(`/ai/attachments/${id}`, { method: 'DELETE' }),
    /** The original file: a picture inline, anything else as a download. */
    attachmentFileUrl: (id: number) => `${BASE}/ai/attachments/${id}/file`,

    /** The assistant's conversations, newest first. */
    getConversations: () => request<ChatConversation[]>('/ai/conversations'),
    /** The conversations whose title or messages hold every word of `q`, best first. */
    searchConversations: (q: string, signal?: AbortSignal) =>
        request<ChatConversationHit[]>(`/ai/conversations?${new URLSearchParams({ q })}`, { signal }),
    getConversationMessages: (id: number) => request<ChatMessage[]>(`/ai/conversations/${id}/messages`),
    deleteConversation: (id: number) => request<{ success: boolean }>(`/ai/conversations/${id}`, { method: 'DELETE' }),

    // Overwrite a stored message's content — persists an in-session visual
    // repair so a reopened chat renders the fixed spec.
    updateChatMessage: (id: number, content: string) =>
        request<{ success: boolean }>(`/ai/chat/message/${id}`, { method: 'PUT', body: JSON.stringify({ content, from: WINDOW_ID }) }),

    generateQuiz: (nodeId: number, questionCount: number = 5, questionType: string = 'both', timeout?: number, includeGhosts: boolean = false) =>
        request<{ id: number; questions: Quiz['questions'] }>('/ai/quiz', {
            method: 'POST',
            body: JSON.stringify({ nodeId, questionCount, questionType, includeGhosts }),
            timeout: timeout ?? 120000,  // AI generation can take 2+ minutes
        }),

    // Streaming variant of generateQuiz: same saved result, but reports the
    // model's running output length via `onProgress` (and, for a thinking-capable
    // model, its reasoning character count via `onThinking`) so the caller can
    // show a live "Reasoning… / Generating…" count (as the Tutor chat does).
    // Resolves with the parsed { id, questions }. On failure the thrown Error
    // carries `rawResponse` so the mastery check modal can still surface the
    // model's raw text.
    streamGenerateQuiz: async (
        nodeId: number,
        questionCount: number = 5,
        questionType: string = 'both',
        includeGhosts: boolean = false,
        onProgress?: (chars: number) => void,
        signal?: AbortSignal,
        onThinking?: (chars: number) => void,
        // Fires while the model server is loading the model (cold swap), before
        // the first token — lets the UI show a "warming up" state instead of a
        // dead-looking 0-char spinner. `waitedMs` is time elapsed since request.
        // `detail` says how far the set is: `written` and `verified` of `verifyTotal`
        // questions, and how many are being written in place of failed ones
        // (`replacing`). An older server sends `verified` and `verifyTotal` only,
        // and only once every question is written.
        onPhase?: (phase: string, waitedMs: number, detail?: QuizSteps) => void,
        opts?: {
            /** Labels the background task "mastery check" in the dock. */
            masteryCheck?: boolean;
            /** Join the generation already running, never start one: rejects with `code: 'not_writing'` when it is over. */
            joinOnly?: boolean;
            /** Receives the background task id (for cancel / reattach). */
            onTask?: (taskId: string) => void;
        },
    ): Promise<{ id: number; questions: Quiz['questions'] }> => {
        const response = await apiFetch(`${SSE_BASE}/ai/quiz/stream`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ nodeId, questionCount, questionType, includeGhosts, masteryCheck: !!opts?.masteryCheck, joinOnly: !!opts?.joinOnly }),
            signal,
        });

        // A non-2xx never carries an SSE stream (the endpoint only reaches 200 once
        // it starts streaming). Reading such a body for `data:` lines would find
        // none and fall through to the opaque "stream ended without a result" with
        // no raw output — so surface the server's JSON error (and its rawResponse).
        if (!response.ok) {
            let message = `Quiz generation failed (HTTP ${response.status})`;
            let raw: string | null = null;
            let code: string | undefined;
            try {
                const errData: any = await response.json();
                message = serverText(errData) ?? message;
                raw = errData?.rawResponse ?? errData?.raw_response ?? null;
                code = errData?.code;
            } catch { /* body wasn't JSON — keep the status-based message */ }
            throw Object.assign(new Error(message), { rawResponse: raw, code, modelPermission: needsModelPermission(response) });
        }

        const body = response.body;
        if (!body) throw new Error('No response body');

        // A terminal `done`/`error` frame in the very last read, with no line end
        // after it, still arrives (readSse gives out a last unended frame), so it
        // is never mistaken for "stream ended without a result".
        for await (const json of readSse(body, { signal })) {
            if (typeof json.taskId === 'string') opts?.onTask?.(json.taskId);
            if (typeof json.progress === 'number') onProgress?.(json.progress);
            if (typeof json.thinking === 'number') onThinking?.(json.thinking);
            if (typeof json.phase === 'string') {
                onPhase?.(json.phase, json.waitedMs ?? 0, { verified: json.verified, verifyTotal: json.verifyTotal, written: json.written, replacing: json.replacing });
            }
            if (json.cancelled) {
                // Explicit cancel (task dock ✕) — distinguishable from a failure.
                throw Object.assign(new Error('Generation was cancelled.'), { cancelled: true });
            }
            if (json.error) {
                throw Object.assign(new Error(serverText(json) ?? String(json.error)), { rawResponse: json.rawResponse ?? null, inTaskBar: true });
            }
            if (json.done) return { id: json.id, questions: json.questions };
        }
        // Clean EOF with no terminal `done`/`error` frame: the connection to the AI
        // server was cut before generation finished (e.g. the model server dropped
        // the request mid-stream, or a proxy closed it). Make that legible instead
        // of a bare "ended without a result".
        throw new Error('The connection to the AI server closed before the quiz finished generating. Check that your model server is running and try again.');
    },

    getQuizzes: (nodeId: number) => request<Quiz[]>(`/ai/quizzes/${nodeId}`),

    /**
     * One practice SITTING from a saved quiz: the least recently asked
     * questions, `size` at most, each carrying its `index` in the bank so the
     * attempt can say which were asked. A bank is worked through, never
     * sat in one go.
     */
    /** The questions a mastery check asks — drawn server-side from every quiz row the node owns. */
    drawMasteryCheck: (nodeId: number) =>
        request<{
            size: number; bankSize: number; unverified?: number; writing?: boolean; status: Node['status']; questions: DrawnQuestion[];
            /** The smallest check the server judges; an older one does not say. */
            minQuestions?: number;
            /** Drawn on this device: so many of the bank only the computer can mark, and they are left out. */
            needsComputer?: number;
        }>(`/nodes/${nodeId}/mastery-check/draw`),

    deleteQuiz: (quizId: number) => request<{ success: boolean }>(`/ai/quizzes/${quizId}`, { method: 'DELETE' }),

    /**
     * Grade an open answer. `format` tells the checker what it is reading —
     * code is judged on behaviour, prose on meaning — and `language` names the
     * code's language for the grader.
     */
    checkAnswer: (
        question: string, correctAnswer: string, userAnswer: string,
        opts: { format?: string; language?: string; testsForm?: boolean; nodeId?: number; tests?: QuizQuestion['tests'] } = {},
    ) =>
        request<AnswerCheckResult>('/ai/check-answer', {
            method: 'POST',
            body: JSON.stringify({
                question, correctAnswer, userAnswer, format: opts.format, language: opts.language,
                // A code task's own inputs, for the checker to trace its code on.
                ...(opts.tests?.length ? { tests: opts.tests } : {}),
                // A task that tests form is judged in the topic's course language,
                // and every explanation is written in it.
                ...(opts.testsForm ? { testsForm: true } : {}),
                ...(opts.nodeId != null ? { nodeId: opts.nodeId } : {}),
            }),
        }),

    /** What a selected piece of a course's text means: 1-3 sentences, stored
     *  nowhere. Only ever called from a press on Explain, never from the
     *  selection. `part` is the text around it (a lesson part, a question with
     *  its answer, a topic's text, a card), `kind` says which, so the answer
     *  fits where it was asked. */
    explainSelection: (nodeId: number, text: string, sentence: string, part: string, kind: ExplainKind = 'lesson', unanswered = false) =>
        request<{ explanation: string }>('/ai/explain-selection', {
            method: 'POST',
            body: JSON.stringify({ nodeId, text, sentence, part, kind, ...(unanswered ? { unanswered: true } : {}) }),
        }),

    /**
     * Teach one question the learner just got wrong, in place. Deliberately not
     * `streamChat`: this must not be written into the node's tutor history, and
     * it is only ever called AFTER an answer is submitted — never during, which
     * would turn the mastery check into an open-book exam.
     */
    explainQuestion: (nodeId: number, question: string, correctAnswer: string, userAnswer?: string) =>
        request<{ explanation: string }>('/ai/explain-question', {
            method: 'POST',
            body: JSON.stringify({ nodeId, question, correctAnswer, userAnswer })
        }),

    /** First-run checklist state — every step derived from real data, server-side. */
    getOnboarding: () => request<{ dismissed: boolean; steps: Record<string, boolean> }>('/onboarding'),
    /** `false` brings the checklist back (the Undo on its dismissal). */
    dismissOnboarding: (dismissed = true) =>
        request<{ success: boolean }>('/onboarding/dismiss', { method: 'POST', body: JSON.stringify({ dismissed }) }),

    /**
     * A card the learner wrote, with its files, in one request. `existed`: the
     * topic had this very card already. Rejects with `same`, the card that is
     * there, when only the answer differs; `again` adds it all the same.
     */
    addCard: async (nodeId: number, card: { front: string; back: string; again?: boolean }, files: { side: 'front' | 'back'; kind: 'image' | 'audio'; file: Blob; name: string }[], signal?: AbortSignal): Promise<{ card: Flashcard; existed: boolean }> => {
        const form = new FormData();
        form.append('data', JSON.stringify(card));
        for (const f of files) form.append(`${f.side}_${f.kind}`, f.file, f.name);
        const res = await sendUpload(`/nodes/${nodeId}/flashcards`, form, { signal });
        // Without progress to report it is the whole response, headers and all.
        if (!answeredByServer(res as Response)) throw unreachedError(`Upload failed: ${res.status}`);
        if (res.ok) return res.json();
        const said = await res.json().catch(() => null);
        if (res.status === 401 && said?.authRequired) authRequired(said);
        throw Object.assign(new Error(serverText(said) ?? `Upload failed: ${res.status}`), { status: res.status, same: said?.same });
    },

    /** A card the assistant proposed, added on the learner's press. `existed`:
     *  that topic already had a card with this front, and nothing was added. */
    addAssistantCard: (card: { nodeId: number; front: string; back: string; extra?: string | null; byLearner?: boolean }) =>
        request<{ id: number; existed: boolean }>('/assistant/cards', {
            method: 'POST',
            body: JSON.stringify(card),
            // Checked first: a card with no stored verdict waits for the check.
            timeout: 120000,
        }),

    /** Undo an added card: removed only while it has never been reviewed. */
    undoAssistantCard: (id: number) =>
        request<{ removed?: boolean; kept?: boolean; reviews?: number; gone?: boolean }>(`/assistant/cards/${id}`, { method: 'DELETE' }),

    /** Whether a ```remember sentence may be offered: it must come from words
     *  the learner typed in this conversation, and be none of the kinds About
     *  you never holds (server/rememberLine.js). Nothing is shown otherwise. */
    checkRememberLine: (body: { conversationId: number; sentence: string }) =>
        request<{ verdict: 'ok' | 'refused'; why?: string; existed?: boolean }>('/assistant/remember/check', {
            method: 'POST',
            body: JSON.stringify(body),
            timeout: 120000,
        }),

    /** Add the sentence as a line of About you; checked again first. */
    addRememberLine: (body: { conversationId: number; sentence: string }) =>
        request<{ added?: boolean; existed?: boolean; line: string; edit?: number }>('/assistant/remember', {
            method: 'POST',
            body: JSON.stringify(body),
            timeout: 120000,
        }),

    /** Take the line one Add wrote (`edit`, its id) back out of About you. */
    undoRememberLine: (edit: number) =>
        request<{ removed?: boolean; gone?: boolean }>('/assistant/remember/undo', {
            method: 'POST',
            body: JSON.stringify({ edit }),
        }),

    /** The checks behind the assistant's previews: one verdict per card and per
     *  link, paid for once (server/assistantChecks.js). */
    checkAssistantProposals: (body: { cards?: { nodeId: number; front: string; back: string }[]; links?: string[] }) =>
        request<{ cards: AssistantCheck[]; links: AssistantCheck[] }>('/assistant/checks', {
            method: 'POST',
            body: JSON.stringify(body),
            timeout: 120000,
        }),

    /** What a course or topic holds now: the BEFORE of a proposed change. */
    getAssistantTarget: (kind: AssistantEditKind, id: number) =>
        request<Record<string, string | number>>(`/assistant/targets/${kind}/${id}`),

    /** Apply a prepared change. `expect` is what the preview showed for each
     *  field; a 409 carries `stale` and `current` when something moved since. */
    applyAssistantEdit: (body: {
        kind: AssistantEditKind; targetId: number; projectId?: number;
        changes: Record<string, string | number>; expect: Record<string, string | number>; source?: string | null;
    }) =>
        request<AssistantEditResult>('/assistant/edits', { method: 'POST', body: JSON.stringify(body) }),

    /** "This is wrong" on one item: the one endpoint the item's flag and the
     *  assistant's prepared report both send (server/routes/itemReports.js).
     *  An item already reported returns that report (`existing`). */
    reportItem: (body: { ref: string; reason: ReportReason; note?: string | null; surface: ReportSurface; visual?: ReportedVisual }) =>
        request<{ report: ItemReport; existing: boolean }>('/item-reports', { method: 'POST', body: JSON.stringify(body) }),

    /** Undo a report: everything it took is put back. */
    undoItemReport: (id: number) =>
        request<{ report: ItemReport }>(`/item-reports/${id}`, { method: 'DELETE' }),

    /** Reports standing on a topic, a project or a list of refs. */
    listItemReports: (scope: { nodeId?: number; projectId?: number; refs?: string[] }) => {
        const q = new URLSearchParams();
        if (scope.nodeId) q.set('nodeId', String(scope.nodeId));
        if (scope.projectId) q.set('projectId', String(scope.projectId));
        if (scope.refs?.length) q.set('refs', scope.refs.join(','));
        // `written`: which of the refs a model wrote (only when refs were asked).
        return request<{ reports: ItemReport[]; written?: Record<string, WrittenBy> }>(`/item-reports?${q}`);
    },

    /** One report by its number, undone or not: what the assistant's prepared undo takes back. */
    getItemReport: (id: number) =>
        request<{ report: ItemReport }>(`/item-reports/${id}`),

    /** The item a ref names, as the server holds it, and its standing report. */
    itemReportTarget: (ref: string) =>
        request<ItemReportTarget>(`/item-reports/target?ref=${encodeURIComponent(ref)}`),

    /** Write a new version through the generators every item comes from. */
    rewriteItemReport: (id: number) =>
        request<{ report: ItemReport; taskId?: string }>(`/item-reports/${id}/rewrite`, { method: 'POST' }),

    /** Whether a course has parts of files to change (cheap: no file is read). */
    hasCourseParts: (projectId: number) =>
        request<{ files: boolean }>(`/projects/${projectId}/has-parts`),
    /** The files' parts, which of them the course teaches, and why it cannot change now. */
    getCourseParts: (projectId: number) =>
        request<CourseParts>(`/projects/${projectId}/parts`),
    previewCourseParts: (projectId: number, picked: string[]) =>
        request<CoursePartsPlan>(`/projects/${projectId}/parts/preview`, { method: 'POST', body: JSON.stringify({ picked }) }),
    applyCourseParts: (projectId: number, picked: string[], stamp: string) =>
        request<{ id: number; writes: 'outline' | 'topics' | null }>(`/projects/${projectId}/parts/apply`, { method: 'POST', body: JSON.stringify({ picked, stamp }) }),

    undoAssistantEdit: (id: number) =>
        request<{ restored?: string[]; kept?: string[]; alreadyUndone?: boolean; gone?: boolean; current?: Record<string, string | number> }>(
            `/assistant/edits/${id}/undo`, { method: 'POST' }),

    /** What an ```outline block would do to a course, judged step by step; nothing is written. */
    previewAssistantOutline: (body: { projectId: number; ops: OutlineOp[] }) =>
        request<OutlinePlan>('/assistant/outline/preview', { method: 'POST', body: JSON.stringify(body) }),

    /** Apply a previewed outline change; a course changed since is a 409 with the new plan in `data.preview`. */
    applyAssistantOutline: (body: { projectId: number; ops: OutlineOp[]; stamp: string; source?: string | null }) =>
        request<{ id: number; steps: OutlineStep[]; created: number[] }>('/assistant/outline', { method: 'POST', body: JSON.stringify(body) }),

    /** Make a change to a setting or a search link the assistant prepared; one that no
     *  longer fits what is there is a 409 with the change as it stands in `data.change`. */
    applyAssistantSetting: (change: AssistantChange) =>
        request<{ change: AssistantChange }>('/assistant/settings', { method: 'POST', body: JSON.stringify(change) }),

    /** Apply was pressed on a setting an answer named and the server held back: what it replaced, kept with the message until it is `undone`. */
    noteSettingPressed: (body: { messageId: number; key: string; was: string | number; undone?: boolean }) =>
        request<{ noted: boolean }>('/assistant/settings/pressed', { method: 'POST', body: JSON.stringify(body) }),

    /** The change applied from one block of a stored message, for a preview drawn again. */
    getAssistantEdit: (source: string) =>
        request<{ edit: AssistantEditRecord | null }>(`/assistant/edits?source=${encodeURIComponent(source)}`),

    /** Make the deck of a word list the assistant proposed; its task chooses the words. */
    makeAssistantWordList: (body: {
        name: string; about: string; count: number; translateTo: string; color: string; source: string;
        /** A word list names its language; a deck on another subject its photos. */
        wordLanguage?: string; subject?: true; pictures?: 'front' | 'back' | null; besides?: number | null;
    }) => request<{ projectId: number; taskId: string | null; existed: boolean }>('/assistant/word-lists', {
        method: 'POST',
        body: JSON.stringify(body),
    }),

    /** Save a file from the chat into the library, with the description the assistant wrote. */
    saveAssistantAttachment: (attachmentId: number, body: {
        projectId?: number | null; nodeId?: number | null;
        title?: string | null; description?: string; conversationId?: number | null; source?: string | null;
    }) =>
        request<{ id?: number; documentId: number; existed?: boolean; projectId?: number; nodeId?: number | null; title?: string }>(
            `/assistant/attachments/${attachmentId}/save`, { method: 'POST', body: JSON.stringify(body) }),

    /** Save a page on a topic; opened first, kept under its own title. */
    saveAssistantLink: (body: { projectId: number; nodeId: number; url: string; title?: string | null; source?: string | null }) =>
        request<{ id?: number; resourceId: number; existed?: boolean; title?: string; check?: AssistantCheck }>('/assistant/links', {
            method: 'POST',
            body: JSON.stringify(body),
            timeout: 60000,
        }),

    /**
     * Resolve node ids to real titles. The global planner may point at a topic
     * with an `[[open:projectId:nodeId]]` marker; the LABEL always comes from
     * here, never from the model, so a hallucinated id renders no button at all
     * instead of a plausible-looking lie (same contract as tutorActions.ts).
     */
    resolveNodeLabels: (ids: number[]) =>
        request<{
            id: number; title: string; projectId: number; projectName: string;
            status: Node['status']; projectStatus: string;
            /** What the id IS: only a `topic` takes a mastery check, and a card never hangs on a section or a note. */
            kind: 'topic' | 'section' | 'note' | 'stage';
        }[]>('/nodes/labels', {
            method: 'POST',
            body: JSON.stringify({ ids }),
        }),

    /**
     * Curate resources for ONE topic on demand — the counterpart to turning off
     * per-leaf curation during project creation (Settings → AI & Models).
     */
    findNodeResources: (nodeId: number) =>
        request<{ added: number; resources: Resource[] }>(`/ai/nodes/${nodeId}/find-resources`, {
            method: 'POST',
        }),

    // The last full round of each drill on a topic, keyed by `drillKeyOf`.
    getDrillScores: (nodeId: number) =>
        request<Record<string, DrillScore>>(`/nodes/${nodeId}/drill-scores`),

    // Ask the model to fix a visual spec (```mermaid/vega-lite/plot/smiles/math)
    // that failed to render, given the renderer's parse error. Used by the
    // render-validate-repair loop in VisualBlock. Streams over SSE so the UI can
    // show live repair progress; `onProgress` receives the running character
    // count of the model's output. Resolves with the final corrected spec.
    /** A drafted title + caption for a visual being saved as a file. */
    /** `nodeId` is the topic the visual sits under: the caption is in its course's language. */
    captionVisual: async (kind: string, spec: string, context?: string, nodeId?: number): Promise<{ title: string; caption: string }> => {
        const response = await apiFetch(`${SSE_BASE}/ai/visual/caption`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind, spec, context, ...(nodeId != null ? { nodeId } : {}) }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(serverText(data) || `caption request failed (${response.status})`);
        return { title: String(data?.title || ''), caption: String(data?.caption || '') };
    },

    repairVisual: async (
        kind: string,
        code: string,
        error: string,
        signal?: AbortSignal,
        // One frame of the server's progress stream: which of the (up to two)
        // model calls is running, how much answer and reasoning it has produced
        // so far, and how long this call is expected to run. Scaling all of
        // that against one length is what pinned the bar at 99% for the whole
        // of the drawing pass — see repairProgress.ts.
        onProgress?: (p: RepairProgress) => void,
        // A REVISION rather than a repair: `feedback` is what a person said was
        // wrong with a drawing that rendered perfectly well. The server takes a
        // different prompt for it (reviseVisualPrompt) — a working spec told it
        // "failed with error: the arrow points the wrong way" sends the model
        // hunting for a syntax fault that is not there. `brief` says the block
        // holds a scene brief rather than a finished spec; `feedbackId` ties the
        // model's answer back onto the learner's report.
        // `theme` is the page the reader was looking at: the app remaps colours
        // per theme, so "make it white" means something different on a dark
        // page, and the model cannot see the page.
        revise?: { feedback: string; brief?: boolean; feedbackId?: string | null; theme?: string },
        // The background task the rebuild runs as (first frame). Cancel goes
        // through it: closing this socket only detaches, the task runs on.
        onTask?: (taskId: string) => void,
        // Where the block is read — recorded on the task so the dock can say
        // where the repair came from and take the reader back (ids only).
        origin?: import('./types').AITaskOrigin,
        // A repair the block started by itself, not a press.
        unasked = false,
    ): Promise<{ code: string; redrawn: boolean }> => {
        const response = await apiFetch(`${SSE_BASE}/ai/repair-visual`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                kind, code, error,
                feedback: revise?.feedback,
                brief: revise?.brief,
                feedbackId: revise?.feedbackId ?? undefined,
                theme: revise?.theme,
                origin,
            }),
            signal,
        }, false, { unasked });

        // A non-2xx never carries an SSE stream — reading it as one would find no
        // `data:` lines and silently resolve with an empty fix, masking the real
        // failure reason behind the stale original render error.
        if (!response.ok) {
            let msg = `Visual repair failed (HTTP ${response.status})`;
            try { const d: any = await response.json(); msg = serverText(d) ?? msg; } catch { /* non-JSON */ }
            throw Object.assign(new Error(msg), { modelPermission: needsModelPermission(response) });
        }

        const body = response.body;
        if (!body) throw new Error('No response body');

        // Task-backed (keepalives every 15s), so a quiet socket is dead.
        for await (const json of readSse(body, { signal, staleMs: SSE_STALE_MS })) {
            if (typeof json.taskId === 'string') onTask?.(json.taskId);
            // A replayed frame carries the task's running length as
            // `progress` (tasks.js keeps that, not `chars`); a live
            // frame carries both. Either moves the bar.
            if (typeof json.chars === 'number' || typeof json.thinking === 'number' || typeof json.progress === 'number') {
                onProgress?.({
                    phase: json.phase, chars: json.chars ?? json.progress ?? 0,
                    thinking: json.thinking || 0, est: json.est || 0,
                });
            }
            if (json.cancelled) throw Object.assign(new Error('the rebuild was cancelled.'), { cancelled: true });
            if (json.error) throw new Error(serverText(json) ?? String(json.error));
            if (json.done) return { code: json.code || '', redrawn: !!json.redrawn };
        }
        return { code: '', redrawn: false };
    },

    // Compile a ```widget functional spec into one self-contained sandbox HTML
    // document. Server-side this runs as a queued background task (FIFO behind
    // any in-flight chat generation — on a single-threaded local model the
    // reply always finishes streaming before widget builds start), so the call
    // may sit "queued" for a while; `onEvent` receives lifecycle updates the
    // block UI shows live. A cached build resolves immediately. On a repair
    // pass, `error` (+ optional `previousHtml`) bypasses the cache and asks the
    // builder to fix the broken build. `improve` asks for a better version of
    // `previousHtml` (`picture`: a data: URL of it, for a model that sees).
    // `cacheOnly` never starts a build: a
    // miss resolves with empty html (history blocks use it so re-rendering old
    // chats can't silently enqueue expensive LLM work).
    // `auto` marks a build nobody pressed for (a finished reply's widget): the
    // server may DECLINE it — `declined` says why (`off` | `tier` | `failed`)
    // and `lastError` carries the recorded failure. `origin` is where the
    // block is read, recorded on the task (ids only).
    compileWidget: async (
        spec: string,
        opts: { error?: string; previousHtml?: string; improve?: boolean; picture?: string; force?: boolean; cacheOnly?: boolean; auto?: boolean; origin?: import('./types').AITaskOrigin } = {},
        onEvent?: (evt: { status?: string; queuePosition?: number | null; thinking?: number; progress?: number; buildKey?: string }) => void,
        signal?: AbortSignal,
    ): Promise<{ html: string; cached: boolean; before?: string; declined?: string; lastError?: string }> => {
        const response = await apiFetch(`${SSE_BASE}/ai/widget/compile`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ spec, ...opts }),
            signal,
        }, false, { unasked: !!opts.auto });
        if (!response.ok) {
            let msg = `widget build request failed (${response.status})`;
            try {
                const j = await response.json();
                msg = serverText(j) ?? msg;
            } catch { /* non-JSON error body */ }
            throw Object.assign(new Error(msg), { modelPermission: needsModelPermission(response) });
        }
        // Which build the server answered for, so the block can watch the task
        // list for it (a build another device starts, finishes or fails).
        const buildKey = response.headers.get('X-Build-Key');
        if (buildKey) onEvent?.({ buildKey });
        const body = response.body;
        if (!body) throw new Error('No response body');

        for await (const json of readSse(body, { signal })) {
            if (typeof json.status === 'string') {
                onEvent?.({ status: json.status, queuePosition: json.queuePosition ?? null });
            }
            if (typeof json.thinking === 'number') onEvent?.({ thinking: json.thinking });
            if (typeof json.progress === 'number') onEvent?.({ progress: json.progress });
            if (json.cancelled) {
                throw Object.assign(new Error('the widget build was cancelled.'), { cancelled: true });
            }
            if (json.error) throw new Error(serverText(json) ?? String(json.error));
            if (json.miss) {
                return {
                    html: '', cached: false,
                    ...(typeof json.declined === 'string' ? { declined: json.declined } : {}),
                    ...(typeof json.lastError === 'string' ? { lastError: json.lastError } : {}),
                };
            }
            if (json.done) {
                if (!json.html) throw new Error('the build produced no HTML.');
                return { html: json.html as string, cached: !!json.cached, before: typeof json.before === 'string' ? json.before : '' };
            }
        }
        throw new Error('the widget build stream ended without a result.');
    },

    // Keep this build as the spec's, over a newer one that did not run or that
    // the learner went back from. `over`: only if that one is still the stored one.
    keepWidgetBuild: (spec: string, html: string, over?: string) =>
        request<{ kept: boolean }>('/ai/widget/build', { method: 'PUT', body: JSON.stringify({ spec, html, over }) }),

    // The specialist authoring pass for ```animation and ```p5 (server/
    // visualAuthor.js). Same protocol as compileWidget above, deliberately —
    // same queue, same cache-first answer, same `cacheOnly` consent gate — so
    // the two hard visual kinds behave exactly like the widget the split was
    // first built for.
    authorVisual: async (
        kind: string,
        brief: string,
        opts: { error?: string; previousSpec?: string; force?: boolean; cacheOnly?: boolean; auto?: boolean; origin?: import('./types').AITaskOrigin } = {},
        onEvent?: (evt: { status?: string; queuePosition?: number | null; thinking?: number; progress?: number; buildKey?: string }) => void,
        signal?: AbortSignal,
    ): Promise<{ spec: string; cached: boolean; declined?: string; lastError?: string }> => {
        const response = await apiFetch(`${SSE_BASE}/ai/visual/author`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind, brief, ...opts }),
            signal,
        }, false, { unasked: !!opts.auto });
        if (!response.ok) {
            let msg = `visual authoring request failed (${response.status})`;
            try {
                const j = await response.json();
                msg = serverText(j) ?? msg;
            } catch { /* non-JSON error body */ }
            throw Object.assign(new Error(msg), { modelPermission: needsModelPermission(response) });
        }
        // Which build the server answered for, so the block can watch the task
        // list for it (a build another device starts, finishes or fails).
        const buildKey = response.headers.get('X-Build-Key');
        if (buildKey) onEvent?.({ buildKey });
        const body = response.body;
        if (!body) throw new Error('No response body');

        // Task-backed, so the server keeps it alive with comments; a
        // silent socket here is the phone having been put down.
        for await (const json of readSse(body, { signal, staleMs: SSE_STALE_MS })) {
            if (typeof json.status === 'string') {
                onEvent?.({ status: json.status, queuePosition: json.queuePosition ?? null });
            }
            if (typeof json.thinking === 'number') onEvent?.({ thinking: json.thinking });
            if (typeof json.progress === 'number') onEvent?.({ progress: json.progress });
            if (json.cancelled) {
                throw Object.assign(new Error('the drawing was cancelled.'), { cancelled: true });
            }
            if (json.error) throw new Error(serverText(json) ?? String(json.error));
            if (json.miss) {
                return {
                    spec: '', cached: false,
                    ...(typeof json.declined === 'string' ? { declined: json.declined } : {}),
                    ...(typeof json.lastError === 'string' ? { lastError: json.lastError } : {}),
                };
            }
            if (json.done) {
                if (!json.spec) throw new Error('the specialist produced nothing.');
                return { spec: json.spec as string, cached: !!json.cached };
            }
        }
        throw new Error('the visual authoring stream ended without a result.');
    },

    // A build that came back from the model and would not RUN (the widget's
    // hidden probe caught a runtime error). The server cannot see that, so it
    // is told — and the unattended path stops rebuilding it on every render.
    reportVisualBuildFailure: (kind: string, spec: string, error: string) =>
        request<{ recorded: boolean }>('/ai/visual/build-failed', {
            method: 'POST',
            body: JSON.stringify({ kind, spec, error }),
        }),

    // Bulk study material. Not SSE: the job runs on the server's own chain and
    // outlives the dialog, so the client polls and may close/reload freely.
    getBulkCandidates: (projectId: number) =>
        request<{ candidates: BulkCandidate[]; max: number }>(
            `/projects/${projectId}/bulk-candidates`),

    startBulkGeneration: (body: {
        projectId: number;
        nodeIds: number[];
        kinds: BulkKind[];
        questionCount?: number;
        cardCount?: number;
        skipExisting?: boolean;
    }) => request<BulkJobStatus>('/ai/bulk', { method: 'POST', body: JSON.stringify(body) }),

    getBulkStatus: () => request<BulkJobStatus | null>('/ai/bulk'),

    cancelBulkGeneration: () => request<{ cancelled: boolean }>('/ai/bulk', { method: 'DELETE' }),

    generateFlashcards: (nodeId: number, count: number = 10) =>
        request<{ count: number; ids: number[] }>('/ai/flashcards', {
            method: 'POST',
            body: JSON.stringify({ nodeId, count })
        }),

    // Streaming variant of generateFlashcards: reports the model's reasoning
    // character count (`onThinking`) and running output length (`onProgress`)
    // over SSE (mirrors streamGenerateQuiz), so the UI can show a live
    // "Thinking… / Generating…" count instead of a static spinner.
    streamGenerateFlashcards: async (
        nodeId: number,
        count: number = 10,
        onProgress?: (chars: number) => void,
        onThinking?: (chars: number) => void,
        signal?: AbortSignal,
    ): Promise<{ count: number; ids: number[] }> => {
        const response = await apiFetch(`${SSE_BASE}/ai/flashcards/stream`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ nodeId, count }),
            signal,
        });

        // As `streamGenerateQuiz`: a refusal is JSON, not a stream.
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(serverText(data) ?? `Flashcard generation failed (HTTP ${response.status})`);
        }

        const body = response.body;
        if (!body) throw new Error('No response body');

        for await (const json of readSse(body, { signal })) {
            if (typeof json.progress === 'number') onProgress?.(json.progress);
            if (typeof json.thinking === 'number') onThinking?.(json.thinking);
            if (json.cancelled) {
                throw Object.assign(new Error('Generation was cancelled.'), { cancelled: true });
            }
            if (json.error) {
                throw Object.assign(new Error(serverText(json) ?? String(json.error)), { rawResponse: json.rawResponse ?? null, inTaskBar: true });
            }
            if (json.done) return { count: json.count, ids: json.ids };
        }
        throw new Error('Flashcard stream ended without a result');
    },

    getFlashcards: (nodeId: number) => request<Flashcard[]>(`/ai/flashcards/${nodeId}`),

    // What is on the card. A rating and its undo go to the same address as
    // answers (`offline/ratings.ts`).
    updateFlashcard: (id: number, data: Partial<Flashcard>) =>
        request<Flashcard>(`/ai/flashcards/${id}`, {
            method: 'PUT',
            body: JSON.stringify(data)
        }),

    // Spaced-repetition tuning: the review log and the FSRS parameter fit.
    getSrsStatus: () => request<SrsStatus>('/srs/status'),
    // A fit is seconds of arithmetic in a worker thread; well past the
    // default request timeout on a big log.
    optimizeSrs: () => request<SrsFitResult>('/srs/optimize', { method: 'POST', timeout: 10 * 60 * 1000 }),
    resetSrsParams: () => request<{ ok: boolean }>('/srs/params', { method: 'DELETE' }),

    // Mastery-model tuning: the learner's own BKT rates.
    getMasteryModel: () => request<MasteryModelStatus>('/mastery/model'),
    optimizeMastery: () => request<BktFitResult>('/mastery/optimize', { method: 'POST', timeout: 120_000 }),
    resetMasteryParams: () => request<{ ok: boolean }>('/mastery/params', { method: 'DELETE' }),

    deleteFlashcard: (id: number) => request<{ success: boolean }>(`/ai/flashcards/${id}`, { method: 'DELETE' }),

    // The cards of one picture with covered parts (server/coverCards.js), named by any one of them.
    /** `attempt` names the picture on the page, so a save sent again makes no second set. */
    createCoverSet: async (nodeId: number, picture: NewPicture, data: CoverSetEdit & { attempt: string }): Promise<CoverSet & { rows: Flashcard[]; added: number; removedIds?: number[] }> => {
        const form = new FormData();
        form.append('data', JSON.stringify({ ...data, credit: picture.credit }));
        form.append('picture', picture.blob, picture.name);
        const res = await sendUpload(`/nodes/${nodeId}/covered-pictures`, form);
        if (!res.ok) {
            let msg = `Upload failed: ${res.status}`;
            try { const d = await res.json(); msg = serverText(d) ?? msg; } catch { /* non-JSON */ }
            throw Object.assign(new Error(msg), { status: res.status });
        }
        return res.json();
    },
    findPictures: (nodeId: number, words: string, signal?: AbortSignal) =>
        request<FoundPictures>('/covered-pictures/find', { method: 'POST', body: JSON.stringify({ nodeId, words }), signal, timeout: 90_000 }),
    foundPictureUrl: (id: string) => `${BASE}/covered-pictures/found/${id}`,
    foundPicture: async (id: string): Promise<Blob> => {
        const res = await apiFetch(`${BASE}/covered-pictures/found/${id}`);
        if (!res.ok) throw new Error(serverText(await res.json().catch(() => null)) ?? `Loading failed: ${res.status}`);
        return res.blob();
    },
    /** The labels of a found picture; the same as `findLabels`, without sending it back. */
    foundLabels: (id: string, signal?: AbortSignal) => request<{ labels: FoundLabel[] }>(`/covered-pictures/found/${id}/labels`, { signal, timeout: 90_000 }).then(r => r.labels),
    /** The labels of a picture, found on this machine (server/labelFinder.js). */
    findLabels: async (picture: Pick<NewPicture, 'blob' | 'name'>, signal?: AbortSignal): Promise<FoundLabel[]> => {
        const form = new FormData();
        form.append('picture', picture.blob, picture.name);
        const res = await sendUpload('/covered-pictures/labels', form, { signal });
        if (!res.ok) throw new Error(`Finding labels failed: ${res.status}`);
        return (await res.json()).labels;
    },
    /** The same for a picture that has its cards already, named by one of them. */
    savedLabels: (cardId: number, signal?: AbortSignal) => request<{ labels: FoundLabel[] }>(`/covered-pictures/${cardId}/labels`, { signal, timeout: 90_000 }).then(r => r.labels),
    getCoverSet: (cardId: number) => request<CoverSet>(`/covered-pictures/${cardId}`),
    updateCoverSet: (cardId: number, data: CoverSetEdit) =>
        request<CoverSet & { rows: Flashcard[]; added: number; removed: number; removedIds?: number[] }>(`/covered-pictures/${cardId}`, { method: 'PUT', body: JSON.stringify(data) }),
    deleteCoverSet: (cardId: number) => request<{ removed: number; ids: number[] }>(`/covered-pictures/${cardId}`, { method: 'DELETE' }),

    // Documents
    uploadDocument: (data: { nodeId?: number; projectId?: number; title: string; content: string; fileType?: string }) =>
        request<{ id: number; chunks: number }>('/documents', {
            method: 'POST',
            body: JSON.stringify(data)
        }),

    getDocuments: (nodeId?: number, projectId?: number) => {
        const params = new URLSearchParams();
        if (nodeId) params.set('nodeId', String(nodeId));
        if (projectId) params.set('projectId', String(projectId));
        return request<Document[]>(`/documents?${params}`);
    },

    // Upload original files (pdf/docx/xlsx/txt/md). The browser sets the
    // multipart Content-Type/boundary, so this bypasses the JSON `request` helper.
    uploadDocumentFiles: async (
        files: File[],
        opts: { projectId?: number; nodeId?: number; signal?: AbortSignal; onProgress?: (fraction: number) => void }
    ): Promise<{ documents: UploadedDocument[] }> => {
        const form = new FormData();
        files.forEach(f => form.append('files', f));
        if (opts.projectId) form.append('projectId', String(opts.projectId));
        if (opts.nodeId) form.append('nodeId', String(opts.nodeId));
        const res = await sendUpload('/documents/upload', form, { signal: opts.signal, onProgress: opts.onProgress });
        if (!res.ok) {
            let msg = `Upload failed: ${res.status}`;
            try { const d = await res.json(); msg = serverText(d) ?? msg; } catch { /* non-JSON */ }
            throw new Error(msg);
        }
        return res.json();
    },

    /** Read files for a project that does not exist yet (the New project
     *  dialog): each comes back with its pages, text and contents, or why not. */
    stageDocumentFiles: async (files: File[]): Promise<{ documents: StagedDocument[] }> => {
        const form = new FormData();
        files.forEach(f => form.append('files', f));
        const res = await sendUpload('/documents/staged', form);
        if (!res.ok) {
            let msg = `Upload failed: ${res.status}`;
            try { const d = await res.json(); msg = serverText(d) ?? msg; } catch { /* non-JSON */ }
            throw new Error(msg);
        }
        return res.json();
    },

    /** Move staged files into a project's vault ("Create empty"). */
    claimStagedDocuments: (projectId: number, ids: string[]) =>
        request<{ documents: { stagedId: string; id: number }[] }>('/documents/staged/claim', {
            method: 'POST',
            body: JSON.stringify({ projectId, ids }),
        }),

    getStagedDocument: (id: string) => request<StagedDocument>(`/documents/staged/${encodeURIComponent(id)}`),

    /** The scanned pages of a stored PDF; reading them starts only with `readScan`. */
    getScan: (hash: string) => request<FileScan>(`/scans/${hash}`),
    /** `again`: also the pages that could not be read before. */
    readScan: (hash: string, again: boolean) =>
        request<FileScan>(`/scans/${hash}/read`, { method: 'POST', body: JSON.stringify({ again }) }),
    stopScan: (hash: string) => request<FileScan>(`/scans/${hash}/stop`, { method: 'POST' }),

    discardStagedDocument: (id: string) =>
        request<{ removed: boolean }>(`/documents/staged/${encodeURIComponent(id)}`, { method: 'DELETE' }),

    // ---- Short courses (server/routes/shortCourses.js) ----

    /** Read a link, or a transcript the learner pasted, and stage it. An
     *  unreadable source is an answer (`ok: false`), not an error. A page or a
     *  video can take a while, so the wait is longer than a plain call's. */
    readShortSource: (body: { url?: string; transcript?: string; title?: string }, signal?: AbortSignal) =>
        request<ShortRead>('/short-courses/read', { method: 'POST', body: JSON.stringify(body), signal, timeout: 120_000 }),

    discardShortSource: (stagedId: string) =>
        request<{ ok: boolean }>(`/short-courses/read/${encodeURIComponent(stagedId)}`, { method: 'DELETE' }),

    /** Make the course and start writing it (a `short_course` task). A link
     *  sent here is read first, so this waits as long as a read. */
    createShortCourse: (body: ShortCourseCreate) =>
        request<{ projectId: number; taskId: string | null; existed?: boolean }>('/short-courses', {
            method: 'POST', body: JSON.stringify(body), timeout: 120_000,
        }),

    retryShortCourse: (projectId: number) =>
        request<{ projectId: number; taskId: string | null }>(`/short-courses/${projectId}/retry`, { method: 'POST' }),

    // Full extracted text of one document, for the "view extracted text" preview.
    getDocumentText: (id: number) =>
        request<{ title: string; status?: string; error?: string | null; original?: boolean; char_count: number; content: string }>(
            `/documents/${id}/text`
        ),

    // URL to view/download a stored original (open in a new tab).
    documentOriginalUrl: (id: number) => `${BASE}/documents/${id}/original`,

    // MOCK EXAMS: past papers sat by hand and marked by the learner (server/mockExams.js).
    getMockExams: (projectId: number) => request<MockExamList>(`/projects/${projectId}/mock-exams`),
    addExamPaper: (projectId: number, paper: ExamPaperInput) =>
        request<{ paper: ExamPaper }>(`/projects/${projectId}/mock-exams`, { method: 'POST', body: JSON.stringify(paper) }),
    /** A Dutch central exam's N-term, or null to take it away; finished mocks follow it. */
    setNTerm: (paperId: number, nTerm: number | null) =>
        request<{ paper: ExamPaper }>(`/mock-exams/papers/${paperId}/n-term`, { method: 'PUT', body: JSON.stringify({ nTerm }) }),
    deleteExamPaper: (paperId: number) => request<{ ok: true }>(`/mock-exams/papers/${paperId}`, { method: 'DELETE' }),
    startMock: (paperId: number, question: string | null) =>
        request<{ sitting: MockSitting }>(`/mock-exams/papers/${paperId}/sittings`, { method: 'POST', body: JSON.stringify({ question }) }),
    getMock: (id: number) => request<MockDetail | CourseMockDetail>(`/mock-sittings/${id}`),
    // A mock from the course's own questions, answered on screen.
    setRealExam: (projectId: number, exam: Partial<RealExam>) =>
        request<{ exam: RealExam | null }>(`/projects/${projectId}/exam`, { method: 'PUT', body: JSON.stringify(exam) }),
    drawMock: (projectId: number, size: number, minutes: number | null) =>
        request<{ sitting: MockSitting; asked: number; drawn: number; short: boolean }>(`/projects/${projectId}/mock-exams/draw`, { method: 'POST', body: JSON.stringify({ size, minutes }) }),
    /**
     * One save, written once per `attemptId` (resent unchanged on a retry).
     * `keepalive`: the save sent as the page goes away outlives the page.
     */
    saveMockAnswer: (id: number, save: { partId: number; answer?: string; later?: boolean; attemptId: string; timing?: AnswerTiming }, keepalive = false) =>
        request<{ duplicate: boolean; answered: number; left: number; later: number }>(`/mock-sittings/${id}/answers`, { method: 'PUT', body: JSON.stringify(save), keepalive }),
    mockClock: (id: number, action: 'pause' | 'resume' | 'stop') =>
        request<{ sitting: MockSitting }>(`/mock-sittings/${id}/${action}`, { method: 'POST' }),
    /** The pause sent as the page goes away: `keepalive` lets it outlive the page. */
    pauseMockOnLeave: (id: number) =>
        request<{ sitting: MockSitting }>(`/mock-sittings/${id}/pause`, { method: 'POST', keepalive: true }),
    /** Take `seconds` spent away (a call, the screen put away) off a running clock. */
    mockAway: (id: number, seconds: number) =>
        request<{ sitting: MockSitting }>(`/mock-sittings/${id}/away`, { method: 'POST', body: JSON.stringify({ seconds }) }),
    markMockPart: (id: number, partId: number, points: number | null) =>
        request<MockDetail>(`/mock-sittings/${id}/scores`, { method: 'PUT', body: JSON.stringify({ partId, points }) }),
    /**
     * `attemptId`: a course mock's finish, resent on retry, is written once.
     * `fillUnmarked`: give every ungraded part 0 in the same write ("Give them 0").
     */
    finishMock: <D = MockDetail>(id: number, { attemptId, fillUnmarked = false }: { attemptId?: string; fillUnmarked?: boolean } = {}) =>
        request<D>(`/mock-sittings/${id}/finish`, { method: 'POST', body: JSON.stringify({ attemptId: attemptId ?? null, fillUnmarked }) }),
    discardMock: (id: number) => request<{ ok: true }>(`/mock-sittings/${id}`, { method: 'DELETE' }),
    // The look back the stream offers (server/lookBack.js): read, start (or reopen), "Not now".
    getLookBack: (projectId: number) => request<{ offer: LookBackOffer | null }>(`/projects/${projectId}/look-back`),
    startLookBack: (projectId: number) =>
        request<{ sitting: MockSitting }>(`/projects/${projectId}/look-back`, { method: 'POST' }),
    skipLookBack: (projectId: number) => request<{ ok: true }>(`/projects/${projectId}/look-back/skip`, { method: 'POST' }),

    // The documents an answer's Sources line names, entry by entry (null id:
    // no document of that title is in the library now).
    citedDocuments: (entries: string[]) => {
        const q = new URLSearchParams();
        for (const e of entries) q.append('entry', e);
        return request<CitedDocument[]>(`/documents/cited?${q}`);
    },
    // The document a citation points at, open at its words.
    openPassage: ({ doc, from = 0, to, text = '', begins = '' }: Citation) =>
        request<OpenedPassage>('/documents/passage', { method: 'POST', body: JSON.stringify({ doc, from, to, text, begins }) }),

    deleteDocument: (id: number) => request<{ success: boolean }>(`/documents/${id}`, { method: 'DELETE' }),

    // Re-run PDF math recovery (e.g. after connecting a vision model). Forces a
    // fresh re-read of the original even if the doc already recovered via OCR.
    recoverDocument: (id: number) =>
        request<{ ok: boolean; recovery_status: string }>(`/documents/${id}/recover`, { method: 'POST' }),

    searchDocuments: (query: string, nodeId?: number, projectId?: number, limit: number = 5) =>
        request<{ content: string; doc_title: string; chunk_index: number }[]>('/documents/search', {
            method: 'POST',
            body: JSON.stringify({ query, nodeId, projectId, limit })
        }),

    // Semantic search (Vault embeddings) — config, index stats, and a live probe
    // of whether an embedding model is reachable.
    getEmbeddingStatus: (opts: { probe?: boolean; force?: boolean } = {}) => {
        const p = new URLSearchParams();
        if (opts.probe === false) p.set('probe', 'false');
        if (opts.force) p.set('force', 'true');
        return request<EmbeddingStatus>(`/embeddings/status?${p}`);
    },
    setEmbeddingSettings: (body: { enabled?: boolean; model?: string; provider?: import('./types').EmbeddingProvider }) =>
        request<{ config: EmbeddingConfig }>('/embeddings/settings', {
            method: 'POST',
            body: JSON.stringify(body),
        }),
    reindexEmbeddings: () =>
        request<{ queued: number }>('/embeddings/reindex', { method: 'POST' }),
    /** The embedding models the endpoint serving embeddings lists; `available`
     *  false when it publishes no such list (a local engine). */
    getEmbeddingModels: () =>
        request<{ provider: string; available: boolean; models: string[] }>('/embeddings/models'),

    // Answers that may come late (src/offline/answerSender.ts, server/answerTime.js).
    /** One answer under its own name. `said` gets the server's word on it, or null, even when the body does not arrive. */
    sendAnswer: (answer: Pick<WaitingAnswer, 'method' | 'path' | 'body' | 'zone'>, name: string, said: (word: string | null) => void, keepalive = false) =>
        request<unknown>(answer.path, {
            method: answer.method,
            headers: { 'Content-Type': 'application/json', 'X-Answer': name, ...(answer.zone ? { 'X-Time-Zone': answer.zone } : {}) },
            body: JSON.stringify(answer.body),
            seen: (res) => said(res.headers.get('X-Answer-Outcome')),
            keepalive,
        }),
    /**
     * A course to keep on this device (src/offline/courses.ts): its text, its size in bytes and its tag; null when it is
     * still as `tag` says. No screen waits for it. `onShare`: how much of it has come, its pictures and sounds included, 0 to 1.
     */
    getCourseCopy: (id: number, tag?: string, { signal, onShare }: { signal?: AbortSignal; onShare?: (share: number) => void } = {}): Promise<{ text: string; size: number; tag: string } | null> =>
        sendRequest<{ text: string; size: number; tag: string }>(`/projects/${id}/offline`, {
            headers: tag ? { 'If-None-Match': tag } : {},
            timeout: 120_000,
            signal,
            read: async (res, alive) => {
                const whole = Number(res.headers.get('X-Body-Length')), files = Number(res.headers.get('X-Files-Length')) || 0;
                const pieces = res.body!.getReader(), decoder = new TextDecoder();
                let text = '', size = 0;
                for (;;) {
                    const { done, value } = await pieces.read();
                    if (done) break;
                    alive();
                    size += value.length;
                    text += decoder.decode(value, { stream: true });
                    if (whole > 0) onShare?.(Math.min(size, whole) / (whole + files));
                }
                return { text: text + decoder.decode(), size, tag: res.headers.get('ETag') ?? '' };
            },
        }).catch((err) => { if (err?.status === 304) return null; throw err; }),
    /** The build on the server's disk, and which late answers it can date. */
    getBuild: () => request<{ buildId: string | null; answerTimes?: number }>('/build'),

    // The study clock (src/hooks/useStudyClock.ts, server/studyTime.js).
    /** One flush of counted time. `keepalive` lets it outlive the page that sent it. */
    sendStudyTime: (body: { flushId: string; entries: import('./utils/studyTime').StudyEntry[] }, keepalive = false) =>
        request<StudyTimeFlushResult>('/study-time', {
            method: 'POST',
            body: JSON.stringify(body),
            keepalive,
        }),
    getNodeStudyTime: (nodeId: number) => request<import('./types').NodeStudyTime>(`/study-time/nodes/${nodeId}`),
    getProjectStudyTime: (projectId: number) => request<import('./types').ProjectStudyTime>(`/study-time/projects/${projectId}`),

    // AI Project Creation (SSE)
    createProjectWithAI: (
        name: string,
        description: string,
        color: string,
        icon: string,
        signal?: AbortSignal,
        contentLanguage = '',
        /** Staged files the course is built from (stageDocumentFiles). */
        documentIds: string[] = [],
        /** The form's Size row; 'auto' leaves it to the model. */
        size: SizeChoice = 'auto',
        /** YYYY-MM-DD: becomes the course's deadline and bounds its size; '' for none. */
        deadline = ''
    ): AsyncGenerator<AIProjectProgress> =>
        streamCreationSse('/ai/create-project', { name, description, color, icon, content_language: contentLanguage, documentIds, size, deadline: deadline || null }, signal),

    /** The icon and colour that suit a new course's title; `look: null` when the model has none to offer.
     *  Waits a little longer than the server does (`COURSE_LOOK.limitMs`). */
    courseLook: (name: string, signal?: AbortSignal) =>
        request<{ look: CourseLook | null }>('/ai/course-look', { method: 'POST', body: JSON.stringify({ name }), signal, timeout: 50000 }),

    /** Carry on a creation that stopped: the server writes only what is missing
     *  from the project (a phase's sections, a section's topics, a topic's link
     *  pass) and streams the same frames a fresh run does. */
    continueCreation: (projectId: number, signal?: AbortSignal): AsyncGenerator<AIProjectProgress> =>
        streamCreationSse('/ai/continue-creation', { projectId }, signal),

    /** Did a creation stop before it finished this project, so the course page
     *  offers to carry it on? Read from what the run wrote; no model is asked. */
    getContinueCreation: (projectId: number) =>
        request<{ canContinue: boolean; running: boolean }>(`/ai/continue-creation/${projectId}`),

    /** Cancel ONE run — by its run id when known (the only handle before the
     *  project row exists), else by project. Never sends an empty body: that
     *  cancels every run on the server, and several may be live at once. */
    cancelProjectWithAI: (target: { runId?: string | null; projectId?: number | null }) =>
        request<{ success: boolean; projectId?: number | null; message: string }>(
            '/ai/cancel-creation',
            {
                method: 'POST',
                body: JSON.stringify(target.runId ? { runId: target.runId } : { projectId: target.projectId ?? -1 }),
            }
        ),

    downloadDebugLog: (logData: any, filename: string = 'ai-creation-debug') =>
        saveBlob(new Blob([JSON.stringify(logData, null, 2)], { type: 'application/json' }), `${filename}-${todayStr()}.json`),

    // Unified Search
    search: (query: string, options?: { near?: number; limit?: number; lang?: string }) => {
        const params = new URLSearchParams({ q: query });
        // The open course: the whole library is searched, its results come first.
        if (options?.near) params.set('near', String(options.near));
        if (options?.limit) params.set('limit', String(options.limit));
        // The UI language: settings are matched by their names in it and in English.
        if (options?.lang) params.set('lang', options.lang);
        // Settings has rows only the phone app draws, and leaves one out there.
        if (phoneApp()) params.set('app', 'phone');
        return request<SearchResults>(`/search?${params}`);
    },

    searchSuggest: (query: string, options?: { projectId?: number; limit?: number }) => {
        const params = new URLSearchParams({ q: query });
        if (options?.projectId) params.set('projectId', String(options.projectId));
        if (options?.limit) params.set('limit', String(options.limit));
        return request<SearchSuggestion[]>(`/search/suggest?${params}`);
    },

    // MASTERY
    getNodeMastery: (nodeId: number) =>
        request<any>(`/nodes/${nodeId}/mastery`),

    getProjectMastery: (projectId: number) =>
        request<any[]>(`/projects/${projectId}/mastery`),

    /** What the app thinks the learner knows about one topic, and the evidence behind it. */
    getEvidenceTrail: (nodeId: number) =>
        request<EvidenceTrail>(`/nodes/${nodeId}/evidence`),

    // `unscored`: the answers the check left out (given after Explain, never
    // marked), sent for the answer record only (server/answerLog.js).
    submitMasteryCheck: (projectId: number, nodeId: number, score: number, total: number, questions?: any[], asked?: AskedQuestion[], attemptId?: string,
        review?: (SittingReviewItem & { timing?: AnswerTiming })[], unscored?: (SittingReviewItem & { reason: 'helped' | 'unmarked'; timing?: AnswerTiming })[]) =>
        request<any>(`/projects/${projectId}/mastery/mastery-check`, {
            method: 'POST',
            body: JSON.stringify({ nodeId, score, total, questions, asked, attemptId, review, ...(unscored?.length ? { unscored } : {}) }),
        }),

    getGhostQuestions: (projectId: number, max?: number) =>
        request<any[]>(`/projects/${projectId}/ghost-questions${max ? `?max=${max}` : ''}`),

    // ATLAS — the library as one space (server/atlas.js). Never rejects on a
    // missing topic space: `available:false` + `reason` is the answer.
    getAtlas: (opts: { refresh?: boolean; archived?: boolean; names?: boolean } = {}) => {
        const params = new URLSearchParams();
        if (opts.refresh) params.set('refresh', 'true');
        if (opts.archived) params.set('archived', 'true');
        // false: no model is asked to name what has no name yet.
        if (opts.names === false) params.set('names', 'false');
        const qs = params.toString();
        // Many new topics are seated first, which takes longer than an ordinary answer.
        return request<AtlasData>(`/atlas${qs ? `?${qs}` : ''}`, { timeout: 120_000 });
    },
    /** Vectors and places for what a course being written has so far. A library's first vectors take a while. */
    mapArrivals: (projectId: number) =>
        request<AtlasArrivals>('/atlas/arrivals', { method: 'POST', body: JSON.stringify({ projectId }), timeout: 120000 }),
    /** Lays the whole map out again: every place may move. Answers with the new map. `press` names
     *  the press: asked again with the same name, one that took too long is not drawn twice. */
    redrawAtlas: (press: string) => request<AtlasData>('/atlas/redraw', { method: 'POST', body: JSON.stringify({ press }), timeout: 120_000 }),
    /** Never builds the atlas: counted against the last one built, or the stored names. */
    getAtlasNaming: () => request<AtlasNamingStats>('/atlas/naming'),

    // Name a region by hand, or hand it back to the map. Addressed by the
    // region's signature, which it keeps while it grows. Both invalidate the
    // atlas server-side, so the next load draws it.
    renameAtlasRegion: (signature: string, label: string, size?: number) =>
        request<{ label: string; labelSource: 'user' }>(`/atlas/regions/${signature}/name`, {
            method: 'PUT',
            body: JSON.stringify({ label, size }),
        }),

    resetAtlasRegionName: (signature: string) =>
        request<{ ok: boolean }>(`/atlas/regions/${signature}/name`, { method: 'DELETE' }),

    // LEARNING FEED (home page)
    getFeed: (exclude?: string[], limit = 15, scope?: FeedScope, courses?: number[], practice?: FeedPractice | null, opts?: { updates?: boolean }) => {
        const params = new URLSearchParams({ limit: String(limit) });
        if (exclude && exclude.length) params.set('exclude', exclude.join(','));
        // A background pull, not a page asked for by scrolling: new teaching
        // of the courses on screen only, never more flashcards (`composeFeed`'s
        // `updates`).
        if (opts?.updates) params.set('updates', '1');
        // Today's course blocks already on screen, in order: the block the
        // reader is in continues before the next course opens.
        if (!scope && courses && courses.length) params.set('courses', courses.join(','));
        // Four scopes, one endpoint: nothing (the whole library), one course,
        // one topic/section, or practice of a course's weakest topics. See `composeFeed` in server/feed.js.
        if (scope?.kind === 'node') params.set('nodeId', String(scope.id));
        else if (scope?.kind === 'project') params.set('projectId', String(scope.id));
        else if (scope?.kind === 'practice') {
            params.set('projectId', String(scope.id));
            params.set('weakest', String(scope.section ?? 0));
            params.set('rounds', String(practice?.rounds ?? 1));
        }
        // Practice presses on a finished topic's page: how many rounds of its
        // own questions it holds so far (on a section's page, a topic under it).
        if (scope?.kind === 'node' && practice && practice.rounds > 0) {
            params.set('practice', String(practice.nodeId));
            params.set('rounds', String(practice.rounds));
        }
        return request<FeedResponse>(`/feed?${params.toString()}`).then((page) => {
            for (const [id, uuid] of Object.entries(page.topics ?? {})) noteTopic(Number(id), uuid);
            return page;
        });
    },

    // The day's header without its stream: a plan changed from Today redraws its deadline.
    getFeedHeader: () => request<FeedResponse['header']>('/feed/header'),

    // A finished or skipped topic's lesson written again (or, with none kept,
    // for the first time), from its page's "Write a new version".
    writeClosedLesson: (nodeId: number) =>
        request<{ newVersion: boolean; lessonWrite: LessonWrite | null }>(`/feed/nodes/${nodeId}/lesson/write`, { method: 'POST' }),

    // A topic's saved lesson in brief, for its row in the topic's details.
    getLessonSummary: (nodeId: number) =>
        request<LessonSummary>(`/feed/nodes/${nodeId}/lesson`),

    // The parts of a topic already read, before part `before` — opened on
    // demand above a part that starts mid-topic (LessonCard).
    getReadLessonParts: (nodeId: number, before: number) =>
        request<{ parts: FeedReadPart[] }>(`/feed/nodes/${nodeId}/read-parts?before=${before}`),

    // A topic learned by sight: its photos with their credit, and a new look
    // for them when none were found.
    getTopicPhotos: (nodeId: number) =>
        request<TopicPhotos>(`/nodes/${nodeId}/photos`),
    findTopicPhotos: (nodeId: number) =>
        request<TopicPhotos & { started: boolean }>(`/nodes/${nodeId}/photos/find`, { method: 'POST' }),
    // Telling the course's topics apart by their photos (server/photoPractice.js).
    getPhotoPractice: (projectId: number) =>
        request<PhotoPracticeState>(`/projects/${projectId}/photo-practice`),
    findCoursePhotos: (projectId: number) =>
        request<PhotoPracticeState & { started: boolean }>(`/projects/${projectId}/photos/find`, { method: 'POST' }),
    drawPhotoRound: (projectId: number, size?: number) =>
        request<{ items: PhotoRoundItem[] }>(`/projects/${projectId}/photo-practice/round${size ? `?size=${size}` : ''}`),
    /** An answer given inside an interactive widget: practice for the answer record, never evidence. */
    recordWidgetAttempt: (body: { nodeId: number; attemptId: string; build: string; response: unknown; measures: Record<string, unknown> | null; timing?: AnswerTiming }) =>
        request<{ ok: boolean; duplicate?: boolean }>('/answer-log/widget', { method: 'POST', body: JSON.stringify(body) }),
    answerPhoto: (projectId: number, body: { photo: string; picked: string; attemptId: string; timing?: AnswerTiming }) =>
        request<PhotoVerdict>(`/projects/${projectId}/photo-practice/answer`, { method: 'POST', body: JSON.stringify(body) }),

    // The topic a course's Study opens on, and whether its lesson is written
    // (the creation screen's Start studying).
    getFirstLesson: (projectId: number) =>
        request<{ nodeId: number | null; written: boolean }>(`/feed/projects/${projectId}/first-lesson`),

    // Try again on a topic whose first lesson could not be written.
    retryLessonWrite: (nodeId: number) =>
        request<{ lessonWrite: LessonWrite | null }>(`/feed/nodes/${nodeId}/lesson/retry`, { method: 'POST' }),

    // By the record of the text on screen; `null` takes the rating back.
    rateLesson: (lessonId: number, rating: LessonRating | null) =>
        request<{ rating: LessonRating | null }>(`/feed/lessons/${lessonId}/rating`, { method: 'PUT', body: JSON.stringify({ rating }) }),

    // The learner's own account of a lesson part, marked against the part; with
    // `reply`, an answer to the question a marking asked back (`dontKnow`:
    // the learner said they do not know, and `text` is empty).
    explainBack: (feedItemId: number, text: string, reply?: { replyTo: number; dontKnow?: true }) =>
        request<ExplainMarking>(`/feed/lessons/${feedItemId}/explain`, {
            method: 'POST',
            body: JSON.stringify(reply?.dontKnow ? { replyTo: reply.replyTo, dontKnow: true } : { text, ...(reply ? { replyTo: reply.replyTo } : {}) }),
            // The marker's model call may run 120 s; stopping sooner would
            // leave an answer stored that this screen never saw.
            timeout: 130000,
        }),

    // The cards the topic's lesson made, for the list at its end; `words` when
    // the course teaches a language (glossed words, not terms).
    getLessonCards: (nodeId: number) =>
        request<{ cards: { id: number; term: string | null; front: string; back: string }[]; words: boolean }>(`/ai/flashcards/${nodeId}/from-lesson`),

    // A checkpoint card's numbers as they are now (CheckpointCard re-asks as
    // the learner answers the topic above it).
    getCheckpointFacts: (nodeId: number) =>
        request<Pick<FeedCheckpointCard, 'feedCorrect' | 'feedTotal' | 'masteryScore' | 'gateScore' | 'shownScore' | 'practiceCeiling' | 'practiceRight' | 'practiceTotal' | 'eligible' | 'borrowedEstimate' | 'borrowedFrom' | 'practiceLifted' | 'evidenceCount' | 'checkFailed' | 'nodeStatus' | 'gateMode'>>(`/feed/nodes/${nodeId}/checkpoint`),

    // Persist an in-session visual repair into the cached card it was read in,
    // so the next load renders the fixed spec instead of repairing again (see
    // store.repairFeedVisual; mirrors updateChatMessage for the tutor). The two
    // SPECS go over the wire, not the card: a question or practice card is a
    // JSON payload server-side and the client never holds its stored form.
    // `replaced: false` means the card was regenerated in the meantime.
    repairFeedVisual: (id: number, original: string, repaired: string) =>
        request<{ success: boolean; replaced: boolean }>(`/feed/items/${id}`, {
            method: 'PUT',
            body: JSON.stringify({ original, repaired }),
        }),

    // PAPER PRACTICE (work by hand, photograph, get marked — server/paper.js)

    // Whether a vision model the server actually trusts is available. Asked
    // before offering the camera, so a learner is never invited to photograph
    // work that cannot be marked — they get the self-marking flow up front.
    getPaperCapability: () => request<{ vision: boolean; model: string | null }>('/paper/capability'),

    // The worked solution. Fetched only after submitting or on an explicit
    // "mark it myself" — never bundled with the exercise card.
    getPaperSolution: (feedItemId: number) =>
        request<{ referenceSolution: string; rubric: PaperRubricPoint[] }>(`/paper/${feedItemId}/solution`),

    // Multipart, so it bypasses the JSON `request` helper (the browser must set
    // its own boundary). The timeout is generous because this is two model calls
    // back to back — a vision transcription then a grading pass — and on a local
    // stack that is minutes, not seconds.
    gradePaperAttempt: async (feedItemId: number, image: Blob, timing?: AnswerTiming): Promise<PaperGradeResponse> => {
        const form = new FormData();
        // Before the image, so the server has it as the file arrives.
        if (timing) form.append('timing', JSON.stringify(timing));
        form.append('image', image, 'scan.jpg');
        const res = await sendUpload(`/paper/${feedItemId}/grade`, form);
        if (!res.ok) {
            let msg = `Grading failed: ${res.status}`;
            try { const d = await res.json(); msg = serverText(d) ?? msg; } catch { /* non-JSON */ }
            throw new Error(msg);
        }
        const graded = await res.json();
        noteEvidenceWrite(`/paper/${feedItemId}/grade`, { method: 'POST' });
        return graded;
    },

    selfGradePaperAttempt: (feedItemId: number, metCount: number, timing?: AnswerTiming) =>
        request<
            | { status: 'graded'; attemptId: number; score: number; total: number; selfGraded: true; unproven?: true }
            | { status: 'error'; error: string }
        >(
            `/paper/${feedItemId}/self-grade`,
            { method: 'POST', body: JSON.stringify({ metCount, ...(timing ? { timing } : {}) }) },
        ),

    getAllDueFlashcards: () => request<GlobalDueFlashcard[]>('/flashcards/due').then(noteCardTopics),
    /** What /review opens on, and its session's cards: reviews owed now, no new ones (server/dueTimes.js). */
    getReviewStart: () => request<ReviewStart>('/review'),
    /** For the phone app's reminder (src/utils/dueHandOver.ts). */
    getDueTimes: () => request<DueTimes>('/due-times'),
    getDueReviews: () => request<GlobalDueFlashcard[]>('/flashcards/due?only=reviews').then(noteCardTopics),

    /** The ledger behind the feed header's chips — see server/today.js. */
    getTodayActivity: (date?: string) =>
        request<TodayActivity>(`/today/activity${date ? `?date=${date}` : ''}`),
    /** One check or quiz from that ledger, with each answer (server/sittingReview.js). */
    getSittingReview: (evidenceId: number) => request<SittingReview>(`/today/sittings/${evidenceId}`),

    /** Each project's pace and topic extent, for the dates on its Projects card
     *  (one row per non-archived project). */
    getScheduleOverview: () => request<ScheduleOverview>('/schedule/overview'),

    // ANKI IMPORT (server/ankiImport.js)

    /**
     * Upload a deck and get back a preview. Writes nothing.
     *
     * With progress, because a real Anki collection with media can be hundreds
     * of megabytes: a silent two-minute wait on a big file reads as a hang,
     * which is the point at which people close the tab.
     */
    inspectAnkiDeck: async (file: File, onProgress?: (pct: number) => void): Promise<AnkiPreview> => {
        const form = new FormData();
        form.append('deck', file);
        const res = await sendUpload('/import/anki/inspect', form, {
            onProgress: (fraction) => onProgress?.(Math.round(fraction * 100)),
            unreached: 'The upload failed before it reached the server.',
        });
        const body: any = await res.json();
        if (res.ok && body) return body as AnkiPreview;
        throw new Error(serverText(body) || `Import failed (${res.status})`);
    },

    commitAnkiImport: (body: {
        stagingId: string; projectName: string; icon: string; color: string; swapFrontBack: boolean; keepSchedule: boolean;
        includeMedia?: boolean;
    }) => request<AnkiImportResult>('/import/anki/commit', {
        method: 'POST',
        body: JSON.stringify(body),
        // Writing a few thousand cards is one transaction, but a very large deck
        // can outlast the default timeout.
        timeout: 120000,
    }),

    /** A deck from a pasted word list; a model's meanings and sentences follow as a task. */
    createWordListDeck: (body: {
        name: string; text: string; icon: string; color: string; wordLanguage?: string | null; translateTo?: string; examples: boolean;
    }) => request<import('./types').WordListDeckResult>('/decks/word-list', {
        method: 'POST',
        body: JSON.stringify(body),
        timeout: 120000,
    }),

    /** Ask again for every meaning and sentence a word-list deck still waits for. */
    continueWordList: (projectId: number) =>
        request<{ taskId: string | null }>(`/projects/${projectId}/deck/word-list/continue`, { method: 'POST' }),

    // Card media. Descriptions serve the tutor and a screen reader from one
    // string; the sweep is a background chain, so progress is polled.
    getMediaDescriptionStatus: (projectId?: number) =>
        request<import('./types').MediaDescriptionStatus>(
            `/media-descriptions/status${projectId ? `?projectId=${projectId}` : ''}`),

    runMediaDescriptions: (projectId?: number) =>
        request<{ started: boolean; total?: number; reason?: string }>('/media-descriptions/run', {
            method: 'POST', body: JSON.stringify({ projectId }),
        }),

    cancelMediaDescriptions: () =>
        request<{ ok: boolean }>('/media-descriptions/cancel', { method: 'POST' }),

    /** What is known about one card file: the description a screen reader reads instead. */
    mediaInfo: (hash: string) =>
        request<import('./types').MediaInfo>(`/media/${hash}/info`),

    /** `after`: the `cursor` of the last row shown, for the next page. */
    listMediaDescriptions: (after?: string) =>
        request<{ items: import('./types').MediaDescriptionRow[] }>(`/media-descriptions${after ? `?after=${encodeURIComponent(after)}` : ''}`),

    setMediaDescription: (hash: string, description: string) =>
        request<{ description: string | null; described_by: import('./types').MediaDescriber | null }>(`/media/${hash}/description`, {
            method: 'PUT', body: JSON.stringify({ description }),
        }),

    describeMedia: (hash: string, force = false) =>
        request<{ ok: boolean; description: string }>(`/media/${hash}/describe`, {
            method: 'POST', body: JSON.stringify({ force }),
        }),

    cancelAnkiImport: (stagingId: string) =>
        request<{ success: boolean }>(`/import/anki/${stagingId}`, { method: 'DELETE' }),

    // PLACEMENT PROBE (server/placement.js)
    //
    // Note what is NOT here: nothing that returns an answer key alongside a
    // question. The key comes back from `answerPlacement`, after the learner
    // has committed — same contract as the paper loop's reference solution.

    getPlacement: (projectId: number) => request<PlacementStatus>(`/placement/${projectId}`),
    setPlacementDismissed: (projectId: number, dismissed: boolean) =>
        request<{ dismissed: boolean }>(`/placement/${projectId}/dismissed`, { method: 'PUT', body: JSON.stringify({ dismissed }) }),

    /**
     * Author the probe. Runs as a background task, so this streams progress and
     * survives the modal being closed — reopening reattaches to the same run
     * rather than paying for a second one.
     */
    startPlacement: async (
        projectId: number,
        onProgress?: (written: number, total: number) => void,
        signal?: AbortSignal,
    ): Promise<PlacementProbe> => {
        const response = await apiFetch(`${SSE_BASE}/placement/${projectId}/start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
            signal,
        });
        // An already-generated probe short-circuits to plain JSON rather than a
        // stream — resuming must not look like a fresh minute of authoring.
        const contentType = response.headers.get('content-type') || '';
        if (!contentType.includes('text/event-stream')) {
            const json = await response.json();
            if (json.error) throw new Error(serverText(json) ?? String(json.error));
            return json.probe as PlacementProbe;
        }

        const body = response.body;
        if (!body) throw new Error('No response body');
        for await (const json of readSse(body, { signal })) {
            if (typeof json.written === 'number') onProgress?.(json.written, json.total ?? 0);
            if (json.cancelled) throw Object.assign(new Error('Placement was cancelled.'), { cancelled: true });
            if (json.error) throw new Error(serverText(json) ?? String(json.error));
            if (json.done) return json as PlacementProbe;
        }
        throw new Error('The placement stream ended without finishing.');
    },

    answerPlacement: (probeId: number, questionIndex: number, answer: string, helped = false, timing?: AnswerTiming) =>
        request<PlacementAnswerResult>(`/placement/probe/${probeId}/answer`, {
            method: 'POST',
            body: JSON.stringify({ questionIndex, answer, ...(helped ? { helped: true } : {}), ...(timing ? { timing } : {}) }),
            // An open answer is graded by the model, which on a cold local model
            // can outlast the default timeout.
            timeout: 120000,
        }),

    finishPlacement: (probeId: number) =>
        request<{ probe: PlacementProbe; summary: PlacementSummary }>(
            `/placement/probe/${probeId}/finish`, { method: 'POST' },
        ),

    /** Undo a probe and every head start it produced. */
    discardPlacement: (projectId: number) =>
        request<{ cleared: number; rescheduled: boolean }>(`/placement/${projectId}`, { method: 'DELETE' }),

    // BACKGROUND AI TASKS (server/tasks.js registry)

    getTasks: () => request<AITaskSummary[]>('/tasks'),

    cancelTask: (id: string) => request<{ success: boolean }>(`/tasks/${id}/cancel`, { method: 'POST' }),
    /** A finished visual repair whose answer did not draw: the task becomes a failure. */
    reportRepairUnusable: (taskId: string) => request<{ success: boolean }>(`/ai/repair-visual/${encodeURIComponent(taskId)}/unusable`, { method: 'POST' }),

    dismissTask: (id: string) => request<{ success: boolean }>(`/tasks/${id}`, { method: 'DELETE' }),

    // Live task-list feed for the global task dock: full snapshot on connect,
    // then coalesced snapshots on every change. Long-lived — the caller keeps
    // it open for the app's lifetime and reconnects on failure.
    // `onChat` hears a stored message rewritten in place (a repaired visual),
    // so every window showing that conversation can reload it. Not the window
    // that wrote it: its screen already shows the new text, and reloading there
    // could land between two repairs of one message and put the first one's
    // broken spec back.
    streamTaskList: async (
        onList: (tasks: AITaskSummary[]) => void,
        signal?: AbortSignal,
        onChat?: (change: { conversationId: number }) => void,
    ): Promise<void> => {
        // Background: it reconnects every few seconds through an outage, and no
        // screen toasts its failures (`seemsNoAnswer`'s window is for theirs).
        const response = await apiFetch(`${SSE_BASE}/tasks/stream`, { signal }, true);
        const body = response.body;
        if (!body) throw new Error('No response body');

        for await (const json of readSse(body, { signal, staleMs: SSE_STALE_MS })) {
            try {
                if (Array.isArray(json.tasks)) onList(json.tasks);
                const change = json.chatChanged;
                if (change && typeof change.conversationId === 'number' && change.from !== WINDOW_ID) onChat?.({ conversationId: change.conversationId });
            } catch { /* a listener's fault does not end the feed */ }
        }
    },

    // Reattach to a running (or queued/just-finished) task: the server replays
    // everything generated so far, then follows live. Yields the same event
    // vocabulary the original stream endpoints speak ({chunk, thinking,
    // thinkingChunk, progress, phase, done, error, cancelled, …}); the
    // generator ends after a terminal frame.
    attachTask: async function* (taskId: string, signal?: AbortSignal): AsyncGenerator<any> {
        const response = await apiFetch(`${SSE_BASE}/tasks/${taskId}/stream`, { signal });
        // An error status (the auth gate's 401, say) is not a stream that ended.
        if (!response.ok) throw new Error(`Task stream failed (${response.status})`);
        const body = response.body;
        if (!body) throw new Error('No response body');

        // Detached (navigation/unmount) ends quietly — the task itself keeps running.
        for await (const json of readSse(body, { signal, endOnAbort: true, staleMs: SSE_STALE_MS })) {
            yield json;
            if (json.done || json.error || json.cancelled) return;
        }
    },
};