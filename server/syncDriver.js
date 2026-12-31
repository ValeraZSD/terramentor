// server/syncDriver.js — a desktop app's sync, from "Sync with my account" in
// Settings to every round after it.
//
// Connecting (syncConnect.js): the browser hand-over, then the first
// connection (syncLibrary.js, plan 5.6):
//   - only this computer holds a library: it goes up;
//   - only the account holds one (or neither does): it comes down;
//   - both hold one: the person picks which to keep, and the other is saved
//     whole first. The same question comes back when the account's library is
//     replaced from another computer (a new master id in hello).
//
// Rounds (syncDevice.js, then syncFiles.js), one at a time:
//   - when the app starts;
//   - 30 seconds after the last change here (the change list is looked at
//     every 5 seconds; a burst of edits is one round);
//   - when the window gets focus;
//   - when the master's "anything new?" mark moved (asked once a minute).
// With no answer from the master, rounds wait 30 s, 1, 2, then 5 minutes;
// focus tries again at once. A removed key (401) is never retried: the screen
// offers to connect again, and the change list keeps every edit meanwhile, so
// connecting again to the same master goes on where it stopped.
//
// Disconnecting ends any round at its next request (and the request in
// flight), tells the master to forget this computer's key, and turns the
// change list off; the library stays whole. Connecting again later is a first
// connection again.
//
// The key and the address live in the credentials file (secrets.js), never in
// the library. No database import: the app and the gates hand everything in.

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, join } from 'node:path';
import { askMaster, firstCopyOf, queueUnknownRows, queueWholeLibrary, replaceRound, roundState, setFirstCopy, syncRound } from './syncDevice.js';
import { HELD_FILE_REASONS, RECHECK_EVERY_MS, fileRound, fileState, recheckDue } from './syncFiles.js';
import { freeUnnamed, unnamedFiles } from './syncFreed.js';
import { deviceId, disableSync, enableSync, syncIsOn } from './syncChanges.js';
import { ensureKept, keptVersions } from './syncProtocol.js';
import { cached } from './syncWire.js';
import { restoreKept as putBack, restoreState, settingText, textNow, topicWaitedFor } from './syncRestore.js';
import { isMaster } from './syncMaster.js';
import { backupName, forgetMaster, holdsLibrary, librarySummary, savedLibraryReader, takeBackup, waitingLines } from './syncLibrary.js';
import { SyncHttpError, httpMaster, masterOrigin } from './syncHttp.js';
import { HANDOVER_TTL_MS, RETURN_PATH, cleanName, newHandover, sameSecret } from './syncConnect.js';

// A staging or test site can stand in for the account's site
// (`TERRAMENTOR_SYNC_MASTER`: https, or http on this machine); nothing else changes.
export const DEFAULT_MASTER = masterOrigin(process.env.TERRAMENTOR_SYNC_MASTER) ?? 'https://learn.terramentor.com';
export const CONNECTION_SECRET = 'sync_connection';
/**
 * For each account, what its library was when this computer last asked about
 * it, or stopped trading with it: a list of `{ url, who, master, open,
 * replaced, arriving, empty, sent }`. `who`: a digest of the account's name;
 * `open`: the question has no answer yet. Beside the connection, not in the
 * sync tables: turning sync off and on again, with another account in
 * between or not, must not forget it.
 */
export const ASKED_SECRET = 'sync_asked';
export const LOCAL_CHANGE_WAIT_MS = 30_000;
export const NEWS_EVERY_MS = 60_000;
export const TICK_MS = 5_000;
export const BACKOFF_MS = Object.freeze([30_000, 60_000, 120_000, 300_000]);
const ACCOUNT_EVERY_MS = 5 * 60_000;
export const ACCOUNT_AGAIN_MS = 70_000;
export const HELD_RETRY_MS = 5 * 60_000;
/** A row can come before its file is up, and no news tells when it is: asked for again after these, the last one repeating. */
const FILE_WAIT_MS = Object.freeze([60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000]);
const FOCUS_GAP_MS = 15_000;
const COMPUTERS_TIMEOUT_MS = 10_000;
const COMPUTERS_MAX = 200;

const metaOf = (db, name) => (syncIsOn(db) ? db.prepare('SELECT value FROM sync_meta WHERE name = ?').pluck().get(name) ?? null : null);

const setMeta = (db, name, value) => db.prepare(
    'INSERT INTO sync_meta (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value').run(name, value);

/** A plain sentence for a failure, never a stack. */
function failureOf(err) {
    if (err instanceof SyncHttpError) return { kind: err.kind, status: err.status };
    return { kind: 'failed', status: null };
}

/**
 * @param {{
 *   db: import('better-sqlite3').Database,
 *   stores: { vault: object, media: object },
 *   appBase: string,
 *   readSecret: (name: string) => string,
 *   writeSecret: (name: string, value: string) => void,
 *   openBrowser?: ((url: string) => Promise<boolean> | boolean) | null,
 *   fetch?: typeof fetch,
 *   now?: () => number,
 *   timers?: { setInterval: Function, clearInterval: Function, setTimeout: Function, clearTimeout: Function },
 *   backupDir: string,
 *   computerName?: string,
 *   log?: (line: string) => void,
 *   restoreHooks?: { mayHold?: Function, writeCard?: Function, written?: Function },
 * }} deps
 */
