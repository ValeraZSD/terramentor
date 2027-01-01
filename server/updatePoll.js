// The opt-in check for a newer release: the stored state and the automatic check.
import {
    appVersion, CHECK_INTERVAL_MS, DUE_TICK_MS, fetchLatestRelease, REPO_URL, RETRY_DELAYS_MS, updateChannel, updateStatus, WAKE_RECHECK_MS,
} from './version.js';
import { getSetting, setSettingValue } from './settingsStore.js';
import { keyed } from './clientError.js';

const currentChannel = () => updateChannel(getSetting('update_channel', 'stable'));

/**
 * The last check's failure as a body (`error`, plus `messageKey` + `params`).
 * server/version.js may import Node built-ins only, so its English is keyed
 * here. The transport's own words (timeout, unresolved name) carry no key; the
 * panel shows those as offline (updateView.ts isOfflineError).
 */
export function updateErrorBody(text) {
    if (!text) return { error: null };
    const status = /^GitHub responded (\d{3})$/.exec(text);
    if (status) return keyed('GitHub responded {{status}}', { status: Number(status[1]) });
    if (text === 'No GitHub repository configured') return keyed('No GitHub repository configured');
    if (text === 'Unexpected response') return keyed('Unexpected response');
    return { error: text };
}

/**
 * The automatic check's schedule, in this process only. Times are wall-clock
 * ms.
 */
const schedule = { lastAttemptAt: 0, lastSuccessAt: 0, failures: 0, lastTickAt: 0, askAt: 0 };

/** Fold the stored check into a status the UI can render. Pure read. */
function readUpdateState() {
    const channel = currentChannel();
    // A stored answer belongs to the channel that asked it. One for another
    // channel reads as "not checked".
    const answered = updateChannel(getSetting('update_answer_channel', 'stable')) === channel;
    let latest = null;
    try {
        const raw = answered ? getSetting('update_latest', null) : null;
        latest = raw ? JSON.parse(raw) : null;
    } catch { latest = null; }
    const failed = updateErrorBody(answered ? getSetting('update_last_error', null) || null : null);
    return {
        ...updateStatus({
            current: appVersion().version,
            latest,
            checkedAt: answered ? getSetting('update_last_check', null) : null,
            enabled: getSetting('update_check', 'off') === 'on',
            error: failed.error,
            channel,
        }),
        errorKey: failed.messageKey ?? null,
        errorParams: failed.params ?? null,
        repoUrl: REPO_URL,
        // Whether the person has answered "check for updates?" once, either way.
        asked: getSetting('update_check_asked', '') === '1',
        deployment: appVersion().deployment,
        updateCommand: appVersion().updateCommand,
    };
}

/** The answer this process last received from GitHub, as it was stored. */
let heard = null;

/**
 * The release a Download or Restart may act on: the stored answer, only while
 * it is the one this process received itself. Any other row is no offer;
 * `freshUpdateState` asks GitHub instead.
 */
function heardLatest() {
    const raw = getSetting('update_latest', null) || '';
    if (!heard || raw !== heard.raw || !raw || currentChannel() !== heard.channel
        || updateChannel(getSetting('update_answer_channel', 'stable')) !== heard.channel) return null;
    try { return JSON.parse(raw); } catch { return null; }
}

/** Told each time a check finds a newer release, pressed for or scheduled. */
let offered = null;
function whenOffered(listener) { offered = listener; }

/**
 * Perform a check and persist the result. A failure must not erase the last good
 * answer: the error is recorded beside it so the panel shows both.
 */
async function runUpdateCheck() {
    const channel = currentChannel();
    const result = await fetchLatestRelease(undefined, { channel });
    // Channel switched while this was in flight: its answer is to a question nobody
    // asks any more. Drop it, and do not count it for the schedule.
    if (currentChannel() !== channel) return readUpdateState();
    // Every check counts for the schedule, Check now included.
    const at = Date.now();
    schedule.lastAttemptAt = at;
    schedule.askAt = 0;
    if (result.ok) { schedule.lastSuccessAt = at; schedule.failures = 0; } else schedule.failures++;
    if (result.ok) {
        heard = { raw: result.latest ? JSON.stringify(result.latest) : '', channel };
        setSettingValue('update_latest', heard.raw);
        setSettingValue('update_last_check', new Date().toISOString());
        setSettingValue('update_last_error', '');
        setSettingValue('update_answer_channel', channel);
    } else {
        // The stored answer may be the other channel's. A failure here takes
        // the slot over, so the error shows and is retried instead of reading
        // as "not checked".
        if (updateChannel(getSetting('update_answer_channel', 'stable')) !== channel) {
            setSettingValue('update_latest', '');
            setSettingValue('update_last_check', '');
            setSettingValue('update_answer_channel', channel);
        }
        setSettingValue('update_last_error', String(result.error).slice(0, 200));
    }
    const state = readUpdateState();
    if (result.ok && state.available) offered?.();
    return state;
}

/**
 * When a press last made `freshUpdateState` ask (repeated presses offline ask
 * once a minute), and the ask under way, which a second press joins.
 */
let lastFreshAsk = 0;
let freshAsk = null;

/**
 * The answer a press acts on (Download, Restart to update). The stored one can
 * be hours old and nightlies come out every few hours, so the press asks again
 * first unless the answer is under a minute old. A failed ask keeps the stored
 * answer (runUpdateCheck), so offline the press works with what this process
 * heard (`heardLatest`); after a restart it has heard nothing until one check
 * succeeds, while a staged version still installs.
 */
