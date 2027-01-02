// The server's entry point: builds the app (server/app.js), listens, and starts
// the background work a running server owns. Importing this file opens the port;
// importing server/app.js does not.
// First, before the library is opened: everything this process creates is for
// its owner only (server/ownerOnlyUmask.js says why it is a module of its own).
import './ownerOnlyUmask.js';
import db, { closeDatabase, DB_PATH } from './database.js';
import { stopWithin } from './shutdown.js';
import { endLiveSession } from './routes/live.js';
import { endTalk } from './routes/talk.js';
import { announceSetupCode, isAuthEnabled } from './auth.js';
import { extension, loadExtension } from './extension.js';
import { syncBuiltinProviders } from './searchProviders.js';
import * as feedGen from './feedGen.js';
import { logActivity } from './activityLog.js';
import { scheduleNodeSync } from './nodeEmbeddings.js';
import { scheduleSearchWords } from './searchWords.js';
import { scheduleTransferSweep } from './masteryTransfer.js';
import { sweepOrphanMedia } from './ankiImport.js';
import { importsInTurn } from './storageRoom.js';
import { buildAtlas } from './atlas.js';
import { backfillNodeRoles } from './nodeRole.js';
import { syncAllPhotoCards } from './photoCards.js';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { lookThroughLibrary } from './scannedPages.js';
import { resumePendingRecovery } from './pdfRecovery.js';
import { scheduleWordListResume } from './wordListDeck.js';
import { resumeOwedPhotos, settleStalePhotos } from './topicPhotos.js';
import { dropRemovedPhotos } from './photoRemoval.js';
import { sweepChatPhotos } from './chatPhotos.js';
import { startEventLoopMonitor } from './slowLog.js';
import { isDesktop } from './desktop.js';
import { loadInstanceKey } from './instanceKey.js';
import { dataPaths } from './paths.js';
import { refreshDesktopIcon } from './desktopIcon.js';
import { createApp, distDir, servingSPA } from './app.js';
import { getGateConfig, getSetting } from './settingsStore.js';
import { appVersion, updateChannel } from './version.js';
import { bootMark, bootLine } from './bootTimes.js';
import { currentAppIcon } from './appIconSettings.js';
import { startUpdatePoll } from './updatePoll.js';
import { expireResult } from './appUpdate.js';
import { sweepStaged } from './stagedDocuments.js';
import { startSync, stopSync } from './routes/sync.js';
// For the desktop launcher, the one caller that can start the updater.
export { setUpdateInstaller } from './appUpdate.js';
export { ownWindowSeen } from './desktop.js';

bootMark('modules run');

// Process-level error handlers.
// Unhandled rejections are logged, not fatal: they come from async route
// handlers (SSE streams, AI calls) that Express cannot catch, and exiting
// mid-request cascades into errors during shutdown.

process.on('unhandledRejection', (err) => {
    console.error('[ERROR] Unhandled Rejection (non-fatal):', err);
});

process.on('uncaughtException', (err) => {
    console.error('[FATAL] Uncaught Exception:', err);
    console.error('[FATAL] This is likely caused by a bug in Express or a native module.');
    console.error('[FATAL] Try: rm -rf node_modules && npm install');
    process.exit(1);
});

// A deployment's own server hooks (server/extension.js), loaded before the app
// is built: one that cannot be loaded stops the start here, before any port.
try {
    await loadExtension();
} catch (e) {
    console.error(`[server] Refusing to start: ${e.message}`);
    process.exit(1);
}
const hooks = extension();

// The port this process actually bound (it can move under PORT_FALLBACK); the
// desktop lifecycle inside the app asks for it.
let boundPort = Number(process.env.PORT) || 3001;
const app = createApp({ port: () => boundPort, onShutdown: shutdownProcess });

const PORT = Number(process.env.PORT) || 3001;

// Serve over HTTPS when mkcert certs exist in ./.certs: a secure context is required
// for the PWA to install from a LAN phone. Only when serving the SPA: in dev Express
// stays plain http for Vite's proxy.
const certDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.certs');
const keyPath = path.join(certDir, 'key.pem');
const certPath = path.join(certDir, 'cert.pem');
// An extension's socket (server/extension.js `listenPath`) is plain HTTP, and
// so is the port a socket replaces.
const LISTEN_PATH = String(hooks.listenPath || '');
const httpsOpts = servingSPA && !LISTEN_PATH && fs.existsSync(keyPath) && fs.existsSync(certPath)
    ? { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }
    : null;

