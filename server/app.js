// The Express app: every middleware and route, built by createApp() without
// listening.
// server/index.js binds the port; a test can import this file and walk the app.
import express from 'express';
import cors from 'cors';
import db, { DB_PATH } from './database.js';
import { aiConcurrency, withAnswerScope } from './ai.js';
import { manifestFacts } from './promptContext.js';
import { identifyRemoteAccess, mayPressUpdates, ownerPresent, ownerWindowCookie, passingStranger, requireAuth } from './auth.js';
import * as tasks from './tasks.js';
import { taskStore } from './taskStore.js';
import { failureFacts, logActivity } from './activityLog.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAllowedOrigin, originGuard } from './originGuard.js';
import { extension } from './extension.js';
import { compressJson, precompressedStatic } from './httpCompression.js';
import { slowRequestLog } from './slowLog.js';
import { errorBody, keyed } from './clientError.js';
import { freshPasswordWhen } from './reauth.js';
import { settingSpec } from './settingsSchema.js';
import { buildId } from './buildId.js';
import { SANDBOX_FRAME_PATH, sendSandboxFrame } from './sandboxFrame.js';
import { RUNNER_FRAME_PATH, sendRunnerFrame } from './runnerFrame.js';
import { appVersion } from './version.js';
import { createDesktop, isDesktop, libraryFallbackFromEnv, NOT_DESKTOP } from './desktop.js';
import { createAppIconRouter } from './appIcon.js';
import { createBootReportRouter } from './bootReport.js';
import { createShellFallback } from './shellFallback.js';
import { dataPaths } from './paths.js';
import { loadInstanceKey } from './instanceKey.js';
import { getSetting } from './settingsStore.js';
import { ANSWER_OUTCOME_HEADER, LATE_ANSWERS_VERSION, answerClock } from './answerTime.js';
import { learnerClock } from './studyDay.js';
import { isOtherRow } from './rowIdentity.js';
import { currentAppIcon, currentManifestColors } from './appIconSettings.js';
import { assertEveryBlockMounted, mountRoutes, routeTable } from './routes/routeTable.js';
import * as authApi from './routes/auth.js';
import * as projectsApi from './routes/projects.js';
import * as deletedApi from './routes/deleted.js';
import * as tasksApi from './routes/tasks.js';
import * as catalogApi from './routes/catalog.js';
import * as nodesApi from './routes/nodes.js';
import * as onboardingApi from './routes/onboarding.js';
import * as assistantWritesApi from './routes/assistantWrites.js';
import * as systemApi from './routes/system.js';
import * as installCountApi from './routes/installCount.js';
import * as settingsApi from './routes/settings.js';
import * as providersApi from './routes/providers.js';
import * as connectionsApi from './routes/connections.js';
import * as chatApi from './routes/chat.js';
import * as attachmentsApi from './routes/attachments.js';
import * as quizzesApi from './routes/quizzes.js';
import * as visualsApi from './routes/visuals.js';
import * as flashcardsApi from './routes/flashcards.js';
import * as bulkGenerationApi from './routes/bulkGeneration.js';
import * as optimizersApi from './routes/optimizers.js';
import * as todayApi from './routes/today.js';
import * as breaksApi from './routes/breaks.js';
import * as createProjectApi from './routes/createProject.js';
import * as searchApi from './routes/search.js';
import * as documentsApi from './routes/documents.js';
import * as embeddingsApi from './routes/embeddings.js';
import * as atlasApi from './routes/atlas.js';
import * as studyTimeApi from './routes/studyTime.js';
import * as offlineApi from './routes/offline.js';
import * as importExportApi from './routes/importExport.js';
import * as authoringApi from './routes/authoring.js';
import * as mediaApi from './routes/media.js';
import * as photosApi from './routes/photos.js';
import * as coveredPicturesApi from './routes/coveredPictures.js';
import * as pagePhotoApi from './routes/pagePhoto.js';
import * as ankiApi from './routes/anki.js';
import * as bundleApi from './routes/bundle.js';
import * as courseUpdatesApi from './routes/courseUpdates.js';
import * as scheduleApi from './routes/schedule.js';
import * as completionApi from './routes/completion.js';
import * as decksApi from './routes/decks.js';
import * as studyDashboardApi from './routes/studyDashboard.js';
import * as masteryApi from './routes/mastery.js';
import * as placementApi from './routes/placement.js';
import * as itemReportsApi from './routes/itemReports.js';
import * as feedApi from './routes/feed.js';
import * as paperApi from './routes/paper.js';
import * as mockExamsApi from './routes/mockExams.js';
import * as devicesApi from './routes/devices.js';
import * as agentApi from './routes/agent.js';
import * as shortCoursesApi from './routes/shortCourses.js';
import * as liveApi from './routes/live.js';
import * as talkApi from './routes/talk.js';
import * as syncApi from './routes/sync.js';