export function createSyncDriver(deps) {
    const {
        db, stores, appBase, readSecret, writeSecret, openBrowser = null, fetch: fetchImpl = globalThis.fetch,
        now = () => Date.now(), timers = globalThis, backupDir, computerName = hostname(), log = () => {}, restoreHooks = {}, afterRows = () => {},
    } = deps;

    const s = {
        connection: null,
        handover: null,
        claiming: false,
        checking: false,
        choice: null,
        choiceMaster: null,
        question: 0,
        // Bumped by Cancel and Turn off: a claim that began before either is not written.
        connectOp: 0,
        /** @type {Promise<void> | null} the claim now out, if any */
        claimDone: null,
        running: null,
        asking: null,
        /** @type {{ conn: object, answer: Promise<object> } | null} the list of computers now being asked for */
        listing: null,
        again: false,
        stopping: false,
        abort: null,
        removed: false,
        paused: null,
        offline: null,
        error: null,
        failures: 0,
        retryAt: null,
        // Lines or files the account had no room for: tried again on this
        // clock, since no edit or news may come to start a round when room is made.
        heldRetryAt: null,
        // What the rows left could not be put right: a round tries again then.
        repairAt: null,
        // The next round that only the files ask for: one still to come, else the
        // daily recheck. `filesTries` counts those rounds since a new file was waited for.
        filesAt: null,
        filesWait: 0,
        filesWaited: new Set(),
        filesTries: 0,
        lastAttemptAt: null,
        lastRound: null,
        // Rounds that brought rows from the account, counted for as long as
        // the app runs: a screen that missed a round between two reads still
        // sees the count move, where `lastRound` only names the newest.
        changes: 0,
        mark: null,
        lastNewsAt: 0,
        lastSig: null,
        changeSeenAt: null,
        account: null,
        accountAt: 0,
        // After a removal the account's storage is asked for once more: the
        // site counts a library at most once a minute, so its first answer may
        // be the count from before.
        accountAgainAt: null,
        clockWarning: false,
        notices: new Set(),
        backup: null,
        files: null,
        interval: null,
        lastConnectError: null,
        lastFinished: null,
    };

    function loadConnection() {
        try {
            const raw = readSecret(CONNECTION_SECRET);
            const c = raw ? JSON.parse(raw) : null;
            s.connection = c && masterOrigin(c.url) && typeof c.key === 'string' ? c : null;
        } catch { s.connection = null; }
    }
    loadConnection();

    const client = (conn = s.connection) => httpMaster({
        url: conn.url, key: conn.key, fetch: fetchImpl, stop: () => s.stopping,
        signal: s.abort?.signal, notice: (n) => s.notices.add(n),
    });

    const sig = () => {
        if (!syncIsOn(db)) return null;
        const r = db.prepare('SELECT COUNT(*) AS n, MAX(changed_at) AS m FROM sync_changes').get();
        return `${r.n}|${r.m ?? ''}`;
    };
    // Change lines carry SQLite's clock (syncChanges.js NOW), so a round's
    // start is read from the same clock.
    const lineClock = () => db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS t").get().t;
    // An edit made while a round ran is still queued (an answered line is only
    // cleared at the time it was sent with): its 30 seconds start at the end.
    const editedSince = (at) => syncIsOn(db) && !!db.prepare('SELECT 1 FROM sync_changes WHERE changed_at >= ? LIMIT 1').get(at);

    // ---- running one thing at a time ------------------------------------------------

    function run(label, job) {
        if (s.running) { if (label !== 'choose') s.again = true; return s.running; }
        s.abort = new AbortController();
        s.lastAttemptAt = now();
        const since = lineClock();
        s.running = (async () => {
            try {
                await job();
                s.failures = 0;
                s.retryAt = null;
                s.offline = null;
                s.error = null;
                s.heldRetryAt = s.notices.has('library_full') || s.lastRound?.held || s.files?.local.some(f => HELD_FILE_REASONS.includes(f.reason)) ? now() + HELD_RETRY_MS : null;
            } catch (err) {
                const f = failureOf(err);
                if (f.kind === 'stopped') return;
                if (f.kind === 'not_connected') { s.removed = true; s.choice = null; s.offline = null; return; }
                s.failures++;
                const wait = Math.max(BACKOFF_MS[Math.min(s.failures, BACKOFF_MS.length) - 1], err?.retryAfterMs ?? 0);
                s.retryAt = now() + wait;
                if (f.kind === 'offline' || f.kind === 'later') { s.offline = f.kind; return; }
                s.offline = null;
                s.error = f;
                // The other server's words may be in it: one line, never more.
                log(`[sync] ${label} failed: ${String(err?.message ?? err).replace(/\s+/g, ' ').slice(0, 300)}`);
            } finally {
                s.lastSig = sig();
                s.changeSeenAt = editedSince(since) ? now() : null;
                s.running = null;
                s.abort = null;
                if (s.again && !s.stopping && !s.choice) {
                    s.again = false;
                    timers.setTimeout(() => kick('again'), 0);
                }
            }
        })();
        return s.running;
    }

    /** One round now, or after the running one. */
    function kick(reason = 'now') {
        if (!s.connection || s.removed || s.stopping || s.choice || s.handover || s.claiming) return null;
        return run(reason, cycle);
    }

    async function cycle() {
        const master = client();
        // Never connected to a master yet (or forgotten): the first connection.
        if (!syncIsOn(db) || !metaOf(db, 'master')) return survey(master, { replaced: false });
        return round(master);
    }

    /** From the start, and while a round is on its way: the app may close, or the round fail, between the last rows and what follows them. */
    let owesAfterRows = true;
    // How often in a row that failed. No edit or news may come to start the round that tries it again.
    let repairFailures = 0;

    async function round(master) {
        let mark = null;
        try { mark = (await master.news(deviceId(db)))?.mark ?? null; } catch (err) {
            if (!(err instanceof SyncHttpError) || err.kind !== 'failed') throw err;
        }
        s.notices.delete('library_full');
        // The backup is taken once the whole of the account's library is
        // here, just before the two change places.
        const owed = owesAfterRows;
        owesAfterRows = true;
        const rows = firstCopyOf(db) === 'replace'
            ? await replaceRound(db, master, { now: now(), beforeSwap: backupHere })
            : await syncRound(db, master, { now: now(), askOnNewMaster: true });
        // Counted before the file step: rows already applied stay applied
        // when the files fail, and the screens must still reload.
        // A replace changes this library also when the account's is empty.
        const came = rows.applied > 0 || rows.swapped;
        if (came) s.changes++;
        // A round the master stopped wrote no rows. What is owed waits for one that does:
        // put right on the rows of before, it would go up over what the account holds by now.
        if (rows.paused) owesAfterRows = owed;
        // What rows that came one by one leave to put right here. Never what fails a round.
        else if (!came && !owed) owesAfterRows = false;
        else {
            try {
                // Put right after the round that brought them: the screens hear of it now.
                if (afterRows() > 0 && !came) s.changes++;
                owesAfterRows = false;
                repairFailures = 0;
                s.repairAt = null;
            } catch (err) {
                // Some of it may be written: the screens hear of that now.
                if (!came) s.changes++;
                repairFailures++;
                s.repairAt = now() + BACKOFF_MS[Math.min(repairFailures, BACKOFF_MS.length) - 1];
                log(`after the rows: ${err?.message ?? err}`);
            }
        }
        if (rows.paused) {
            if (rows.paused.refused === 'master_changed') return survey(master, { replaced: true });
            s.paused = rows.paused;
            return;
        }
        // It trades with this library, so no question about it is open: one
        // whose answer could not be written down ends here.
        try { if (askedOf()?.open) answered(); } catch { /* not readable just now: the next round */ }
        // Rows the master never took go up whole, in a round of their own.
        if (rows.requeued) s.again = true;
        // The first copy's rows are done, files follow. A full library online
        // still holds lines of a first copy up: it is not done.
        const step = firstCopyOf(db);
        if (step === 'down') {
            db.transaction(() => {
                if (queueUnknownRows(db, { at: new Date(now()).toISOString() })) s.again = true;
                setFirstCopy(db, 'down-files');
            })();
        } else if (step === 'up' && !s.notices.has('library_full')) setFirstCopy(db, 'up-files');
        const heldBefore = overPlan(s.files);
        const stopped = () => s.stopping;
        const files = await fileRound(db, stores, master, { now: now(), stopped, recheck: recheckDue(db, now()) && 'settled' });
        s.files = await fileState(db, stores, { stopped });
        if (s.files.toCome.some(k => !s.filesWaited.has(k))) s.filesTries = 0;
        s.filesWaited = new Set(s.files.toCome);
        s.filesWait = s.files.toCome.length ? FILE_WAIT_MS[Math.min(s.filesTries, FILE_WAIT_MS.length - 1)] : RECHECK_EVERY_MS;
        s.filesAt = now() + s.filesWait;
        // A file the plan just refused: the storage bar is asked again now, or
        // it shows room beside "waits for room" until the 5-minute refresh.
        const planRefused = overPlan(s.files) > heldBefore;
        s.paused = files.paused ?? null;
        s.mark = mark;
        s.clockWarning = !!rows.clockWarning;
        s.lastRound = {
            at: now(), sent: rows.sent, accepted: rows.accepted, merged: rows.merged, refused: rows.refused, held: rows.held,
            pulled: rows.pulled, applied: rows.applied, waiting: rows.waiting, filesUp: files.sent ?? 0, filesDown: files.fetched ?? 0,
        };
        if (!files.paused && firstCopyOf(db)?.endsWith('-files')) setFirstCopy(db, null);
        // Only at the end of a whole round: one cut short deletes nothing.
        if (!files.paused) await freeFiles();
        s.backup = s.backup && now() - s.backup.at < 7 * 86_400_000 ? s.backup : null;
        if (rows.removed) s.accountAgainAt = now() + ACCOUNT_AGAIN_MS;
        if (planRefused || rows.removed || now() - s.accountAt > ACCOUNT_EVERY_MS) await refreshAccount(master);
    }

    const savedNames = savedLibraryReader(backupDir);
    /** Delete the files of rows the account removed (syncFreed.js). Never what fails a round. */
    async function freeFiles(list = null) {
        let files = 0, bytes = 0;
        try {
            do {
                const freed = freeUnnamed(db, stores, { saved: savedNames, now: now(), files: list });
                files += freed.files;
                bytes += freed.bytes;
                list = freed.left;
                if (list.length) await new Promise(r => timers.setTimeout(r, 0));
            } while (list.length && !s.abort?.signal.aborted);
            if (files) log(`[sync] freed ${files} file(s) no row names any more, ${(bytes / 1_048_576).toFixed(1)} MB`);
        } catch (err) { log(`[sync] could not free files: ${err.message}`); }
    }

    const overPlan = (files) => (files ? files.local.filter(f => f.reason === 'over_plan').length : 0);

    /** The counts a person reads, without the master's id. */
    const countsOf = (summary) => {
        const counts = { ...summary };
        delete counts.master;
        return counts;
    };

    async function refreshAccount(master) {
        const conn = s.connection;
        try {
            const a = await master.account();
            if (s.connection !== conn) return; // turned off meanwhile
            s.account = { label: typeof a?.label === 'string' ? a.label : null, storage: storageOf(a?.storage) };
            s.accountAt = now();
        } catch (err) {
            if (err instanceof SyncHttpError && err.kind === 'not_connected') throw err;
        }
    }

    const storageOf = (st) => (st && Number.isFinite(st.used) && Number.isFinite(st.limit) && st.limit > 0
        ? { used: Math.max(0, st.used), limit: st.limit } : null);

    /** The first connection, or the account's library replaced from elsewhere. */
    async function survey(master, { replaced }) {
        s.checking = true;
        let there, met;
        try {
            // A library put back from an older copy knows no sync; its key is still here.
            if (!syncIsOn(db)) enableSync(db);
            // Two builds that cannot trade find it out here, before the
            // question and before either library is touched.
            met = await askMaster(db, master, { now: now() });
            s.paused = met.paused ?? null;
            // The pause is what the screen has to say; the question is asked
            // again once it is over (`askedOf`).
            if (met.paused) { s.choice = null; return; }
            there = await master.summary();
        } finally { s.checking = false; }
        if (!there || typeof there !== 'object') throw new SyncHttpError('failed', 'the master did not say what it holds');
        // Read here once the master answered: a course made while it was
        // asked is a library here too, and gets the question and the backup.
        const here = librarySummary(db);
        // The master's id, which a replace names back (routes/sync.js). Taken
        // up with the question over its counts, never before: an answer to
        // the counts still on the screen must not name a library nobody saw.
        const id = typeof there.master === 'string' ? there.master : null;
        // Replaced from elsewhere and empty now: the other computer's library
        // may be on its way there, so this one never goes up unasked. A
        // question opened and not answered is written down (until
        // `startCopy`), or a restart would forget there was one.
        const before = askedOf();
        const another = !!before?.master && !!id && before.master !== id;
        if (holdsLibrary(here) && (holdsLibrary(there) || replaced || another || before?.open)) {
            const empty = !holdsLibrary(there);
            // `replaced`: from another computer. An account emptied on the
            // site was not, nor one this computer emptied itself when the
            // answer to its replace was lost.
            const ours = !!before?.sent && another && empty;
            // Asked about this very library before: what was said then stands. A
            // computer that synced with an older one meets it as new each time.
            const same = !!before?.open && !!id && before.master === id;
            replaced = same ? !!before.replaced : !ours && (replaced || another || !!before?.replaced);
            // `arriving`: what the account holds may be part of a library.
            // One that was empty when last asked about has begun to fill.
            const arriving = replaced || (!ours && !!before?.arriving) || (!!before?.empty && !empty);
            remember({ master: id, open: true, replaced, arriving, empty });
            s.choiceMaster = id;
            // `question`: a press names the one it answers, so a click on a
            // screen not yet redrawn never replaces a library it did not show.
            s.choice = { question: nextQuestion(), here, there: countsOf(there), replaced, arriving };
            s.lastNewsAt = now();
            return;
        }
        s.choice = null;
        s.choiceMaster = id;
        if (holdsLibrary(here)) {
            // Nothing here is replaced, but the first round rewrites what it
            // pulls back: the screen promised a backup before the first sync.
            backupHere().keep();
            return keepComputer(master, { replace: false });
        }
        return keepAccount(master, { empty: false });
    }

    const whoIs = (conn) => (conn.label ? createHash('sha256').update(conn.label).digest('hex').slice(0, 16) : null);

    /** Every account written down. A file that cannot be read throws: that is not "nothing was asked". */
    function askedList() {
        const raw = readSecret(ASKED_SECRET);
        try { const list = JSON.parse(raw || '[]'); return Array.isArray(list) ? list.filter(a => a && typeof a === 'object') : []; } catch { return []; }
    }

    /** Whether `a` is about the connected account: its address, and its name where both are known. */
    const isThisAccount = (a) => {
        const who = whoIs(s.connection);
        return a.url === s.connection.url && (!a.who || !who || a.who === who);
    };
    const askedOf = () => (s.connection ? askedList().find(isThisAccount) ?? null : null);

    /** Write down what is known of the connected account (null: nothing), and leave the others as they are. */
    function remember(asked) {
        const list = askedList();
        const others = list.filter(a => !isThisAccount(a));
        if (!asked && others.length === list.length) return;
        if (asked) others.push({ url: s.connection.url, who: whoIs(s.connection), ...asked });
        writeSecret(ASKED_SECRET, others.length ? JSON.stringify(others) : '');
    }
    /** The same, with `more` changed. */
    const amend = (more) => { const a = askedOf(); if (a) remember({ ...a, ...more }); };
    /** The question has its answer. Left behind, it can only ask again, never send unasked; the next round tries once more. */
    const answered = () => { try { remember(null); } catch { /* the credentials file could not be written */ } };
    /** The library it traded with, for the next connection: another one there by then is asked about, also while it is still empty. */
    const rememberMet = () => {
        const master = metaOf(db, 'master');
        if (s.connection && master && !askedOf()?.open) remember({ master, open: false });
    };

    const nextQuestion = () => (s.question = Math.max(s.question + 1, now()));

    function backupHere() {
        // A second backup within the same millisecond (a replace refused, then
        // the other answer) takes the next free name, never fails on the first.
        let at = now();
        while (existsSync(join(backupDir, backupName(at)))) at++;
        const taken = takeBackup(db, join(backupDir, backupName(at)));
        const before = s.backup;
        s.backup = { file: taken.file, at: now() };
        return { keep: taken.keep, drop() { taken.drop(); s.backup = before; } };
    }

    async function keepComputer(master, { replace, asked = null }) {
        if (replace) {
            // A summary that named no library cannot show which one the
            // person chose to replace: nothing is sent, they are asked again.
            if (typeof s.choiceMaster !== 'string') return survey(master, { replaced: false });
            // The counts on the screen can be a minute old. A library that
            // grew or shrank since is not the one the person agreed to replace.
            const there = await master.summary();
            if (asked && there?.master === s.choiceMaster && movedFrom(asked.there, there)) {
                askAgain(asked, there);
                return;
            }
            // Copied first all the same: a disk with no room for it stops here.
            const backup = backupHere();
            try {
                // Until it answers, an emptied account may be this computer's own doing.
                amend({ sent: true });
                const done = await master.replace(deviceId(db), s.choiceMaster);
                if (done?.refused) { backup.drop(); amend({ sent: false }); s.paused = done; return; }
                // This library is still here; the one replaced is saved where it was.
                backup.drop();
                s.choiceMaster = typeof done?.master === 'string' ? done.master : null;
            } catch (err) {
                backup.drop();
                // Another computer replaced the account's library since the
                // person saw its counts: they are asked again over the new ones.
                if (err instanceof SyncHttpError && err.refused === 'master_changed') {
                    amend({ sent: false });
                    return survey(master, { replaced: true });
                }
                throw err;
            }
        }
        startCopy('up');
        await round(master);
    }

    /** `empty`: this computer holds a library, and the account's takes its place. */
    async function keepAccount(master, { empty, asked = null }) {
        if (asked && holdsLibrary(asked.there)) {
            // Emptied since the counts on the screen: nobody chose nothing over this library.
            const there = await master.summary();
            if (there?.master === s.choiceMaster && !holdsLibrary(there)) { askAgain(asked, there); return; }
        }
        startCopy(empty ? 'replace' : 'down');
        await round(master);
    }

    /**
     * The first copy, written down with the library it trades with: cut
     * short, the next round goes on with it (and finds another library there
     * now before it sends or replaces anything) instead of asking again.
     */
    function startCopy(step) {
        db.transaction(() => {
            forgetMaster(db);
            if (step === 'up') queueWholeLibrary(db, { at: new Date(now()).toISOString() });
            setFirstCopy(db, step);
            setMeta(db, 'first_total', String(step === 'up' ? waitingLines(db) : 0));
            if (s.choiceMaster) setMeta(db, 'master', s.choiceMaster);
        })();
        answered();
    }

    /** What the first copy still does, for the screen; null once it is done. */
    function firstCopy(lines, rs) {
        const step = firstCopyOf(db);
        if (!step) return null;
        return {
            way: step.startsWith('up') ? 'up' : 'down',
            // This computer's library is still the old one, and is replaced at the end.
            replacing: step === 'replace',
            files: step.endsWith('-files'),
            up: { left: lines, total: Math.max(Number(metaOf(db, 'first_total') ?? 0), lines) },
            down: { done: rs?.pulled ?? 0, total: rs?.known?.seq ?? 0 },
        };
    }

    /**
     * Connected, no course here, and the account not asked yet what it holds
     * (offline at the sign-in, or restarted before the answer): its courses may
     * still come, so no screen may read this as an empty library.
     */
    const awaiting = () => !!s.connection && !s.choice && !firstCopyOf(db) && !(syncIsOn(db) && metaOf(db, 'master')) && !holdsLibrary(librarySummary(db));

    // ---- what the screen presses --------------------------------------------------

    /**
     * Start connecting: check the master answers at all, then open the
     * person's browser at its connect page. Returns the page's address (the
     * screen offers it again, for a browser that did not open).
     */
    async function beginConnect({ address = null } = {}) {
        if (isMaster(db)) return { refused: 'is_master' };
        if (s.connection && !s.removed) return { refused: 'connected' };
        const url = masterOrigin(address || s.connection?.url || DEFAULT_MASTER);
        if (!url) return { refused: 'bad_address' };
        s.lastConnectError = null;
        // What can be known at the click is said here, not in a browser tab:
        // offline; a server that is busy (try again in a while); a front that
        // cannot reach the library behind it; an address where no Terramentor
        // library answers. A library answers "anything new?" without a key
        // with 401 `not_connected`, in JSON (the site's front desk does too).
        try {
            const res = await fetchImpl(new URL('/api/sync/news', url), { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000) });
            if (res.status === 429 || res.status === 503) return { refused: 'busy', status: res.status };
            if (res.status === 502 || res.status === 504) return { refused: 'unreachable', status: res.status };
            const type = res.headers.get('content-type') || '';
            if (![200, 401].includes(res.status) || !type.includes('application/json')) return { refused: 'not_a_master', status: res.status };
        } catch (err) {
            // A refused connection came back from the server's machine: this
            // computer is online and nothing listens there. Any other failure
            // (no internet, a name that does not resolve, a timeout) looks the
            // same from here: for the account's own site that is being
            // offline, for a typed address it may as well be a typo.
            const code = err?.cause?.code;
            if (code === 'ECONNREFUSED' || code === 'ECONNRESET') return { refused: 'unreachable' };
            return { refused: address ? 'no_answer' : 'offline' };
        }
        const h = newHandover();
        const page = new URL('/connect', url);
        page.searchParams.set('return', appBase + RETURN_PATH);
        page.searchParams.set('state', h.state);
        page.searchParams.set('challenge', h.challenge);
        page.searchParams.set('name', cleanName(computerName));
        page.searchParams.set('v', '1');
        s.handover = { ...h, url, page: page.href, startedAt: now() };
        s.choice = null;
        let opened = false;
        try { opened = !!(await openBrowser?.(page.href)); } catch { opened = false; }
        return { url: page.href, opened };
    }

    function cancelConnect() {
        s.connectOp++;
        s.handover = null;
        s.lastConnectError = null;
        return status();
    }

    /**
     * The browser came back. Returns `{ ok }` or `{ ok: false, reason }` for
     * the page the browser shows: `unknown` (no hand-over here with that
     * state), `expired` (the wait ran out, or the code was spent or ran out on
     * the master: either way, start again), `cancelled`, `offline`, `busy`, or
     * `refused`. The same tab reloaded gets the same page, and nothing is
     * claimed twice.
     */
    async function finishConnect(ask) {
        const last = s.lastFinished;
        if (last && sameSecret(String(ask?.state ?? ''), last.state) && now() - last.at < HANDOVER_TTL_MS) return last.result;
        const result = await finishOnce(ask);
        if (result.reason !== 'unknown') {
            s.lastFinished = { state: String(ask.state), at: now(), result };
            s.lastConnectError = result.ok ? null : result.reason;
        }
        return result;
    }

    async function finishOnce({ code, state, error }) {
        const h = s.handover;
        if (!h || !sameSecret(String(state ?? ''), h.state)) return { ok: false, reason: 'unknown' };
        s.handover = null;
        if (now() - h.startedAt > HANDOVER_TTL_MS) return { ok: false, reason: 'expired' };
        if (error) return { ok: false, reason: 'cancelled' };
        if (typeof code !== 'string' || !code) return { ok: false, reason: 'unknown' };
        // One claim at a time: a claim cancelled while out may still answer,
        // and its undo must not turn sync off under the claim after it.
        const op = s.connectOp;
        const prior = s.claimDone;
        let release = () => {};
        s.claimDone = new Promise((r) => { release = r; });
        try { await prior; } catch { /* the claim before ended either way */ }
        if (op !== s.connectOp) { release(); return { ok: false, reason: 'cancelled' }; }
        s.claiming = true;
        const wasOn = syncIsOn(db);
        const undo = () => { if (!wasOn && syncIsOn(db) && !isMaster(db)) disableSync(db); };
        try {
            const device = enableSync(db);
            let r;
            try {
                r = await httpMaster({ url: h.url, fetch: fetchImpl }).claim({ code, verifier: h.verifier, device, name: cleanName(computerName) });
            } catch (err) {
                undo();
                const kind = failureOf(err).kind;
                const reason = kind === 'offline' ? 'offline' : kind === 'later' ? 'busy'
                    : err?.refused === 'bad_code' ? 'expired' : 'refused';
                return { ok: false, reason };
            }
            if (typeof r?.key !== 'string' || r.key.length < 32) {
                undo();
                return { ok: false, reason: 'refused' };
            }
            // Cancel or Turn off was pressed while the code was claimed: the
            // key is given back (best effort) and nothing is written here.
            if (op !== s.connectOp) {
                if (!s.connection) undo();
                try { await httpMaster({ url: h.url, key: r.key, fetch: fetchImpl, timeoutMs: 8000 }).disconnect(); } catch { /* listed on the master until removed there */ }
                return { ok: false, reason: 'cancelled' };
            }
            const conn = {
                url: h.url, key: r.key, label: typeof r.account?.label === 'string' ? r.account.label : null,
                name: cleanName(computerName), connectedAt: new Date(now()).toISOString(),
            };
            // Connected before to another master, or to another account at this
            // address: what this copy knew of that one is forgotten.
            const was = s.connection;
            const sameMaster = was && was.url === conn.url && !(was.label && conn.label && was.label !== conn.label);
            if (!sameMaster && wasOn) rememberMet();
            writeSecret(CONNECTION_SECRET, JSON.stringify(conn));
            s.connection = conn;
            if (!sameMaster && wasOn) forgetMaster(db);
            s.removed = false;
            s.paused = null;
            s.error = null;
            s.account = conn.label ? { label: conn.label, storage: null } : null;
            s.accountAt = 0;
        } finally { s.claiming = false; release(); }
        kick('connected');
        return { ok: true, label: s.connection.label };
    }

    /** "Keep this computer's library" or "Keep my account's library". */
    function choose(keep, question) {
        if (!s.choice || !['computer', 'account'].includes(keep) || question !== s.choice.question || s.running) return { refused: 'nothing_to_choose' };
        const asked = s.choice;
        s.choice = null;
        // The client is made inside the job: run() makes the abort signal a
        // Turn off cuts the request under way with.
        run('choose', () => {
            const master = client();
            return keep === 'computer' ? keepComputer(master, { replace: true, asked }) : keepAccount(master, { empty: true, asked });
        });
        return { ok: true };
    }

    function syncNow() {
        if (!s.connection || s.removed) return { refused: 'not_connected' };
        s.retryAt = null;
        kick('now');
        return { ok: true };
    }

    /** The window got focus: a round, unless one ran a moment ago. */
    function focus() {
        if (!s.connection || s.running) return;
        if (s.lastAttemptAt && now() - s.lastAttemptAt < FOCUS_GAP_MS) return;
        s.retryAt = null;
        kick('focus');
    }

    /** Stop trading: the copy here stays whole. */
    async function disconnect() {
        const conn = s.connection;
        s.connectOp++;
        s.stopping = true;
        s.abort?.abort();
        try { await s.running; } catch { /* ended */ }
        try {
            if (conn && !s.removed) await httpMaster({ url: conn.url, key: conn.key, fetch: fetchImpl, timeoutMs: 8000 }).disconnect();
        } catch { /* offline: the key stays listed on the master until it is removed there */ }
        let unnamed = [];
        try {
            rememberMet();
            writeSecret(CONNECTION_SECRET, '');
            if (syncIsOn(db) && !isMaster(db)) {
                unnamed = unnamedFiles(db);
                disableSync(db);
            }
        } catch (err) {
            // The credentials file or the library could not be written: the
            // press fails. Sync goes on (its next round finds the key gone on
            // the master) rather than ignoring every press from now on.
            s.stopping = false;
            throw err;
        }
        Object.assign(s, {
            connection: null, handover: null, choice: null, choiceMaster: null, lastConnectError: null, removed: false, paused: null, offline: null,
            error: null, failures: 0, retryAt: null, heldRetryAt: null, repairAt: null, filesAt: null, filesWaited: new Set(), filesTries: 0, lastRound: null, mark: null, account: null, accountAt: 0, accountAgainAt: null,
            clockWarning: false, files: null, stopping: false,
        });
        s.notices.clear();
        // Files a cut round left to free: the list of them went with sync, and
        // so did the inbox and the kept versions that held some of them.
        if (unnamed.length) await freeFiles(unnamed);
        return status();
    }

    // ---- the clock ------------------------------------------------------------------

    function tick() {
        if (!s.connection || s.removed || s.stopping || s.running || s.handover) return;
        const t = now();
        if (s.choice) {
            if (t - s.lastNewsAt >= NEWS_EVERY_MS) { s.lastNewsAt = t; ask(recount); }
            return;
        }
        if (s.retryAt) {
            if (t >= s.retryAt) { s.retryAt = null; kick('retry'); }
            return;
        }
        const g = sig();
        if (g !== s.lastSig) { s.lastSig = g; s.changeSeenAt = t; }
        if (s.changeSeenAt && t - s.changeSeenAt >= LOCAL_CHANGE_WAIT_MS) { s.changeSeenAt = null; kick('change'); return; }
        if (s.accountAgainAt && t >= s.accountAgainAt && !s.asking) {
            s.accountAgainAt = null;
            ask(async () => { try { await refreshAccount(client()); } catch { /* a removed key: the next round says so */ } });
            return;
        }
        if (s.heldRetryAt && t >= s.heldRetryAt) { s.heldRetryAt = null; kick('held'); return; }
        if (s.repairAt && t >= s.repairAt) { s.repairAt = null; kick('repair'); return; }
        // Further off than the wait that was set: the clock was set back since.
        if (s.filesAt && (t >= s.filesAt || s.filesAt - t > s.filesWait)) { s.filesAt = null; s.filesTries++; kick('files'); return; }
        if (t - s.lastNewsAt >= NEWS_EVERY_MS && syncIsOn(db) && metaOf(db, 'master')) {
            s.lastNewsAt = t;
            ask(checkNews);
        }
    }

    function ask(what) {
        const asking = what().finally(() => { if (s.asking === asking) s.asking = null; });
        s.asking = asking;
    }

    /**
     * The question stays open as long as the person likes, while the other
     * computer may still be sending its library: what both sides hold is
     * counted again. A library with another id is not the one asked about
     * (a third computer replaced it): that is a new question.
     */
    async function recount() {
        const asked = s.choice;
        try {
            const there = await client().summary();
            if (s.choice !== asked || s.running) return;
            if (typeof there?.master !== 'string') return;
            if (there.master !== s.choiceMaster) {
                await run('recount', () => survey(client(), { replaced: true }));
                return;
            }
            askAgain(asked, there);
        } catch (err) {
            // Removed in the account: neither press could work. Anything else
            // leaves the counts as they are, and a press says what is wrong.
            if (s.choice === asked && failureOf(err).kind === 'not_connected') { s.choice = null; s.removed = true; }
        }
    }

    // Reviews move with every card studied on a phone: no sign of a library on its way.
    const HELD_COUNTS = ['courses', 'topics', 'cards', 'files'];
    const movedFrom = (was, is) => HELD_COUNTS.some(k => is[k] !== was[k]);

    /** The open question over what both sides hold now. */
    function askAgain(asked, there) {
        const counts = countsOf(there);
        const here = librarySummary(db);
        const moved = movedFrom(asked.there, counts) || movedFrom(asked.here, here);
        const arriving = asked.arriving || HELD_COUNTS.some(k => counts[k] > (asked.there[k] ?? 0));
        // Other numbers than the ones on the screen: another question, for a click on its way.
        s.choice = { ...asked, question: moved ? nextQuestion() : asked.question, here, there: counts, arriving };
        const kept = askedOf();
        const empty = !holdsLibrary(there);
        if (kept && (!!kept.arriving !== arriving || !!kept.empty !== empty)) amend({ arriving, empty });
    }

    async function checkNews() {
        // An answer that comes after Turn off and a new connection is about the old key.
        const conn = s.connection;
        try {
            const m = await client(conn).news(deviceId(db));
            if (s.connection !== conn) return;
            if (m?.mark != null && m.mark !== s.mark) kick('news');
        } catch (err) {
            if (s.connection !== conn) return;
            const f = failureOf(err);
            if (f.kind === 'not_connected') s.removed = true;
            else if (f.kind === 'offline' || f.kind === 'later') {
                s.offline = f.kind;
                s.failures++;
                s.retryAt = now() + BACKOFF_MS[Math.min(s.failures, BACKOFF_MS.length) - 1];
            }
        }
    }

    function start() {
        if (s.interval) return;
        s.interval = timers.setInterval(tick, TICK_MS);
        s.interval?.unref?.();
        if (s.connection) timers.setTimeout(() => kick('start'), 2000)?.unref?.();
    }

    async function stop() {
        if (s.interval) timers.clearInterval(s.interval);
        s.interval = null;
        s.stopping = true;
        s.abort?.abort();
        try { await s.running; } catch { /* ended */ }
        s.stopping = false;
    }

    // ---- what the screen shows ----------------------------------------------------------

    function phase() {
        if (s.handover) return 'waiting';
        if (s.claiming || s.checking) return 'checking';
        if (s.choice) return 'choose';
        if (!s.connection) return 'off';
        if (s.removed) return 'removed';
        if (s.running) return firstCopyOf(db) ? 'copying' : 'syncing';
        if (s.paused) return 'paused';
        if (s.offline) return 'offline';
        if (s.error) return 'error';
        return 'idle';
    }

    function status() {
        // A browser that never came back: the wait ends, and the screen says so.
        if (s.handover && now() - s.handover.startedAt > HANDOVER_TTL_MS) {
            s.handover = null;
            s.lastConnectError = 'expired';
        }
        const on = syncIsOn(db);
        const rs = on ? roundState(db) : null;
        const lines = waitingLines(db);
        return {
            available: true,
            phase: phase(),
            defaultMaster: DEFAULT_MASTER,
            isMaster: isMaster(db),
            connection: s.connection ? {
                url: s.connection.url, host: new URL(s.connection.url).host, label: s.account?.label ?? s.connection.label ?? null,
                name: s.connection.name, connectedAt: s.connection.connectedAt,
            } : null,
            handover: s.handover ? { page: s.handover.page, host: new URL(s.handover.url).host, startedAt: s.handover.startedAt, expiresAt: s.handover.startedAt + HANDOVER_TTL_MS } : null,
            connectError: s.lastConnectError,
            choice: s.choice,
            firstCopy: firstCopy(lines, rs),
            awaiting: awaiting(),
            lastRound: s.lastRound,
            changes: s.changes,
            lastAttemptAt: s.lastAttemptAt,
            retryAt: s.retryAt,
            offline: s.offline,
            paused: s.paused ? { refused: s.paused.refused ?? null, side: s.paused.side ?? null } : null,
            error: s.error,
            waiting: { lines, inbox: rs?.inbox ?? 0 },
            kept: rs?.kept ?? 0,
            keptReplaced: rs?.keptReplaced ?? 0,
            files: s.files ? {
                // Still to come down: named, not here, and not refused here (those never come).
                named: s.files.named, here: s.files.here, waiting: s.files.toCome.length,
                local: s.files.local.length, localReasons: countBy(s.files.local.map(f => f.reason)),
            } : null,
            clockWarning: s.clockWarning,
            storage: s.account?.storage ?? null,
            notices: [...s.notices],
            // The file name only: phones read this status too.
            backup: s.backup ? { file: basename(s.backup.file), at: s.backup.at } : null,
        };
    }

    /**
     * The computers that sync with the same account, for the Sync screen:
     * `computers` null where there is no list to show (not connected, or a
     * server older than the route), `failed` when it did not load. It never
     * changes how sync itself stands: a round or "anything new?" says that.
     */
    async function computers() {
        const conn = s.connection;
        if (!conn || s.removed || s.stopping) return NO_COMPUTERS;
        if (s.listing?.conn !== conn) {
            const listing = { conn, answer: listComputers(conn).finally(() => { if (s.listing === listing) s.listing = null; }) };
            s.listing = listing;
        }
        const list = await s.listing.answer;
        return s.connection === conn ? list : NO_COMPUTERS;
    }

    async function listComputers(conn) {
        try {
            return computersOf(await httpMaster({ url: conn.url, key: conn.key, fetch: fetchImpl, timeoutMs: COMPUTERS_TIMEOUT_MS }).computers());
        } catch (err) {
            const f = failureOf(err);
            if (f.kind === 'not_connected') {
                // Removed in the account, or an older server refusing a route it
                // does not know: "anything new?" is the answer that counts.
                if (s.connection === conn && !s.asking && !s.running) ask(checkNews);
                return NO_COMPUTERS;
            }
            // 404, or an answer that is no JSON (a page): a server without the list.
            const without = f.kind === 'failed' && (f.status === 404 || (f.status >= 200 && f.status < 300));
            return without ? NO_COMPUTERS : { ...NO_COMPUTERS, failed: true };
        }
    }

    function kept({ limit = 200 } = {}) {
        if (!syncIsOn(db)) return [];
        const list = keptVersions(db, { limit });
        const listed = new Set(list.map(k => k.id));
        const out = [];
        const ask = { ...restoreAsk(), known: new Map() };
        // The list grows while it is read: an item that says "restore that
        // first" has that one listed, however old it is.
        for (const k of list) {
            const restore = restoreState(db, k, ask);
            const first = restore === 'topic_first' ? topicWaitedFor(db, k) : null;
            if (first && !listed.has(first.id)) { listed.add(first.id); list.push(first); }
            const own = k.tbl === 'settings' ? settingText(k) : null;
            out.push({
                id: k.id, table: k.tbl, group: k.grp, reason: k.reason, detail: k.detail, keptAt: k.kept_at,
                title: titleOf(k.data) ?? titleOf(rowNow(k)), restore,
                fields: own !== null ? [{ column: 'value', text: own }] : fieldsOf(k.data, restore === 'ready' ? textNow(db, k) : {}),
                ...(first ? { topic: titleOf(first.data) } : {}),
                ...(k.tbl === 'settings' ? { setting: k.row_key } : {}),
            });
        }
        return out;
    }

    const restoreAsk = () => ({ now: now(), clockWrong: s.clockWarning, mayHold: restoreHooks.mayHold });
    /** The row an entry is about, for the name of one that holds only a part of it. */
    const rowNow = (k) => (k.tbl === 'settings' ? null : cached(db, `SELECT * FROM "${k.tbl}" WHERE uuid = ? /* with deleted */`).get(k.row_key));

    /** `keptAt` names the entry with its number: a freed number is used again after a restart. */
    function forgetKept(id, keptAt = null) {
        if (!syncIsOn(db)) return false;
        ensureKept(db);
        return db.prepare('DELETE FROM sync_kept WHERE id = ? AND kept_at = COALESCE(?, kept_at)').run(Number(id), keptAt).changes > 0;
    }

    function restoreKept(id, keptAt) {
        if (!syncIsOn(db)) return { ok: false, why: 'not_listed' };
        const out = putBack(db, id, keptAt, { ...restoreAsk(), hooks: restoreHooks });
        // The open screens read the course again, as after a round.
        if (out.ok) s.changes++;
        return out;
    }

    return {
        start, stop, status, beginConnect, cancelConnect, finishConnect, choose, syncNow, focus, disconnect, computers, kept, forgetKept, restoreKept,
        /** For the gates: run the clock once, and wait for the running round or the "anything new?" question. */
        _tick: tick,
        _idle: async () => {
            // A round asked for during another starts on the next turn of the loop.
            for (let quiet = 0; quiet < 2;) {
                const busy = s.running ?? s.asking;
                if (busy) { quiet = 0; try { await busy; } catch { /* reported in status */ } continue; }
                await new Promise(r => timers.setTimeout(r, 5));
                if (!s.running && !s.asking) quiet++;
            }
        },
    };
}