// Bind to loopback by default so the server is not reachable from the LAN; remote
// access goes through an authenticated tunnel (e.g. `tailscale serve`).
// HOST=0.0.0.0 exposes every interface, and then a password is strongly
// recommended.
const HOST = process.env.HOST || '127.0.0.1';

// An extension's own reason not to start (server/extension.js), asked before
// anything listens, so a refused server was never reachable.
{
    let problem = null;
    // A hook that throws refuses the start, whatever it threw.
    try { problem = hooks.startProblem?.() || null; } catch (e) { problem = String(e?.message || e || '') || 'the startProblem hook failed'; }
    if (problem) {
        console.error(`[server] Refusing to start: ${problem}`);
        process.exit(1);
    }
}

// The library's key, made here when the desktop launcher has not: the MCP server
// asks what answers at the app's address for it before it sends the API key
// (mcp/owner.js). A socket has no such address.
if (!isDesktop() && !LISTEN_PATH) loadInstanceKey(dataPaths().dataDir);

// Refresh the shipped add-on manifests before serving. The user's
// enabled/disabled choices survive.
try { syncBuiltinProviders(); } catch (e) { console.warn('[SearchProviders] Built-in sync failed:', e.message); }

const server = httpsOpts ? https.createServer(httpsOpts, app) : http.createServer(app);
// Socket timeouts. Nothing here may bound a RESPONSE: SSE streams stay open as
// long as they need, and startSseResponse and startAiStream re-zero their own
// socket timeouts and send keepalives. The defaults below restore the REQUEST
// half: headers and body must arrive in bounded time, or a slow-drip socket
// parks a connection (and its memoryStorage upload). requestTimeout is above
// Node's 5-minute default because a large deck on a slow link is a real upload.
server.timeout = 0;               // Node default — no socket-inactivity kill (SSE)
server.headersTimeout = 60_000;   // Node default — the slowloris bound
server.keepAliveTimeout = 5_000;  // Node default — idle keep-alive sockets close
server.requestTimeout = 900_000;  // 15 min to RECEIVE a request; Node default is 5 min

/**
 * Listen, and when the port is taken try the next ones, only when asked
 * (PORT_FALLBACK=1, set by the desktop launcher). A developer who starts a
 * second server by mistake wants EADDRINUSE: moving silently leaves the Vite
 * proxy on the old process and its database. The launcher learns the real port
 * from the promise below.
 */
const PORT_ATTEMPTS = process.env.PORT_FALLBACK === '1' ? 10 : 1;

function listenWithFallback(port, attemptsLeft) {
    return new Promise((resolve, reject) => {
        const onError = (err) => {
            server.off('listening', onListening);
            if (err.code === 'EADDRINUSE' && attemptsLeft > 1) {
                console.warn(`[server] Port ${port} is in use — trying ${port + 1}`);
                resolve(listenWithFallback(port + 1, attemptsLeft - 1));
            } else {
                reject(err);
            }
        };
        const onListening = () => {
            server.off('error', onError);
            resolve(port);
        };
        server.once('error', onError);
        server.once('listening', onListening);
        if (LISTEN_PATH) {
            // A socket file left by a server that was killed would refuse the
            // bind. Only a socket is removed: anything else at the path is an error.
            if (process.platform !== 'win32') {
                try { if (fs.lstatSync(LISTEN_PATH).isSocket()) fs.unlinkSync(LISTEN_PATH); } catch { /* none there */ }
            }
            server.listen(LISTEN_PATH);
        } else {
            server.listen(port, HOST);
        }
    });
}

/**
 * Resolves with `{port, host, proto, url}` once the server is accepting
 * connections; rejects when it never will. The desktop launcher awaits this to
 * learn where to point the window. In every other deployment nothing reads it.
 */
