// The Express app: every middleware and every route, in the order the server has
// always registered them, built by createApp() WITHOUT listening. server/index.js
// is what binds a port; a test can import this file and walk the app instead.
import express from 'express';
import cors from 'cors';
import db, { DB_PATH } from './database.js';
import { aiConcurrency, withAnswerScope } from './ai.js';
import { manifestFacts } from './promptContext.js';
import { identifyRemoteAccess, mayPressUpdates, ownerPresent, ownerWindowCookie, requireAuth } from './auth.js';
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
import { learnerClock } from './studyDay.js';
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
import * as createProjectApi from './routes/createProject.js';
import * as searchApi from './routes/search.js';
import * as documentsApi from './routes/documents.js';
import * as embeddingsApi from './routes/embeddings.js';
import * as atlasApi from './routes/atlas.js';
import * as studyTimeApi from './routes/studyTime.js';
import * as importExportApi from './routes/importExport.js';
import * as authoringApi from './routes/authoring.js';
import * as mediaApi from './routes/media.js';
import * as photosApi from './routes/photos.js';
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

const app = routeTable('app');

// The queue asks this on every pump, so switching provider in Settings changes
// the parallelism on the next task: one slot on a local model, three on a
// hosted API (see aiConcurrency in ai.js).
tasks.setConcurrencyProvider(aiConcurrency);
// Each task keeps its own record of which model answered it (ai.js).
tasks.setRunScope(withAnswerScope);

// Every background job leaves one line behind: what kind it was, how long it
// ran, and why it stopped. The task's LABEL never travels — it is the topic's
// title, which is the learner's content; the kind and the project id say enough
// to find it again. `origin` is a closed-vocabulary word (a surface or one of
// the app's own jobs — tasks.js drops anything else), so it travels too. A
// failure travels as its FACTS (the task's failure record, read through
// failureFacts), never its message: that is a provider's free text, and
// providers echo the request back.
tasks.setTaskObserver(({ phase, id, kind, projectId, ms, origin }) => {
    const what = origin ? `${kind} · from ${origin}` : kind;
    const failure = phase === 'error' ? tasks.listTasks().find(t => t.id === id)?.failure : null;
    // ...and what the failed call's topic context held, by piece name and size.
    const context = failure ? manifestFacts(failure.context) : '';
    const why = phase === 'error' ? failureFacts(failure) + (context ? ` · ${context}` : '') : null;
    // `unusable` follows a `done` of the same task: the browser could not
    // draw what it returned (tasks.resultUnusable). A warning, not a second
    // error for one run.
    logActivity({
        area: 'task',
        event: `task.${phase}`,
        level: phase === 'error' ? 'error' : phase === 'unusable' || phase === 'interrupted' ? 'warn' : 'info',
        ms,
        projectId: projectId ?? undefined,
        detail: why ? `${what} · ${why}` : what,
    });
});

// First in the chain on purpose: this measures what the CLIENT waited for, so it
// has to start counting before the body parser and the auth gate. Silent unless
// a request crosses a second. See server/slowLog.js.
app.use(slowRequestLog());
// Each request keeps its own record of which model answered it, so a row it
// writes names the model that wrote it (ai.js `withAnswerScope`).
app.use((req, res, next) => withAnswerScope(next));