const countBy = (list) => list.reduce((m, k) => ({ ...m, [k ?? 'unknown']: (m[k ?? 'unknown'] ?? 0) + 1 }), {});

const TITLE_COLUMNS = ['name', 'title', 'front', 'question', 'prompt', 'key', 'label'];

const NO_COMPUTERS = { at: null, computers: null, failed: false };

const dateOf = (v) => {
    const at = typeof v === 'string' ? Date.parse(v) : NaN;
    return Number.isFinite(at) ? new Date(at).toISOString() : null;
};

/** The server's list as the screen may draw it: read field by field, with an end. */
function computersOf(answer) {
    if (!Array.isArray(answer?.computers)) return NO_COMPUTERS;
    return {
        at: dateOf(answer.at),
        computers: answer.computers.filter(c => Number.isSafeInteger(c?.id)).slice(0, COMPUTERS_MAX).map(c => ({
            id: c.id, name: cleanName(typeof c.name === 'string' ? c.name : '', ''), current: c.current === true,
            connectedAt: dateOf(c.connectedAt), lastSeenAt: dateOf(c.lastSeenAt),
        })),
        failed: false,
    };
}

/** A short line naming a kept row: its name, a card's front, a setting's key. */
function titleOf(data) {
    if (!data || typeof data !== 'object') return null;
    for (const c of TITLE_COLUMNS) {
        const v = data[c];
        if (typeof v === 'string' && v.trim()) return v.replace(/\s+/g, ' ').trim().slice(0, 140);
    }
    return null;
}

/**
 * Columns a person writes, in the order the kept list shows them. The rest
 * (status, colour, file type, what made it) is the app's, and means nothing
 * to copy back by hand.
 */
const WRITTEN_COLUMNS = ['name', 'title', 'part_title', 'front', 'extra_front', 'back', 'extra', 'description', 'notes', 'content', 'url'];

/**
 * The kept values a person may want back: what they wrote, and in `now` what
 * the course holds in its place. Never cut: Restore, Copy and Dismiss are about
 * all of it, so all of it can be read first.
 */
function fieldsOf(data, now = {}) {
    if (!data || typeof data !== 'object') return [];
    return WRITTEN_COLUMNS
        .filter(c => typeof data[c] === 'string' && data[c].trim())
        .map(c => (now[c] === undefined ? { column: c, text: data[c] } : { column: c, text: data[c], now: now[c] }));
}