export const serverReady = listenWithFallback(PORT, PORT_ATTEMPTS).then((port) => {
    boundPort = port;
    const proto = httpsOpts ? 'https' : 'http';
    if (LISTEN_PATH) console.log('Server listening on its socket');
    else console.log(`Server running at ${proto}://localhost:${port} (bound to ${HOST})`);
    if (!LISTEN_PATH && HOST !== '127.0.0.1' && HOST !== 'localhost') {
        console.log(`[security] Listening on ${HOST} — reachable beyond this machine. Set a password in Settings → Devices & security.`);
        // Printed up front here, where a remote first visit is the likely one
        // (a container is always this case): the operator reading the start-up
        // log already has what the other device will ask for.
        // A credentials file that cannot be read is an error at every request
        // (the gate fails closed); here it must not stop the server starting.
        let locked = true;
        try { locked = isAuthEnabled(); } catch (e) { console.error(`[security] Could not read whether a password is set: ${e.message}`); }
        if (!locked && process.env.AUTH_ALLOW_OPEN_REMOTE !== '1') announceSetupCode();
    }
    if (servingSPA) {
        console.log(`Serving standalone app from ${distDir}`);
    } else {
        console.log('API-only (dev mode) — run `npm run build` to serve the installable standalone app from here.');
    }
    console.log(`Data: ${DB_PATH}`);
    bootMark('listen');
    console.log(bootLine());
    // A restart is the boundary between two runs. No path here: `DB_PATH` is a
    // place on someone's disk, which the export must not carry. The version,
    // install kind, channel and commit say which code wrote the lines after it.
    const me = appVersion();
    logActivity({
        area: 'server',
        event: 'server.started',
        detail: `version ${me.version} · ${me.deployment} · channel ${updateChannel(getSetting('update_channel', 'stable'))}`
            + (me.commitShort ? ` · commit ${me.commitShort}` : '')
            + ` · ${servingSPA ? 'standalone' : 'api-only'} · node ${process.versions.node} · ${process.platform}`,
    });
    // Catch the shell up on a boot, not only on a change: an install that was
    // packaged before this existed still has the built-in mark on disk, and a
    // setting written by a copy that has since exited left the file behind. Off
    // the desktop this is one environment-variable read and a return.
    void refreshDesktopIcon(currentAppIcon());
    // The news file of a master, and a desktop's sync rounds (server/routes/sync.js).
    try { startSync({ port: LISTEN_PATH ? null : port, proto }); } catch (e) { console.error('[sync] could not start:', e.message); }
    return { port, host: HOST, proto, url: `${proto}://127.0.0.1:${port}` };
});
serverReady.catch((err) => {
    console.error(`[FATAL] Could not listen on ${HOST}:${PORT}: ${err.message}`);
    process.exit(1);
});

/**
 * Stop cleanly: no new connections, the WAL folded into the database file, the
 * process gone. Used by the desktop lifecycle and by SIGINT/SIGTERM under the
 * launcher. A hard deadline covers a connection that never closes
 * (`server.close` waits for SSE streams forever).
 *
 * EXPORTED for the desktop launcher, which under a Windows tray icon is asked to
 * stop by closing its standard input: Windows has no SIGTERM for a child, and
 * the HTTP quit endpoint is behind the password gate, which must have no
 * exception.
 */
export function shutdownProcess(reason = 'signal') {
    console.log(`[server] Shutting down (${reason})`);
    endLiveSession('shutdown');
    endTalk('shutdown');
    void stopSync();
    stopWithin(server, { closeDatabase });
}
if (isDesktop() || hooks.stopOnSignals === true) {
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => shutdownProcess(sig));
}

// An extension may start the server quietly (server/extension.js `quietStart`):
// the start-up work that asks a model (filling the feed, embeddings, head
// starts, search words, PDF recovery) and the update poll are then left out.
// The feed still fills when the learner opens it.
const startsModelWork = hooks.quietStart !== true;
if (!startsModelWork) console.log('[server] Quiet start: start-up model work is not started');

// Warm the learning feed's teaching buffer once the server has settled.
if (startsModelWork) feedGen.startupKick();

// Nodes written before `nodes.role` existed: demote the stages the Anki importer
// cut out of card order. One shot (it records a flag), synchronous because it is
// a single indexed UPDATE over one transaction, and here rather than in
// database.js because the rule for what a stage IS lives with the rest of the
// role logic and database.js is what nodeRole.js imports.
try {
    const { updated, skipped } = backfillNodeRoles();
    if (!skipped && updated) console.log(`[Migration] marked ${updated} imported stage node(s) as pagination`);
} catch (e) {
    console.error('[Migration] node role backfill failed (non-fatal):', e.message);
}

// A card for each topic photo that has none (server/photoCards.js): a library
// from before photo cards, or a run that stopped before it made them. Indexed
// SQL only, and a no-op when every photo has its card.
try {
    const { added } = syncAllPhotoCards();
    if (added) console.log(`[Photos] made ${added} photo card(s)`);
} catch (e) {
    console.error('[Photos] photo cards could not be made (non-fatal):', e.message);
}