const app = routeTable('app');

// Asked on every pump, so switching provider in Settings changes the
// parallelism on the next task (see aiConcurrency in ai.js).
tasks.setConcurrencyProvider(aiConcurrency);
// Each task keeps its own record of which model answered it (ai.js).
tasks.setRunScope(withAnswerScope);

// Every background job logs its kind, duration and stop reason. Never the task's
// label: it is the learner's topic title. `origin` is a closed vocabulary
// (tasks.js drops anything else), so it travels.
// A failure travels as its facts (failureFacts), never its message: providers
// echo the request back.
tasks.setTaskObserver(({ phase, id, kind, projectId, ms, origin }) => {
    const what = origin ? `${kind} · from ${origin}` : kind;
    const failure = phase === 'error' ? tasks.listTasks().find(t => t.id === id)?.failure : null;
    const context = failure ? manifestFacts(failure.context) : '';
    const why = phase === 'error' ? failureFacts(failure) + (context ? ` · ${context}` : '') : null;
    // `unusable` follows a `done` of the same task (tasks.resultUnusable): a
    // warning, not a second error.
    logActivity({
        area: 'task',
        event: `task.${phase}`,
        level: phase === 'error' ? 'error' : phase === 'unusable' || phase === 'interrupted' ? 'warn' : 'info',
        ms,
        projectId: projectId ?? undefined,
        detail: why ? `${what} · ${why}` : what,
    });
});

// First on purpose: this measures what the client waited for, so it starts before
// the body parser and the auth gate. See server/slowLog.js.
app.use(slowRequestLog());
// Each request keeps its own record of which model answered it (ai.js
// `withAnswerScope`).
app.use((req, res, next) => withAnswerScope(next));

// Baseline headers, set first so every response carries them, refusals and
// parser errors included. Most of the CSP stays REPORT-ONLY: enforcing it blind
// would break the styles KaTeX and Mermaid inject.
// `no-referrer`: saved links open external sites, and a local origin must not
// be announced to them.
const CSP_REPORT_ONLY = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "media-src 'self' blob:",
    "frame-src 'self'",
    "frame-ancestors 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
].join('; ');
// The ENFORCED part: directives no feature relies on. Each shuts a door that injected markup would
// otherwise have (an <object>, a <base href>, a <form action>).
//
// `frame-src`: a model-written sketch could navigate its own frame to another host carrying data,
// and no policy of the frame governs that. The parent's frame-src does, so frames go only to this
// app (widget-csp-gates.mjs and security-gates.mjs pin it). No `blob:`: a frame sent to a blob it
// made would run without the frame's first script.
//
// `connect-src` and `worker-src`: the client talks only to this server (other hosts go through
// netSafety.js), and its workers, the atlas GIF encoder and the study engine, are built files.
//
// `script-src 'self'`: script that got in as markup does not run, and strings are not turned into
// code. index.html has no inline script, and formulas and chart data are read by interpreters,
// never compiled (math-codegen is aliased to src/components/visuals/mathCodegen.cjs). The frames
// run inline script under their own policy: they load /sandbox.html (server/sandboxFrame.js)
// instead of being srcdoc documents, which would inherit this one. tools/script-src-gates.mjs pins
// the parts.
const CSP_ENFORCED = [
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    "frame-src 'self'",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "script-src 'self'",
].join('; ');
// The worker that opens a downloaded course (src/offline/engine) runs SQLite as WebAssembly, which
// `script-src 'self'` refuses. It is a file of its own, so it gets a policy of its own and the page's
// stays as it is: this one may compile WebAssembly, no string as code, and may load and ask nothing.
/** Its name, as the build gives it (tools/vite-plugin-engine.mjs). */
const STUDY_ENGINE_FILE = /^\/assets\/study-engine-[\w-]+\.js$/;
const CSP_STUDY_ENGINE = "default-src 'none'; script-src 'wasm-unsafe-eval'";
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', CSP_ENFORCED);
    res.setHeader('Content-Security-Policy-Report-Only', CSP_REPORT_ONLY);
    if (STUDY_ENGINE_FILE.test(req.path)) {
        res.setHeader('Content-Security-Policy', CSP_STUDY_ENGINE);
        res.removeHeader('Content-Security-Policy-Report-Only');
    }
    next();
});
// The document sketch and widget frames start as, under its own policy
// (server/sandboxFrame.js). Served whether or not this process serves the
// built page, since in development Vite forwards it here; outside /api, so no
// password gate: like the page's own files, it holds nothing.
app.get(SANDBOX_FRAME_PATH, sendSandboxFrame);
// The document a learner's code runs behind (server/runnerFrame.js): a shell
// under a policy with no address of any kind. Holds nothing, like the one above.
app.get(RUNNER_FRAME_PATH, sendRunnerFrame);