// Baseline response headers, set first so every response carries them, the
// refusals and the parser's own errors included. Most of the CSP is still
// REPORT-ONLY: enforcing it blind would break KaTeX's injected styles and
// Mermaid's. Report-only puts every violation in the browser console while
// breaking nothing, which is how an enforced policy gets written.
// `no-referrer` is the one with teeth today: saved links open external sites,
// and a local origin has no business being announced to them.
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
// The part of the policy that is ENFORCED already: directives no feature of the
// app relies on — it embeds no plugins, sets no <base>, posts no form anywhere,
// is framed only by itself, and frames nothing but its own sandboxed visuals
// (the shell at /sandbox.html, server/sandboxFrame.js) — and each shuts a door that injected
// markup would otherwise have (an <object>, a <base href> re-pointing every
// relative URL, a <form action> carrying typed text off the machine).
//
// `frame-src` is the door a model-written p5 sketch or widget would use: its
// own CSP stops it fetching, but no policy of its own governs the frame
// NAVIGATING itself, and `location.href = 'https://…?d=…'` carries whatever
// the code holds to that host. The PARENT's frame-src does govern where its
// frames go, so a frame can now only go to this app (a navigation stopped in
// Edge, Firefox and WebKit; widget-csp-gates.mjs and security-gates.mjs pin it).
// Not `blob:`, in either policy: the app frames no blob, and a frame sent to a
// blob document it made itself would run that document without the frame's
// first script, so with WebRTC (measured in Edge).
//
// `connect-src` and `worker-src` hold for the page itself: the client connects
// to nothing but this server (requests to other hosts are the server's, through
// netSafety.js; a pressed image from elsewhere is `img-src`), and its one worker, the atlas GIF encoder, is a built file. A
// script that did get into the page could still read the library, but it could
// not post it anywhere with fetch, a beacon, a socket or a worker of its own.
// Measured before they were promoted: every visual kind, the atlas, the home
// feed and Settings walked in Edge, light and dark, reported nothing for either.
//
// `script-src 'self'` is the one that matters most: script that got into the
// page as markup (a lesson, an imported course, a model's answer) does not run,
// and neither does a string turned into code. Nothing in the page needs either:
// index.html has no inline script; formulas, chart expressions and chart data
// are read by interpreters, never compiled (math-codegen is aliased to
// src/components/visuals/mathCodegen.cjs, renderVega.ts `ast` and vegaDsv.ts);
// a sketch's syntax is checked inside its frame. The frames themselves run
// inline script, under a policy of their own: they load /sandbox.html, which is
// served with it (server/sandboxFrame.js), instead of being srcdoc documents,
// which would inherit this one. Measured before it was promoted: every visual
// kind, the atlas, the home feed and Settings walked in Edge, Firefox and
// WebKit, light and dark, reported nothing (tools/script-src-gates.mjs pins
// the parts).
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
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', CSP_ENFORCED);
    res.setHeader('Content-Security-Policy-Report-Only', CSP_REPORT_ONLY);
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
// Cross-origin access is refused rather than granted by default: both supported
// deployments (Vite's /api proxy in dev, the single-origin standalone build) are
// same-origin, and a browser never consults CORS headers on a same-origin
// response — so reflection here serves ONLY the explicit embedders listed in
// ALLOWED_ORIGINS. Everything else was refused outright by originGuard above.
app.use(cors({
    origin: (origin, cb) => cb(null, isAllowedOrigin(origin)),
    credentials: true,
}));
// The JSON body parser is mounted in createApp, in two parts, so that a body is
// parsed only once the request has got past the password check: parsing 15 MB
// takes about 250 ms of the event loop, and a caller with no credentials could
// spend that on every request before being refused.
//
// The routes that answer before the gate (sign-in, setup, pairing, the
// desktop heartbeat) take a password, a code or a client id, so they read a
// small body.
const publicJson = express.json({ limit: '64kb' });
const PUBLIC_JSON_PATHS = ['/api/auth', '/api/desktop/ping', '/api/desktop/open-file', '/api/boot-report'];
// Everything else, after the gate. 25 MB of JSON is a full curriculum with
// materials several times over (a large project is well under 10 MB of text);
// a higher limit would let a request park that much in parsed objects in RAM
// for no payload anyone has.
const fullJson = express.json({ limit: '25mb' });
// Express 5 leaves `req.body` undefined when a request carries no JSON body;
// the routes destructure it, so an empty POST would be a TypeError and a 500
// instead of the route's own 400.
app.use((req, res, next) => {
    if (req.body === undefined) req.body = {};
    next();
});
// Gzip the large answers (the atlas and the project list run to hundreds of KB of JSON).
// Mounted here so it wraps `res.json` for every route mounted after it, including the ones
// that answer before the auth gate. See server/httpCompression.js.
app.use(compressJson());

const headMiddleware = app.takeRoutes();

// Production standalone mode: once `npm run build` has produced ./dist, serve the
// built SPA from this same Express origin. That turns the project into a real
// single-origin installable app (no Vite dev server, no two-port mixed-content
// dance) — the difference between a genuine standalone app and a shortcut that
// just reopens the dev server in a window. Stays API-only (dev) when dist is absent,
// and always under `--api-only`, which `npm run server` (and so `npm run dev`)
// passes: there Vite serves the page and proxies /api over plain http, so a dist
// left by an earlier build must not switch this to the standalone app (and to
// https, see server/index.js).
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '..', 'dist');
const servingSPA = !process.argv.includes('--api-only') && fs.existsSync(path.join(distDir, 'index.html'));

// Which build is on disk. The page polls this and reloads itself when the answer
// stops matching what it started with — see `src/utils/freshness.ts` and the note
// in server/buildId.js. Deliberately the cheapest endpoint in the app (a stat,
// then a cached string) because it is asked on every focus.
//
// `null` in a dev checkout: there is no dist, Vite's HMR is the freshness story
// there, and the client does nothing with a null.
app.get('/api/build', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ buildId: servingSPA ? buildId(path.join(distDir, 'index.html')) : null });
});