// The opt-in update poll. A no-op unless the learner turned it on, which is what
// keeps SECURITY.md's idle-and-capture procedure true on a default install.
if (startsModelWork) startUpdatePoll();

// "Updated" is shown for the run the update started: a success written before
// this process began is from an earlier run (server/appUpdate.js).
try { expireResult(); } catch (e) { console.error('[Update] could not clear the last result (non-fatal):', e.message); }

// Reconcile the topic space: nodes can change while the server is down (a
// restored backup, a hand-edited DB), and the sweep is a no-op when nothing
// drifted. Deferred well past boot: it wants the model, and the feed buffer
// asked first.
if (startsModelWork) scheduleNodeSync({ delay: 20000 });

// ...and the head starts that ride on it. Behind the embedding sweep, because a
// topic with no vector yet has no twins to find.
if (startsModelWork) scheduleTransferSweep({ delay: 45000, ...getGateConfig() });

// Resume any PDF math recovery interrupted by a restart (its in-memory queue was
// lost but the DB still shows it running/pending). Deferred so it doesn't compete
// with startup; runs on its own serial chain and yields to interactive work.
if (startsModelWork) setTimeout(() => { try { resumePendingRecovery(); } catch { /* never fatal */ } }, 8000);

// Which stored PDFs have scanned pages nobody read (server/scannedPages.js). It
// asks no model; only a PDF with a near-empty page is opened, and once.
if (startsModelWork) setTimeout(() => { void lookThroughLibrary().catch(() => { /* never fatal */ }); }, 12000);

// A word list's translations and example sentences a restart interrupted: the
// words still waiting are kept per deck (server/wordListDeck.js).
if (startsModelWork) scheduleWordListResume({ delay: 9000 });

// Topic photos a stopped process left waiting: no run survives a restart
// (server/topicPhotos.js), so they read as none and offer Look again.
try { settleStalePhotos(); } catch { /* never fatal */ }
// Photos a busy archive gave no answer for are looked for again when they are due.
if (startsModelWork) { try { resumeOwedPhotos(); } catch { /* never fatal */ } }
// Photos taken out on request (server/photoRemoval.js): now, and within the hour of a new one.
const dropRemoved = () => { try { dropRemovedPhotos(); } catch (e) { console.error('[Photos] removing failed (non-fatal):', e.message); } };
setTimeout(dropRemoved, 9000);
setInterval(dropRemoved, 60 * 60 * 1000).unref();
// Photos of answers whose message is gone (a topic's chat removed with it).
try { sweepChatPhotos(); } catch { /* never fatal */ }

// Card media the database no longer points at: a crash or restart between
// inspect and commit of a staged import strands them. Deferred past boot because
// it walks the media directory, and in turn: an import under way has written
// pictures no row names yet.
setTimeout(() => void importsInTurn(async () => {
    const { removed, bytes } = sweepOrphanMedia();
    if (removed) console.log(`[Media] swept ${removed} unreferenced file(s), ${(bytes / 1048576).toFixed(1)} MB`);
}), 12000);
// Staged sources past their day. A read cancelled before its id came back
// cannot be discarded by the page, so the sweep also runs at startup and
// hourly.
const sweepStagedQuietly = () => { try { sweepStaged(); } catch (e) { console.error('[Staged] sweep failed (non-fatal):', e.message); } };
setTimeout(sweepStagedQuietly, 14000);
setInterval(sweepStagedQuietly, 60 * 60 * 1000).unref();
// Draw the atlas before anyone asks: a cold build takes seconds on a large
// library, so otherwise whoever opens the map first after a restart waits. The
// map itself comes from vectors already on disk; regions that have no name yet
// are then named in the background by the chosen model (regionNaming.js); after
// a quiet start they wait until someone opens the map. A library with no
// embeddings resolves with `available:false`. Behind the embedding sweep, which
// may change the answer.
setTimeout(() => {
    buildAtlas({ names: startsModelWork }).catch(() => { /* nothing has asked yet: a failure is not news */ });
}, 25000);

// Search words for every course that has none yet (server/searchWords.js):
// courses made before them, and any whose last try was interrupted. One model
// call per course, once; behind the embedding sweep on the shared chain.
if (startsModelWork) scheduleSearchWords({ delay: 35000 });

// Started last, so the sweeps this file schedules are not reported as stalls.
// Silent until the thread stops answering (server/slowLog.js).
startEventLoopMonitor();