async function freshUpdateState({ now = Date.now(), maxAgeMs = 60_000 } = {}) {
    if (freshAsk) return freshAsk;
    const state = readUpdateState();
    const checked = Date.parse(state.checkedAt || '') || 0;
    // Two separate tests. The last ask throttles on its own: offline the stored
    // answer never gets fresher, and an answer dated ahead (clock set back)
    // counts as old, not fresh forever.
    const sinceAsk = now - lastFreshAsk;
    if (sinceAsk >= 0 && sinceAsk < maxAgeMs) return state;
    const age = now - checked;
    if (age >= 0 && age < maxAgeMs && (heardLatest() || !getSetting('update_latest', null))) return state;
    lastFreshAsk = now;
    freshAsk = runUpdateCheck().finally(() => { freshAsk = null; });
    return freshAsk;
}

/**
 * Switch between the stable and nightly channels. The stored answer was to the
 * other channel's question, so it goes.
 * Nothing is downgraded: a nightly switched to stable is offered nothing until a
 * stable release is newer (updateStatus).
 * With the automatic check on, the switch asks once; `checkNow: false` is the
 * caller's rate limit. With it off, nothing reaches the network.
 */
async function setUpdateChannel(channel, { checkNow = true } = {}) {
    const next = updateChannel(channel);
    setSettingValue('update_channel', next);
    setSettingValue('update_latest', '');
    setSettingValue('update_last_check', '');
    setSettingValue('update_last_error', '');
    setSettingValue('update_answer_channel', next);
    if (checkNow) return startUpdatePoll({ checkNow: true });
    // Held back by the caller's limit, but the new channel has no answer: ask a
    // minute from NOW, not from the last ask (it may be on the wire), so
    // flipping stays at one request a minute.
    schedule.askAt = Date.now() + 60_000;
    return readUpdateState();
}

/**
 * Whether the automatic check should ask now. Pure: `now` is passed in.
 *
 * - Never asked in this process: due.
 * - After a failure: due once the back-off step (RETRY_DELAYS_MS) has passed, then
 *   every CHECK_INTERVAL_MS.
 * - After a success: due CHECK_INTERVAL_MS later.
 * - Back from sleep (more than three ticks past the last tick): due if the last
 *   answer is older than WAKE_RECHECK_MS. While failing, a wake still waits out
 *   the first back-off step.
 * - A channel switch held back by the minute limit (`askAt`): due once it passes.
 * - Clock set back behind the last ask: due.
 */
function checkIsDue({ now, lastAttemptAt, lastSuccessAt, failures, lastTickAt, askAt = 0 }) {
    if (askAt > 0 && now >= askAt) return true;
    if (!lastAttemptAt || now < lastAttemptAt) return true;
    const woke = lastTickAt > 0 && now - lastTickAt > 3 * DUE_TICK_MS;
    const backedOff = failures === 0 || now - lastAttemptAt >= RETRY_DELAYS_MS[0];
    if (woke && backedOff && now - lastSuccessAt >= WAKE_RECHECK_MS) return true;
    const wait = failures > 0 ? (RETRY_DELAYS_MS[failures - 1] ?? CHECK_INTERVAL_MS) : CHECK_INTERVAL_MS;
    return now - lastAttemptAt >= wait;
}

let pollTimer = null;
let startTimer = null;
let scheduledCheck = null;
// Which poll is current. A tick of a stopped poll must not ask: that would be a
// request after the learner said no.
let pollGeneration = 0;

function stopUpdatePoll() {
    pollGeneration++;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (startTimer) { clearTimeout(startTimer); startTimer = null; }
}

/**
 * The opt-in automatic check: once at startup, then every CHECK_INTERVAL_MS,
 * with back-off retries and a prompt ask after wake (checkIsDue).
 *
 * Driven by the wall clock, looked at once a minute, not one long timer: a long
 * setInterval does not count the hours a laptop sleeps. A look makes no
 * request.
 *
 * Both timers are `unref()`'d so a pending check never keeps the process from
 * exiting.
 */
function startUpdatePoll({ checkNow = false } = {}) {
    stopUpdatePoll();
    if (getSetting('update_check', 'off') !== 'on') return Promise.resolve(readUpdateState());
    const generation = pollGeneration;
    const ask = () => {
        if (!scheduledCheck) scheduledCheck = runUpdateCheck().finally(() => { scheduledCheck = null; });
        return scheduledCheck;
    };
    const tick = () => {
        if (generation !== pollGeneration) return;
        const now = Date.now();
        const due = checkIsDue({ now, ...schedule });
        schedule.lastTickAt = now;
        if (due) ask().catch(() => { /* runUpdateCheck never throws; the settings write could */ });
    };
    pollTimer = setInterval(tick, DUE_TICK_MS);
    pollTimer.unref?.();
    // Switched on by the learner: check now. Not joined to a scheduled check in
    // flight, which after a channel switch asked the old channel's question.
    if (checkNow) { schedule.lastTickAt = Date.now(); return runUpdateCheck(); }
    // Delayed at startup: the busiest moment, and nothing needs this answer in
    // the first seconds.
    startTimer = setTimeout(() => { startTimer = null; tick(); }, 15_000);
    startTimer.unref?.();
    return Promise.resolve(readUpdateState());
}

/** For the gate: the schedule's state, and a way to set it. */
const updateScheduleForTest = {
    get: () => ({ ...schedule }),
    set: (s) => Object.assign(schedule, s),
};

export {
    checkIsDue, currentChannel, freshUpdateState, heardLatest, readUpdateState, runUpdateCheck, setUpdateChannel, startUpdatePoll, stopUpdatePoll,
    updateScheduleForTest, whenOffered,
};