// Refuse the request itself, not just the answer. Mounted before the auth gate
// so a drive-by cannot even spend a login attempt, and before the body parser so
// a refused request does not get 25 MB of JSON parsed first.
app.use('/api', originGuard);
// Cross-origin access is refused, not granted: both deployments are same-origin,
// and browsers ignore CORS on same-origin responses. So reflection serves ONLY
// the embedders listed in ALLOWED_ORIGINS; originGuard refused everything else
// above.
app.use(cors({
    origin: (origin, cb) => cb(null, isAllowedOrigin(origin)),
    credentials: true,
    exposedHeaders: [ANSWER_OUTCOME_HEADER],
}));
// createApp mounts the JSON parser in two parts, so a body is parsed only after
// the password check: an unauthenticated caller must not spend event-loop time
// on every request.
//
// Routes that answer before the gate (sign-in, setup, pairing, desktop
// heartbeat) take a password, a code or a client id, so they read a small body.
const publicJson = express.json({ limit: '64kb' });
const PUBLIC_JSON_PATHS = ['/api/auth', '/api/desktop/ping', '/api/desktop/open-file', '/api/boot-report'];
// Everything after the gate. 25 MB fits a full curriculum with materials
// several times over; a higher limit would let a request park that much in
// parsed objects in RAM.
const fullJson = express.json({ limit: '25mb' });
// Express 5 leaves `req.body` undefined when a request carries no JSON body;
// the routes destructure it, so an empty POST would be a TypeError and a 500
// instead of the route's own 400.
app.use((req, res, next) => {
    if (req.body === undefined) req.body = {};
    next();
});
// Gzip large answers. Wraps `res.json` for every route mounted after it, including those
// before the auth gate. See server/httpCompression.js.
app.use(compressJson());

const headMiddleware = app.takeRoutes();

// Production standalone mode: when ./dist exists, serve the built SPA from this
// origin. API-only without dist, and always under `--api-only` (`npm run server`, so
// `npm run dev`): there Vite serves the page and proxies /api over http, so a
// leftover dist must not switch this to standalone (and to https, see
// server/index.js).
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '..', 'dist');
const servingSPA = !process.argv.includes('--api-only') && fs.existsSync(path.join(distDir, 'index.html'));

// Which build is on disk. The page polls this and reloads when the answer changes
// (`src/utils/freshness.ts`, server/buildId.js). Kept cheap (a stat, then a cached
// string) because it is asked on every focus.
//
// `null` in a dev checkout: there is no dist and the client ignores null.
// `answerTimes`: which answers this server can date when they are sent late
// (server/answerTime.js). An older server says nothing and would date them now.
app.get('/api/build', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ buildId: servingSPA ? buildId(path.join(distDir, 'index.html')) : null, answerTimes: LATE_ANSWERS_VERSION });
});

