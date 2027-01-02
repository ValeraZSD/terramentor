// Sync over HTTP, both ends (docs: the plan's section 16).
//
// The master end, /api/sync/*: any copy of this app can be the library other
// computers sync with (a self-hosted server, or the site's library process
// behind its front desk). These routes sit before the password check and let
// in, each for itself:
//   - a connected computer, by the key it got when it connected (devices.js
//     `computerForKey`), for its own device id only;
//   - the app's own API key, or a request the deployment's `authenticate`
//     hook signs in (the site's front desk checks the computer's key itself
//     and forwards the request signed);
// and refuse everything else with 401 `not_connected`. A phone that is
// connected to this app is not a computer: it reads the app, it does not
// replace the library.
//
// Connecting a computer (RFC 8252 with PKCE): the computer opens this app's
// /connect page in the person's browser; signed in there, the person presses
// Connect, and the page (POST /api/sync/connect/offer, behind the password)
// sends the browser back to the computer's own return address with a
// one-time code. The computer claims the code with its verifier
// (POST /api/sync/connect/claim) and gets its key.
//
// The desktop end, /api/sync-client/*: the Sync screen's routes, behind the
// password; pressing one acts on the computer (app.js `onTheComputer`). The
// browser's return (GET /api/sync-client/return) comes before the password:
// it holds no session, and it only finishes a hand-over this app started
// (its state must match).