if (servingSPA) {
    // Serve the build's own `.br`/`.gz` twin when the caller takes one. Written
    // by `tools/precompress.mjs` at build time, so this costs a stat, not a
    // compression — and falls through untouched when the files aren't there.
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
    // SPA history fallback: any non-API GET returns index.html so deep links and
    // client-side routing work; a hashed file of another build is a 404
    // (server/shellFallback.js). Registered before the error handler below.
    app.use(createShellFallback(distDir));
}

app.use((err, req, res, next) => {
    // If headers haven't been sent yet, send a proper error response. A client
    // error the middleware already classified (the body parser's 400 for bad
    // JSON, 413 for too large) keeps its status: it is not the server's fault.
    //
    // A 500 says one fixed sentence with a reference, and the whole error goes
    // to the log under that reference (server/clientError.js). It used to add
    // the error's own text as `detail` unless NODE_ENV was `production` — which
    // the desktop app never set, so a file path or a SQL error reached anything
    // that could call the API.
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
    // If headers were already sent (e.g. SSE stream), just end the response
    else {
        console.error('[Express Error Handler]', err?.message || err);
        try { res.end(); } catch (_) { /* connection already closed */ }
    }
});

const tailMiddleware = app.takeRoutes();

/**
 * Build the Express app: the recorded route blocks mounted in registration
 * order, with the desktop routers, the icon router
 * and the auth gate between them. Opens no socket and starts no job.
 *
 * `port` answers the port the server actually bound and `onShutdown` stops the
 * process; both are used only by the desktop lifecycle (server/desktop.js), which
 * exists only when the desktop launcher started this process.
 *
 * Every call mounts the same handler functions and the same middleware
 * instances, which is what a second app in a test wants.
 */
export function createApp({ port = () => Number(process.env.PORT) || 3001, onShutdown = () => {} } = {}) {
    // Here, not at import: a process that only imports this module (a link
    // test, a tool) must not mark another process's running tasks as stopped.
    // After the observer (set at import): the tasks the last process left are
    // logged once, as `task.interrupted`, by the start that finds them
    // (server/taskStore.js). A second app in one process lists nothing twice.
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

    // --- The app's icon (server/appIcon.js) ---------------------------------------
    // The manifest and the icon PNGs, rendered from the three settings rows that say
    // which cut of the mark, what colour its tile is and how round it is.
    //
    // PUBLIC, and above the auth gate on purpose: a locked app still has a tab and
    // still has to be installable, and the one thing these endpoints disclose is a
    // logo. The pictures live under `/api` because the service worker leaves
    // `/api` alone: every other same-origin file it keeps a copy of, and an
    // icon served from that copy (offline, or a hashed name read cache-first)
    // would follow the build rather than the setting.
    app.use(createAppIconRouter({ readIcon: currentAppIcon, readColors: currentManifestColors }));

    // --- A page that never came up (server/bootReport.js) -------------------------
    // PUBLIC: its boot guard (public/boot-guard.js) runs before the app, so it
    // holds no session. It can write one capped, sanitised log line.
    app.use(createBootReportRouter());

    // Everything below this line requires a valid session/bearer when a password is set.
    app.use('/api', requireAuth);
    // A body the public parser above already read is not read again.
    app.use(fullJson);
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
    app.use('/api/desktop', onTheComputer);
    // …and the course file the launcher was asked to open is read off the
    // computer's own disk, so not even reading it is a device's to do.
    app.use('/api/desktop/opened-file', (req, res, next) =>
        (ownerPresent(req) ? next() : res.status(403).json(keyed('Only on the computer itself, or with the password'))));
    app.use('/api/updates', (req, res, next) => {
        if (req.method === 'GET' || mayPressUpdates(req)) return next();
        res.status(403).json(keyed('Only on the computer itself, or with the password'));
    });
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
    if (desktop) app.use(desktop.protectedRouter);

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
    mount(importExportApi.routes);
    mount(authoringApi.routes);
    mount(mediaApi.routes);
    mount(photosApi.routes);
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
    mount(feedApi.feedRoutes);
    mount(paperApi.routes);
    mount(mockExamsApi.routes);
    mount(shortCoursesApi.routes);
    mount(feedApi.feedItemRoutes);
    mount(flashcardsApi.dueRoutes);
    mount(agentApi.routes);
    mount(tailMiddleware);
    assertEveryBlockMounted(mounted);
    return app;
}

export { distDir, servingSPA };