if (servingSPA) {
    // Serve the build's `.br`/`.gz` twin when the caller takes one (written by
    // `tools/precompress.mjs`); falls through when absent.
    app.use(precompressedStatic(distDir));
    // Hashed assets are immutable; index.html / sw.js must always revalidate so a
    // rebuild is picked up instead of being pinned by a stale cache.
    app.use(express.static(distDir, {
        setHeaders: (res, filePath) => {
            if (filePath.includes(`${path.sep}assets${path.sep}`)) {
                res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            } else {
                res.setHeader('Cache-Control', 'no-cache');
            }
        },
    }));
    // SPA history fallback: any non-API GET returns index.html; a hashed file of
    // another build is a 404 (server/shellFallback.js). Before the error handler.
    app.use(createShellFallback(distDir));
}

app.use((err, req, res, next) => {
    // If headers are not sent yet, answer properly. A client error the
    // middleware already classified (the body parser's 400 or 413) keeps its
    // status.
    //
    // A 500 says one fixed sentence with a reference; the whole error goes to
    // the log under that reference (server/clientError.js), never to the caller.
    if (!res.headersSent) {
        const status = Number(err?.status || err?.statusCode);
        if (status >= 400 && status < 500) {
            // Nothing is logged: a malformed body is the caller's mistake, and
            // a stack per bad request would let anyone fill the log.
            const said = err.expose === false || !err.message ? keyed('Bad request') : errorBody(err, status);
            return res.status(status).json(said);
        }
        res.status(500).json(errorBody(err));
    }
    else {
        console.error('[Express Error Handler]', err?.message || err);
        try { res.end(); } catch (_) { /* connection already closed */ }
    }
});

const tailMiddleware = app.takeRoutes();

/**
 * Build the Express app: the recorded route blocks mounted in registration order,
 * with the desktop routers, the icon router and the auth gate between them. Opens
 * no socket and starts no job.
 *
 * `port` and `onShutdown` are used only by the desktop lifecycle
 * (server/desktop.js).
 *
 * Every call mounts the same handlers and middleware instances, which is what a
 * second app in a test wants.
 */