import { spawn } from 'node:child_process';
import { hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import express from 'express';
import { routeTable } from './routeTable.js';
import { wrap } from './request.js';
import db, { DB_PATH } from '../database.js';
import vaultStorage, { mediaStorage } from '../vaultStorage.js';
import { getSecret, setSecrets } from '../secrets.js';
import { extension } from '../extension.js';
import { getSetting } from '../settingsStore.js';
import { baseLanguage, inLanguage, k } from '../clientError.js';
import { extensionAuth, fromThisComputer, hasPasswordCredential, isAuthEnabled, isLocalRequest, ownerPresent, passingStranger } from '../auth.js';
import { isDesktop } from '../desktop.js';
import { sameAccount } from '../callerAccount.js';
import { addComputer, computerForKey, listComputers, removeDevice } from '../devices.js';
import { deviceId, syncIsOn } from '../syncChanges.js';
import { localEndpointFetch } from '../netSafety.js';
import { checkTrade, enableMaster, isMaster, masterHello, masterPull, masterPush, numberPending, restartMaster } from '../syncMaster.js';
import { masterFileGet, masterFilePut, masterFiles } from '../syncFiles.js';
import { freeUnnamed, unnamedFiles } from '../syncFreed.js';
import { NEWS_FILE_NAME, markFor, newsOf, writeNews } from '../syncNews.js';
import { backupName, emptyLibrary, libraryBytes, librarySummary, savedLibraryReader, takeBackup } from '../syncLibrary.js';
import { cleanName, createOffers, returnAddressOk } from '../syncConnect.js';
import { CONNECTION_SECRET, createSyncDriver } from '../syncDriver.js';
import { restoreHooks } from '../restoreHooks.js';
import { settleCoverSets } from '../coverSets.js';
import { rejoinCoverSet } from '../coverCards.js';
import { isUuid } from '../syncWire.js';

const app = routeTable('sync');

const stores = { vault: vaultStorage, media: mediaStorage };
const offers = createOffers();
const NEWS_FILE = join(dirname(DB_PATH), NEWS_FILE_NAME);
const NEWS_EVERY_MS = 30_000;
/** Files a push left with no name that something still needed: looked at again this often. */
const FREE_EVERY_MS = 10 * 60_000;
/** A library past this size takes no more rows or files from computers (507). */
const MAX_LIBRARY_BYTES = (Number(process.env.TERRAMENTOR_SYNC_MAX_LIBRARY_MB) || 1024) * 1_048_576;

// ---- who may use the master routes ---------------------------------------------------

const bearerOf = (req) => {
    const a = req.headers.authorization || '';
    return a.startsWith('Bearer ') ? a.slice(7).trim() : null;
};

/** Is this library itself connected to a master as a computer? Then it is no master. */
function connectedAsComputer() {
    try { return !!getSecret(CONNECTION_SECRET) || (syncIsOn(db) && !isMaster(db)); } catch { return true; }
}

function syncAccess(req, res, next) {
    const bearer = bearerOf(req);
    if (bearer) {
        const computer = computerForKey(bearer);
        if (computer) {
            // A deployment's refusal is final, for a connected computer too
            // (extension.js `authenticate`); a hook that leaves the request
            // undecided leaves the key to speak.
            if (extensionAuth(req)?.signedIn === false) return res.status(401).json({ refused: 'not_connected' });
            req.syncComputer = computer;
            return next();
        }
        // The app's API key (a script of the owner's) is a bearer too.
        if (isAuthEnabled() && hasPasswordCredential(req)) return next();
        return res.status(401).json({ refused: 'not_connected' });
    }
    // The site's front desk forwards a computer's request signed, with no key.
    if (extensionAuth(req)?.signedIn) return next();
    if (isAuthEnabled() && hasPasswordCredential(req)) return next();
    return res.status(401).json({ refused: 'not_connected' });
}

/** A computer's key speaks for its own device id only. */
function sameDevice(req, res, device) {
    if (req.syncComputer && device !== req.syncComputer.device) {
        res.status(403).json({ refused: 'wrong_device' });
        return false;
    }
    return true;
}

/**
 * This library as a master. A library a site signs requests into becomes one
 * the first time a computer reaches it; a self-hosted one when a computer
 * claims its first key. A library that is itself connected as a computer
 * never does.
 */
function asMaster(res) {
    if (isMaster(db)) return true;
    if (connectedAsComputer()) {
        res.status(409).json({ refused: 'is_desktop' });
        return false;
    }
    enableMaster(db);
    newsSoon();
    return true;
}

// By what the rows take, not the file: it does not shrink when a library is
// emptied, and the one sent up to take its place would be refused for it.
const libraryFull = () => libraryBytes(db) > MAX_LIBRARY_BYTES;

/** The site's own count of room for a file (extension.js `syncFileRoom`), else room. */
const roomFor = (req) => (file) => {
    if (libraryFull()) return 'library_full';
    const ask = extension().syncFileRoom;
    if (typeof ask !== 'function') return null;
    const answer = ask(file, req);
    if (answer == null) return null;
    // Only null takes the file: an answer nobody knows (a promise, a misspelt
    // word) holds it on the computer, where nothing is lost.
    return answer === 'library_full' ? answer : 'over_plan';
};

const json = express.json({ limit: '3mb' });
// The one route that takes a body from a caller with no key yet.
const claimJson = express.json({ limit: '16kb' });
// One line larger than a push may be (a long text): the front desk lets it
// through alone at a larger size.
const aloneJson = express.json({ limit: '16mb' });
const rawPart = express.raw({ type: 'application/octet-stream', limit: '3mb' });

const answer = (res, out) => res.json(out ?? { refused: 'no answer' });

// ---- the news file: "anything new?" without waking the library ----------------------

let newsText = null;
let newsTimer = null;
let newsPending = null;
function writeNewsNow() {
    try {
        if (!isMaster(db)) return;
        numberPending(db);
        newsText = writeNews(db, NEWS_FILE, newsText);
    } catch (e) {
        console.error('[sync] news file:', e.message);
    }
}
function newsSoon() {
    if (newsPending) return;
    newsPending = setTimeout(() => { newsPending = null; writeNewsNow(); }, 500);
    newsPending.unref?.();
}

// ---- the files of rows a computer removed ----------------------------------------------

let freeTimer = null;
let freeRest = null;
const savedNames = savedLibraryReader(dirname(DB_PATH));
/** Delete those nothing needs any more (syncFreed.js). Never what fails a push: they stay written down. */
function freeFiles(files = null) {
    clearTimeout(freeRest);
    try {
        if (!isMaster(db)) return; // a desktop's go at the end of its own round
        const freed = freeUnnamed(db, stores, { saved: savedNames, rounds: false, files });
        if (freed.left.length) { freeRest = setTimeout(() => freeFiles(freed.left), 20); freeRest.unref?.(); }
        if (freed.files) console.log(`[sync] freed ${freed.files} file(s) no row names any more, ${(freed.bytes / 1_048_576).toFixed(1)} MB`);
    } catch (e) {
        console.error('[sync] freeing files:', e.message);
    }
}

// ---- master routes (before the password check) ----------------------------------------

app.post('/api/sync/hello', syncAccess, json, (req, res) => {
    if (!sameDevice(req, res, req.body?.device) || !asMaster(res)) return;
    answer(res, masterHello(db, req.body));
});

app.post('/api/sync/push', syncAccess, (req, res, next) => (req.query.alone === '1' ? aloneJson : json)(req, res, next), (req, res) => {
    if (!sameDevice(req, res, req.body?.device) || !asMaster(res)) return;
    if (req.query.alone === '1' && (!Array.isArray(req.body?.lines) || req.body.lines.length !== 1)) {
        return res.status(400).json({ refused: 'bad_value', detail: 'a push sent alone holds exactly one line' });
    }
    if (libraryFull()) return res.status(507).json({ refused: 'library_full' });
    const waited = unnamedFiles(db).length;
    const out = masterPush(db, req.body);
    newsSoon();
    // Before the answer: the computer asks for the storage number after it.
    if (unnamedFiles(db).length !== waited) freeFiles();
    answer(res, out);
});

app.post('/api/sync/pull', syncAccess, json, (req, res) => {
    if (!sameDevice(req, res, req.body?.device) || !asMaster(res)) return;
    answer(res, masterPull(db, req.body));
});

app.post('/api/sync/files', syncAccess, json, wrap(async (req, res) => {
    if (!sameDevice(req, res, req.body?.device) || !asMaster(res)) return;
    answer(res, await masterFiles(db, stores, req.body, { allow: roomFor(req) }));
}));

const num = (v) => (v === undefined || v === '' ? undefined : Number(v));
const fileAsk = (q) => ({
    protocol: num(q.protocol), device: q.device, store: q.store, hash: q.hash, size: num(q.size), offset: num(q.offset),
});

app.put('/api/sync/file', syncAccess, rawPart, (req, res) => {
    const ask = fileAsk(req.query);
    if (!sameDevice(req, res, ask.device) || !asMaster(res)) return;
    if (!Buffer.isBuffer(req.body)) return res.status(400).json({ refused: 'bad_value', detail: 'a part is sent as application/octet-stream' });
    if (libraryFull()) return res.status(507).json({ refused: 'library_full' });
    answer(res, masterFilePut(db, stores, ask, req.body, { allow: roomFor(req) }));
});

app.get('/api/sync/file', syncAccess, (req, res) => {
    const ask = fileAsk(req.query);
    if (!sameDevice(req, res, ask.device) || !asMaster(res)) return;
    const out = masterFileGet(db, stores, ask);
    if (out && Buffer.isBuffer(out.data)) {
        res.set({ 'content-type': 'application/octet-stream', 'x-sync-size': String(out.size), 'cache-control': 'no-store' });
        return res.end(out.data);
    }
    answer(res, out);
});

// `master`: the master's id, which a replace names back, so a choice made over
// these counts never empties a library another computer put here since.
app.get('/api/sync/summary', syncAccess, (req, res) => {
    if (!asMaster(res)) return;
    res.json({ ...librarySummary(db), master: deviceId(db) });
});

// The person chose this computer's library over the account's: the account's
// is saved whole beside the library (the newest three such copies are kept), then
// emptied, and the master starts again under a new id, so every other computer
// connected to it asks its person again before it sends anything. A replace
// that names another master (the library was replaced from elsewhere since
// the person saw its counts) changes nothing: the computer asks again.
// Emptying and the new id are one transaction: a library emptied under its
// old id would let other computers go on trading with it unasked.
app.post('/api/sync/replace', syncAccess, json, (req, res) => {
    if (!sameDevice(req, res, req.body?.device) || !asMaster(res)) return;
    // The library the person chose to replace, by its id from the summary
    // they saw: another one there now, or none named, replaces nothing.
    const expect = req.body?.master;
    if (typeof expect !== 'string' || expect !== deviceId(db)) return res.status(409).json({ refused: 'master_changed' });
    // A build this library cannot trade with replaces nothing: its own
    // library could not go up into the emptied one.
    const bad = checkTrade(db, req.body);
    if (bad) return res.json(bad);
    const backup = takeBackup(db, join(dirname(DB_PATH), backupName()));
    try {
        db.transaction(() => {
            emptyLibrary(db);
            restartMaster(db);
        })();
    } catch (err) {
        backup.drop();
        throw err;
    }
    backup.keep();
    newsText = null;
    writeNewsNow();
    // The id it goes on under: the computer's first round finds another one there, or this.
    res.json({ backup: basename(backup.file), master: deviceId(db) });
});

app.get('/api/sync/news', syncAccess, (req, res) => {
    res.set('cache-control', 'no-store');
    res.json({ mark: markFor(newsOf(db), typeof req.query.device === 'string' ? req.query.device : null) });
});

app.get('/api/sync/account', syncAccess, (req, res) => {
    // A self-hosted master has no plan: no storage limit to show.
    res.json({ label: null, storage: null });
});

// The computers that sync with this library, for the Sync screen of one of
// them. A key reads the list and ends itself (below); it never ends another
// computer: a key taken with a stolen laptop could then cut the owner's other
// computers off. That is done in Settings here, signed in (routes/devices.js).
// `at`: this library's clock, so an age is right on a computer whose own is not.
app.get('/api/sync/computers', syncAccess, (req, res) => {
    res.set('cache-control', 'no-store');
    res.json({ at: new Date().toISOString(), computers: listComputers(req.syncComputer?.id ?? null) });
});

app.post('/api/sync/disconnect', syncAccess, (req, res) => {
    if (req.syncComputer) removeDevice(req.syncComputer.id);
    res.status(204).end();
});

app.post('/api/sync/connect/claim', claimJson, (req, res) => {
    const { code, verifier, device } = req.body ?? {};
    if (!isUuid(device)) return res.status(400).json({ refused: 'bad_value', detail: 'a device is named by a lowercase uuid' });
    const offer = offers.take({ code, verifier });
    if (!offer) return res.status(400).json({ refused: 'bad_code' });
    if (!asMaster(res)) return;
    const { key } = addComputer({ name: offer.name, device });
    newsSoon();
    res.json({ key, account: { label: null }, master: { name: cleanName(hostname()) } });
});

// The browser's way back to a computer that is connecting (desktop end). Only
// from a browser on this computer, run by the account this app runs under: it
// is the one that was opened. A phone that reads the library over the network,
// or another person signed in to this computer (callerAccount.js), could
// otherwise end a hand-over with a code from an account of its own.
app.get('/api/sync-client/return', wrap(async (req, res) => {
    const q = req.query;
    const one = (v) => (typeof v === 'string' ? v : null);
    const result = driver && fromThisComputer(req) && await sameAccount(req.socket)
        ? await driver.finishConnect({ code: one(q.code), state: one(q.state), error: one(q.error) })
        : { ok: false, reason: 'unknown' };
    res.set({
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    res.status(result.ok ? 200 : 400).send(returnPage(result, getSetting('ui_language', 'auto')));
}));

export const masterRoutes = app.takeRoutes();

// ---- behind the password ----------------------------------------------------------------

// Giving a computer a key gives it the whole library: the owner's to do.
const mayGiveKeys = (req) => ownerPresent(req) && !passingStranger(req);

// The self-hosted master's own connect page (src: ConnectPage) asks these.
// `owner`: whether this browser may press Connect (the offer below asks the same),
// so the page greys the button out before the press instead of failing at it.
app.get('/api/sync/connect/info', (req, res) => {
    res.json({ available: !connectedAsComputer(), owner: mayGiveKeys(req), name: cleanName(hostname()) });
});

app.post('/api/sync/connect/offer', (req, res) => {
    if (!mayGiveKeys(req)) return res.status(403).json({ refused: 'owner_only' });
    const { challenge, state, name } = req.body ?? {};
    const back = req.body?.return;
    if (!returnAddressOk(back)) return res.status(400).json({ refused: 'bad_return' });
    if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(state)) return res.status(400).json({ refused: 'bad_value' });
    if (connectedAsComputer()) return res.status(409).json({ refused: 'is_desktop' });
    const code = offers.make({ challenge, name });
    if (!code) return res.status(400).json({ refused: 'bad_value' });
    const to = new URL(back);
    to.searchParams.set('code', code);
    to.searchParams.set('state', state);
    res.json({ redirect: to.href });
});

// The Sync screen.
// `onComputer`: the screen is on the computer itself (only there can a browser
// open for the sign-in). `mayPress`: this session may press the rest (app.js
// `onTheComputer` and `notAStranger`); a phone without the password reads the
// state only.
const where = (req) => ({ onComputer: isLocalRequest(req), mayPress: ownerPresent(req) && !passingStranger(req) });
const noDriver = (req, res) => res.json({ available: false, ...where(req) });
const withDriver = (fn) => wrap(async (req, res) => {
    if (!driver) return noDriver(req, res);
    res.json(await fn(req));
});

// The connect page's address holds what ends the hand-over (its state and
// challenge), and only the computer's own browser can use it: no other reader
// of the state gets it.
const stateFor = (req, state) => {
    const { onComputer, mayPress } = where(req);
    const handover = state.handover && !onComputer ? { ...state.handover, page: null } : state.handover;
    return { ...state, handover, onComputer, mayPress };
};

app.get('/api/sync-client/state', withDriver((req) => stateFor(req, driver.status())));
app.post('/api/sync-client/connect', withDriver((req) => driver.beginConnect({ address: typeof req.body?.address === 'string' ? req.body.address : null })));
app.post('/api/sync-client/cancel', withDriver((req) => stateFor(req, driver.cancelConnect())));
app.post('/api/sync-client/choose', withDriver((req) => driver.choose(req.body?.keep, Number(req.body?.question))));
app.post('/api/sync-client/now', withDriver(() => driver.syncNow()));
app.post('/api/sync-client/focus', withDriver(() => { driver.focus(); return { ok: true }; }));
app.post('/api/sync-client/disconnect', withDriver(async (req) => stateFor(req, await driver.disconnect())));
app.get('/api/sync-client/computers', withDriver(() => driver.computers()));
app.get('/api/sync-client/kept', withDriver(() => ({ kept: driver.kept() })));
// An entry is named by its number and the time it was kept: a freed number is
// used again. Without the time, a Dismiss is of the number alone (an open
// page from before this version).
app.delete('/api/sync-client/kept/:id', withDriver((req) => ({ ok: driver.forgetKept(req.params.id, typeof req.query.at === 'string' ? req.query.at : null) })));
app.post('/api/sync-client/kept/:id/restore', withDriver((req) => driver.restoreKept(Number(req.params.id), req.body?.keptAt)));

export const routes = app.takeRoutes();

// ---- starting -----------------------------------------------------------------------------

let driver = null;

/** Whether this copy may connect to a master: the desktop app, never a library the site serves. */
export function syncClientAvailable() {
    if (typeof extension().authenticate === 'function') return false;
    return isDesktop() || process.env.TERRAMENTOR_SYNC_CLIENT === '1';
}

/** Open an address in the person's own browser (where they are signed in), not the app's window. */
export function openInBrowser(url) {
    if (process.env.TERRAMENTOR_SYNC_NO_BROWSER === '1') return false;
    // Not `cmd /c start`: cmd splits an address at its `&`.
    const [cmd, args] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
        : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    return new Promise((resolve) => {
        try {
            const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
            child.once('error', () => resolve(false));
            child.once('spawn', () => { child.unref(); resolve(true); });
        } catch { resolve(false); }
    });
}

/** A covered part put back also comes back on the drawing of the picture's other cards. */
export const syncRestoreHooks = {
    ...restoreHooks,
    written(edit) {
        restoreHooks.written(edit);
        if (edit.table === 'flashcards' && edit.made) rejoinCoverSet([edit.id]);
    },
};

/**
 * Once the server listens: the news file for a master, and the desktop's sync
 * for a copy that may connect. `port` is the loopback port the browser comes
 * back to; none (a socket) means no desktop end.
 */
export function startSync({ port = null, proto = 'http' } = {}) {
    if (!newsTimer) {
        writeNewsNow();
        newsTimer = setInterval(writeNewsNow, NEWS_EVERY_MS);
        newsTimer.unref?.();
        freeFiles();
        freeTimer = setInterval(() => freeFiles(), FREE_EVERY_MS);
        freeTimer.unref?.();
    }
    if (driver || !port || proto !== 'http' || !syncClientAvailable()) return driver;
    driver = createSyncDriver({
        db,
        stores,
        appBase: `http://127.0.0.1:${port}`,
        // The master is the owner's choice (a server at home is fine); a
        // cloud metadata address is never one (netSafety.js).
        fetch: localEndpointFetch(),
        readSecret: getSecret,
        writeSecret: (name, value) => setSecrets({ [name]: value || '' }),
        openBrowser: openInBrowser,
        backupDir: dirname(DB_PATH),
        computerName: hostname(),
        log: (line) => console.log(line),
        restoreHooks: syncRestoreHooks,
        afterRows: () => settleCoverSets(),
    });
    driver.start();
    return driver;
}

/** Stop the rounds before the database closes. */
export async function stopSync() {
    if (newsTimer) clearInterval(newsTimer);
    newsTimer = null;
    if (freeTimer) clearInterval(freeTimer);
    freeTimer = null;
    clearTimeout(freeRest);
    const d = driver;
    driver = null;
    await d?.stop();
}

// ---- the return page ------------------------------------------------------------------------

// In the app's language (src/locales, `k` collects the keys): the person reads
// it in their own browser, where the app cannot translate it.
const RETURN_TEXT = {
    // Written before the computer has looked at both libraries: two full ones
    // bring a question in the app, so this promises no sync.
    // "Page", not "tab": a reader who did not know the word closed the window.
    ok: [k("This computer is connected"), k("Go back to Terramentor: sync starts there. You can close this page.")],
    // The person never saw a "link": what they know is that it took a while.
    expired: [k("Connecting took too long"), k("Nothing was changed. Go back to Terramentor and connect again.")],
    cancelled: [k("Not connected"), k("Nothing was changed. You can close this page.")],
    offline: [k("Not connected"), k("This computer lost its internet connection before it could finish. Check the connection, then try again in Terramentor.")],
    // Busy reads as every other server that cannot be reached: not theirs, try later.
    busy: [k("Not connected"), k("The server cannot be reached right now. Nothing was changed: wait a few minutes, then try again in Terramentor.")],
    refused: [k("Not connected"), k("The server did not accept this computer. Go back to Terramentor and try again.")],
    // Not "turn sync on again": on a computer the account removed, the switch
    // is still on, and the way is the button "Connect again".
    unknown: [k("Nothing to finish"), k("Terramentor on this computer was not waiting for a connection. If you started one, go back to the app and connect again.")],
};

// The mark above the title: a tick when connected; a plain dash when the
// person pressed Cancel themselves (an amber "!" read as an error they made);
// "!" in amber when something got in the way.
const MARK = {
    ok: { sign: '&#10003;', light: ['#dcefe2', '#1f6b3a'], dark: ['#1f3a29', '#9fd8b2'] },
    cancelled: { sign: '&#8211;', light: ['#e6e9e7', '#4a544e'], dark: ['#2a302c', '#b3bcb6'] },
    trouble: { sign: '!', light: ['#f3e6d4', '#8a5a16'], dark: ['#3d2f1b', '#e8c48c'] },
};

export function returnPage(result, lang) {
    const [title, text] = (RETURN_TEXT[result.ok ? 'ok' : result.reason] ?? RETURN_TEXT.unknown).map(key => inLanguage(lang, key));
    const mark = MARK[result.ok ? 'ok' : result.reason === 'cancelled' ? 'cancelled' : 'trouble'];
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const code = baseLanguage(lang);
    const dir = ['ar', 'fa', 'he', 'ur'].includes(code) ? 'rtl' : 'ltr';
    return `<!doctype html><html lang="${esc(code)}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Terramentor</title>
<style>
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f7f5;color:#1d2420}
main{max-width:28rem;padding:2rem;text-align:center}
h1{font-size:1.5rem;margin:0 0 .5rem}
p{margin:0;color:#4a544e;text-wrap:balance}
.mark{width:3rem;height:3rem;border-radius:50%;margin:0 auto 1rem;display:grid;place-items:center;font-size:1.5rem;background:${mark.light[0]};color:${mark.light[1]}}
@media (prefers-color-scheme:dark){body{background:#151917;color:#e8ece9}p{color:#b3bcb6}.mark{background:${mark.dark[0]};color:${mark.dark[1]}}}
</style></head><body><main><div class="mark" aria-hidden="true">${mark.sign}</div><h1>${esc(title)}</h1><p>${esc(text)}</p></main></body></html>`;
}