export function createApp({ port = () => Number(process.env.PORT) || 3001, onShutdown = () => {} } = {}) {
    // Here, not at import: a process that only imports this module must not
    // mark another process's running tasks as stopped. After the observer: the
    // tasks the last process left are logged once, as `task.interrupted`
    // (server/taskStore.js).
    tasks.setTaskStore(taskStore);
    const app = express();
    const hooks = extension();
    // Trust a loopback proxy only (e.g. `tailscale serve` → localhost). This lets
    // req.secure / X-Forwarded-Proto be honoured for the cookie Secure flag without
    // trusting arbitrary client-supplied forwarding headers. An extension may
    // name its own (server/extension.js `trustProxy`).
    app.set('trust proxy', hooks.trustProxy ?? 'loopback');
    const mounted = new Set();
    const mount = (block) => { mountRoutes(app, block); mounted.add(block); };
    mount(headMiddleware);
    // An extension's own guard (server/extension.js `requestGuard`): first on
    // every /api request, the public auth routes included.
    if (typeof hooks.requestGuard === 'function') app.use('/api', hooks.requestGuard);
    // Which other device this is, if it may come in without the password
    // (server/devices.js): read once here, before the public auth routes, so
    // the status probe and the gate below answer the same question the same way.
    app.use('/api', identifyRemoteAccess);
    app.use(PUBLIC_JSON_PATHS, publicJson);
    // Every desktop window comes in through its launch proof: once the launch
    // route has taken one (server/auth.js handleLaunch sets the flag), the
    // lifecycle watches for that window's page to start the build on disk
    // (the window watch in server/desktop.js). A launch with no good proof,
    // or any other path, starts nothing. A middleware, not a second route on
    // the launch path. Set below, once the lifecycle exists.
    let windowOpened = null;
    app.use('/api/auth/launch', (req, res, next) => {
        res.once('finish', () => { if (res.locals.ownerWindow) windowOpened?.(); });
        next();
    });
    mount(authApi.routes);

    // --- Desktop lifecycle (server/desktop.js) ------------------------------------
    // Present only when the desktop launcher started this process. The status probe
    // and the heartbeat are public: the launcher is not a browser and holds no
    // session, and the locked screen must count as an open window too.
    const desktop = isDesktop()
        ? createDesktop({
            dataDir: dataPaths().dataDir,
            dbPath: DB_PATH,
            version: appVersion().version,
            port,
            getSetting,
            setSetting: (key, value) =>
                db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value),
            onShutdown,
            libraryFallback: libraryFallbackFromEnv(),
            // The key the launcher's challenge is answered with: the same
            // file in the same folder the launcher reads (desktop/launcher.js),
            // made by whichever of the two gets there first.
            instanceKey: loadInstanceKey(dataPaths().dataDir),
            // The window watch: the build a window's page must report, and the
            // browser profile whose marker says it did (desktop/launcher.js).
            buildId: () => (servingSPA ? buildId(path.join(distDir, 'index.html')) : null),
            profileDir: process.env.TERRAMENTOR_BROWSER_PROFILE || null,
            // Only the window's own heartbeat speaks for it: the cookie its
            // launch set. A phone or another browser has none.
            fromWindow: (req) => ownerWindowCookie(req),
            libraryEmpty: () => {
                try { return db.prepare('SELECT COUNT(*) AS n FROM live_projects projects').get().n === 0; }
                catch { return false; }
            },
        })
        : null;
    if (desktop) {
        app.use(desktop.publicRouter);
        windowOpened = desktop.windowOpened;
    } else app.get('/api/desktop/status', (req, res) => res.json(NOT_DESKTOP));

    // The app's icon (server/appIcon.js): the manifest and icon PNGs, rendered from
    // the settings rows.
    //
    // PUBLIC and above the auth gate on purpose: a locked app still has to be
    // installable, and a logo is all these endpoints disclose. The pictures live
    // under `/api` because the service worker leaves `/api` alone; a copy it kept
    // would follow the build, not the setting.
    app.use(createAppIconRouter({ readIcon: currentAppIcon, readColors: currentManifestColors }));

    // --- A page that never came up (server/bootReport.js) -------------------------
    // PUBLIC: its boot guard (public/boot-guard.js) runs before the app, so it
    // holds no session. It can write one capped, sanitised log line.
    app.use(createBootReportRouter());

    // --- Sync (server/routes/sync.js) -------------------------------------------
    // PUBLIC as a path, never as access: each master route lets in only a
    // connected computer's key, the API key or the deployment's own sign-in,
    // and refuses the rest with 401. A computer holds no session to send. The
    // browser's return to a connecting computer finishes only a hand-over this
    // app started.
    mount(syncApi.masterRoutes);

    // Everything below this line requires a valid session/bearer when a password is set.
    app.use('/api', requireAuth);
    // A body the public parser above already read is not read again.
    app.use(fullJson);
    // An answer a page kept while it had no connection runs at the time it was
    // given (server/answerTime.js). Before the learner's clock, which reads it.
    app.use('/api', answerClock(isOtherRow));
    // "Today" is the learner's day: the request runs in the zone its page sent
    // (server/studyDay.js). After the password check, so only the learner's own
    // pages move the zone kept for work that has no request.
    app.use('/api', learnerClock);
    // The desktop's own controls (quit, open the data folder, start at login,
    // window mode, restore a library) act on the COMPUTER. A device that is in
    // without a password (server/devices.js) may read them but not press them:
    // quitting from a phone in a hotel leaves nobody to start it again. A
    // password session may, as before. Updating is one of them while a password
    // is set: downloading, installing and the update check's settings replace
    // what runs on the computer. With none, a device that is in may update too
    // (auth.js mayPressUpdates); the panel stays readable from anywhere.
    const onTheComputer = (req, res, next) => {
        if (req.method === 'GET' || ownerPresent(req)) return next();
        res.status(403).json(keyed('Only on the computer itself, or with the password'));
    };
    const notAStranger = (req, res, next) => (req.method === 'GET' || !passingStranger(req) ? next()
        : res.status(403).json(keyed('Only on the computer itself, or with the password')));
    app.use('/api/desktop', onTheComputer);
    // …and the course file the launcher was asked to open is read off the
    // computer's own disk, so not even reading it is a device's to do.
    app.use('/api/desktop/opened-file', (req, res, next) =>
        (ownerPresent(req) ? next() : res.status(403).json(keyed('Only on the computer itself, or with the password'))));
    const notAGuest = (req, res, next) => (req.method === 'GET' || mayPressUpdates(req) ? next()
        : res.status(403).json(keyed('Only on the computer itself, or with the password')));
    app.use('/api/updates', notAGuest);
    // Whether this copy is counted is its owner's answer too; that the app was
    // opened (the POST) any device that is in may say.
    app.use('/api/install-count', (req, res, next) => (req.method === 'POST' ? next() : notAGuest(req, res, next)));
    // Where prompts, documents and keys go is the computer's to decide too: the
    // same rows the settings writer keeps for it ('network' in
    // settingsSchema.js) are also written by adding, editing, choosing or
    // removing a model connection, by binding a key, by the OpenRouter sign-in
    // and by the embeddings provider. A device still tests a saved connection
    // and dismisses its plan notice. Which connection each job and backup runs
    // on (server/aiJobs.js) is the same choice, one job at a time.
    app.use('/api/ai/connections', (req, res, next) =>
        (/^\/\d+\/(test|plan-notice)$/.test(req.path) ? next() : onTheComputer(req, res, next)));
    app.use('/api/ai/jobs', onTheComputer);
    app.use('/api/ai/key', onTheComputer);
    app.use('/api/ai/openrouter', onTheComputer);
    // The ChatGPT sign-in opens a listener on the computer; pulling or deleting
    // a model changes what is installed on it; a hosted search key decides
    // whose account the search terms go to. A device still lists the models
    // and tests a saved search key.
    app.use('/api/ai/chatgpt', onTheComputer);
    app.use('/api/ai/models', onTheComputer);
    app.use('/api/search/keys', (req, res, next) =>
        (/^\/[^/]+\/test$/.test(req.path) ? next() : onTheComputer(req, res, next)));
    app.use('/api/embeddings/settings', onTheComputer);
    // Its test asks whatever address it is given, from the computer.
    app.use('/api/searxng', onTheComputer);
    // With a password set, a change to an AI key, or to where the model's
    // calls and the search terms go, takes the password again within the last
    // five minutes (server/reauth.js). After onTheComputer, so a device let in
    // without the password is refused for being one, not asked for a password.
    // Each family asks for every write but the ones named here, so a route
    // added later asks until it is let off on purpose.
    const writes = (req) => req.method !== 'GET' && req.method !== 'HEAD';
    const DIRECT = /^\/[^/]+\/(test|plan-notice|use)\/?$/i;
    app.use('/api/ai/key', freshPasswordWhen(writes));
    app.use('/api/ai/openrouter', freshPasswordWhen(req =>
        // The return only spends an attempt a confirmed start made, and may
        // come back after the window has closed.
        writes(req) && !/^\/finish\/?$/i.test(req.path)));
    app.use('/api/ai/chatgpt', freshPasswordWhen(writes));
    app.use('/api/ai/connections', freshPasswordWhen(req => writes(req)
        // Testing a key or an address saves nothing; using, testing or
        // reading a saved connection changes no key and no address; nor does
        // picking another model on one. Switching between connections already
        // saved (here and in /api/ai/jobs) is not asked: it reaches only an
        // address and key the owner saved.
        && !(req.method === 'POST' && req.body?.testOnly)
        && !(req.method === 'POST' && DIRECT.test(req.path))
        && !(req.method === 'PATCH' && ['apiKey', 'baseUrl', 'region'].every(f => req.body?.[f] === undefined))));
    app.use('/api/search/keys', freshPasswordWhen(req => writes(req) && !(req.method === 'POST' && /^\/[^/]+\/test\/?$/i.test(req.path))));
    app.use('/api/settings', freshPasswordWhen(req => {
        if (!writes(req)) return false;
        let key;
        try { key = decodeURIComponent(req.path.split('/')[1] || ''); } catch { return true; }
        // A write that names no row in its path could carry any row in its body.
        return !key || settingSpec(key)?.sensitivity === 'network';
    }));
    // The embeddings provider decides where document text goes; switching the
    // feature on or naming its model does not.
    app.use('/api/embeddings/settings', freshPasswordWhen(req => writes(req) && req.body?.provider !== undefined));
    // A computer's key reads and writes the whole library until it is removed,
    // so giving one out asks as admitting a phone does; and connecting this
    // library, or choosing which of two libraries to keep, sends it to a server
    // or replaces it.
    app.use('/api/sync/connect/offer', freshPasswordWhen(writes));
    app.use('/api/sync-client/connect', onTheComputer, notAStranger, freshPasswordWhen(writes));
    app.use('/api/sync-client/choose', onTheComputer, notAStranger, freshPasswordWhen(writes));
    if (desktop) app.use(desktop.protectedRouter);
    // Connecting this library to an account, choosing which library to keep,
    // and disconnecting are the computer's to decide; a phone reads the state.
    // A stranger to a library left open to the network presses none of it: a
    // connection it made would go on after the opening (auth.js passingStranger).
    app.use('/api/sync-client', onTheComputer, notAStranger);

    mount(projectsApi.listRoutes);
    mount(tasksApi.routes);
    mount(projectsApi.editRoutes);
    mount(catalogApi.routes);
    mount(projectsApi.deleteRoutes);
    mount(deletedApi.routes);
    mount(nodesApi.nodeRoutes);
    mount(onboardingApi.routes);
    mount(assistantWritesApi.routes);
    mount(nodesApi.labelRoutes);
    mount(systemApi.routes);
    mount(installCountApi.routes);
    mount(settingsApi.routes);
    mount(devicesApi.routes);
    mount(providersApi.routes);
    mount(connectionsApi.routes);
    mount(chatApi.routes);
    mount(attachmentsApi.routes);
    mount(quizzesApi.quizRoutes);
    mount(visualsApi.routes);
    mount(flashcardsApi.generationRoutes);
    mount(bulkGenerationApi.routes);
    mount(flashcardsApi.cardRoutes);
    mount(optimizersApi.routes);
    mount(createProjectApi.routes);
    mount(searchApi.routes);
    mount(documentsApi.routes);
    mount(embeddingsApi.routes);
    mount(atlasApi.routes);
    mount(studyTimeApi.routes);
    mount(offlineApi.routes);
    mount(importExportApi.routes);
    mount(authoringApi.routes);
    mount(mediaApi.routes);
    mount(photosApi.routes);
    mount(coveredPicturesApi.routes);
    mount(pagePhotoApi.routes);
    mount(ankiApi.routes);
    mount(bundleApi.routes);
    mount(courseUpdatesApi.routes);
    mount(scheduleApi.scheduleRoutes);
    mount(completionApi.routes);
    mount(scheduleApi.scheduleEditRoutes);
    mount(decksApi.routes);
    mount(studyDashboardApi.routes);
    mount(flashcardsApi.projectCardRoutes);
    mount(quizzesApi.projectQuizRoutes);
    mount(masteryApi.routes);
    mount(placementApi.routes);
    mount(itemReportsApi.routes);
    mount(todayApi.todayRoutes);
    mount(breaksApi.routes);
    mount(feedApi.feedRoutes);
    mount(paperApi.routes);
    mount(mockExamsApi.routes);
    mount(shortCoursesApi.routes);
    mount(feedApi.feedItemRoutes);
    mount(flashcardsApi.dueRoutes);
    mount(agentApi.routes);
    mount(liveApi.routes);
    mount(talkApi.routes);
    mount(syncApi.routes);
    mount(tailMiddleware);
    assertEveryBlockMounted(mounted);
    return app;
}

export { distDir, servingSPA };
